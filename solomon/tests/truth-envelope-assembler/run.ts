#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { assembleTruthEnvelope, extendTruthEnvelopeWithVerification } from '../../server/src/runtime/truth-envelope-assembler.js';

const truth = assembleTruthEnvelope({
  runId: 'run-truth',
  observations: [
    { receiptId: 'kb-1', sourceId: 'knowledge://project', sourceKind: 'KNOWLEDGE_BASE', claimKey: 'engine', statement: 'Godot is installed', confidence: .9 },
    { receiptId: 'upload-1', sourceId: 'upload://brief', sourceKind: 'UPLOAD', claimKey: 'requirement', statement: 'The result must be interactive', confidence: 1 },
    { receiptId: 'internet-1', sourceId: 'https://primary.example/source', sourceKind: 'INTERNET', claimKey: 'engine', statement: 'Godot is not installed', confidence: .6 },
  ],
  assumptions: [{ statement: 'A local-only run is preferred' }],
  unknowns: [{ question: 'Is OpenAleph healthy?', blocking: false }],
  requiredVerification: ['functional', 'visual'],
});
assert.equal(truth.researchPerformed, true);
assert.equal(truth.contextReceiptIds.length, 3, 'actual receipts replace context-used booleans');
assert.equal(truth.conflicts.length, 1, 'contradictory claims must remain visible');
assert.ok(truth.confidence < .9, 'conflict must lower confidence');
assert.equal(truth.revision, 1);

const verified = extendTruthEnvelopeWithVerification(truth, [
  { receiptId: 'runtime-1', sourceId: 'runtime://godot-doctor', sourceKind: 'RUNTIME_OBSERVATION', claimKey: 'engine-runtime', statement: 'Godot executable started successfully', confidence: 1, verified: true },
], ['functional']);
assert.equal(verified.revision, 2);
assert.deepEqual(verified.requiredVerification, ['visual']);
assert.ok(verified.contextReceiptIds.includes('runtime-1'));
assert.notEqual(verified.envelopeId, truth.envelopeId);
console.log('TRUTH_ENVELOPE_ASSEMBLER PASS · pre-plan grounding and post-run verification revisions proven');
