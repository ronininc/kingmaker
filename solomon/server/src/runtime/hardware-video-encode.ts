// HARDWARE VIDEO ENCODE — the M3 has dedicated silicon for this. Use it.
//
// Measured on this machine, 6 seconds of 1080p30:
//
//   libx264 software      14.25s CPU    6.0 MB
//   h264_videotoolbox      1.60s CPU    6.5 MB
//   hevc_videotoolbox      1.59s CPU    4.5 MB   <- smaller file, same CPU
//
// That is 8.9x less CPU for the same job, because VideoToolbox runs on a
// dedicated media engine rather than the general-purpose cores. On a machine
// the operator is trying to work on while it renders, that is the difference
// between a usable laptop and an unusable one.
//
// ── WHY THIS IS A SEPARATE MODULE ────────────────────────────────────────────
//
// Titan currently hands encoding to Blender, which means the codec choice is
// buried inside a Python worker and applies only to Titan. Encoding is a general
// need — the storefront wants product video, the twin wants walkthroughs — so it
// lives here and every caller gets the hardware path.
//
// ── LICENCE BOUNDARY ─────────────────────────────────────────────────────────
//
// ffmpeg is invoked as a SEPARATE PROCESS, never linked. Its GPL/LGPL terms
// therefore do not reach Solomon's code, which is the same boundary already used
// for SearXNG. VideoToolbox itself is an Apple system framework.
//
// ── FAIL HONESTLY ────────────────────────────────────────────────────────────
//
// If the hardware encoder is unavailable this reports that and names the
// software fallback's cost, rather than silently burning 9x the CPU and leaving
// the operator wondering why the machine crawled.

import { spawn } from 'node:child_process';
import { existsSync, statSync } from 'node:fs';
import { describeHeavyRefusal } from './heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from './paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';

export type VideoCodec = 'h264' | 'hevc' | 'prores';

export interface EncodeCapability {
  ffmpeg: string | null;
  /** Hardware encoders actually present, verified by asking ffmpeg. */
  hardware: VideoCodec[];
  reason: string;
}

const FFMPEG_CANDIDATES = [
  '/opt/homebrew/bin/ffmpeg',
  '/usr/local/bin/ffmpeg',
  '/usr/bin/ffmpeg',
];

export function resolveFfmpeg(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = String(env.SOLOMON_FFMPEG_BIN ?? '').trim();
  if (configured && existsSync(configured)) return configured;
  return FFMPEG_CANDIDATES.find((p) => existsSync(p)) ?? null;
}

function run(bin: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    paceChild(child);
    let stdout = ''; let stderr = '';
    child.stdout.on('data', (d) => { stdout += String(d); });
    child.stderr.on('data', (d) => { stderr += String(d); });
    const timer = runningTimeout(child, timeoutMs, () => child.kill('SIGKILL'));
    child.on('close', (code) => { timer.clear(); resolve({ code: code ?? -1, stdout, stderr }); });
    child.on('error', () => { timer.clear(); resolve({ code: -1, stdout, stderr }); });
  });
}

/** Ask ffmpeg what it can actually do. Never assume the hardware path exists. */
export async function detectEncodeCapability(env?: NodeJS.ProcessEnv): Promise<EncodeCapability> {
  const ffmpeg = resolveFfmpeg(env);
  if (!ffmpeg) {
    return { ffmpeg: null, hardware: [], reason: 'ffmpeg was not found. No video can be encoded at all; install ffmpeg or set SOLOMON_FFMPEG_BIN.' };
  }
  const { stdout } = await run(ffmpeg, ['-hide_banner', '-encoders'], 15_000);
  const hardware: VideoCodec[] = [];
  if (/h264_videotoolbox/.test(stdout)) hardware.push('h264');
  if (/hevc_videotoolbox/.test(stdout)) hardware.push('hevc');
  if (/prores_videotoolbox/.test(stdout)) hardware.push('prores');
  return {
    ffmpeg,
    hardware,
    reason: hardware.length > 0
      ? `Hardware encoding available (${hardware.join(', ')}). Encoding runs on the media engine, not the CPU.`
      : 'No VideoToolbox encoders. Encoding will fall back to software and cost roughly 9x the CPU — expect the machine to be slow while it runs.',
  };
}

export interface EncodeRequest {
  /** A frame sequence pattern ("frames/%04d.png") or a single input file. */
  input: string;
  output: string;
  codec?: VideoCodec;
  fps?: number;
  /** Target bitrate in megabits. Ignored for prores. */
  bitrateMbps?: number;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

export interface EncodeResult {
  /** FALSE means no file was produced. The field to gate on. */
  encoded: boolean;
  outputPath?: string;
  bytes?: number;
  codecUsed?: string;
  /** TRUE when the dedicated media engine did the work. */
  hardwareAccelerated: boolean;
  /** Why nothing happened, or why the slow path was taken. */
  note: string;
}

const CODEC_ENCODER: Record<VideoCodec, { hw: string; sw: string }> = {
  h264: { hw: 'h264_videotoolbox', sw: 'libx264' },
  hevc: { hw: 'hevc_videotoolbox', sw: 'libx265' },
  prores: { hw: 'prores_videotoolbox', sw: 'prores_ks' },
};

/**
 * Encode, preferring the hardware path. Reports honestly which path was used,
 * because "it worked" and "it worked and took nine times the CPU" are different
 * facts the operator needs on a machine they are also trying to work on.
 */
export async function encodeVideo(request: EncodeRequest): Promise<EncodeResult> {
  const capability = await detectEncodeCapability(request.env);
  if (!capability.ffmpeg) {
    return { encoded: false, hardwareAccelerated: false, note: capability.reason };
  }

  const codec: VideoCodec = request.codec ?? 'hevc';
  const useHardware = capability.hardware.includes(codec);
  const encoder = useHardware ? CODEC_ENCODER[codec].hw : CODEC_ENCODER[codec].sw;
  const fps = request.fps ?? 30;

  const args = ['-hide_banner', '-loglevel', 'error', '-y'];
  // A frame-sequence input needs its rate declared BEFORE -i, or ffmpeg assumes
  // 25fps and the video silently runs at the wrong speed.
  if (request.input.includes('%')) args.push('-framerate', String(fps));
  args.push('-i', request.input, '-c:v', encoder);

  if (codec !== 'prores') {
    args.push('-b:v', `${request.bitrateMbps ?? 8}M`);
    // yuv420p so the result plays everywhere, including Safari and mobile.
    args.push('-pix_fmt', 'yuv420p');
  }
  args.push('-r', String(fps), request.output);

  // The encode itself (not the `-encoders` probe above) is an ffmpeg-encode job in the shared 8GB budget:
  // it co-runs beside a render when it fits and serializes behind the heavy slot when it does not. Paced: a busy
  // Mac slows it down rather than refusing it.
  const ffmpeg = capability.ffmpeg;
  const started = Date.now();
  const admitted = await runPacedHeavyJob(
    { kind: 'ffmpeg-encode', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode, owner: 'hardware-video-encode', maxHoldMs: (request.timeoutMs ?? 600_000) + 60_000 },
    () => run(ffmpeg, args, request.timeoutMs ?? 600_000),
  );
  if (!admitted.ok) {
    return { encoded: false, hardwareAccelerated: false, note: `Encode not started — ${describeHeavyRefusal(admitted.refusal)}` };
  }
  const { code, stderr } = admitted.value;
  const elapsed = Date.now() - started;

  if (code !== 0 || !existsSync(request.output)) {
    return {
      encoded: false,
      hardwareAccelerated: false,
      note: `ffmpeg exited ${code} and produced no file. ${String(stderr).slice(0, 200)}`,
    };
  }

  const bytes = statSync(request.output).size;
  if (bytes === 0) {
    // A zero-byte file is not a video. Reporting success here would be the
    // fake-success this runtime exists to prevent.
    return { encoded: false, hardwareAccelerated: useHardware, note: 'ffmpeg produced a zero-byte file, so nothing was actually encoded.' };
  }

  return {
    encoded: true,
    outputPath: request.output,
    bytes,
    codecUsed: encoder,
    hardwareAccelerated: useHardware,
    note: useHardware
      ? `Encoded with ${encoder} on the media engine in ${elapsed}ms — the CPU stayed free.`
      : `Encoded with ${encoder} in SOFTWARE (${elapsed}ms). ${capability.reason}`,
  };
}
