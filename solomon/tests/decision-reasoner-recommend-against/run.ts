#!/usr/bin/env tsx
// DECISION-REASONER — RECOMMEND-AGAINST / ADVISE-WAITING GUARD.
// Codex finding (decision-reasoner:recommend-against): a recommendation-against / advise-waiting /
// hold-off advisory under an APPROVED verdict ("I recommend against this purchase", "I advise waiting",
// "I would hold off") uses no approval verb (so NEGATED_APPROVE misses it) and no block/deny/reject verb
// (so DENY_LANG misses it), leaving `deny` false and contradictsVerdict false — the contradictory
// advisory is accepted, displayed, and spoken right after a governed APPROVAL. The fix adds a
// RECOMMEND_AGAINST pattern OR'd into the denial signal. A genuine approval must still be accepted.
import assert from 'node:assert/strict';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

async function main(): Promise<void> {
  const { reasonDecisionSummary, __setDecisionReasonerForTests, __resetDecisionReasoner } =
    await import('../../server/src/runtime/decision-reasoner.js');

  // 1. APPROVED verdict + "I recommend against this purchase" -> null (contradiction dropped).
  //    Reverting `const deny = DENY_LANG.test(summary) || negatedApprove || RECOMMEND_AGAINST.test(summary);`
  //    back to `= DENY_LANG.test(summary) || negatedApprove;` makes this FAIL: neither DENY_LANG nor
  //    NEGATED_APPROVE matches "recommend against", so deny stays false and the advisory is returned.
  __setDecisionReasonerForTests(async () => 'Having weighed the terms, I recommend against this purchase because the vendor references are still unverified and the price is above market.');
  check('RA-01 APPROVED + "recommend against" prose -> null (contradiction dropped)',
    (await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'APPROVED', confidence: 0.9 })) === null);

  // 2. APPROVED verdict + "I advise waiting" -> null (advise-waiting form).
  __setDecisionReasonerForTests(async () => 'The upside is real but the timing is poor, so I advise waiting until the next quarter before committing any funds.');
  check('RA-02 APPROVED + "advise waiting" prose -> null (contradiction dropped)',
    (await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'APPROVED', confidence: 0.85 })) === null);

  // 3. APPROVED verdict + "I would hold off" -> null (hold-off form).
  __setDecisionReasonerForTests(async () => 'Given the open compliance questions, I would hold off on this spend and do not recommend proceeding right now.');
  check('RA-03 APPROVED + "hold off / do not recommend" prose -> null (contradiction dropped)',
    (await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'APPROVED', confidence: 0.8 })) === null);

  // 4. GENUINE approval prose under APPROVED -> kept (no false contradiction; "recommend proceeding" is fine).
  __setDecisionReasonerForTests(async () => 'The spend is within budget and the vendor is cleared, so I approve this request and recommend proceeding without delay.');
  const r4 = await reasonDecisionSummary({ query: 'Approve the deal?', verdict: 'APPROVED', confidence: 0.9 });
  check('RA-04 APPROVED + genuine approval prose -> KEPT (not a false contradiction)',
    typeof r4 === 'string' && r4.includes('I approve this request'));

  __resetDecisionReasoner();

  console.log(`\ndecision-reasoner-recommend-against ${passed}/4`);
  if (passed !== 4) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== DECISION-REASONER-RECOMMEND-AGAINST: PASS ===');
}

main().catch((e) => { console.error(e); process.exit(1); });
