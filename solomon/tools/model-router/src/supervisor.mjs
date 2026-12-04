// The supervisor: the only long-lived process that can unlock the vault.
//
//   supervisor (vault key in memory, no network listener)
//     ├─ router     (loopback front door; translation, governance, audit; holds no credential)
//     └─ forwarder  (one per approved provider; holds that provider's credential only)
//
// Before it releases a credential to a forwarder it re-checks Robbie's signed
// approval for that provider: the signature (which needs the vault key, so the
// router cannot forge it), the approved host, and the approved key
// fingerprint. Every release is written to the audit chain.

import { fork } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { appendAudit } from "./audit.mjs";
import { minimalEnv } from "./env.mjs";
import { ensurePrivateDir, writePrivateJson } from "./fsx.mjs";
import { providerHost, readApprovals, verifyApprovalMac } from "./governance.mjs";
import { createLogger } from "./log.mjs";
import { DEFAULT_PORT, statePaths } from "./paths.mjs";
import { registerSecret } from "./redact.mjs";
import { loadRegistry } from "./registry.mjs";
import { readPassphraseFromFd } from "./secret-prompt.mjs";
import { Vault } from "./vault.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));

function arg(name, fallback) {
  const index = process.argv.indexOf(`--${name}`);
  return index === -1 ? fallback : process.argv[index + 1];
}

const home = path.resolve(arg("home", process.env.SMR_HOME));
const port = Number(arg("port", process.env.SMR_PORT || DEFAULT_PORT));
const paths = statePaths(home);
ensurePrivateDir(home);
const log = createLogger(paths.log, { quiet: true });

const passphraseFd = arg("passphrase-fd");
let vault;
try {
  const passphrase = passphraseFd ? readPassphraseFromFd(passphraseFd) : undefined;
  vault = Vault.unlock(paths, { passphrase });
} catch (error) {
  process.stdout.write(`${JSON.stringify({ type: "fatal", message: error.message })}\n`);
  process.exit(2);
}

const internalKey = randomBytes(32).toString("hex");
registerSecret(internalKey);
const forwarders = new Map();
let router;
let shuttingDown = false;
const routerStarts = [];

function spawnForwarder(provider, credential, fingerprint) {
  return new Promise((resolve, reject) => {
    const child = fork(path.join(here, "forwarder.mjs"), [], {
      env: minimalEnv(),
      stdio: ["ignore", "ignore", "ignore", "ipc"],
      serialization: "json",
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("forwarder did not start within 10s"));
    }, 10_000);
    child.once("message", (message) => {
      clearTimeout(timer);
      if (message?.type !== "ready") return reject(new Error("forwarder failed to start"));
      const record = { child, port: message.port, fingerprint, startedAt: Date.now() };
      forwarders.set(provider.id, record);
      child.once("exit", () => {
        if (forwarders.get(provider.id) === record) forwarders.delete(provider.id);
      });
      resolve(record);
    });
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.send({ type: "init", provider, credential: credential || null, internalKey });
  });
}

async function ensureForwarder(providerId) {
  const registry = loadRegistry(paths);
  const provider = registry.providers.get(providerId);
  if (!provider) throw new Error(`unknown provider ${providerId}`);
  const approval = readApprovals(paths).providers?.[providerId];
  if (!approval || approval.revokedAt) throw new Error(`provider ${providerId} is not approved`);
  if (!verifyApprovalMac(vault.approvalKey(), approval)) throw new Error(`approval for ${providerId} has an invalid signature`);
  if (approval.host !== providerHost(provider)) throw new Error(`provider ${providerId} host changed since approval`);
  if (provider.trust === "untrusted") {
    const batch = readApprovals(paths).batches?.[providerId];
    if (!batch || batch.revokedAt) throw new Error(`provider ${providerId} is untrusted and has no batch tap`);
    if (!verifyApprovalMac(vault.approvalKey(), batch)) throw new Error(`batch tap for ${providerId} has an invalid signature`);
    if (Date.parse(batch.expiresAt) <= Date.now()) throw new Error(`batch tap for ${providerId} has expired`);
  }

  let credential;
  let fingerprint = null;
  if (provider.auth.type !== "none") {
    vault.reload();
    credential = vault.get(providerId);
    if (!credential) throw new Error(`no credential stored for ${providerId}`);
    fingerprint = vault.fingerprint(providerId, credential);
    if (fingerprint !== approval.credentialFingerprint) throw new Error(`the stored key for ${providerId} is not the approved key`);
  }
  const existing = forwarders.get(providerId);
  if (existing && existing.fingerprint === fingerprint && existing.child.connected) {
    credential = undefined;
    return existing;
  }
  if (existing) existing.child.kill();
  try {
    const record = await spawnForwarder(provider, credential, fingerprint);
    appendAudit(paths, "credential.released", {
      provider: providerId,
      fingerprint,
      host: providerHost(provider),
      forwarderPid: record.child.pid,
      approvalAuditHash: approval.auditHash,
    });
    return record;
  } finally {
    credential = undefined;
  }
}

function startRouter() {
  const now = Date.now();
  routerStarts.push(now);
  while (routerStarts.length && now - routerStarts[0] > 60_000) routerStarts.shift();
  if (routerStarts.length > 5) {
    log.error("router restarted too often; supervisor stopping");
    return shutdown(3);
  }
  router = fork(path.join(here, "router-server.mjs"), ["--home", home, "--port", String(port)], {
    env: minimalEnv({ SMR_HOME: home }),
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    serialization: "json",
  });
  router.stderr.on("data", (chunk) => log.debug("router stderr", { text: String(chunk).slice(0, 2000) }));
  router.on("message", async (message) => {
    if (message?.type === "listening") {
      writePrivateJson(paths.runtime, {
        supervisorPid: process.pid,
        routerPid: router.pid,
        port: message.port,
        startedAt: new Date().toISOString(),
        backend: vault.backend,
      });
      process.stdout.write(`${JSON.stringify({ type: "ready", port: message.port })}\n`);
    } else if (message?.type === "forwarder") {
      try {
        const record = await ensureForwarder(message.provider);
        router.send({ type: "forwarder", reqId: message.reqId, port: record.port });
      } catch (error) {
        log.warn("forwarder refused", { provider: message.provider, reason: error.message });
        router.send({ type: "forwarder", reqId: message.reqId, error: error.message });
      }
    } else if (message?.type === "reload") {
      for (const record of forwarders.values()) record.child.kill();
      forwarders.clear();
    } else if (message?.type === "fatal") {
      process.stdout.write(`${JSON.stringify(message)}\n`);
    }
  });
  router.on("exit", (code) => {
    if (shuttingDown) return;
    log.warn("router exited; restarting", { code });
    startRouter();
  });
  router.send({ type: "init", internalKey });
}

function shutdown(code = 0) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const record of forwarders.values()) record.child.kill();
  router?.kill();
  vault.lock();
  for (const file of [paths.pid, paths.runtime]) {
    try {
      if (existsSync(file)) unlinkSync(file);
    } catch {
      // Best effort.
    }
  }
  log.info("supervisor stopped");
  setTimeout(() => process.exit(code), 50);
}

process.on("SIGTERM", () => shutdown(0));
process.on("SIGINT", () => shutdown(0));
// SIGHUP: a key or approval changed; drop every forwarder so the next request
// re-checks approval and picks up the new credential.
process.on("SIGHUP", () => {
  for (const record of forwarders.values()) record.child.kill();
  forwarders.clear();
  log.info("forwarders reset (SIGHUP)");
});

writePrivateJson(paths.pid, { pid: process.pid });
log.info("supervisor started", { backend: vault.backend, port });
startRouter();
