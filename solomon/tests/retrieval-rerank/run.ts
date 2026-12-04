#!/usr/bin/env tsx
// RETRIEVAL-RERANK — semanticRerank re-orders already-gated passages by cosine similarity
// to the query, ADVISORY ONLY: it re-orders, never gates (no threshold), preserves the
// full set, and fails SAFE to the incoming keyword order when no embedder is available or
// any single embedding fails. Tested with an injected deterministic embedder (unit 2-D
// vectors), so it needs no real weights file.
import assert from 'node:assert/strict';
import { semanticRerank, type PassageEmbedder } from '../../server/src/intelligence/grounded-answer.js';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

// Unit 2-D vectors: query=[1,0]; "margins"=[0.8,0.6] (sim 0.8, high); "weather"=[0,1] (sim 0, low).
const VEC: Record<string, number[]> = {
  'q margins': [1, 0],
  'about margins': [0.8, 0.6],
  'about weather': [0, 1],
};
const embedder: PassageEmbedder = (t) => (VEC[t] ? Float32Array.from(VEC[t]) : null);

function main(): void {
  // Keyword order puts the LOW-similarity passage first (higher keyword score).
  const passages = [
    { text: 'about weather', score: 9 },
    { text: 'about margins', score: 5 },
  ];

  const ranked = semanticRerank('q margins', passages, embedder);
  check('RR-01 re-rank orders survivors by cosine (semantic winner leads)', ranked[0].text === 'about margins');
  check('RR-02 re-rank actually changed the keyword order', ranked[0].text !== passages[0].text);
  check('RR-03 advisory only — full passage set preserved (no drop/add)', ranked.length === passages.length && ranked.every((p) => passages.includes(p)));

  // FAIL SAFE: no embedder -> keyword order unchanged.
  const noEmbed = semanticRerank('q margins', passages, null);
  check('RR-04 null embedder -> keyword order (fail-safe, no-op)', noEmbed[0].text === 'about weather' && noEmbed.length === 2);

  // FAIL SAFE: any un-embeddable passage -> keyword order unchanged (never a partial drop).
  const withUnknown = [
    { text: 'about weather', score: 9 },
    { text: 'unmapped passage text', score: 5 },
  ];
  const safe = semanticRerank('q margins', withUnknown, embedder);
  check('RR-05 any embedding failure -> keyword order (never partial)', safe[0].text === 'about weather' && safe.length === 2);

  // Un-embeddable QUERY -> unchanged.
  const badQuery = semanticRerank('no vector for this query', passages, embedder);
  check('RR-06 un-embeddable query -> keyword order (fail-safe)', badQuery[0].text === 'about weather');

  // <2 passages -> returned as-is.
  check('RR-07 single passage -> unchanged', semanticRerank('q margins', [{ text: 'about margins' }], embedder).length === 1);

  console.log(`\nretrieval-rerank ${passed}/7`);
  if (passed !== 7) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== RETRIEVAL-RERANK: PASS ===');
}
main();
