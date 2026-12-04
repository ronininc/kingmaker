// ── MODEL MEMORY — how much memory a local model can actually live in, on THIS host ──────────────────
//
// Solomon is keyed to the device it runs on and sizes every local model to that device. The fit math
// (host-capacity.ts) was written for unified memory: "system RAM minus ~4 GB for the OS". That is right
// on Apple silicon — the GPU draws on the same RAM — and on a CPU-only box. It is WRONG on a discrete
// GPU: a tower with 128 GB RAM and a 24 GB NVIDIA card would size models to ~124 GB, pick a model that
// cannot fit on the GPU, and Ollama would spill most of it onto the CPU and crawl.
//
// On a discrete GPU the model must live in VRAM, less a small reserve for the CUDA context and the
// display/stream encoder (Sunshine uses the same card's NVENC). This module returns the one figure every
// fit check should use, expressed in the SAME units the existing checks were written against (a
// "host memory" from which hostModelBudgetGb subtracts its OS reserve) — so every existing threshold
// (small-host pin, small-first ranking) keeps its meaning with no rewrite:
//
//   Apple silicon / CPU-only  → system RAM                         (unchanged behaviour)
//   Discrete GPU              → VRAM − GPU reserve + OS reserve     (so the budget = VRAM − GPU reserve)

import { platform as osPlatform } from 'node:os';
import { detectHostMemoryGb, hostModelBudgetGb } from './host-capacity.js';
import { detectRenderCapability, type RenderCapability } from './gpu-render-tier.js';

/** VRAM held back on a discrete GPU for the CUDA context + display/stream encoder. */
export const DISCRETE_GPU_RESERVE_GB = 1.5;
/** The OS reserve hostModelBudgetGb subtracts (kept in step with host-capacity.ts). */
const OS_RESERVE_GB = 4;

export type ModelMemoryKind = 'UNIFIED' | 'DISCRETE_GPU' | 'SYSTEM_RAM';

export interface ModelMemory {
  kind: ModelMemoryKind;
  /** The figure to pass wherever fit math takes a "host memory" (GB). */
  hostEquivalentGb: number;
  /** The resulting model budget (GB) = hostModelBudgetGb(hostEquivalentGb). */
  budgetGb: number;
  gpuName: string | null;
  systemRamGb: number;
  vramGb: number | null;
}

/** Pure: derive model memory from probed facts. */
export function modelMemoryFrom(input: { systemRamGb: number; gpu?: RenderCapability['gpu'] | null }): ModelMemory {
  const gpu = input.gpu ?? null;
  const vram = gpu && gpu.present && !gpu.unified && typeof gpu.vramGB === 'number' && gpu.vramGB > 0 ? gpu.vramGB : null;
  if (vram !== null) {
    const hostEquivalentGb = Math.max(0, vram - DISCRETE_GPU_RESERVE_GB) + OS_RESERVE_GB;
    return { kind: 'DISCRETE_GPU', hostEquivalentGb, budgetGb: hostModelBudgetGb(hostEquivalentGb), gpuName: gpu?.name ?? null, systemRamGb: input.systemRamGb, vramGb: vram };
  }
  // An AMD APU's BIOS carve-out (vramGB on a unified GPU) holds models too, and os.totalmem() omits it.
  const carveOutGb = gpu && gpu.present && gpu.unified && typeof gpu.vramGB === 'number' && gpu.vramGB > 0 ? gpu.vramGB : 0;
  const hostEquivalentGb = input.systemRamGb + carveOutGb;
  return {
    kind: gpu?.unified ? 'UNIFIED' : 'SYSTEM_RAM',
    hostEquivalentGb,
    budgetGb: hostModelBudgetGb(hostEquivalentGb),
    gpuName: gpu?.present ? gpu.name : null,
    systemRamGb: input.systemRamGb,
    vramGb: null,
  };
}

let cached: ModelMemory | null = null;

/**
 * This host's model memory, probed once. macOS never spawns a probe: Apple silicon is unified memory, so
 * the answer is system RAM (and system_profiler is slow). Elsewhere, nvidia-smi decides.
 */
export function detectModelMemory(): ModelMemory {
  if (cached) return cached;
  const systemRamGb = detectHostMemoryGb();
  if (osPlatform() === 'darwin') {
    cached = modelMemoryFrom({ systemRamGb, gpu: { present: true, vendor: 'Apple', name: 'Apple silicon', api: 'metal', vramGB: null, unified: true } });
    return cached;
  }
  let gpu: RenderCapability['gpu'] | null = null;
  try { gpu = detectRenderCapability().gpu; } catch { gpu = null; }
  cached = modelMemoryFrom({ systemRamGb, gpu });
  return cached;
}

/** The figure every model-fit check should use as "host memory" (GB). */
export function detectModelHostMemoryGb(): number {
  return detectModelMemory().hostEquivalentGb;
}

/** Test hook. */
export function __resetModelMemoryCache(): void { cached = null; }
