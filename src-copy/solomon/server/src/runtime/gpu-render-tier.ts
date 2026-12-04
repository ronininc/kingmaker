// GPU RENDERER TIER — the interface that makes the photoreal lane READY to run the moment real GPU
// hardware exists, without pretending it can run here. This machine (an 8 GB Apple-silicon Mac) has a
// Metal GPU but far too little unified memory for photoreal path-tracing, so the top tiers are honestly
// HELD, not faked. Three real, runnable-today pieces + one honest gate:
//
//   1. detectRenderCapability() — probes the ACTUAL machine (platform, cores, RAM, GPU vendor/API/mem).
//      Runs today and tells the truth (here: "Apple M-series, Metal, 8 GB unified").
//   2. RENDER_TIERS + assessTiers()/selectRenderTier() — an ordered quality ladder from CPU draft up to
//      cinematic GPU, each with explicit hardware requirements; selection returns what is RUNNABLE and
//      HOLDS what is not, with the real reason. A photoreal request never silently becomes CPU boxes
//      relabelled photoreal — a downgrade is flagged and named.
//   3. blenderCyclesGpuPlan() — the concrete first GPU renderer's exact settings (Cycles device
//      OPTIX/CUDA/METAL/HIP, samples, denoiser) + a ready-to-run Cycles preference snippet.
//   4. GpuRenderer contract + unavailableGpuRenderer — the adapter a real GPU renderer implements; the
//      default fails closed (HARDWARE_HOLD) so the lane is wired but honest here. Drop in a real
//      implementation when the hardware arrives; nothing else changes.

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import os from 'node:os';

export type RenderApi = 'optix' | 'cuda' | 'metal' | 'hip' | 'vulkan' | 'none';

export interface GpuInfo {
  present: boolean;
  vendor: string;
  name: string;
  api: RenderApi;
  /** Dedicated VRAM in GB, or null when unified (Apple silicon) — then effective memory is system RAM.
   *  An AMD APU reports its BIOS carve-out here (unified:true); that carve-out is NOT in os.totalmem(). */
  vramGB: number | null;
  /** True for shared/unified memory (Apple silicon): GPU work competes with everything for the same RAM. */
  unified: boolean;
}

export interface RenderCapability {
  platform: string;
  cpuCores: number;
  totalRamGB: number;
  gpu: GpuInfo;
  /** Memory the GPU can actually draw on (GB): dedicated VRAM, or system RAM when unified. */
  effectiveGpuMemGB: number;
}

/** Injectable command runner (default: real spawnSync) so detection is testable without the host. */
export type CommandRunner = (cmd: string, args: string[]) => string | null;

const defaultRunner: CommandRunner = (cmd, args) => {
  try {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 8000 });
    return r.status === 0 ? String(r.stdout ?? '') : null;
  } catch {
    return null;
  }
};

/** Injectable sysfs access (default: the real filesystem) so the Linux AMD branch is testable anywhere. */
export interface SysfsReader {
  read: (path: string) => string | null;
  list: (path: string) => string[];
  exists: (path: string) => boolean;
}

const realSysfs: SysfsReader = {
  read: (path) => { try { return readFileSync(path, 'utf8'); } catch { return null; } },
  list: (path) => { try { return readdirSync(path); } catch { return []; } },
  exists: (path) => existsSync(path),
};
const emptySysfs: SysfsReader = { read: () => null, list: () => [], exists: () => false };

const GIB = 1024 ** 3;

/** KFD topology: the GPU node's gfx target (110501 → gfx1151) and whether it shares a node with CPU cores (an APU). */
function amdKfdNode(fs: SysfsReader): { gfx: string; apu: boolean } | null {
  const root = '/sys/class/kfd/kfd/topology/nodes';
  for (const node of fs.list(root).sort()) {
    const text = fs.read(`${root}/${node}/properties`);
    if (!text) continue;
    const prop = (key: string) => Number((new RegExp(`^${key}\\s+(\\d+)`, 'm').exec(text) ?? [])[1] ?? 0);
    if (prop('simd_count') <= 0) continue;
    const v = prop('gfx_target_version');
    const gfx = v > 0 ? `gfx${Math.floor(v / 10000)}${Math.floor(v / 100) % 100}${(v % 100).toString(16)}` : '';
    return { gfx, apu: prop('cpu_cores_count') > 0 };
  }
  return null;
}

/**
 * Linux AMD (amdgpu) GPU from sysfs. Strix Halo (Radeon 8060S, gfx1151) is an APU: its BIOS carve-out is
 * mem_info_vram_total and the rest of system RAM is reachable through GTT. The render API is HIP only when
 * the ROCm HIP runtime is installed (what Blender Cycles needs); without it the GPU is reported present
 * but api 'none', so the GPU tiers are HELD instead of promised.
 */
function detectLinuxAmdGpu(fs: SysfsReader): GpuInfo | null {
  for (const card of fs.list('/sys/class/drm').filter((name) => /^card\d+$/.test(name)).sort()) {
    const dev = `/sys/class/drm/${card}/device`;
    if (String(fs.read(`${dev}/vendor`) ?? '').trim().toLowerCase() !== '0x1002') continue;
    const bytes = (name: string) => { const n = Number(String(fs.read(`${dev}/${name}`) ?? '').trim()); return Number.isFinite(n) && n > 0 ? n : 0; };
    const vram = bytes('mem_info_vram_total');
    const gtt = bytes('mem_info_gtt_total');
    if (!vram && !gtt) continue; // not driven by amdgpu
    const kfd = amdKfdNode(fs);
    // No KFD topology: a carve-out under 4 GiB is an APU's (no discrete Radeon worth sizing models on is that small).
    const unified = kfd ? kfd.apu : vram < 4 * GIB;
    const hip = fs.exists('/dev/kfd') && ['/opt/rocm/lib', '/usr/lib/x86_64-linux-gnu'].some((dir) => fs.list(dir).some((file) => file.startsWith('libamdhip64.so')));
    const name = `AMD Radeon${kfd?.gfx ? ` ${kfd.gfx}` : ''}${unified ? ' (integrated)' : ''}`;
    return { present: true, vendor: 'AMD', name, api: hip ? 'hip' : 'none', vramGB: Math.round((vram / GIB) * 10) / 10, unified };
  }
  return null;
}

function detectGpu(platform: string, run: CommandRunner, sysfs: SysfsReader = realSysfs): GpuInfo {
  const none: GpuInfo = { present: false, vendor: 'none', name: 'none', api: 'none', vramGB: null, unified: false };
  if (platform === 'darwin') {
    const out = run('system_profiler', ['SPDisplaysDataType', '-json']);
    if (!out) return none;
    try {
      const data = JSON.parse(out) as { SPDisplaysDataType?: Array<Record<string, unknown>> };
      const gpu = data.SPDisplaysDataType?.[0];
      if (!gpu) return none;
      const name = String(gpu._name ?? 'GPU');
      const metal = gpu.spdisplays_mtlgpufamilysupport != null;
      const appleSilicon = /apple\s+m\d/i.test(name);
      return { present: true, vendor: appleSilicon ? 'Apple' : name.split(' ')[0], name, api: metal ? 'metal' : 'none', vramGB: appleSilicon ? null : null, unified: appleSilicon };
    } catch {
      return none;
    }
  }
  // Linux / Windows: prefer nvidia-smi (CUDA/OptiX). ROCm/others left for the concrete adapter.
  const smi = run('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  if (smi) {
    const line = smi.split('\n').map((l) => l.trim()).find(Boolean);
    if (line) {
      const [name, memMib] = line.split(',').map((s) => s.trim());
      const vramGB = Number.isFinite(Number(memMib)) ? Math.round((Number(memMib) / 1024) * 10) / 10 : null;
      return { present: true, vendor: 'NVIDIA', name: name || 'NVIDIA GPU', api: 'cuda', vramGB, unified: false };
    }
  }
  if (platform === 'linux') return detectLinuxAmdGpu(sysfs) ?? none;
  return none;
}

/** Probe the real machine's render capability. Fully injectable for tests; runs today and never lies.
 *  A caller that injects `run` gets a hermetic probe (no real sysfs) unless it also injects `sysfs`. */
export function detectRenderCapability(deps: { platform?: string; cpuCores?: number; totalRamBytes?: number; run?: CommandRunner; sysfs?: SysfsReader } = {}): RenderCapability {
  const platform = deps.platform ?? process.platform;
  const cpuCores = deps.cpuCores ?? (os.cpus()?.length ?? 1);
  const totalRamGB = Math.round(((deps.totalRamBytes ?? os.totalmem()) / 1024 ** 3) * 10) / 10;
  const gpu = detectGpu(platform, deps.run ?? defaultRunner, deps.sysfs ?? (deps.run ? emptySysfs : realSysfs));
  // Unified: the GPU draws on system RAM, plus an APU's carve-out (which os.totalmem() does not count).
  const effectiveGpuMemGB = !gpu.present ? 0 : (gpu.unified ? Math.round((totalRamGB + (gpu.vramGB ?? 0)) * 10) / 10 : (gpu.vramGB ?? 0));
  return { platform, cpuCores, totalRamGB, gpu, effectiveGpuMemGB };
}

// ── TIER LADDER ──────────────────────────────────────────────────────────────────────────────────

export type RenderTierId = 'draft-cpu' | 'standard-cpu' | 'photoreal-gpu' | 'cinematic-gpu';
export type RenderQuality = 'draft' | 'standard' | 'photoreal' | 'cinematic';

export interface RenderTier {
  id: RenderTierId;
  label: string;
  quality: RenderQuality;
  engine: 'blender-eevee' | 'blender-cycles';
  device: 'cpu' | 'gpu';
  requiresGpu: boolean;
  /** Minimum effective GPU memory (GB) — dedicated VRAM, or unified RAM. 0 for CPU tiers. */
  minGpuMemGB: number;
  minRamGB: number;
  samples: number;
  maxResolution: [number, number];
  features: string[];
  description: string;
}

/** The quality ladder. CPU tiers run anywhere; GPU tiers need real hardware. Requirements ascend. */
export const RENDER_TIERS: readonly RenderTier[] = [
  {
    id: 'draft-cpu', label: 'Draft (CPU)', quality: 'draft', engine: 'blender-eevee', device: 'cpu',
    requiresGpu: false, minGpuMemGB: 0, minRamGB: 4, samples: 16, maxResolution: [1280, 720],
    features: ['flat-daylight', 'hard-shadow'], description: 'Fast CPU EEVEE preview — the construction-first blockout lane (runs on 8 GB).',
  },
  {
    id: 'standard-cpu', label: 'Standard (CPU)', quality: 'standard', engine: 'blender-eevee', device: 'cpu',
    requiresGpu: false, minGpuMemGB: 0, minRamGB: 8, samples: 64, maxResolution: [1920, 1080],
    features: ['ambient-occlusion', 'soft-shadow', 'screen-space-reflection', 'denoise'], description: 'Presentable CPU stills — today\'s geo_city / asset-placement renders.',
  },
  {
    id: 'photoreal-gpu', label: 'Photoreal (GPU)', quality: 'photoreal', engine: 'blender-cycles', device: 'gpu',
    requiresGpu: true, minGpuMemGB: 12, minRamGB: 16, samples: 512, maxResolution: [3840, 2160],
    features: ['path-tracing', 'global-illumination', 'gpu-denoise', 'subsurface-scattering', 'ray-traced-shadows', 'volumetrics'],
    description: 'Cycles GPU path-tracing at 4K — real photoreal. Needs a discrete/large GPU (≥12 GB).',
  },
  {
    id: 'cinematic-gpu', label: 'Cinematic (GPU)', quality: 'cinematic', engine: 'blender-cycles', device: 'gpu',
    requiresGpu: true, minGpuMemGB: 24, minRamGB: 32, samples: 2048, maxResolution: [7680, 4320],
    features: ['path-tracing', 'global-illumination', 'gpu-denoise', 'subsurface-scattering', 'ray-traced-shadows', 'volumetrics', 'caustics', 'motion-blur', 'high-res-textures'],
    description: 'Cycles GPU at 8K with caustics + motion blur — film-grade. Needs a workstation GPU (≥24 GB).',
  },
];

export function tierById(id: RenderTierId): RenderTier | null { return RENDER_TIERS.find((t) => t.id === id) ?? null; }

export type TierCode = 'RUNNABLE' | 'HARDWARE_HOLD';
export interface TierAssessment {
  tier: RenderTier;
  available: boolean;
  code: TierCode;
  reason: string;
}

/** Assess every tier against a capability — RUNNABLE, or HARDWARE_HOLD with the precise shortfall. */
export function assessTiers(cap: RenderCapability): TierAssessment[] {
  return RENDER_TIERS.map((tier) => {
    if (cap.totalRamGB < tier.minRamGB) {
      return { tier, available: false, code: 'HARDWARE_HOLD', reason: `needs ${tier.minRamGB} GB RAM; this machine has ${cap.totalRamGB} GB.` };
    }
    if (!tier.requiresGpu) {
      return { tier, available: true, code: 'RUNNABLE', reason: `CPU tier — runs on ${cap.cpuCores} cores.` };
    }
    if (!cap.gpu.present || cap.gpu.api === 'none') {
      return { tier, available: false, code: 'HARDWARE_HOLD', reason: 'needs a GPU render device (CUDA/OptiX/Metal/HIP); none detected.' };
    }
    if (cap.effectiveGpuMemGB < tier.minGpuMemGB) {
      const kind = cap.gpu.unified ? `${cap.effectiveGpuMemGB} GB unified` : `${cap.effectiveGpuMemGB} GB VRAM`;
      return { tier, available: false, code: 'HARDWARE_HOLD', reason: `${cap.gpu.name} (${cap.gpu.api}) has ${kind}; the ${tier.label} tier needs ${tier.minGpuMemGB} GB of GPU memory.` };
    }
    return { tier, available: true, code: 'RUNNABLE', reason: `${cap.gpu.name} (${cap.gpu.api}, ${cap.effectiveGpuMemGB} GB) meets the ${tier.label} requirements.` };
  });
}

export interface TierSelection {
  requested: RenderTier;
  selected: TierAssessment;
  /** True when the requested tier was held and a lower runnable tier was chosen instead. */
  downgraded: boolean;
  /** All assessments, so a caller can show the whole ladder + why each is or isn't available. */
  ladder: TierAssessment[];
}

const QUALITY_TO_TIER: Record<RenderQuality, RenderTierId> = {
  draft: 'draft-cpu', standard: 'standard-cpu', photoreal: 'photoreal-gpu', cinematic: 'cinematic-gpu',
};

/**
 * Select the tier to render at for a requested quality. If the requested tier is held and
 * `allowDowngrade` is set, the highest RUNNABLE tier is chosen and `downgraded` is true (the caller MUST
 * label the output as that lower tier — never as the requested photoreal). With `allowDowngrade` false,
 * `selected` is the held assessment (available:false) so the caller fails closed rather than faking it.
 */
export function selectRenderTier(cap: RenderCapability, opts: { quality?: RenderQuality; allowDowngrade?: boolean } = {}): TierSelection {
  const quality = opts.quality ?? 'standard';
  const ladder = assessTiers(cap);
  const requested = tierById(QUALITY_TO_TIER[quality]) as RenderTier;
  const requestedAssessment = ladder.find((a) => a.tier.id === requested.id) as TierAssessment;
  if (requestedAssessment.available) {
    return { requested, selected: requestedAssessment, downgraded: false, ladder };
  }
  if (opts.allowDowngrade) {
    // Highest runnable tier at or below the requested quality.
    const order = RENDER_TIERS.map((t) => t.id);
    const maxIdx = order.indexOf(requested.id);
    const fallback = [...ladder].reverse().find((a) => a.available && order.indexOf(a.tier.id) <= maxIdx);
    if (fallback) return { requested, selected: fallback, downgraded: true, ladder };
  }
  return { requested, selected: requestedAssessment, downgraded: false, ladder };
}

// ── CONCRETE GPU RENDERER PLAN (Blender Cycles) ────────────────────────────────────────────────────

export interface CyclesGpuPlan {
  engine: 'CYCLES';
  /** Cycles compute_device_type for the detected API. */
  device: 'OPTIX' | 'CUDA' | 'METAL' | 'HIP' | 'NONE';
  useGpu: boolean;
  samples: number;
  denoiser: 'OPTIX' | 'OPENIMAGEDENOISE';
  resolution: [number, number];
  features: string[];
  /** A ready-to-run Blender python snippet that enables the GPU device for Cycles (applied when a real
   *  GPU exists). Provided as data now so the concrete renderer is literally wired, not described. */
  cyclesPreferenceSnippet: string;
}

function apiToCyclesDevice(api: RenderApi): CyclesGpuPlan['device'] {
  switch (api) {
    case 'optix': return 'OPTIX';
    case 'cuda': return 'CUDA';
    case 'metal': return 'METAL';
    case 'hip': return 'HIP';
    default: return 'NONE';
  }
}

/** The exact Cycles GPU settings for a tier on a given capability — the first GPU renderer's plan. */
export function blenderCyclesGpuPlan(tier: RenderTier, cap: RenderCapability): CyclesGpuPlan {
  const device = apiToCyclesDevice(cap.gpu.api);
  const denoiser: CyclesGpuPlan['denoiser'] = device === 'OPTIX' ? 'OPTIX' : 'OPENIMAGEDENOISE';
  const snippet = [
    'import bpy',
    "prefs = bpy.context.preferences.addons['cycles'].preferences",
    `prefs.compute_device_type = '${device}'`,
    'prefs.get_devices()',
    'for d in prefs.devices: d.use = (d.type != \"CPU\")',
    "bpy.context.scene.render.engine = 'CYCLES'",
    "bpy.context.scene.cycles.device = 'GPU'",
    `bpy.context.scene.cycles.samples = ${tier.samples}`,
    'bpy.context.scene.cycles.use_denoising = True',
    `bpy.context.scene.cycles.denoiser = '${denoiser}'`,
  ].join('\n');
  return { engine: 'CYCLES', device, useGpu: device !== 'NONE', samples: tier.samples, denoiser, resolution: tier.maxResolution, features: tier.features, cyclesPreferenceSnippet: snippet };
}

// ── RENDERER ADAPTER CONTRACT ──────────────────────────────────────────────────────────────────────

export interface GpuRenderRequest {
  scene: unknown;
  tier: RenderTier;
  width: number;
  height: number;
  outputPath: string;
}
export interface GpuRenderResult {
  ok: boolean;
  tier: RenderTierId;
  outputPath?: string;
  reason?: string;
}

/** The contract a real GPU renderer implements. Register one when hardware exists; the lane calls it for
 *  any GPU tier. Until then, unavailableGpuRenderer is used and fails closed honestly. */
export interface GpuRenderer {
  id: string;
  /** Whether this renderer can serve `tier` on `cap` (e.g. Cycles-OptiX needs an NVIDIA device). */
  supports(tier: RenderTier, cap: RenderCapability): boolean;
  render(req: GpuRenderRequest): Promise<GpuRenderResult>;
}

/** The default renderer for GPU tiers when no real GPU renderer is registered: refuses honestly, never
 *  emits a fake frame. Swapping in a real GpuRenderer is the ONLY change needed when hardware arrives. */
export const unavailableGpuRenderer: GpuRenderer = {
  id: 'unavailable',
  supports() { return false; },
  async render(req: GpuRenderRequest): Promise<GpuRenderResult> {
    return { ok: false, tier: req.tier.id, reason: `HARDWARE_HOLD: no GPU renderer is registered for the ${req.tier.label} tier on this machine. Wire a GpuRenderer when GPU hardware is available; no frame was faked.` };
  },
};

export interface RenderPlan {
  capability: RenderCapability;
  selection: TierSelection;
  /** Present only when the selected tier is a GPU tier — the concrete Cycles plan to run it. */
  gpuPlan: CyclesGpuPlan | null;
  /** Plain-language, honest summary of what would actually render and why. */
  summary: string;
}

/** One call for the media lane: detect (or accept) capability, select a tier for the requested quality,
 *  and describe honestly what would render — CPU tier now, or the exact GPU plan held for real hardware. */
export function planRender(quality: RenderQuality, cap: RenderCapability = detectRenderCapability(), allowDowngrade = false): RenderPlan {
  const selection = selectRenderTier(cap, { quality, allowDowngrade });
  const sel = selection.selected;
  const gpuPlan = sel.tier.requiresGpu ? blenderCyclesGpuPlan(sel.tier, cap) : null;
  let summary: string;
  if (sel.available && !selection.downgraded) {
    summary = `Render at ${sel.tier.label}: ${sel.reason}`;
  } else if (selection.downgraded) {
    summary = `Requested ${selection.requested.label} is held (${selection.ladder.find((a) => a.tier.id === selection.requested.id)?.reason}); rendering at ${sel.tier.label} instead — labelled as ${sel.tier.label}, NOT ${selection.requested.label}.`;
  } else {
    summary = `${selection.requested.label} is HELD: ${sel.reason} No frame will be faked — add the hardware (or allow a labelled downgrade).`;
  }
  return { capability: cap, selection, gpuPlan, summary };
}
