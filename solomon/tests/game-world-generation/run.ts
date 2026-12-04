import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from '../../server/node_modules/express/index.js';

process.env.SOLOMON_DATA_DIR = mkdtempSync(join(tmpdir(), 'solomon-game-world-'));

async function main() {
const [{ initDb }, { createTenant }, { generateGameWorld }, sceneStore, { spatialRouter }] = await Promise.all([
  import('../../server/src/storage/db.js'),
  import('../../server/src/storage/tenants.js'),
  import('../../server/src/spatial/game-world-generator.js'),
  import('../../server/src/spatial/spatial-scene-store.js'),
  import('../../server/src/routes/spatial.js'),
]);

initDb();
createTenant('game-test', 'Game World Generation Test');

const request = {
  environmentId: 'memory-parkour',
  goal: 'Create a playable evidence-memory traversal route with a final portal',
  archetype: 'parkour',
  seed: 424242,
  objectBudget: 28,
};
const first = generateGameWorld(request);
const second = generateGameWorld(request);

assert.equal(first.manifest.schemaVersion, 'solomon-game-world-v1');
assert.equal(first.manifest.authority, 'GENERATED_GAME_CONTENT');
assert.equal(first.manifest.renderQuality.tier, 'PLAYABLE_PROTOTYPE');
assert.equal(first.manifest.renderQuality.productionReady, false, 'procedural blockouts must never claim AAA production readiness');
assert.ok(first.manifest.renderQuality.flagshipRequirements.includes('human art-direction approval'));
assert.deepEqual(first.graph.objects, second.graph.objects, 'the same request and seed must reproduce exactly the same world');
assert.ok(first.graph.objects.length >= 24 && first.graph.objects.length <= 64, 'bounded generation must honor its object budget');
assert.ok(first.graph.objects.some((object) => object.props?.gameplayRole === 'spawn'));
assert.ok(first.graph.objects.some((object) => object.props?.gameplayRole === 'goal'));
assert.ok(first.graph.objects.filter((object) => object.props?.gameplayRole === 'checkpoint').length >= 2);
assert.ok(first.graph.objects.every((object) => object.props?.authority === 'GENERATED_GAME_CONTENT'));
assert.ok(first.graph.objects.every((object) => Math.abs(object.position.x) <= 50 && Math.abs(object.position.z) <= 100), 'world coordinates must remain bounded');
assert.ok(first.capabilityUse.includes('Babylon first-person camera'));

sceneStore.saveScene('game-test', first.graph);
assert.deepEqual(sceneStore.loadScene('game-test', request.environmentId)?.objects, first.graph.objects, 'generated world must round-trip through the governed spatial store');

const canvasSource = readFileSync(join(process.cwd(), 'app/src/dashboard/components/BabylonSpatialCanvas.tsx'), 'utf8');
for (const required of ['UniversalCamera', 'checkCollisions', 'DirectionalLight', 'ShadowGenerator', 'GlowLayer', 'onPointerPick', 'DynamicTexture']) {
  assert.ok(canvasSource.includes(required), `interactive renderer must exercise ${required}`);
}

// Host/env-bound prerequisite: the deterministic generation above is pure and has
// already been fully asserted, but the export lane below renders a real GLB through a
// local Blender engine. When Blender is unavailable the export lane did NOT run —
// honestly self-skip (exit 2 = SKIP, see tests/run-all-status.ts) so the matrix reports
// DEFERRED rather than a fake PASS or an inflated FAIL. With Blender present the full
// export pipeline still runs and must genuinely pass.
const { titanOpenSourceCapabilityReport } = await import('../../server/src/runtime/titan-media-production.js');
const worldBlenderState = titanOpenSourceCapabilityReport().blender.state;
if (worldBlenderState !== 'AVAILABLE') {
  console.log(`SKIP game-world-generation: GLB export lane requires Blender (state=${worldBlenderState}); deterministic generation asserted. Install/configure Blender to run the full proof.`);
  process.exit(2);
}

const app = express();
app.use(express.json());
app.use('/api/spatial', spatialRouter);
const server = app.listen(0);
try {
  const base = `http://127.0.0.1:${(server.address() as any).port}/api/spatial`;
  const generatedResponse = await fetch(`${base}/game/generate-area`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': 'game-test' },
    body: JSON.stringify({ tenantId: 'game-test', ...request, environmentId: 'pipeline-world' }),
  });
  const generatedBody = await generatedResponse.json() as any;
  assert.equal(generatedResponse.status, 200);
  assert.equal(generatedBody.data.persisted, true);
  const exportedResponse = await fetch(`${base}/environment/pipeline-world/export`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-tenant-id': 'game-test' },
    body: JSON.stringify({ tenantId: 'game-test', operatorConfirmed: true, mediaKind: '3d_model', frames: 8 }),
  });
  const exportedBody = await exportedResponse.json() as any;
  assert.equal(exportedResponse.status, 200, exportedBody.data?.production?.failureReason ?? exportedBody.error);
  assert.equal(exportedBody.data.production.artifact.format, 'glb');
  assert.equal(readFileSync(exportedBody.data.production.artifact.artifactPath).subarray(0, 4).toString('ascii'), 'glTF');
} finally {
  server.close();
}

console.log(`game world generation PASS (22/22, ${first.graph.objects.length} deterministic playable objects plus verified GLB pipeline)`);
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
