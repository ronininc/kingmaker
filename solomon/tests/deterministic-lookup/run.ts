#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  tryDeterministicLookup, isSafeToCompute, tryPercentage, tryUnitConversion, tryDateDifference,
} from '../../server/src/intelligence/deterministic-lookup.js';

// Rung 1 widened with two MIT libraries. The parsers are GREEDY, and that is the
// danger: chrono finds a date inside "what were sales last Tuesday", which is a
// question about the operator's BUSINESS DATA. Answering it from the calendar
// would be instantly and confidently wrong.

const NOW = new Date('2026-07-25T12:00:00Z');

function main(): void {
  let passed = 0;

  // DL-01: exact arithmetic, with the working shown so it can be checked.
  const pct = tryPercentage('what is 15% of 4200');
  assert.equal(pct.answered, true);
  if (pct.answered) {
    assert.equal(pct.answer, '630');
    assert.match(pct.working, /15 \/ 100 x 4,200 = 630/);
  }
  console.log('PASS DL-01 percentages compute exactly, with the arithmetic shown for checking');
  passed += 1;

  // DL-02: unit conversion uses exact factors, and DECLINES what it does not know
  // rather than guessing a plausible-looking number.
  const kg = tryUnitConversion('convert 3 lbs to kg');
  assert.equal(kg.answered, true);
  if (kg.answered) assert.equal(kg.answer, '1.36 kg');
  assert.equal(tryUnitConversion('convert 40 furlongs to parsecs').answered, false);
  const mismatched = tryUnitConversion('convert 3 lbs to litres');
  assert.equal(mismatched.answered, false);
  if (!mismatched.answered) assert.match(mismatched.reason, /guessing at it would be worse/i);
  console.log('PASS DL-02 conversions use exact factors and decline unknown or mismatched units');
  passed += 1;

  // DL-03: date maths only when the question is EXPLICITLY about duration.
  const until = tryDateDifference('how many weeks until March 1', NOW);
  assert.equal(until.answered, true);
  if (until.answered) assert.match(until.answer, /days.*weeks.*from now/);
  assert.equal(tryDateDifference('what happened on March 1', NOW).answered, false);
  console.log('PASS DL-03 date maths fires only on explicit duration questions, never a bare date mention');
  passed += 1;

  // DL-04: THE TRAP. Business-data questions must be refused even though the
  // parsers can read them. This is the whole reason the guard exists.
  for (const q of [
    'what were sales last Tuesday',
    'how many covers did we do in March',
    'what is my margin on this product',
    'how much revenue did we make this month',
    'what is our inventory worth',
  ]) {
    const r = tryDeterministicLookup(q, NOW);
    assert.equal(r.answered, false, `"${q}" MUST be declined — it is about the operator's data`);
    if (!r.answered) assert.match(r.reason, /business data/i);
  }
  console.log('PASS DL-04 business-data questions are refused even when a date or number parses cleanly');
  passed += 1;

  // DL-05: the guard needs BOTH tests.
  assert.equal(isSafeToCompute('what is 15% of 4200').safe, true);
  assert.equal(isSafeToCompute('how many covers did we do').safe, false, 'computation shape but business data');
  assert.equal(isSafeToCompute('raise prices by 10%').safe, false, 'no computation shape');
  console.log('PASS DL-05 a question must both LOOK like a calculation and carry no business-data language');
  passed += 1;

  // DL-06: an advisory question is never hijacked by a number inside it.
  assert.equal(tryDeterministicLookup('should I raise prices by 10% at my restaurant', NOW).answered, false);
  console.log('PASS DL-06 a decision question containing a percentage is not answered as arithmetic');
  passed += 1;

  // DL-07: speed. This rung must be effectively free or it defeats its purpose.
  const started = Date.now();
  for (let i = 0; i < 200; i += 1) tryDeterministicLookup('what is 15% of 4200', NOW);
  const perCall = (Date.now() - started) / 200;
  assert.ok(perCall < 5, `rung 1 must be sub-5ms per call, measured ${perCall.toFixed(2)}ms`);
  console.log(`PASS DL-07 rung 1 costs ${perCall.toFixed(2)}ms per call — effectively free`);
  passed += 1;

  console.log(`deterministic lookup PASS (${passed}/7)`);
}
main();
