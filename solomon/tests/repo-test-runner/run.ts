#!/usr/bin/env tsx
// REPO-TEST-RUNNER — the repo's OWN tests become a MEASURED self-extend signal, end to end.
//
// Proves the last automated link of Keystone A: attach a repo -> open an edit session (working copy)
// -> run the repo's own tests on the COPY -> feed pass/fail into assessSelfExtendReadiness. A passing
// run + a competent model trips ready; a failing run does not; fail-closed when there's no test
// command; the ORIGINAL repo is never touched by running the tests.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { attachLocalRepository } from '../../server/src/runtime/repo-attach-runtime.js';
import { openRepoEditSession } from '../../server/src/runtime/repo-edit-runtime.js';
import { runRepoEditSessionTests } from '../../server/src/runtime/repo-test-runner.js';
import { assessSelfExtendReadiness } from '../../server/src/runtime/completion-readiness.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void { assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`); console.log(`PASS ${label}`); passed += 1; }

function git(cwd: string, args: string[]): void {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}
function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'solomon-testrepo-'));
  git(dir, ['init', '-q']);
  writeFileSync(join(dir, 'index.js'), 'module.exports = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}
function porcelain(dir: string): string { return spawnSync('git', ['-C', dir, 'status', '--porcelain'], { encoding: 'utf8' }).stdout.trim(); }

async function main(): Promise<void> {
  console.log('\n=== REPO-TEST-RUNNER ===');
  initDb();
  const t = `rtr-${Date.now()}`;
  createTenant(t, 'RTR', 'standard');
  const repoDir = makeRepo();
  try {
    const attached = attachLocalRepository({ tenantId: t, userId: 'root-op', localPath: repoDir });
    assert.ok(attached.ok, 'precondition: attach');
    const repoId = attached.ok ? attached.repo.id : '';
    const opened = openRepoEditSession({ tenantId: t, userId: 'root-op', repoId });
    assert.ok(opened.ok, 'precondition: session');
    const sid = opened.ok ? opened.session.id : '';

    // RTR-01: a PASSING repo test command reports passed.
    const pass = runRepoEditSessionTests({ tenantId: t, sessionId: sid, testCommand: 'node -e process.exit(0)' });
    check('RTR-01 a passing repo test run reports passed', pass.ran === true && pass.passed === true && pass.exitCode === 0, pass.reason);

    // RTR-02: a FAILING repo test command reports failed (exit code carried).
    const fail = runRepoEditSessionTests({ tenantId: t, sessionId: sid, testCommand: 'node -e process.exit(1)' });
    check('RTR-02 a failing repo test run reports failed', fail.ran === true && fail.passed === false && fail.exitCode === 1);

    // RTR-03: no test command + no package.json test script -> fail-closed (ran=false), not a false pass.
    const none = runRepoEditSessionTests({ tenantId: t, sessionId: sid });
    check('RTR-03 no test command fails closed (never a false pass)', none.ran === false && none.passed === false);

    // RTR-04: running the tests never touches the ORIGINAL attached repo.
    check('RTR-04 the original repo is untouched by running tests', porcelain(repoDir) === '');

    // RTR-05: the measured result drives the self-extend gate — competent model + passing tests => READY.
    const readyWhenPass = assessSelfExtendReadiness({ modelName: 'qwen2.5-coder:7b', changeProduced: true, repoTestsPassed: pass.passed });
    check('RTR-05 competent model + measured passing tests => self-extend READY', readyWhenPass.ready === true);
    const notReadyWhenFail = assessSelfExtendReadiness({ modelName: 'qwen2.5-coder:7b', changeProduced: true, repoTestsPassed: fail.passed });
    check('RTR-05b competent model but measured FAILING tests => NOT ready', notReadyWhenFail.ready === false);

    // RTR-06: a bad session is refused.
    check('RTR-06 an unknown session fails closed', runRepoEditSessionTests({ tenantId: t, sessionId: 'nope', testCommand: 'node -e process.exit(0)' }).ran === false);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }

  console.log(`\nrepo-test-runner ${passed}/7`);
  if (passed !== 7) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== REPO-TEST-RUNNER: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
