// VIDEO GENERATION LANE — text → a real short video ("movies too").
//
// Drives a local ComfyUI server running an open video model — LTX-2.5 (the only
// open model with native audio+video in one pass) or Wan 2.2 (Apache-2.0, most
// versatile) — and returns a real video file. Same governed, fail-closed, honest
// contract as the image and fabrication lanes: when the video model or the ComfyUI
// server is not present it says exactly that and NEVER narrates a fake render.
//
// HARDWARE: video is the heaviest lane — real VRAM territory. It stays honestly OFF
// on a starved box and lights up once the weights are provisioned
// (scripts/solomon-provision-video.mjs) on a machine with the GPU for it.

import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { acquireHeavySlot } from '../heavy-slot-manager.js';
import { probeComfyUiRuntime, resolveComfyUiModelsDir } from '../titan-media-production.js';
import { generateImageViaComfyUi } from './image-generation.js';
import { getGeneratedMediaDir } from '../../utils/runtime-paths.js';
import { roleHandoffAdvice } from '../progressive-model-load-plan.js';

// Video model filenames the provisioner may stage, in preference order.
const VIDEO_MODEL_HINTS = [/ltx/i, /wan/i, /cogvideo/i, /mochi/i, /hunyuan.*video/i];

export type VideoLaneState = 'READY' | 'ENDPOINT_DOWN' | 'MODEL_MISSING' | 'CONFIG_HOLD';

export interface VideoCapability {
  state: VideoLaneState;
  ok: boolean;
  endpoint: string;
  videoModel: string | null;
  reason: string;
  remediation: string;
}

const REMEDIATION = 'Run `npm run solomon:provision-video` to install a video model (LTX-2.5 or Wan 2.2) into ComfyUI, then start ComfyUI — this lane then produces real video. Video is GPU-heavy; on a starved box it stays honestly off.';

function findVideoModel(modelsDir: string): string | null {
  for (const sub of ['diffusion_models', 'checkpoints', 'unet']) {
    try {
      const files = readdirSync(join(modelsDir, sub)).filter((f) => /\.(safetensors|ckpt|gguf)$/i.test(f));
      const hit = files.find((f) => VIDEO_MODEL_HINTS.some((re) => re.test(f)));
      if (hit) return hit;
    } catch { /* dir absent — keep looking */ }
  }
  return null;
}

/** HONEST readiness: a video model installed AND a live ComfyUI server. */
export async function resolveVideoCapability(env: NodeJS.ProcessEnv = process.env): Promise<VideoCapability> {
  const endpoint = String(env.SOLOMON_COMFYUI_ENDPOINT ?? '').trim() || 'http://127.0.0.1:8188';
  // DEVICE-AWARE remediation: video is the heaviest lane and hands off on any modest box. On such a
  // host, "install a video model here" cannot work — the honest guidance is the cloud/mesh path.
  const remediation = roleHandoffAdvice('video') ?? REMEDIATION;
  const modelsDir = resolveComfyUiModelsDir();
  if (!modelsDir) {
    return { state: 'CONFIG_HOLD', ok: false, endpoint, videoModel: null, reason: 'ComfyUI is not installed (no models directory).', remediation };
  }
  const videoModel = findVideoModel(modelsDir);
  if (!videoModel) {
    return { state: 'MODEL_MISSING', ok: false, endpoint, videoModel: null, reason: 'No video model (LTX / Wan / CogVideoX) is installed in ComfyUI — no video can be produced yet.', remediation };
  }
  const runtime = await probeComfyUiRuntime(endpoint);
  if (!runtime.reachable) {
    return { state: 'ENDPOINT_DOWN', ok: false, endpoint, videoModel, reason: `Video model ${videoModel} is installed but ComfyUI is not running at ${endpoint} — ${runtime.detail}`, remediation };
  }
  return { state: 'READY', ok: true, endpoint, videoModel, reason: `Video lane ready: ${videoModel} on live ComfyUI (${endpoint}).`, remediation: REMEDIATION };
}

export interface VideoRequest {
  subject: string;
  researchReference?: string;
  width?: number;
  height?: number;
  frames?: number;
  fps?: number;
}

/**
 * Build a ComfyUI API-format text-to-video workflow for an LTX-style model. The
 * exact node set differs by model family; this is the LTX shape (checkpoint →
 * conditioning → EmptyLTXVLatentVideo → sampler → decode → save). Uses the
 * INSTALLED model filename so the graph matches what the provisioner staged.
 */
export function buildVideoWorkflow(request: VideoRequest, videoModel: string): Record<string, unknown> {
  const prompt = [request.subject, request.researchReference ? `Honour this reference: ${request.researchReference.slice(0, 400)}` : ''].filter(Boolean).join('. ');
  const width = request.width ?? 768;
  const height = request.height ?? 512;
  const frames = request.frames ?? 97; // ~4s at 24fps for LTX
  const fps = request.fps ?? 24;
  return {
    '1': { class_type: 'CheckpointLoaderSimple', inputs: { ckpt_name: videoModel } },
    '2': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: prompt } },
    '3': { class_type: 'CLIPTextEncode', inputs: { clip: ['1', 1], text: 'low quality, distorted, static' } },
    '4': { class_type: 'EmptyLTXVLatentVideo', inputs: { width, height, length: frames, batch_size: 1 } },
    '5': { class_type: 'KSampler', inputs: { model: ['1', 0], positive: ['2', 0], negative: ['3', 0], latent_image: ['4', 0], seed: 42, steps: 30, cfg: 3.0, sampler_name: 'euler', scheduler: 'normal', denoise: 1.0 } },
    '6': { class_type: 'VAEDecode', inputs: { samples: ['5', 0], vae: ['1', 2] } },
    '7': { class_type: 'SaveAnimatedWEBP', inputs: { images: ['6', 0], filename_prefix: 'solomon_video', fps, lossless: false, quality: 90, method: 'default' } },
  };
}

export interface VideoOutcome {
  executed: boolean;
  state: VideoLaneState;
  spoken: string;
  videoPath: string | null;
  detail: string | null;
}

/** Governed end-to-end: honest readiness → real ComfyUI video generation, or honest closed failure. */
export async function runVideoGeneration(request: VideoRequest, env: NodeJS.ProcessEnv = process.env): Promise<VideoOutcome> {
  const cap = await resolveVideoCapability(env);
  if (!cap.ok || !cap.videoModel) {
    return { executed: false, state: cap.state, spoken: `I can't generate that video yet — ${cap.reason} ${cap.remediation}`, videoPath: null, detail: cap.reason };
  }
  const workflow = buildVideoWorkflow(request, cap.videoModel);
  const outDir = join(getGeneratedMediaDir(), `video_${Date.now().toString(36)}`);
  const release = await acquireHeavySlot('render', { owner: 'runVideoGeneration' });
  let result: { ok: boolean; imagePath: string | null; bytes: number; detail: string | null };
  try {
    // The ComfyUI submit/poll/fetch mechanism is identical for a video output file.
    result = await generateImageViaComfyUi(cap.endpoint, workflow, outDir, 900_000);
  } finally {
    release();
  }
  if (!result.ok) {
    return { executed: false, state: 'READY', spoken: `The video did not render: ${result.detail ?? 'unknown error'}. Nothing was produced — I will not show a placeholder as a real video.`, videoPath: null, detail: result.detail };
  }
  return { executed: true, state: 'READY', spoken: `Generated a video of ${request.subject} with ${cap.videoModel}. Saved a real clip (${(result.bytes / 1024).toFixed(0)} KB).`, videoPath: result.imagePath, detail: null };
}
