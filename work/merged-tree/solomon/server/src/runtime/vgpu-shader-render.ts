// VGPU SHADER RENDER — the compositing lane: Titan builds a constructed frame; this layers vetted .wgsl
// effects (shader-asset-store) OVER it via vgpu/node, tier-gated (vgpu-shader-tier). Construction-first:
// compose a stack of pre-vetted effect parts, each rendered as a layer and blended, so richer imagery
// costs shader passes not a render farm. Fail-closed + honest: vgpu absent → CONFIG_HOLD (no faked
// layer); a source-sampling ("post") effect is skipped with a reason; the tier's pass budget bounds how
// many effects apply. vgpu is a LAZY, optional dependency — the lane reports unavailable, never crashes
// the server, if it isn't installed.

import { readFileSync, writeFileSync } from 'node:fs';
import { getShaderAsset, type ShaderBlend } from './shader-asset-store.js';
import { planShaderRender, type ShaderQuality } from './vgpu-shader-tier.js';

// Optional lazy deps: a computed specifier keeps them out of static type resolution, so the server
// typechecks + boots without them installed — the lane just reports CONFIG_HOLD.
async function loadVgpuNode(): Promise<Record<string, unknown> | null> {
  try { const spec = 'vgpu/node'; return (await import(spec)) as unknown as Record<string, unknown>; } catch { return null; }
}
async function loadPng(): Promise<{ PNG: any } | null> {
  try { const spec = 'pngjs'; return (await import(spec)) as unknown as { PNG: any }; } catch { return null; }
}

export interface ShaderLayerResult { ok: boolean; pixels?: Uint8Array; width: number; height: number; reason?: string; }

/** Render one WGSL effect to an RGBA layer via vgpu/node (Dawn, headless). __W__/__H__ tokens → dims;
 *  `uniforms` set the effect's tunable struct fields (Task 2). Honest CONFIG_HOLD when vgpu is not
 *  installed — never a faked layer. */
export async function renderShaderLayer(wgsl: string, width: number, height: number, uniforms: Record<string, number> = {}): Promise<ShaderLayerResult> {
  const v = await loadVgpuNode();
  if (!v) return { ok: false, width, height, reason: 'CONFIG_HOLD: vgpu/node is not installed on this host — the shader lane is unavailable; no layer was faked.' };
  try {
    const src = wgsl.replaceAll('__W__', `${width}.0`).replaceAll('__H__', `${height}.0`);
    const init = v.init as () => Promise<any>;
    const target = v.target as (gpu: any, o: any) => any;
    const effect = v.effect as (gpu: any, s: string, opts?: any) => any;
    const frame = v.frame as (gpu: any, cb: (f: any) => void) => void;
    const gpu = await init();
    const tgt = target(gpu, { size: [width, height], format: 'rgba8unorm' });
    const fx = Object.keys(uniforms).length > 0 ? effect(gpu, src, { set: uniforms }) : effect(gpu, src);
    frame(gpu, (f: any) => f.pass(tgt, fx));
    const pixels = await tgt.read();
    if (typeof gpu.dispose === 'function') gpu.dispose();
    return { ok: true, pixels: pixels instanceof Uint8Array ? pixels : new Uint8Array(pixels), width, height };
  } catch (e) {
    return { ok: false, width, height, reason: `shader render failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Render a SOURCE-SAMPLING ("post") effect: the base frame is uploaded to a GPU texture the shader
 *  samples (textureSample(src, samp, uv ± offset)), so effects like blur / chromatic aberration / DOF
 *  can displace and average neighbouring pixels. Unlike an overlay layer, a post effect REPLACES the
 *  frame — its output IS the new frame (the shader reads the base and writes the transformed result).
 *  `__W__/__H__` → dims (a texel is 1/__W__, 1/__H__). Honest CONFIG_HOLD when vgpu is absent. */
export async function renderPostEffect(base: Uint8Array, width: number, height: number, wgsl: string, uniforms: Record<string, number> = {}): Promise<ShaderLayerResult> {
  const v = await loadVgpuNode();
  if (!v) return { ok: false, width, height, reason: 'CONFIG_HOLD: vgpu/node is not installed on this host — the shader lane is unavailable; no layer was faked.' };
  try {
    const src = wgsl.replaceAll('__W__', `${width}.0`).replaceAll('__H__', `${height}.0`);
    const init = v.init as () => Promise<any>;
    const target = v.target as (gpu: any, o: any) => any;
    const effect = v.effect as (gpu: any, s: string, opts?: any) => any;
    const frame = v.frame as (gpu: any, cb: (f: any) => void) => void;
    const sampler = v.sampler as (gpu: any, desc?: any) => any;
    const gpu = await init();
    const device = gpu.device;
    // Upload the base frame → a sampleable texture (texture_binding for the shader, copy_dst for the write).
    const tex = device.createTexture({ size: [width, height], format: 'rgba8unorm', usage: ['texture_binding', 'copy_dst'] });
    const bytes = base instanceof Uint8Array ? base : new Uint8Array(base);
    device.gpu.queue.writeTexture({ texture: tex.gpu }, bytes, { bytesPerRow: width * 4, rowsPerImage: height }, [width, height, 1]);
    const samp = sampler(gpu, { magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
    const tgt = target(gpu, { size: [width, height], format: 'rgba8unorm' });
    // One flat set bag: vgpu binds `src`→texture, `samp`→sampler, the rest→uniform struct fields, by name.
    const fx = effect(gpu, src, { set: { src: tex, samp, ...uniforms } });
    frame(gpu, (f: any) => f.pass(tgt, fx));
    const pixels = await tgt.read();
    if (typeof gpu.dispose === 'function') gpu.dispose();
    return { ok: true, pixels: pixels instanceof Uint8Array ? pixels : new Uint8Array(pixels), width, height };
  } catch (e) {
    return { ok: false, width, height, reason: `post-effect render failed: ${e instanceof Error ? e.message : String(e)}` };
  }
}

/** Blend an effect layer over a base frame (both RGBA, same dims). Base alpha is preserved. */
export function compositeLayer(base: Buffer | Uint8Array, layer: Uint8Array, mode: ShaderBlend): Buffer {
  const out = Buffer.from(base);
  for (let i = 0; i < out.length; i += 4) {
    const br = base[i] / 255, bg = base[i + 1] / 255, bb = base[i + 2] / 255;
    const lr = layer[i] / 255, lg = layer[i + 1] / 255, lb = layer[i + 2] / 255, la = layer[i + 3] / 255;
    let r: number, g: number, b: number;
    switch (mode) {
      case 'multiply': r = br * lr; g = bg * lg; b = bb * lb; break;
      case 'screen': r = 1 - (1 - br) * (1 - lr); g = 1 - (1 - bg) * (1 - lg); b = 1 - (1 - bb) * (1 - lb); break;
      case 'add': r = Math.min(1, br + lr); g = Math.min(1, bg + lg); b = Math.min(1, bb + lb); break;
      case 'over': case 'alpha': default: r = lr * la + br * (1 - la); g = lg * la + bg * (1 - la); b = lb * la + bb * (1 - la); break;
    }
    out[i] = Math.round(r * 255); out[i + 1] = Math.round(g * 255); out[i + 2] = Math.round(b * 255); // out[i+3] keeps base alpha
  }
  return out;
}

export interface ShaderStackResult {
  ok: boolean;
  outputPath?: string;
  tier: string;
  applied: string[];
  skipped: Array<{ id: string; reason: string }>;
  reason?: string;
}

/**
 * Apply a STACK of vetted shader effects over a constructed frame, in order, tier-gated. The tier's pass
 * budget bounds how many effects apply (extra ones honestly skipped). Two effect kinds compose in the same
 * stack: an OVERLAY effect renders a layer and is blended over the frame; a source-sampling "post" effect
 * (blur / chromatic aberration / DOF) reads the accumulated frame as a texture and REPLACES it. If vgpu is
 * unavailable the whole op fails closed with the CONFIG_HOLD reason (the base frame is left untouched —
 * never a faked composite).
 */
/** A stack entry is an effect id, or an id with per-effect uniform overrides (Task 2 — dialable). */
export type ShaderStackEntry = string | { id: string; params?: Record<string, number> };

export async function applyShaderStack(
  basePngPath: string,
  entries: ShaderStackEntry[],
  opts: { quality?: ShaderQuality },
  outputPath: string,
): Promise<ShaderStackResult> {
  const png = await loadPng();
  if (!png) return { ok: false, tier: '', applied: [], skipped: [], reason: 'CONFIG_HOLD: pngjs not installed — cannot read/write frames.' };
  const basePng = png.PNG.sync.read(readFileSync(basePngPath));
  const plan = planShaderRender(opts.quality ?? 'standard');
  const maxPasses = plan.selection.selected.maxPasses;
  let acc: Buffer = Buffer.from(basePng.data);
  const applied: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];

  for (const entry of entries) {
    const id = typeof entry === 'string' ? entry : entry.id;
    const overrides = typeof entry === 'string' ? undefined : entry.params;
    if (applied.length >= maxPasses) { skipped.push({ id, reason: `tier "${plan.selection.selected.id}" pass budget (${maxPasses}) reached` }); continue; }
    const shader = getShaderAsset(id);
    if (!shader) { skipped.push({ id, reason: 'unknown shader asset' }); continue; }
    // Merge each param's default with any caller override — the effect is dialable, defaults are sane.
    const uniforms: Record<string, number> = {};
    for (const param of shader.params) uniforms[param.name] = overrides?.[param.name] ?? param.default;
    if (shader.mode === 'post') {
      // Source-sampling effect: reads the accumulated frame as a texture and REPLACES it (no blend).
      const post = await renderPostEffect(acc, basePng.width, basePng.height, shader.wgsl, uniforms);
      if (!post.ok || !post.pixels) return { ok: false, tier: plan.selection.selected.id, applied, skipped, reason: post.reason };
      acc = Buffer.from(post.pixels);
      applied.push(id);
      continue;
    }
    const layer = await renderShaderLayer(shader.wgsl, basePng.width, basePng.height, uniforms);
    if (!layer.ok || !layer.pixels) return { ok: false, tier: plan.selection.selected.id, applied, skipped, reason: layer.reason };
    acc = compositeLayer(acc, layer.pixels, shader.blend);
    applied.push(id);
  }

  const outPng = new png.PNG({ width: basePng.width, height: basePng.height });
  acc.copy(outPng.data);
  writeFileSync(outputPath, png.PNG.sync.write(outPng));
  return { ok: true, outputPath, tier: plan.selection.selected.id, applied, skipped };
}
