#!/usr/bin/env tsx
// Proves composeExtractiveAnswer strips COMPOUND source-native footnotes ([2-3], [4,5], [4, 5]) from an
// accepted passage before appending its own mapped [n] citation — so every bracketed number the reader
// sees maps to the emitted Sources list, and none is a dangling/misleading source-native footnote.
//
// Finding (reasoning-scaffold:compound-footnotes): stripSourceMarkers removed single [n] markers but not
// compound numeric footnotes [n-m] / [n,m]. A leftover [2-3] in the composed answer collided with the
// composer's freshly-appended [n] markers — the only ones that map to `citations` — so it read as a
// citation pointing at nothing (or at an unrelated composer entry).
//
// It must ALSO leave genuine numeric data alone: an UNBRACKETED range like "2-3 days" is real content,
// not a footnote, and must survive verbatim.
import assert from 'node:assert/strict';
import { composeExtractiveAnswer, type ReasonedAnswer, type ReadPassage } from '../../server/src/intelligence/reasoning-scaffold.js';

function passage(text: string): ReadPassage {
  return {
    text,
    source: 'Trade Journal',
    url: 'https://example.com/report',
    fromCounterSearch: false,
    register: 'PLAIN',
    registerNote: 'plain declarative wording',
    carriesFigure: false,
  };
}

function reasonedWith(text: string): ReasonedAnswer {
  // composeExtractiveAnswer reads only `.passages`; the rest is filled to satisfy the type.
  return { passages: [passage(text)] } as unknown as ReasonedAnswer;
}

function bracketedNumericTokens(answer: string): string[] {
  return answer.match(/\[\s*\d[^\]]*\]/g) ?? [];
}

function main(): void {
  // CF-01: a passage carrying a compound RANGE footnote [2-3] and a compound LIST footnote [4,5], plus a
  // genuine unbracketed range "2-3 days". The composed answer must keep "2-3 days", drop both bracketed
  // source footnotes, and carry only the composer's own [1] marker.
  const composed = composeExtractiveAnswer(
    reasonedWith('Contribution margin recovered within 2-3 days of the price change [2-3], and a later review [4,5] confirmed it held.'),
  );
  assert.ok(composed, 'expected a composed answer from one eligible passage');
  const answer = composed!.answer;

  assert.ok(!answer.includes('[2-3]'), `compound RANGE footnote [2-3] must be stripped, got: ${answer}`);
  assert.ok(!answer.includes('[4,5]'), `compound LIST footnote [4,5] must be stripped, got: ${answer}`);
  assert.ok(answer.includes('2-3 days'), `genuine unbracketed range "2-3 days" must be preserved, got: ${answer}`);

  const brackets = bracketedNumericTokens(answer);
  assert.deepEqual(brackets, ['[1]'],
    `the only bracketed numeric token must be the composer's own mapped [1], got: ${JSON.stringify(brackets)}`);
  assert.equal(composed!.citations.length, 1, 'exactly one citation should map the [1] marker');
  assert.equal(composed!.citations[0]!.n, 1, 'the single citation must be numbered [1]');
  console.log('PASS CF-01 compound [2-3]/[4,5] stripped; "2-3 days" preserved; only [1] remains');

  // CF-02: spaced list form [4, 5] is equally a footnote and must go too.
  const spaced = composeExtractiveAnswer(
    reasonedWith('Operators reported no measurable churn after the increase [4, 5] over the study window.'),
  );
  assert.ok(spaced, 'expected a composed answer for the spaced-list case');
  assert.ok(!spaced!.answer.includes('[4, 5]'), `spaced compound list [4, 5] must be stripped, got: ${spaced!.answer}`);
  assert.deepEqual(bracketedNumericTokens(spaced!.answer), ['[1]'],
    `only the composer's [1] should remain, got: ${JSON.stringify(bracketedNumericTokens(spaced!.answer))}`);
  console.log('PASS CF-02 spaced compound list [4, 5] stripped');

  // CF-03: a bracketed DECIMAL [0.5] is data, not a footnote list (its separator is '.', not ','/'-'),
  // and must be preserved — the compound-footnote strip must not over-reach into real bracketed values.
  const decimal = composeExtractiveAnswer(
    reasonedWith('The elasticity estimate was near [0.5] across the sampled venues that year.'),
  );
  assert.ok(decimal, 'expected a composed answer for the decimal case');
  assert.ok(decimal!.answer.includes('[0.5]'), `bracketed decimal [0.5] is data and must be preserved, got: ${decimal!.answer}`);
  console.log('PASS CF-03 bracketed decimal [0.5] preserved (not treated as a compound footnote)');

  console.log('\nREASONING_SCAFFOLD_COMPOUND_FOOTNOTES PASS');
}

main();
