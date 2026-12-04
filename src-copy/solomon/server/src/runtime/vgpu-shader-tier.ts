// VGPU SHADER TIER — scale the vgpu (MIT, Vercel) WebGPU shader lane across EVERY capacity tier, so the
// benefit lands on any machine it's installed on. Verified on an 8GB M3: vgpu/node (Dawn) renders real
// shader output headless (no discrete GPU, node 26, ~4.8s at 512²) with install scripts blocked (bundled
// binary → zero install egress). vgpu/mock is a deterministic validator (the no-fake-PASS gate), not a
// visual renderer.
//
// DESIGN PRINCIPLE (the operator's ask): unlike the photoreal GPU renderer tier, the shader lane NEVER
// HOLDS. Every machine gets at least a real PREVIEW render — Dawn falls back to software when there is no
// GPU — and higher tiers only scale RESOLUTION, PASS BUDGET, and BACKEND up. Same shader (the art) at
// every level; the tier scales the compute, honestly, never the availability. Reuses the capability
// probe from gpu-render-tier.ts so there is one source of truth for what the machine is.

import { detectRenderCapability, type RenderCapability } from './gpu-render-tier.js';

export type ShaderTierId = 'preview' | 'standard' | 'realtime' | 'cinematic';
export type ShaderQuality = ShaderTierId;

export interface ShaderTier {
  id: ShaderTierId;
  label: string;
  /** vgpu backend: headless Dawn (offline stills, works with or without a GPU) or browser WebGPU (live). */
  backend: 'vgpu/node' | 'vgpu/browser';
  resolution: [number, number];
  /** How many shader passes to compose (post-process chains, ping-pong, etc.). */
  maxPasses: number;
  /** Real-time/animated (a live surface) vs a single offline still. */
  animated: boolean;
  minRamGB: number;
  /** Whether the tier needs a real GPU adapter. FALSE for preview — that's the point: it runs anywhere. */
  requiresGpu: boolean;
  description: string;
}

/** The ladder. preview requires nothing (Dawn software) so it runs on every machine; each step up scales
 *  resolution + passes + moves toward a real GPU / live rendering. Requirements ascend. */
export const SHADER_TIERS: readonly ShaderTier[] = [
  {
    id: 'preview', label: 'Preview (any machine)', backend: 'vgpu/node',
    resolution: [512, 512], maxPasses: 1, animated: false, minRamGB: 2, requiresGpu: false,
    description: 'Headless Dawn still at 512² — falls back to software with no GPU, so a shader effect renders on ANY box (slower, but real).',
  },
  {
    id: 'standard', label: 'Standard (integrated GPU)', backend: 'vgpu/node',
    resolution: [1280, 720], maxPasses: 3, animated: false, minRamGB: 6, requiresGpu: false,
    description: 'Headless Dawn 720p, up to 3 composed passes — offline stills/short sequences. The 8GB Apple-silicon tier (Metal-accelerated when present).',
  },
  {
    id: 'realtime', label: 'Real-time (GPU)', backend: 'vgpu/browser',
    resolution: [1920, 1080], maxPasses: 6, animated: true, minRamGB: 12, requiresGpu: true,
    description: 'Live 1080p animated shaders on a real GPU adapter — up to 6 passes. Interactive surfaces.',
  },
  {
    id: 'cinematic', label: 'Cinematic (discrete GPU)', backend: 'vgpu/browser',
    resolution: [3840, 2160], maxPasses: 12, animated: true, minRamGB: 24, requiresGpu: true,
    description: 'Live 4K, deep multi-pass shader compositing — a discrete/workstation GPU with ≥12 GB effective memory.',
  },
];

export function shaderTierById(id: ShaderTierId): ShaderTier | null { return SHADER_TIERS.find((t) => t.id === id) ?? null; }

/** True when the machine can RUN this tier. preview is always true (the whole point). */
export function tierRunnable(tier: ShaderTier, cap: RenderCapability): boolean {
  if (cap.totalRamGB < tier.minRamGB) return false;
  if (tier.requiresGpu && (!cap.gpu.present || cap.gpu.api === 'none')) return false;
  // Cinematic additionally wants real memory behind the GPU (a discrete card, not 8GB unified).
  if (tier.id === 'cinematic' && cap.effectiveGpuMemGB < 12) return false;
  return true;
}

/** The highest tier the machine can run — always at least preview. */
export function bestRunnableTier(cap: RenderCapability): ShaderTier {
  for (let i = SHADER_TIERS.length - 1; i >= 0; i--) if (tierRunnable(SHADER_TIERS[i], cap)) return SHADER_TIERS[i];
  return SHADER_TIERS[0]; // preview — the guaranteed floor
}

const ORDER: ShaderTierId[] = ['preview', 'standard', 'realtime', 'cinematic'];

export interface ShaderTierSelection {
  requested: ShaderTier;
  selected: ShaderTier;
  /** True when the requested tier was above what the machine runs and we scaled DOWN (honestly named). */
  scaledDown: boolean;
  /** Every tier + whether this machine runs it — so a caller can show the whole ladder. */
  ladder: Array<{ tier: ShaderTier; runnable: boolean }>;
}

/**
 * Select the shader tier for a requested quality on a machine. NEVER unavailable: if the request is above
 * the machine's ceiling it scales DOWN to the best runnable tier (flagged), and if below, it honors the
 * request. Every machine gets a real render — the benefit at every level, by design.
 */
export function selectShaderTier(cap: RenderCapability, opts: { quality?: ShaderQuality } = {}): ShaderTierSelection {
  const requested = shaderTierById(opts.quality ?? 'standard') as ShaderTier;
  const best = bestRunnableTier(cap);
  // selected = the requested tier if runnable, else the best the machine can do (never below preview).
  const selected = tierRunnable(requested, cap) ? requested : best;
  const scaledDown = ORDER.indexOf(selected.id) < ORDER.indexOf(requested.id);
  const ladder = SHADER_TIERS.map((tier) => ({ tier, runnable: tierRunnable(tier, cap) }));
  return { requested, selected, scaledDown, ladder };
}

export interface ShaderRenderPlan {
  capability: RenderCapability;
  selection: ShaderTierSelection;
  /** The concrete vgpu config to run the selected tier. */
  config: { backend: ShaderTier['backend']; resolution: [number, number]; passes: number; animated: boolean };
  summary: string;
}

/**
 * One call for the media lane: detect (or accept) capability, pick a shader tier, and describe exactly how
 * vgpu will run — honest about any scale-down, but always producing a real render.
 */
export function planShaderRender(quality: ShaderQuality = 'standard', cap: RenderCapability = detectRenderCapability()): ShaderRenderPlan {
  const selection = selectShaderTier(cap, { quality });
  const t = selection.selected;
  const summary = selection.scaledDown
    ? `${selection.requested.label} is above this machine; rendering at ${t.label} instead — labelled as ${t.label}, and it still renders for real (${t.resolution[0]}×${t.resolution[1]}, ${t.backend}).`
    : `Render at ${t.label}: ${t.resolution[0]}×${t.resolution[1]}, ${t.maxPasses} pass${t.maxPasses > 1 ? 'es' : ''}, ${t.backend}${t.animated ? ', animated' : ', still'}.`;
  return { capability: cap, selection, config: { backend: t.backend, resolution: t.resolution, passes: t.maxPasses, animated: t.animated }, summary };
}
