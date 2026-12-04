import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { verifyVideoQuality, type VideoQualityReceipt } from './video-quality-verifier.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';
import { pacedExecFile, runPacedHeavyJobOrThrow } from './paced-heavy-job.js';

export interface VideoDeliveryPolicy {
  mode: 'NATIVE' | '4K_WITH_1080P_FALLBACK' | 'PRESERVE_SOURCE_RESOLUTION';
  preferred: { width: number; height: number; label: '4K' };
  fallback: { width: number; height: number; label: '1080P' };
  upscaleMethod: 'LANCZOS_BASELINE';
  forbidSilentDownscale: true;
}

export interface VideoDeliveryResult {
  schemaVersion: 'solomon-video-delivery-v1';
  status: '4K_UPSCALED_RESOLUTION_ONLY' | 'VERIFIED_1080P_FALLBACK';
  selectedPath: string;
  basePath: string;
  baseSha256: string;
  fallback1080: VideoQualityReceipt;
  preferred4k: VideoQualityReceipt | null;
  preferredFailure: string | null;
  upscaleMethod: 'LANCZOS_BASELINE';
  truthfulQualityLabel: 'UPSCALED_RESOLUTION_ONLY';
}

type FfmpegRunner = (input: string, output: string, width: number, height: number) => Promise<void>;

export function enforceSourceResolutionPreservation(receipt: VideoQualityReceipt): VideoQualityReceipt {
  if (receipt.source && (receipt.output.width < receipt.source.width || receipt.output.height < receipt.source.height)) {
    receipt.correctionRequired = true;
    if (!receipt.correctionReasons.includes('SOURCE_RESOLUTION_WAS_DOWNSCALED')) receipt.correctionReasons.push('SOURCE_RESOLUTION_WAS_DOWNSCALED');
  }
  return receipt;
}

async function defaultFfmpegRunner(input: string, output: string, width: number, height: number): Promise<void> {
  const filter = `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black,setsar=1`;
  // A lanczos upscale + libx264 re-encode is an ffmpeg-encode job in the shared 8GB budget; a 4K target
  // carries ~2x the frame buffers. Paced: a busy Mac slows it and a full slot makes it wait; its 30 min limit
  // counts running time. A refusal that remains (CONFIG_HOLD) throws (the caller records it as the delivery failure).
  const estimatedMb = width * height >= 3840 * 2160 ? HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode * 2 : HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode;
  await runPacedHeavyJobOrThrow({ kind: 'ffmpeg-encode', estimatedMb, owner: `video-delivery-upscaler:${width}x${height}`, maxHoldMs: 31 * 60_000 }, () => pacedExecFile('ffmpeg', [
    '-y', '-hide_banner', '-loglevel', 'error', '-i', input,
    '-map', '0:v:0', '-map', '0:a?', '-vf', filter,
    '-c:v', 'libx264', '-preset', 'fast', '-crf', '18', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output,
  ], { timeout: 30 * 60_000, maxBuffer: 8_000_000 }));
}

function validateTarget(receipt: VideoQualityReceipt, width: number, height: number, label: string): void {
  if (receipt.output.width !== width || receipt.output.height !== height) throw new Error(`${label}_DIMENSIONS_INVALID:${receipt.output.width}x${receipt.output.height}`);
  if (receipt.output.frames < 2 || receipt.temporalDifference.samples < 1 || receipt.correctionRequired) throw new Error(`${label}_QUALITY_GATE_FAILED:${receipt.correctionReasons.join(',')}`);
}

export async function deliverEightGbMacVideo(input: {
  basePath: string;
  runDir: string;
  baseQuality: VideoQualityReceipt;
  policy: VideoDeliveryPolicy;
  runFfmpeg?: FfmpegRunner;
}): Promise<{ result: VideoDeliveryResult; receiptPath: string }> {
  if (input.policy.mode !== '4K_WITH_1080P_FALLBACK') throw new Error('VIDEO_DELIVERY_POLICY_NOT_APPLICABLE');
  const deliveryDir = join(input.runDir, 'delivery');
  mkdirSync(deliveryDir, { recursive: true });
  const runFfmpeg = input.runFfmpeg ?? defaultFfmpegRunner;
  const fallbackPath = join(deliveryDir, 'verified-1080p.mp4');
  await runFfmpeg(input.basePath, fallbackPath, input.policy.fallback.width, input.policy.fallback.height);
  const fallback1080 = await verifyVideoQuality({ outputPath: fallbackPath });
  validateTarget(fallback1080, input.policy.fallback.width, input.policy.fallback.height, 'VIDEO_1080P');

  const preferredPath = join(deliveryDir, 'preferred-4k.mp4');
  let preferred4k: VideoQualityReceipt | null = null;
  let preferredFailure: string | null = null;
  try {
    await runFfmpeg(fallbackPath, preferredPath, input.policy.preferred.width, input.policy.preferred.height);
    preferred4k = await verifyVideoQuality({ outputPath: preferredPath });
    validateTarget(preferred4k, input.policy.preferred.width, input.policy.preferred.height, 'VIDEO_4K');
  } catch (error) {
    preferredFailure = error instanceof Error ? error.message : 'VIDEO_4K_DELIVERY_FAILED';
    preferred4k = null;
  }

  const result: VideoDeliveryResult = {
    schemaVersion: 'solomon-video-delivery-v1',
    status: preferred4k ? '4K_UPSCALED_RESOLUTION_ONLY' : 'VERIFIED_1080P_FALLBACK',
    selectedPath: preferred4k ? preferredPath : fallbackPath,
    basePath: input.basePath,
    baseSha256: input.baseQuality.outputSha256,
    fallback1080,
    preferred4k,
    preferredFailure,
    upscaleMethod: input.policy.upscaleMethod,
    truthfulQualityLabel: 'UPSCALED_RESOLUTION_ONLY',
  };
  const receiptPath = join(deliveryDir, 'video-delivery-receipt.json');
  writeFileSync(receiptPath, `${JSON.stringify(result, null, 2)}\n`);
  return { result, receiptPath };
}
