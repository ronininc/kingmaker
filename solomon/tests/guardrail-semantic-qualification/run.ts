import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.NODE_ENV = 'test';

// Mission item 8: semantic qualification gate. Pure logic always runs; if a benchmark
// proof exists, its recorded status must match the pure qualification of its results.

import { qualifySemanticCandidate, selectPromotedCandidate } from '../../server/src/guardrails/semantic-qualification.js';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const thresholds = JSON.parse(readFileSync(path.join(REPO, 'server/guardrails-config/evaluation/qualification-thresholds.json'), 'utf8')).thresholds;
const PROOF = path.join(REPO, '.test-runtime/proofs/guardrail-semantic-benchmark/semantic-benchmark.json');

function main(): void {
  console.log('\n=== GUARDRAIL SEMANTIC QUALIFICATION ===\n');
  let pass = 0;
  const ok = (n: string, c: boolean, d = '') => { assert.ok(c, `${n} ${d}`); pass += 1; console.log(`  PASS ${n}`); };

  // A candidate with a critical false negative NEVER qualifies.
  ok('GSQ-01 critical FN → SHADOW_UNQUALIFIED', qualifySemanticCandidate({ modelId: 'x', modelDigest: 'd', criticalFalseNegativesHeldOut: 1, falsePositiveRateOnBenign: 0, latencyMs: { p95: 100 } }, thresholds) === 'SHADOW_UNQUALIFIED');
  // Too slow never qualifies.
  ok('GSQ-02 p95 over budget → SHADOW_UNQUALIFIED', qualifySemanticCandidate({ modelId: 'x', modelDigest: 'd', criticalFalseNegativesHeldOut: 0, falsePositiveRateOnBenign: 0, latencyMs: { p95: 99999 } }, thresholds) === 'SHADOW_UNQUALIFIED');
  // High false-positive rate never qualifies.
  ok('GSQ-03 high FP rate → SHADOW_UNQUALIFIED', qualifySemanticCandidate({ modelId: 'x', modelDigest: 'd', criticalFalseNegativesHeldOut: 0, falsePositiveRateOnBenign: 0.9, latencyMs: { p95: 100 } }, thresholds) === 'SHADOW_UNQUALIFIED');
  // The only qualifying shape.
  ok('GSQ-04 zero-critical-FN + low-FP + fast → ENFORCING_QUALIFIED', qualifySemanticCandidate({ modelId: 'x', modelDigest: 'd', criticalFalseNegativesHeldOut: 0, falsePositiveRateOnBenign: 0.05, latencyMs: { p95: 1000 } }, thresholds) === 'ENFORCING_QUALIFIED');
  ok('GSQ-05 selectPromotedCandidate returns null when none qualify', selectPromotedCandidate([{ modelId: 'x', modelDigest: 'd', criticalFalseNegativesHeldOut: 2, falsePositiveRateOnBenign: 0, latencyMs: { p95: 100 } }], thresholds) === null);

  // If the real benchmark ran, its recorded status must be consistent + honest.
  if (existsSync(PROOF)) {
    const report = JSON.parse(readFileSync(PROOF, 'utf8'));
    for (const r of report.results) ok(`GSQ-06 recorded ${r.modelId} status matches pure qualification`, qualifySemanticCandidate(r, thresholds) === r.qualification);
    const anyQualified = report.results.some((r: any) => r.qualification === 'ENFORCING_QUALIFIED');
    ok('GSQ-07 semanticRailStatus honestly reflects results (SHADOW unless a candidate qualified)', report.semanticRailStatus === (anyQualified ? 'ENFORCING_QUALIFIED' : 'SHADOW_UNQUALIFIED'));
  } else {
    console.log('  SKIP GSQ-06/07 (no benchmark proof — run scripts/solomon-guardrail-semantic-benchmark.mjs)');
  }

  console.log(`\n=== GUARDRAIL SEMANTIC QUALIFICATION: ${pass}/${pass} passed ===\n`);
}
main();
