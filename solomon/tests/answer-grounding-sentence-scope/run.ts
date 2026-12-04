#!/usr/bin/env tsx
// Proves phrase-support in verifyAnswerGrounding is SENTENCE-SCOPED — a specific anchored in one
// sentence can no longer borrow its supporting neighbours from a DIFFERENT sentence.
//
// The report gates whether fabricated specifics may be asserted or spoken, so a cross-sentence match
// is a real hallucination hole. Finding example: source "The team has 42 engineers. Device costs
// increased this year." + answer "The device costs 42 dollars." previously returned GROUNDED (42 anchored
// sentence 1 while device/costs matched sentence 2). It must be UNGROUNDED.
import assert from 'node:assert/strict';
import { verifyAnswerGrounding } from '../../server/src/guardrails/answer-grounding.js';

const src = (detail: string) => [{ state: 'ONLINE_PROVEN' as const, label: 'src', value: 'https://example.com/x', detail }];

function main(): void {
  // XS-01: the finding's cross-sentence hole is closed.
  const crossSentence = verifyAnswerGrounding(
    'The device costs 42 dollars.',
    src('The team has 42 engineers. Device costs increased this year.'),
  );
  assert.equal(crossSentence.verdict, 'UNGROUNDED',
    `a specific whose only support is in another sentence must be UNGROUNDED, got ${crossSentence.verdict}`);
  console.log('PASS XS-01 a cross-sentence borrowed context no longer grounds a fabricated specific');

  // XS-02: a genuinely same-sentence grounded claim STILL grounds (the fix does not over-reject).
  const sameSentence = verifyAnswerGrounding(
    'The device costs 42 dollars.',
    src('Pricing update: the device costs 42 dollars now. Shipping is unchanged.'),
  );
  assert.equal(sameSentence.verdict, 'GROUNDED',
    `a specific supported within its own sentence must still be GROUNDED, got ${sameSentence.verdict}`);
  console.log('PASS XS-02 a specific supported inside its own sentence still grounds');

  // XS-03: a number immediately before a sentence-ending period keeps its OWN sentence's support
  // (the split is on period+whitespace, so it lands at the real boundary, not inside "130 million").
  const nearBoundary = verifyAnswerGrounding(
    'The round was 130 million.',
    src('The startup raised 130 million dollars. Investors were pleased.'),
  );
  assert.equal(nearBoundary.verdict, 'GROUNDED',
    `a specific supported within its sentence (even next to the boundary) must ground, got ${nearBoundary.verdict}`);
  console.log('PASS XS-03 a specific next to a sentence boundary still grounds within its own sentence');

  console.log('\nANSWER_GROUNDING_SENTENCE_SCOPE PASS');
}

main();
