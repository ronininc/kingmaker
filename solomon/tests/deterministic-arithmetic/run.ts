#!/usr/bin/env tsx
// "WHAT IS 2 PLUS 2?" MUST ANSWER 4.
//
// It did not. It searched the internet — three pages, two distinct sites, six
// passages — found no checkable figure, returned a description of its own search
// methodology at confidence 0.2, and never said "four".
//
// deterministic-answers.ts already documents this exact failure in its own
// header, for "what time is it": the question fell through to the GENERAL
// business template and came back with "Solomon answers business-advice
// questions directly with practical levers..." at 0.9 confidence. The fix was
// applied to time, date and weekday. Everything else a local tool settles
// exactly — arithmetic first among them — kept falling down the same hole.
//
// Searching the web for 2+2 is not a weak answer, it is a category error.
// Nothing retrievable can make the value more true than computing it.

import assert from 'node:assert/strict';
import {
  resolveArithmetic, resolveDeterministicAnswer, isDeterministicQuery,
} from '../../server/src/intelligence/deterministic-answers.js';

function main(): void {
  let passed = 0;

  // DA-01: THE ONE FROM THE MICROPHONE.
  const two = resolveDeterministicAnswer('What is 2 plus 2?');
  assert.ok(two, 'must not fall through to search');
  assert.equal(two!.kind, 'arithmetic');
  assert.equal(two!.reading, '4');
  assert.match(two!.answer, /= 4\./);
  console.log(`PASS DA-01 "What is 2 plus 2?" -> ${two!.answer}`);
  passed += 1;

  // DA-02: Spoken forms. STT writes numbers as words as often as digits, so a
  // digits-only parser would fail on the primary input path.
  const spoken: Array<[string, string]> = [
    ['what is two plus two', '4'],
    ['what is forty one plus nine', '50'],
    ['what is seventeen times three', '51'],
    ['what is one hundred divided by four', '25'],
    ['what is twenty minus twelve', '8'],
  ];
  for (const [q, want] of spoken) {
    const r = resolveDeterministicAnswer(q);
    assert.ok(r, `${q} fell through`);
    assert.equal(r!.reading, want, `${q} -> ${r!.reading}, wanted ${want}`);
  }
  console.log('PASS DA-02 spoken number words are solved, not just digits');
  passed += 1;

  // DA-03: Digits and symbols.
  for (const [q, want] of [
    ['what is 12 * 12', '144'],
    ['what is 1,284.99 + 15.01', '1300'],
    ['what is 250 / 8', '31.25'],
    ['what is 100 - 42', '58'],
  ] as Array<[string, string]>) {
    const r = resolveArithmetic(q);
    assert.ok(r, `${q} fell through`);
    assert.equal(r!.reading, want, `${q} -> ${r!.reading}`);
  }
  console.log('PASS DA-03 digits, symbols, decimals and thousands separators');
  passed += 1;

  // DA-04: PERCENT OF — the shape an operator actually asks about money.
  for (const [q, want] of [
    ['what is 15% of 240', '36'],
    ['what is 20 percent of 1500', '300'],
  ] as Array<[string, string]>) {
    const r = resolveArithmetic(q);
    assert.ok(r, `${q} fell through`);
    assert.equal(r!.reading, want);
  }
  console.log('PASS DA-04 "15% of 240" is solved as a percentage, not a division');
  passed += 1;

  // DA-05: DIVISION BY ZERO IS NOT HANDED TO A MODEL. It is stated.
  const dz = resolveArithmetic('what is 10 divided by 0');
  assert.ok(dz);
  assert.match(dz!.reading, /undefined/i);
  console.log('PASS DA-05 division by zero is stated exactly, not passed to reasoning');
  passed += 1;

  // ── WHAT IT MUST NOT SWALLOW ───────────────────────────────────────────────

  // DA-06: THE IMPORTANT NEGATIVE. A sentence containing numbers is not a sum.
  // Swallowing these would be far worse than the bug being fixed — a real
  // business question answered with arithmetic.
  const notSums = [
    'our supplier quoted us 47 dollars a case for tomatoes',
    'we grew 20 percent last quarter',
    'should I raise prices on my lunch menu',
    'build me a walkthrough with a 3d model',
    'I have 3 locations and 12 staff',
  ];
  for (const q of notSums) {
    assert.equal(resolveDeterministicAnswer(q), null, `wrongly treated as arithmetic: ${q}`);
  }
  console.log('PASS DA-06 sentences that merely contain numbers are not solved as sums');
  passed += 1;

  // DA-07: The clock questions still win — arithmetic is checked last so "what
  // day is it" is never mistaken for a subtraction.
  for (const [q, kind] of [
    ['what time is it', 'time'],
    ['what is the date', 'date'],
    ['what day is it', 'weekday'],
  ] as Array<[string, string]>) {
    assert.equal(resolveDeterministicAnswer(q)!.kind, kind, q);
  }
  console.log('PASS DA-07 time, date and weekday still take precedence over arithmetic');
  passed += 1;

  // DA-08: A half-parseable expression DECLINES rather than guessing. A
  // confident wrong number is the worst outcome available here.
  for (const q of ['what is 5 plus', 'what is x plus 2', 'square root of the business']) {
    assert.equal(resolveArithmetic(q), null, `should have declined: ${q}`);
  }
  console.log('PASS DA-08 an expression it cannot fully parse declines instead of guessing');
  passed += 1;

  // DA-11: SQUARE ROOTS AND POWERS are fixed values too — computed here, never searched.
  // "what is the square root of 16" fell to the model/grounding lane; it must answer 4 instantly.
  for (const [q, want] of [
    ['what is the square root of 16', '4'],
    ['square root of 144', '12'],
    ['what is sqrt of 81', '9'],
    ['what is 2 to the power of 3', '8'],
    ['what is 5 squared', '25'],
    ['what is 3 cubed', '27'],
    ['what is 2^10', '1024'],
  ] as Array<[string, string]>) {
    const r = resolveDeterministicAnswer(q);
    assert.ok(r, `${q} fell through to search`);
    assert.equal(r!.kind, 'arithmetic', q);
    assert.equal(r!.reading, want, `${q} -> ${r!.reading}, wanted ${want}`);
  }
  // A negative radicand is stated exactly, not handed to a model.
  const negRoot = resolveArithmetic('what is the square root of -4');
  assert.ok(negRoot);
  assert.match(negRoot!.reading, /no real square root/i);
  console.log('PASS DA-11 square roots and powers resolve deterministically, negatives stated exactly');
  passed += 1;

  // DA-09: NO EVAL. The input is speech from an open microphone; handing it to an
  // evaluator would be remote code execution with extra steps.
  const src = require('node:fs').readFileSync('server/src/intelligence/deterministic-answers.ts', 'utf8');
  assert.ok(!/\beval\s*\(|new Function\s*\(/.test(src), 'arithmetic must never be evaluated');
  console.log('PASS DA-09 the expression is parsed, never evaluated');
  passed += 1;

  // DA-10: isDeterministicQuery agrees, so callers gating on it route correctly.
  assert.equal(isDeterministicQuery('what is 2 plus 2'), true);
  assert.equal(isDeterministicQuery('should I raise prices'), false);
  console.log('PASS DA-10 the routing predicate agrees with the resolver');
  passed += 1;

  console.log(`\ndeterministic-arithmetic ${passed}/11`);
  if (passed !== 11) { console.error('INCOMPLETE'); process.exit(1); }
}

main();
