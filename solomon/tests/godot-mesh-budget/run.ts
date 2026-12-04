import assert from 'node:assert/strict';
import {
  classifyMeshBudget,
  classifySceneMeshBudget,
  MESH_TRIANGLE_BUDGET,
  MESH_TRIANGLE_HARD_CAP,
  MESH_GLB_BYTE_BUDGET,
  MESH_GLB_BYTE_HARD_CAP,
  MESH_SCENE_BYTE_CEILING,
} from '../../server/src/runtime/godot/godot-contract.js';

process.env.NODE_ENV = 'test';

function inBudgetPassesUnchanged() {
  // A small, in-budget mesh imports unchanged.
  const small = classifyMeshBudget({ byteSize: 2 * 1024 * 1024, triangleCount: 50_000 });
  assert.equal(small.action, 'pass', 'an in-budget mesh passes unchanged');
  assert.equal(small.targetTriangles, undefined, 'no decimation target when passing');

  // Exactly at the triangle budget still passes (boundary is inclusive).
  const atBudget = classifyMeshBudget({ byteSize: 1024, triangleCount: MESH_TRIANGLE_BUDGET });
  assert.equal(atBudget.action, 'pass', 'a mesh exactly at the budget passes');

  // Byte-only (triangle count unknown pre-load) within the soft budget passes.
  const bytesOnly = classifyMeshBudget({ byteSize: MESH_GLB_BYTE_BUDGET });
  assert.equal(bytesOnly.action, 'pass', 'within the soft byte budget passes');
  assert.equal(bytesOnly.triangleCount, null);
  console.log('  in-budget meshes pass unchanged (triangle, byte, and boundary)');
}

function overBudgetIsDecimated() {
  // Over the triangle budget but under the hard cap → decimate to the budget.
  const heavy = classifyMeshBudget({ byteSize: 4 * 1024 * 1024, triangleCount: 5_000_000 });
  assert.equal(heavy.action, 'decimate', 'over-budget geometry is decimated');
  assert.equal(heavy.targetTriangles, MESH_TRIANGLE_BUDGET, 'decimation targets the triangle budget');
  assert.ok(heavy.decimationRatio! > 0 && heavy.decimationRatio! < 1, 'decimation ratio is a real reduction');
  assert.ok(Math.abs(heavy.decimationRatio! - MESH_TRIANGLE_BUDGET / 5_000_000) < 1e-9);

  // Over the soft byte budget (unknown triangles) → needs an LOD (decimate).
  const bigFile = classifyMeshBudget({ byteSize: MESH_GLB_BYTE_BUDGET + 1 });
  assert.equal(bigFile.action, 'decimate', 'a file over the soft byte budget needs an LOD');
  console.log('  over-budget meshes are decimated toward the budget');
}

function pastHardCapIsRejected() {
  // Past the triangle hard cap → reject (decimation cannot save it).
  const huge = classifyMeshBudget({ byteSize: 8 * 1024 * 1024, triangleCount: MESH_TRIANGLE_HARD_CAP + 1 });
  assert.equal(huge.action, 'reject', 'past the triangle hard cap is rejected');

  // Past the byte hard cap → reject before load (no geometry ever parsed).
  const giant = classifyMeshBudget({ byteSize: MESH_GLB_BYTE_HARD_CAP + 1, triangleCount: 10 });
  assert.equal(giant.action, 'reject', 'past the byte hard cap is rejected before load');
  assert.match(giant.reason, /8GB render budget/);
  console.log('  past-hard-cap meshes are rejected (never loaded at full resolution)');
}

function everyVerdictLowersOrHoldsMemory() {
  // A reject/decimate verdict must only ever be assigned to a mesh strictly
  // larger than budget — the ceiling never rejects an in-budget mesh.
  assert.equal(classifyMeshBudget({ byteSize: MESH_GLB_BYTE_BUDGET, triangleCount: MESH_TRIANGLE_BUDGET }).action, 'pass');
  assert.notEqual(classifyMeshBudget({ byteSize: 1, triangleCount: 1 }).action, 'reject');
  console.log('  the ceiling only ever bounds over-budget meshes');
}

function sceneAggregateCeilingBoundsBroaderComplexity() {
  // A scene of many individually-in-budget meshes still sums past what the render
  // world holds at once. Each mesh here is well within the per-mesh soft budget
  // (32MB < 64MB), but 20 of them sum to 640MB > the 512MB scene ceiling.
  const meshMB = 32 * 1024 * 1024;
  const many = Array.from({ length: 20 }, (_, i) => ({ objectId: `obj-${String(i).padStart(2, '0')}`, byteSize: meshMB }));
  const scene = classifySceneMeshBudget(many);
  assert.equal(scene.ceiling, MESH_SCENE_BYTE_CEILING);
  assert.equal(scene.totalBytes, 20 * meshMB);
  // The aggregate that loads never exceeds the ceiling.
  assert.ok(scene.loadedBytes <= MESH_SCENE_BYTE_CEILING, 'loaded aggregate holds the scene ceiling');
  assert.equal(scene.loadedBytes, Math.floor(MESH_SCENE_BYTE_CEILING / meshMB) * meshMB, 'exactly as many meshes as fit are loaded');
  const loaded = scene.verdicts.filter((v) => v.disposition === 'load');
  const deferred = scene.verdicts.filter((v) => v.disposition === 'placeholder');
  assert.equal(loaded.length, Math.floor(MESH_SCENE_BYTE_CEILING / meshMB), '16 of the 32MB meshes fit under 512MB');
  assert.equal(deferred.length, 20 - loaded.length, 'the overflow is deferred to placeholders (never a silent over-budget load)');
  // The deferral verdicts disclose the scene ceiling honestly.
  assert.ok(deferred.every((v) => /scene ceiling/.test(v.reason)), 'each deferral names the scene ceiling');
  console.log('  the scene-aggregate ceiling bounds broader (many-object) scene complexity');
}

function decimateWithoutLodIsDeferredNotSilentlyLoaded() {
  // A single mesh over the soft byte budget (no pre-baked LOD) classifies as
  // 'decimate'. Since this runtime performs no live decimation, the scene weigher
  // must NOT load it at full resolution — it is deferred to a placeholder.
  const overSoft = classifyMeshBudget({ byteSize: MESH_GLB_BYTE_BUDGET + 1 });
  assert.equal(overSoft.action, 'decimate', 'over-soft-budget without triangles is a decimate verdict');
  const scene = classifySceneMeshBudget([{ objectId: 'heavy', byteSize: MESH_GLB_BYTE_BUDGET + 1 }]);
  const v = scene.verdicts.find((x) => x.objectId === 'heavy')!;
  assert.equal(v.disposition, 'placeholder', 'a decimate-verdict mesh with no LOD is deferred, never loaded full-res');
  assert.equal(v.action, 'decimate');
  assert.equal(scene.loadedBytes, 0, 'nothing over-budget is loaded');

  // A past-hard-cap mesh is likewise deferred (reject → placeholder).
  const sceneReject = classifySceneMeshBudget([{ objectId: 'giant', byteSize: MESH_GLB_BYTE_HARD_CAP + 1 }]);
  const rv = sceneReject.verdicts.find((x) => x.objectId === 'giant')!;
  assert.equal(rv.disposition, 'placeholder');
  assert.equal(rv.action, 'reject');
  console.log('  over-soft-budget (decimate) and past-hard-cap (reject) meshes are deferred, never silently loaded');
}

function inBudgetSceneLoadsEverything() {
  // A modest scene whose passing meshes fit loads them all — the ceiling only ever
  // bounds a scene that would otherwise exceed budget.
  const small = [
    { objectId: 'a', byteSize: 4 * 1024 * 1024 },
    { objectId: 'b', byteSize: 8 * 1024 * 1024 },
    { objectId: 'c', byteSize: 2 * 1024 * 1024 },
  ];
  const scene = classifySceneMeshBudget(small);
  assert.ok(scene.verdicts.every((v) => v.disposition === 'load'), 'an in-budget scene loads every mesh');
  assert.equal(scene.loadedBytes, scene.totalBytes);
  console.log('  an in-budget scene loads every mesh unchanged');
}

inBudgetPassesUnchanged();
overBudgetIsDecimated();
pastHardCapIsRejected();
everyVerdictLowersOrHoldsMemory();
sceneAggregateCeilingBoundsBroaderComplexity();
decimateWithoutLodIsDeferredNotSilentlyLoaded();
inBudgetSceneLoadsEverything();
console.log('godot-mesh-budget test passed');
