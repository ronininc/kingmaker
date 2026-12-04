#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { buildProgramIntegrationGraph, validateProgramIntegrationGraph } from '../../server/src/runtime/program-integration-graph.js';
import { buildGamePhysicsInfluencePlan } from '../../server/src/runtime/game-physics-influence.js';

const graph = buildProgramIntegrationGraph();
assert.deepEqual(validateProgramIntegrationGraph(graph), [], 'whole-program graph topology must be closed and reachable');
assert.ok(graph.nodes.length >= 40);
assert.ok(graph.edges.length >= 60);
for (const engine of ['TITAN', 'FABRICATION', 'GODOT', 'BLENDER', 'OPENALEPH']) {
  assert.ok(graph.edges.some((edge) => edge.from === 'TITAN_STACK' && edge.to === engine), `${engine} lacks Titan-stack handoff`);
  assert.ok(graph.edges.some((edge) => edge.from === engine && edge.to === 'SANDBOX'), `${engine} bypasses governed sandbox execution`);
}
assert.ok(graph.edges.some((edge) => edge.from === 'CODEGEN' && edge.to === 'TITAN_STACK' && edge.contract === 'BUILD_BUNDLE'));
assert.ok(graph.edges.some((edge) => edge.from === 'VERIFICATION' && edge.to === 'EVIDENCE_GRAPH'));
assert.ok(graph.edges.some((edge) => edge.from === 'EVIDENCE_GRAPH' && edge.to === 'CONTEXT_ASSEMBLY'), 'evidence does not feed the next grounding loop');
assert.ok(graph.edges.some((edge) => edge.from === 'REVISION_LOOP' && edge.to === 'USER_CHOICE'), 'manipulation does not loop back to durable user choice');
assert.ok(graph.requiredPaths.some((path) => path.id === 'voice_to_spoken_evidence'));
assert.ok(graph.requiredPaths.some((path) => path.id === 'barge_recovery'));
assert.ok(graph.requiredPaths.some((path) => path.id === 'camera_addressing_optional'));
assert.ok(graph.edges.some((edge) => edge.from === 'CAMERA_DEVICE' && edge.to === 'VISUAL_ADDRESSING'));
assert.ok(graph.edges.some((edge) => edge.from === 'ML_INFERENCE' && edge.to === 'TRUTH_ENVELOPE'));
assert.ok(graph.edges.some((edge) => edge.from === 'ML_INFERENCE' && edge.to === 'LLM_FALLBACK' && edge.contract === 'FALLBACK_SIGNAL'));
assert.ok(graph.edges.some((edge) => edge.from === 'RENDER_COMMIT' && edge.to === 'VOICE_SYNTH'), 'render-before-speak edge is required');
assert.ok(graph.requiredPaths.some((path) => path.id === 'spatial_twin_pipeline'));
assert.ok(graph.requiredPaths.some((path) => path.id === 'live_twin_telemetry'));
assert.ok(graph.edges.some((edge) => edge.from === 'GIS_NORMALIZER' && edge.to === 'SPATIAL_MANIFEST'));
assert.ok(graph.edges.some((edge) => edge.from === 'SPATIAL_MANIFEST' && edge.to === 'BLENDER'));
assert.ok(graph.edges.some((edge) => edge.from === 'BLENDER' && edge.to === 'GODOT'));
assert.ok(graph.edges.some((edge) => edge.from === 'TELEMETRY_FEED' && edge.to === 'GODOT'));
assert.ok(graph.requiredPaths.some((path) => path.id === 'grounded_user_choice'));
assert.ok(graph.requiredPaths.some((path) => path.id === 'universal_codegen_titan'));
assert.ok(graph.requiredPaths.some((path) => path.id === 'openaleph_shared_intelligence'));
assert.ok(graph.requiredPaths.some((path) => path.id === 'revision_feedback'));

const physics = buildGamePhysicsInfluencePlan('turbulent fluid game physics with manipulatable visual evidence');
for (const engine of ['CODEGEN', 'GODOT', 'BLENDER', 'TITAN_VISUAL', 'VOICE', 'GRAPH_EVIDENCE'] as const) {
  assert.equal(physics.activation[engine], true, `${engine} physics node inactive`);
}
assert.equal(physics.designSimulationPassed, false);
assert.equal(physics.externalVerification.complete, false);

// The packaged/guarded voice-edge assertions below consume artifacts produced only by the
// HOST-GATED packaged pipeline proofs (the packaged Solomon.app voice runtime — sherpa wake +
// Kokoro sidecars/models on a supervised host; test:guarded-packaged-pipeline itself self-skips
// when unbuilt). Per policy a host-gated prerequisite must DEFER, not hard-FAIL. So when those
// artifacts are absent, or reflect a DEGRADED packaged run (Kokoro unavailable → liveGovernedTrace
// 'FAILED'), this proof self-skips (exit 2 = DEFERRED) instead of asserting on a stale artifact.
// The pure in-memory graph invariants above always run, so real topology regressions still fail.
const pipelineProofPath = '.test-runtime/proofs/packaged-pipeline/pipeline-integration.json';
const guardedProofPath = '.test-runtime/proofs/guarded-packaged-pipeline/guarded-pipeline.json';
if (!existsSync(pipelineProofPath) || !existsSync(guardedProofPath)) {
  console.log('PROGRAM_INTEGRATION_GRAPH SKIP · packaged voice-edge proof artifacts absent (host-gated: needs the packaged voice runtime). Graph invariants passed.');
  process.exit(2);
}
const pipeline = JSON.parse(readFileSync(pipelineProofPath, 'utf8'));
const guarded = JSON.parse(readFileSync(guardedProofPath, 'utf8'));
const guardedRaw = JSON.stringify(guarded);
const hostGatedDegradation = guarded?.finalReadiness?.liveGovernedTrace === 'FAILED'
  && (guardedRaw.includes('"DEGRADED"') || /"kokoro"\s*:\s*null/.test(guardedRaw));
if (hostGatedDegradation) {
  console.log('PROGRAM_INTEGRATION_GRAPH SKIP · guarded packaged run DEGRADED (Kokoro/packaged voice runtime unavailable, host-gated). Graph invariants passed; re-run test:guarded-packaged-pipeline on a packaged host to refresh the artifact.');
  process.exit(2);
}
assert.equal(pipeline.finalReadiness.packagedRuntimePipeline, 'PROVEN_DETERMINISTIC');
assert.equal(guarded.finalReadiness.liveGovernedTrace, 'PROVEN_DETERMINISTIC');
assert.equal(pipeline.stages.interrupt.ok, true, 'barge/interrupt edge lacks real packaged proof');
assert.equal(pipeline.stages.cleanup.leakedOnDisk, 0, 'voice graph leaked temp artifacts');

console.log(`PROGRAM_INTEGRATION_GRAPH PASS · ${graph.nodes.length} nodes · ${graph.edges.length} edges · ${graph.requiredPaths.length} critical paths`);
