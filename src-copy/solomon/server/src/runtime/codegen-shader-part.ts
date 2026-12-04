// CODEGEN ↔ SHADER CROSS-STORE BRIDGE — the seam that lets CodeGen's construction-first lane use the
// vgpu shader lane. The 8GB floor proved the local model cannot AUTHOR validated shader code; here it
// CONDUCTS two vetted libraries instead: the CODE-asset store supplies the adapter that RUNS effects
// (`adapter-vgpu-shader-post` → vgpu-shader-render.ts), and the SHADER-asset store supplies WHICH effects.
// This resolver joins them and emits the only thing the model must write — the glue — while refusing to
// name any effect that isn't actually in the shader library (no phantom effects in generated code).

import { getCodeAsset, findCodeAssets, type CodeAsset } from './code-asset-store.js';
import { seedBaseCodeAssets } from './code-asset-seed.js';
import { getShaderAsset } from './shader-asset-store.js';
import { seedBaseShaderAssets } from './shader-asset-seed.js';

/** Capability key a build queries for GPU image post-processing, and the adapter's stable id. */
export const SHADER_POST_CAPABILITY = 'image-shader-post';
export const VGPU_SHADER_CODE_ASSET_ID = 'adapter-vgpu-shader-post';

export type ShaderStackEntry = string | { id: string; params?: Record<string, number> };

export interface ResolvedShaderFinish {
  ok: boolean;
  reason?: string;
  /** The vetted code-asset that runs the effects (the adapter). */
  part?: CodeAsset;
  /** Each requested effect, validated to exist in the shader-asset store. */
  effects?: Array<{ id: string; capability: string; mode: 'overlay' | 'post' }>;
  /** The runnable glue the construction lane composes — the ONLY code the model writes. */
  glue?: string;
}

/** Seed BOTH construction-first stores so the shader-finish capability is fully available (idempotent).
 *  Returns whether the code adapter and at least one effect are present — the readiness a build checks
 *  before choosing the construction lane over asking the weak model to author a finish. */
export function ensureShaderConstructionReady(): { ready: boolean; codeAsset: boolean; effectCount: number } {
  seedBaseCodeAssets();
  seedBaseShaderAssets();
  const codeAsset = !!getCodeAsset(VGPU_SHADER_CODE_ASSET_ID);
  const effects = findCodeAssets({ capability: SHADER_POST_CAPABILITY }); // the adapter itself advertises the capability
  return { ready: codeAsset && effects.length > 0, codeAsset, effectCount: effects.length };
}

/**
 * Resolve a shader-finish build: join the vgpu adapter (HOW) with a validated effect stack (WHICH), then
 * emit the glue. Fail-closed — an unregistered adapter, an empty stack, or ANY effect id that isn't in
 * the shader-asset store aborts with a reason, so generated glue can never reference a phantom effect.
 */
export function resolveShaderFinishPart(
  entries: ShaderStackEntry[],
  opts: { quality?: 'preview' | 'standard' | 'realtime' | 'cinematic' } = {},
): ResolvedShaderFinish {
  const part = getCodeAsset(VGPU_SHADER_CODE_ASSET_ID);
  if (!part) return { ok: false, reason: 'vgpu shader adapter is not in the code-asset library — call ensureShaderConstructionReady() first' };
  if (!Array.isArray(entries) || entries.length === 0) return { ok: false, reason: 'no effects requested — a shader finish needs at least one effect id' };

  const effects: Array<{ id: string; capability: string; mode: 'overlay' | 'post' }> = [];
  for (const entry of entries) {
    const id = typeof entry === 'string' ? entry : entry.id;
    const fx = getShaderAsset(id);
    if (!fx) return { ok: false, reason: `unknown shader effect "${id}" — not in the shader-asset store; refusing to compose glue that names a phantom effect` };
    effects.push({ id, capability: fx.capability, mode: fx.mode });
  }

  const quality = opts.quality ?? 'standard';
  const glue = [
    "import { applyShaderStack } from './runtime/vgpu-shader-render.js';",
    "import { seedBaseShaderAssets } from './runtime/shader-asset-seed.js';",
    '',
    '// Construction-first: the model writes only this glue. The effect stack below is pulled from the',
    '// vetted shader-asset library (every id validated to exist), run by the vgpu adapter code-asset.',
    'seedBaseShaderAssets();',
    `const result = await applyShaderStack(basePngPath, ${JSON.stringify(entries)}, { quality: ${JSON.stringify(quality)} }, outputPath);`,
    '// result.applied lists effects that fit the host tier; result.skipped names any dropped for the pass budget.',
  ].join('\n');

  return { ok: true, part, effects, glue };
}
