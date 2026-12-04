// Open-harness end to end. The governed runner (`smr task run`) drives the
// REAL OpenCode, Hermes Agent and Claude Code binaries inside digital twins,
// through the router, against loopback stand-in models:
//
//   lumen    a keyless local model (an Ollama stand-in): billing local, $0
//   freebie  a free-tier aggregator: untrusted, needs a per-batch tap
//   alpha    metered OpenAI-compatible;  beta  metered Anthropic, "frontier"
//
// PLUMBING ONLY. lumen is scripted: it writes the reference solution through
// each harness's own read/write tools. A PASS here proves routing (routine to
// $0, hard to frontier), batch taps, twin isolation, hidden checks, the audit
// trail and promote. It says nothing about any real model's ability; that is
// what `smr bench open-harness` measures on a real model.
//
// Binaries: SMR_TEST_OPENCODE_BIN / SMR_TEST_HERMES_BIN / SMR_TEST_CLAUDE_BIN
// (or opencode / hermes / claude on PATH). A missing binary is a SKIP.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { createFixture, reporter } from "../model-router/lib/fixture.mjs";
import { startMockProvider } from "../model-router/lib/mock-providers.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, "../..");
const BENCH = path.join(REPO, "tools/model-router/bench/open-harness");
const REFERENCE = path.join(here, "reference");
const r = reporter("model-router-open-harness");

function binary(envName, name) {
  if (process.env[envName]) return existsSync(process.env[envName]) ? process.env[envName] : undefined;
  for (const dir of String(process.env.PATH || "").split(path.delimiter)) {
    const full = path.join(dir, name);
    if (dir && existsSync(full)) return full;
  }
  return undefined;
}

const bins = {
  opencode: binary("SMR_TEST_OPENCODE_BIN", "opencode"),
  "hermes-agent": binary("SMR_TEST_HERMES_BIN", "hermes"),
  "claude-code": binary("SMR_TEST_CLAUDE_BIN", "claude"),
};

// ------------------------------------------------------------- scripted model

const TASKS = [
  { match: /normalizeEmail/, dir: "01", file: "src/contacts.js", exists: true },
  { match: /Bug report from sales/, dir: "02", file: "src/deals.js", exists: true },
  { match: /dealsInStage/, dir: "03", file: "src/pipeline.js", exists: true },
  { match: /but no tests/, dir: "04", file: "test/pipeline.test.js", exists: false },
  { match: /weeklyDigest/, dir: "05", file: "src/digest.js", exists: true },
];

function toolSet(names, cwd) {
  if (names.includes("write") && names.includes("read")) {
    return { read: (file) => ({ name: "read", args: { filePath: file } }), write: (file, content) => ({ name: "write", args: { filePath: file, content } }) };
  }
  if (names.includes("write_file")) {
    return { read: (file) => ({ name: "read_file", args: { path: file } }), write: (file, content) => ({ name: "write_file", args: { path: file, content } }) };
  }
  if (names.includes("Write") && cwd) {
    return { read: (file) => ({ name: "Read", args: { file_path: path.join(cwd, file) } }), write: (file, content) => ({ name: "Write", args: { file_path: path.join(cwd, file), content } }) };
  }
  return undefined;
}

function text(message) {
  return typeof message.content === "string" ? message.content : (message.content || []).map((part) => part.text || "").join("");
}

const scriptLog = [];
function script({ messages, tools, toolResults, raw }) {
  const names = (tools || []).map((tool) => tool.function?.name || tool.name).filter(Boolean);
  if (!names.length) return undefined;
  const userText = messages.filter((message) => message.role === "user").map(text).join("\n");
  const task = TASKS.find((entry) => entry.match.test(userText));
  if (!task) return undefined;
  const cwd = /working directory: ([^\s"\\]+)/i.exec(raw)?.[1];
  const tools2 = toolSet(names, cwd);
  if (!tools2) return { text: `SMR_SCRIPT_NO_TOOLS (${names.join(",")})` };
  const content = readFileSync(path.join(REFERENCE, task.dir, task.file), "utf8");
  const steps = [...(task.exists ? [tools2.read(task.file)] : []), tools2.write(task.file, content)];
  scriptLog.push({ task: task.dir, step: toolResults.length, tools: names.length });
  if (toolResults.length < steps.length) return { tool: steps[toolResults.length] };
  return { text: `Updated ${task.file}. SMR_SCRIPTED_DONE` };
}

// ------------------------------------------------------------- fixture

const f = await createFixture({ label: "smr-open-harness" });
const lumen = await startMockProvider({ kind: "chat", expectedKey: null, label: "lumen", models: ["coder-local"], script });
const freeKey = `fk-free-SENTINEL-${randomBytes(18).toString("hex")}`;
const freebie = await startMockProvider({ kind: "chat", expectedKey: freeKey, label: "freebie", models: ["free-model"] });

const local = JSON.parse(readFileSync(path.join(f.dirs.smr, "providers.local.json"), "utf8"));
local.providers.push(
  {
    id: "lumen",
    displayName: "Lumen (mock local model)",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${lumen.port}/v1`,
    allowedHosts: ["127.0.0.1"],
    local: true,
    auth: { type: "none" },
    billing: "local",
    models: [{ id: "coder-local", displayName: "Lumen Coder", contextWindow: 128000, maxOutput: 8192, input: ["text"], tools: true, tags: ["coding", "fast"], priority: 5 }],
  },
  {
    id: "freebie",
    displayName: "Freebie (mock free-tier aggregator)",
    protocol: "openai-chat",
    baseUrl: `http://127.0.0.1:${freebie.port}/v1`,
    allowedHosts: ["127.0.0.1"],
    auth: { type: "api-key", inject: "bearer", prompt: "Freebie key" },
    billing: "free",
    aggregator: true,
    trust: "untrusted",
    models: [{ id: "free-model", displayName: "Free Model", contextWindow: 128000, maxOutput: 8192, input: ["text"], tools: true, tags: ["coding", "fast"], priority: 1 }],
  },
);
writeFileSync(path.join(f.dirs.smr, "providers.local.json"), JSON.stringify(local), { mode: 0o600 });

// The operator's real repository for the run: a git copy of the CRM twin.
const crm = path.join(f.dirs.root, "crm-repo");
cpSync(path.join(BENCH, "crm"), crm, { recursive: true });
const gitEnv = { ...process.env, HOME: f.dirs.home, GIT_AUTHOR_NAME: "Op", GIT_AUTHOR_EMAIL: "op@example.com", GIT_COMMITTER_NAME: "Op", GIT_COMMITTER_EMAIL: "op@example.com" };
const git = (...args) => execFileSync("git", args, { cwd: crm, env: gitEnv, encoding: "utf8" }).trim();
git("init", "--quiet");
git("add", "-A");
git("commit", "--quiet", "-m", "crm base");
git("remote", "add", "origin", "https://example.invalid/robbie/crm.git");
const baseHead = git("rev-parse", "HEAD");

const env = { ...f.env, ...(bins.opencode ? { SMR_OPENCODE_BIN: bins.opencode } : {}), ...(bins["hermes-agent"] ? { SMR_HERMES_BIN: bins["hermes-agent"] } : {}), ...(bins["claude-code"] ? { SMR_CLAUDE_BIN: bins["claude-code"] } : {}) };
for (const name of ["HTTPS_PROXY", "HTTP_PROXY", "NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE"]) if (process.env[name]) env[name] = process.env[name];
const smr = (args, options = {}) => f.smr(args, { ...options, extraEnv: { ...env, ...(options.extraEnv || {}) } });

function audit() {
  return readFileSync(path.join(f.dirs.smr, "audit.jsonl"), "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

const outcomes = () => audit().filter((record) => record.type === "route.outcome");

async function chat(content, { model = "smr/auto", tools = true } = {}) {
  const before = outcomes().length;
  const response = await fetch(`${await f.base()}/v1/chat/completions`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      model,
      messages: [{ role: "user", content }],
      ...(tools ? { tools: [{ type: "function", function: { name: "edit_file", description: "edit", parameters: { type: "object", properties: {} } } }] } : {}),
    }),
  });
  const body = await response.json();
  // The router appends the outcome record just after the response ends; wait
  // for this request's record rather than reading the previous one.
  for (let waited = 0; outcomes().length <= before && waited < 5000; waited += 25) await new Promise((done) => setTimeout(done, 25));
  const outcome = outcomes().at(-1);
  const decision = audit().find((record) => record.hash === outcome.decisionHash);
  return { status: response.status, body, outcome, decision };
}

function taskRun(harness, taskDir, extra = []) {
  const dir = path.join(BENCH, "tasks", taskDir);
  const check = existsSync(path.join(dir, "check-command.txt")) ? readFileSync(path.join(dir, "check-command.txt"), "utf8").trim() : "node --test";
  return smr(["task", "run", "--harness", harness, "--repo", crm, "--task-file", path.join(dir, "task.md"), "--check", check, "--check-dir", path.join(dir, "check"), "--timeout-min", "4", "--json", ...extra], { allowFail: true });
}

function reportOf(result) {
  const start = result.stdout.indexOf("\n{");
  if (start === -1) throw new Error(`no JSON report in output:\n${result.stdout}\n${result.stderr}`);
  return JSON.parse(result.stdout.slice(start + 1));
}

const runs = {};

try {
  await r.step("setup: approve providers, verify models, open-harness preset, start", async () => {
    await f.bootstrap({ approve: ["alpha", "beta", "lumen"], keys: ["alpha", "beta"] });
    await smr(["policy", "preset", "open-harness"]);
    await smr(["start"], { passphraseFd: true });
    for (const slug of ["alpha/m-chat", "beta/m-claude", "lumen/coder-local"]) await smr(["test-model", slug, "--live", "--yes"]);
    return "lumen approved without a key (local)";
  });

  await r.step("routine task routes to the $0 local model and is logged with model, reason and cost", async () => {
    const { status, outcome, decision } = await chat("Add a helper that formats US phone numbers for the contact card.");
    if (status !== 200) throw new Error(`status ${status}`);
    if (outcome.servedBy !== "lumen/coder-local") throw new Error(`served by ${outcome.servedBy}`);
    if (outcome.cost?.usd !== 0 || outcome.cost?.source !== "local-model") throw new Error(`cost ${JSON.stringify(outcome.cost)}`);
    if (!decision.stages.recommendation.reason) throw new Error("no reason recorded");
    return `${decision.stages.intent.taskClass} → ${outcome.servedBy}, $0 (${outcome.cost.source}); why: ${decision.stages.recommendation.reason}`;
  });

  await r.step("hard task (money, credentials) stays on the frontier model", async () => {
    const { status, outcome, decision } = await chat("Rotate the API keys the payment webhook uses and update the refund logic.");
    if (status !== 200) throw new Error(`status ${status}`);
    if (decision.stages.intent.taskClass !== "hard") throw new Error(`class ${decision.stages.intent.taskClass}`);
    if (outcome.servedBy !== "beta/m-claude") throw new Error(`served by ${outcome.servedBy}`);
    return `${decision.stages.intent.signals.join("; ")} → ${outcome.servedBy}`;
  });

  await r.step("untrusted free aggregator: no batch tap, no traffic; tap is counted and runs out", async () => {
    let run = f.pty(["provider", "approve", "freebie"], [
      { expect: "Vault passphrase", send: `${f.passphrase}\n` },
      { expect: "Type freebie to approve", send: "freebie\n" },
    ]);
    if (run.code !== 0) throw new Error(`approve failed:\n${run.transcript}`);
    if (!/untrusted/.test(run.transcript)) throw new Error("approve prompt did not say the provider is untrusted");
    run = f.pty(["key", "set", "freebie"], [
      { expect: "Vault passphrase", send: `${f.passphrase}\n` },
      { expect: "input hidden\\): ", send: `${freeKey}\n` },
      { expect: "Type freebie to approve", send: "freebie\n" },
    ]);
    if (run.code !== 0) throw new Error(`key set failed:\n${run.transcript}`);
    const verifyWithoutTap = await smr(["test-model", "freebie/free-model", "--live", "--yes"], { allowFail: true });
    if (verifyWithoutTap.code === 0) throw new Error("verification reached an untrusted provider without a batch tap");
    if (freebie.state.requests.length) throw new Error(`${freebie.state.requests.length} request(s) reached freebie without a tap`);
    const tap = (requests) => f.pty(["provider", "batch", "freebie", "--requests", String(requests), "--hours", "1"], [
      { expect: "Vault passphrase", send: `${f.passphrase}\n` },
      { expect: "Type freebie to approve", send: "freebie\n" },
    ]);
    if ((run = tap(30)).code !== 0) throw new Error(`batch tap failed:\n${run.transcript}`);
    await smr(["test-model", "freebie/free-model", "--live", "--yes"]);
    const routine = await chat("Add a helper that formats US phone numbers for the contact card.");
    if (routine.outcome.servedBy !== "lumen/coder-local") throw new Error(`routine went to ${routine.outcome.servedBy}; local should outrank free`);
    if ((run = tap(2)).code !== 0) throw new Error(`second batch tap failed:\n${run.transcript}`);
    const first = await chat("Say hi.", { model: "smr/freebie/free-model", tools: false });
    const second = await chat("Say hi.", { model: "smr/freebie/free-model", tools: false });
    const third = await chat("Say hi.", { model: "smr/freebie/free-model", tools: false });
    if (first.status !== 200 || second.status !== 200) throw new Error(`explicit picks within the batch: ${first.status}, ${second.status}`);
    if (third.status !== 403 || !/batch/.test(JSON.stringify(third.body))) throw new Error(`third request: ${third.status} ${JSON.stringify(third.body)}`);
    if (first.outcome.cost?.usd !== 0 || first.outcome.trust !== "untrusted") throw new Error(`outcome ${JSON.stringify(first.outcome)}`);
    const hardAuto = await chat("Draft the cold email campaign for Q4 outreach.");
    if (hardAuto.outcome.servedBy === "freebie/free-model" || hardAuto.outcome.servedBy === "lumen/coder-local") throw new Error(`hard task auto-routed to ${hardAuto.outcome.servedBy}`);
    const grant = first.decision.stages.authorization.basis.find((entry) => entry.provider === "freebie")?.batchGrant;
    if (!grant) throw new Error(`no batch grant in the authorization: ${JSON.stringify(first.decision.stages.authorization)}`);
    return `no tap → 0 requests reached it; batch of 2 → 2 served under ${grant}, 3rd refused (${String(third.body.error?.message || "").slice(0, 70)}…); hard task → ${hardAuto.outcome.servedBy}`;
  });

  const plan = [
    ["opencode", "01-normalize-email"],
    ["opencode", "04-advance-stage-tests"],
    ["hermes-agent", "02-discount-bug"],
    ["hermes-agent", "03-stage-filter"],
    ["claude-code", "05-weekly-digest"],
  ];
  for (const [harness, taskDir] of plan) {
    if (!bins[harness]) {
      r.skip(`${harness} completes ${taskDir} in a twin at $0`, `no ${harness} binary`);
      continue;
    }
    await r.step(`${harness} completes ${taskDir} in a twin at $0 (scripted model)`, async () => {
      const result = await taskRun(harness, taskDir);
      const report = reportOf(result);
      runs[`${harness}:${taskDir}`] = report;
      if (!report.check?.passed) throw new Error(`check failed:\n${report.check?.outputTail}\nharness stderr:\n${report.process.stderrTail}\nstdout:\n${report.process.stdoutTail}`);
      const models = Object.keys(report.router.models);
      if (!models.length || models.some((model) => model !== "lumen/coder-local")) throw new Error(`served by ${JSON.stringify(report.router.models)}`);
      if (report.router.costUsd !== 0 || !report.router.costKnown) throw new Error(`cost ${report.router.costUsd} known=${report.router.costKnown}`);
      if (report.router.turns.some((turn) => !turn.reason || !turn.decisionHash)) throw new Error("a turn has no recorded reason or decision");
      return `${report.router.served} turns on lumen/coder-local, $0, ${(report.process.durationMs / 1000).toFixed(1)}s, ${report.change.files.map((file) => file.file).join(", ")}`;
    });
  }

  const anyRun = Object.values(runs)[0];
  if (anyRun) {
    await r.step("the twin never touched the real repository and cannot push", async () => {
      if (git("rev-parse", "HEAD") !== baseHead) throw new Error("HEAD moved");
      if (git("status", "--porcelain")) throw new Error(`working tree changed:\n${git("status", "--porcelain")}`);
      for (const report of Object.values(runs)) {
        const remotes = execFileSync("git", ["remote"], { cwd: path.join(report.twin.root, "work"), encoding: "utf8" }).trim();
        if (remotes) throw new Error(`twin ${report.runId} has remote ${remotes}`);
      }
      return `HEAD ${baseHead.slice(0, 8)} unchanged, working tree clean, ${Object.keys(runs).length} twins without a remote`;
    });

    await r.step("promote is Robbie's tap: refused without the word, then a local branch only", async () => {
      const runId = anyRun.runId;
      let run = f.pty(["task", "promote", runId], [{ expect: "Type PROMOTE", send: "no\n" }]);
      if (run.code === 0) throw new Error("promote went through without the tap");
      if (git("branch", "--list", `solomon/${runId}`)) throw new Error("a branch appeared without the tap");
      run = f.pty(["task", "promote", runId], [{ expect: "Type PROMOTE", send: "PROMOTE\n" }]);
      if (run.code !== 0) throw new Error(`promote failed:\n${run.transcript}`);
      if (!git("branch", "--list", `solomon/${runId}`)) throw new Error("no branch after promote");
      if (git("rev-parse", "HEAD") !== baseHead || git("status", "--porcelain")) throw new Error("promote changed the working tree");
      const changed = git("diff", "--name-only", baseHead, `solomon/${runId}`);
      if (/hidden-|check-mutation/.test(changed)) throw new Error(`hidden check files leaked into the promoted branch: ${changed}`);
      const again = f.pty(["task", "promote", runId], [{ expect: "Type PROMOTE", send: "PROMOTE\n" }]);
      if (again.code === 0) throw new Error("a run was promoted twice");
      return `branch solomon/${runId} (${changed.split("\n").join(", ")}); working tree untouched; no push`;
    });
  } else {
    r.skip("twin isolation and promote", "no harness binary ran");
  }

  if (bins.opencode) {
    await r.step("a hard instruction inside a harness run goes to the frontier model; a failed check cannot be promoted", async () => {
      const taskFile = path.join(f.dirs.root, "hard-task.md");
      writeFileSync(taskFile, "Review the payment refund flow in src/deals.js and change the authorization logic so refunds over $500 need a manager.\n");
      const result = await smr(["task", "run", "--harness", "opencode", "--repo", crm, "--task-file", taskFile, "--check", "node --test", "--check-dir", path.join(BENCH, "tasks", "02-discount-bug", "check"), "--timeout-min", "4", "--json"], { allowFail: true });
      const report = reportOf(result);
      const models = Object.keys(report.router.models);
      if (models.includes("lumen/coder-local") || models.includes("freebie/free-model")) throw new Error(`hard run touched ${models}`);
      if (!report.router.turns.every((turn) => turn.taskClass === "hard")) throw new Error(`classes ${JSON.stringify(report.router.classes)}`);
      if (report.check.passed) throw new Error("the stand-in frontier model should not have passed the hidden check");
      const promote = f.pty(["task", "promote", report.runId], [{ expect: "Type PROMOTE", send: "PROMOTE\n" }]);
      if (promote.code === 0 || !/did not pass its check/.test(promote.transcript)) throw new Error(`promote of a failed run: ${promote.code}\n${promote.transcript}`);
      return `${report.router.served} turns, all hard → ${models.join(", ")}; failed run refused at promote`;
    });

    await r.step("bench: same tasks through two harnesses, measured and attributed to the serving model", async () => {
      const runsSpec = bins["hermes-agent"] ? "opencode,hermes-agent" : "opencode";
      const result = await smr(["bench", "open-harness", "--runs", runsSpec, "--tasks", "01,02", "--timeout-min", "4", "--label", "plumbing (scripted model)"]);
      const benchDir = path.join(f.dirs.smr, "bench");
      const file = readdirSync(benchDir).find((name) => name.endsWith(".json"));
      const bench = JSON.parse(readFileSync(path.join(benchDir, file), "utf8"));
      for (const row of bench.summary) {
        if (row.invalid || !row.attempts) throw new Error(`${row.harness}: ${row.invalid} run(s) no model answered\n${result.stdout}`);
        if (row.passed !== row.attempts) throw new Error(`${row.harness}: ${row.passed}/${row.attempts}\n${result.stdout}`);
        if (Object.keys(row.servedBy).join() !== "lumen/coder-local") throw new Error(`served by ${JSON.stringify(row.servedBy)}`);
      }
      if (!audit().some((record) => record.type === "bench.completed" && record.benchId === bench.benchId)) throw new Error("no bench.completed audit record");
      return bench.summary.map((row) => `${row.harness} ${row.passed}/${row.attempts} on ${Object.keys(row.servedBy)} $${row.costUsd}`).join("; ");
    });
  } else {
    r.skip("hard routing inside a run, failed-check promote, bench", "no opencode binary");
  }

  await r.step("audit chain verifies; every run is on it; no credential in any run artifact", async () => {
    const verify = await smr(["audit", "verify"]);
    const records = audit();
    for (const report of Object.values(runs)) {
      if (!records.some((record) => record.type === "harness.task" && record.runId === report.runId)) throw new Error(`no harness.task for ${report.runId}`);
    }
    const secrets = [...Object.values(f.sentinel), freeKey];
    const offenders = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        const full = path.join(dir, name);
        const stat = statSync(full);
        if (stat.isDirectory()) walk(full);
        else if (stat.size < 20_000_000) {
          const content = readFileSync(full, "latin1");
          if (secrets.some((secret) => content.includes(secret))) offenders.push(full);
        }
      }
    };
    walk(f.dirs.smr);
    if (offenders.length) throw new Error(`credential found in ${offenders.join(", ")}`);
    return verify.stdout.trim().split("\n").at(-1);
  });
} finally {
  await f.cleanup();
  await Promise.all([lumen.close(), freebie.close()]);
}

process.exit(r.finish());
