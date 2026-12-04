import assert from 'node:assert/strict';

// Render-engine registry: agnostic catalog + honest, platform-aware, local-first/overflow-on-request
// selector. All pure — no engine is spawned. The crux: O3DE is Apache-2.0 and catalogued, but it is
// NEVER selectable on this darwin/arm64 box (its macOS/ARM support is experimental), while the proven
// local Godot/Blender/three lanes are.
async function main() {
  const mod = await import('../../server/src/runtime/render-engine-registry.js');
  const { RENDER_ENGINE_REGISTRY, selectRenderEngine, summarizeRenderSelection } = mod;

  // ── Registry integrity ──────────────────────────────────────────────────────────────────────────
  assert.ok(RENDER_ENGINE_REGISTRY.length >= 4, 'several engines registered');
  const ids = RENDER_ENGINE_REGISTRY.map((e: any) => e.id);
  assert.ok(new Set(ids).size === ids.length, 'ids unique');
  assert.ok(ids.includes('godot') && ids.includes('blender') && ids.includes('three-webgpu') && ids.includes('o3de'));
  for (const e of RENDER_ENGINE_REGISTRY as any[]) {
    assert.ok(typeof e.license === 'string' && e.license.length > 0, `${e.id} has a license`);
    assert.ok(Array.isArray(e.roles) && e.roles.length > 0, `${e.id} serves a stage`);
    assert.ok(Array.isArray(e.platforms) && e.platforms.length > 0, `${e.id} names platforms`);
    assert.ok(['local', 'overflow'].includes(e.kind));
  }
  // O3DE is honestly overflow/reference and NOT offered on darwin/arm64
  const o3de = RENDER_ENGINE_REGISTRY.find((e: any) => e.id === 'o3de')!;
  assert.equal(o3de.kind, 'overflow');
  assert.equal(o3de.license, 'Apache-2.0');
  assert.ok(!o3de.platforms.some((p: any) => p.os === 'darwin'), 'O3DE never claims darwin support');

  const mac8: any = { os: 'darwin', arch: 'arm64', ramGb: 8 };

  // ── Sovereign-first on the real box ─────────────────────────────────────────────────────────────
  // mesh round-trip on the 8GB M3 -> Godot (proven local), NOT O3DE
  let sel = selectRenderEngine({ stage: 'mesh_roundtrip', host: mac8 });
  assert.equal(sel.engine?.id, 'godot');
  assert.equal(sel.kind, 'local');

  // realtime on the 8GB M3 -> a proven local engine (godot or three), never o3de
  sel = selectRenderEngine({ stage: 'realtime', host: mac8 });
  assert.ok(sel.engine && sel.kind === 'local', 'realtime served locally on mac');
  assert.notEqual(sel.engine?.id, 'o3de', 'O3DE is never selected on darwin/arm64');

  // Even asking for O3DE by name + allowing overflow: it cannot run on darwin/arm64 -> refused
  sel = selectRenderEngine({ stage: 'realtime', host: mac8, allowOverflow: true, preferId: 'o3de' });
  assert.notEqual(sel.engine?.id, 'o3de', 'O3DE stays unavailable on mac even when named + overflow allowed');

  // ── Overflow surfaces only where it is honest to ────────────────────────────────────────────────
  const linuxGpu: any = { os: 'linux', arch: 'x64', ramGb: 32, vramGb: 8 };
  // without allowOverflow, a linux GPU host with no local proven realtime engine still prefers a local one
  sel = selectRenderEngine({ stage: 'realtime', host: linuxGpu, allowOverflow: true, preferId: 'o3de' });
  assert.equal(sel.engine?.id, 'o3de', 'O3DE selectable on x64 linux GPU host when named + overflow allowed');
  assert.equal(sel.kind, 'overflow');

  // A stage no engine serves on this host -> honest null + unlocks, never a guess
  const tinyHost: any = { os: 'darwin', arch: 'arm64', ramGb: 1 };
  sel = selectRenderEngine({ stage: 'mesh_roundtrip', host: tinyHost });
  // 1GB RAM is below every engine's minRamGb -> nothing fits
  assert.equal(sel.engine, null, 'no engine fits a 1GB host');
  assert.ok((sel.unlocks ?? []).length > 0, 'honest unlocks reported');
  assert.match(summarizeRenderSelection(sel), /No render engine serves/);

  console.log('render-engine-registry: integrity, sovereign-first Godot on 8GB M3, O3DE never on darwin/arm64, overflow only on supported host, honest-null — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
