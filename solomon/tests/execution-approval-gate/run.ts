#!/usr/bin/env tsx
// Separation of duties on the record that authorises work.
//
// The defect this closes was worse than self-approval. Self-approval at least
// records who did it. An unauthenticated POST with an empty body flipped a
// capacity-BLOCKED graph to Verified and wrote approved_by: "operator" — FORGING
// a human's attribution onto work that never ran, then propagating it into the
// digital twin, so the falsehood spread to what downstream reads as truth.

import assert from 'node:assert/strict';
import {
  decideApproval, buildAttribution, type ApprovalIdentity, type ApprovalSubject,
} from '../../server/src/execution/execution-approval-gate.js';

const robbie: ApprovalIdentity = { approverId: 'robbie', authMethod: 'SESSION' };
const pending = (over: Partial<ApprovalSubject> = {}): ApprovalSubject => ({
  actionState: 'PendingApproval', requestedBy: 'solomon',
  capacityDecision: 'proceed', policyDecision: 'requires_approval', approvalState: 'pending', ...over,
});
const code = (d: unknown) => (d as { code: string }).code;

async function main(): Promise<void> {
  let passed = 0;

  // EAG-01: THE ORIGINAL EXPLOIT. No identity — an approver typed into a body is
  // a field, not a person.
  const anon = decideApproval({ identity: null, subject: pending() });
  assert.equal(anon.permitted, false);
  assert.equal(code(anon), 'APPROVER_NOT_AUTHENTICATED');
  assert.match((anon as { reason: string }).reason, /forges attribution/);
  assert.equal(code(decideApproval({ identity: { approverId: '   ', authMethod: 'SESSION' }, subject: pending() })),
    'APPROVER_NOT_AUTHENTICATED', 'a blank id is not an identity');
  console.log('PASS EAG-01 an unauthenticated approver is refused — the original forgery is closed');
  passed += 1;

  // EAG-02: THE CAPACITY GATE IS NOT OVERRIDABLE. If anything it blocks can be
  // approved anyway, the capacity gate is decorative.
  const blocked = decideApproval({ identity: robbie, subject: pending({ actionState: 'Blocked', capacityDecision: 'defer' }) });
  assert.equal(code(blocked), 'CAPACITY_BLOCKED');
  assert.match((blocked as { reason: string }).reason, /cannot overrule a capacity block/);
  // Even with the action still pending, a non-proceed capacity decision blocks.
  assert.equal(code(decideApproval({ identity: robbie, subject: pending({ capacityDecision: 'blocked' }) })), 'CAPACITY_BLOCKED');
  console.log('PASS EAG-02 a capacity-blocked graph cannot be approved past — the gate is not decorative');
  passed += 1;

  // EAG-03: separation of duties.
  const self = decideApproval({ identity: { approverId: 'Solomon', authMethod: 'SESSION' }, subject: pending({ requestedBy: 'solomon' }) });
  assert.equal(code(self), 'SELF_APPROVAL', 'case must not defeat the check');
  console.log('PASS EAG-03 the requester cannot approve their own plan, case-insensitively');
  passed += 1;

  // EAG-04: A REJECTION IS DURABLE. A decision that can be retried until it
  // succeeds has not been made.
  assert.equal(code(decideApproval({ identity: robbie, subject: pending({ approvalState: 'rejected' }) })), 'ALREADY_DECIDED');
  assert.equal(code(decideApproval({ identity: robbie, subject: pending({ actionState: 'Rejected' }) })), 'ALREADY_DECIDED');
  assert.match((decideApproval({ identity: robbie, subject: pending({ approvalState: 'rejected' }) }) as { reason: string }).reason,
    /rejection is durable/);
  console.log('PASS EAG-04 a rejection cannot be re-approved by asking again');
  passed += 1;

  // EAG-05: completed work cannot be retroactively authorised.
  for (const st of ['Verified', 'Completed', 'RolledBack']) {
    assert.equal(code(decideApproval({ identity: robbie, subject: pending({ actionState: st }) })), 'ALREADY_EXECUTED', st);
  }
  assert.equal(code(decideApproval({ identity: robbie, subject: pending({ approvalState: 'approved' }) })), 'ALREADY_DECIDED');
  console.log('PASS EAG-05 already-executed and already-approved work cannot be approved again');
  passed += 1;

  // EAG-06: ORDER MATTERS. An unauthenticated caller must not learn graph state
  // from the refusal it gets back.
  const anonBlocked = decideApproval({ identity: null, subject: pending({ actionState: 'Blocked', requestedBy: 'x' }) });
  assert.equal(code(anonBlocked), 'APPROVER_NOT_AUTHENTICATED',
    'identity must be checked before state, or a refusal leaks whether the graph was blocked');
  console.log('PASS EAG-06 identity is checked first — refusals leak no graph state to anonymous callers');
  passed += 1;

  // EAG-07: a clean approval passes, and says why.
  const good = decideApproval({ identity: robbie, subject: pending() });
  assert.equal(good.permitted, true, JSON.stringify(good));
  assert.match(good.reason, /not the requester/);
  console.log('PASS EAG-07 an authenticated, non-requesting approver on a clear plan is permitted');
  passed += 1;

  // EAG-08: the audit records WHY it was allowed, not just that it was. The old
  // audit carried a hardcoded verification string and nothing a reader could use
  // to tell a real approval from a forged one.
  const attr = buildAttribution(robbie, pending(), good, () => new Date('2026-07-26T00:00:00Z'));
  assert.equal(attr.approvedBy, 'robbie');
  assert.equal(attr.authMethod, 'SESSION');
  assert.equal(attr.requestedBy, 'solomon');
  assert.equal(attr.capacityDecision, 'proceed');
  assert.equal(attr.policyDecision, 'requires_approval');
  assert.match(attr.gateReason, /not the requester/);
  assert.equal(attr.approvedAt, '2026-07-26T00:00:00.000Z');
  // Unknown must be recorded as unknown rather than silently omitted.
  const thin = buildAttribution(robbie, { actionState: 'PendingApproval', requestedBy: 'solomon' }, good);
  assert.equal(thin.capacityDecision, 'unknown');
  console.log('PASS EAG-08 the attribution records the approver, the requester, both gate decisions and the reason');
  passed += 1;

  console.log(`execution approval gate PASS (${passed}/8)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
