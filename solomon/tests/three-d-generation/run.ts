import assert from 'node:assert/strict';

// AI 3D generation: agnostic registry + selector + governed Tripo cloud adapter. All pure/parse-level,
// testable offline with a stubbed fetcher and injected sleep — no egress, no fabrication.
async function main() {
  const mod = await import('../../server/src/runtime/three-d-generation.js');
  const {
    THREE_D_REGISTRY, selectThreeDProvider, tripoAdapter, generateViaCloud, CLOUD_ADAPTERS, summarizeSelection,
  } = mod;

  // ── Registry integrity ────────────────────────────────────────────────────────────────────────
  assert.ok(THREE_D_REGISTRY.length >= 4, 'several providers registered');
  const ids = THREE_D_REGISTRY.map((p: any) => p.id);
  assert.ok(new Set(ids).size === ids.length, 'ids unique');
  assert.ok(ids.includes('triposr') && ids.includes('stable-fast-3d') && ids.includes('tripo-cloud'));
  for (const p of THREE_D_REGISTRY as any[]) {
    assert.ok(p.qualityTier >= 1 && p.qualityTier <= 5);
    assert.ok(p.kind === 'local' ? !!p.worker : !!p.adapter);
    assert.ok(typeof p.license === 'string' && p.license.length > 0);
  }
  // only wired cloud adapters exist in CLOUD_ADAPTERS; reserved slots (hunyuan/trellis) are NOT
  assert.ok('tripo' in CLOUD_ADAPTERS && !('hunyuan' in CLOUD_ADAPTERS));

  // ── Selector: sovereign-first ───────────────────────────────────────────────────────────────────
  // local ready -> pick local even though a higher-tier cloud has a key (local-loop first)
  let sel = selectThreeDProvider({ input: 'image', availableLocalModels: ['triposr'], availableKeys: ['tripo_api_key'], deviceRamGb: 8 });
  assert.equal(sel.provider?.id, 'triposr');
  assert.equal(sel.underpowered, true, '8GB < 16GB minRam -> underpowered flagged');

  // preferLocal=false -> cloud overflow chosen when keyed
  sel = selectThreeDProvider({ input: 'image', availableLocalModels: ['triposr'], availableKeys: ['tripo_api_key'], preferLocal: false });
  assert.equal(sel.provider?.id, 'tripo-cloud');

  // text request to an image-only local model -> chain flagged
  sel = selectThreeDProvider({ input: 'text', availableLocalModels: ['triposr'] });
  assert.equal(sel.provider?.id, 'triposr');
  assert.equal(sel.needsTextToImageChain, true);

  // cloud tripo natively supports text -> no chain
  sel = selectThreeDProvider({ input: 'text', availableKeys: ['tripo_api_key'] });
  assert.equal(sel.provider?.id, 'tripo-cloud');
  assert.equal(sel.needsTextToImageChain, false);

  // a sealed key for an UNWIRED adapter (hunyuan) must NOT be selectable
  sel = selectThreeDProvider({ input: 'image', availableKeys: ['hunyuan_api_key'] });
  assert.equal(sel.provider, null, 'unwired cloud adapter is not selectable');

  // nothing ready -> honest null + concrete unlocks
  sel = selectThreeDProvider({ input: 'image' });
  assert.equal(sel.provider, null);
  assert.ok((sel.unlocks ?? []).some((u: string) => /acquire local model "triposr"/.test(u)));
  assert.ok((sel.unlocks ?? []).some((u: string) => /seal "tripo_api_key"/.test(u)));
  assert.match(summarizeSelection(sel), /No 3D generator is ready/);

  // ── Tripo adapter: create + poll parse ──────────────────────────────────────────────────────────
  const okFetch = (script: Record<string, () => { ok: boolean; body: string }>) => {
    return async (url: string, init: any) => {
      const key = url.includes('/task/') ? 'poll' : 'create';
      assert.match(init.headers.Authorization, /^Bearer /);
      return script[key]();
    };
  };
  const ctx = {
    apiKey: 'k-test',
    fetchJson: okFetch({
      create: () => ({ ok: true, body: JSON.stringify({ code: 0, data: { task_id: 't-123' } }) }),
      poll: () => ({ ok: true, body: JSON.stringify({ code: 0, data: { status: 'success', progress: 100, output: { model: 'https://cdn.tripo3d/model.glb' } } }) }),
    }),
  };
  const created = await tripoAdapter.createTask({ input: 'text', prompt: 'a brass telescope' }, ctx as any);
  assert.deepEqual(created, { ok: true, taskId: 't-123' });
  const polled = await tripoAdapter.pollTask('t-123', ctx as any);
  assert.equal(polled.ok, true);
  assert.equal(polled.modelUrl, 'https://cdn.tripo3d/model.glb');

  // empty prompt refused before egress
  const noPrompt = await tripoAdapter.createTask({ input: 'text', prompt: '' }, ctx as any);
  assert.equal(noPrompt.ok, false);

  // ── Orchestration: create -> poll-loop -> model URL (deterministic, no real sleep) ───────────────
  const provider = THREE_D_REGISTRY.find((p: any) => p.id === 'tripo-cloud');
  let polls = 0;
  const runningThenDone = {
    apiKey: 'k',
    fetchJson: async (url: string, init: any) => {
      if (!url.includes('/task/')) return { ok: true, body: JSON.stringify({ code: 0, data: { task_id: 't-9' } }) };
      polls += 1;
      const status = polls < 3 ? 'running' : 'success';
      const output = polls < 3 ? {} : { output: { pbr_model: 'https://cdn.tripo3d/pbr.glb' } };
      return { ok: true, body: JSON.stringify({ code: 0, data: { status, progress: polls * 33, ...output } }) };
    },
  };
  const gen = await generateViaCloud(provider as any, { input: 'text', prompt: 'x' }, runningThenDone as any, { sleep: async () => {} });
  assert.equal(gen.ok, true);
  assert.equal(gen.modelUrl, 'https://cdn.tripo3d/pbr.glb', 'prefers pbr_model');
  assert.equal(gen.polls, 3);

  // ── Honest failure paths — never fabricate ──────────────────────────────────────────────────────
  const blocked = { apiKey: 'k', fetchJson: async () => ({ ok: false, body: '' }) };
  assert.equal((await generateViaCloud(provider as any, { input: 'text', prompt: 'x' }, blocked as any, { sleep: async () => {} })).ok, false);

  const thrown = { apiKey: 'k', fetchJson: async () => { throw new Error('EGRESS_BLOCKED'); } };
  const t = await generateViaCloud(provider as any, { input: 'text', prompt: 'x' }, thrown as any, { sleep: async () => {} });
  assert.equal(t.ok, false); assert.match(String(t.failure), /EGRESS_BLOCKED/);

  const failedTask = {
    apiKey: 'k',
    fetchJson: async (url: string) => url.includes('/task/')
      ? { ok: true, body: JSON.stringify({ code: 0, data: { status: 'failed' } }) }
      : { ok: true, body: JSON.stringify({ code: 0, data: { task_id: 't' } }) },
  };
  const f = await generateViaCloud(provider as any, { input: 'text', prompt: 'x' }, failedTask as any, { sleep: async () => {} });
  assert.equal(f.ok, false); assert.match(String(f.failure), /failed/);

  // no key -> honest refusal, no call
  const noKey = await generateViaCloud(provider as any, { input: 'text', prompt: 'x' }, { apiKey: '', fetchJson: async () => { throw new Error('should not fetch'); } } as any, {});
  assert.equal(noKey.ok, false); assert.match(String(noKey.failure), /seal/);

  // ── LOCAL seam (TRELLIS / TripoSR) — injected engine, verified output, honest procedural fallback ──────
  const { generateViaLocal, proceduralPrimitiveFor } = mod;
  const { writeGlb, sphereMesh } = await import('../../server/src/runtime/glb-writer.js');
  const { parseGlbBuffer } = await import('../../server/src/runtime/glb-mesh-stats.js');

  // an injected engine that returns a real GLB → generative:true, re-verified + sha256'd by the seam
  const engineGlb = writeGlb({ meshes: [sphereMesh(0.5, 16, 10)] });
  let seenSeed = -1;
  const trellis = { id: 'trellis', label: 'TRELLIS (local, injected)', generate: async (r: any) => { seenSeed = r.seed; return { glb: engineGlb }; } };
  const local = await generateViaLocal({ input: 'image', imagePath: '/tmp/ref.png' }, { engine: trellis });
  assert.equal(local.ok, true);
  assert.equal(local.generative, true);
  assert.equal(local.renderEngine, 'trellis');
  assert.match(String(local.sha256), /^[a-f0-9]{64}$/);
  assert.ok((local.stats?.triangles ?? 0) > 0);
  const gen2 = await generateViaLocal({ input: 'image', imagePath: '/tmp/ref.png' }, { engine: trellis });
  assert.equal(gen2.sha256, local.sha256);
  assert.ok(seenSeed >= 0, 'a deterministic seed is passed to the engine');

  // engine output is NEVER trusted: garbage / empty / throwing engines are rejected, nothing passed on
  for (const bad of [
    { id: 'triposr', generate: async () => ({ glb: Buffer.from('not a glb at all, just bytes') }) },
    { id: 'triposr', generate: async () => ({ glb: undefined as unknown as Buffer }) },
    { id: 'triposr', generate: async () => { throw new Error('CUDA out of memory'); } },
  ]) {
    const r = await generateViaLocal({ input: 'text', prompt: 'a chair' }, { engine: bad });
    assert.equal(r.ok, false); assert.equal(r.generative, false); assert.equal(r.glb, undefined);
  }

  // no engine → procedural primitive, HONESTLY labelled (never generative), valid GLB, meshopt report
  const proc = await generateViaLocal({ input: 'text', prompt: 'a red rubber ball' });
  assert.equal(proc.ok, true);
  assert.equal(proc.generative, false);
  assert.equal(proc.renderEngine, 'procedural-primitive');
  assert.match(proc.note, /NOT a generated shape/);
  const ps = parseGlbBuffer(proc.glb!);
  assert.ok(ps.ok && ps.asset.triangles > 0);
  assert.ok(proc.meshopt && proc.meshopt.ratio < 1, 'sphere fallback is welded by meshopt-lite');
  assert.equal(proceduralPrimitiveFor('a tall stone pillar'), 'cylinder');
  assert.equal(proceduralPrimitiveFor('a wooden crate'), 'box');
  // fallback disabled → honest refusal
  const none = await generateViaLocal({ input: 'text', prompt: 'x' }, { proceduralFallback: false });
  assert.equal(none.ok, false); assert.match(String(none.failure), /NO_LOCAL_3D_ENGINE/);
  // the registry is unchanged by the seam (no fabricated "ready" local row)
  assert.ok(!(THREE_D_REGISTRY as any[]).some((p) => p.id === 'procedural'));

  console.log('three-d-generation: registry integrity, sovereign-first selector, cloud-overflow, unlocks, Tripo create/poll, orchestration, honest failures, LOCAL injected-engine seam (verified GLB) + labelled procedural fallback — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
