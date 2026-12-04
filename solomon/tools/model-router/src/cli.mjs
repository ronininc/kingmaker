// smr: the Solomon Model Router command line.

import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { appendAudit, readAudit, verifyAudit } from "./audit.mjs";
import { CORE_LAYERS, runDoctor, summarize } from "./doctor.mjs";
import { minimalEnv } from "./env.mjs";
import { ensurePrivateDir, readJson, writePrivateFile, writePrivateJson } from "./fsx.mjs";
import {
  approvalStatus,
  clearCooldown,
  providerHost,
  readApprovals,
  readBudgets,
  readCooldowns,
  readSettings,
  readUsage,
  signApproval,
  writeApprovals,
  writeBudgets,
  writeSettings,
} from "./governance.mjs";
import { allHarnesses, getHarness } from "./harness/index.mjs";
import { detectBackend } from "./keychain.mjs";
import { DEFAULT_PORT, PACKAGE_ROOT, smrHome, statePaths } from "./paths.mjs";
import { loadPolicy, loadRegistry } from "./registry.mjs";
import { confirmTap, looksDoublePasted, promptSecret, readPassphraseFromFd } from "./secret-prompt.mjs";
import { benchMarkdown, parseRuns, runBench } from "./bench.mjs";
import { promoteRun, readRun, RUN_ID, runTask } from "./task-runner.mjs";
import { runModelChecks } from "./test-model.mjs";
import { Vault, vaultMetadata } from "./vault.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const VERSION = "1.0.0";

// ------------------------------------------------------------- args

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const value = argv[index];
    if (value.startsWith("--")) {
      const [name, inline] = value.slice(2).split("=", 2);
      if (inline !== undefined) flags[name] = inline;
      else if (argv[index + 1] !== undefined && !argv[index + 1].startsWith("--")) flags[name] = argv[++index];
      else flags[name] = true;
    } else positional.push(value);
  }
  return { positional, flags };
}

const { positional, flags } = parseArgs(process.argv.slice(2));
const paths = statePaths(smrHome());
const out = (line = "") => process.stdout.write(`${line}\n`);
const fail = (message, code = 1) => {
  process.stderr.write(`${message}\n`);
  process.exit(code);
};

// ------------------------------------------------------------- helpers

function capability() {
  if (!existsSync(paths.callerCapability)) fail("Not initialized. Run: smr init");
  return readFileSync(paths.callerCapability, "utf8").trim();
}

function runtime() {
  const state = readJson(paths.runtime);
  if (!state?.supervisorPid) return undefined;
  try {
    process.kill(state.supervisorPid, 0);
    return state;
  } catch {
    return undefined;
  }
}

function routerBase() {
  const state = runtime();
  if (!state) fail("The router is not running. Start it with: smr start");
  return `http://127.0.0.1:${state.port}/smr/${capability()}`;
}

function passphraseFromFlags(label = "Vault passphrase") {
  if (flags["passphrase-fd"]) return readPassphraseFromFd(flags["passphrase-fd"]);
  return promptSecret(label).value;
}

function unlockVault() {
  const meta = vaultMetadata(paths);
  if (!meta.exists) fail("No vault. Run: smr init");
  const passphrase = meta.backend === "passphrase" ? passphraseFromFlags() : undefined;
  return Vault.unlock(paths, { passphrase });
}

function signalReload() {
  const state = runtime();
  if (state) {
    try {
      process.kill(state.supervisorPid, "SIGHUP");
    } catch {
      // Not running.
    }
  }
}

function auditHashSet() {
  return new Set(readAudit(paths).filter((record) => record.type === "provider.approved" || record.type === "credential.approved").map((record) => record.hash));
}

function usableModels() {
  const registry = loadRegistry(paths);
  const approvals = readApprovals(paths);
  const entries = vaultMetadata(paths).entries;
  const hashes = auditHashSet();
  return [...registry.models.values()].filter((model) => {
    const provider = registry.providers.get(model.provider);
    return model.verified && approvalStatus({ approvals, provider, vaultEntries: entries, auditHashes: hashes }).approved;
  });
}

function harnessCtx() {
  const state = runtime() || readJson(paths.runtime) || {};
  return {
    paths,
    env: process.env,
    port: state.port || Number(process.env.SMR_PORT || DEFAULT_PORT),
    capability: capability(),
    usableModels: usableModels(),
  };
}

function printChecks(checks) {
  for (const check of checks) out(`${check.status.padEnd(5)} ${check.layer.padEnd(22)} ${check.message}`);
  const counts = summarize(checks);
  out(`\n${counts.PASS} pass, ${counts.WARN} warn, ${counts.FAIL} fail`);
}

function requireLiveFlags() {
  if (!flags.live || !flags.yes) fail("This sends real requests and spends provider quota. Re-run with --live --yes.");
}

function signApprovalRecord(vault, record) {
  return { ...record, mac: signApproval(vault.approvalKey(), record) };
}

function money(usd, known = true) {
  if (!Number.isFinite(usd)) return "unpriced";
  return `$${usd.toFixed(usd && usd < 0.01 ? 6 : 2)}${known ? "" : " + unpriced turns"}`;
}

function printRun(report) {
  const router = report.router;
  const verdict = report.check ? (report.check.passed ? "PASS" : "FAIL") : report.success ? "DONE (no check)" : "FAIL";
  out(`${report.runId}  ${report.harness}  ${report.taskName || ""}`.trimEnd());
  out(`  result:  ${verdict}${report.check ? `  (check \`${report.check.command}\` exit ${report.check.exitCode}${report.check.timedOut ? ", timed out" : ""})` : ""}`);
  out(`  time:    ${(report.process.durationMs / 1000).toFixed(1)}s harness (exit ${report.process.exitCode}${report.process.timedOut ? ", timed out" : ""})`);
  out(`  change:  ${report.change.files.length} file(s), patch sha256 ${report.change.patchSha256.slice(0, 12)}…  twin branch ${report.twin.branch}`);
  out(`  router:  ${router.requests} request(s), ${router.served} served, ${router.denied} denied, ${router.inputTokens} in / ${router.outputTokens} out tokens, cost ${money(router.costUsd, router.costKnown)}`);
  for (const [model, count] of Object.entries(router.models)) out(`           ${model} × ${count}`);
  for (const turn of router.turns) {
    out(`    #${turn.seq} ${turn.taskClass || "?"} → ${turn.servedBy || `refused (${turn.status})`} ${turn.cost?.usd !== undefined && turn.cost?.usd !== null ? money(turn.cost.usd) : ""} ${turn.cost?.source ? `[${turn.cost.source}]` : ""}  decision ${String(turn.decisionHash || "").slice(0, 12)}`);
    if (turn.reason) out(`        why: ${turn.reason}`);
  }
  if (report.check && !report.check.passed) out(`  check output (tail):\n${report.check.outputTail.split("\n").map((line) => `    ${line}`).join("\n")}`);
  out(`  audit:   harness.task ${String(report.auditHash || "").slice(0, 16)}…  (smr audit verify checks the chain)`);
  if (report.promoted) out(`  promoted: ${report.promoted.branch} in ${report.promoted.repo}`);
}

// ------------------------------------------------------------- commands

const commands = {
  async init() {
    if (vaultMetadata(paths).exists) fail(`Already initialized at ${paths.home}.`);
    ensurePrivateDir(paths.home);
    const backend = flags.backend || detectBackend();
    let passphrase;
    if (backend === "passphrase") {
      out("No OS keychain is available here, so the vault key is wrapped with a passphrase you choose.");
      out("It is never stored. You will enter it when the router starts.");
      passphrase = passphraseFromFlags("New vault passphrase (12+ characters)");
      if (!flags["passphrase-fd"]) {
        const again = promptSecret("Repeat the passphrase").value;
        if (again !== passphrase) fail("The passphrases did not match. Nothing was created.");
      }
    }
    const vault = Vault.create(paths, { backend, passphrase });
    vault.lock();
    writePrivateFile(paths.callerCapability, `${randomBytes(32).toString("base64url")}\n`);
    appendAudit(paths, "install", { version: VERSION, backend, node: process.versions.node, platform: process.platform });
    out(`Initialized ${paths.home} (vault key: ${backend}).`);
    out("Next: smr provider approve <id>   then   smr key set <id>   then   smr start");
  },

  async provider() {
    const [sub, id] = positional.slice(1);
    const registry = loadRegistry(paths);
    if (!sub || sub === "list") {
      const approvals = readApprovals(paths);
      const entries = vaultMetadata(paths).entries;
      const hashes = auditHashSet();
      for (const provider of registry.providers.values()) {
        const status = approvalStatus({ approvals, provider, vaultEntries: entries, auditHashes: hashes });
        const key = provider.auth.type === "none" ? "no key needed" : entries[provider.id] ? `key ${entries[provider.id].fingerprint}` : "no key";
        out(`${provider.id.padEnd(12)} ${(status.approved ? "READY" : status.reasons.join(",")).padEnd(42)} ${key.padEnd(24)} ${providerHost(provider)}`);
      }
      return;
    }
    const provider = registry.providers.get(id);
    if (!provider) fail(`Unknown provider "${id}". See: smr provider list`);
    if (sub === "approve") {
      const vault = unlockVault();
      const fingerprint = provider.auth.type === "none" ? null : vaultMetadata(paths).entries[id]?.fingerprint || null;
      const question = [
        `Approve provider ${provider.displayName}.`,
        provider.local
          ? `It runs on this machine (${providerHost(provider)}); prompts routed to it stay here.`
          : `Prompts routed to it leave this machine for ${providerHost(provider)} and are billed to your account there.`,
        ...(provider.trust === "untrusted"
          ? [`It is untrusted (${provider.aggregator ? "an aggregator that relays prompts to third parties" : "free tier"}): each batch of requests also needs: smr provider batch ${id}`]
          : []),
        fingerprint ? `This also approves the stored key (fingerprint ${fingerprint}).` : provider.auth.type === "none" ? "It needs no key." : "Add its key afterwards with: smr key set " + id,
      ].join("\n");
      if (!confirmTap(question, id)) fail("Not approved. Nothing changed.");
      const record = appendAudit(paths, "provider.approved", { provider: id, host: providerHost(provider), protocol: provider.protocol, credentialFingerprint: fingerprint, approvedVia: "operator-terminal" });
      const doc = readApprovals(paths);
      doc.providers[id] = signApprovalRecord(vault, { provider: id, host: providerHost(provider), credentialFingerprint: fingerprint, grantedAt: record.ts, auditHash: record.hash });
      writeApprovals(paths, doc);
      vault.lock();
      signalReload();
      out(`Approved ${id} (audit #${record.seq}).`);
    } else if (sub === "revoke") {
      const doc = readApprovals(paths);
      if (!doc.providers[id]) fail(`${id} is not approved.`);
      const record = appendAudit(paths, "provider.revoked", { provider: id });
      doc.providers[id] = { ...doc.providers[id], revokedAt: record.ts };
      writeApprovals(paths, doc);
      signalReload();
      out(`Revoked ${id}. Requests stop reaching it immediately.`);
    } else if (sub === "set") {
      // Billing and trust change how governance treats a provider, so they are
      // taps too: free + untrusted means $0 per token but a batch tap per use.
      const billing = flags.billing;
      const trust = flags.trust;
      if (!billing && !trust) fail("usage: smr provider set <id> [--billing free|subscription|metered|local] [--trust trusted|untrusted]");
      if (billing && !["free", "subscription", "metered", "local"].includes(billing)) fail(`unknown billing ${billing}`);
      if (trust && !["trusted", "untrusted"].includes(trust)) fail(`unknown trust ${trust}`);
      if (trust === "trusted" && provider.aggregator) fail(`${id} is an aggregator; it relays prompts to third parties and stays untrusted.`);
      const change = [billing ? `billing → ${billing}` : "", trust ? `trust → ${trust}` : ""].filter(Boolean).join(", ");
      if (!confirmTap(`Change how ${provider.displayName} is governed: ${change}.`, id)) fail("Not changed.");
      const doc = readJson(paths.localProviders, { version: 1, providers: [] });
      let entry = doc.providers.find((item) => item.id === id);
      if (!entry) doc.providers.push((entry = { id }));
      if (billing) entry.billing = billing;
      if (trust) entry.trust = trust;
      writePrivateJson(paths.localProviders, doc);
      loadRegistry(paths);
      appendAudit(paths, "provider.governance_changed", { provider: id, ...(billing ? { billing } : {}), ...(trust ? { trust } : {}), approvedVia: "operator-terminal" });
      out(`${id}: ${change}.`);
    } else if (sub === "batch") {
      // Robbie's per-batch tap for an untrusted provider (aggregator / free tier).
      if (flags.revoke) {
        const doc = readApprovals(paths);
        if (!doc.batches?.[id]) fail(`${id} has no batch tap.`);
        const record = appendAudit(paths, "provider.batch_revoked", { provider: id, grantId: doc.batches[id].grantId });
        doc.batches[id] = { ...doc.batches[id], revokedAt: record.ts };
        writeApprovals(paths, doc);
        signalReload();
        return out(`Batch tap for ${id} revoked.`);
      }
      const requests = Number(flags.requests ?? 50);
      const hours = Number(flags.hours ?? 2);
      if (!(requests > 0 && requests <= 10_000) || !(hours > 0 && hours <= 72)) fail("--requests must be 1..10000 and --hours 1..72");
      const approvals = readApprovals(paths);
      if (!approvals.providers?.[id] || approvals.providers[id].revokedAt) fail(`Approve the provider first: smr provider approve ${id}`);
      const vault = unlockVault();
      const question = [
        `Batch tap for ${provider.displayName}: up to ${requests} requests in the next ${hours} h.`,
        provider.aggregator
          ? "It relays each prompt to whichever free upstream it picks; assume those third parties can see what is sent."
          : "This provider is untrusted (free tier or by your setting); assume it can see what is sent.",
        "Hard tasks (money, credentials, outreach, production, architecture) are still never auto-routed to it.",
      ].join("\n");
      if (!confirmTap(question, id)) fail("No batch granted.");
      const expiresAt = new Date(Date.now() + hours * 3_600_000).toISOString();
      const grantId = `batch_${randomBytes(6).toString("hex")}`;
      const record = appendAudit(paths, "provider.batch_approved", { provider: id, grantId, maxRequests: requests, expiresAt, approvedVia: "operator-terminal" });
      approvals.batches ||= {};
      approvals.batches[id] = signApprovalRecord(vault, { provider: id, grantId, maxRequests: requests, expiresAt, grantedAt: record.ts, auditHash: record.hash });
      writeApprovals(paths, approvals);
      vault.lock();
      signalReload();
      out(`Batch ${grantId}: ${requests} requests to ${id} until ${expiresAt} (audit #${record.seq}).`);
    } else fail("usage: smr provider list | approve <id> | revoke <id> | set <id> --billing|--trust | batch <id> --requests N --hours H [--revoke]");
  },

  async key() {
    const [sub, id] = positional.slice(1);
    const registry = loadRegistry(paths);
    if (!sub || sub === "status") {
      const entries = vaultMetadata(paths).entries;
      for (const provider of registry.providers.values()) {
        if (id && provider.id !== id) continue;
        if (provider.auth.type === "none") continue;
        const entry = entries[provider.id];
        out(`${provider.id.padEnd(12)} ${entry ? `present  fingerprint ${entry.fingerprint}  stored ${entry.storedAt}` : "absent"}`);
      }
      return;
    }
    const provider = registry.providers.get(id);
    if (!provider) fail(`Unknown provider "${id}".`);
    if (provider.auth.type === "none") fail(`${id} needs no key.`);
    if (sub === "set") {
      const doc = readApprovals(paths);
      if (!doc.providers[id] || doc.providers[id].revokedAt) fail(`Approve the provider first: smr provider approve ${id}`);
      const vault = unlockVault();
      const { value, receipt } = promptSecret(`${provider.auth.prompt || `${provider.displayName} key`} (input hidden)`);
      out(receipt);
      if (!value) fail("Nothing entered. Nothing changed.");
      if (looksDoublePasted(value) && !confirmTap("That looks like the same key pasted twice.", "store-anyway")) fail("Nothing changed.");
      if (provider.auth.pattern && !new RegExp(provider.auth.pattern).test(value) && !confirmTap(`That does not look like a ${provider.displayName} key.`, "store-anyway")) fail("Nothing changed.");
      const fingerprint = vault.fingerprint(id, value);
      if (!confirmTap(`Approve this ${provider.displayName} key (fingerprint ${fingerprint}) for routing to ${providerHost(provider)}?`, id)) {
        fail("Key not approved. It was not stored.");
      }
      vault.put(id, value, { authType: provider.auth.type });
      const record = appendAudit(paths, "credential.approved", { provider: id, fingerprint, host: providerHost(provider), approvedVia: "operator-terminal" });
      doc.providers[id] = signApprovalRecord(vault, { ...doc.providers[id], credentialFingerprint: fingerprint, mac: undefined, auditHash: record.hash, keyApprovedAt: record.ts });
      writeApprovals(paths, doc);
      vault.lock();
      signalReload();
      out(`Stored and approved (fingerprint ${fingerprint}, encrypted at rest). The value was never displayed or written in the clear.`);
    } else if (sub === "remove") {
      const vault = unlockVault();
      vault.remove(id);
      const doc = readApprovals(paths);
      if (doc.providers[id]) doc.providers[id] = signApprovalRecord(vault, { ...doc.providers[id], credentialFingerprint: null, mac: undefined });
      writeApprovals(paths, doc);
      appendAudit(paths, "credential.removed", { provider: id });
      vault.lock();
      signalReload();
      out(`Removed the ${id} key.`);
    } else fail("usage: smr key status [id] | set <id> | remove <id>");
  },

  async start() {
    if (runtime()) return out(`Already running on port ${runtime().port}.`);
    capability();
    const meta = vaultMetadata(paths);
    if (!meta.exists) fail("No vault. Run: smr init");
    const audit = verifyAudit(paths);
    if (!audit.ok) fail(`FAIL_CLOSED: audit chain broken at record ${audit.brokenAt} (${audit.error}). Not starting.`);
    const port = Number(flags.port || process.env.SMR_PORT || DEFAULT_PORT);
    const passphrase = meta.backend === "passphrase" ? passphraseFromFlags() : undefined;
    const child = spawn(
      process.execPath,
      [path.join(here, "supervisor.mjs"), "--home", paths.home, "--port", String(port), ...(passphrase !== undefined ? ["--passphrase-fd", "3"] : [])],
      { detached: true, stdio: ["ignore", "pipe", "ignore", passphrase !== undefined ? "pipe" : "ignore"], env: minimalEnv({ SMR_HOME: paths.home }) },
    );
    if (passphrase !== undefined) child.stdio[3].end(`${passphrase}\n`);
    const result = await new Promise((resolve) => {
      let buffer = "";
      const timer = setTimeout(() => resolve({ type: "fatal", message: "the router did not report ready within 20s" }), 20_000);
      child.stdout.on("data", (chunk) => {
        buffer += chunk;
        for (const line of buffer.split("\n").slice(0, -1)) {
          try {
            const message = JSON.parse(line);
            if (message.type === "ready" || message.type === "fatal") {
              clearTimeout(timer);
              resolve(message);
            }
          } catch {
            // ignore
          }
        }
        buffer = buffer.split("\n").at(-1);
      });
      child.once("exit", (code) => {
        clearTimeout(timer);
        resolve({ type: "fatal", message: `supervisor exited (${code})` });
      });
    });
    child.stdout.destroy();
    child.stdio[3]?.destroy();
    child.unref();
    if (result.type !== "ready") fail(`Could not start: ${result.message}`);
    out(`Solomon Model Router listening on 127.0.0.1:${result.port} (supervisor pid ${child.pid}).`);
  },

  async stop() {
    const state = runtime();
    if (!state) return out("Not running.");
    process.kill(state.supervisorPid, "SIGTERM");
    for (let index = 0; index < 50; index += 1) {
      try {
        process.kill(state.supervisorPid, 0);
      } catch {
        return out("Stopped.");
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    fail("The supervisor did not stop within 5s.");
  },

  async status() {
    const state = runtime();
    if (!state) {
      out("Router: stopped.");
      return;
    }
    const response = await fetch(`${routerBase()}/status`);
    const body = await response.json();
    if (flags.json) return out(JSON.stringify(body, null, 2));
    out(`Router: running on 127.0.0.1:${body.port}, up ${body.uptimeSeconds}s, failover ${body.failoverEnabled ? "on" : "off"}`);
    for (const provider of body.providers) {
      out(`  ${provider.id.padEnd(12)} ${provider.approved ? "ready" : provider.problems.join(",")}  ${provider.credential}${provider.cooldownUntil ? `  held until ${provider.cooldownUntil}` : ""}`);
    }
    out(`  usable models: ${body.usableModels.join(", ") || "none"}`);
    const s = body.session;
    out(`  this session: ${s.requests} requests, ${s.served} served, ${s.failovers} failovers, ${s.denied} denied, ${s.inputTokens}+${s.outputTokens} tokens, $${s.costUsd}`);
    if (s.lastServed) out(`  last served: ${s.lastServed.model} (${s.lastServed.taskClass}) at ${s.lastServed.at}`);
  },

  async doctor() {
    let deepSecrets;
    let approvalKey;
    if (flags.deep) {
      const vault = unlockVault();
      deepSecrets = Object.keys(vaultMetadata(paths).entries).map((id) => vault.get(id));
      approvalKey = vault.approvalKey();
      vault.lock();
    }
    const checks = await runDoctor({ paths, env: process.env, harnessCtx: existsSync(paths.callerCapability) ? harnessCtx() : undefined, deepSecrets, approvalKey });
    deepSecrets = undefined;
    if (flags.json) out(JSON.stringify({ checks, summary: summarize(checks) }, null, 2));
    else printChecks(checks);
    if (checks.some((check) => check.status === "FAIL")) process.exitCode = 1;
  },

  async enable() {
    const adapter = getHarness(positional[1]);
    const gate = (await runDoctor({ paths, env: process.env, harnessCtx: undefined })).filter((check) => CORE_LAYERS.has(check.layer));
    const blocking = gate.filter((check) => check.status === "FAIL");
    if (blocking.length) {
      printChecks(gate);
      fail(`\nNot live: fix the FAIL rows before connecting ${adapter.displayName}.`);
    }
    const ctx = harnessCtx();
    const plan = adapter.plan(ctx, { mode: flags.mode });
    if (plan.conflicts.length) fail(`Refusing: ${plan.conflicts.join("; ")}`);
    const result = adapter.enable(ctx, { mode: flags.mode });
    const after = adapter.doctor(ctx);
    if (after.some((check) => check.status === "FAIL")) {
      adapter.rollback(ctx, { force: false });
      printChecks(after);
      fail(`\n${adapter.displayName} failed its post-install check; the change was rolled back.`);
    }
    for (const file of result.changed) out(`changed ${file}`);
    for (const note of result.notes) out(note);
  },

  async disable() {
    const adapter = getHarness(positional[1]);
    const result = adapter.disable(harnessCtx());
    for (const note of result.notes) out(note);
  },

  async rollback() {
    const targets = flags.all || !positional[1] ? allHarnesses() : [getHarness(positional[1])];
    const ctx = harnessCtx();
    for (const adapter of targets) {
      const result = adapter.rollback(ctx, { force: Boolean(flags.force) });
      if (!result.changed.length && result.notes[0]?.includes("never enabled")) continue;
      out(`${adapter.id}: ${result.exact ? "restored to the exact pre-install bytes" : "router changes removed"}`);
      for (const note of result.notes) out(`  ${note}`);
    }
    if (flags.purge) {
      if (!confirmTap(`Delete ${paths.home} (vault, audit trail, approvals)? This cannot be undone.`, "PURGE")) fail("Kept.");
      if (runtime()) await commands.stop();
      rmSync(paths.home, { recursive: true, force: true });
      out(`Removed ${paths.home}.`);
    }
  },

  async harness() {
    const [sub, id] = positional.slice(1);
    if (!sub || sub === "list") {
      const ctx = existsSync(paths.callerCapability) ? harnessCtx() : { paths, env: process.env, port: DEFAULT_PORT, capability: "", usableModels: [] };
      for (const adapter of allHarnesses()) {
        const detected = adapter.detect(ctx);
        out(`${adapter.id.padEnd(16)} ${adapter.inbound.padEnd(10)} ${detected.enabled ? "ENABLED" : "-".padEnd(7)}  ${detected.detail}`);
      }
      return;
    }
    if (sub === "refresh") {
      const result = getHarness(id).refresh(harnessCtx());
      for (const note of result.notes) out(note);
      return;
    }
    fail("usage: smr harness list | refresh <id>");
  },

  async discover() {
    const id = positional[1];
    const response = await fetch(`${routerBase()}/admin/discover/${encodeURIComponent(id)}`);
    const body = await response.json();
    if (!response.ok) fail(`Discovery failed: ${body.error?.message}`);
    const doc = readJson(paths.discovered, {});
    doc[id] = body.models;
    writePrivateJson(paths.discovered, doc);
    out(`${body.models.length} models published by ${id} (recorded as unverified):`);
    for (const model of body.models.slice(0, 200)) out(`  ${id}/${model.id}${model.contextWindow ? `  (${model.contextWindow} ctx)` : ""}`);
    out(`Verify one before use: smr test-model ${id}/<model> --live --yes`);
  },

  async "test-model"() {
    const slug = positional[1];
    if (!slug) fail("usage: smr test-model <provider>/<model> --live --yes");
    requireLiveFlags();
    const registry = loadRegistry(paths);
    if (!registry.models.has(slug)) fail(`Unknown model ${slug}. Known models come from the registry or \`smr discover\`.`);
    out(`Live checks for ${slug} through the router (Codex Responses and Claude Messages paths)…`);
    const result = await runModelChecks({ baseUrl: `${routerBase()}/v1`, slug });
    for (const [name, check] of Object.entries(result.results)) out(`  ${check.ok ? "PASS" : "FAIL"}  ${name.padEnd(22)} ${check.ms}ms  ${check.detail}`);
    const doc = readJson(paths.verified, {});
    doc[slug] = { ok: result.ok, at: new Date().toISOString(), checks: Object.fromEntries(Object.entries(result.results).map(([name, check]) => [name, check.ok])) };
    writePrivateJson(paths.verified, doc);
    appendAudit(paths, "model.verified", { slug, ok: result.ok, checks: doc[slug].checks });
    if (!result.ok) fail(`\n${slug} did not pass; it stays unlisted.`);
    out(`\n${slug} verified and listed.`);
    for (const adapter of allHarnesses()) {
      if (!adapter.detect(harnessCtx()).enabled) continue;
      try {
        adapter.refresh(harnessCtx());
        out(`refreshed ${adapter.id} (restart it to see the new model)`);
      } catch (error) {
        out(`WARN could not refresh ${adapter.id}: ${error.message}\n     run: smr harness refresh ${adapter.id}`);
      }
    }
  },

  async models() {
    const registry = loadRegistry(paths);
    const usable = new Set(usableModels().map((model) => model.slug));
    for (const model of registry.models.values()) {
      if (flags.all || usable.has(model.slug) || model.verified) {
        out(`${(usable.has(model.slug) ? "USABLE" : model.verified ? "verified" : "-").padEnd(9)} ${model.slug.padEnd(44)} ${String(model.contextWindow).padStart(8)} ctx  ${model.billing}  ${model.tags.join(",")}`);
      }
    }
    if (!flags.all) out("(smr models --all lists unverified registry models too)");
  },

  async audit() {
    const sub = positional[1] || "verify";
    if (sub === "verify") {
      const result = verifyAudit(paths);
      out(result.ok ? `Audit chain intact: ${result.count} records, head ${result.lastHash.slice(0, 16)}…` : `BROKEN at record ${result.brokenAt}: ${result.error}`);
      if (!result.ok) process.exitCode = 1;
    } else if (sub === "tail") {
      const records = readAudit(paths).slice(-Number(flags.n || 10));
      for (const record of records) {
        if (record.type === "route.decision") {
          const r = record.stages.recommendation;
          out(`#${record.seq} ${record.ts} decision ${record.verdict} ${record.stages.intent.taskClass}: ${r.primary || "-"} [${r.failover.join(", ")}] — ${r.reason}`);
        } else if (record.type === "route.outcome") {
          out(`#${record.seq} ${record.ts} outcome ${record.servedBy || "none"} status ${record.status} tokens ${record.usage?.inputTokens ?? "?"}+${record.usage?.outputTokens ?? "?"} cost ${record.cost?.usd ?? record.cost?.source} hops ${record.failoverHops}`);
        } else out(`#${record.seq} ${record.ts} ${record.type} ${record.provider || record.harness || record.slug || ""}`);
      }
    } else fail("usage: smr audit verify | tail [--n 20]");
  },

  async failover() {
    const sub = positional[1] || "status";
    const settings = readSettings(paths);
    const policy = loadPolicy(paths);
    if (sub === "on" || sub === "off") {
      settings.failoverEnabled = sub === "on";
      writeSettings(paths, settings);
      appendAudit(paths, "policy.failover", { enabled: settings.failoverEnabled });
      return out(`Failover ${sub}.`);
    }
    if (sub === "reset") {
      clearCooldown(paths);
      appendAudit(paths, "policy.failover_reset", {});
      return out("All provider holds cleared.");
    }
    out(`Failover: ${(settings.failoverEnabled ?? policy.failover.enabled) ? "on" : "off"} (max ${policy.failover.maxHops} hops, ${policy.failover.budgetMs}ms budget)`);
    for (const [id, hold] of Object.entries(readCooldowns(paths))) out(`  ${id} held until ${hold.until} (${hold.reason}, ${hold.source})`);
  },

  async budget() {
    const [sub, scope] = positional.slice(1);
    const doc = readBudgets(paths);
    if (sub === "set") {
      const limits = {};
      for (const [flag, key] of [["daily-usd", "dailyUsd"], ["monthly-usd", "monthlyUsd"], ["daily-tokens", "dailyTokens"]]) {
        if (flags[flag] !== undefined) limits[key] = Number(flags[flag]);
      }
      if (scope === "global") doc.global = { ...doc.global, ...limits };
      else doc.providers[scope] = { ...(doc.providers[scope] || {}), ...limits };
      writeBudgets(paths, doc);
      appendAudit(paths, "policy.budget", { scope, limits });
      return out(`Budget for ${scope}: ${JSON.stringify(scope === "global" ? doc.global : doc.providers[scope])}`);
    }
    out(JSON.stringify(doc, null, 2));
  },

  async price() {
    const [sub, slug] = positional.slice(1);
    if (sub !== "set" || !slug) fail("usage: smr price set <provider>/<model> --input <usd per 1M> --output <usd per 1M> [--cached <usd per 1M>]");
    const [provider, ...rest] = slug.split("/");
    const id = rest.join("/");
    const doc = readJson(paths.localProviders, { version: 1, providers: [] });
    let entry = doc.providers.find((item) => item.id === provider);
    if (!entry) doc.providers.push((entry = { id: provider, models: [] }));
    entry.models ||= [];
    let model = entry.models.find((item) => item.id === id);
    if (!model) entry.models.push((model = { id }));
    model.pricing = {
      inputPerMTok: Number(flags.input),
      outputPerMTok: Number(flags.output),
      ...(flags.cached !== undefined ? { cachedInputPerMTok: Number(flags.cached) } : {}),
      source: "operator",
      setAt: new Date().toISOString(),
    };
    writePrivateJson(paths.localProviders, doc);
    loadRegistry(paths);
    appendAudit(paths, "policy.price", { slug, pricing: model.pricing });
    out(`Price set for ${slug}.`);
  },

  async usage() {
    const doc = readUsage(paths);
    const days = Object.keys(doc.days).sort().slice(-Number(flags.days || 7));
    for (const day of days) {
      for (const [provider, entry] of Object.entries(doc.days[day])) {
        out(`${day} ${provider.padEnd(12)} ${String(entry.requests).padStart(5)} req  ${entry.inputTokens}+${entry.outputTokens} tok  $${entry.costUsd}${entry.unpricedRequests ? ` (+${entry.unpricedRequests} unpriced)` : ""}`);
      }
    }
  },

  async "caller-key"() {
    if (positional[1] !== "rotate") fail("usage: smr caller-key rotate");
    const wasRunning = Boolean(runtime());
    if (wasRunning) await commands.stop();
    writePrivateFile(paths.callerCapability, `${randomBytes(32).toString("base64url")}\n`);
    appendAudit(paths, "caller_key.rotated", {});
    if (wasRunning) await commands.start();
    for (const adapter of allHarnesses()) {
      if (adapter.detect(harnessCtx()).enabled) {
        adapter.refresh(harnessCtx());
        out(`updated ${adapter.id}`);
      }
    }
    out("Caller key rotated. Restart Codex / Claude Code sessions.");
  },

  async policy() {
    const [sub, name] = positional.slice(1);
    if (sub === "preset") {
      const current = readJson(paths.policy, {});
      if (name === "default") {
        const { classes, preset, ...rest } = current;
        writePrivateJson(paths.policy, { ...rest, classes: {} });
      } else {
        const preset = readJson(path.join(PACKAGE_ROOT, "config", "policy-presets", `${name}.json`));
        if (!preset) fail(`unknown preset "${name}" (known: open-harness, default)`);
        writePrivateJson(paths.policy, { ...current, preset: name, classes: { ...(current.classes || {}), ...preset.classes } });
      }
      loadPolicy(paths);
      appendAudit(paths, "policy.preset", { preset: name });
      return out(`Routing policy preset: ${name}.`);
    }
    out(JSON.stringify(loadPolicy(paths), null, 2));
  },

  async task() {
    const [sub, id] = positional.slice(1);
    if (sub === "run") {
      if (!flags.harness || !flags.repo || !(flags.task || flags["task-file"])) {
        fail("usage: smr task run --harness opencode|hermes-agent|claude-code --repo <path> --task-file <file> [--check '<command>'] [--check-dir <dir>] [--timeout-min N] [--model smr/auto]");
      }
      const task = flags["task-file"] ? readFileSync(flags["task-file"], "utf8") : String(flags.task);
      const routerRoot = routerBase();
      out(`Running ${flags.harness} in a digital twin of ${path.resolve(flags.repo)} (nothing is written to the repository itself).`);
      const report = await runTask({
        paths,
        harness: flags.harness,
        repo: flags.repo,
        task,
        taskName: flags.name || (flags["task-file"] ? path.basename(flags["task-file"]) : undefined),
        checkDir: flags["check-dir"],
        checkCommand: flags.check,
        timeoutMs: Number(flags["timeout-min"] || 15) * 60_000,
        model: flags.model || "smr/auto",
        routerRoot,
        bin: flags.bin,
      });
      printRun(report);
      if (flags.json) out(JSON.stringify(report, null, 2));
      return;
    }
    if (sub === "show") {
      const report = readRun(paths, id);
      return flags.json ? out(JSON.stringify(report, null, 2)) : printRun(report);
    }
    if (sub === "list") {
      if (!existsSync(paths.runs)) return out("No runs yet.");
      const ids = readdirSync(paths.runs).filter((file) => file.endsWith(".json")).map((file) => file.slice(0, -5)).filter((runId) => RUN_ID.test(runId));
      for (const runId of ids) {
        const report = readRun(paths, runId);
        out(`${report.startedAt}  ${runId}  ${report.harness.padEnd(12)} ${(report.check ? (report.check.passed ? "PASS" : "FAIL") : "—").padEnd(5)} ${String(report.router.served).padStart(3)} turns  ${money(report.router.costUsd, report.router.costKnown)}  ${report.taskName || ""}${report.promoted ? "  (promoted)" : ""}`);
      }
      return;
    }
    if (sub === "promote") {
      if (!id) fail("usage: smr task promote <runId> [--repo <path>]");
      const report = readRun(paths, id);
      const repo = path.resolve(flags.repo || report.twin.source);
      printRun(report);
      out("");
      out(`Promote copies this run's commit into ${repo} as the local branch ${report.twin.branch}.`);
      out("It does not change your working tree, merge, or push.");
      if (!confirmTap(`Promote ${id}?`, "PROMOTE")) fail("Not promoted. Nothing changed.");
      const promoted = promoteRun({ paths, runId: id, repo });
      return out(`Promoted: branch ${promoted.branch} in ${promoted.repo} (audit ${promoted.auditHash.slice(0, 16)}…). Review it with: git -C ${promoted.repo} log -p ${promoted.branch} -1`);
    }
    fail("usage: smr task run … | show <runId> [--json] | list | promote <runId>");
  },

  async bench() {
    if (positional[1] !== "open-harness") fail("usage: smr bench open-harness --runs opencode,hermes-agent[,claude-code@<model>] [--tasks 01,03] [--repeat N] [--timeout-min N] [--label text]");
    const runs = parseRuns(flags.runs || "opencode,hermes-agent");
    const routerRoot = routerBase();
    out(`Benchmark: ${runs.map((run) => `${run.harness}@${run.model}`).join(", ")}; every task runs in its own digital twin.`);
    const bench = await runBench({
      paths,
      runs,
      taskIds: flags.tasks ? String(flags.tasks).split(",") : undefined,
      routerRoot,
      timeoutMs: Number(flags["timeout-min"] || 15) * 60_000,
      repeat: Number(flags.repeat || 1),
      label: flags.label,
      onResult: (result) => out(`  ${result.invalid ? "NOMDL" : result.passed ? "PASS " : "FAIL "}${result.task.padEnd(26)} ${result.harness.padEnd(12)} ${(result.durationMs / 1000).toFixed(1).padStart(6)}s  ${String(result.served).padStart(3)} turns  ${money(result.costUsd, result.costKnown)}  ${result.runId}`),
    });
    out("");
    out(benchMarkdown(bench));
    out(`Saved: ${path.join(paths.bench, `${bench.benchId}.json`)} (audit ${bench.auditHash.slice(0, 16)}…)`);
  },

  async version() {
    out(`smr ${VERSION}`);
  },

  async help() {
    out(`Solomon Model Router ${VERSION}

  smr init [--backend passphrase|libsecret|macos-keychain|windows-dpapi]
  smr provider list | approve <id> | revoke <id>        (approve = Robbie's tap, at the terminal)
  smr provider set <id> --billing free|… --trust …      (tap; free tiers are untrusted by default)
  smr provider batch <id> --requests N --hours H        (per-batch tap for an untrusted provider)
  smr policy preset open-harness|default                (routine → $0 models first, hard → frontier)
  smr key status | set <id> | remove <id>               (hidden entry only; never via chat or pipe)
  smr start [--port N] | stop | status [--json]
  smr discover <provider>                              (read-only model list)
  smr test-model <provider>/<model> --live --yes       (live checks; lists the model on success)
  smr models [--all]
  smr enable codex | claude-code [--mode launcher|settings] | solomon-engines
  smr disable <harness>
  smr rollback [<harness> | --all] [--force] [--purge]  (restores pre-install config exactly)
  smr harness list | refresh <id>
  smr doctor [--deep] [--json]
  smr audit verify | tail [--n N]
  smr failover status | on | off | reset
  smr budget show | set <provider|global> [--daily-usd N] [--monthly-usd N] [--daily-tokens N]
  smr price set <provider>/<model> --input X --output Y [--cached Z]
  smr usage [--days N]
  smr caller-key rotate
  smr policy
  smr task run --harness opencode|hermes-agent|claude-code --repo <path> --task-file <file>
               [--check '<command>'] [--check-dir <hidden checks>] [--timeout-min N]
                                                       (runs in a digital twin; read, draft, test only)
  smr task list | show <runId> [--json]
  smr task promote <runId> [--repo <path>]              (Robbie's tap; local branch only, never a push)
  smr bench open-harness --runs opencode,hermes-agent[,claude-code@<model>] [--tasks 01,02] [--repeat N]
                                                       (5 routine CRM tasks, hidden checks; measures, never decides)`);
  },
};

const name = positional[0] || "help";
const command = commands[name];
if (!command) fail(`Unknown command "${name}". Run: smr help`);
try {
  await command();
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
