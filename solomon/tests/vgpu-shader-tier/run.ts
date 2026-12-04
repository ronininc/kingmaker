#!/usr/bin/env tsx
// VGPU SHADER TIER PROOF — the shader lane scales across every machine, and (the operator's requirement)
// NEVER holds: every capability, even a GPU-less low-RAM box, lands on a real runnable tier. Injected
// capabilities exercise weak / this-machine / workstation; a real detection pass prints the tier here.

let n = 0;
function check(id: string, cond: boolean, detail: string): void { if (!cond) throw new Error(`${id} failed: ${detail}`); n += 1; console.log(`PASS ${id} ${detail}`); }

const GB = 1024 ** 3;
const appleProfiler = JSON.stringify({ SPDisplaysDataType: [{ _name: 'Apple M3', spdisplays_mtlgpufamilysupport: 'spdisplays_metal4' }] });

async function main(): Promise<void> {
  const gpu = await import('../../server/src/runtime/gpu-render-tier.js');
  const s = await import('../../server/src/runtime/vgpu-shader-tier.js');

  // ── 0. LADDER SHAPE ──────────────────────────────────────────────────────────
  check('LADDER-01', s.SHADER_TIERS.length === 4 && s.SHADER_TIERS[0].id === 'preview' && s.SHADER_TIERS[3].id === 'cinematic', 'four tiers, preview → cinematic');
  check('LADDER-02', s.SHADER_TIERS[0].requiresGpu === false && s.SHADER_TIERS[3].requiresGpu === true, 'preview needs no GPU (runs anywhere); cinematic needs one');
  check('LADDER-03', s.SHADER_TIERS[0].resolution[0] < s.SHADER_TIERS[3].resolution[0] && s.SHADER_TIERS[0].minRamGB <= s.SHADER_TIERS[3].minRamGB, 'resolution + requirements ascend');

  // ── 1. WEAK BOX (no GPU, 4 GB) — still gets a real render ─────────────────────
  const weak = gpu.detectRenderCapability({ platform: 'linux', cpuCores: 2, totalRamBytes: 4 * GB, run: () => null });
  const weakSel = s.selectShaderTier(weak, { quality: 'cinematic' });
  check('WEAK-01', weakSel.selected.id === 'preview' && weakSel.scaledDown === true, 'a 4 GB no-GPU box: cinematic request scales DOWN to preview — still a real render, never held');
  check('WEAK-02', s.bestRunnableTier(weak).id === 'preview' && s.tierRunnable(s.shaderTierById('preview')!, weak), 'preview is runnable on the weak box (the guaranteed floor)');

  // ── 2. THIS-CLASS MACHINE (Apple M3, 8 GB unified) ──────────────────────────
  const apple8 = gpu.detectRenderCapability({ platform: 'darwin', cpuCores: 8, totalRamBytes: 8 * GB, run: (cmd) => (cmd === 'system_profiler' ? appleProfiler : null) });
  check('APPLE-01', s.bestRunnableTier(apple8).id === 'standard', '8 GB Apple-silicon tops out at Standard (720p headless) — matches the measured ~5s/512 reality');
  const appleSel = s.selectShaderTier(apple8, { quality: 'realtime' });
  check('APPLE-02', appleSel.selected.id === 'standard' && appleSel.scaledDown, 'a realtime request on 8 GB scales down to standard (honestly), still renders');

  // ── 3. WORKSTATION (24 GB NVIDIA, 64 GB RAM) ─────────────────────────────────
  const ws = gpu.detectRenderCapability({ platform: 'linux', cpuCores: 32, totalRamBytes: 64 * GB, run: (cmd) => (cmd === 'nvidia-smi' ? 'NVIDIA RTX 4090, 24564\n' : null) });
  check('WS-01', s.selectShaderTier(ws, { quality: 'cinematic' }).selected.id === 'cinematic' && !s.selectShaderTier(ws, { quality: 'cinematic' }).scaledDown, 'a 24 GB workstation runs Cinematic (4K) directly, no scale-down');
  check('WS-02', s.selectShaderTier(ws, { quality: 'preview' }).selected.id === 'preview', 'and it honors a lower request (preview) rather than forcing the max');

  // ── 4. NEVER-HOLD INVARIANT across every machine + quality ───────────────────
  const machines = [weak, apple8, ws];
  const qualities: Array<'preview' | 'standard' | 'realtime' | 'cinematic'> = ['preview', 'standard', 'realtime', 'cinematic'];
  let allReal = true;
  for (const m of machines) for (const q of qualities) { const sel = s.selectShaderTier(m, { quality: q }); if (!sel.selected || !s.tierRunnable(sel.selected, m)) allReal = false; }
  check('NEVERHOLD-01', allReal, 'EVERY machine × EVERY quality resolves to a tier the machine can actually run — the benefit lands at every level');

  // ── 5. planShaderRender summary honesty ──────────────────────────────────────
  const held = s.planShaderRender('cinematic', apple8);
  check('PLAN-01', /instead/.test(held.summary) && held.config.resolution[0] === 1280 && /renders for real/.test(held.summary), 'planShaderRender names the scale-down AND confirms a real render');

  // ── 6. REAL detection on THIS machine ────────────────────────────────────────
  const real = gpu.detectRenderCapability();
  const plan = s.planShaderRender('cinematic', real);
  console.log(`\n  this machine: ${real.platform}, ${real.totalRamGB} GB, GPU ${real.gpu.name} (${real.gpu.api}) → shader tier "${plan.selection.selected.id}" @ ${plan.config.resolution.join('×')} via ${plan.config.backend}`);
  check('REAL-01', !!plan.selection.selected && s.tierRunnable(plan.selection.selected, real), 'real detection lands on a runnable shader tier here');

  console.log(`\nVGPU SHADER TIER: ${n}/${n} passed — shader lane scales across tiers and NEVER holds; every machine renders for real.`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : error); process.exit(1); });
