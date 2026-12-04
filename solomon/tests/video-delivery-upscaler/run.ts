#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deliverEightGbMacVideo, enforceSourceResolutionPreservation, type VideoDeliveryPolicy } from '../../server/src/runtime/video-delivery-upscaler.js';
import { verifyVideoQuality } from '../../server/src/runtime/video-quality-verifier.js';
import { resolveFfmpeg } from '../../server/src/runtime/hardware-video-encode.js';

// Host/env-bound prerequisite: this proof upscales and re-encodes real video with a
// native ffmpeg binary. When ffmpeg is absent the proof self-skips (exit 2 = SKIP, see
// tests/run-all-status.ts) so the matrix reports DEFERRED rather than a fake PASS or an
// inflated FAIL. With ffmpeg present every assertion below still runs and must pass.
const ffmpegBin = resolveFfmpeg();

const policy: VideoDeliveryPolicy = {
  mode: '4K_WITH_1080P_FALLBACK',
  preferred: { width: 3840, height: 2160, label: '4K' },
  fallback: { width: 1920, height: 1080, label: '1080P' },
  upscaleMethod: 'LANCZOS_BASELINE',
  forbidSilentDownscale: true,
};

const scale = async (input: string, output: string, width: number, height: number) => {
  execFileSync(ffmpegBin!, ['-y', '-hide_banner', '-loglevel', 'error', '-i', input, '-vf', `scale=${width}:${height}:force_original_aspect_ratio=decrease:flags=lanczos,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:black`, '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '24', '-pix_fmt', 'yuv420p', output]);
};

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'solomon-video-delivery-'));
  const base = join(root, 'base.mp4');
  if (!ffmpegBin) {
    console.log('SKIP video-delivery-upscaler: ffmpeg not found; install ffmpeg or set SOLOMON_FFMPEG_BIN to run this proof.');
    process.exit(2);
  }
  execFileSync(ffmpegBin, ['-y', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=320x192:rate=8:duration=1', '-pix_fmt', 'yuv420p', base]);
  const baseQuality = await verifyVideoQuality({ outputPath: base });

  const delivered = await deliverEightGbMacVideo({ basePath: base, runDir: join(root, 'success'), baseQuality, policy, runFfmpeg: scale });
  assert.equal(delivered.result.status, '4K_UPSCALED_RESOLUTION_ONLY');
  assert.equal(delivered.result.preferred4k?.output.width, 3840);
  assert.equal(delivered.result.preferred4k?.output.height, 2160);
  assert.equal(delivered.result.fallback1080.output.width, 1920);
  assert.equal(delivered.result.truthfulQualityLabel, 'UPSCALED_RESOLUTION_ONLY');

  const fallback = await deliverEightGbMacVideo({
    basePath: base, runDir: join(root, 'fallback'), baseQuality, policy,
    runFfmpeg: async (input, output, width, height) => {
      if (width === 3840) throw new Error('SIMULATED_4K_CAPACITY_FAILURE');
      await scale(input, output, width, height);
    },
  });
  assert.equal(fallback.result.status, 'VERIFIED_1080P_FALLBACK');
  assert.equal(fallback.result.fallback1080.output.width, 1920);
  assert.match(fallback.result.preferredFailure ?? '', /SIMULATED_4K_CAPACITY_FAILURE/);
  const downscaled = enforceSourceResolutionPreservation({
    ...baseQuality,
    source: { ...baseQuality.output, width: 3840, height: 2160 },
    output: { ...baseQuality.output, width: 720, height: 420 },
    correctionRequired: false,
    correctionReasons: [],
  });
  assert.equal(downscaled.correctionRequired, true);
  assert.deepEqual(downscaled.correctionReasons, ['SOURCE_RESOLUTION_WAS_DOWNSCALED']);
  console.log('VIDEO_DELIVERY_UPSCALER PASS · verified 1080p preservation, attempted 4K delivery, truthful labeling, and automatic fallback proven');
}

void main();
