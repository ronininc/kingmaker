#!/usr/bin/env tsx
// buildEvidenceSynthesis must not count a REFUTING source as corroboration. A source that repeats the
// claim's terms while explicitly refuting it ("... is not true") matched supports() AND the contradiction
// pattern, so it was added to `agreeing` (inflating independentDomains) AND listed as diverging — the UI then
// reported a refuting domain as corroborating the answer and showed the same source in both agreement and
// contradiction. The fix excludes contradictory sources from `agreeing`.
import assert from 'node:assert/strict';

async function main(): Promise<void> {
  const { buildEvidenceSynthesis } = await import('../../server/src/intelligence/answer-evidence.js');
  const src = (label: string, url: string, excerpt: string): any => ({ state: 'ONLINE_PROVEN', label, url, excerpt });

  const query = 'The new bridge opened to traffic in March.';
  // Two independent domains genuinely support the claim; a third domain repeats the terms but REFUTES it.
  const sources = [
    src('A', 'https://a-news.example.com/x', 'The new bridge opened to traffic in March after final inspection.'),
    src('B', 'https://b-times.example.org/y', 'Officials confirmed the new bridge opened to traffic in March.'),
    src('C', 'https://c-factcheck.example.net/z', 'The claim that the new bridge opened to traffic in March is not true — it remains closed.'),
  ];

  const synth = buildEvidenceSynthesis(sources, query, query)!;
  assert.ok(synth, 'synthesis is produced from proven sources');
  const claim = synth.claims[0];

  assert.equal(synth.independentDomains, 2, `only the two genuinely-agreeing domains corroborate — the refuting domain must not inflate the count (got ${synth.independentDomains})`);
  assert.ok(!claim.agreement.includes('C'), 'the refuting source C must NOT be listed as agreement');
  assert.deepEqual([...claim.agreement].sort(), ['A', 'B'], 'agreement is exactly the two genuinely-supporting sources');
  assert.ok(claim.contradiction.includes('C'), 'the refuting source C IS surfaced as a contradiction');
  assert.equal(synth.contradictionsFound, 1, 'exactly one divergence flagged');

  console.log('EVIDENCE_CORROBORATION_CONTRADICTION PASS · a refuting source is counted as contradiction only, never as corroboration; corroboration domain count excludes it');
}

main().catch((error) => { console.error(error); process.exit(1); });
