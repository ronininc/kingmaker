// The credential vault: provider API keys and tokens, encrypted at rest.
//
// vault.json holds, per provider, an AES-256-GCM ciphertext bound to the
// provider id (AAD), plus a keyed fingerprint (HMAC) so doctor and status can
// say "present, fingerprint 3f9a…" without ever touching the value. The data
// key that decrypts it lives in the OS keychain or is wrapped by the operator's
// passphrase (see keychain.mjs); it is never on disk in the clear.
//
// Only the supervisor process unlocks the vault, and it hands each decrypted
// credential to exactly one forwarder. The router process never holds one.

import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";

import { BACKENDS, detectBackend } from "./keychain.mjs";
import { readJsonStrict, writePrivateJson } from "./fsx.mjs";

const CHECK_PLAINTEXT = "smr-vault-check-v1";

function derive(dek, info) {
  return Buffer.from(hkdfSync("sha256", dek, Buffer.from("solomon-model-router"), Buffer.from(info), 32));
}

function seal(key, plaintext, aad) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { iv: iv.toString("base64"), ct: ct.toString("base64"), tag: cipher.getAuthTag().toString("base64") };
}

function open(key, record, aad) {
  const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(record.iv, "base64"));
  decipher.setAAD(Buffer.from(aad));
  decipher.setAuthTag(Buffer.from(record.tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(record.ct, "base64")), decipher.final()]);
}

export function vaultExists(paths) {
  return existsSync(paths.vault);
}

// Metadata only. Needs no key and returns no secret material.
export function vaultMetadata(paths) {
  const doc = readJsonStrict(paths.vault);
  if (!doc) return { exists: false, backend: undefined, entries: {} };
  const entries = {};
  for (const [provider, entry] of Object.entries(doc.entries || {})) {
    entries[provider] = { fingerprint: entry.fingerprint, storedAt: entry.storedAt, authType: entry.authType };
  }
  return { exists: true, vaultId: doc.vaultId, backend: doc.backend, createdAt: doc.createdAt, entries };
}

export class Vault {
  #dek;
  #doc;
  #paths;

  constructor(paths, doc, dek) {
    this.#paths = paths;
    this.#doc = doc;
    this.#dek = dek;
  }

  static create(paths, { backend = detectBackend(), passphrase } = {}) {
    if (vaultExists(paths)) throw new Error("FAIL_CLOSED: a vault already exists; refusing to overwrite it.");
    const impl = BACKENDS[backend];
    if (!impl) throw new Error(`FAIL_CLOSED: unknown key backend ${backend}`);
    const dek = randomBytes(32);
    const vaultId = randomBytes(6).toString("hex");
    const doc = {
      version: 1,
      vaultId,
      backend,
      createdAt: new Date().toISOString(),
      wrap: null,
      check: null,
      entries: {},
    };
    if (impl.storesDekExternally) impl.store(`vault-${vaultId}`, dek);
    else doc.wrap = impl.wrap(dek, passphrase);
    doc.check = seal(derive(dek, "check:v1"), Buffer.from(CHECK_PLAINTEXT), `check:${vaultId}`);
    writePrivateJson(paths.vault, doc);
    return new Vault(paths, doc, dek);
  }

  static unlock(paths, { passphrase } = {}) {
    const doc = readJsonStrict(paths.vault);
    if (!doc) throw new Error("FAIL_CLOSED: no vault. Run `smr init` first.");
    const impl = BACKENDS[doc.backend];
    if (!impl) throw new Error(`FAIL_CLOSED: vault uses unknown backend ${doc.backend}`);
    let dek;
    try {
      dek = impl.storesDekExternally ? impl.load(`vault-${doc.vaultId}`) : impl.unwrap(doc.wrap, passphrase);
    } catch (error) {
      if (String(error.message).startsWith("FAIL_CLOSED")) throw error;
      throw new Error(`FAIL_CLOSED: could not read the vault key from ${doc.backend}.`);
    }
    try {
      const check = open(derive(dek, "check:v1"), doc.check, `check:${doc.vaultId}`).toString();
      if (check !== CHECK_PLAINTEXT) throw new Error("mismatch");
    } catch {
      dek.fill(0);
      throw new Error("FAIL_CLOSED: the vault key does not open this vault.");
    }
    return new Vault(paths, doc, dek);
  }

  get backend() {
    return this.#doc.backend;
  }

  get vaultId() {
    return this.#doc.vaultId;
  }

  fingerprint(provider, secret) {
    return createHmac("sha256", derive(this.#dek, "fingerprint:v1"))
      .update(`${provider}\u0000${secret}`)
      .digest("hex")
      .slice(0, 16);
  }

  // Key that signs approval records. Only a process that can unlock the vault
  // (the operator at the terminal, or the supervisor) can mint or check one.
  approvalKey() {
    return derive(this.#dek, "approvals:v1");
  }

  has(provider) {
    return Boolean(this.#doc.entries[provider]);
  }

  put(provider, secret, { authType = "api-key" } = {}) {
    if (typeof secret !== "string" || !secret.length) throw new Error("FAIL_CLOSED: empty credential");
    const key = derive(this.#dek, "entries:v1");
    const entry = {
      ...seal(key, Buffer.from(secret, "utf8"), `entry:${this.#doc.vaultId}:${provider}`),
      fingerprint: this.fingerprint(provider, secret),
      storedAt: new Date().toISOString(),
      authType,
    };
    this.#doc.entries[provider] = entry;
    writePrivateJson(this.#paths.vault, this.#doc);
    return { fingerprint: entry.fingerprint, storedAt: entry.storedAt };
  }

  get(provider) {
    const entry = this.#doc.entries[provider];
    if (!entry) return undefined;
    const key = derive(this.#dek, "entries:v1");
    return open(key, entry, `entry:${this.#doc.vaultId}:${provider}`).toString("utf8");
  }

  remove(provider) {
    const existed = Boolean(this.#doc.entries[provider]);
    delete this.#doc.entries[provider];
    writePrivateJson(this.#paths.vault, this.#doc);
    return existed;
  }

  // Re-read entries written by another process (a `smr key set` while the
  // supervisor runs) without re-deriving the data key.
  reload() {
    const doc = readJsonStrict(this.#paths.vault);
    if (!doc || doc.vaultId !== this.#doc.vaultId) {
      throw new Error("FAIL_CLOSED: the vault on disk was replaced; restart the router.");
    }
    this.#doc = doc;
  }

  lock() {
    this.#dek?.fill(0);
    this.#dek = undefined;
  }
}
