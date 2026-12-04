// Local SD1.5 raster-image delivery lane — sd.cpp low-res generate -> lanczos upscale.
//
// This mirrors server/src/runtime/video-delivery-upscaler.ts along the governance seam:
// a real local render behind a capability gate, honest readiness, deterministic-by-seed
// generation, a truthful "upscaled resolution only" label, and NEVER a fabricated image.
// The 8GB device tier generates at a low-res floor (cheap on-device), then lanczos-upscales
// to the requested delivery size — the same shape as the video lane's 1080p-base -> 4K
// upscale. When the sd.cpp binary or SD1.5 weights are absent the lane degrades to an honest
// DEFERRED: it does not error and does not invent output, the same way the video lane falls
// back rather than faking 4K. The lane is wired end-to-end so it activates automatically once
// stable-diffusion.cpp and SD1.5 weights are present in the host env.

import { execFile } from 'node:child_process';
import { runAdmittedHeavyJob } from '../heavy-job-admission.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from '../heavy-slot-manager.js';
import { promisify } from 'node:util';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveFfmpeg } from '../hardware-video-encode.js';
import type { OpenGenExecutor, OpenGenRenderRequest } from './open-gen-adapter.js';

const execFileAsync = promisify(execFile);

/** On-device generate floor for the 8GB tier; the lanczos step upscales to the requested size. */
export const SDCPP_LOWRES_FLOOR = 512;

export interface SdcppRasterReadiness {
  ready: boolean;
  sdcpp: string | null;
  weights: string | null;
  ffmpeg: string | null;
  reason: string;
}

const SDCPP_BIN_CANDIDATES = ['/usr/local/bin/sd', '/usr/bin/sd', '/opt/sd.cpp/sd'];
const SD15_WEIGHT_CANDIDATES = [
  '/opt/models/sd15/sd-v1-5.safetensors',
  '/opt/sd.cpp/models/sd-v1-5.safetensors',
];

export function resolveSdcppBinary(env: NodeJS.ProcessEnv = process.env): string | null {
  for (const key of ['SOLOMON_SDCPP_BIN', 'OPEN_GEN_SDCPP_BIN']) {
    const v = env[key];
    if (v && existsSync(v)) return v;
  }
  return SDCPP_BIN_CANDIDATES.find((p) => existsSync(p)) ?? null;
}

function resolveSd15Weights(env: NodeJS.ProcessEnv): string | null {
  for (const key of ['SOLOMON_SD15_WEIGHTS', 'OPEN_GEN_SD15_WEIGHTS']) {
    const v = env[key];
    if (v && existsSync(v)) return v;
  }
  return SD15_WEIGHT_CANDIDATES.find((p) => existsSync(p)) ?? null;
}

/** Truthful readiness probe for the local raster lane. Never asserts a render is possible
 *  from anything but the real presence of the binary, the SD1.5 weights, and ffmpeg. */
export function sdcppRasterReadiness(env: NodeJS.ProcessEnv = process.env): SdcppRasterReadiness {
  const sdcpp = resolveSdcppBinary(env);
  const weights = resolveSd15Weights(env);
  const ffmpeg = resolveFfmpeg(env);
  if (!sdcpp) return { ready: false, sdcpp, weights, ffmpeg, reason: 'sd.cpp binary not found (set SOLOMON_SDCPP_BIN or install stable-diffusion.cpp).' };
  if (!weights) return { ready: false, sdcpp, weights, ffmpeg, reason: 'SD1.5 weights not found (set SOLOMON_SD15_WEIGHTS).' };
  if (!ffmpeg) return { ready: false, sdcpp, weights, ffmpeg, reason: 'ffmpeg not found for the lanczos upscale step (set SOLOMON_FFMPEG_BIN).' };
  return { ready: true, sdcpp, weights, ffmpeg, reason: 'sd.cpp + SD1.5 weights + ffmpeg present; local raster lane ready.' };
}

export interface SdcppGenerateArgs { bin: string; weights: string; request: OpenGenRenderRequest; lowres: number; output: string }
export interface LanczosUpscaleArgs { ffmpeg: string; input: string; output: string; width: number; height: number }

export interface SdcppRasterExecutorDeps {
  /** Injected for tests; defaults to a real, offline-first readiness probe. */
  readiness?: SdcppRasterReadiness;
  /** Injected for tests; defaults to a real stable-diffusion.cpp txt2img invocation. */
  runSdcpp?: (args: SdcppGenerateArgs) => Promise<void>;
  /** Injected for tests; defaults to a real ffmpeg lanczos upscale. */
  runLanczos?: (args: LanczosUpscaleArgs) => Promise<void>;
}

async function defaultRunSdcpp({ bin, weights, request, lowres, output }: SdcppGenerateArgs): Promise<void> {
  // stable-diffusion.cpp txt2img; deterministic by seed. No network — the local governed lane.
  // A GB-class UNet/VAE spike: an sd-raster job that always serializes through the heavy slot.
  await runAdmittedHeavyJob({ kind: 'sd-raster', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.sdRaster, owner: 'sdcpp-raster-lane', maxHoldMs: 31 * 60_000 }, () => execFileAsync(bin, [
    '-M', 'txt2img',
    '-m', weights,
    '-p', request.prompt,
    '-W', String(lowres),
    '-H', String(lowres),
    '--seed', String(request.seed),
    '--steps', String(request.steps),
    '-o', output,
  ], { timeout: 30 * 60_000, maxBuffer: 8_000_000 }));
}

/** Lanczos single-frame upscale through the admitted ffmpeg-encode door (shared with the FLUX lane). */
export async function runLanczosUpscale({ ffmpeg, input, output, width, height }: LanczosUpscaleArgs): Promise<void> {
  // Same lanczos baseline the video delivery lane uses, applied to a single frame.
  const filter = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
  await runAdmittedHeavyJob({ kind: 'ffmpeg-encode', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode, owner: 'sdcpp-raster-lane:lanczos' }, () => execFileAsync(ffmpeg, [
    '-y', '-hide_banner', '-loglevel', 'error', '-i', input,
    '-vf', filter, '-frames:v', '1', output,
  ], { timeout: 10 * 60_000, maxBuffer: 8_000_000 }));
}

/** Build the built-in local raster executor: sd.cpp low-res generate -> lanczos upscale.
 *  Readiness must be checked before dispatch; the guard here exists so the lane can never
 *  fabricate an image if invoked while not ready — it throws honestly instead. */
export function createSdcppRasterExecutor(deps: SdcppRasterExecutorDeps = {}): OpenGenExecutor {
  return async (request, context) => {
    const readiness = deps.readiness ?? sdcppRasterReadiness();
    if (!readiness.ready || !readiness.sdcpp || !readiness.weights || !readiness.ffmpeg) {
      throw new Error(`SDCPP_RASTER_NOT_READY: ${readiness.reason}`);
    }
    const laneDir = join(context.outDir, 'raster');
    mkdirSync(laneDir, { recursive: true });
    const stem = context.inputHash.slice(0, 16);
    const lowresPath = join(laneDir, `lowres-${stem}.png`);
    const deliveredPath = join(laneDir, request.outputName.endsWith('.png') ? request.outputName : `${request.outputName}.png`);
    const lowres = Math.max(1, Math.min(SDCPP_LOWRES_FLOOR, request.width, request.height));
    const runSdcpp = deps.runSdcpp ?? defaultRunSdcpp;
    const runLanczos = deps.runLanczos ?? runLanczosUpscale;
    await runSdcpp({ bin: readiness.sdcpp, weights: readiness.weights, request, lowres, output: lowresPath });
    await runLanczos({ ffmpeg: readiness.ffmpeg, input: lowresPath, output: deliveredPath, width: request.width, height: request.height });
    return { filePath: deliveredPath, mimeType: 'image/png' };
  };
}
