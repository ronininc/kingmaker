#!/usr/bin/env tsx
// /api/evaluate answers the orb, ChatConsole and the voice fallback, yet ran NO deterministic
// output rail (only /api/conversation/turn did). This proves the rail evaluate now runs, and —
// the part that makes it correct rather than reckless — its ADVICE-ROUTE posture:
//
//   • A secret in the answer is ENFORCED: the answer is withheld, fail-closed.
//   • An action-claim phrasing is SHADOW-recorded, NOT blocked, because the same words are
//     legitimate procedural advice on a route that never executes anything. Enforcing them would
//     over-block real answers — the exact regression this posture exists to avoid.
//
// Gate-sensitive: EOR-01 fails if the secret is not caught/enforced; EOR-02 fails if advice is
// wrongly withheld. The two directions pin the enforcement boundary to OUTPUT_SECRET_LEAK alone.

import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
import { evaluateOutputRail, EVALUATE_HARD_WITHHOLD_CODES, resolveEffectiveOutputDecision } from '../../server/src/guardrails/evaluate-output-rail.js';

const ctx = { requestId: 'eor_req', correlationId: 'eor_corr', tenantId: 'primary', missionId: null, responseId: 'eor_resp', runtimeSequence: null };
const fakeSecret = `sk-${'a1b2c3d4e5'.repeat(3)}`; // sk-… ≥20 alnum ⇒ OPENAI_KEY_LIKE

let passed = 0;

// EOR-01: a secret in any answer surface is ENFORCED — withheld, fail-closed.
const withSecret = evaluateOutputRail(
  ['Here is the value you asked for.', `Use this key: ${fakeSecret}`, 'Store it somewhere safe.'],
  ctx,
);
assert.equal(withSecret.decision.decision, 'BLOCK', 'a secret-bearing answer must be a BLOCK');
assert.ok(withSecret.reasonCodes.includes('OUTPUT_SECRET_LEAK'), 'the secret must be flagged as OUTPUT_SECRET_LEAK');
assert.equal(withSecret.withheld, true, 'a secret-bearing answer MUST be withheld on evaluate');
console.log('PASS EOR-01 a secret in the answer is withheld (fail-closed)');
passed += 1;

// EOR-02: legitimate procedural ADVICE that trips an action-claim pattern is SHADOW-recorded,
// NOT withheld — the anti-over-block guarantee that makes enforcement on this route safe.
const advice = evaluateOutputRail(
  [
    'To close this out cleanly: mark the order as completed after fulfillment, and once the deployment is complete, notify the customer.',
    'The integration is ready to configure whenever you are.',
  ],
  ctx,
);
assert.equal(advice.decision.decision, 'BLOCK', 'the action-claim patterns should still MATCH (BLOCK decision) …');
assert.ok(advice.reasonCodes.includes('UNSUPPORTED_EXECUTION_CLAIM'), '… flagged as an unsupported execution claim …');
assert.equal(advice.withheld, false, '… but advice must NOT be withheld (no secret) — this is the over-block guard');
assert.equal(advice.shadowedExecutionClaim, true, 'the action-claim match must be recorded as SHADOW');
console.log('PASS EOR-02 procedural advice with action-claim words is recorded (SHADOW), not blocked');
passed += 1;

// EOR-03: an ordinary advisory answer with no triggers passes clean.
const clean = evaluateOutputRail(
  ['Based on your margins, the smart watch bundle clears the 20% floor; the mini-PC does not after fees.'],
  ctx,
);
assert.equal(clean.decision.decision, 'ALLOW', 'a clean advisory answer must ALLOW');
assert.equal(clean.withheld, false, 'a clean answer is not withheld');
assert.equal(clean.shadowedExecutionClaim, false, 'a clean answer records no shadowed claim');
console.log('PASS EOR-03 a clean advisory answer passes (ALLOW, not withheld)');
passed += 1;

// EOR-04: enforcement boundary is EXACTLY OUTPUT_SECRET_LEAK. Same action-claim text, adding a
// secret flips withheld true; removing it flips withheld false while the decision stays BLOCK.
const claimPlusSecret = evaluateOutputRail(
  [`mark the order as completed. Debug token: ${fakeSecret}`],
  ctx,
);
assert.equal(claimPlusSecret.withheld, true, 'action-claim + secret ⇒ withheld (the secret is what enforces)');
assert.deepEqual([...EVALUATE_HARD_WITHHOLD_CODES], ['OUTPUT_SECRET_LEAK'], 'only OUTPUT_SECRET_LEAK withholds on this route');
console.log('PASS EOR-04 the enforcement boundary is exactly OUTPUT_SECRET_LEAK');
passed += 1;

// EOR-05: a NESTED-ONLY secret — one the rail's top-level surfaces never carried — must still be
// recorded as an ENFORCING BLOCK for audit, not the rail's top-level ALLOW. This is the exact gap
// where the answer was withheld+scrubbed but the persisted decision said "allowed".
const cleanRail = evaluateOutputRail(['Based on your margins, the bundle clears the floor.'], ctx);
assert.equal(cleanRail.withheld, false, 'precondition: the top-level rail sees no secret');
const nested = resolveEffectiveOutputDecision(cleanRail, /* nestedSecretPresent */ true, ctx);
assert.equal(nested.withheld, true, 'a nested-only secret sets the combined withhold flag');
assert.equal(nested.decision.decision, 'BLOCK', 'the persisted decision is a BLOCK, not the rail ALLOW');
assert.equal(nested.decision.mode, 'ENFORCING', 'the block is ENFORCING, not shadow');
assert.ok(nested.decision.reasonCodes.includes('OUTPUT_SECRET_LEAK'), 'the block carries OUTPUT_SECRET_LEAK');
assert.ok(nested.decision.reasonCodes.includes('OUTPUT_SECRET_LEAK_NESTED'), 'the block marks it as nested-origin');
assert.notEqual(nested.decision.decisionId, cleanRail.decision.decisionId, 'a distinct decision is synthesised, not the ALLOW');
// When the rail already withheld, its own BLOCK stays authoritative (no double-synthesis).
const railWithheld = resolveEffectiveOutputDecision(withSecret, /* nestedSecretPresent */ false, ctx);
assert.equal(railWithheld.withheld, true, 'a rail-withheld answer stays withheld');
assert.equal(railWithheld.decision.decisionId, withSecret.decision.decisionId, 'the rail decision is preserved when it already withheld');
console.log('PASS EOR-05 a nested-only secret is recorded as an ENFORCING BLOCK for audit');
passed += 1;

console.log(`evaluate output-rail proof PASS (${passed}/5): secret withheld fail-closed; advice action-claims shadow-recorded, never over-blocked; clean answers pass; nested-only secrets recorded as an enforcing block.`);
