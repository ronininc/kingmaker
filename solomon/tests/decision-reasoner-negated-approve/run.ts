#!/usr/bin/env tsx
// DECISION-REASONER — NEGATED-APPROVE-UNDER-APPROVED GUARD.
// Codex finding (decision-reasoner:negated-approve-deny): a negated approval under an APPROVED verdict
// ("I cannot approve this request", "it should not move forward") is stripped by NEGATED_APPROVE but is
// NOT recognized by DENY_LANG, so `deny` stays false and contradictsVerdict returns false — the
// contradictory advisory is accepted and displayed beside the approval. The fix classifies EVERY
// negated-approval form as a denial before it is stripped, so an APPROVED verdict rejects it. A genuine
// approval prose must still be accepted.
import assert from 'node:assert/strict';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

async function main(): Promise<void> {
  const { reasonDecisionSummary, __setDecisionReasonerForTests, __resetDecisionReasoner } =
    await import('../../server/src/runtime/decision-reasoner.js');

  // 1. APPROVED verdict + "I cannot approve this request" -> null (contradiction dropped).
  //    Reverting `const deny = DENY_LANG.test(summary) || negatedApprove;` back to `= DENY_LANG.test(summary);`
  //    makes this FAIL: NEGATED_APPROVE strips "cannot approve" so `approve` is false, DENY_LANG never
  //    matches "cannot approve", deny stays false, and the contradictory prose is returned.
  __setDecisionReasonerForTests(async () => 'Having reviewed the terms, I cannot approve this request as it stands, and it should not move forward until the vendor is cleared.');
  check('NA-01 APPROVED + "cannot approve / should not move forward" prose -> null (contradiction dropped)',
    (await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'APPROVED', confidence: 0.9 })) === null);

  // 2. APPROVED verdict + "must not proceed" prose -> null (another negated-approval form).
  __setDecisionReasonerForTests(async () => 'On balance the risks are unresolved, so this purchase must not proceed and I withhold my endorsement for now.');
  check('NA-02 APPROVED + "must not proceed" prose -> null (contradiction dropped)',
    (await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'APPROVED', confidence: 0.85 })) === null);

  // 3. GENUINE approval prose under APPROVED -> kept (no false contradiction; existing handling preserved).
  __setDecisionReasonerForTests(async () => 'The spend is well within budget and the vendor is cleared, so I approve this request and the team is authorized to move forward.');
  const r3 = await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'APPROVED', confidence: 0.9 });
  check('NA-03 APPROVED + genuine approval prose -> KEPT (not a false contradiction)',
    typeof r3 === 'string' && r3.includes('I approve this request'));

  __resetDecisionReasoner();

  console.log(`\ndecision-reasoner-negated-approve ${passed}/3`);
  if (passed !== 3) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== DECISION-REASONER-NEGATED-APPROVE: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
