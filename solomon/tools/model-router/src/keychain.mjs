// Key-encryption backends for the vault's data key (DEK).
//
// The DEK encrypts every provider credential. It is never written to disk in
// the clear. Where the OS has a keychain it lives there; otherwise it is wrapped
// with a key derived from the operator's passphrase (scrypt) and only the
// wrapped form is stored.
//
//   macos-keychain  security(1), DEK stored as a generic password
//   libsecret       secret-tool(1) (GNOME Keyring / KWallet via Secret Service)
//   windows-dpapi   DPAPI CurrentUser scope; the protected blob is stored
//   passphrase      scrypt(N=2^15, r=8, p=1) KEK + AES-256-GCM wrap

import { execFileSync, spawnSync } from "node:child_process";
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

const SERVICE = "solomon-model-router";
const SCRYPT = { N: 2 ** 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

function commandExists(command, args = ["--help"]) {
  const result = spawnSync(command, args, { stdio: "ignore", timeout: 5000 });
  return !result.error;
}

const macos = {
  name: "macos-keychain",
  storesDekExternally: true,
  available: () => process.platform === "darwin" && commandExists("security", ["help"]),
  store(account, dek) {
    // `security -i` reads the command from stdin, so the key never appears in
    // any process's argv.
    const command = `add-generic-password -U -s ${SERVICE} -a ${account} -l "Solomon Model Router vault key" -w ${dek.toString("hex")}\n`;
    execFileSync("security", ["-i"], { input: command, stdio: ["pipe", "ignore", "pipe"] });
  },
  load(account) {
    const out = execFileSync("security", ["find-generic-password", "-s", SERVICE, "-a", account, "-w"], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    return Buffer.from(out.toString("utf8").trim(), "hex");
  },
  remove(account) {
    spawnSync("security", ["delete-generic-password", "-s", SERVICE, "-a", account], { stdio: "ignore" });
  },
};

const libsecret = {
  name: "libsecret",
  storesDekExternally: true,
  available() {
    if (process.platform !== "linux" || !commandExists("secret-tool", ["--version"])) return false;
    // secret-tool exists but a Secret Service may not be running (headless
    // host, no D-Bus session). A lookup of a key that does not exist exits 1
    // when the service answers and fails differently when it cannot connect.
    const probe = spawnSync("secret-tool", ["lookup", "service", SERVICE, "account", "__probe__"], {
      stdio: ["ignore", "ignore", "pipe"],
      timeout: 5000,
    });
    return !probe.error && !/(cannot|could not|failed).*(connect|dbus|bus)/i.test(String(probe.stderr || ""));
  },
  store(account, dek) {
    execFileSync(
      "secret-tool",
      ["store", "--label=Solomon Model Router vault key", "service", SERVICE, "account", account],
      { input: dek.toString("hex"), stdio: ["pipe", "ignore", "pipe"] },
    );
  },
  load(account) {
    const out = execFileSync("secret-tool", ["lookup", "service", SERVICE, "account", account], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    return Buffer.from(out.toString("utf8").trim(), "hex");
  },
  remove(account) {
    spawnSync("secret-tool", ["clear", "service", SERVICE, "account", account], { stdio: "ignore" });
  },
};

const DPAPI_SCRIPT = (verb) =>
  [
    "Add-Type -AssemblyName System.Security",
    "$in = [Console]::In.ReadToEnd().Trim()",
    "$b = [Convert]::FromBase64String($in)",
    `$o = [Security.Cryptography.ProtectedData]::${verb}($b, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
    "[Console]::Out.Write([Convert]::ToBase64String($o))",
  ].join("; ");

function powershell(script, input) {
  const args = ["-NoLogo", "-NoProfile", "-EncodedCommand", Buffer.from(script, "utf16le").toString("base64")];
  for (const shell of ["powershell.exe", "pwsh.exe"]) {
    const result = spawnSync(shell, args, { input, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] });
    if (!result.error && result.status === 0) return result.stdout;
  }
  throw new Error("FAIL_CLOSED: DPAPI is unavailable (PowerShell could not run).");
}

const dpapi = {
  name: "windows-dpapi",
  storesDekExternally: false,
  available: () => process.platform === "win32",
  wrap(dek) {
    return { dpapi: powershell(DPAPI_SCRIPT("Protect"), dek.toString("base64")) };
  },
  unwrap(record) {
    return Buffer.from(powershell(DPAPI_SCRIPT("Unprotect"), record.dpapi), "base64");
  },
};

const passphrase = {
  name: "passphrase",
  storesDekExternally: false,
  available: () => true,
  wrap(dek, secret) {
    if (!secret || secret.length < 12) {
      throw new Error("FAIL_CLOSED: the vault passphrase must be at least 12 characters.");
    }
    const salt = randomBytes(16);
    const kek = scryptSync(secret, salt, 32, SCRYPT);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", kek, iv);
    cipher.setAAD(Buffer.from("smr:dek:v1"));
    const ct = Buffer.concat([cipher.update(dek), cipher.final()]);
    kek.fill(0);
    return {
      kdf: { name: "scrypt", N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p },
      salt: salt.toString("base64"),
      iv: iv.toString("base64"),
      ct: ct.toString("base64"),
      tag: cipher.getAuthTag().toString("base64"),
    };
  },
  unwrap(record, secret) {
    const params = { N: record.kdf.N, r: record.kdf.r, p: record.kdf.p, maxmem: SCRYPT.maxmem };
    const kek = scryptSync(secret, Buffer.from(record.salt, "base64"), 32, params);
    try {
      const decipher = createDecipheriv("aes-256-gcm", kek, Buffer.from(record.iv, "base64"));
      decipher.setAAD(Buffer.from("smr:dek:v1"));
      decipher.setAuthTag(Buffer.from(record.tag, "base64"));
      return Buffer.concat([decipher.update(Buffer.from(record.ct, "base64")), decipher.final()]);
    } catch {
      throw new Error("FAIL_CLOSED: the vault passphrase is wrong (or the vault was altered).");
    } finally {
      kek.fill(0);
    }
  },
};

export const BACKENDS = { [macos.name]: macos, [libsecret.name]: libsecret, [dpapi.name]: dpapi, [passphrase.name]: passphrase };

export function detectBackend(env = process.env) {
  const forced = env.SMR_KEK_BACKEND;
  if (forced) {
    if (!BACKENDS[forced]) throw new Error(`FAIL_CLOSED: unknown SMR_KEK_BACKEND "${forced}".`);
    return forced;
  }
  for (const backend of [macos, dpapi, libsecret]) {
    if (backend.available()) return backend.name;
  }
  return passphrase.name;
}
