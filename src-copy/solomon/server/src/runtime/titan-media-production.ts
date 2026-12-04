import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { basename, join, resolve } from 'node:path';
import { homedir, totalmem } from 'node:os';
import { classifyMediaWeight, gateMediaWeightForCommercialUse } from './media-weights-licence-gate.js';
import { gatePinnedMediaWeight, gatePinnedMediaWeightSync, loadMediaWeightsManifest, pinnedMediaWeightPreHashRefusal, type MediaWeightsManifest } from './media-weights-manifest.js';
import { renderProceduralImagePng, PROCEDURAL_IMAGE_ENGINE } from './procedural-image.js';
import { HeavySlotCancelledError, HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';
import { paceChild, runningTimeout, runPacedRenderJob } from './paced-heavy-job.js';
// Static imports (one module graph → one governance DB) — vgpu stays lazy INSIDE the render fn, so this
// adds no boot cost. Dynamic-importing these under tsx created a duplicate uninitialised DB instance.
import { applyShaderStack } from './vgpu-shader-render.js';
import { seedBaseShaderAssets } from './shader-asset-seed.js';
import { renderOpenGenImage, classifyModelLane, OPEN_GEN_CONTRACT_SCHEMA_VERSION } from './open-gen/open-gen-adapter.js';
import { resolveSdcppBinary } from './open-gen/sdcpp-raster-lane.js';
import { probeGpu, gpuVramBytes, type GpuProbe } from './gpu-probe.js';
import { pathToFileURL } from 'node:url';
import { openEngineReporter, type EngineReporter } from './engine-pane-reporter.js';
import { publishTitanSceneEvidence, sceneEvidenceFromGlb } from './titan-scene-evidence.js';
import {
  capturedPngStats,
  captureEvidenceScreenshot,
  classifyEvidenceScreenshotProcessFailure,
  evictOldEvidenceScreenshots,
  readPngDimensions,
  resolveEvidenceScreenshotBrowserPath,
  runBrowserCapture,
} from './evidence-screenshot-capture.js';
import { getEvidenceScreenshotsDir, getEvidenceScreenshotWorkDir, getRuntimeRoot } from '../utils/runtime-paths.js';
import { headlessGpuFlags } from './headless-chrome-gpu.js';
import { screenUrl, defaultResolver, screenResolvedAddresses } from './native-web-fetch.js';
import { stopRenderProcess } from './render-process-stop.js';
import { resolveBlenderBin } from './blender-resolver.js';

/**
 * Titan's real media production lane.
 *
 * Titan previously had NO producer at all: every panel was a literal and the
 * runtime advertised `media_export_*` events that nothing emitted. This module
 * now owns verified browser PNG capture plus bounded Blender video/GLB lanes.
 *
 * The refusal list remains part of the contract. Procedural rendering is not
 * semantic image/video generation, authored animation, or audio synthesis;
 * unsupported kinds return no artifact rather than a success-shaped placeholder.
 */

export type TitanMediaKind =
  | 'scene_preview_png'
  | 'cinematic_still_png'
  | 'reference_capture_png'
  | 'video'
  | 'animation_sequence'
  | '3d_model'
  | 'baked_glb'
  | 'rebake'
  | 'generative_image'
  | 'audio_track';

// Kinds the bounded local browser/Blender production lanes can genuinely emit.
//   baked_glb — a Blender Cycles texture bake exported as a binary glTF (the FIRST
//     half of the Blender<->Godot render round-trip).
//   rebake    — a high-resolution (up to 4K) re-bake of an already-assembled .glb
//     (the LATER half, after Godot imports/assembles the scene and re-exports it).
//   generative_image — ALWAYS producible now: a licence-gated, hash-pinned generative render when a
//     permissive weight is pinned and present, otherwise an honestly-labelled procedural-deterministic
//     PNG (provenance.generative=false). It is never a fabricated "generative" result.
export const TITAN_PRODUCIBLE_MEDIA_KINDS = ['scene_preview_png', 'cinematic_still_png', 'reference_capture_png', 'video', '3d_model', 'baked_glb', 'rebake', 'animation_sequence', 'generative_image'] as const;

// ── animation_sequence WAS REFUSED HERE, AND THE REFUSAL WAS STALE ──────────
//
// It read: "No timeline or frame sequencer exists; Titan can render one still
// frame, not an animation." That was true when written and has not been true for
// a while: godot-render-lane.ts drives Godot's Movie Maker mode, renders a fixed
// number of frames on the GPU and muxes them to h264 — proven on this machine at
// 45 frames of 1280x720, ffprobe-verified.
//
// renderWithGodot had ZERO callers outside its own file. The capability was
// built, proven, and never connected to the engine whose job it is. A refusal
// that outlives the gap it describes is worse than no refusal, because it stops
// anyone looking again.
//
// Kinds Titan must refuse. Each names the capability that is actually missing so
// the refusal is diagnostic rather than a bare "no".
// ── generative_image WAS REFUSED HERE, AND THE REFUSAL OUTLIVED ITS GAP ──────
//
// It read: "No governed local synthesis model is proven available." That was
// true when written, but the governed local raster lane now EXISTS and is
// proven: open-gen/sdcpp-raster-lane.ts (stable-diffusion.cpp low-res txt2img →
// lanczos upscale) behind the open-gen-adapter contract, already wired at
// /api/open-gen but never connected to the engine whose job it is. So Titan now
// dispatches generative_image to that lane (produceGenerativeImage below).
//
// SUPERSEDED (build/titan-spine): SD1.5 is OpenRAIL-M and is now EXCLUDED by the
// media-weights policy gate. generative_image defaults to 'flux-local'
// (FLUX.1-schnell, Apache-2.0), goes through the licence gate AND the hash-pinned
// weights manifest before any render, and — when no pinned permissive weight is
// present (the default 8GB box) — produces an honestly-labelled
// 'procedural-deterministic' PNG (provenance.generative=false), never a claimed
// generative output. Weights are NEVER downloaded by this runtime.
//
// Kinds Titan must refuse. Each names the capability that is actually missing so
// the refusal is diagnostic rather than a bare "no".
export const TITAN_UNSUPPORTED_MEDIA_KINDS: Readonly<Record<string, string>> = Object.freeze({
  audio_track: 'No audio synthesis or encoding lane exists in this runtime.',
});

export type TitanMediaProductionStatus =
  | 'PRODUCED'
  | 'FAILED'
  | 'UNSUPPORTED_MEDIA_KIND'
  | 'RENDERER_UNAVAILABLE';

export interface TitanMediaArtifact {
  artifactPath: string;
  artifactUrl: string;
  format: 'png' | 'mp4' | 'glb';
  fileSizeBytes: number;
  sha256: string;
  pixelWidth: number;
  pixelHeight: number;
  producedAt: string;
  renderEngine: string;
  frameCount?: number;
  objectCount?: number;
  networkUsed?: false;
}

export interface TitanMediaQualityReport {
  tier: 'UNAVAILABLE' | 'PROCEDURAL_PREVIEW' | 'PRODUCTION_CANDIDATE';
  productionReady: boolean;
  verifiedNow: string[];
  flagshipRequirements: string[];
}

export interface TitanMediaProductionResult {
  mediaKind: string;
  productionStatus: TitanMediaProductionStatus;
  artifact: TitanMediaArtifact | null;
  failureReason?: string;
  producibleMediaKinds: readonly string[];
  unsupportedMediaKinds: readonly string[];
  // Titan states plainly that a produced still is not a finished work, so a
  // rendered frame is never mistaken for a shipped game or film asset.
  truthBoundary: string;
  qualityReport: TitanMediaQualityReport;
  /** Present only when shaderPost ran: which vetted effects composited, which were skipped (pass budget /
   *  post-mode / unknown), and the tier. A CONFIG_HOLD reason here means vgpu was absent and the still is
   *  returned UNGRADED — never a faked grade. */
  shaderPost?: { applied: string[]; skipped: Array<{ id: string; reason: string }>; tier: string; reason?: string };
  /** generative_image only: whether a generative model actually produced the pixels. A procedural
   *  fallback is always generative:false with the reason the generative lane was not used. */
  provenance?: { generative: boolean; engine: string; model: string | null; weightGate: string; disclosure: string };
  /** GLB kinds only: the produced file lifted into a scene and published on the Evidence Square as an
   *  interactive Babylon pane (titan-scene-evidence.ts), or why it was not. Summary only — the geometry rides
   *  the pane frame, not this result. */
  sceneEvidence?:
    | { published: true; paneId: string; sceneSha: string; prims: number; inlineMeshes: number; proxyMeshes: number; skipped: string[] }
    | { published: false; reason: string };
  /** What the Blender worker itself reported it did (engine, device, samples, compositor, look; the poster preset's
   *  hero/font/HDRI/lights). Present only when the worker printed it — evidence of what ran, not what was asked. */
  workerReport?: { render?: Record<string, unknown>; poster?: Record<string, unknown> };
}

export interface TitanSceneSpec {
  title?: unknown;
  logline?: unknown;
  beats?: unknown;
  objects?: unknown;
  preset?: unknown;
  revision?: unknown;
  trajectory?: unknown;
  shots?: unknown;
  cape?: unknown;
  city?: unknown;
  productionManifestPath?: unknown;
  productionManifestSha256?: unknown;
}

export interface TitanMediaProductionRequest {
  mediaKind: unknown;
  scene?: TitanSceneSpec;
  sourceUrl?: unknown;
  tenantId?: unknown;
  proofId?: unknown;
  width?: unknown;
  height?: unknown;
  timeoutMs?: unknown;
  browserPath?: string | null;
  frames?: unknown;
  report?: EngineReporter;
  /** Shared cockpit interruption signal. A voice pause/revision/stop terminates
   * the active Blender process; the orchestrator keeps the manifest and resumes
   * from the next governed checkpoint. */
  signal?: AbortSignal;
  /** Optional, OFF BY DEFAULT: layer vetted shader effects over a produced still (cinematic_still_png
   *  only). effects = shader-asset ids composed in order; quality picks the never-hold tier. Absent ⇒ no
   *  shader pass runs (zero cost). vgpu absent ⇒ the still is returned ungraded (honest CONFIG_HOLD). */
  shaderPost?: { effects: Array<string | { id: string; params?: Record<string, number> }>; quality?: 'preview' | 'standard' | 'realtime' | 'cinematic' };
  // Round-trip bake controls (baked_glb / rebake).
  /** For `rebake`: the assembled .glb (e.g. exported by Godot) to re-bake onto. */
  inputGlbPath?: string;
  /** 'DIFFUSE' (deterministic color, default) or 'COMBINED' (full lighting bake). */
  bakeType?: 'DIFFUSE' | 'COMBINED';
  /** Texture bake resolution in px (capped by the worker at 4096). */
  bakeResolution?: number;
  /** Cycles bake samples (capped by the worker at 256). */
  bakeSamples?: number;
}

const DEFAULT_SCENE_WIDTH = 1280;
const DEFAULT_SCENE_HEIGHT = 720;
const MAX_ARTIFACT_BYTES = 96 * 1024 * 1024;
const TRUTH_BOUNDARY = 'Artifacts are locally rendered, verified outputs. Procedural video and GLB production is not semantic generative-media capability, a finished game, or a manufacturing proof.';

function mediaQualityReport(mediaKind: string, artifact: TitanMediaArtifact | null): TitanMediaQualityReport {
  if (!artifact) {
    return {
      tier: 'UNAVAILABLE', productionReady: false, verifiedNow: [],
      flagshipRequirements: ['a qualified local renderer', 'a verified artifact', 'objective media-quality acceptance checks'],
    };
  }
  const isGlb = mediaKind === '3d_model' || mediaKind === 'baked_glb' || mediaKind === 'rebake';
  const verifiedNow = ['artifact bytes and container', 'cryptographic digest', 'local renderer provenance', 'no worker network use'];
  if (artifact.pixelWidth > 0 && artifact.pixelHeight > 0) verifiedNow.push('output dimensions');
  if (mediaKind === 'video') verifiedNow.push('frame count and ffprobe validation');
  if (isGlb) verifiedNow.push('binary glTF container and object count');
  if (mediaKind === 'baked_glb' || mediaKind === 'rebake') verifiedNow.push('Cycles bake exported into the glTF');
  return {
    tier: 'PROCEDURAL_PREVIEW', productionReady: false, verifiedNow,
    flagshipRequirements: isGlb
      ? ['authored or governed generated production assets', 'UV/PBR material validation', 'topology and LOD budgets', 'rigging/animation where applicable', 'engine re-import and frame-budget proof', 'human art-direction approval']
      : ['semantic shot generation or authored footage', 'temporal consistency', 'cinematic composition and color approval', 'audio/editing/mastering pipeline', 'perceptual quality evaluation', 'human art-direction approval'],
  };
}

// Blender is found by THE shared resolver (blender-resolver.ts: override, macOS + Linux install locations, then
// PATH), the same one asset authoring and the sovereign worker use, so no lane reports Blender missing while
// another runs it.

const FFPROBE_CANDIDATES = ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe'];

// Resolve ffprobe the same way as Blender rather than hard-coding a Homebrew path,
// so video verification works on Intel Macs / Linux / custom installs (or fails
// with an honest reason) instead of a spurious ENOENT.
function resolveFfprobe(): string | null {
  const override = String(process.env.SOLOMON_FFPROBE_BIN ?? '').trim();
  return [override, ...FFPROBE_CANDIDATES].find((candidate) => candidate && existsSync(candidate)) ?? null;
}

export function resolveBlenderWorker(): string | null {
  const runtimeRoot = getRuntimeRoot();
  const candidates = [
    String(process.env.SOLOMON_TITAN_BLENDER_WORKER ?? '').trim(),
    join(runtimeRoot, 'server', 'voice-sidecar', 'blender_titan_worker.py'),
    join(runtimeRoot, 'voice-sidecar', 'blender_titan_worker.py'),
    join(runtimeRoot, 'server', 'blender_titan_worker.py'),
    // The runtime root owns mutable data and is deliberately replaced by
    // isolated proof roots. The bounded Blender worker is an immutable program
    // asset, so source runs must also resolve it from the checkout cwd.
    resolve(process.cwd(), 'server', 'voice-sidecar', 'blender_titan_worker.py'),
    resolve(process.cwd(), 'voice-sidecar', 'blender_titan_worker.py'),
  ];
  return candidates.find((candidate) => candidate && existsSync(candidate)) ?? null;
}

// ── ComfyUI generative-media seam ────────────────────────────────────────────
// The comfyui capability WAS a hardcoded CONFIG_HOLD literal that ignored reality —
// it would report unavailable even with ComfyUI fully installed and running. It is
// now COMPUTED, mirroring the blender pattern: the model set is checked on disk,
// licence-gated (a non-commercial or unverified weight fails closed), and endpoint
// liveness + a verified generation are confirmed at produce time before the
// generative_image kind is enabled. "Files present" is never mistaken for "proven".

const COMFY_WEIGHT_EXT = /\.(?:gguf|safetensors|sft|ckpt|pt)$/i;

function comfyListWeights(dir: string): string[] {
  if (!existsSync(dir)) return [];
  try { return readdirSync(dir).filter((f) => COMFY_WEIGHT_EXT.test(f)); } catch { return []; }
}

export function resolveComfyUiModelsDir(): string | null {
  const override = String(process.env.SOLOMON_COMFYUI_MODELS_DIR ?? '').trim();
  const candidates = [override, join(homedir(), 'ComfyUI', 'models'), join(homedir(), 'Projects', 'ComfyUI', 'models')];
  return candidates.find((c) => c && existsSync(c)) ?? null;
}

export interface ComfyUiWeightSet {
  installed: boolean;
  diffusionModel: string | null;
  textEncoder: string | null;
  vae: string | null;
  missing: string[];
}

export function resolveComfyUiWeights(modelsDir: string): ComfyUiWeightSet {
  const diffusionModel = [...comfyListWeights(join(modelsDir, 'unet')), ...comfyListWeights(join(modelsDir, 'diffusion_models'))][0] ?? null;
  const textEncoder = [...comfyListWeights(join(modelsDir, 'clip')), ...comfyListWeights(join(modelsDir, 'text_encoders'))][0] ?? null;
  const vae = comfyListWeights(join(modelsDir, 'vae'))[0] ?? null;
  const missing: string[] = [];
  if (!diffusionModel) missing.push('a diffusion model in models/unet (or models/diffusion_models)');
  if (!textEncoder) missing.push('a text encoder in models/clip (or models/text_encoders)');
  if (!vae) missing.push('a VAE in models/vae');
  return { installed: missing.length === 0, diffusionModel, textEncoder, vae, missing };
}

export type ComfyUiSeamState = 'CONFIG_HOLD' | 'WEIGHTS_READY_PENDING_QUALIFICATION';

export interface ComfyUiCapability {
  state: ComfyUiSeamState;
  endpoint: string;
  reason: string;
  modelsDir: string | null;
  diffusionModel: string | null;
  licence: string | null;
}

export function resolveComfyUiCapability(opts: { manifest?: MediaWeightsManifest } = {}): ComfyUiCapability {
  const endpoint = String(process.env.SOLOMON_COMFYUI_ENDPOINT ?? '').trim() || 'http://127.0.0.1:8188';
  const modelsDir = resolveComfyUiModelsDir();
  if (!modelsDir) {
    return { state: 'CONFIG_HOLD', endpoint, modelsDir: null, diffusionModel: null, licence: null,
      reason: 'ComfyUI is not installed (no models directory found — set SOLOMON_COMFYUI_MODELS_DIR or install into ~/ComfyUI).' };
  }
  const weights = resolveComfyUiWeights(modelsDir);
  if (!weights.installed) {
    return { state: 'CONFIG_HOLD', endpoint, modelsDir, diffusionModel: weights.diffusionModel, licence: null,
      reason: `ComfyUI is present but the model set is incomplete — missing ${weights.missing.join('; ')}. The folders still hold only ComfyUI's placeholders.` };
  }
  // Licence-gate the diffusion model: a non-commercial or unverified weight fails closed here, so the
  // seam never advertises a model the operator could not legally sell the output from.
  const verdict = classifyMediaWeight({ id: weights.diffusionModel!, name: weights.diffusionModel!, licence: '' });
  if (!verdict.commercialUsable) {
    return { state: 'CONFIG_HOLD', endpoint, modelsDir, diffusionModel: weights.diffusionModel, licence: verdict.class,
      reason: `Installed diffusion model refused by the media-weights licence gate: ${verdict.reason}` };
  }
  // A NAME is not provenance. The file must also be a pinned manifest entry whose streamed sha256 matches
  // the reviewed artefact (media-weights-manifest.ts) — a renamed FLUX-dev cannot pass as schnell, and a
  // seed entry still at PENDING_PIN holds the seam until an operator pins it.
  const diffusionPath = ['unet', 'diffusion_models'].map((d) => join(modelsDir, d, weights.diffusionModel!)).find((p) => existsSync(p)) ?? join(modelsDir, 'unet', weights.diffusionModel!);
  const pinned = gatePinnedMediaWeightSync(diffusionPath, { manifest: opts.manifest ?? loadMediaWeightsManifest().manifest });
  if (!pinned.allowed) {
    return { state: 'CONFIG_HOLD', endpoint, modelsDir, diffusionModel: weights.diffusionModel, licence: pinned.licence?.class ?? verdict.class,
      reason: `Installed diffusion model held by the hash-pinned media-weights manifest (${pinned.stage}): ${pinned.reason}` };
  }
  return { state: 'WEIGHTS_READY_PENDING_QUALIFICATION', endpoint, modelsDir, diffusionModel: weights.diffusionModel, licence: pinned.licence?.class ?? verdict.class,
    reason: `Model set installed (${weights.diffusionModel}), sha256-pinned and licence-clear (${pinned.licence?.class ?? verdict.class}). Endpoint liveness and a verified generation are confirmed at produce time before generative_image is enabled.` };
}

export interface ComfyUiRuntimeInfo {
  reachable: boolean;
  detail: string;
  /** Generation-relevant memory of the box ComfyUI runs on (bytes; 0 when unknown). */
  vramBytes: number;
  ramBytes: number;
  device: string | null;
}

/**
 * Pure parser for ComfyUI's /system_stats payload. Reads the generation-relevant memory — the first
 * device's vram_total (unified memory on Apple MPS, GPU VRAM on CUDA) — falling back to system RAM.
 * Kept pure so the tier logic is deterministically testable without a live ComfyUI.
 */
export function parseComfyUiMemory(stats: unknown): { vramBytes: number; ramBytes: number; device: string | null } {
  const s = (stats && typeof stats === 'object') ? stats as Record<string, unknown> : {};
  const system = (s.system && typeof s.system === 'object') ? s.system as Record<string, unknown> : {};
  const devices = Array.isArray(s.devices) ? s.devices as Array<Record<string, unknown>> : [];
  const dev0 = devices[0] ?? {};
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
  const vramBytes = num(dev0.vram_total) || num(dev0.torch_vram_total);
  const ramBytes = num(system.ram_total);
  const device = typeof dev0.name === 'string' ? dev0.name : (typeof dev0.type === 'string' ? dev0.type : null);
  return { vramBytes, ramBytes, device };
}

/**
 * Live liveness probe of the ComfyUI runtime. 127.0.0.1 is a local target (exempt from outbound
 * internet governance); a remote SOLOMON_COMFYUI_ENDPOINT works identically. Returns the box's memory
 * so the media tier auto-scales to whatever machine ComfyUI is actually running on.
 */
export async function probeComfyUiRuntime(endpoint = 'http://127.0.0.1:8188', timeoutMs = 2500): Promise<ComfyUiRuntimeInfo> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${endpoint.replace(/\/+$/, '')}/system_stats`, { signal: controller.signal });
    if (!res.ok) return { reachable: false, detail: `ComfyUI returned HTTP ${res.status}.`, vramBytes: 0, ramBytes: 0, device: null };
    const mem = parseComfyUiMemory(await res.json().catch(() => ({})));
    return { reachable: true, detail: `ComfyUI up${mem.device ? ` on ${mem.device}` : ''}.`, ...mem };
  } catch (error) {
    return { reachable: false, detail: `ComfyUI is not reachable at ${endpoint} (${error instanceof Error ? error.message : 'no response'}).`, vramBytes: 0, ramBytes: 0, device: null };
  } finally {
    clearTimeout(timer);
  }
}

// Auto-scaling media tier: given the memory of the box ComfyUI actually runs on, pick the best
// commercial-safe tier. This is what makes the SAME Solomon config scale up when pointed at a bigger
// box — a 24GB+ machine unlocks HIGH/video with no code change; an 8GB box is honestly capped.
export type MediaModelTier = 'INSUFFICIENT' | 'MINIMAL' | 'STANDARD' | 'HIGH' | 'VIDEO_CAPABLE';

export interface MediaTierResolution {
  tier: MediaModelTier;
  memBytes: number;
  imageModel: string;
  videoCapable: boolean;
  note: string;
}

export function resolveMediaModelTier(memBytes: number): MediaTierResolution {
  const gb = memBytes / (1024 ** 3);
  const g = () => (Number.isFinite(gb) ? gb.toFixed(0) : '0');
  if (gb < 8) return { tier: 'INSUFFICIENT', memBytes, imageModel: 'none', videoCapable: false, note: `${g()}GB is below the floor for local FLUX — run ComfyUI on a bigger box and set SOLOMON_COMFYUI_ENDPOINT.` };
  if (gb < 12) return { tier: 'MINIMAL', memBytes, imageModel: 'FLUX.2-klein-4B (Q4 GGUF)', videoCapable: false, note: `${g()}GB: images only, marginal/slow — smallest Q4 klein.` };
  if (gb < 20) return { tier: 'STANDARD', memBytes, imageModel: 'FLUX.2-klein-4B/9B (fp8) or FLUX.1-schnell (fp8)', videoCapable: false, note: `${g()}GB: solid local images.` };
  if (gb < 32) return { tier: 'HIGH', memBytes, imageModel: 'FLUX.1-schnell (full) / FLUX.2-klein-9B (bf16)', videoCapable: false, note: `${g()}GB: fast, high-quality images; video still tight.` };
  return { tier: 'VIDEO_CAPABLE', memBytes, imageModel: 'FLUX.1-schnell / FLUX.2-klein-9B', videoCapable: true, note: `${g()}GB: images + commercial-safe video (Wan/Mochi/CogVideoX-2B).` };
}

/** Async: probe the ComfyUI box and resolve the auto-scaled tier it can actually run. */
export async function resolveComfyUiMediaTier(endpoint = 'http://127.0.0.1:8188'): Promise<{ reachable: boolean; detail: string } & Partial<MediaTierResolution>> {
  const info = await probeComfyUiRuntime(endpoint);
  if (!info.reachable) return { reachable: false, detail: info.detail };
  return { reachable: true, detail: info.detail, ...resolveMediaModelTier(info.vramBytes || info.ramBytes) };
}

/**
 * Resolve the local media tier from the REAL GPU probe (nvidia-smi / Apple Metal / NONE)
 * instead of a platform guess. A discrete CUDA GPU's VRAM sizes the tier directly; Apple
 * Silicon sizes against its unified memory; a no-GPU host falls back to system RAM so the
 * tier is honestly capped (typically INSUFFICIENT/MINIMAL). This is what lets a real GPU
 * box unlock the HIGH / VIDEO_CAPABLE tiers with no config change.
 */
export function resolveLocalMediaTierFromGpu(
  probe: GpuProbe = probeGpu(),
  systemMemBytes: number = totalmem(),
): { probe: GpuProbe } & MediaTierResolution {
  // For CUDA the GPU's own VRAM is the binding constraint; for Apple MPS the unified
  // memory (reported as gpuMemoryGb) is; for NONE we size against system RAM honestly.
  const sizingBytes = probe.gpuKind === 'NONE' ? systemMemBytes : gpuVramBytes(probe);
  return { probe, ...resolveMediaModelTier(sizingBytes) };
}

export function titanOpenSourceCapabilityReport() {
  const blender = resolveBlenderBin();
  const worker = resolveBlenderWorker();
  const comfy = resolveComfyUiCapability();
  return {
    blender: { state: blender && worker ? 'AVAILABLE' : 'CONFIG_HOLD', executable: blender, worker, licenseBoundary: 'Blender is invoked as an isolated external process.' },
    comfyui: { state: comfy.state, endpoint: comfy.endpoint, reason: comfy.reason, modelsDir: comfy.modelsDir, diffusionModel: comfy.diffusionModel, licence: comfy.licence },
  };
}

function refusal(mediaKind: string, status: TitanMediaProductionStatus, failureReason: string): TitanMediaProductionResult {
  return {
    mediaKind,
    productionStatus: status,
    artifact: null,
    failureReason,
    producibleMediaKinds: TITAN_PRODUCIBLE_MEDIA_KINDS,
    unsupportedMediaKinds: Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS),
    truthBoundary: TRUTH_BOUNDARY,
    qualityReport: mediaQualityReport(mediaKind, null),
  };
}

function escapeHtml(input: string): string {
  const replacements: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return input.replace(/[&<>"']/g, (char) => replacements[char]);
}

function coerceText(value: unknown, fallback: string, maxLength: number): string {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  return (text || fallback).slice(0, maxLength);
}

function artifactUrlFor(filePath: string): string {
  // Reuse the already-mounted /evidence-screenshots static route rather than
  // adding a second artifact-serving path with its own access rules.
  return `/evidence-screenshots/${encodeURIComponent(basename(filePath))}`;
}

/**
 * Verify a file the renderer claims to have written, and build the artifact
 * record from the file itself.
 *
 * Every published field — size, hash, dimensions — is derived here, after the
 * fact, from bytes read off disk. Nothing is carried over from the request.
 */
function verifyProducedPng(filePath: string, renderEngine: string): TitanMediaArtifact | { failureReason: string } {
  const stats = capturedPngStats(filePath, MAX_ARTIFACT_BYTES);
  if (!stats) return { failureReason: 'renderer produced no file' };
  if ('reason' in stats) return { failureReason: `produced file rejected: ${stats.reason}` };

  const bytes = readFileSync(filePath);
  const dimensions = readPngDimensions(bytes);
  if (!dimensions) return { failureReason: 'produced file is not a readable PNG' };

  return {
    artifactPath: resolve(filePath),
    artifactUrl: artifactUrlFor(filePath),
    format: 'png',
    fileSizeBytes: stats.size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    pixelWidth: dimensions.width,
    pixelHeight: dimensions.height,
    producedAt: new Date().toISOString(),
    renderEngine,
  };
}

function composeSceneDocument(scene: TitanSceneSpec, width: number, height: number): string {
  const title = coerceText(scene.title, 'Untitled Titan scene', 160);
  const logline = coerceText(scene.logline, 'No logline supplied for this scene.', 400);
  const beats = (Array.isArray(scene.beats) ? scene.beats : [])
    .slice(0, 8)
    .map((beat) => coerceText(beat, '', 200))
    .filter(Boolean);

  // Every interpolated value is escaped and the document loads no external
  // resources, so rendering it cannot reach the network or the filesystem.
  const beatMarkup = beats.length
    ? beats.map((beat, index) => `<li><span>${String(index + 1).padStart(2, '0')}</span>${escapeHtml(beat)}</li>`).join('')
    : '<li class="empty">No beats supplied — this preview shows the scene header only.</li>';

  return `<!doctype html>
<html><head><meta charset="utf-8"><style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { width:${width}px; height:${height}px; background:linear-gradient(160deg,#04101b,#0a2136 60%,#071726);
    color:#d8f4ff; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif; padding:64px; display:flex; flex-direction:column; }
  .kicker { font-size:15px; letter-spacing:.32em; text-transform:uppercase; color:#4bb8d8; margin-bottom:20px; }
  h1 { font-size:56px; line-height:1.08; font-weight:650; margin-bottom:20px; }
  .logline { font-size:22px; line-height:1.5; color:#8fbcd4; max-width:62ch; margin-bottom:40px; }
  ol { list-style:none; display:flex; flex-direction:column; gap:14px; }
  li { font-size:20px; line-height:1.4; display:flex; gap:18px; align-items:baseline; }
  li span { font-size:14px; color:#4bb8d8; font-variant-numeric:tabular-nums; }
  li.empty { color:#5f8298; font-style:italic; }
  footer { margin-top:auto; font-size:14px; color:#5f8298; border-top:1px solid rgba(75,184,216,.24); padding-top:18px; }
</style></head><body>
  <div class="kicker">Titan scene preview</div>
  <h1>${escapeHtml(title)}</h1>
  <p class="logline">${escapeHtml(logline)}</p>
  <ol>${beatMarkup}</ol>
  <footer>${escapeHtml(TRUTH_BOUNDARY)}</footer>
</body></html>`;
}

async function produceScenePreview(request: TitanMediaProductionRequest): Promise<TitanMediaProductionResult> {
  const browserPath = resolveEvidenceScreenshotBrowserPath(request.browserPath);
  if (!browserPath) {
    return refusal('scene_preview_png', 'RENDERER_UNAVAILABLE', 'No local Chromium/Chrome/Edge binary was found; Titan cannot rasterize a frame on this machine.');
  }

  const width = Math.max(640, Math.min(Number(request.width) || DEFAULT_SCENE_WIDTH, 1920));
  const height = Math.max(360, Math.min(Number(request.height) || DEFAULT_SCENE_HEIGHT, 1920));
  // Keep the interactive default bounded at eight seconds, but allow explicit
  // proof/worker callers enough headroom for a cold Chromium start while the
  // aggregate suite is also exercising Blender and Godot. The artifact bytes,
  // not elapsed time or the browser exit code, remain the success criterion.
  const timeoutMs = Math.max(1000, Math.min(Number(request.timeoutMs) || 8000, 30_000));

  const workDir = getEvidenceScreenshotWorkDir();
  mkdirSync(workDir, { recursive: true });
  const runId = createHash('sha1').update(`${String(request.proofId ?? '')}|${JSON.stringify(request.scene ?? {})}|${Date.now()}`).digest('hex').slice(0, 16);
  const documentPath = join(workDir, `titan-scene-${runId}.html`);
  const profileDir = join(workDir, `titan-profile-${runId}`);
  const filePath = join(getEvidenceScreenshotsDir(), `titan-scene-${runId}.png`);
  mkdirSync(getEvidenceScreenshotsDir(), { recursive: true });
  mkdirSync(profileDir, { recursive: true });
  writeFileSync(documentPath, composeSceneDocument(request.scene ?? {}, width, height), 'utf8');
  rmSync(filePath, { force: true });

  // --allow-file-access-from-files is deliberately NOT passed: the composed
  // document stays on an isolated origin and cannot read sibling files.
  const args = [
    '--headless=new',
    // GPU deliberately NOT disabled — see headless-chrome-gpu.ts. The flag does
    // not pick a slower renderer, it removes WebGL2 entirely.
    ...headlessGpuFlags().flags,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--hide-scrollbars',
    '--mute-audio',
    '--disable-background-networking',
    `--user-data-dir=${profileDir}`,
    `--window-size=${width},${height}`,
    `--screenshot=${filePath}`,
    pathToFileURL(documentPath).toString(),
  ];

  try {
    const result = await runBrowserCapture(browserPath, args, timeoutMs);
    // Headless Chrome routinely writes the screenshot and then hangs, so the
    // exit status is inconclusive on its own. The file on disk is the verdict.
    const verified = verifyProducedPng(filePath, basename(browserPath));
    if ('failureReason' in verified) {
      const processFailure = classifyEvidenceScreenshotProcessFailure(result.timedOut, result.code, result.stderr);
      return refusal('scene_preview_png', 'FAILED', `${verified.failureReason} (renderer: ${processFailure})`);
    }
    return {
      mediaKind: 'scene_preview_png',
      productionStatus: 'PRODUCED',
      artifact: verified,
      producibleMediaKinds: TITAN_PRODUCIBLE_MEDIA_KINDS,
      unsupportedMediaKinds: Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS),
      truthBoundary: TRUTH_BOUNDARY,
      qualityReport: mediaQualityReport('scene_preview_png', verified),
    };
  } finally {
    rmSync(profileDir, { recursive: true, force: true });
    rmSync(documentPath, { force: true });
  }
}

async function produceReferenceCapture(request: TitanMediaProductionRequest): Promise<TitanMediaProductionResult> {
  const sourceUrl = String(request.sourceUrl ?? '').trim();
  if (!sourceUrl) {
    return refusal('reference_capture_png', 'FAILED', 'reference_capture_png requires a sourceUrl to capture.');
  }

  // SSRF guard (audit A3): captureEvidenceScreenshot's own check is string-only, so a
  // public-looking hostname that RESOLVES to a loopback/RFC1918/link-local/metadata address
  // would still steer headless Chrome inward. Resolve DNS and classify every address through
  // the vetted native-web-fetch screen before handing the URL to the browser — the same
  // protection the sibling evidence-capture routes apply. Fail closed.
  const screened = screenUrl(sourceUrl);
  if (!screened.ok) {
    return refusal('reference_capture_png', 'FAILED', `Reference capture blocked: ${screened.reason}`);
  }
  try {
    const resolved = await defaultResolver(screened.url.hostname);
    const verdict = screenResolvedAddresses(screened.url.hostname, resolved);
    if (!verdict.ok) {
      return refusal('reference_capture_png', 'FAILED', `Reference capture blocked: ${verdict.reason}`);
    }
  } catch (error) {
    return refusal('reference_capture_png', 'FAILED', `Reference capture blocked: could not resolve ${screened.url.hostname} (${(error as Error)?.message ?? 'dns error'}).`);
  }

  // Delegate to the guarded evidence capture so reference frames inherit the
  // full URL-safety stack instead of getting a second, weaker path to the browser.
  const metadata = await captureEvidenceScreenshot(sourceUrl, {
    tenantId: String(request.tenantId ?? 'titan-media'),
    proofId: String(request.proofId ?? 'titan-reference-capture'),
    browserPath: request.browserPath,
  });

  if (metadata.screenshotStatus !== 'CAPTURED' || !metadata.screenshotPath) {
    const status: TitanMediaProductionStatus = metadata.screenshotStatus === 'UNSUPPORTED' ? 'RENDERER_UNAVAILABLE' : 'FAILED';
    return refusal('reference_capture_png', status, `Reference capture did not produce a frame: ${metadata.screenshotFailureReason ?? 'unknown'}`);
  }

  // Re-verify on disk rather than trusting the upstream status field.
  const verified = verifyProducedPng(metadata.screenshotPath, metadata.screenshotCaptureEngine ?? 'headless browser');
  if ('failureReason' in verified) {
    return refusal('reference_capture_png', 'FAILED', verified.failureReason);
  }

  return {
    mediaKind: 'reference_capture_png',
    productionStatus: 'PRODUCED',
    artifact: verified,
    producibleMediaKinds: TITAN_PRODUCIBLE_MEDIA_KINDS,
    unsupportedMediaKinds: Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS),
    truthBoundary: TRUTH_BOUNDARY,
    qualityReport: mediaQualityReport('reference_capture_png', verified),
  };
}

interface BlenderWorkerResult {
  ok: boolean;
  output?: string;
  objectCount?: number;
  width?: number;
  height?: number;
  frames?: number;
  networkUsed?: boolean;
  error?: string;
  render?: Record<string, unknown>;
  poster?: Record<string, unknown>;
}

function runBlender(args: string[], timeoutMs: number, signal?: AbortSignal): Promise<{ code: number | null; timedOut: boolean; stdout: string; stderr: string }> {
  const blender = resolveBlenderBin();
  if (!blender) return Promise.resolve({ code: null, timedOut: false, stdout: '', stderr: 'BLENDER_NOT_AVAILABLE' });
  return new Promise((resolveRun) => {
    const child = spawn(blender, args, {
      detached: process.platform !== 'win32',
      cwd: getEvidenceScreenshotWorkDir(),
      env: {
        PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
        TMPDIR: process.env.TMPDIR ?? '/tmp',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (chunk) => { if (stdout.length < 1_000_000) stdout += String(chunk); });
    child.stderr.on('data', (chunk) => { if (stderr.length < 1_000_000) stderr += String(chunk); });
    const abort = (): void => stopRenderProcess(child);
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once:true });
    const finish = (result: { code: number | null; timedOut: boolean; stdout: string; stderr: string }): void => {
      timer.clear();
      signal?.removeEventListener('abort', abort);
      resolveRun(result);
    };
    // Detached, so inside a paced render Blender's whole group is paced; the deadline counts running time only.
    paceChild(child, { group: true });
    const timer = runningTimeout(child, timeoutMs, () => { timedOut = true; stopRenderProcess(child); });
    child.once('error', (error) => finish({ code: null, timedOut, stdout, stderr: `${stderr}\n${error.message}` }));
    child.once('close', (code) => finish({ code, timedOut, stdout, stderr:signal?.aborted ? `${stderr}\nLIVE_TASK_INTERRUPTED` : stderr }));
  });
}

function parseBlenderWorkerResult(stdout: string): BlenderWorkerResult | null {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).reverse();
  for (const line of lines) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line) as BlenderWorkerResult;
      if (typeof parsed.ok === 'boolean') return parsed;
    } catch { /* Blender writes unrelated progress lines; keep looking. */ }
  }
  return null;
}

type BlenderArtifactKind = 'cinematic_still_png' | 'video' | '3d_model' | 'baked_glb' | 'rebake';

function verifyBlenderArtifact(filePath: string, kind: BlenderArtifactKind, workerResult: BlenderWorkerResult): TitanMediaArtifact | { failureReason: string } {
  if (kind === 'cinematic_still_png') {
    const verified = verifyProducedPng(filePath, 'Blender 5 bounded procedural worker');
    if ('failureReason' in verified) return verified;
    return {
      ...verified,
      objectCount: Number(workerResult.objectCount) || 0,
      networkUsed: false,
    };
  }
  const isGlb = kind === '3d_model' || kind === 'baked_glb' || kind === 'rebake';
  if (!existsSync(filePath)) return { failureReason: 'Blender reported success but produced no artifact.' };
  const stats = statSync(filePath);
  if (!stats.isFile() || stats.size <= 0 || stats.size > MAX_ARTIFACT_BYTES) return { failureReason: `Blender artifact size rejected (${stats.size} bytes).` };
  const bytes = readFileSync(filePath);
  const hasExpectedMagic = isGlb
    ? bytes.subarray(0, 4).toString('ascii') === 'glTF'
    : bytes.length > 12 && bytes.subarray(4, 8).toString('ascii') === 'ftyp';
  if (!hasExpectedMagic) return { failureReason: `Blender artifact is not a valid ${kind === 'video' ? 'MP4' : 'binary glTF'} container.` };

  let width = Number(workerResult.width) || 0;
  let height = Number(workerResult.height) || 0;
  let frames = Number(workerResult.frames) || 0;
  if (kind === 'video') {
    const ffprobe = resolveFfprobe();
    if (!ffprobe) return { failureReason: 'ffprobe not found (install ffmpeg or set SOLOMON_FFPROBE_BIN); cannot verify Blender video.' };
    const probe = spawnSync(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,nb_frames', '-of', 'json', filePath], { encoding: 'utf8', timeout: 10_000 });
    if (probe.status !== 0) return { failureReason: `ffprobe rejected Blender video: ${String(probe.stderr).slice(0, 300)}` };
    try {
      const stream = JSON.parse(String(probe.stdout)).streams?.[0] ?? {};
      width = Number(stream.width) || width;
      height = Number(stream.height) || height;
      frames = Number(stream.nb_frames) || frames;
    } catch { return { failureReason: 'ffprobe returned unreadable video metadata.' }; }
    if (!width || !height || !frames) return { failureReason: 'Blender video is missing verified dimensions or frames.' };
  }

  return {
    artifactPath: resolve(filePath),
    artifactUrl: artifactUrlFor(filePath),
    format: kind === 'video' ? 'mp4' : 'glb',
    fileSizeBytes: stats.size,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    pixelWidth: width,
    pixelHeight: height,
    producedAt: new Date().toISOString(),
    renderEngine: 'Blender 5 bounded procedural worker',
    frameCount: kind === 'video' ? frames : undefined,
    objectCount: Number(workerResult.objectCount) || 0,
    networkUsed: false,
  };
}

async function produceBlenderArtifact(request: TitanMediaProductionRequest, kind: 'cinematic_still_png' | 'video' | '3d_model' | 'baked_glb'): Promise<TitanMediaProductionResult> {
  const blender = resolveBlenderBin();
  const worker = resolveBlenderWorker();
  if (!blender || !worker) return refusal(kind, 'RENDERER_UNAVAILABLE', 'Blender and its bounded Solomon worker are required for this local media kind.');
  const width = Math.max(320, Math.min(Number(request.width) || 1280, 3840));
  const height = Math.max(180, Math.min(Number(request.height) || 720, 2160));
  // Preserve the historic ten-second ceiling for every existing lane. Only a manifest-addressed
  // authored traversal may request the one-minute envelope; the Blender worker verifies that sealed
  // manifest before constructing a frame.
  const scene = request.scene as Record<string, unknown> | undefined;
  const authoredCinematic = scene?.preset === 'hero_traversal'
    && typeof scene.productionManifestPath === 'string'
    && /^[0-9a-f]{64}$/.test(String(scene.productionManifestSha256 ?? ''));
  const frames = Math.max(8, Math.min(Number(request.frames) || 48, authoredCinematic ? 1_440 : 240));
  const bakeType = request.bakeType === 'COMBINED' ? 'COMBINED' : 'DIFFUSE';
  const bakeResolution = Math.max(64, Math.min(Number(request.bakeResolution) || 1024, 4096));
  const bakeSamples = Math.max(1, Math.min(Number(request.bakeSamples) || 16, 256));
  const runId = createHash('sha1').update(`${kind}|${String(request.proofId ?? '')}|${JSON.stringify(request.scene ?? {})}|${Date.now()}`).digest('hex').slice(0, 16);
  const workDir = getEvidenceScreenshotWorkDir();
  const requestPath = join(workDir, `titan-blender-${runId}.json`);
  const outputPath = join(getEvidenceScreenshotsDir(), `titan-${runId}.${kind === 'cinematic_still_png' ? 'png' : kind === 'video' ? 'mp4' : 'glb'}`);
  writeFileSync(requestPath, JSON.stringify({ scene: request.scene ?? {}, width, height, frames, bakeType, bakeResolution, bakeSamples }), 'utf8');
  rmSync(outputPath, { force: true });
  try {
    const workerKind = kind === 'cinematic_still_png' ? 'image' : kind;
    // A texture bake is the expensive path — give baked_glb the same generous
    // ceiling as a still-plus-bake render rather than the plain-still budget.
    const timeoutMs = Math.max(1_000, Math.min(Number(request.timeoutMs) || (kind === 'video' ? 600_000 : 180_000), kind === 'video' ? 600_000 : 300_000));
    // Shared heavy-slot arbitration (extends OLLAMA_MAX_LOADED_MODELS=1 residency
    // discipline to render/diffusion): this Blender spawn only arbitrates through the
    // ONE shared heavy slot when it is genuinely Tier-2 for this box's live headroom.
    // An idle-resident Ollama model is evicted first (reloads warm on next use) rather
    // than co-running with the render; a concurrent heavy job WAITS, never drops. Paced: a shed or an
    // unverified eviction waits for room too, and Blender runs on the pacer's duty cycle (paced-heavy-job.ts).
    const envelope = await runPacedRenderJob({
      kind: 'render',
      estimatedRamMb: kind === 'cinematic_still_png' ? HEAVY_JOB_RAM_ESTIMATES_MB.blenderStill : HEAVY_JOB_RAM_ESTIMATES_MB.blenderVideoOrGlb,
      owner: `titan-blender:${kind}`,
      signal: request.signal,
      job: () => runBlender(['--factory-startup', '--background', '--python', worker, '--', '--request', requestPath, '--output', outputPath, '--kind', workerKind], timeoutMs, request.signal),
    }).catch((error: unknown) => { if (error instanceof HeavySlotCancelledError) return null; throw error; });
    if (!envelope) return refusal(kind, 'FAILED', 'LIVE_TASK_INTERRUPTED');
    const execution = envelope.result;
    const workerResult = parseBlenderWorkerResult(execution.stdout);
    if (execution.timedOut || execution.code !== 0 || !workerResult?.ok) {
      return refusal(kind, 'FAILED', execution.timedOut ? 'Blender render timed out.' : String(workerResult?.error ?? execution.stderr ?? `BLENDER_EXIT_${execution.code}`).slice(0, 500));
    }
    let artifact = verifyBlenderArtifact(outputPath, kind, workerResult);
    if ('failureReason' in artifact) return refusal(kind, 'FAILED', artifact.failureReason);
    // SHARED shader-post seam — every Titan-routed engine (Titan, God's-Eye geometry, scene lane, the
    // operator's own engines) opts in here. Off by default: runs only when request.shaderPost.effects is
    // set, and only on a still. vgpu absent ⇒ the still is returned UNGRADED with a CONFIG_HOLD reason —
    // never a faked grade. In-place grade (base is read into memory before write), metadata recomputed.
    let shaderPostReport: TitanMediaProductionResult['shaderPost'];
    const sp = request.shaderPost;
    if (kind === 'cinematic_still_png' && sp && Array.isArray(sp.effects) && sp.effects.length > 0) {
      try {
        seedBaseShaderAssets();
        const r = await applyShaderStack(artifact.artifactPath, sp.effects, { quality: sp.quality ?? 'standard' }, artifact.artifactPath);
        shaderPostReport = { applied: r.applied, skipped: r.skipped, tier: r.tier, reason: r.reason };
        if (r.ok && r.applied.length > 0) {
          const graded = readFileSync(artifact.artifactPath);
          artifact = { ...artifact, fileSizeBytes: graded.length, sha256: createHash('sha256').update(graded).digest('hex'), renderEngine: `${artifact.renderEngine} + vgpu shader-post [${r.applied.join(', ')}]` };
        }
      } catch (e) {
        shaderPostReport = { applied: [], skipped: [], tier: '', reason: `shader-post error: ${e instanceof Error ? e.message : String(e)}` };
      }
    }
    return {
      mediaKind: kind,
      productionStatus: 'PRODUCED',
      artifact,
      producibleMediaKinds: TITAN_PRODUCIBLE_MEDIA_KINDS,
      unsupportedMediaKinds: Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS),
      truthBoundary: TRUTH_BOUNDARY,
      qualityReport: mediaQualityReport(kind, artifact),
      ...(shaderPostReport ? { shaderPost: shaderPostReport } : {}),
      ...(workerResult.render || workerResult.poster ? { workerReport: { render: workerResult.render, poster: workerResult.poster } } : {}),
    };
  } finally {
    rmSync(requestPath, { force: true });
  }
}

/**
 * Blender RE-BAKE pass — the later half of the Blender<->Godot round-trip.
 *
 * Ingests an already-assembled .glb (produced when Godot imports the baked
 * geometry, assembles it in the live world, and re-exports the scene), bakes
 * high-resolution shading (up to 4K) onto it in Cycles, and exports a re-baked
 * .glb. It builds NO procedural scene — it operates only on the geometry it was
 * handed, and refuses honestly when the input .glb is missing or has no mesh.
 */
async function produceBlenderRebake(request: TitanMediaProductionRequest): Promise<TitanMediaProductionResult> {
  const kind = 'rebake' as const;
  const blender = resolveBlenderBin();
  const worker = resolveBlenderWorker();
  if (!blender || !worker) return refusal(kind, 'RENDERER_UNAVAILABLE', 'Blender and its bounded Solomon worker are required to re-bake a glb.');
  const inputGlbPath = String(request.inputGlbPath ?? '').trim();
  if (!inputGlbPath) return refusal(kind, 'FAILED', 'rebake requires inputGlbPath — the assembled .glb to re-bake onto.');
  if (!existsSync(inputGlbPath)) return refusal(kind, 'FAILED', `rebake input .glb not found on disk: ${inputGlbPath}`);

  const bakeType = request.bakeType === 'COMBINED' ? 'COMBINED' : 'DIFFUSE';
  // The re-bake targets 4K by default — that is the whole point of the pass.
  const bakeResolution = Math.max(64, Math.min(Number(request.bakeResolution) || 4096, 4096));
  const bakeSamples = Math.max(1, Math.min(Number(request.bakeSamples) || 32, 256));
  const runId = createHash('sha1').update(`${kind}|${String(request.proofId ?? '')}|${inputGlbPath}|${Date.now()}`).digest('hex').slice(0, 16);
  const workDir = getEvidenceScreenshotWorkDir();
  const requestPath = join(workDir, `titan-rebake-${runId}.json`);
  const outputPath = join(getEvidenceScreenshotsDir(), `titan-rebake-${runId}.glb`);
  writeFileSync(requestPath, JSON.stringify({ inputGlb: resolve(inputGlbPath), bakeType, bakeResolution, bakeSamples }), 'utf8');
  rmSync(outputPath, { force: true });
  try {
    const timeoutMs = Math.max(1_000, Math.min(Number(request.timeoutMs) || 300_000, 600_000));
    // Same shared heavy-slot arbitration (paced) as produceBlenderArtifact — a 4K re-bake is
    // always the heavier Blender profile.
    const envelope = await runPacedRenderJob({
      kind: 'render',
      estimatedRamMb: HEAVY_JOB_RAM_ESTIMATES_MB.blenderVideoOrGlb,
      owner: 'titan-blender:rebake',
      signal: request.signal,
      job: () => runBlender(['--factory-startup', '--background', '--python', worker, '--', '--request', requestPath, '--output', outputPath, '--kind', 'rebake'], timeoutMs, request.signal),
    }).catch((error: unknown) => { if (error instanceof HeavySlotCancelledError) return null; throw error; });
    if (!envelope) return refusal(kind, 'FAILED', 'LIVE_TASK_INTERRUPTED');
    const execution = envelope.result;
    const workerResult = parseBlenderWorkerResult(execution.stdout);
    if (execution.timedOut || execution.code !== 0 || !workerResult?.ok) {
      return refusal(kind, 'FAILED', execution.timedOut ? 'Blender re-bake timed out.' : String(workerResult?.error ?? execution.stderr ?? `BLENDER_EXIT_${execution.code}`).slice(0, 500));
    }
    const artifact = verifyBlenderArtifact(outputPath, kind, workerResult);
    if ('failureReason' in artifact) return refusal(kind, 'FAILED', artifact.failureReason);
    return {
      mediaKind: kind,
      productionStatus: 'PRODUCED',
      artifact: { ...artifact, renderEngine: 'Blender 5 Cycles re-bake worker' },
      producibleMediaKinds: TITAN_PRODUCIBLE_MEDIA_KINDS,
      unsupportedMediaKinds: Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS),
      truthBoundary: TRUTH_BOUNDARY,
      qualityReport: mediaQualityReport(kind, artifact),
    };
  } finally {
    rmSync(requestPath, { force: true });
  }
}

/**
 * Render a moving sequence on the GPU via Godot, then mux on the media engine.
 *
 * Refuses honestly when Godot or ffmpeg is absent, and refuses when the scene
 * script did not build — Godot renders its default grey viewport into a
 * technically valid video, so a file on disk is not evidence that anything was
 * drawn. The lane already checks that; this surfaces its reason verbatim rather
 * than flattening it to "failed".
 */
async function produceGodotAnimation(request: TitanMediaProductionRequest): Promise<TitanMediaProductionResult> {
  const { renderWithGodot } = await import('./godot-render-lane.js');
  // The evidence square can only mount artifacts from the governed static
  // evidence directory. Writing animation output to the private work directory
  // produced a real MP4 that the UI could never load.
  const outputPath = join(getEvidenceScreenshotsDir(), `titan-animation-${Date.now().toString(36)}.mp4`);
  const scene = (request as { scene?: unknown }).scene ?? {};
  const result = await renderWithGodot({
    spec: scene as never,
    outputPath,
    frames: Number((request as { frames?: number }).frames ?? 90),
    width: Number((request as { width?: number }).width ?? 1280),
    height: Number((request as { height?: number }).height ?? 720),
    report: request.report,
    // Cooperative cancellation: a stop kills the detached Godot render group (no orphan).
    signal: request.signal,
  });

  if (!result.rendered) {
    const status: TitanMediaProductionStatus =
      result.code === 'GODOT_UNAVAILABLE' || result.code === 'GODOT_NO_DISPLAY' || result.code === 'GODOT_UNSUPPORTED_PLATFORM' || result.code === 'FFMPEG_UNAVAILABLE'
        ? 'RENDERER_UNAVAILABLE'
        : 'FAILED';
    return refusal('animation_sequence', status, result.reason);
  }

  const bytes = statSync(result.outputPath).size;
  return {
    productionStatus: 'PRODUCED',
    mediaKind: 'animation_sequence',
    artifact: {
      artifactPath: result.outputPath,
      artifactUrl: artifactUrlFor(result.outputPath),
      format: 'mp4',
      fileSizeBytes: bytes,
      sha256: createHash('sha256').update(readFileSync(result.outputPath)).digest('hex'),
      pixelWidth: result.width,
      pixelHeight: result.height,
      producedAt: new Date().toISOString(),
      renderEngine: 'godot-4-movie-maker+videotoolbox',
      frameCount: result.frameCount,
      networkUsed: false,
    },
    producibleMediaKinds: TITAN_PRODUCIBLE_MEDIA_KINDS,
    unsupportedMediaKinds: Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS),
    truthBoundary: TRUTH_BOUNDARY,
    qualityReport: mediaQualityReport('animation_sequence', null),
  };
}

/**
 * generative_image — licence-gated, hash-pinned generative lane with an HONEST procedural fallback.
 *
 * Order of operations:
 *   1. The requested model (default 'flux-local' → FLUX.1-schnell, Apache-2.0) goes through the
 *      media-weights licence gate. SD1.5 is EXCLUDED by policy and is refused here — it is never
 *      silently swapped for something else; the request fails with the gate's reason.
 *   2. The weight FILE (SOLOMON_FLUX_WEIGHTS, or deps.weightPath) must be a pinned manifest entry whose
 *      streamed sha256 matches (media-weights-manifest.ts). The seed manifest is PENDING_PIN, so on a
 *      default box this refuses — by design.
 *   3. Only then is the governed open-gen lane asked to render; its PNG is re-verified from disk.
 *   4. When no permissive pinned weight is present (or the local lane is not wired / defers), Titan
 *      produces a PROCEDURAL image (procedural-image.ts): seeded palette/gradient/noise/shapes, labelled
 *      renderEngine 'procedural-deterministic', provenance.generative=false, and the disclosure is also
 *      embedded in the PNG's tEXt chunks. It is never presented as a generative render.
 * This runtime NEVER downloads weights.
 */
export interface GenerativeImageDeps {
  /** Injectable for tests; defaults to the real governed open-gen lane. */
  render?: typeof renderOpenGenImage;
  /** Open-gen model to request. Default 'flux-local'. */
  model?: 'flux-local' | 'sd15' | 'sdxl' | 'z-image';
  /** Path to the local weight file backing the model (default: SOLOMON_FLUX_WEIGHTS). */
  weightPath?: string | null;
  /** Manifest override (tests / operator tooling). */
  manifest?: MediaWeightsManifest;
  /** Default true. false restores the pre-fallback behaviour: an unready lane is RENDERER_UNAVAILABLE. */
  proceduralFallback?: boolean;
  /**
   * Can the renderer run this model AT ALL? Returns the reason it cannot, or null. Checked BEFORE the weight's
   * streamed sha256 so a lane that cannot run never makes Titan read a multi-GB file. Default: for the real
   * open-gen renderer, a LOCAL_SDCPP model needs the stable-diffusion.cpp binary; an injected `render` owns
   * its own preconditions (no default check).
   */
  lanePrecheck?: (model: NonNullable<GenerativeImageDeps['model']>) => string | null;
}

/** The real renderer's hard precondition for a local sd.cpp model: the binary. Cheap (existsSync only). */
function defaultGenerativeLanePrecheck(model: NonNullable<GenerativeImageDeps['model']>): string | null {
  if (classifyModelLane(model) !== 'LOCAL_SDCPP') return null;
  return resolveSdcppBinary() ? null : 'sd.cpp binary not found (set SOLOMON_SDCPP_BIN or install stable-diffusion.cpp)';
}

const GENERATIVE_MODEL_WEIGHT: Record<string, { id: string; name: string; source: string; licence: string }> = {
  'flux-local': { id: 'flux1-schnell', name: 'FLUX.1-schnell', source: 'black-forest-labs/FLUX.1-schnell', licence: 'Apache-2.0' },
  sd15: { id: 'sd15', name: 'Stable Diffusion 1.5', source: 'runwayml/stable-diffusion-v1-5', licence: 'CreativeML OpenRAIL-M' },
  sdxl: { id: 'sdxl', name: 'SDXL 1.0', source: 'stabilityai/stable-diffusion-xl-base-1.0', licence: 'CreativeML OpenRAIL++-M' },
  'z-image': { id: 'z-image', name: 'Z-Image', source: 'z-image', licence: '' },
};

export async function produceGenerativeImage(
  request: TitanMediaProductionRequest,
  deps: GenerativeImageDeps = {},
): Promise<TitanMediaProductionResult> {
  const render = deps.render ?? renderOpenGenImage;
  const model = deps.model ?? 'flux-local';
  const allowFallback = deps.proceduralFallback !== false;
  const prompt = coerceText(request.scene?.logline ?? request.scene?.title, '', 900);
  if (!prompt) {
    return refusal('generative_image', 'FAILED', 'generative_image requires a scene.logline or scene.title to use as the prompt.');
  }
  const width = Math.max(64, Math.min(Number(request.width) || DEFAULT_SCENE_WIDTH, 2048));
  const height = Math.max(64, Math.min(Number(request.height) || DEFAULT_SCENE_HEIGHT, 2048));
  // Deterministic seed: the same prompt+dimensions always hashes to the same seed,
  // so a re-render is reproducible (the open-gen contract requires a seed).
  const seed = parseInt(createHash('sha256').update(`${prompt}|${width}x${height}`).digest('hex').slice(0, 8), 16);
  const runId = createHash('sha1').update(`${String(request.proofId ?? '')}|${prompt}|${Date.now()}`).digest('hex').slice(0, 16);
  const outDir = getEvidenceScreenshotsDir();
  mkdirSync(outDir, { recursive: true });

  // 1) Licence gate on the MODEL (policy exclusion first — SD1.5 never loads, acknowledged or not).
  const weight = GENERATIVE_MODEL_WEIGHT[model];
  const licenceGate = gateMediaWeightForCommercialUse(weight);
  if (!licenceGate.allowed) {
    return refusal('generative_image', 'FAILED', `MEDIA_WEIGHT_REFUSED: ${licenceGate.policyExclusion ?? licenceGate.verdict.reason}`);
  }

  const procedural = (why: string): TitanMediaProductionResult => {
    const outputName = `titan-procimage-${runId}.png`;
    const filePath = join(outDir, outputName);
    const img = renderProceduralImagePng({ prompt, width, height, seed });
    writeFileSync(filePath, img.png);
    const verified = verifyProducedPng(filePath, PROCEDURAL_IMAGE_ENGINE);
    if ('failureReason' in verified) {
      rmSync(filePath, { force: true });
      return refusal('generative_image', 'FAILED', `procedural fallback produced a file Titan could not verify: ${verified.failureReason}`);
    }
    return {
      mediaKind: 'generative_image',
      productionStatus: 'PRODUCED',
      artifact: { ...verified, networkUsed: false },
      producibleMediaKinds: TITAN_PRODUCIBLE_MEDIA_KINDS,
      unsupportedMediaKinds: Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS),
      truthBoundary: TRUTH_BOUNDARY,
      qualityReport: mediaQualityReport('generative_image', verified),
      provenance: { generative: false, engine: PROCEDURAL_IMAGE_ENGINE, model: null, weightGate: why, disclosure: `${img.disclosure} Generative lane not used: ${why}` },
    };
  };

  // 2) Hash-pinned weight on disk.
  const weightPath = deps.weightPath === undefined ? (String(process.env.SOLOMON_FLUX_WEIGHTS ?? '').trim() || null) : deps.weightPath;
  if (!weightPath || !existsSync(weightPath)) {
    const why = `no permissive ${weight.name} weight file present (set SOLOMON_FLUX_WEIGHTS to a pinned file)`;
    return allowFallback ? procedural(why) : refusal('generative_image', 'RENDERER_UNAVAILABLE', `RENDER_EXECUTION_DEFERRED: ${why}`);
  }
  // 2b) The lane's own precondition BEFORE the streamed hash. The weight is the largest file in the chain (a FLUX
  // diffusion model is ~6–12 GB); with no sd.cpp binary nothing can run, so only the cheap no-read checks are made
  // (manifest, policy, pin) and the bytes are never read — the lane's readiness does the same (HASH_NOT_SPENT).
  const precheck = deps.lanePrecheck ?? (deps.render ? null : defaultGenerativeLanePrecheck);
  const laneBlocked = precheck ? precheck(model) : null;
  if (laneBlocked) {
    const pre = pinnedMediaWeightPreHashRefusal(weightPath, { manifest: deps.manifest });
    const why = pre
      ? `weight refused by the hash-pinned manifest (${pre.stage}): ${pre.reason}`
      : `generative lane deferred: ${laneBlocked}; the pinned ${weight.name} weight was not read (HASH_NOT_SPENT — its sha256 is checked only when the lane can run)`;
    return allowFallback ? procedural(why) : refusal('generative_image', 'RENDERER_UNAVAILABLE', `RENDER_EXECUTION_DEFERRED: ${why}`);
  }
  const pinned = await gatePinnedMediaWeight(weightPath, { manifest: deps.manifest });
  if (!pinned.allowed) {
    const why = `weight refused by the hash-pinned manifest (${pinned.stage}): ${pinned.reason}`;
    return allowFallback ? procedural(why) : refusal('generative_image', 'RENDERER_UNAVAILABLE', `RENDER_EXECUTION_DEFERRED: ${why}`);
  }

  // 3) Governed generative lane.
  const outputName = `titan-genimage-${runId}.png`;
  const result = await render({
    schemaVersion: OPEN_GEN_CONTRACT_SCHEMA_VERSION,
    model,
    prompt,
    width,
    height,
    seed,
    steps: model === 'flux-local' ? 4 : 20,
    outputName,
    governance: { networkAccess: 'DENIED', providerTokenRequired: false },
  }, { outDir });

  if (result.status === 'COMPLETED' && result.artifact) {
    // Re-derive every published field from the bytes on disk (dimensions, hash,
    // size, servable URL) — nothing is trusted from the lane's own report.
    const filePath = join(outDir, result.artifact.filename);
    const verified = verifyProducedPng(filePath, `${model} (${result.lane}; weight ${pinned.entry?.id} sha256 ${pinned.verification?.actualSha256?.slice(0, 12)}…)`);
    if ('failureReason' in verified) {
      return refusal('generative_image', 'FAILED', `open-gen produced a file Titan could not verify: ${verified.failureReason}`);
    }
    return {
      mediaKind: 'generative_image',
      productionStatus: 'PRODUCED',
      artifact: verified,
      producibleMediaKinds: TITAN_PRODUCIBLE_MEDIA_KINDS,
      unsupportedMediaKinds: Object.keys(TITAN_UNSUPPORTED_MEDIA_KINDS),
      truthBoundary: TRUTH_BOUNDARY,
      qualityReport: mediaQualityReport('generative_image', verified),
      provenance: { generative: true, engine: `open-gen:${model}`, model, weightGate: pinned.reason, disclosure: `Generated by ${weight.name} (${pinned.licence?.class}); weight bytes sha256-pinned.` },
    };
  }

  // Not produced. A missing binary/unwired lane is an HONEST deferral; a contract or
  // artifact-verification problem is a genuine FAILED (never masked by the fallback).
  const deferred = /RENDER_EXECUTION_DEFERRED|RENDERER_UNAVAILABLE/.test(result.reason) || result.status === 'CONFIG_HOLD';
  if (deferred && allowFallback) return procedural(`generative lane deferred: ${result.reason}`);
  return refusal('generative_image', deferred ? 'RENDERER_UNAVAILABLE' : 'FAILED', result.reason);
}

/**
 * Every produced GLB becomes an INTERACTIVE scene on the Evidence Square: the verified file is lifted into a
 * scene document and published as one frame (`detail.titanScene`) on the caller's engine pane, or on a TITAN
 * pane opened for it. Tenant-scoped ON THE SERVER (no tenant → not published; the wall's read routes show the
 * scene only to its tenant); a failure here is reported on the result and never fails the production it describes.
 */
function withSceneEvidence(request: TitanMediaProductionRequest, result: TitanMediaProductionResult): TitanMediaProductionResult {
  if (result.productionStatus !== 'PRODUCED' || result.artifact?.format !== 'glb') return result;
  const tenantId = typeof request.tenantId === 'string' ? request.tenantId.trim() : '';
  if (!tenantId) return { ...result, sceneEvidence: { published: false, reason: 'no tenantId on the request — a scene is only published for the tenant it was produced for' } };
  try {
    const title = coerceText(request.scene?.title, basename(result.artifact.artifactPath), 120);
    const { evidence, skipped } = sceneEvidenceFromGlb(readFileSync(result.artifact.artifactPath), { name: title, tenantId, glbUrl: result.artifact.artifactUrl });
    // The pane Titan opens for the scene is OWNED by the tenant, so the wall's read routes never send it to
    // anyone else; on a caller's (possibly shared) pane the payload itself declares the tenant and is withheld
    // from every other viewer (evidence-feed paneForViewer).
    const reporter = request.report ?? openEngineReporter({ engine: 'TITAN', title: `Interactive scene · ${title}`, suffix: 'scene', tenantId });
    publishTitanSceneEvidence(reporter, evidence);
    if (!request.report) reporter.settle(true);
    return { ...result, sceneEvidence: { published: true, paneId: reporter.paneId, sceneSha: evidence.scene.sha256, prims: evidence.stats.prims, inlineMeshes: evidence.stats.inlineMeshes, proxyMeshes: evidence.stats.proxyMeshes, skipped } };
  } catch (error) {
    return { ...result, sceneEvidence: { published: false, reason: error instanceof Error ? error.message : String(error) } };
  }
}

export async function produceTitanMediaArtifact(request: TitanMediaProductionRequest): Promise<TitanMediaProductionResult> {
  const mediaKind = String(request.mediaKind ?? '').trim();

  if (request.signal?.aborted) return refusal(mediaKind || 'unspecified', 'FAILED', 'LIVE_TASK_INTERRUPTED');

  const unsupportedReason = TITAN_UNSUPPORTED_MEDIA_KINDS[mediaKind];
  if (unsupportedReason) return refusal(mediaKind, 'UNSUPPORTED_MEDIA_KIND', unsupportedReason);

  try {
    // `await` each producer so it finishes writing its artifact to the shared
    // evidence dir BEFORE the finally-block eviction runs.
    if (mediaKind === 'animation_sequence') return await produceGodotAnimation(request);
    if (mediaKind === 'scene_preview_png') return await produceScenePreview(request);
    if (mediaKind === 'reference_capture_png') return await produceReferenceCapture(request);
    if (mediaKind === 'generative_image') return await produceGenerativeImage(request);
    if (mediaKind === 'rebake') return withSceneEvidence(request, await produceBlenderRebake(request));
    if (mediaKind === 'cinematic_still_png' || mediaKind === 'video' || mediaKind === '3d_model' || mediaKind === 'baked_glb') return withSceneEvidence(request, await produceBlenderArtifact(request, mediaKind));

    return refusal(
      mediaKind || 'unspecified',
      'UNSUPPORTED_MEDIA_KIND',
      `Unknown media kind "${mediaKind || 'unspecified'}". Titan produces only: ${TITAN_PRODUCIBLE_MEDIA_KINDS.join(', ')}.`,
    );
  } finally {
    // Enforce the shared evidence-dir media cap on EVERY Titan production path.
    // The Blender video/GLB/re-bake and Godot producers write multi-MB .mp4/.glb
    // artifacts into the persistent evidence dir, and only this eviction bounds
    // them by total bytes (the 2GB media cap). captureEvidenceScreenshot evicts
    // on its own PNG path, but the Titan media producers never did — so the cap
    // was never enforced on production output and the dir grew without limit.
    // Run it after every produce attempt (evicts oldest first, so the artifact
    // just written survives) so the cap holds regardless of which producer wrote.
    evictOldEvidenceScreenshots(getEvidenceScreenshotsDir());
  }
}
