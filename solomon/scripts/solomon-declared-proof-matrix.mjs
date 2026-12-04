import { spawnNpm } from './lib/npm-command.mjs';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = process.cwd();
// npm is npm.cmd on Windows and Node refuses to spawn a .cmd without a shell
// (EINVAL since CVE-2024-27980); spawnNpm resolves a spawnable form on every host.
const reportPath = path.join(root, '.test-runtime', 'proofs', 'declared-proof-matrix.json');
const timeoutMs = Math.max(30_000, Number(process.env.SOLOMON_DECLARED_PROOF_TIMEOUT_MS || 180_000));

const packages = [
  { scope: 'root', cwd: root, path: path.join(root, 'package.json') },
  { scope: 'server', cwd: path.join(root, 'server'), path: path.join(root, 'server', 'package.json') },
];

const explicitDeferrals = new Map([
  ['root:solomon:worker', 'Long-running worker service; not a terminating proof command.'],
  ['root:solomon:openaleph:bootstrap', 'Starts or mutates the OpenAleph service stack.'],
  ['root:solomon:microphone:live-proof', 'Requires supervised physical microphone input.'],
  ['root:solomon:recovery:production-drill', 'Requires the designated production recovery target.'],
  ['root:solomon:upstream-graph-intake', 'Downloads and mutates the upstream engine graph.'],
  ['root:solomon:smoke:packaged', 'Launches the packaged Solomon application.'],
  ['root:solomon:packaged-health-proof', 'Launches the packaged Solomon runtime.'],
  ['root:solomon:pilot:qualify', 'Launches the packaged flagship pilot.'],
  ['root:solomon:pilot:launch', 'Launches the packaged flagship pilot.'],
  ['root:solomon:pilot', 'Launches the packaged flagship pilot.'],
  ['root:solomon:validate:clean-install', 'Installs and launches a clean packaged application.'],
  ['root:solomon:ui-visual-qa', 'Launches the packaged application for visual QA.'],
  ['root:solomon:deployment-runtime-proof', 'Launches the packaged runtime.'],
  ['root:solomon:voice-hardware-qa', 'Requires supervised physical microphone input.'],
  ['root:solomon:manual-capture-smoke-proof', 'Requires supervised physical microphone input.'],
  ['root:solomon:shell-screenshots', 'Launches Electron to capture the application shell.'],
  ['root:solomon:interface-screenshot-gallery', 'Launches Electron to capture interface screenshots.'],
  ['root:solomon:governance-soak', 'Launches the packaged runtime for a soak session.'],
  ['root:solomon:soak-proof', 'Long-running soak proof; requires a separately bounded soak session.'],
  ['root:solomon:electron-repair', 'Mutates the local Electron installation.'],
  ['root:solomon:build-voice-runtime', 'Builds/downloads runtime dependencies rather than proving the current tree.'],
  ['root:solomon:bootstrap-foundation', 'Installs foundation engines and mutates local runtime dependencies.'],
  ['root:solomon:stage-browser-runtime', 'Stages a browser runtime and mutates packaged resources.'],
  ['root:solomon:promote-release', 'Promotes release state.'],
  ['root:solomon:release:build', 'Creates release artifacts.'],
  ['root:solomon:release:upload-win', 'Uploads a release artifact.'],
  ['root:solomon:release:verify-win', 'Requires the Windows release artifact/environment.'],
  ['root:solomon:release:cloudflare', 'Deploys to Cloudflare and requires user approval.'],
  ['root:solomon:release:cloudflare:validate', 'Consumes solomon-release-metadata.json, which is created only by the deferred release build; no release candidate exists to validate yet.'],
  ['root:solomon:release:full', 'Builds/uploads/deploys a release.'],
  ['root:test:google-workspace-live-readonly', 'Requires a live Google Workspace identity and credentials.'],
  ['root:test:installed-parity', 'Targets the installed application; installed-app testing remains supervised.'],
  ['root:test:build-determinism', 'Windows installer determinism requires a Windows packaging environment.'],
  ['root:solomon:doctor', 'The declared doctor is a Windows PowerShell diagnostic and cannot run on macOS.'],
  ['root:solomon:customer-zero-proof', 'Consumes and launches the packaged Solomon application.'],
  ['root:solomon:validate:internet-proof', 'Consumes and launches the packaged Solomon application.'],
  ['root:solomon:live-internet-validation', 'Consumes and launches the packaged Solomon application.'],
  ['root:solomon:internet-proof', 'Consumes and launches the packaged Solomon application.'],
  ['root:solomon:online-validation-proof', 'Consumes and launches the packaged Solomon application.'],
  ['root:solomon:shortcut-verification', 'Requires a clean Windows install and operator shortcut state.'],
  ['root:solomon:final-release-report', 'Consumes supervised package, runtime, shortcut, internet, visual, soak, and voice proof artifacts.'],
  ['root:solomon:customer-runtime-proof', 'Consumes the supervised packaged-runtime smoke report.'],
  ['root:test:internet-synthesis', 'Consumes supervised installed-runtime internet proof artifacts.'],
  ['root:solomon:readiness', 'Aggregates controlled package, hardware, and public-release proofs that remain supervised or environment-specific.'],
  ['root:solomon:readiness:controlled-validation', 'Aggregates controlled package and live-runtime proofs that remain supervised.'],
  ['root:test:codegen-agent-comparison', 'Requires an installed sovereign local coding model selected by the operator.'],
]);

const operationalSolomon = new Set([
  'solomon:manifest:source', 'solomon:manifest:dependencies', 'solomon:manifest:artifacts',
  'solomon:storage:scan', 'solomon:doctor', 'solomon:readiness',
  'solomon:readiness:controlled-validation', 'solomon:godot:doctor',
  'solomon:release:cloudflare:validate', 'solomon:foundation-inventory',
]);

const aggregateProofCommands = new Set(['launch:test']);

function isProofCommand(name) {
  if (aggregateProofCommands.has(name)) return true;
  if (name.startsWith('test:')) return true;
  if (!name.startsWith('solomon:')) return false;
  return /(?:proof|gate|audit|validate|validation|verification|readiness|doctor|report|manifest|scan|qualify|closure|version|chained-e2e)/.test(name)
    || operationalSolomon.has(name);
}

function redact(value) {
  return String(value || '')
    .replace(/((?:OPENAI|ANTHROPIC|GEMINI|GOOGLE|AZURE|CLOVER|CLOUDFLARE|GITHUB)[A-Z0-9_]*=)[^\s]+/gi, '$1REDACTED')
    .replace(/\b(?:sk|pk|eyJ)[-_A-Za-z0-9.]{20,}\b/g, 'REDACTED_TOKEN');
}

function tail(value, limit = 1800) {
  const clean = redact(value).trim();
  return clean.length <= limit ? clean : clean.slice(-limit);
}

// F20 fix: a proof's own declared outcome must never be inferred from an arbitrary
// substring match anywhere in a long, possibly-unrelated log. Priority order, matching
// the repository's own exit-code convention (tests/run-all-status.ts: 0=PASS, 2=SKIP,
// else FAIL) as the authority, with text scanning used ONLY where that convention
// itself is ambiguous:
//   1. A timeout is always FAIL.
//   2. Exit 0 is PASS, unconditionally — no text scanning at all. A disclosed sub-check
//      skip mentioned in passing inside an otherwise-successful run does not demote it;
//      only a genuine whole-suite prerequisite skip (exit code 2) can ever produce
//      DEFERRED. This also means a nested, unrelated field that happens to contain the
//      substring "FAIL" (this codebase's own "status" enums legitimately include values
//      like GOVERNED_VIA_WITH_FAIL_CLOSED and READ_FAILED, neither of which means the
//      run failed) can never masquerade as a failure at exit 0 — verified against a real
//      declared-proof-matrix run that surfaced exactly that false positive before this
//      fix landed.
//   3. Exit code 2 is the repository's reserved whole-suite prerequisite-skip signal. It
//      is trusted as DEFERRED only when BOTH: (a) no failure signal appears anywhere in
//      the run's output — a deferred/skip marker must never override or hide a real
//      failure in the SAME run — and (b) the run's own TERMINAL output (the tail, not an
//      incidental match anywhere in a long log) contains a machine-readable statement
//      that it did not run: a structured `"status"` field naming DEFERRED/SKIP, or the
//      repo's plain-text SKIP/SKIPPED self-skip banner. Failure detection is scoped to
//      this branch alone (not exit 0, not other nonzero codes) precisely because it is
//      the only ambiguous case: exit 2 could mean either "honest self-skip" (its
//      intended meaning) or "a sub-check failed and something forgot to say so
//      properly." The narrow failure markers below are an exact `"status":"FAIL"` value
//      (not a substring — an exact match doesn't share the enum-collision risk above)
//      plus a few well-established literal conventions used by non-JSON suites.
//   4. Any other nonzero exit is FAIL by default. There is no text-based reprieve — this
//      is the specific gap F20 closes: previously a broad DEFERRED-shaped regex could
//      downgrade ANY nonzero exit (not just exit 2) to DEFERRED, letting a real assertion
//      failure hide behind an unrelated "SKIPPED" note printed earlier in the same run.
export function classifyDeclaredProofResult({ code, timedOut, combined }) {
  if (timedOut) return 'FAIL';
  if (code === 0) return 'PASS';

  if (code === 2) {
    const declaresFailure = /(?:"status"\s*:\s*"FAIL"|BUILD:\s*FAIL|\[checkpoint\]\s*FAIL|\bFATAL:|\bFAIL:)/i.test(combined);
    if (declaresFailure) return 'FAIL';
    const terminal = combined.slice(-4000);
    const declaresWholeSuiteSkip =
      /"status"\s*:\s*"[^"]*(?:DEFERRED|SKIP(?:PED)?)[^"]*"/i.test(terminal)
      || /\b(?:DEFERRED|SKIP(?:PED)?|NOT_RUN)\b/i.test(terminal);
    return declaresWholeSuiteSkip ? 'DEFERRED' : 'FAIL';
  }

  return 'FAIL';
}

async function execute(entry) {
  const startedAt = new Date().toISOString();
  const runtimeRoot = path.resolve(root, '.test-runtime', 'declared-proof-matrix', entry.key.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
  rmSync(runtimeRoot, { recursive: true, force: true });
  mkdirSync(runtimeRoot, { recursive: true });
  // Long-running aggregates need more than the default per-proof budget or the matrix mis-FAILs
  // them as timeouts. completion-sprint-checkpoint spawns many sub-proofs (a legitimate slow
  // aggregate, not a hang — see the fail-triage), so it joins test:all / titan-media here.
  // The two sibling rollups (:all:core, :all:gated) drive the same ~200-suite
  // orchestrator as server:test:all and legitimately exceed the default per-proof
  // budget; without the same extended budget the matrix SIGKILLs them mid-run and
  // mislabels an in-progress aggregate as a timeout FAIL (exit null) rather than
  // letting it run to completion and report its true PASS/SKIP/FAIL status.
  const extendedTimeouts = {
    'server:test:all': 900_000,
    'server:test:all:core': 900_000,
    'server:test:all:gated': 900_000,
    'root:test:titan-media-production': 600_000,
    'root:test:completion-sprint-checkpoint': 600_000,
  };
  const extendedProofTimeoutMs = extendedTimeouts[entry.key] ?? timeoutMs;
  const commandTimeoutMs = Math.max(timeoutMs, extendedProofTimeoutMs);
  return await new Promise((resolve) => {
    const child = spawnNpm(['run', '--silent', entry.name], {
      cwd: entry.cwd,
      env: {
        ...process.env,
        SOLOMON_ALLOW_SUPERVISED_APP_LAUNCH: '0',
        SOLOMON_RUN_PACKAGE_GATES: 'false',
        SOLOMON_RUNTIME_ROOT: runtimeRoot,
        SOLOMON_ENV_PATH: path.join(runtimeRoot, '.env'),
        SOLOMON_DATA_DIR: path.join(runtimeRoot, 'data'),
        SOLOMON_SECURE_ROOT: path.join(runtimeRoot, 'secure'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    const collect = (current, chunk) => (current + chunk.toString()).slice(-64_000);
    child.stdout.on('data', (chunk) => { stdout = collect(stdout, chunk); });
    child.stderr.on('data', (chunk) => { stderr = collect(stderr, chunk); });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2_000).unref();
    }, commandTimeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ ...entry, status: 'FAIL', exitCode: null, startedAt, completedAt: new Date().toISOString(), evidenceSummary: tail(error.message) });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      // stderr first, stdout last: a well-behaved proof prints its real terminal
      // verdict (a status JSON, a SKIP banner) as its final stdout line right before
      // exiting, but trailing stderr noise from spawned child processes (deprecation
      // warnings, experimental-feature notices) can otherwise land after it and push
      // that verdict outside the classifier's terminal window. Verified against a real
      // declared-proof-matrix run where completion-sprint-checkpoint's genuine
      // "COMPLETION_SPRINT_CHECKPOINT_DEFERRED" summary — the last thing it printed to
      // stdout — was buried ~15KB before the end of stdout+stderr by trailing SQLite/
      // deprecation warnings on stderr.
      const combined = `${stderr}\n${stdout}`;
      const status = classifyDeclaredProofResult({ code, timedOut, combined });
      resolve({
        ...entry,
        status,
        exitCode: code,
        signal: signal || null,
        startedAt,
        completedAt: new Date().toISOString(),
        evidenceSummary: timedOut ? `Timed out after ${commandTimeoutMs}ms. ${tail(combined)}` : tail(combined),
      });
    });
  });
}

// Guard the CLI's side-effecting run (spawns every declared proof command and writes
// the report) so this module can be imported for classifyDeclaredProofResult alone —
// e.g. by tests/declared-proof-matrix-classifier — without executing the full matrix.
const isMainModule = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMainModule) {

const rawInventory = [];
for (const pkg of packages) {
  const parsed = JSON.parse(readFileSync(pkg.path, 'utf8'));
  for (const [name, command] of Object.entries(parsed.scripts || {})) {
    if (!name.startsWith('solomon:') && !name.startsWith('test:') && !aggregateProofCommands.has(name)) continue;
    rawInventory.push({ scope: pkg.scope, name, command, cwd: pkg.cwd, key: `${pkg.scope}:${name}` });
  }
}

// De-duplicate by resolved command. Several declared scripts are byte-identical
// aliases of a canonical proof (e.g. two names invoking the same node script).
// Executing each alias re-runs the same proof and inflates PASS/DEFERRED/total.
// Collapse identical commands within a scope to the FIRST (canonical) name and
// record the rest as aliases, so the matrix runs — and counts — each real proof
// exactly once. FAIL count is unaffected (aliases mirror an already-counted result).
const inventory = [];
const aliases = [];
const canonicalByCommand = new Map();
for (const entry of rawInventory) {
  const commandKey = `${entry.scope}␟${String(entry.command || '').trim()}`;
  const canonical = canonicalByCommand.get(commandKey);
  if (canonical) {
    aliases.push({ scope: entry.scope, name: entry.name, key: entry.key, aliasOf: canonical.key });
    continue;
  }
  canonicalByCommand.set(commandKey, entry);
  inventory.push(entry);
}

const recheckKeys = String(process.env.SOLOMON_DECLARED_PROOF_RECHECK_KEYS || '')
  .split(',')
  .map((value) => value.trim())
  .filter(Boolean);

if (recheckKeys.length > 0) {
  const prior = JSON.parse(readFileSync(reportPath, 'utf8'));
  const priorResults = Array.isArray(prior.results) ? [...prior.results] : [];
  for (const key of recheckKeys) {
    const entry = inventory.find((candidate) => candidate.key === key);
    if (!entry) throw new Error(`Unknown declared proof key: ${key}`);
    const replacement = await execute(entry);
    const index = priorResults.findIndex((candidate) => candidate.key === key);
    const stored = (({ cwd, ...result }) => result)(replacement);
    if (index >= 0) priorResults[index] = stored;
    else priorResults.push(stored);
    console.log(`DECLARED_PROOF ${replacement.status} ${key} exit=${replacement.exitCode}`);
  }
  const counts = { PASS: 0, FAIL: 0, DEFERRED: 0 };
  for (const result of priorResults) counts[result.status] += 1;
  const report = {
    ...prior,
    generatedAt: new Date().toISOString(),
    counts,
    releaseReady: counts.FAIL === 0 && counts.DEFERRED === 0,
    results: priorResults,
  };
  writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`DECLARED_PROOF_MATRIX ${JSON.stringify({ reportPath: path.relative(root, reportPath), ...counts, inventoryCount: report.inventoryCount, releaseReady: report.releaseReady })}`);
  process.exit(report.releaseReady ? 0 : 1);
}

const results = [];
for (const entry of inventory) {
  let result;
  if (entry.name === 'solomon:declared-proof-matrix') {
    result = { ...entry, status: 'DEFERRED', evidenceSummary: 'The matrix does not recursively execute itself.' };
  } else if (explicitDeferrals.has(entry.key)) {
    result = { ...entry, status: 'DEFERRED', evidenceSummary: explicitDeferrals.get(entry.key) };
  } else if (!isProofCommand(entry.name)) {
    result = { ...entry, status: 'DEFERRED', evidenceSummary: 'Operational Solomon command, not a terminating proof/test; execution would start or mutate runtime state.' };
  } else {
    result = await execute(entry);
  }
  results.push(result);
  console.log(`DECLARED_PROOF ${result.status} ${entry.key}${result.exitCode === undefined ? '' : ` exit=${result.exitCode}`}`);
}

const counts = { PASS: 0, FAIL: 0, DEFERRED: 0 };
for (const result of results) counts[result.status] += 1;
const report = {
  schemaVersion: '1.0.0',
  generatedAt: new Date().toISOString(),
  inventoryCount: inventory.length,
  aliasCount: aliases.length,
  counts,
  releaseReady: counts.FAIL === 0 && counts.DEFERRED === 0,
  results: results.map(({ cwd, ...result }) => result),
  aliases,
};
mkdirSync(path.dirname(reportPath), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`DECLARED_PROOF_MATRIX ${JSON.stringify({ reportPath: path.relative(root, reportPath), ...counts, inventoryCount: inventory.length, releaseReady: report.releaseReady })}`);
process.exit(report.releaseReady ? 0 : 1);

}
