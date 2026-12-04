#!/usr/bin/env tsx
// BOOTSTRAP-CORPUS RESUME GATE — the git provisioning step must be idempotent over an
// already-populated target dir, so a partially-completed multi-source entry can finish on retry.
//
// The bug: run('git', …) ran `git clone --depth 1 <url> <dest>/<repo>` UNCONDITIONALLY. A
// multi-source entry (e.g. spec-standards: 3 git repos) that failed partway leaves the repos it
// DID clone as populated dirs. On retry, `git clone` into a populated dir fails forever
// ("already exists and is not an empty directory") → r.status !== 0 → ok=false → no receipt is
// written → isDone() stays false → the entry can never complete. (The curl branch resumes with
// -C - and rsync is idempotent; only git was not.)
//
// The fix: when the target repo dir already exists non-empty, fast-forward it (`git -C <dir>
// pull --ff-only`) instead of re-cloning. This test clones a LOCAL source repo once (no network),
// then calls run() a second time against the already-populated target and asserts it does NOT
// fail with an "already exists" clone error — i.e. status 0.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { run } from '../../scripts/solomon-bootstrap-corpus.mjs';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function git(cwd: string, ...a: string[]): void {
  const r = spawnSync('git', a, { cwd, stdio: 'pipe' });
  if (r.status !== 0) throw new Error(`git ${a.join(' ')} failed: ${r.stderr?.toString() ?? ''}`);
}

function main(): void {
  // Skip cleanly if git is unavailable in the environment (the module has no other way to work).
  if (spawnSync('git', ['--version'], { stdio: 'ignore' }).status !== 0) {
    console.log('SKIP bootstrap-corpus-resume — git not available');
    return;
  }

  const root = mkdtempSync(join(tmpdir(), 'solomon-corpus-resume-'));

  // 1) Build a REAL local source repo so run('git', …) needs no network.
  const origin = join(root, 'cpython'); // basename becomes the cloned repo dir name
  mkdirSync(origin, { recursive: true });
  git(origin, 'init', '-q');
  git(origin, 'config', 'user.email', 'test@example.com');
  git(origin, 'config', 'user.name', 'Test');
  writeFileSync(join(origin, 'README.md'), 'hello corpus\n');
  git(origin, 'add', '-A');
  git(origin, 'commit', '-q', '-m', 'seed');

  const url = `file://${origin}`;
  const dest = join(root, 'node', 'cpython');
  const repoDir = join(dest, 'cpython'); // run() derives this from the url basename

  // 2) First provision — a clean clone. Must succeed and populate the repo dir.
  const first = run('git', url, dest);
  check('first git provision succeeds', first.status === 0, `status=${first.status}`);
  check('repo dir is populated after first run', readdirSync(repoDir).length > 0);

  // 3) FAILING-FIRST: with the old unconditional `git clone`, this second call clones into the
  //    already-populated repoDir and returns non-zero ("already exists"). The resumable fix makes
  //    it a `git -C <dir> pull --ff-only`, which is up-to-date → status 0.
  const second = run('git', url, dest);
  check('retry over populated dir does NOT fail (idempotent)', second.status === 0,
    `status=${second.status} — a non-zero here is the "already exists" clone failure the fix removes`);
  check('repo dir still intact after retry', readdirSync(repoDir).length > 0);

  console.log(`\nBOOTSTRAP_CORPUS_RESUME_OK ${JSON.stringify({ passed })}`);
}

main();
