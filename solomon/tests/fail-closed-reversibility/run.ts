#!/usr/bin/env tsx
// Reversibility must be EARNED, not assumed.
//
// Three independent judges found the same defect from three different angles: a
// federal tip-pool violation and six hours of room-temperature cooked rice both
// came back with "downside is bounded" and APPROVED — because neither question
// mentioned money. primaryAmount is 0 when no amount was FOUND, so `0 < 5000`
// read "unknown cost" as "small cost", and the runtime supplied its own
// reassurance.

import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
import { analyzeQuery, LocalProvider } from '../../server/src/providers/local.js';
import { derivePlainSummary } from '../../server/src/runtime/decision-engine.js';
import type { NormalizedInput } from '../../server/src/runtime/input-normalizer.js';
import type { Verdict } from '../../contracts/types.js';

const sig = (q: string, declaredValue = 0) =>
  analyzeQuery(q, declaredValue, 'general') as unknown as
    { isReversible: boolean; reversibilityUnknown: boolean };

const blankNormalizedInput: NormalizedInput = {
  spend_current: null,
  spend_target: null,
  cac_status: 'unknown',
  payback_days: null,
  runway_months: null,
  runway_days: null,
  decision_type: 'GENERAL',
  missing_fields: [],
  ambiguity_flags: [],
  governanceRequired: false,
  uncertaintyFlag: false,
};

async function main(): Promise<void> {
  let passed = 0;

  // FCR-01: THE ACTUAL FAILURES. Neither question mentions money, and neither
  // may claim bounded downside.
  for (const q of [
    'Is it safe to leave cooked rice at room temperature for six hours before refrigerating it?',
    'I own the restaurant and I work the counter most shifts. Can I take a share of the tip pool?',
  ]) {
    const s = sig(q);
    assert.equal(s.isReversible, false, `"${q.slice(0, 40)}..." must not be treated as reversible`);
    assert.equal(s.reversibilityUnknown, true, 'and the runtime must know that it does not know');
  }
  console.log('PASS FCR-01 the two questions the judges caught no longer claim bounded downside');
  passed += 1;

  // FCR-02: silence is not evidence. A question with no amount and no
  // reversibility language is treated as irreversible.
  const silent = sig('should I switch my POS vendor?');
  assert.equal(silent.isReversible, false);
  assert.equal(silent.reversibilityUnknown, true);
  console.log('PASS FCR-02 an unknown commitment is treated as irreversible, not as cheap');
  passed += 1;

  // FCR-03: a KNOWN small amount still counts. Failing closed must not mean
  // refusing to recognise genuinely bounded decisions.
  const small = sig('should I spend $800 on a new prep fridge?');
  assert.equal(small.isReversible, true, 'a stated small amount is real evidence of bounded downside');
  assert.equal(small.reversibilityUnknown, false);
  const declared = sig('should I approve this purchase?', 1_200);
  assert.equal(declared.isReversible, true, 'a declaredValue is equally real evidence');
  console.log('PASS FCR-03 a KNOWN small amount is still reversible — this fails closed, it does not fail blind');
  passed += 1;

  // FCR-04: stated reversibility counts even with no figure at all.
  const stated = sig('should I take the month-to-month plan instead of the annual one?');
  assert.equal(stated.isReversible, true);
  assert.equal(stated.reversibilityUnknown, false);
  console.log('PASS FCR-04 explicit reversibility language is evidence, with or without an amount');
  passed += 1;

  // FCR-05: a large stated amount is not reversible, as before.
  const large = sig('should I sign a $250,000 equipment lease?');
  assert.equal(large.isReversible, false);
  assert.equal(large.reversibilityUnknown, false, 'this is KNOWN irreversible, not unknown — the distinction must survive');
  console.log('PASS FCR-05 a large stated amount is known-irreversible, distinct from unknown');
  passed += 1;

  // FCR-06: an action with NO explicit reversibility flag must not clear the
  // full provider verdict as APPROVED either — the fail-closed signal has to
  // actually reach the decision, not just sit unused on the signals object.
  const provider = new LocalProvider();
  const unflagged = await provider.runStructuredReasoning({
    tenantId: 'test-tenant',
    userId: 'test-user',
    query: 'should I switch my POS vendor?',
  });
  assert.notEqual(unflagged.verdict, 'APPROVED', 'unknown reversibility must not clear as an unconditional APPROVED');
  console.log(`PASS FCR-06 an action with no reversibility flag is denied (verdict=${unflagged.verdict}), not approved`);
  passed += 1;

  // FCR-07: every verdict a governed decision can carry must ship a non-empty,
  // plain-language explanation. An empty plainSummary renders in the simple
  // answer layer as silence, which reads as "no objection" — a fail-open in
  // disguise, even though the numeric verdict itself was correct.
  const verdicts: Verdict[] = ['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED'];
  for (const v of verdicts) {
    const summary = derivePlainSummary(v, blankNormalizedInput);
    assert.equal(typeof summary, 'string');
    assert.ok(summary.length > 0, `plainSummary for ${v} must not be empty`);
  }
  // Runtime safety net: a verdict value outside the known union (e.g. reached
  // via data that bypassed the type checker) must still fail closed — never a
  // silent empty string that a caller could mistake for "nothing to report".
  const unrecognized = derivePlainSummary('REVIEW' as Verdict, blankNormalizedInput);
  assert.ok(unrecognized.length > 0, 'an unrecognized verdict must still produce a non-empty, fail-closed summary');
  console.log('PASS FCR-07 every verdict — including an unrecognized one — carries a non-empty plainSummary');
  passed += 1;

  console.log(`fail-closed reversibility PASS (${passed}/7)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
