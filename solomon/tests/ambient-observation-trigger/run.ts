#!/usr/bin/env tsx
// WHAT MAKES SOLOMON NOTICE.
//
// The load-bearing test is AOT-04. To know whether "$47 a case" is high, Solomon
// must look something up — and what leaves the machine has to be a GENERIC market
// question, never the operator's own figure or who they buy from. Their number is
// the thing being checked; it is not a search term. A leak here would not
// announce itself, so it is asserted rather than assumed.

import assert from 'node:assert/strict';
import {
  extractQuantifiedClaim, buildSafeLookupQuery, leaksOperatorData, observationFromComparison,
} from '../../server/src/intelligence/ambient-observation-trigger.js';
import { decideSurfacing, createSurfacingState } from '../../server/src/intelligence/proactive-surfacing.js';

const src = (extract: string, url = 'https://example.com/wholesale') => ({ url, extract });

async function main(): Promise<void> {
  let passed = 0;

  // AOT-01: a quantified claim about their OWN business is recognised.
  const claim = extractQuantifiedClaim('Our supplier quoted us $47 a case for tomatoes this week.');
  assert.ok(claim, 'a possessive commercial claim with a figure must be extracted');
  assert.equal(claim!.statedValue, 47);
  assert.equal(claim!.unit, 'currency');
  assert.match(claim!.subject, /tomato/);
  console.log(`PASS AOT-01 extracted a claim: subject "${claim!.subject}", value ${claim!.statedValue}`);
  passed += 1;

  // AOT-02: A NUMBER ALONE IS NOT A CLAIM. "There were 40 people in here" is not
  // something to fact-check, and treating it as one is how an assistant becomes
  // tiresome.
  assert.equal(extractQuantifiedClaim('There were 40 people in here on Saturday.'), null);
  assert.equal(extractQuantifiedClaim('Wholesale tomatoes run about $41 a case.'), null,
    'a fact about the world with no possessive is not the operator\'s claim');
  assert.equal(extractQuantifiedClaim('Our team is great.'), null, 'no figure, no claim');
  console.log('PASS AOT-02 a bare number, a world fact, and a figure-less remark are all ignored');
  passed += 1;

  // AOT-03: percentages work too.
  const pct = extractQuantifiedClaim('We are paying 34% food cost right now.');
  assert.ok(pct);
  assert.equal(pct!.unit, 'percent');
  assert.equal(pct!.statedValue, 34);
  console.log('PASS AOT-03 a percentage claim is extracted as a percentage');
  passed += 1;

  // AOT-04: THE EGRESS RULE. What leaves must be a generic market question with
  // NO figure, NO currency and NO possessive.
  const query = buildSafeLookupQuery(claim!);
  const leaks = leaksOperatorData(query, claim!);
  assert.deepEqual(leaks, [], `the outbound query leaked: ${leaks.join(', ')} — query was "${query}"`);
  assert.ok(!query.includes('47'), 'their figure must never be a search term');
  assert.ok(/tomato/.test(query), 'but the subject must survive, or the lookup is useless');
  console.log(`PASS AOT-04 the outbound query is "${query}" — subject kept, figure and possessive stripped`);
  passed += 1;

  // AOT-05: and the leak detector itself is not vacuous — it CATCHES a bad query.
  const bad = leaksOperatorData('our supplier tomato $47 a case', claim!);
  assert.ok(bad.length >= 3, `a leaking query must be caught; got ${JSON.stringify(bad)}`);
  console.log(`PASS AOT-05 a leaking query is caught on ${bad.length} counts — the detector is not vacuous`);
  passed += 1;

  // AOT-06: no benchmark FOUND means no observation. An absent figure is not a
  // zero and not an average — inventing a comparison from it is the fabrication
  // the surfacing rules exist to prevent.
  assert.equal(observationFromComparison(claim!, []), null, 'no sources, no observation');
  assert.equal(observationFromComparison(claim!, [src('Tomatoes are popular this season.')]), null,
    'a source with no figure cannot produce a comparison');
  console.log('PASS AOT-06 without a benchmark figure in the retrieved text, no observation is produced');
  passed += 1;

  // AOT-07: a real comparison, with the MEDIAN so one outlier cannot move it.
  const obs = observationFromComparison(claim!, [
    src('Case prices averaged $41 across distributors.'),
    src('Most suppliers quote $42 per case.'),
    src('One premium organic vendor lists $95 per case.'),
  ], () => new Date('2026-07-26T00:00:00Z'));
  assert.ok(obs, 'three sources with figures should produce a comparison');
  // Median of 41, 42, 95 is 42 — the $95 outlier must NOT drag it.
  assert.ok(Math.abs(obs!.magnitude - (47 - 42) / 42) < 0.001, `median must resist the outlier; magnitude was ${obs!.magnitude}`);
  assert.match(obs!.text, /12% above/);
  assert.match(obs!.text, /I'm seeing/, 'phrased as what Solomon retrieved, not as a verdict');
  console.log(`PASS AOT-07 comparison uses the MEDIAN — a $95 outlier does not move it: "${obs!.text.slice(0, 62)}..."`);
  passed += 1;

  // AOT-08: END TO END. The candidate must clear the surfacing gates and be
  // spoken — the two halves have to actually fit together.
  const decision = decideSurfacing(obs!, createSurfacingState(), Date.parse('2026-07-26T00:00:00Z'));
  assert.equal(decision.speak, true, `the observation should be speakable: ${JSON.stringify(decision)}`);
  if (decision.speak) assert.match(decision.utterance, /12% above/);
  console.log('PASS AOT-08 the candidate clears the surfacing gates and is spoken — the halves fit');
  passed += 1;

  // AOT-09: and a SMALL gap produces a candidate that surfacing correctly
  // silences, rather than the trigger deciding materiality itself. One concern
  // per module.
  const small = observationFromComparison(
    { ...claim!, statedValue: 43 }, [src('Case prices averaged $42.')], () => new Date('2026-07-26T00:00:00Z'));
  assert.ok(small, 'a small gap still produces a candidate');
  const silenced = decideSurfacing(small!, createSurfacingState(), Date.parse('2026-07-26T00:00:00Z'));
  assert.equal(silenced.speak, false);
  assert.equal((silenced as { code: string }).code, 'NOT_MATERIAL');
  console.log('PASS AOT-09 a 2% gap is produced but silenced by the materiality gate, not by the trigger');
  passed += 1;

  console.log(`ambient observation trigger PASS (${passed}/9)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
