#!/usr/bin/env tsx
// PENDING-PRODUCTION CONTINUITY — the propose→confirm→produce loop must close, without
// silently going open-loop when confirmation and execution disagree.
//
// Before the F14/F13/F15 fixes:
//  - F14: takePendingProduction deleted the token BEFORE readiness/execution was known, so a
//    non-READY plan or a thrown/declined execution permanently lost the confirmed production —
//    the operator said "go ahead" and heard nothing back, ever, for that request.
//  - F13: the process-global Map had no TTL sweep or capacity bound outside the exact-key
//    consume path, so it could grow without limit and retain transcript text indefinitely.
//  - F15: the affirmation matcher only rejected a REMAINDER containing a short blocklist of
//    keywords, so "yes, tell me the price" (no listed keyword) silently ran the stale stored
//    request and ignored the actual new question.
//
// This suite pins the fixed behaviour: arm-on-propose, atomic-claim-resume-on-affirmation,
// TTL-bounded, route-gated, capacity-bounded, and an ALLOWLISTED confirmation grammar where
// any substantive residual — a new instruction, a timing qualifier, a quantity, an option
// pick, or noisy/multilingual residue — routes through normal handling instead of firing the
// unchanged stored request. Deterministic time is injected (nowMs) so no test needs a real
// clock or a real engine.

import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { PendingProductionAttemptOutcome } from '../../server/src/runtime/pending-production.js';
const TTL_MS = 10 * 60 * 1000;

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('pending-production-durable-');
  const {
  armPendingProduction,
  resumePendingProduction,
  runPendingProductionMaintenance,
  getPendingProductionMetrics,
  __peekPendingProduction,
  isAffirmation,
  isResumableProductionRoute,
  __resetPendingProductions,
} = await import('../../server/src/runtime/pending-production.js');

  let passed = 0;
  __resetPendingProductions();

  // PP-01: arm on propose, resume on confirmation — the original transcript comes back,
  // not the affirmation, so the resumed turn re-dispatches the REAL request, and a genuine
  // execution receipt (executed: true) deletes the token.
  armPendingProduction('primary', 'conv-1', { route: 'create', transcript: 'Make me a poster for Midnight Taco' });
  {
    const seen: string[] = [];
    const result = await resumePendingProduction('primary', 'conv-1', async (pending) => {
      seen.push(pending.transcript);
      return { outcome: 'SUCCESS', result: { spoken: 'done', executed: true } };
    });
    assert.equal(result.status, 'EXECUTED', 'an armed production must be resumable');
    assert.deepEqual(seen, ['Make me a poster for Midnight Taco'], 'the ORIGINAL request must be restored, never the bare "go ahead"');
  }
  console.log('PP-01 arm-on-propose → resume-on-confirm restores the original create request and executes it');
  passed += 1;

  // PP-02: one-shot on genuine success — a token cannot fire the same build twice.
  {
    const again = await resumePendingProduction('primary', 'conv-1', async () => ({ outcome: 'SUCCESS', result: {} }));
    assert.equal(again.status, 'NOT_ARMED', 'a consumed token must not be resumable a second time');
  }
  console.log('PP-02 a successfully executed token is one-shot (a confirmation never fires the same build twice)');
  passed += 1;

  // PP-03: TTL — a stale "yeah" long after the proposal is dropped, never executed.
  armPendingProduction('primary', 'conv-ttl', { route: 'render', transcript: 'render the bracket' }, 1_000);
  {
    const fresh = await resumePendingProduction('primary', 'conv-ttl', async () => ({ outcome: 'SUCCESS', result: {} }), 1_000 + TTL_MS - 1);
    assert.equal(fresh.status, 'EXECUTED', 'a within-TTL token is still resumable');
  }
  armPendingProduction('primary', 'conv-ttl2', { route: 'render', transcript: 'render the bracket' }, 1_000);
  {
    let called = false;
    const stale = await resumePendingProduction('primary', 'conv-ttl2', async () => { called = true; return { outcome: 'SUCCESS', result: {} }; }, 1_000 + TTL_MS + 1);
    assert.equal(stale.status, 'NOT_ARMED', 'a token older than the TTL must be dropped');
    assert.equal(called, false, 'a stale token must never reach an execution attempt');
  }
  console.log('PP-03 TTL-bounded: a within-window token resumes; a stale one is dropped, never fired');
  passed += 1;

  // PP-04: affirmation grammar — plain go-aheads pass; anything with SUBSTANTIVE residual
  // content does not, so a new instruction, a redirection, a timing qualifier, a quantity,
  // an option pick, or noisy/multilingual residue is heard instead of silently firing the
  // unchanged stored request (F15).
  for (const yes of [
    'go ahead', 'Go ahead. Produce it now.', 'yes', 'yep', 'do it', 'proceed', 'produce it', 'sure', 'ok',
    'Solomon, go ahead', 'yes please', 'sure, thanks', 'yes.', 'go ahead!!', 'yeah okay', 'yes yes do it',
  ]) {
    assert.equal(isAffirmation(yes), true, `expected affirmation: "${yes}"`);
  }
  for (const no of [
    'What can you do for my business?',
    'yes, but first tell me the price',
    'make it blue',
    'go to the menu',
    'no, cancel that',
    'actually change the color',
    // F15 substantive suffix: a genuinely new question with no "redirection" keyword in it.
    'yes, tell me the price',
    'sure, what does that cost',
    // F15 timing qualifiers: same request, different (and unconfirmed) timing.
    'yes, in an hour',
    'go ahead, but not until Friday',
    'sure, later',
    // F15 quantities: changes the scope of the stored request.
    'yes, two of them',
    'ok, make it three',
    // F15 option selections: picks a variant the stored request never specified.
    'yes, the blue one',
    'sure, the second option',
    // F15 noisy / multilingual variants: never swept up as a bare go-ahead.
    'yes yes yes tell me the price',
    'yeah, um, tell me more',
    'sí, dime el precio',
    'uh, yes, go ahead',
  ]) {
    assert.equal(isAffirmation(no), false, `must NOT be a bare go-ahead: "${no}"`);
  }
  console.log('PP-04 affirmation is an ALLOWLISTED grammar: substantive suffixes, timing qualifiers, quantities, option picks, and noisy/multilingual residue never fire the stored request');
  passed += 1;

  // PP-05: route-gated — only artifact-producing routes are resumable. A read-only or
  // ambiguous route is never armed (a "go ahead" after a plain answer produces nothing).
  assert.equal(isResumableProductionRoute('create'), true);
  assert.equal(isResumableProductionRoute('render'), true);
  assert.equal(isResumableProductionRoute('codegen'), true);
  assert.equal(isResumableProductionRoute('fabrication'), true);
  assert.equal(isResumableProductionRoute('question'), false);
  assert.equal(isResumableProductionRoute('crm'), false);
  armPendingProduction('primary', 'conv-q', { route: 'question' as never, transcript: 'what is the weather' });
  {
    const result = await resumePendingProduction('primary', 'conv-q', async () => ({ outcome: 'SUCCESS', result: {} }));
    assert.equal(result.status, 'NOT_ARMED', 'a non-producing route must never arm a resumable token');
  }
  console.log('PP-05 only artifact-producing routes (create/render/codegen/fabrication) are resumable');
  passed += 1;

  // PP-06: the newest proposal wins — a confirmation refers to the most recent "say go ahead".
  armPendingProduction('primary', 'conv-2', { route: 'create', transcript: 'poster for shop A' });
  armPendingProduction('primary', 'conv-2', { route: 'create', transcript: 'poster for shop B' });
  {
    const seen: string[] = [];
    const result = await resumePendingProduction('primary', 'conv-2', async (pending) => { seen.push(pending.transcript); return { outcome: 'SUCCESS', result: {} }; });
    assert.equal(result.status, 'EXECUTED');
    assert.deepEqual(seen, ['poster for shop B'], 'the newest proposal must be the one a go-ahead resumes');
  }
  console.log('PP-06 the newest proposal overwrites an older one for the same conversation');
  passed += 1;

  // PP-07: isolation — a token is scoped to (tenant, conversation); it never leaks across
  // conversations or tenants (a go-ahead in one chat cannot fire another chat's build).
  armPendingProduction('primary', 'conv-A', { route: 'create', transcript: 'A poster' });
  {
    const crossConv = await resumePendingProduction('primary', 'conv-B', async () => ({ outcome: 'SUCCESS', result: {} }));
    assert.equal(crossConv.status, 'NOT_ARMED', 'a token must not leak to another conversation');
    const crossTenant = await resumePendingProduction('tenant-2', 'conv-A', async () => ({ outcome: 'SUCCESS', result: {} }));
    assert.equal(crossTenant.status, 'NOT_ARMED', 'a token must not leak to another tenant');
    const correct = await resumePendingProduction('primary', 'conv-A', async () => ({ outcome: 'SUCCESS', result: {} }));
    assert.equal(correct.status, 'EXECUTED', 'the correctly-keyed token is still there');
  }
  console.log('PP-07 tokens are isolated by (tenant, conversation) — no cross-chat / cross-tenant leak');
  passed += 1;

  // ── F14: atomic claim / bounded retry / terminal failure ──────────────────────────────

  // PP-08: a non-READY plan on resume (e.g. a required input went missing) is a RETRYABLE
  // outcome, not a lost token — the SAME proposal is still armed for the next "go ahead".
  __resetPendingProductions();
  armPendingProduction('primary', 'conv-needs', { route: 'create', transcript: 'poster for Vito\'s' }, 1_000);
  {
    const r1 = await resumePendingProduction('primary', 'conv-needs', async () => ({ outcome: 'NOT_READY' }), 1_100);
    assert.equal(r1.status, 'RETRY_SCHEDULED', 'plan-not-ready must restore a retryable token, not discard it');
    assert.equal(r1.attempts, 1);
    const peek = __peekPendingProduction('primary', 'conv-needs');
    assert.equal(peek?.state, 'ARMED', 'the token must be ARMED again after a not-ready plan, so the next confirmation can retry');
    assert.equal(peek?.transcript, 'poster for Vito\'s', 'the original request text must survive a not-ready retry');
    // A second confirmation, now READY, succeeds and consumes the SAME lineage.
    const r2 = await resumePendingProduction('primary', 'conv-needs', async () => ({ outcome: 'SUCCESS', result: { ok: true } }), 1_200);
    assert.equal(r2.status, 'EXECUTED');
  }
  console.log('PP-08 a not-ready plan on resume restores a retryable token instead of losing the confirmed production');
  passed += 1;

  // PP-09: an execution THROW (a renderer exception, an interruption) is caught and treated
  // as retryable — the confirmation is never destroyed by an exception it did not cause.
  __resetPendingProductions();
  armPendingProduction('primary', 'conv-throw', { route: 'render', transcript: 'render the bracket' }, 1_000);
  {
    const r1 = await resumePendingProduction('primary', 'conv-throw', async () => { throw new Error('renderer capacity exceeded'); }, 1_100);
    assert.equal(r1.status, 'RETRY_SCHEDULED', 'an execution throw must restore a retryable token, not propagate and lose it');
    assert.equal(r1.status === 'RETRY_SCHEDULED' && r1.reason, 'renderer capacity exceeded');
    const peek = __peekPendingProduction('primary', 'conv-throw');
    assert.equal(peek?.state, 'ARMED');
    assert.equal(peek?.attempts, 1);
  }
  console.log('PP-09 an execution throw (renderer capacity / interruption) restores a retryable token with the real reason recorded');
  passed += 1;

  // PP-10: an engine that declines without throwing (executed: false — e.g. a capacity gate)
  // is ALSO retryable, never silently treated as a lost confirmation.
  __resetPendingProductions();
  armPendingProduction('primary', 'conv-declined', { route: 'fabrication', transcript: 'fabricate the bracket' }, 1_000);
  {
    const outcome: PendingProductionAttemptOutcome<{ executed: boolean }> = { outcome: 'RETRYABLE_FAILURE', reason: 'engine declined execution' };
    const r1 = await resumePendingProduction('primary', 'conv-declined', async () => outcome, 1_100);
    assert.equal(r1.status, 'RETRY_SCHEDULED');
    assert.equal(__peekPendingProduction('primary', 'conv-declined')?.state, 'ARMED');
  }
  console.log('PP-10 an engine decline (executed: false, no throw) is retryable, not a silently lost token');
  passed += 1;

  // PP-11: bounded retries — after MAX_ATTEMPTS consecutive transient failures the token
  // becomes a TERMINAL failure record: never a runnable token again, and its transcript is
  // scrubbed immediately (never retained past the moment it stops being needed).
  __resetPendingProductions();
  armPendingProduction('primary', 'conv-bounded', { route: 'codegen', transcript: 'build me a CRM' }, 1_000);
  {
    let last: Awaited<ReturnType<typeof resumePendingProduction>> | null = null;
    let attemptCount = 0;
    for (let i = 0; i < 10 && (!last || last.status === 'RETRY_SCHEDULED'); i += 1) {
      last = await resumePendingProduction('primary', 'conv-bounded', async () => { attemptCount += 1; throw new Error(`transient failure #${attemptCount}`); }, 1_100 + i);
    }
    assert.ok(last, 'the loop must have run at least once');
    assert.equal(last!.status, 'FAILED_TERMINAL', 'retries must be bounded — a permanently-failing engine must not stay retryable forever');
    assert.ok(attemptCount >= 2 && attemptCount <= 10, `expected a small bounded number of attempts, got ${attemptCount}`);
    const peek = __peekPendingProduction('primary', 'conv-bounded');
    assert.equal(peek?.state, 'FAILED', 'a terminal failure must retain a record, not a runnable token');
    assert.equal(peek?.transcript, '', 'a terminal failure record must NEVER retain the transcript text');
    // The terminal record cannot be resumed again — it is a record, not a token.
    const again = await resumePendingProduction('primary', 'conv-bounded', async () => ({ outcome: 'SUCCESS', result: {} }), 1_200 + attemptCount);
    assert.equal(again.status, 'NOT_ARMED', 'a terminal FAILED record must never be re-executed');
  }
  console.log('PP-11 bounded retries: exhausted attempts leave a terminal failure record (transcript scrubbed), never a runnable token');
  passed += 1;

  // PP-12: idempotency / no double-fire under concurrent resume — the claim happens
  // synchronously before the (slow) attempt runs, so a second concurrent resume for the
  // SAME token observes it already claimed and does not run a second attempt.
  __resetPendingProductions();
  armPendingProduction('primary', 'conv-concurrent', { route: 'create', transcript: 'poster for shop C' }, 1_000);
  {
    let inFlight = 0;
    let maxConcurrent = 0;
    let resolveFirst!: () => void;
    const gate = new Promise<void>((r) => { resolveFirst = r; });
    const attempt = async (): Promise<PendingProductionAttemptOutcome<{ ok: true }>> => {
      inFlight += 1;
      maxConcurrent = Math.max(maxConcurrent, inFlight);
      await gate;
      inFlight -= 1;
      return { outcome: 'SUCCESS', result: { ok: true } };
    };
    const first = resumePendingProduction('primary', 'conv-concurrent', attempt, 1_100);
    // A second "go ahead" arrives WHILE the first is still executing (before resolveFirst()).
    const second = await resumePendingProduction('primary', 'conv-concurrent', attempt, 1_101);
    assert.equal(second.status, 'NOT_ARMED', 'a concurrent resume on an already-CLAIMED token must not fire a second attempt');
    resolveFirst();
    const firstResult = await first;
    assert.equal(firstResult.status, 'EXECUTED');
    assert.equal(maxConcurrent, 1, 'the SAME confirmed production must never execute twice concurrently');
  }
  console.log('PP-12 concurrent resumes on the same token never double-fire the same confirmed production');
  passed += 1;

  // ── F13: TTL + capacity bound, aggregate-only metrics ──────────────────────────────────

  // PP-13: a fake-clock sweep — arm many unique tokens, advance past TTL, trigger
  // maintenance, and prove zero expired entries survive and the store stays bounded.
  __resetPendingProductions();
  const manyCount = 3_000;
  for (let i = 0; i < manyCount; i += 1) {
    armPendingProduction('primary', `conv-bulk-${i}`, { route: 'create', transcript: `poster #${i}` }, 1_000 + i);
  }
  {
    const beforeSweep = getPendingProductionMetrics();
    assert.ok(beforeSweep.total <= manyCount, 'the store must never exceed what was armed');
    runPendingProductionMaintenance(1_000 + manyCount + TTL_MS + 1); // advance well past every entry's TTL
    const afterSweep = getPendingProductionMetrics();
    assert.equal(afterSweep.armed, 0, 'every expired ARMED entry must be evicted by maintenance');
    assert.equal(afterSweep.total, 0, 'nothing expired should survive a maintenance sweep');
  }
  console.log(`PP-13 fake-clock sweep: ${manyCount} armed entries all expire past TTL and a maintenance pass evicts every one`);
  passed += 1;

  // PP-14: a strict capacity bound holds even WITHOUT any entry expiring — arming far more
  // unique conversations than the cap, all within the SAME instant, still leaves the store
  // bounded (oldest-first eviction), and metrics never expose transcript/conversation identity.
  __resetPendingProductions();
  const floodCount = 5_000;
  for (let i = 0; i < floodCount; i += 1) {
    armPendingProduction('primary', `conv-flood-${i}`, { route: 'create', transcript: `poster #${i}` }, 1_000);
  }
  {
    const metrics = getPendingProductionMetrics();
    assert.ok(metrics.total < floodCount, 'a hard capacity bound must evict the oldest entries rather than growing without limit');
    assert.ok(metrics.total > 0, 'capacity eviction must not empty the store outright');
    assert.deepEqual(Object.keys(metrics).sort(), ['armed', 'claimed', 'failed', 'total'], 'metrics must expose ONLY aggregate counts');
    // The newest entries (arming happens in order) must be the ones that survived.
    const newest = await resumePendingProduction('primary', `conv-flood-${floodCount - 1}`, async () => ({ outcome: 'SUCCESS', result: {} }), 1_000);
    assert.equal(newest.status, 'EXECUTED', 'the most recently armed entries must survive capacity eviction (oldest-first)');
  }
  console.log(`PP-14 strict capacity bound: flooding ${floodCount} unique tokens still leaves the store bounded, oldest-first evicted`);
  passed += 1;

  console.log(`\npending-production ${passed}/14`);
  if (passed !== 14) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
