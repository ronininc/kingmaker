import assert from 'node:assert/strict';

// Engine-context contracts: the agnostic, typed "how to drive it" layer for each render engine, and its
// cross-link to the render-engine registry. Proves the coordinate facts that silently break cross-engine
// round-trips (Godot/three are y-up; Blender/O3DE are z-up) are captured in one place.
async function main() {
  const contracts = await import('../../server/src/runtime/engine-context-contracts.js');
  const registry = await import('../../server/src/runtime/render-engine-registry.js');
  const { ENGINE_CONTRACTS, getEngineContract, needsAxisConversion } = contracts;
  const { RENDER_ENGINE_REGISTRY } = registry;

  // ── Contract integrity ──────────────────────────────────────────────────────────────────────────
  for (const c of ENGINE_CONTRACTS as any[]) {
    assert.ok(c.importFormats.length > 0, `${c.engineId} imports something`);
    assert.ok(c.upAxis === 'y' || c.upAxis === 'z');
    assert.ok(c.unitScale > 0);
    assert.ok(c.renderCommand.length > 0, `${c.engineId} has a render command`);
    assert.ok(Array.isArray(c.stages) && c.stages.length > 0);
  }

  // ── Every registry engine that advertises a contract actually resolves to one ───────────────────
  for (const e of RENDER_ENGINE_REGISTRY as any[]) {
    if (!e.agentContract) continue;
    const c = getEngineContract(e.agentContract);
    assert.ok(c, `render engine "${e.id}" links to a real contract "${e.agentContract}"`);
    assert.equal(c!.engineId, e.agentContract);
  }

  // ── Honest-null for an unknown engine ───────────────────────────────────────────────────────────
  assert.equal(getEngineContract('nonexistent-engine'), null);

  // ── The up-axis facts that the QA gate relies on ────────────────────────────────────────────────
  assert.equal(getEngineContract('godot')!.upAxis, 'y');
  assert.equal(getEngineContract('blender')!.upAxis, 'z');
  assert.equal(getEngineContract('three-webgpu')!.upAxis, 'y');
  assert.equal(getEngineContract('o3de')!.upAxis, 'z');

  // A Godot (y-up) asset into Blender (z-up) needs conversion; into three.js (y-up) it does not.
  assert.equal(needsAxisConversion('godot', 'blender'), true);
  assert.equal(needsAxisConversion('godot', 'three-webgpu'), false);
  assert.equal(needsAxisConversion('blender', 'o3de'), false, 'both z-up');
  assert.equal(needsAxisConversion('godot', 'unknown'), false, 'unknown target -> no false alarm');

  console.log('engine-context-contracts: contract integrity, registry cross-link, honest-null, up-axis conversion facts — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
