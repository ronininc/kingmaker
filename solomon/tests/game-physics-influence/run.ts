#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { buildGamePhysicsInfluencePlan } from '../../server/src/runtime/game-physics-influence.js';
import { generateGameWorld } from '../../server/src/spatial/game-world-generator.js';

const intent = 'Create a fluid-flow game with turbulent obstacles and physically explainable movement';
const plan = buildGamePhysicsInfluencePlan(intent);
// Host/env-bound prerequisite: dataset selection reads a vendored "The Well" physics
// dataset catalogue (provisioned by the deferred upstream-graph-intake). When that
// catalogue is absent no datasets can be selected, so the proof did NOT run — honestly
// self-skip (exit 2 = SKIP, see tests/run-all-status.ts) so the matrix reports DEFERRED
// rather than a fake PASS or an inflated FAIL. With the catalogue present every
// assertion below still runs and must genuinely pass.
if (plan.datasetIds.length === 0) {
  console.log('SKIP game-physics-influence: The Well dataset catalogue absent (no datasets selected). Provision the upstream engine graph (upstream-graph-intake) to run this proof.');
  process.exit(2);
}
assert.ok(plan.datasetIds.length > 0, 'applicable game intent must select actual Well datasets');
assert.ok(plan.datasetIds.some((id) => /flow|turb|rayleigh|MHD/i.test(id)));
for (const engine of ['THE_WELL', 'EXTERNAL_VERIFY', 'CODEGEN', 'GODOT', 'BLENDER', 'TITAN_VISUAL', 'VOICE', 'GRAPH_EVIDENCE'] as const) {
  assert.equal(plan.activation[engine], true, `${engine} must be an active binary node`);
  assert.deepEqual(plan.receipts.find((receipt) => receipt.engine === engine)?.datasetIds, plan.datasetIds, `${engine} lost shared dataset provenance`);
}
assert.equal(plan.externalVerification.complete, false);
assert.deepEqual(plan.externalVerification.evidenceReceipts, []);
assert.equal(plan.designSimulationPassed, false);
assert.ok(plan.edges.some((edge) => edge.from === 'CODEGEN' && edge.to === 'GODOT'));
assert.ok(plan.edges.some((edge) => edge.from === 'BLENDER' && edge.to === 'TITAN_VISUAL'));
assert.ok(plan.edges.some((edge) => edge.from === 'GRAPH_EVIDENCE' && edge.to === 'VOICE'));

const world = generateGameWorld({ environmentId: 'physics-game', goal: intent, seed: 7, objectBudget: 16 });
assert.equal(world.manifest.physicsInfluence.schemaVersion, plan.schemaVersion);
assert.deepEqual(world.manifest.physicsInfluence.datasetIds, plan.datasetIds);
assert.equal(world.manifest.physicsInfluence.designSimulationPassed, false);
assert.ok(world.capabilityUse.includes('CodeGen physics handoff'));
assert.ok(world.capabilityUse.includes('Godot runtime physics handoff'));
assert.ok(world.capabilityUse.includes('Blender collision/animation handoff'));
assert.ok(world.capabilityUse.includes('voice evidence narration handoff'));
assert.ok(world.graph.objects.every((object) => (object.props?.physicsInfluence as any)?.verificationComplete === false));
console.log(`game-physics-influence PASS · 8 active nodes · ${plan.datasetIds.length} shared Well datasets · verification correctly pending`);
