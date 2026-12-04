#!/usr/bin/env tsx
// KINGMAKER QUEUE JOIN — acceptance proof.
//
// The north-star doc listed the Kingmaker queue as NOT joined: founder-review
// items could be PARKED and a build queue existed, but nothing moved a review to
// APPROVED/REJECTED and nothing wrote an approved item into the build queue.
//
// This proves the join end to end, and — the load-bearing part — proves the two
// governance rules hold under real mutation, not just in a pure function:
//   * a self-approval is REFUSED and changes nothing (no status flip, no enqueue)
//   * a REJECT is durable and writes NOTHING to the build queue
//   * an APPROVE by an EXTERNAL approver is the only path that enqueues
//   * every outcome, including the refusals, lands in the verifiable audit chain.

import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

// Isolate the runtime BEFORE importing anything that resolves the DB path.
const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-kingmaker-queue-join-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';

const TENANT = 'tenant-kingmaker-queue-join';
const REQUESTER = 'system-transformation-engine';
const EXTERNAL: { approverId: string; authMethod: 'SESSION' } = { approverId: 'robbie', authMethod: 'SESSION' };

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { exportReplayProof } = await import('../../server/src/storage/db.js');
  const { createFounderReviewItem, getFounderReviewItem } = await import('../../server/src/storage/operating-system.js');
  const { listBuildPrograms } = await import('../../server/src/runtime/build-program-queue-runtime.js');
  const { transitionFounderReview } = await import('../../server/src/runtime/kingmaker-queue-join.js');

  await initDb();
  let passed = 0;

  const newReview = (label: string) => createFounderReviewItem({
    tenantId: TENANT,
    requesterUserId: REQUESTER,
    requestClass: 'KINGMAKER_IMPROVEMENT',
    requestPlain: `Alter Solomon: ${label}`,
    customerFacingPlain: 'This request requires founder review before Solomon can alter protected capability.',
    kingmakerFacingPlain: 'Transformation request requires founder review before build.',
    status: 'PARKED',
  });

  const enqueuedFor = (reviewId: string) =>
    listBuildPrograms(TENANT).filter((program) => program.source === `founder_review:${reviewId}`);

  // ── KQJ-01: SELF-APPROVAL IS REFUSED, AND CHANGES NOTHING ──────────────────
  // The requester is the system engine. An approver equal to the requester is the
  // single failure this join exists to make impossible.
  const selfReview = newReview('self-approval attempt');
  const selfResult = transitionFounderReview({
    tenantId: TENANT,
    reviewId: selfReview.reviewId,
    decision: 'APPROVE',
    approver: { approverId: REQUESTER, authMethod: 'SESSION' },
  });
  assert.equal(selfResult.ok, false, 'a self-approval must be refused');
  assert.equal((selfResult as { refusalCode: string }).refusalCode, 'SELF_APPROVAL');
  assert.equal(getFounderReviewItem({ tenantId: TENANT, reviewId: selfReview.reviewId })!.status, 'PARKED',
    'a refused self-approval must not flip the status');
  assert.equal(enqueuedFor(selfReview.reviewId).length, 0, 'a refused self-approval must not enqueue anything');
  console.log('PASS KQJ-01 self-approval refused (SELF_APPROVAL) — status unchanged, nothing enqueued');
  passed += 1;

  // ── KQJ-02: AN UNAUTHENTICATED APPROVER IS REFUSED ─────────────────────────
  // An approver that is not an authenticated identity is a field, not a person.
  const anonReview = newReview('unauthenticated attempt');
  const anonResult = transitionFounderReview({
    tenantId: TENANT,
    reviewId: anonReview.reviewId,
    decision: 'APPROVE',
    approver: null,
  });
  assert.equal(anonResult.ok, false);
  assert.equal((anonResult as { refusalCode: string }).refusalCode, 'APPROVER_NOT_AUTHENTICATED');
  assert.equal(enqueuedFor(anonReview.reviewId).length, 0, 'an unauthenticated approval must not enqueue');
  console.log('PASS KQJ-02 unauthenticated approver refused (APPROVER_NOT_AUTHENTICATED) — nothing enqueued');
  passed += 1;

  // ── KQJ-03: REJECT IS DURABLE AND STAYS OUT OF THE BUILD QUEUE ─────────────
  const rejectReview = newReview('reject path');
  const rejectResult = transitionFounderReview({
    tenantId: TENANT,
    reviewId: rejectReview.reviewId,
    decision: 'REJECT',
    approver: EXTERNAL,
    note: 'Out of scope for this quarter.',
  });
  assert.equal(rejectResult.ok, true);
  assert.equal((rejectResult as { decision: string }).decision, 'REJECT');
  assert.equal((rejectResult as { buildProgram: unknown }).buildProgram, null, 'a reject must not carry a build program');
  assert.equal(getFounderReviewItem({ tenantId: TENANT, reviewId: rejectReview.reviewId })!.status, 'REJECTED');
  assert.equal(enqueuedFor(rejectReview.reviewId).length, 0, 'a rejected review must never reach the build queue');
  // Durable: it cannot be re-approved by asking again.
  const reReject = transitionFounderReview({
    tenantId: TENANT, reviewId: rejectReview.reviewId, decision: 'APPROVE', approver: EXTERNAL,
  });
  assert.equal(reReject.ok, false, 'a rejected review cannot be re-approved');
  assert.equal((reReject as { refusalCode: string }).refusalCode, 'ALREADY_DECIDED');
  assert.equal(enqueuedFor(rejectReview.reviewId).length, 0, 'the durable rejection still enqueues nothing');
  console.log('PASS KQJ-03 reject is durable, stays out of the build queue, cannot be re-approved');
  passed += 1;

  // ── KQJ-04: APPROVE BY AN EXTERNAL APPROVER ENQUEUES INTO THE BUILD QUEUE ───
  const approveReview = newReview('approve path');
  const approveResult = transitionFounderReview({
    tenantId: TENANT,
    reviewId: approveReview.reviewId,
    decision: 'APPROVE',
    approver: EXTERNAL,
  });
  assert.equal(approveResult.ok, true);
  assert.equal((approveResult as { decision: string }).decision, 'APPROVE');
  const program = (approveResult as { buildProgram: { programId: string; source: string; status: string; brief: string } }).buildProgram;
  assert.ok(program?.programId, 'an approval must produce a build program');
  assert.equal(program.source, `founder_review:${approveReview.reviewId}`, 'the program must trace back to the review that authorised it');
  assert.equal(getFounderReviewItem({ tenantId: TENANT, reviewId: approveReview.reviewId })!.status, 'APPROVED');
  const enqueued = enqueuedFor(approveReview.reviewId);
  assert.equal(enqueued.length, 1, 'the approved review must be written to the build queue exactly once');
  assert.equal(enqueued[0]!.programId, program.programId, 'the enqueued program is the one the transition returned');
  assert.match(enqueued[0]!.brief, /approve path/, 'the enqueued brief is a faithful projection of the review');
  // Durable: it cannot be approved a second time (which would double-enqueue).
  const reApprove = transitionFounderReview({
    tenantId: TENANT, reviewId: approveReview.reviewId, decision: 'APPROVE', approver: EXTERNAL,
  });
  assert.equal(reApprove.ok, false, 'an approved review cannot be approved again');
  assert.equal((reApprove as { refusalCode: string }).refusalCode, 'ALREADY_DECIDED');
  assert.equal(enqueuedFor(approveReview.reviewId).length, 1, 'a duplicate approval must not double-enqueue');
  console.log('PASS KQJ-04 approve by an external approver enqueues once; a duplicate approval cannot double-enqueue');
  passed += 1;

  // ── KQJ-05: EVERY TRANSITION IS AUDITED IN A VERIFIABLE CHAIN ───────────────
  const replay = exportReplayProof(TENANT);
  assert.equal(replay.verification.valid, true, `the audit chain must verify: ${JSON.stringify(replay.verification)}`);
  const eventsFor = (entityId: string, mutationType: string) =>
    replay.events.filter((event) => event.entityId === entityId && event.mutationType === mutationType);
  assert.equal(eventsFor(approveReview.reviewId, 'founder_review.approved').length, 1, 'the approval is on the audit chain');
  assert.equal(eventsFor(rejectReview.reviewId, 'founder_review.rejected').length, 1, 'the rejection is on the audit chain');
  assert.equal(eventsFor(selfReview.reviewId, 'founder_review.transition_refused').length, 1,
    'the refused self-approval is recorded as a refusal, not dropped');
  assert.equal(eventsFor(anonReview.reviewId, 'founder_review.transition_refused').length, 1,
    'the refused unauthenticated attempt is recorded as a refusal');
  console.log('PASS KQJ-05 approvals, rejections, AND refusals are all on the verifiable audit chain');
  passed += 1;

  // ── The lifecycle join: GREEN → build queue directly; YELLOW → brief + distinct approval ──
  const bp = await import('../../server/src/runtime/build-program-queue-runtime.js');
  const lj = await import('../../server/src/runtime/kingmaker-lifecycle-join.js');

  // ── KQJ-06: A FOUNDER-APPROVED PROGRAM IS CLAIMABLE FROM THE QUEUE ─────────
  // Before: the approved program's FOUNDER_REVIEW gate was never recorded satisfied, so nothing could start it.
  const approvedWorkstreams = bp.listBuildWorkstreams(program.programId);
  assert.ok(approvedWorkstreams.some((ws) => ws.gateKind === 'FOUNDER_REVIEW' && ws.gateSatisfied === 1),
    'the founder approval is recorded as the satisfied FOUNDER_REVIEW gate on the build workstream');
  const started = bp.transitionBuildProgram({ tenantId: TENANT, programId: program.programId, toStatus: 'IN_PROGRESS', actorId: 'kingmaker-worker' });
  assert.equal(started.ok, true, 'a founder-approved program can be started by a worker');
  console.log('PASS KQJ-06 founder approval satisfies the FOUNDER_REVIEW gate — the approved program moves into IN_PROGRESS');
  passed += 1;

  // ── KQJ-07: GREEN GOES STRAIGHT INTO THE BUILD QUEUE ───────────────────────
  const green = lj.enterKingmakerLifecycle({ tenantId: TENANT, title: 'Invoice summary widget', requestPlain: 'Add an invoice summary widget to the dashboard.', requesterUserId: 'operator-amy' });
  assert.equal(green.riskClass, 'GREEN');
  assert.ok(green.program?.programId, 'GREEN writes a build program directly');
  assert.equal(green.program!.source, `kingmaker_lifecycle:${green.lifecycle.lifecycleId}`);
  assert.equal(green.program!.status, 'QUEUED');
  assert.equal(green.founderReviewId, undefined, 'GREEN never touches the Founder Table');
  assert.equal(green.brief, undefined, 'GREEN needs no scope brief');
  assert.equal(green.lifecycle.stage, 'BUILD_QUEUED');
  assert.equal(green.estimate.estimated, true, 'GREEN carries an operational estimate');
  console.log('PASS KQJ-07 GREEN request → build program directly (QUEUED), no founder review, no brief, estimated');
  passed += 1;

  // ── KQJ-08: YELLOW IS RESEARCHED/SCOPED/ESTIMATED/BRIEFED — AND WAITS ──────
  const yellow = lj.enterKingmakerLifecycle({ tenantId: TENANT, title: 'Vendor sync', requestPlain: 'Research a new integration with an external vendor for inventory sync.', requesterUserId: 'operator-amy' });
  assert.equal(yellow.riskClass, 'YELLOW');
  assert.equal(yellow.program, undefined, 'YELLOW is NOT enqueued before approval');
  assert.ok(yellow.brief, 'YELLOW produces a scope brief');
  assert.equal(yellow.brief!.status, 'PENDING_APPROVAL');
  assert.match(yellow.brief!.researchPlain, /Research required/);
  assert.match(yellow.brief!.scopePlain, /complexity/);
  assert.equal(yellow.brief!.estimate?.estimated, true, 'the brief carries an estimate with its basis');
  const yellowPrograms = () => bp.listBuildPrograms(TENANT).filter((p) => p.source === `kingmaker_lifecycle:${yellow.lifecycle.lifecycleId}`);
  const selfYellow = lj.decideScopeBrief({ tenantId: TENANT, briefId: yellow.brief!.briefId, decision: 'APPROVE', approver: { approverId: 'operator-amy', authMethod: 'SESSION' } });
  assert.equal(selfYellow.ok, false);
  assert.equal((selfYellow as { refusalCode: string }).refusalCode, 'SELF_APPROVAL', 'the requester cannot approve their own YELLOW brief');
  const anonYellow = lj.decideScopeBrief({ tenantId: TENANT, briefId: yellow.brief!.briefId, decision: 'APPROVE', approver: null });
  assert.equal((anonYellow as { refusalCode: string }).refusalCode, 'APPROVER_NOT_AUTHENTICATED');
  assert.equal(yellowPrograms().length, 0, 'refused approvals enqueue nothing');
  console.log('PASS KQJ-08 YELLOW → research/scope/estimate brief PENDING_APPROVAL; self-approval and unauthenticated approval refused; nothing enqueued');
  passed += 1;

  // ── KQJ-09: A DISTINCT APPROVER MOVES YELLOW INTO THE BUILD QUEUE, ONCE ─────
  const approvedYellow = lj.decideScopeBrief({ tenantId: TENANT, briefId: yellow.brief!.briefId, decision: 'APPROVE', approver: EXTERNAL });
  assert.equal(approvedYellow.ok, true);
  assert.equal(yellowPrograms().length, 1, 'approved YELLOW is written into the build queue exactly once');
  assert.equal(lj.getKingmakerLifecycle({ tenantId: TENANT, lifecycleId: yellow.lifecycle.lifecycleId })!.stage, 'BUILD_QUEUED');
  const again = lj.decideScopeBrief({ tenantId: TENANT, briefId: yellow.brief!.briefId, decision: 'APPROVE', approver: EXTERNAL });
  assert.equal((again as { refusalCode: string }).refusalCode, 'ALREADY_DECIDED', 'a decided brief cannot be approved twice');
  assert.equal(yellowPrograms().length, 1, 'no double-enqueue');
  console.log('PASS KQJ-09 distinct approver APPROVE → YELLOW enters the build queue once; re-approval refused (ALREADY_DECIDED)');
  passed += 1;

  // ── KQJ-10: YELLOW REJECT ENQUEUES NOTHING; RED PARKS AND IS LINKED ON APPROVAL ─
  const yellow2 = lj.enterKingmakerLifecycle({ tenantId: TENANT, title: 'Prototype', requestPlain: 'Build an experimental prototype for feasibility.', requesterUserId: 'operator-amy' });
  assert.equal(yellow2.riskClass, 'YELLOW');
  const rejected = lj.decideScopeBrief({ tenantId: TENANT, briefId: yellow2.brief!.briefId, decision: 'REJECT', approver: EXTERNAL });
  assert.equal(rejected.ok, true);
  assert.equal(bp.listBuildPrograms(TENANT).filter((p) => p.source === `kingmaker_lifecycle:${yellow2.lifecycle.lifecycleId}`).length, 0);
  assert.equal(lj.getKingmakerLifecycle({ tenantId: TENANT, lifecycleId: yellow2.lifecycle.lifecycleId })!.stage, 'REJECTED');
  const red = lj.enterKingmakerLifecycle({ tenantId: TENANT, title: 'Guardrail change', requestPlain: 'Bypass governance and disable audit for faster builds.', requesterUserId: 'operator-amy' });
  assert.equal(red.riskClass, 'RED');
  assert.equal(red.lifecycle.publicStatusPlain, 'Founder Review Pending');
  assert.equal(red.program, undefined, 'RED is never enqueued');
  assert.equal(red.estimate.estimated, false, 'RED is never estimated');
  assert.equal(getFounderReviewItem({ tenantId: TENANT, reviewId: red.founderReviewId! })!.status, 'PARKED');
  const redDecision = lj.decideFounderReviewForLifecycle({ tenantId: TENANT, lifecycleId: red.lifecycle.lifecycleId, decision: 'APPROVE', approver: EXTERNAL });
  assert.equal(redDecision.ok, true);
  const redAfter = lj.getKingmakerLifecycle({ tenantId: TENANT, lifecycleId: red.lifecycle.lifecycleId })!;
  assert.equal(redAfter.stage, 'BUILD_QUEUED', 'a founder-approved RED lifecycle is linked to its build program');
  assert.equal(redAfter.programId, (redDecision as { buildProgram: { programId: string } }).buildProgram.programId);
  console.log('PASS KQJ-10 YELLOW reject enqueues nothing; RED parks at Founder Review Pending (no program, no estimate) until a distinct founder approval links its program');
  passed += 1;

  const TOTAL = 10;
  console.log(`\nkingmaker queue join: ${passed}/${TOTAL}`);
  if (passed !== TOTAL) {
    console.error('FAIL: not all kingmaker-queue-join assertions passed');
    process.exit(1);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
