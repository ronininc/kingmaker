#!/usr/bin/env tsx
// LIBRARY-FIRST GROUNDING PRECISION — a static reference corpus must not PREEMPT the web on
// specific-fact lookups it only keyword-matches the SUBJECT of.
//
// Live defect on an 8GB M3 (found via the solomon CLI): "Who won the 2022 FIFA World Cup?" was
// answered from local corpus shards — an AFC-qualification page, a dictionary entry for "global",
// a 1977 diplomatic cable — because genuinelyCoveredByLibrary() counted the generic tokens
// world/cup/2022 SCATTERED across unrelated documents and cleared its 0.6 coverage bar, so the
// live web was never consulted (informational-engine.ts library-then-web order). Lexical coverage
// cannot tell "mentions the 2022 World Cup" from "states who won it", so a specific-RESULT /
// MEASUREMENT / current-holder question now defers to the web (which reliably holds the answer),
// exactly as advice/current-events questions already do. Conceptual/definitional questions are
// unaffected — a reference corpus genuinely answers those.

import assert from 'node:assert/strict';
import {
  genuinelyCoveredByLibrary,
  isSpecificFactLookup,
} from '../../server/src/intelligence/informational-engine.js';

// A pair of strong, distinct, non-'language' passages that DO cover the query's subject terms —
// i.e. coverage would pass on its own, so any FALSE below is the specific-fact decline at work.
const P = (sourceId: string, matchedTerms: string[]) => ({ document: { sourceId }, matchedTerms });
const covering = (terms: string[]) => [
  P('corpus:encyclopedia:a', terms),
  P('corpus:history:b', terms),
];

async function main(): Promise<void> {
  let passed = 0;

  // GLP-01: the exact live failure — a "who won" result question, with passages that DO cover the
  // subject, is NOT counted as covered → it defers to the web.
  assert.equal(genuinelyCoveredByLibrary('who won the 2022 fifa world cup', covering(['world', 'cup', '2022', 'fifa']), 'PARTIAL'), false,
    '"who won ..." must defer to the web even when the subject terms are keyword-covered');
  assert.equal(isSpecificFactLookup('who won the 2022 fifa world cup'), true);
  console.log('GLP-01 "who won the 2022 FIFA World Cup" defers to the web (subject-only keyword coverage rejected)');
  passed += 1;

  // GLP-02: a concrete-measurement question defers too.
  assert.equal(genuinelyCoveredByLibrary('how tall is mount everest', covering(['mount', 'everest', 'tall']), 'PARTIAL'), false,
    '"how tall ..." is a measurement lookup → web');
  assert.equal(genuinelyCoveredByLibrary('what is the capital of japan', covering(['capital', 'japan']), 'PARTIAL'), false,
    '"what is the capital of ..." → web');
  console.log('GLP-02 measurement / specific-value lookups ("how tall", "what is the capital of") defer to the web');
  passed += 1;

  // GLP-03: NO over-decline — a genuinely-covered CONCEPTUAL question still uses the library.
  assert.equal(isSpecificFactLookup('the philosophy of the stoics'), false, 'a concept question is not a specific-fact lookup');
  assert.equal(genuinelyCoveredByLibrary('the philosophy of the stoics', covering(['philosophy', 'stoics']), 'FULL'), true,
    'a covered conceptual question still grounds on the library');
  console.log('GLP-03 a covered conceptual question ("the philosophy of the stoics") still uses the library — no over-decline');
  passed += 1;

  // GLP-04: a definitional "who is <figure>" / "what is <concept>" is NOT swept up as a specific fact,
  // so an encyclopedia bio/definition still grounds locally.
  assert.equal(isSpecificFactLookup('who is Aristotle'), false, '"who is <figure>" is definitional, not a result lookup');
  assert.equal(isSpecificFactLookup('what is photosynthesis'), false, '"what is <concept>" is definitional');
  assert.equal(genuinelyCoveredByLibrary('what is quantum entanglement', covering(['quantum', 'entanglement']), 'FULL'), true,
    'a covered multi-term concept question still uses the library');
  console.log('GLP-04 definitional "who is <figure>" / "what is <concept>" are not declined — the library still answers them');
  passed += 1;

  // GLP-05: the pre-existing advice/current-events decline is intact (regression guard).
  assert.equal(genuinelyCoveredByLibrary('should we raise prices this quarter', covering(['raise', 'prices', 'quarter']), 'FULL'), false,
    'advice/current-events questions still defer off the library');
  console.log('GLP-05 advice/current-events questions still defer off the library (unchanged)');
  passed += 1;

  // GLP-06: honest floors preserved — empty query / no passages never "covered".
  assert.equal(genuinelyCoveredByLibrary('', covering(['x', 'y']), 'FULL'), false, 'empty query is never covered');
  assert.equal(genuinelyCoveredByLibrary('the philosophy of the stoics', [], 'FULL'), false, 'no passages is never covered');
  console.log('GLP-06 empty query / no passages are never counted as covered');
  passed += 1;

  for (const query of ['What is the news of the week?', 'breaking election headline', 'weather forecast', 'exchange rate']) {
    const terms = query.toLowerCase().match(/[a-z]+/g)!;
    assert.equal(genuinelyCoveredByLibrary(query, covering(terms), 'FULL'), false,
      `full lexical coverage cannot establish freshness: ${query}`);
  }
  console.log('GLP-07 news, headlines, weather and rates reject even full library keyword coverage');
  passed += 1;

  // GLP-08: a SUPERLATIVE is a specific-fact lookup. "What is the tallest mountain in Arizona" was answered
  // from raw "Mountain" wikitext, a Eucalyptus article and a FRUS letter at "90% confident" (live, 2026-09-26).
  for (const query of ['what is the tallest mountain in Arizona', 'which is the largest lake in Utah', 'who was the first person on the moon']) {
    assert.equal(isSpecificFactLookup(query), true, `superlative is a specific fact: ${query}`);
    const terms = query.toLowerCase().match(/[a-z]+/g)!;
    assert.equal(genuinelyCoveredByLibrary(query, covering(terms), 'FULL'), false, `superlative defers to the web: ${query}`);
  }
  console.log('GLP-08 superlatives ("the tallest / largest / first …") defer to the web');
  passed += 1;

  // GLP-09: the library's own PARTIAL verdict stands. Passages that each carry a FRAGMENT of the question
  // must not be unioned back into full coverage by this gate.
  const fragments = [P('corpus:encyclopedia:simplewiki_xml_bz2', ['stoics', 'philosophy']), P('corpus:history:frus', ['philosophy', 'stoics'])];
  assert.equal(genuinelyCoveredByLibrary('the philosophy of the stoics', fragments, 'PARTIAL'), false,
    'a PARTIAL library verdict is never overridden into coverage');
  console.log('GLP-09 a PARTIAL library verdict is never rebuilt into coverage from fragments');
  passed += 1;

  console.log(`\ngrounding-library-precision ${passed}/9`);
  if (passed !== 9) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
