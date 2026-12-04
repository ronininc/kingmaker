#!/usr/bin/env tsx
/**
 * ROUTE-DISPATCH requestedBy IDENTITY SUITE
 *
 * Finding (route-dispatch:requestedBy-identity, Codex 3815260856): planCrm's execute() fed the
 * governed-proposal executor a HARDCODED literal `requestedBy: 'solomon-voice'` while the committed
 * receipt recorded `approvedBy: ctx.userId` — so the proposal OWNER (requester) and the APPROVER
 * diverged, and the "requestedBy must be the REAL authenticated initiating principal (never a
 * literal)" contract stated at route-dispatch.ts ~line 556 was violated for the CRM lane.
 *
 * This suite drives the REAL planRoute('crm', ...) READY path and captures the exact input the
 * lane hands the governed-proposal executor (via the __setGeneralProposalExecutorForTest seam). It
 * asserts the captured requestedBy is the authenticated ctx.userId — NOT the literal 'solomon-voice'.
 *
 * It never asserts a constant: the captured value is the actual argument route-dispatch built at
 * runtime from ctx.userId.
 *
 * Run: npx tsx tests/route-dispatch-requestedby/run.ts
 */
import {
  planRoute,
  __setGeneralProposalExecutorForTest,
  type RouteDispatchContext,
} from '../../server/src/runtime/route-dispatch.js';
import type {
  GeneralProposalInput,
  GeneralProposalResult,
} from '../../server/src/runtime/general-proposal-executor.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  ROUTE-DISPATCH requestedBy IDENTITY SUITE');
  console.log('============================================================\n');

  const AUTHENTICATED_USER = 'operator-principal-42';
  const ctx: RouteDispatchContext = {
    tenantId: 'requestedby-tenant',
    userId: AUTHENTICATED_USER,
    conversationId: 'requestedby-conv',
    transcript: 'Add a customer named John Smith at 555-123-4567',
  };

  // Capture the exact input the CRM lane feeds the governed-proposal executor. Return a non-PROPOSED
  // (refusal) result so execute() short-circuits before any real CRM write — keeps the test hermetic
  // and focused purely on the identity the lane passes as requestedBy.
  let captured: GeneralProposalInput | null = null;
  __setGeneralProposalExecutorForTest((input: GeneralProposalInput): GeneralProposalResult => {
    captured = input;
    return {
      status: 'INVALID',
      code: 'INVALID_PROPOSAL',
      executed: false,
      denied: true,
      category: String(input.category ?? ''),
      reason: 'test seam short-circuit',
      spoken: 'test seam short-circuit',
    };
  });

  try {
    const plan = await planRoute('crm', ctx);
    check('CRM transcript yields a READY plan', plan.kind === 'READY', `kind=${plan.kind}`);
    if (plan.kind !== 'READY') { finish(); return; }

    await plan.execute();

    const cap = captured as GeneralProposalInput | null;
    check('governed-proposal executor was invoked by the CRM lane', cap !== null, cap !== null ? 'captured input' : 'no input captured');
    if (cap === null) { finish(); return; }

    check('requestedBy is the authenticated ctx.userId',
      cap.requestedBy === AUTHENTICATED_USER,
      `requestedBy=${JSON.stringify(cap.requestedBy)} expected=${JSON.stringify(AUTHENTICATED_USER)}`);

    check('requestedBy is NOT the hardcoded literal "solomon-voice"',
      cap.requestedBy !== 'solomon-voice',
      `requestedBy=${JSON.stringify(cap.requestedBy)}`);

    // Owner (requestedBy) and approver (userId) resolve against ONE identity — the divergence the
    // finding flagged (owner=literal vs approver=ctx.userId) is closed.
    check('requestedBy equals the userId carried on the same proposal (no owner/approver divergence)',
      cap.requestedBy === cap.userId && cap.userId === AUTHENTICATED_USER,
      `requestedBy=${JSON.stringify(cap.requestedBy)} userId=${JSON.stringify(cap.userId)}`);
  } finally {
    __setGeneralProposalExecutorForTest(null);
  }

  finish();
}

function finish(): void {
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n------------------------------------------------------------');
  console.log(`  ${passed}/${results.length} passed, ${failed} failed`);
  console.log('------------------------------------------------------------\n');
  if (failed > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
