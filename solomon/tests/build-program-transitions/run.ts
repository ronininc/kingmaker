#!/usr/bin/env tsx
// BUILD PROGRAM TRANSITIONS — acceptance proof.
//
// build-program-queue-runtime.ts had statuses but no transition function: programs were written QUEUED and
// sat there forever, and nothing consumed the queue. This proves the governed state machine under real
// SQLite mutation:
//   * the legal walk QUEUED → IN_PROGRESS → READY_FOR_REVIEW → COMPLETE, each step audited
//   * illegal transitions are REFUSED (and audited) and change nothing
//   * COMPLETE requires a validation receipt for THIS program whose proofs ALL passed — no fake PASS
//   * a FOUNDER_REVIEW gate blocks start; the queue consumer skips gated work and claims FIFO
//   * every refusal is on the verifiable audit chain.

import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-build-program-transitions-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';

const TENANT = 'tenant-build-program-transitions';
const WORKER = 'kingmaker-worker-1';
const VALIDATOR = 'validator-ci';
const TOTAL = 10;

async function main(): Promise<void> {
  const { initDb, exportReplayProof } = await import('../../server/src/storage/db.js');
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  await initDb();
  let passed = 0;

  const capabilityProgram = (name: string) => bp.createBuildProgram({ tenantId: TENANT, projectName: name, brief: `Build ${name}`, source: `test:${name}`, blueprint: 'CAPABILITY_BUILD' }).program;
  const status = (programId: string) => bp.getBuildProgram({ tenantId: TENANT, programId })!.status;
  const move = (programId: string, toStatus: Parameters<typeof bp.transitionBuildProgram>[0]['toStatus'], extra: Partial<Parameters<typeof bp.transitionBuildProgram>[0]> = {}) =>
    bp.transitionBuildProgram({ tenantId: TENANT, programId, toStatus, actorId: WORKER, ...extra });

  // ── BPT-01 the legal walk moves, one audited step at a time ─────────────────
  const walk = capabilityProgram('walk');
  assert.equal(walk.status, 'QUEUED');
  const s1 = move(walk.programId, 'IN_PROGRESS');
  assert.equal(s1.ok, true);
  assert.equal(status(walk.programId), 'IN_PROGRESS');
  const s2 = move(walk.programId, 'READY_FOR_REVIEW');
  assert.equal(s2.ok, true);
  assert.equal(status(walk.programId), 'READY_FOR_REVIEW');
  assert.ok(bp.listBuildWorkstreams(walk.programId).every((ws) => ws.readyForReview === 1), 'workstreams are marked ready for review');
  console.log('PASS BPT-01 QUEUED → IN_PROGRESS → READY_FOR_REVIEW moves, each step persisted');
  passed += 1;

  // ── BPT-02 illegal transitions are refused and change nothing ───────────────
  const illegal = capabilityProgram('illegal');
  for (const to of ['COMPLETE', 'READY_FOR_REVIEW', 'DRAFT'] as const) {
    const r = move(illegal.programId, to);
    assert.equal(r.ok, false, `QUEUED → ${to} must be refused`);
    assert.equal((r as { refusalCode: string }).refusalCode, 'ILLEGAL_TRANSITION');
  }
  assert.equal(status(illegal.programId), 'QUEUED', 'a refused transition leaves the program untouched');
  assert.equal(bp.isLegalBuildProgramTransition('COMPLETE', 'IN_PROGRESS'), false, 'COMPLETE is terminal');
  console.log('PASS BPT-02 illegal transitions (QUEUED→COMPLETE/READY_FOR_REVIEW/DRAFT) refused; state unchanged');
  passed += 1;

  // ── BPT-03 COMPLETE without a validation receipt is refused ─────────────────
  const noReceipt = move(walk.programId, 'COMPLETE');
  assert.equal(noReceipt.ok, false);
  assert.equal((noReceipt as { refusalCode: string }).refusalCode, 'VALIDATION_RECEIPT_REQUIRED');
  const bogus = move(walk.programId, 'COMPLETE', { validationReceiptId: 'sol_bvr_does_not_exist' });
  assert.equal((bogus as { refusalCode: string }).refusalCode, 'VALIDATION_RECEIPT_REQUIRED');
  assert.equal(status(walk.programId), 'READY_FOR_REVIEW');
  console.log('PASS BPT-03 COMPLETE with no / unknown validation receipt refused (VALIDATION_RECEIPT_REQUIRED)');
  passed += 1;

  // ── BPT-04 a failing receipt can never complete — allPassed is DERIVED ──────
  const failing = bp.recordBuildValidationReceipt({ tenantId: TENANT, programId: walk.programId, validatorId: VALIDATOR, proofs: [
    { name: 'tests/walk/run.ts', passed: true, evidence: '5/5' },
    { name: 'tests/walk-edge/run.ts', passed: false, evidence: '3/4' },
  ] });
  assert.equal(failing.allPassed, false);
  const noEvidence = bp.recordBuildValidationReceipt({ tenantId: TENANT, programId: walk.programId, validatorId: VALIDATOR, proofs: [{ name: 'tests/claimed/run.ts', passed: true, evidence: '' }] });
  assert.equal(noEvidence.allPassed, false, 'a "passed" proof with no evidence is a claim, not a pass');
  const empty = bp.recordBuildValidationReceipt({ tenantId: TENANT, programId: walk.programId, validatorId: VALIDATOR, proofs: [] });
  assert.equal(empty.allPassed, false, 'zero proofs is not a pass');
  for (const receipt of [failing, noEvidence, empty]) {
    const r = move(walk.programId, 'COMPLETE', { validationReceiptId: receipt.receiptId });
    assert.equal((r as { refusalCode: string }).refusalCode, 'VALIDATION_FAILED');
  }
  assert.equal(status(walk.programId), 'READY_FOR_REVIEW');
  console.log('PASS BPT-04 failing / evidence-less / empty receipts are recorded as failed and refuse COMPLETE (VALIDATION_FAILED)');
  passed += 1;

  // ── BPT-05 a receipt for ANOTHER program cannot complete this one ───────────
  const other = capabilityProgram('other');
  const otherReceipt = bp.recordBuildValidationReceipt({ tenantId: TENANT, programId: other.programId, validatorId: VALIDATOR, proofs: [{ name: 'tests/other/run.ts', passed: true, evidence: '1/1' }] });
  const crossed = move(walk.programId, 'COMPLETE', { validationReceiptId: otherReceipt.receiptId });
  assert.equal((crossed as { refusalCode: string }).refusalCode, 'VALIDATION_RECEIPT_REQUIRED');
  console.log('PASS BPT-05 a passing receipt for a different program is refused');
  passed += 1;

  // ── BPT-06 a passing receipt completes; COMPLETE is terminal ────────────────
  const good = bp.recordBuildValidationReceipt({ tenantId: TENANT, programId: walk.programId, validatorId: VALIDATOR, proofs: [
    { name: 'tests/walk/run.ts', passed: true, evidence: '5/5' },
    { name: 'tests/walk-edge/run.ts', passed: true, evidence: '4/4' },
  ] });
  assert.equal(good.allPassed, true);
  const done = move(walk.programId, 'COMPLETE', { validationReceiptId: good.receiptId });
  assert.equal(done.ok, true);
  assert.equal(status(walk.programId), 'COMPLETE');
  assert.ok(bp.listBuildWorkstreams(walk.programId).every((ws) => ws.status === 'COMPLETE' && ws.percentComplete === 100));
  const after = move(walk.programId, 'IN_PROGRESS');
  assert.equal((after as { refusalCode: string }).refusalCode, 'ILLEGAL_TRANSITION', 'COMPLETE is terminal');
  console.log('PASS BPT-06 a passing receipt completes the program; workstreams 100%; COMPLETE is terminal');
  passed += 1;

  // ── BPT-07 gates: an unsatisfied FOUNDER_REVIEW gate blocks start + completion ─
  const launch = bp.createBuildProgram({ tenantId: TENANT, projectName: 'launch', brief: 'Product launch program', source: 'test:launch' }).program;
  const gated = move(launch.programId, 'IN_PROGRESS');
  assert.equal((gated as { refusalCode: string }).refusalCode, 'GATE_UNSATISFIED', 'a founder-gated program cannot be started');
  bp.satisfyBuildProgramGate({ tenantId: TENANT, programId: launch.programId, gateKind: 'FOUNDER_REVIEW', actorId: 'robbie', reason: 'founder approved' });
  assert.equal(move(launch.programId, 'IN_PROGRESS').ok, true);
  assert.equal(move(launch.programId, 'READY_FOR_REVIEW').ok, true);
  const launchReceipt = bp.recordBuildValidationReceipt({ tenantId: TENANT, programId: launch.programId, validatorId: VALIDATOR, proofs: [{ name: 'tests/launch/run.ts', passed: true, evidence: '2/2' }] });
  const blockedComplete = move(launch.programId, 'COMPLETE', { validationReceiptId: launchReceipt.receiptId });
  assert.equal((blockedComplete as { refusalCode: string }).refusalCode, 'GATE_UNSATISFIED', 'unsatisfied PUBLIC_RELEASE/CUSTOMER_DATA/PAYMENT gates block COMPLETE even with a passing receipt');
  console.log('PASS BPT-07 FOUNDER_REVIEW gate blocks start until satisfied; open review gates block COMPLETE despite a passing receipt');
  passed += 1;

  // ── BPT-08 anonymous actor and phantom programs are refused ─────────────────
  const anon = bp.transitionBuildProgram({ tenantId: TENANT, programId: illegal.programId, toStatus: 'IN_PROGRESS', actorId: '  ' });
  assert.equal((anon as { refusalCode: string }).refusalCode, 'ACTOR_REQUIRED');
  const phantom = move('sol_bpg_phantom', 'IN_PROGRESS');
  assert.equal((phantom as { refusalCode: string }).refusalCode, 'PROGRAM_NOT_FOUND');
  const crossTenant = bp.transitionBuildProgram({ tenantId: 'another-tenant', programId: illegal.programId, toStatus: 'IN_PROGRESS', actorId: WORKER });
  assert.equal((crossTenant as { refusalCode: string }).refusalCode, 'PROGRAM_NOT_FOUND', 'tenant scoping: another tenant cannot move this program');
  assert.equal(status(illegal.programId), 'QUEUED');
  console.log('PASS BPT-08 anonymous actor (ACTOR_REQUIRED), phantom and cross-tenant programs (PROGRAM_NOT_FOUND) refused');
  passed += 1;

  // ── BPT-09 the queue CONSUMER claims FIFO, skips founder-gated work ─────────
  const gatedLaunch = bp.createBuildProgram({ tenantId: TENANT, projectName: 'gated-launch', brief: 'Still behind founder review', source: 'test:gated' }).program;
  const claimed: string[] = [];
  for (;;) {
    const next = bp.claimNextQueuedBuildProgram({ tenantId: TENANT, workerId: WORKER });
    if (!next) break;
    claimed.push(next.program.programId);
  }
  assert.deepEqual(claimed, [illegal.programId, other.programId], 'queued capability programs are claimed oldest-first');
  assert.equal(status(gatedLaunch.programId), 'QUEUED', 'a founder-gated program is skipped by the consumer, not started');
  assert.equal(bp.claimNextQueuedBuildProgram({ tenantId: TENANT, workerId: WORKER }), null, 'nothing claimable → null');
  console.log('PASS BPT-09 claimNextQueuedBuildProgram consumes the queue FIFO and skips founder-gated programs');
  passed += 1;

  // ── BPT-10 BLOCKED → QUEUED unblock; the audit chain holds every step ───────
  assert.equal(move(other.programId, 'BLOCKED', { reason: 'dependency missing' }).ok, true);
  assert.equal(move(other.programId, 'READY_FOR_REVIEW').ok, false, 'BLOCKED cannot jump to review');
  assert.equal(move(other.programId, 'QUEUED', { reason: 'dependency landed' }).ok, true);
  const replay = exportReplayProof(TENANT);
  assert.equal(replay.verification.valid, true, JSON.stringify(replay.verification));
  const count = (type: string) => replay.events.filter((e) => e.mutationType === type).length;
  // walk: 3, launch: 2, claims: 2, block + unblock: 2
  assert.equal(count('build_program.transitioned'), 9, `every permitted transition is audited exactly once (${count('build_program.transitioned')})`);
  assert.ok(count('build_program.transition_refused') >= 15, `refusals are audited too (${count('build_program.transition_refused')})`);
  assert.ok(count('build_program.validation_recorded') >= 6, 'validation receipts are audited');
  console.log('PASS BPT-10 BLOCKED → QUEUED unblock works; transitions, refusals, and receipts are on a verifiable audit chain');
  passed += 1;

  console.log(`\nbuild program transitions: ${passed}/${TOTAL}`);
  if (passed !== TOTAL) process.exit(1);
}

main().catch((error) => { console.error(error); process.exit(1); });
