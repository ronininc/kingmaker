#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  composeExtractiveAnswer,
  type ReadPassage,
  type ReasonedAnswer,
} from '../../server/src/intelligence/reasoning-scaffold.js';

// A counter-search passage is surfaced while probing for PROBLEMS with the
// proposition — not as plain corroboration. renderReasoning labels such a
// passage with '(found when looking for problems)'. composeExtractiveAnswer,
// which builds a DIRECT answer from the same accepted passages, sorted only by
// composeRank (which ignores fromCounterSearch), used to emit the counter-search
// span as unqualified supporting evidence — inverting its meaning. This test
// guards that the qualifier now travels with the composed answer.

// composeExtractiveAnswer only reads reasoned.passages, so a minimal object is
// sufficient. Cast keeps the fields the composer never touches out of the way.
function composeFrom(passages: ReadPassage[]): ReturnType<typeof composeExtractiveAnswer> {
  return composeExtractiveAnswer({ passages } as unknown as ReasonedAnswer);
}

function main(): void {
  let passed = 0;

  // CSL-01: a counter-search passage that LEADS the composed answer (PLAIN +
  // figure ranks first) must carry the origin qualifier, and its citation marker
  // must stay intact. Without the qualifier the span reads as plain support.
  const lead: ReadPassage = {
    text: 'Operators who raised prices saw a 30% drop in repeat custom within one quarter.',
    source: 'Trade Weekly',
    url: 'https://trade.example.com/churn',
    fromCounterSearch: true,
    register: 'PLAIN',
    registerNote: '',
    carriesFigure: true,
  };
  const composed = composeFrom([lead]);
  assert.ok(composed, 'a single eligible passage must compose an answer');
  assert.match(
    composed!.answer,
    /\(found when looking for problems\)/,
    'the counter-search lead span must carry the origin qualifier',
  );
  // The qualifier precedes the [n] marker; the citation must remain bound.
  assert.match(composed!.answer, /\(found when looking for problems\) \[1\]/, 'qualifier sits before the intact [1] marker');
  assert.equal(composed!.citations.length, 1);
  assert.equal(composed!.citations[0]!.url, 'https://trade.example.com/churn');
  console.log('PASS CSL-01 a counter-search lead passage is qualified in the composed answer, citation intact');
  passed += 1;

  // CSL-02: an ordinary (non-counter-search) passage must NOT be qualified — the
  // label is reserved for spans found while probing for problems.
  const plain: ReadPassage = {
    text: 'A phased price increase across the menu preserves repeat custom over time.',
    source: 'Margin Guide',
    url: 'https://guide.example.com/phased',
    fromCounterSearch: false,
    register: 'PLAIN',
    registerNote: '',
    carriesFigure: false,
  };
  const plainComposed = composeFrom([plain]);
  assert.ok(plainComposed, 'the plain passage composes an answer');
  assert.ok(
    !/found when looking for problems/i.test(plainComposed!.answer),
    'a non-counter-search passage must never carry the counter-search qualifier',
  );
  console.log('PASS CSL-02 an ordinary passage is not falsely labelled as a counter-search finding');
  passed += 1;

  // CSL-03: mixed passages — the plain figure-bearing support leads, the
  // counter-search span follows and is the ONLY one qualified.
  const support: ReadPassage = {
    text: 'Menus that raised entree prices by 12% held their covers steady across the year.',
    source: 'Sector Report',
    url: 'https://report.example.com/covers',
    fromCounterSearch: false,
    register: 'PLAIN',
    registerNote: '',
    carriesFigure: true,
  };
  const mixed = composeFrom([support, lead]);
  assert.ok(mixed, 'the mixed set composes an answer');
  const qualifierCount = (mixed!.answer.match(/found when looking for problems/g) ?? []).length;
  assert.equal(qualifierCount, 1, 'exactly the one counter-search span is qualified');
  assert.equal(mixed!.citations.length, 2, 'both spans are cited');
  console.log('PASS CSL-03 in a mixed answer only the counter-search span is qualified; both citations kept');
  passed += 1;

  console.log(`counter-search label PASS (${passed}/3)`);
}

main();
