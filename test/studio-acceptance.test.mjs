// Fail-closed rules of scripts/studio-acceptance.mjs (see docs/STUDIO-ACCEPTANCE-RUNBOOK.md):
// bad flags exit 2, a wrong pin or a dirty tracked tree stops at preflight, and --quick never yields a pass.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PINNED_COMMIT, SCHEMA, parseArgs, summarizeReceipts } from '../scripts/studio-acceptance.mjs';

const SCRIPT = fileURLToPath(new URL('../scripts/studio-acceptance.mjs', import.meta.url));

test('parseArgs: defaults, flags, --help, and an error for an unknown flag or a flag with no value', () => {
  const d = parseArgs([]);
  assert.equal(d.error, undefined); assert.equal(d.pin, PINNED_COMMIT); assert.equal(d.quick, false);
  assert.equal(d.allowOtherPlatform, false); assert.equal(d.minFreeGb, 20); assert.match(d.out, /kingmaker-studio-receipts/);
  assert.equal(parseArgs(['--help']).help, true);
  assert.equal(parseArgs(['--quick', '--allow-other-platform']).quick, true);
  assert.match(parseArgs(['--nope']).error, /unknown option: --nope/);
  assert.match(parseArgs(['--out']).error, /missing value for --out/);
  assert.match(parseArgs(['--out', '/tmp/r', '--min-free-gb']).error, /missing value for --min-free-gb/);
  assert.deepEqual(parseArgs(['--out', '/tmp/r', '--pin', 'abc', '--min-free-gb', '5']).out, '/tmp/r');
});

test('summarizeReceipts: pass only when every required receipt is a pass', () => {
  const pass = (id) => ({ id, required: true, status: 'pass' });
  const allGood = summarizeReceipts([pass('preflight'), { id: 'doctor', required: false, status: 'blocked' }, pass('installed-app')]);
  assert.deepEqual(allGood, { verdict: 'pass', complete: true, failures: [] });
  // --quick: the required full-suite step is skipped, so the run is NOT a pass.
  const quick = summarizeReceipts([pass('preflight'), { id: 'full-suite', required: true, status: 'skipped' }]);
  assert.deepEqual(quick, { verdict: 'fail', complete: false, failures: [{ id: 'full-suite', status: 'skipped' }] });
  // A required blocked step (e.g. the installed app is missing) also fails.
  const blocked = summarizeReceipts([pass('preflight'), { id: 'installed-app', required: true, status: 'blocked' }]);
  assert.equal(blocked.verdict, 'fail'); assert.equal(blocked.complete, false);
});

// A throwaway git checkout that holds only the script and a package.json, so these tests do not depend on the
// state of this checkout. The script uses only Node built-ins, so a copy runs the same preflight against it.
function makeRepo(t) {
  const root = mkdtempSync(join(tmpdir(), 'km-studio-acceptance-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'scripts'));
  copyFileSync(SCRIPT, join(root, 'scripts', 'studio-acceptance.mjs'));
  writeFileSync(join(root, 'package.json'), '{"name":"t","version":"0.0.0-test"}\n');
  const git = (...a) => execFileSync('git', a, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('add', '-A');
  git('-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '-m', 'init');
  return { root, head: git('rev-parse', 'HEAD') };
}

function runScript(root, args) {
  return spawnSync(process.execPath, ['scripts/studio-acceptance.mjs', ...args], { cwd: root, encoding: 'utf8', timeout: 30_000 });
}

const manifestOf = (out) => JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));

test('bad flags exit 2 with a clear message and write nothing', (t) => {
  const { root } = makeRepo(t);
  const out = join(root, 'r-bad');
  const unknown = runScript(root, ['--out', out, '--nope']);
  assert.equal(unknown.status, 2); assert.match(unknown.stderr, /unknown option: --nope/);
  const missing = runScript(root, ['--out']);
  assert.equal(missing.status, 2); assert.match(missing.stderr, /missing value for --out/);
  assert.equal(existsSync(out), false);
});

test('a wrong pin stops at preflight with exit 1 and writes only the preflight receipt', (t) => {
  const { root, head } = makeRepo(t);
  const out = join(root, 'r-pin');
  const r = runScript(root, ['--out', out, '--allow-other-platform', '--quick', '--pin', '0'.repeat(40)]);
  assert.equal(r.status, 1); assert.match(r.stderr, /preflight failed; stopping before any build or test/);
  const m = manifestOf(out);
  assert.equal(m.schema, SCHEMA); assert.equal(m.verdict, 'fail'); assert.equal(m.complete, false);
  assert.deepEqual(m.failures, [{ id: 'preflight', status: 'fail' }]);
  assert.deepEqual(m.receipts.map((x) => [x.id, x.status]), [['preflight', 'fail']]);
  const checks = m.receipts[0].checks;
  assert.equal(checks.headMatchesPin, false); assert.equal(checks.trackedTreeClean, true);
  assert.notEqual(head, '0'.repeat(40));
  assert.equal(existsSync(join(out, 'logs', 'build-payload.stdout.txt')), false, 'no build or test ran');
});

test('a dirty tracked tree stops at preflight even with the right pin', (t) => {
  const { root, head } = makeRepo(t);
  writeFileSync(join(root, 'package.json'), '{"name":"t","version":"0.0.0-test"}\n\n'); // tracked change, still valid JSON
  const out = join(root, 'r-dirty');
  const r = runScript(root, ['--out', out, '--allow-other-platform', '--quick', '--pin', head]);
  assert.equal(r.status, 1);
  const m = manifestOf(out);
  assert.equal(m.verdict, 'fail');
  assert.deepEqual(m.receipts.map((x) => x.id), ['preflight']);
  assert.equal(m.receipts[0].checks.headMatchesPin, true);
  assert.equal(m.receipts[0].checks.trackedTreeClean, false);
  assert.equal(m.receipts[0].checks.studioHost, undefined, '--allow-other-platform removes the Studio host check');
  assert.ok(m.host.trackedChanges.some((l) => l.includes('package.json')));
});
