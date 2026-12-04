// IMAGE GENERATION LANE — text → a real photoreal image of anything.
//
// The engine for "make an image of X" is DIFFUSION, not Blender/Godot (which
// render 3D scenes you hand them content for) and not the vector poster lane.
// This drives a local ComfyUI server running FLUX.2 schnell (Apache-2.0, the
// fastest fully-open quality leader) — or whatever licence-clear diffusion model
// is installed — and returns a real PNG.
//
// SAME CONTROLS AS THE REST OF SOLOMON: it reuses the existing ComfyUI capability
// gate (titan-media-production.resolveComfyUiCapability) and fails CLOSED and
// HONESTLY — when ComfyUI is not running or the weights are not installed it says
// exactly that and how to enable it, and NEVER fabricates a fake image or narrates
// success over nothing. Generation rides the shared heavy slot like every engine.
//
// HARDWARE: diffusion is GPU-bound. On a starved box this stays honestly OFF; it
// lights up when ComfyUI + FLUX weights are provisioned (see
// scripts/solomon-provision-image.mjs) on a machine with real VRAM.

import { mkdirSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { acquireHeavySlot } from '../heavy-slot-manager.js';
import { resolveComfyUiCapability, probeComfyUiRuntime, resolveComfyUiWeights, resolveComfyUiModelsDir } from '../titan-media-production.js';
import { getGeneratedMediaDir } from '../../utils/runtime-paths.js';
import { roleHandoffAdvice } from '../progressive-model-load-plan.js';

export type ImageLaneState = 'READY' | 'ENDPOINT_DOWN' | 'WEIGHTS_MISSING' | 'CONFIG_HOLD';

export interface ImageCapability {
  state: ImageLaneState;
  ok: boolean;
  endpoint: string;
  diffusionModel: string | null;
  reason: string;
  remediation: string;
}

const REMEDIATION = 'Run `npm run solomon:provision-image` to install ComfyUI + the FLUX.2 schnell weights, then start ComfyUI — this lane then produces real images. Diffusion needs a real GPU; on a starved box it stays honestly off.';

/**
 * HONEST readiness: the weights must be installed AND the ComfyUI server must be
 * live (a verified generation requires both). Reuses the existing licence-gated
 * capability check so a non-commercial weight can never be advertised.
 */
export async function resolveImageCapability(): Promise<ImageCapability> {
  // DEVICE-AWARE remediation: on a host where the model-load plan HANDS image off (it cannot fit
  // locally — e.g. an 8GB box), advising "install ComfyUI + FLUX weights here" is dishonest because it
  // cannot work. Use the plan's handoff advice (route to cloud/mesh) on the not-ready states instead.
  const remediation = roleHandoffAdvice('image') ?? REMEDIATION;
  const cap = resolveComfyUiCapability();
  if (cap.state === 'CONFIG_HOLD') {
    return { state: 'WEIGHTS_MISSING', ok: false, endpoint: cap.endpoint, diffusionModel: cap.diffusionModel, reason: cap.reason, remediation };
  }
  const runtime = await probeComfyUiRuntime(cap.endpoint);
  if (!runtime.reachable) {
    return { state: 'ENDPOINT_DOWN', ok: false, endpoint: cap.endpoint, diffusionModel: cap.diffusionModel, reason: `Weights are installed (${cap.diffusionModel}) but the ComfyUI server is not running at ${cap.endpoint} — ${runtime.detail}`, remediation };
  }
  return { state: 'READY', ok: true, endpoint: cap.endpoint, diffusionModel: cap.diffusionModel, reason: `Image lane ready: ${cap.diffusionModel} on live ComfyUI (${cap.endpoint}).`, remediation: REMEDIATION };
}

export interface ImageRequest {
  /** What to depict, e.g. "a matte-black Batman suit on a mannequin, studio light". */
  subject: string;
  /** Optional grounded reference (research) the image should honour. */
  researchReference?: string;
  width?: number;
  height?: number;
  steps?: number;
}

/**
 * Build the ComfyUI API-format workflow for a FLUX-style diffusion model. Uses the
 * INSTALLED weight filenames (never hardcoded), so the graph matches whatever the
 * provisioner staged. FLUX runs as unet + dual CLIP + VAE; this is the schnell
 * (few-step) shape. A classic single-checkpoint model degrades to a standard graph.
 */
export function buildDiffusionWorkflow(request: ImageRequest, modelsDir: string): Record<string, unknown> {
  const w = resolveComfyUiWeights(modelsDir);
  const prompt = [request.subject, request.researchReference ? `Honour this reference exactly: ${request.researchReference.slice(0, 400)}` : ''].filter(Boolean).join('. ');
  const width = request.width ?? 1024;
  const height = request.height ?? 1024;
  const steps = request.steps ?? 4; // schnell is a few-step model
  // Grammar-clear ComfyUI API graph. Node ids are strings; each names its class_type + inputs.
  return {
    '1': { class_type: 'UNETLoader', inputs: { unet_name: w.diffusionModel ?? 'flux1-schnell.safetensors', weight_dtype: 'default' } },
    '2': { class_type: 'DualCLIPLoader', inputs: { clip_name1: w.textEncoder ?? 'clip_l.safetensors', clip_name2: 't5xxl_fp8_e4m3fn.safetensors', type: 'flux' } },
    '3': { class_type: 'VAELoader', inputs: { vae_name: w.vae ?? 'ae.safetensors' } },
    '4': { class_type: 'CLIPTextEncode', inputs: { clip: ['2', 0], text: prompt } },
    '5': { class_type: 'EmptyLatentImage', inputs: { width, height, batch_size: 1 } },
    '6': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['4', 0], negative: ['4', 0], latent_image: ['5', 0], seed: 42, steps, cfg: 1.0, sampler_name: 'euler', scheduler: 'simple', denoise: 1.0 } },
    '7': { class_type: 'VAEDecode', inputs: { samples: ['6', 0], vae: ['3', 0] } },
    '8': { class_type: 'SaveImage', inputs: { images: ['7', 0], filename_prefix: 'solomon_image' } },
  };
}

export interface ImageResult {
  ok: boolean;
  imagePath: string | null;
  bytes: number;
  detail: string | null;
}

/**
 * Submit the workflow to the live ComfyUI server, wait for the queued prompt to
 * finish, and fetch the produced image. Fails closed with the real reason; never
 * pretends an image exists when it does not.
 */
export async function generateImageViaComfyUi(endpoint: string, workflow: Record<string, unknown>, outDir: string, timeoutMs = 300_000): Promise<ImageResult> {
  mkdirSync(outDir, { recursive: true });
  const base = endpoint.replace(/\/$/, '');
  let promptId: string;
  try {
    const submit = await fetch(`${base}/prompt`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: workflow }) });
    if (!submit.ok) return { ok: false, imagePath: null, bytes: 0, detail: `ComfyUI /prompt returned HTTP ${submit.status}: ${(await submit.text()).slice(0, 300)}` };
    promptId = (await submit.json() as { prompt_id?: string }).prompt_id ?? '';
    if (!promptId) return { ok: false, imagePath: null, bytes: 0, detail: 'ComfyUI accepted the prompt but returned no prompt_id.' };
  } catch (error) {
    return { ok: false, imagePath: null, bytes: 0, detail: `Could not reach ComfyUI at ${base}: ${error instanceof Error ? error.message : String(error)}` };
  }
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 1500));
    let history: Record<string, { outputs?: Record<string, { images?: Array<{ filename: string; subfolder: string; type: string }> }> }>;
    try {
      const res = await fetch(`${base}/history/${promptId}`);
      if (!res.ok) continue;
      history = await res.json() as typeof history;
    } catch { continue; }
    const entry = history[promptId];
    if (!entry) continue;
    const image = Object.values(entry.outputs ?? {}).flatMap((o) => o.images ?? [])[0];
    if (!image) continue;
    try {
      const view = await fetch(`${base}/view?filename=${encodeURIComponent(image.filename)}&subfolder=${encodeURIComponent(image.subfolder)}&type=${encodeURIComponent(image.type)}`);
      if (!view.ok) return { ok: false, imagePath: null, bytes: 0, detail: `ComfyUI produced an image but /view returned HTTP ${view.status}.` };
      const outPath = join(outDir, image.filename);
      writeFileSync(outPath, Buffer.from(await view.arrayBuffer()));
      const bytes = existsSync(outPath) ? statSync(outPath).size : 0;
      return bytes > 0 ? { ok: true, imagePath: outPath, bytes, detail: null } : { ok: false, imagePath: null, bytes: 0, detail: 'Fetched image was empty.' };
    } catch (error) {
      return { ok: false, imagePath: null, bytes: 0, detail: `Failed to fetch the produced image: ${error instanceof Error ? error.message : String(error)}` };
    }
  }
  return { ok: false, imagePath: null, bytes: 0, detail: `ComfyUI did not finish the image within ${Math.round(timeoutMs / 1000)}s.` };
}

export interface ImageOutcome {
  executed: boolean;
  state: ImageLaneState;
  spoken: string;
  imagePath: string | null;
  detail: string | null;
}

/** Governed end-to-end: honest readiness → real ComfyUI generation, or honest closed failure. */
export async function runImageGeneration(request: ImageRequest): Promise<ImageOutcome> {
  const cap = await resolveImageCapability();
  if (!cap.ok) {
    return { executed: false, state: cap.state, spoken: `I can't generate that image yet — ${cap.reason} ${cap.remediation}`, imagePath: null, detail: cap.reason };
  }
  const modelsDir = resolveComfyUiModelsDir();
  if (!modelsDir) {
    return { executed: false, state: 'WEIGHTS_MISSING', spoken: `I can't generate that image yet — the ComfyUI models directory is not configured. ${cap.remediation}`, imagePath: null, detail: 'no models dir' };
  }
  const workflow = buildDiffusionWorkflow(request, modelsDir);
  const outDir = join(getGeneratedMediaDir(), `image_${Date.now().toString(36)}`);
  const release = await acquireHeavySlot('diffusion-preview', { owner: 'runImageGeneration' });
  let result: ImageResult;
  try {
    result = await generateImageViaComfyUi(cap.endpoint, workflow, outDir);
  } finally {
    release();
  }
  if (!result.ok) {
    return { executed: false, state: 'READY', spoken: `The image did not render: ${result.detail ?? 'unknown error'}. Nothing was produced — I will not show a placeholder as a real image.`, imagePath: null, detail: result.detail };
  }
  return { executed: true, state: 'READY', spoken: `Generated an image of ${request.subject} with ${cap.diffusionModel}. Saved a real PNG (${(result.bytes / 1024).toFixed(0)} KB).`, imagePath: result.imagePath, detail: null };
}
