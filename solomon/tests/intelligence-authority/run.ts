#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { canRemoveLlm, resolveIntelligenceAuthority } from '../../server/src/runtime/intelligence-authority.js';
import { planVoiceSemantically } from '../../server/src/runtime/semantic-voice-planner.js';

async function main(): Promise<void> {
const resolution = resolveIntelligenceAuthority([
  { source: 'LLM_PROPOSAL', value: 'llm', confidence: 0.99 },
  { source: 'VALIDATED_ML', value: 'ml', confidence: 0.82, modelId: 'intent-v1', validationReceipt: 'benchmark:held-out-zero-critical-fn' },
]);
assert.equal(resolution.selected?.value, 'ml', 'validated ML must outrank even a higher-confidence LLM proposal');
assert.equal(resolution.llmRequired, false);

const invalidMl = resolveIntelligenceAuthority([
  { source: 'VALIDATED_ML', value: 'unproven', confidence: 0.9 },
  { source: 'LLM_PROPOSAL', value: 'fallback', confidence: 0.7 },
]);
assert.equal(invalidMl.selected?.value, 'fallback');
assert.ok(invalidMl.rejected.some((item) => item.reason === 'ML_VALIDATION_RECEIPT_REQUIRED'));

const plan = await planVoiceSemantically('make a commercial', {
  learnedIntent: { route: 'showcase', subject: 'SOLOMON_CAPABILITIES', confidence: 0.94, modelId: 'local-intent-v1', validationReceipt: 'receipt:voice-routing-heldout-v1' },
});
assert.equal(plan?.source, 'VALIDATED_ML');
assert.equal(plan?.route, 'showcase');
assert.ok(plan?.engines.some((engine) => engine.id === 'titan'));
assert.equal(canRemoveLlm({ validatedMlCoverage: 0.99, criticalFalseNegatives: 0, deterministicFallbackReady: true }), true);
assert.equal(canRemoveLlm({ validatedMlCoverage: 0.98, criticalFalseNegatives: 0, deterministicFallbackReady: true }), false);
console.log('INTELLIGENCE_AUTHORITY PASS · deterministic governance > validated ML > optional LLM proposal');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
