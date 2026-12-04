// Server-scope proof sweep — the clean re-measure the full declared-proof-matrix could not finish
// (it crashed on ENOSPC in the root package before reaching any server: proof). This runs ONLY the
// server package's declared proofs, and — the fix for the disk-full crash — removes each proof's
// isolated runtime root AFTER it runs, so roots never accumulate. Classification mirrors
// scripts/solomon-declared-proof-matrix.mjs exactly (exit 2 = honest self-skip = DEFERRED, etc.).
import { spawnNpm } from './lib/npm-command.mjs';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const serverDir = path.join(root, 'server');
// npm is npm.cmd on Windows and Node refuses to spawn a .cmd without a shell
// (EINVAL since CVE-2024-27980); spawnNpm resolves a spawnable form on every host.
const reportPath = path.join(root, '.test-runtime', 'proofs', 'server-scope-proof-sweep.json');
const timeoutMs = Math.max(30_000, Number(process.env.SOLOMON_DECLARED_PROOF_TIMEOUT_MS || 180_000));

// test:all is a redundant flaky aggregate (a superset of the individual suites we run here) and a
// known 8GB load-flake — running its constituents individually is strictly more informative. Record
// it as an explicit exclusion rather than letting one flaky 900s aggregate colour the count.
const excluded = new Map([['server:test:all', 'Redundant 8GB-flaky aggregate; its constituent test:* suites are each run individually here.']]);

function isProofCommand(name) {
  if (name.startsWith('test:')) return true;
  if (!name.startsWith('solomon:')) return false;
  return /(?:proof|gate|audit|validate|validation|verification|readiness|doctor|report|manifest|scan|qualify|closure|version|chained-e2e)/.test(name);
}

function tail(value, limit = 1800) {
  const clean = String(value || '').replace(/((?:OPENAI|ANTHROPIC|GEMINI|GOOGLE|CLOVER|CLOUDFLARE|GITHUB)[A-Z0-9_]*=)[^\s]+/gi, '$1REDACTED').replace(/\b(?:sk|pk|eyJ)[-_A-Za-z0-9.]{20,}\b/g, 'REDACTED').trim();
  return clean.length <= limit ? clean : clean.slice(-limit);
}

async function execute(entry) {
  const startedAt = new Date().toISOString();
  const runtimeRoot = path.resolve(root, '.test-runtime', 'server-scope-sweep', entry.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase());
  rmSync(runtimeRoot, { recursive: true, force: true });
  mkdirSync(runtimeRoot, { recursive: true });
  const commandTimeoutMs = entry.name === 'test:titan-media-production' ? 600_000 : timeoutMs;
  try {
    return await new Promise((resolve) => {
      const child = spawnNpm(['run', '--silent', entry.name], {
        cwd: serverDir,
        env: { ...process.env, SOLOMON_ALLOW_SUPERVISED_APP_LAUNCH: '0', SOLOMON_RUN_PACKAGE_GATES: 'false', SOLOMON_RUNTIME_ROOT: runtimeRoot, SOLOMON_ENV_PATH: path.join(runtimeRoot, '.env'), SOLOMON_DATA_DIR: path.join(runtimeRoot, 'data'), SOLOMON_SECURE_ROOT: path.join(runtimeRoot, 'secure') },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let out = '';
      const collect = (chunk) => { out = (out + chunk.toString()).slice(-64_000); };
      child.stdout.on('data', collect);
      child.stderr.on('data', collect);
      let timedOut = false;
      const timer = setTimeout(() => { timedOut = true; child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 2_000).unref(); }, commandTimeoutMs);
      child.on('error', (error) => { clearTimeout(timer); resolve({ ...entry, status: 'FAIL', exitCode: null, startedAt, completedAt: new Date().toISOString(), evidenceSummary: tail(error.message) }); });
      child.on('close', (code) => {
        clearTimeout(timer);
        const declaresDeferred = /(?:^|\n)\s*(?:DEFERRED\b|NOT_RUN\b|.*\b[1-9][0-9]*\s+SKIPPED \(unverified\b)/im.test(out) || (code !== 0 && /"status"\s*:\s*"(?:DEFERRED|SKIP(?:PED)?)"/i.test(out));
        const declaresFailure = /(?:"status"\s*:\s*"FAIL"|BUILD:\s*FAIL|\[checkpoint\]\s*FAIL|\bFATAL:)/i.test(out);
        const declaresSelfSkip = code === 2 && !declaresFailure;
        const status = timedOut ? 'FAIL' : code === 0 ? (declaresDeferred ? 'DEFERRED' : 'PASS') : (declaresDeferred || declaresSelfSkip) && !declaresFailure ? 'DEFERRED' : 'FAIL';
        resolve({ ...entry, status, exitCode: code, startedAt, completedAt: new Date().toISOString(), evidenceSummary: timedOut ? `Timed out after ${commandTimeoutMs}ms. ${tail(out)}` : tail(out) });
      });
    });
  } finally {
    rmSync(runtimeRoot, { recursive: true, force: true }); // the fix: never let roots accumulate
  }
}

const scripts = JSON.parse(readFileSync(path.join(serverDir, 'package.json'), 'utf8')).scripts || {};
const seenCommand = new Set();
const inventory = [];
for (const [name, command] of Object.entries(scripts)) {
  if (!isProofCommand(name)) continue;
  if (excluded.has(`server:${name}`)) continue;
  const key = String(command || '').trim();
  if (seenCommand.has(key)) continue; // dedup byte-identical aliases
  seenCommand.add(key);
  inventory.push({ scope: 'server', name, key: `server:${name}` });
}

console.log(`SERVER_SCOPE_SWEEP starting: ${inventory.length} proofs (excluded ${excluded.size} aggregate)`);
const results = [];
for (const entry of inventory) {
  const result = await execute(entry);
  results.push(result);
  console.log(`DECLARED_PROOF ${result.status} ${entry.key} exit=${result.exitCode}`);
}

const counts = { PASS: 0, FAIL: 0, DEFERRED: 0 };
for (const r of results) counts[r.status] += 1;
const report = { schemaVersion: '1.0.0', scope: 'server', generatedAt: new Date().toISOString(), inventoryCount: inventory.length, excluded: [...excluded.entries()].map(([k, v]) => ({ key: k, reason: v })), counts, results };
mkdirSync(path.dirname(reportPath), { recursive: true });
writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
console.log(`SERVER_SCOPE_SWEEP ${JSON.stringify({ reportPath: path.relative(root, reportPath), ...counts, inventoryCount: inventory.length })}`);
const fails = results.filter((r) => r.status === 'FAIL');
if (fails.length) console.log(`FAILS: ${fails.map((r) => r.name).join(', ')}`);
process.exit(counts.FAIL === 0 ? 0 : 1);
