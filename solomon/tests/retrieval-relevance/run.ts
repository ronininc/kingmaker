#!/usr/bin/env tsx
// RETRIEVAL RELEVANCE — assistant-directed meta words must not become topical query terms.
//
// The topical-relevance gate (source-attribution.ts) scores a fetched source against the
// query's MEANINGFUL terms (long content words minus STOP_TERMS). A request phrased as an
// instruction to Solomon — "give me a GROUNDED ANSWER about X, ACTUALLY, right now" —
// carried "grounded"/"answer"/"actually" as meaningful terms, so a page ABOUT grounded
// answers (a GTM community, a blog on why AI answers fail) matched them and was accepted as
// DIRECT evidence for a completely unrelated question. Observed live on an 8GB M3. This
// suite pins that those meta/filler words are stopped, that genuine topic words survive
// (no over-stopping), and that a meta-only page therefore shares ZERO terms with a real
// query and can never match it.

import assert from 'node:assert/strict';
import { meaningfulQueryTerms } from '../../server/src/runtime/source-attribution.js';

const has = (query: string, term: string) => meaningfulQueryTerms(query).includes(term);
const terms = (query: string) => new Set(meaningfulQueryTerms(query));

async function main(): Promise<void> {
  let passed = 0;

  // RR-01: assistant-directed meta + filler are NOT meaningful topical terms.
  const polluted = 'Give me a grounded answer, actually, and please summarize the Phoenix Suns roster right now';
  for (const meta of ['grounded', 'answer', 'actually', 'please', 'summarize', 'really', 'basically']) {
    assert.equal(has(polluted, meta), false, `meta/filler word must be stopped: "${meta}"`);
  }
  console.log('RR-01 assistant-directed meta + filler ("grounded", "answer", "actually", "please"...) are stopped');
  passed += 1;

  // RR-02: the REAL topic words in that same query survive — the fix does not gut the query.
  for (const topic of ['phoenix', 'suns', 'roster']) {
    assert.equal(has(polluted, topic), true, `genuine topic word must survive: "${topic}"`);
  }
  console.log('RR-02 the genuine topic words (phoenix / suns / roster) survive the meta stop');
  passed += 1;

  // RR-03: THE CONTAMINATION FIX. A meta-only page (its text is only about "grounded
  // answers") shares ZERO meaningful terms with a real query, so it can never match it.
  const metaPageWords = new Set('every answer is grounded honestly and actually a real answer'.split(' '));
  const overlap = [...terms(polluted)].filter((t) => metaPageWords.has(t));
  assert.deepEqual(overlap, [], `a meta-only page must share no meaningful term with a real query (shared: ${overlap.join(', ')})`);
  console.log('RR-03 a meta-only page shares zero meaningful terms with a real query → it cannot contaminate it');
  passed += 1;

  // RR-04: NO over-stopping. Words that are often a genuine subject are deliberately NOT in
  // the meta stop list (business, help, need, right, cost, best, response), so a query about
  // them keeps its subject.
  assert.equal(has('a business plan for a bakery', 'business'), true, '"business" is a real subject, must not be stopped');
  assert.equal(has('the immune response to a virus', 'response'), true, '"response" (immune response) must not be stopped');
  assert.equal(has('the best coffee in Seattle', 'coffee'), true, 'real subject survives among filler');
  assert.equal(has('civil rights history', 'rights'), true, '"rights" is a real subject, must not be stopped');
  console.log('RR-04 subject-bearing words (business, response, coffee, rights) are NOT over-stopped');
  passed += 1;

  // RR-05: an intensifier-heavy but genuine query still reduces to its real topic.
  const t5 = terms('honestly, what is the really best coffee shop in Seattle');
  assert.ok(t5.has('coffee') && t5.has('seattle') && t5.has('shop'), 'real topic terms present');
  assert.ok(!t5.has('honestly') && !t5.has('really'), 'intensifiers stripped');
  console.log('RR-05 an intensifier-heavy query reduces to its real topic (coffee / shop / seattle)');
  passed += 1;

  // RR-06: a query with NO scorable topic (pure meta about Solomon itself) yields few/no
  // terms — honest low signal, not a false-confident keyword match. "business" stays as the
  // one real token; the meta words are gone.
  const metaOnly = terms('what can you actually do for me right now, give me a grounded answer');
  assert.ok(!metaOnly.has('grounded') && !metaOnly.has('answer') && !metaOnly.has('actually'), 'a pure-meta capability question keeps no meta term');
  console.log('RR-06 a pure-meta capability question keeps no meta term (honest low topical signal)');
  passed += 1;

  console.log(`\nretrieval-relevance ${passed}/6`);
  if (passed !== 6) { console.error('INCOMPLETE'); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
