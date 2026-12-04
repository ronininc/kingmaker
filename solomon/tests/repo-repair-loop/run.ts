#!/usr/bin/env tsx
// REPO REPAIR LOOP — generate → apply (edits) → run the repo's OWN tests → feed back the ACTUAL
// failing output → retry, with an honest terminal status.
//
// Reuses the git fixture pattern from tests/repo-codegen-bridge. The generator is a deterministic
// fake that only produces the correct fix once the feedback it receives contains the failing
// assertion's own text — so a pass here proves the real test output reached the generator (the
// feedback is load-bearing), not that the fake was always right.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-repair-loop-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_LOCAL_CODING_MODEL;

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function git(cwd: string, args: string[]): void {
  const r = spawnSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
}

const MATH = 'export function add(a, b) {\n  return a - b;\n}\n\nexport function sub(a, b) {\n  return a - b;\n}\n';
const ASSERTION_TEXT = 'add(2, 3) should be 5';

function makeRepo(withTests = true): string {
  const dir = mkdtempSync(join(tmpdir(), 'solomon-repair-repo-'));
  git(dir, ['init', '-q']);
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'math.js'), MATH);
  if (withTests) {
    mkdirSync(join(dir, 'test'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'fixture', type: 'module', scripts: { test: 'node --test' } }, null, 2));
    writeFileSync(join(dir, 'test', 'math.test.js'), `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add, sub } from '../src/math.js';\ntest('add', () => { assert.equal(add(2, 3), 5, '${ASSERTION_TEXT}'); });\ntest('sub', () => { assert.equal(sub(5, 3), 2); });\n`);
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'init']);
  return dir;
}

type Gen = import('../../server/src/runtime/repo-repair-loop.js').RepoRepairGenerator;
type GenInput = Parameters<Gen>[0];

const FIX = { path: 'src/math.js', old: 'export function add(a, b) {\n  return a - b;', new: 'export function add(a, b) {\n  return a + b;' };
const WRONG = { path: 'src/math.js', old: 'export function add(a, b) {\n  return a - b;', new: 'export function add(a, b) {\n  return a * b;' };
const AMBIGUOUS = { path: 'src/math.js', old: '  return a - b;', new: '  return a + b;' };
const prov = { modelGenerated: true, providerId: 'fake-feedback-keyed', note: 'deterministic fake' };

function feedbackKeyedGenerator(seen: GenInput[]): Gen {
  return async (input) => {
    seen.push(input);
    return { edits: [input.feedback?.includes(ASSERTION_TEXT) ? FIX : WRONG], provenance: prov };
  };
}

async function main(): Promise<void> {
  console.log('\n=== REPO REPAIR LOOP ===');
  const [{ initDb }, { createTenant }, { getLedgerForTenant }, { attachLocalRepository }, { openRepoEditSession }, loop, runner] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/ledger.js'),
    import('../../server/src/runtime/repo-attach-runtime.js'),
    import('../../server/src/runtime/repo-edit-runtime.js'),
    import('../../server/src/runtime/repo-repair-loop.js'),
    import('../../server/src/runtime/repo-test-runner.js'),
  ]);
  initDb();
  const t1 = `rl-a-${Date.now()}`;
  const t2 = `rl-b-${Date.now()}`;
  createTenant(t1, 'RL A', 'standard');
  createTenant(t2, 'RL B', 'standard');
  const repo = makeRepo(true);
  const bare = makeRepo(false);
  const attached = attachLocalRepository({ tenantId: t1, userId: 'op', localPath: repo });
  const attachedBare = attachLocalRepository({ tenantId: t1, userId: 'op', localPath: bare });
  assert.ok(attached.ok && attachedBare.ok);
  const open = (repoId: string): { sid: string; copy: string } => {
    const opened = openRepoEditSession({ tenantId: t1, userId: 'op', repoId });
    assert.ok(opened.ok);
    return opened.ok ? { sid: opened.session.id, copy: opened.session.copyPath } : { sid: '', copy: '' };
  };
  const repoId = attached.ok ? attached.repo.id : '';

  try {
    // RL-01..05 — feedback is LOAD-BEARING: no baseline → attempt 1 is blind and wrong → the ACTUAL
    // failing output comes back → attempt 2 is right → CONVERGED.
    const a = open(repoId);
    const seenA: GenInput[] = [];
    const conv = await loop.runRepoRepairLoop({ tenantId: t1, userId: 'op', sessionId: a.sid, goal: 'make add() add', runBaseline: false }, { generate: feedbackKeyedGenerator(seenA) });
    check('RL-01 CONVERGED on attempt 2 of 3', conv.status === 'CONVERGED' && conv.attempts.length === 2 && conv.keptChanges && conv.modelGenerated, `${conv.status} ${conv.reason}`);
    check('RL-02 attempt 1 was blind (no feedback) and its failing change was rolled back',
      seenA[0].feedback === null && conv.attempts[0].test?.passed === false && conv.attempts[0].rolledBack === true);
    check('RL-03 attempt 2 received the ACTUAL failing test output (assertion text + exit code), truncated-bounded',
      Boolean(seenA[1].feedback?.includes(ASSERTION_TEXT)) && /exit 1/.test(seenA[1].feedback ?? '') && (seenA[1].feedback?.length ?? 0) < 2600,
      seenA[1].feedback?.slice(0, 300));
    check('RL-04 attempt 2 was grounded in a numbered view of the file it had touched',
      /--- src\/math\.js \(lines 1-/.test(seenA[1].fileViews) && seenA[1].fileViews.includes('2|   return a - b;'), seenA[1].fileViews.slice(0, 120));
    check('RL-05 the working copy holds the fix, the diff shows it, the original repo is untouched',
      readFileSync(join(a.copy, 'src', 'math.js'), 'utf8').includes('return a + b;') && /\+\s+return a \+ b;/.test(conv.diff)
        && readFileSync(join(repo, 'src', 'math.js'), 'utf8') === MATH && conv.finalTest?.passed === true);

    // RL-06 — with a baseline run, attempt 1 is already grounded in the real failure.
    const b = open(repoId);
    const seenB: GenInput[] = [];
    const grounded = await loop.runRepoRepairLoop({ tenantId: t1, userId: 'op', sessionId: b.sid, goal: 'make add() add' }, { generate: feedbackKeyedGenerator(seenB) });
    check('RL-06 baseline failure grounds attempt 1 → CONVERGED in one attempt, baselinePassed=false',
      grounded.status === 'CONVERGED' && grounded.attempts.length === 1 && grounded.baselinePassed === false && Boolean(seenB[0].feedback?.includes(ASSERTION_TEXT)));

    // RL-07..08 — an always-wrong generator EXHAUSTS the budget; nothing unverified is left behind.
    const c = open(repoId);
    const exhausted = await loop.runRepoRepairLoop({ tenantId: t1, userId: 'op', sessionId: c.sid, goal: 'make add() add', maxAttempts: 3 },
      { generate: async () => ({ edits: [WRONG], provenance: prov }) });
    check('RL-07 EXHAUSTED after exactly 3 attempts, not a pass', exhausted.status === 'EXHAUSTED' && exhausted.attempts.length === 3 && exhausted.finalTest?.passed === false && !exhausted.modelGenerated);
    check('RL-08 every failed attempt was rolled back (keptChanges=false, copy == original, empty diff)',
      exhausted.keptChanges === false && readFileSync(join(c.copy, 'src', 'math.js'), 'utf8') === MATH && exhausted.filesChanged.length === 0);

    // RL-09 — an ambiguous edit is refused with an actionable message that becomes the next feedback.
    const d = open(repoId);
    const seenD: GenInput[] = [];
    const amb = await loop.runRepoRepairLoop({ tenantId: t1, userId: 'op', sessionId: d.sid, goal: 'make add() add', runBaseline: false },
      { generate: async (input) => { seenD.push(input); return { edits: [input.feedback?.includes('occurs 2 times') ? FIX : AMBIGUOUS], provenance: prov }; } });
    check('RL-09 MULTIPLE_MATCHES apply error (lines named) is fed back and the retry converges',
      amb.status === 'CONVERGED' && amb.attempts[0].applied === false && /occurs 2 times .*lines 2, 6/.test(amb.attempts[0].applyError ?? '') && amb.attempts[0].test === null,
      amb.attempts[0].applyError ?? '');

    // RL-10 — no acceptance signal → BLOCKED, the generator is never asked.
    const e = open(attachedBare.ok ? attachedBare.repo.id : '');
    let calledE = false;
    const noTests = await loop.runRepoRepairLoop({ tenantId: t1, userId: 'op', sessionId: e.sid, goal: 'x' }, { generate: async () => { calledE = true; return { edits: [FIX], provenance: prov }; } });
    check('RL-10 no test command → BLOCKED (never CONVERGED on no evidence)', noTests.status === 'BLOCKED' && /No test command/.test(noTests.reason) && !calledE);

    // RL-11 — the default generator with no sovereign local model → BLOCKED, no hosted fallback.
    const f = open(repoId);
    const noModel = await loop.runRepoRepairLoop({ tenantId: t1, userId: 'op', sessionId: f.sid, goal: 'make add() add' });
    check('RL-11 no local coding model → BLOCKED with an honest reason', noModel.status === 'BLOCKED' && /No sovereign local coding model/.test(noModel.reason) && noModel.attempts.length === 1);

    // RL-12 — tenant isolation.
    const cross = await loop.runRepoRepairLoop({ tenantId: t2, userId: 'op', sessionId: a.sid, goal: 'x' }, { generate: feedbackKeyedGenerator([]) });
    check('RL-12 another tenant cannot drive the loop on this session', cross.status === 'BLOCKED' && /No edit session/.test(cross.reason));

    // RL-13 — RepoTestResult now carries truncated real output.
    const baseRun = runner.runRepoEditSessionTests({ tenantId: t1, sessionId: c.sid });
    const cut = runner.truncateTestOutput('x'.repeat(10_000), 4000);
    check('RL-13 RepoTestResult carries the real test output, tail-truncated with an explicit marker',
      baseRun.ran && !baseRun.passed && baseRun.stdout.includes(ASSERTION_TEXT) && cut.truncated && cut.text.length < 4100 && /6000 earlier chars truncated/.test(cut.text));

    // RL-15 — the runTests contract takes a SYNC runner (unchanged callers / stubs) and an ASYNC one (the Universal
    // Builder's contained runner). Both drive the loop on the real test output, and the loop awaits the async one
    // (its answer arrives only after a timer, i.e. after the event loop turned) rather than reading a pending Promise.
    const syncCalls: string[] = [];
    const g = open(repoId);
    const viaSync = await loop.runRepoRepairLoop({ tenantId: t1, userId: 'op', sessionId: g.sid, goal: 'make add() add' },
      { generate: feedbackKeyedGenerator([]), runTests: (i) => { syncCalls.push(i.sessionId); return runner.runRepoEditSessionTests(i); } });
    const asyncCalls: string[] = [];
    let tickedBeforeAnswer = 0;
    const h = open(repoId);
    const viaAsync = await loop.runRepoRepairLoop({ tenantId: t1, userId: 'op', sessionId: h.sid, goal: 'make add() add' },
      { generate: feedbackKeyedGenerator([]), runTests: async (i) => {
        asyncCalls.push(i.sessionId);
        const result = runner.runRepoEditSessionTests(i);
        let ticked = false;
        setImmediate(() => { ticked = true; });
        await new Promise((resolve) => setTimeout(resolve, 20));
        if (ticked) tickedBeforeAnswer += 1;
        return result;
      } });
    check('RL-15 runTests may be sync (existing stubs) or async (the contained runner): both CONVERGE on the real output, the async answer is awaited',
      viaSync.status === 'CONVERGED' && viaSync.baseline?.ran === true && viaSync.baseline.passed === false && viaSync.finalTest?.passed === true && syncCalls.length === 2
      && viaAsync.status === 'CONVERGED' && viaAsync.baseline?.ran === true && viaAsync.baseline.passed === false && viaAsync.finalTest?.passed === true
      && typeof (viaAsync.finalTest as { then?: unknown }).then === 'undefined' && viaAsync.attempts[0].test?.stdout.includes('pass') === true
      && asyncCalls.length === 2 && tickedBeforeAnswer === 2,
      JSON.stringify([viaSync.status, viaSync.reason, syncCalls.length, viaAsync.status, viaAsync.reason, asyncCalls.length, tickedBeforeAnswer]));

    // RL-14 — audited.
    const audited = getLedgerForTenant(t1).filter((r: any) => JSON.stringify(r).includes('repo.repair_loop')).length;
    check('RL-14 every loop run is recorded in the tenant ledger', audited >= 6, `records=${audited}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(bare, { recursive: true, force: true });
  }

  console.log(`\nrepo-repair-loop ${passed}/15`);
  if (passed !== 15) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== REPO REPAIR LOOP: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
