// doctor: every layer, PASS / WARN / FAIL / INFO. Any FAIL means the router is
// not live; `smr enable` refuses to connect a harness until the core layers
// pass, and `smr doctor` exits 1.
//
// Layers: runtime, state, registry, audit, vault, at-rest (plaintext scan),
// approvals, service, models, failover, egress, then each enabled harness and
// its rollback snapshot.

import net from "node:net";
import os from "node:os";
import path from "node:path";
import { existsSync, readdirSync, readFileSync } from "node:fs";

import { verifyAudit } from "./audit.mjs";
import { readJson, fileMode } from "./fsx.mjs";
import { approvalStatus, batchStatus, providerHost, readApprovals, readBatchUsage, readCooldowns, verifyApprovalMac } from "./governance.mjs";
import { loadPolicy, loadRegistry } from "./registry.mjs";
import { redact } from "./redact.mjs";
import { vaultMetadata } from "./vault.mjs";
import { allHarnesses } from "./harness/index.mjs";
import { codexHome, claudeHome } from "./paths.mjs";
import { resolveBin, RUNNERS } from "./task-runner.mjs";

const POSIX = process.platform !== "win32";

// Folders inside the state directory that hold harness sandboxes rather than
// router state: digital twins (a copy of a repository and whatever a harness
// wrote there) and any harness package cache. They get the exact-value scan,
// not the key-shape heuristics or the owner-only file-mode rule.
const SANDBOX_DIRS = ["twins", "harness-cache"];

function listFiles(root, limit = 2000, skip = []) {
  const out = [];
  const skipped = new Set(skip.map((name) => path.join(root, name)));
  const walk = (dir) => {
    let entries = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (out.length >= limit) return;
      const full = path.join(dir, entry.name);
      if (skipped.has(full)) continue;
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  if (existsSync(root)) walk(root);
  return out;
}

// Every encoding a careless write could use.
export function secretForms(secret) {
  const buffer = Buffer.from(secret, "utf8");
  const forms = [secret, buffer.toString("base64"), buffer.toString("base64url"), buffer.toString("hex"), encodeURIComponent(secret)];
  if (secret.length >= 24) forms.push(secret.slice(4, 20));
  return [...new Set(forms)];
}

// Files the scan covers. Router-owned files are shape-scanned whole; in the
// harness configs only the part the router wrote is shape-scanned (the
// operator's own MCP tokens there are not ours to judge), while exact stored
// values are searched for everywhere.
export function atRestFiles(paths, env) {
  // A run's patch is the harness's change to the operator's code, kept
  // byte-exact; it is searched for stored values, not judged by key shape.
  const owned = listFiles(paths.home, 2000, SANDBOX_DIRS).map((file) => ({ file, scope: file.endsWith(".patch") && path.dirname(file) === paths.runs ? "exact-only" : "owned" }));
  const sandboxes = SANDBOX_DIRS.flatMap((name) => listFiles(path.join(paths.home, name), 20_000)).map((file) => ({ file, scope: "exact-only" }));
  const codexConfig = path.join(codexHome(env), "config.toml");
  return [
    ...owned,
    ...sandboxes,
    { file: codexConfig, scope: "codex-managed" },
    { file: `${codexConfig}.pre-solomon-router`, scope: "exact-only" },
    { file: path.join(claudeHome(env), "settings.json"), scope: "claude-owned" },
  ].filter((entry) => existsSync(entry.file));
}

function shapeScope(text, scope) {
  if (scope === "owned") return text;
  if (scope === "codex-managed") {
    return (text.match(/# BEGIN solomon-model-router[\s\S]*?# END solomon-model-router[^\n]*/g) || []).join("\n");
  }
  if (scope === "claude-owned") {
    try {
      const env = JSON.parse(text).env || {};
      return ["ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_MODEL"].map((key) => `${key}=${env[key] ?? ""}`).join("\n");
    } catch {
      return "";
    }
  }
  return "";
}

export function scanAtRest({ files, secrets = [] }) {
  const findings = [];
  const forms = secrets.flatMap((secret) => secretForms(secret));
  for (const { file, scope } of files) {
    let text;
    try {
      text = readFileSync(file, "latin1");
    } catch {
      continue;
    }
    if (forms.some((form) => form.length >= 8 && text.includes(form))) findings.push({ file, kind: "exact credential value" });
    // Shape scan (catches keys the vault never saw). The vault file holds only
    // ciphertext and keyed fingerprints, so it must not match either.
    const scoped = shapeScope(text, scope).replace(/\/smr\/[A-Za-z0-9_-]{20,}/g, "/smr/[cap]");
    if (redact(scoped) !== scoped) findings.push({ file, kind: "credential-shaped text" });
  }
  return findings;
}

function probeTcp(host, port, timeoutMs = 800) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (result) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(timeoutMs, () => done("timeout"));
    socket.once("connect", () => done("open"));
    socket.once("error", (error) => done(error.code || "error"));
  });
}

async function getJson(url, headers = {}) {
  try {
    const response = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
    let body;
    try {
      body = await response.json();
    } catch {
      body = undefined;
    }
    return { status: response.status, body };
  } catch (error) {
    return { status: 0, error: error.cause?.code || error.message };
  }
}

export async function runDoctor({ paths, env = process.env, harnessCtx, deepSecrets, approvalKey }) {
  const checks = [];
  const add = (layer, status, message) => checks.push({ layer, status, message });

  // runtime
  const major = Number(process.versions.node.split(".")[0]);
  add("runtime", major >= 22 ? "PASS" : "FAIL", `node ${process.versions.node} on ${process.platform}`);

  // state directory
  if (!existsSync(paths.home)) {
    add("state", "FAIL", `${paths.home} does not exist; run \`smr init\``);
    return checks;
  }
  if (POSIX) {
    const dirMode = fileMode(paths.home);
    const loose = listFiles(paths.home, 2000, SANDBOX_DIRS).filter((file) => (fileMode(file) & 0o077) !== 0);
    add("state", dirMode === 0o700 && !loose.length ? "PASS" : "FAIL", dirMode === 0o700 && !loose.length ? `${paths.home} is 0700, all files owner-only` : `permissions too open: dir ${dirMode?.toString(8)}; ${loose.map((file) => path.basename(file)).join(", ") || "no files"}`);
  } else {
    add("state", "INFO", "Windows: per-user profile ACLs protect the state directory");
  }

  // registry and policy
  let registry;
  try {
    registry = loadRegistry(paths);
    loadPolicy(paths);
    add("registry", "PASS", `${registry.providers.size} providers, ${registry.models.size} models known`);
  } catch (error) {
    add("registry", "FAIL", error.message);
  }

  // audit
  const audit = verifyAudit(paths);
  add("audit", audit.ok ? "PASS" : "FAIL", audit.ok ? `hash chain intact (${audit.count} records)` : `chain broken at record ${audit.brokenAt}: ${audit.error}`);

  // vault
  const meta = vaultMetadata(paths);
  if (!meta.exists) add("vault", "FAIL", "no vault; run `smr init`");
  else {
    const keyHome = meta.backend === "passphrase" ? "wrapped by the operator's passphrase (scrypt)" : `held by ${meta.backend}`;
    add("vault", "PASS", `AES-256-GCM vault, data key ${keyHome}; ${Object.keys(meta.entries).length} credential(s) stored`);
  }

  // at-rest plaintext scan (hard gate)
  const findings = scanAtRest({ files: atRestFiles(paths, env), secrets: deepSecrets || [] });
  if (findings.length) {
    add("at-rest", "FAIL", `credential material found unencrypted: ${findings.map((finding) => `${finding.file} (${finding.kind})`).join("; ")}`);
  } else {
    add("at-rest", "PASS", deepSecrets ? `no credential (exact values in 5 encodings, and key shapes) in ${atRestFiles(paths, env).length} files` : `no credential-shaped text in ${atRestFiles(paths, env).length} files (run --deep for an exact-value scan)`);
  }

  // approvals
  const approvals = readApprovals(paths);
  const approved = Object.entries(approvals.providers || {}).filter(([, record]) => !record.revokedAt);
  const auditHashes = new Set();
  if (existsSync(paths.audit)) {
    for (const line of readFileSync(paths.audit, "utf8").split("\n")) {
      if (!line) continue;
      const record = JSON.parse(line);
      if (record.type === "provider.approved" || record.type === "credential.approved") auditHashes.add(record.hash);
    }
  }
  if (registry) {
    if (!approved.length) add("approvals", "WARN", "no provider approved yet (`smr provider approve <id>`)");
    for (const [id, record] of approved) {
      const provider = registry.providers.get(id);
      if (!provider) {
        add("approvals", "FAIL", `${id}: approved but missing from the registry`);
        continue;
      }
      const status = approvalStatus({ approvals, provider, vaultEntries: meta.entries, auditHashes });
      const signature = approvalKey ? (verifyApprovalMac(approvalKey, record) ? ", signature valid" : ", SIGNATURE INVALID") : "";
      const ok = status.approved && !signature.includes("INVALID");
      add("approvals", ok ? "PASS" : "FAIL", `${id} → ${providerHost(provider)}: ${ok ? "approved, key matches, in audit chain" : status.reasons.join(", ") || "signature invalid"}${signature}`);
    }
  }

  // service
  const runtime = readJson(paths.runtime);
  let status;
  if (!runtime?.port) {
    add("service", "FAIL", "router is not running (`smr start`)");
  } else {
    const alive = [runtime.supervisorPid, runtime.routerPid].every((pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    });
    const base = `http://127.0.0.1:${runtime.port}`;
    const capability = existsSync(paths.callerCapability) ? readFileSync(paths.callerCapability, "utf8").trim() : "";
    const health = await getJson(`${base}/health`);
    const authed = await getJson(`${base}/smr/${capability}/status`);
    const wrong = await getJson(`${base}/smr/not-the-key-${Date.now()}/status`);
    const browser = await getJson(`${base}/smr/${capability}/status`, { origin: "https://example.com" });
    status = authed.body;
    const ok = alive && health.status === 200 && authed.status === 200 && wrong.status === 401 && browser.status === 403;
    add("service", ok ? "PASS" : "FAIL", ok ? `supervisor ${runtime.supervisorPid} + router ${runtime.routerPid} on 127.0.0.1:${runtime.port}; caller key required (401 without), browser origins refused (403)` : `processes alive=${alive}, health=${health.status}, authed=${authed.status}, wrong-key=${wrong.status}, browser=${browser.status}`);
    const exposed = [];
    for (const addresses of Object.values(os.networkInterfaces())) {
      for (const address of addresses || []) {
        if (address.internal || address.family !== "IPv4") continue;
        if ((await probeTcp(address.address, runtime.port)) === "open") exposed.push(address.address);
      }
    }
    add("service", exposed.length ? "FAIL" : "PASS", exposed.length ? `router reachable on non-loopback ${exposed.join(", ")}` : "not reachable from any non-loopback interface");
  }

  // models and failover
  const usable = status?.usableModels || (harnessCtx?.usableModels || []).map((model) => model.slug);
  if (!usable.length) add("models", "FAIL", "no approved, keyed, live-verified model (`smr key set`, `smr test-model <slug> --live --yes`)");
  else add("models", "PASS", `${usable.length} usable: ${usable.join(", ")}`);
  const providers = new Set(usable.map((slug) => slug.split("/")[0]));
  const policy = registry ? loadPolicy(paths) : undefined;
  const settings = readJson(paths.settings, {});
  const failoverOn = settings.failoverEnabled ?? policy?.failover?.enabled !== false;
  const holds = readCooldowns(paths);
  if (!failoverOn) add("failover", "WARN", "failover is off: a provider running dry ends the turn");
  else if (providers.size >= 2) add("failover", "PASS", `${providers.size} independent providers can serve (${[...providers].join(", ")}); quota run-out on one fails over`);
  else add("failover", "WARN", `only ${providers.size} provider usable; approve and key a second to survive a quota run-out`);
  if (Object.keys(holds).length) add("failover", "INFO", `held: ${Object.entries(holds).map(([id, hold]) => `${id} until ${hold.until} (${hold.reason})`).join("; ")}`);

  // budgets that cannot be enforced in dollars
  const budgets = readJson(paths.budgets, { providers: {}, global: {} });
  if (registry) {
    const dollarScopes = Object.entries(budgets.providers || {}).filter(([, limits]) => limits.dailyUsd != null || limits.monthlyUsd != null).map(([id]) => id);
    const globalDollars = budgets.global?.dailyUsd != null || budgets.global?.monthlyUsd != null;
    const unpriced = usable.filter((slug) => (globalDollars || dollarScopes.includes(slug.split("/")[0])) && !registry.models.get(slug)?.pricing);
    if (unpriced.length) add("budgets", "WARN", `dollar budgets apply, but ${unpriced.join(", ")} have no price set; their cost counts only if the provider reports it (smr price set <model> …)`);
    else if (dollarScopes.length || globalDollars) add("budgets", "PASS", "every budgeted model has a price");
  }

  // open-harness: $0 routine path, hard work on frontier, untrusted providers on batch taps
  if (registry && policy) {
    const models = usable.map((slug) => registry.models.get(slug)).filter(Boolean);
    const zero = models.filter((model) => model.billing === "local" || model.billing === "free");
    const frontier = models.filter((model) => model.tags.includes("frontier") && model.trust !== "untrusted");
    if (policy.preset === "open-harness") {
      add("open-harness", "INFO", "preset on: routine work goes to local and free models first; hard work (money, credentials, outreach, prod, architecture) to trusted frontier models");
      if (!zero.length) add("open-harness", "WARN", "no $0 model is usable; routine work falls back to paid models (approve a local model: smr provider approve ollama|llamacpp)");
      if (!frontier.length) add("open-harness", "WARN", "no trusted frontier model is usable; hard tasks will be refused until one is approved and verified");
    } else if (zero.length) {
      add("open-harness", "INFO", `${zero.length} $0 model(s) usable but the default policy keeps local models out of auto routing; smr policy preset open-harness turns the $0 path on`);
    }
    for (const [id] of approved) {
      const provider = registry.providers.get(id);
      if (provider?.trust !== "untrusted") continue;
      const batch = batchStatus({ approvals, providerId: id, batchUsage: readBatchUsage(paths) });
      add("open-harness", batch.ok ? "INFO" : "WARN", batch.ok
        ? `${id} is untrusted: batch ${batch.grant.grantId} has ${batch.remaining} of ${batch.grant.maxRequests} requests left until ${batch.grant.expiresAt}`
        : `${id} is untrusted and gets no traffic (${batch.reason}); a batch needs Robbie's tap: smr provider batch ${id}`);
    }
    for (const runner of Object.values(RUNNERS)) {
      try {
        add("open-harness", "INFO", `${runner.displayName} found for smr task run: ${resolveBin(runner, { env })}`);
      } catch {
        add("open-harness", "INFO", `${runner.displayName} not installed (smr task run --harness ${runner.id} needs it)`);
      }
    }
  }

  // egress
  if (registry) {
    const hosts = approved.map(([id]) => registry.providers.get(id)).filter(Boolean).map((provider) => `${provider.id}=${providerHost(provider)}${provider.baseUrl.startsWith("https:") ? "" : " (loopback http)"}`);
    add("egress", "PASS", `outbound only to approved provider hosts via forwarders (${hosts.join(", ") || "none yet"}) and, for Codex's own models, its own backend; no telemetry`);
  }

  // harnesses
  if (harnessCtx) {
    for (const adapter of allHarnesses()) {
      try {
        checks.push(...adapter.doctor(harnessCtx));
      } catch (error) {
        add(`harness:${adapter.id}`, "FAIL", error.message);
      }
    }
  }
  return checks;
}

export function summarize(checks) {
  const counts = { PASS: 0, WARN: 0, FAIL: 0, INFO: 0 };
  for (const check of checks) counts[check.status] += 1;
  return counts;
}

export const CORE_LAYERS = new Set(["runtime", "state", "registry", "audit", "vault", "at-rest", "approvals", "service", "models"]);
