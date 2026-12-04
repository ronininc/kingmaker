import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, unlinkSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { transcribeLocal } from '../runtime/voice/local-voice-sidecar.js';
import { describeHeavyRefusal } from '../runtime/heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from '../runtime/paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from '../runtime/heavy-slot-manager.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import type { MetadataResult } from './metadata-extractor.js';

interface MediaProbe {
  format?: {
    duration?: string;
    bit_rate?: string;
    format_name?: string;
  };
  streams?: Array<{
    codec_type?: 'video' | 'audio' | string;
    codec_name?: string;
    width?: number;
    height?: number;
    r_frame_rate?: string;
    channels?: number;
    sample_rate?: string;
  }>;
}

export interface MediaEvidenceResult extends MetadataResult {
  /** Local transcript derived from the intentionally uploaded source, when a local STT lane is installed. */
  extractedText: string | null;
}

const MAX_CAPTURE_DURATION_SECONDS = 3_600;
const MAX_TRANSCRIPTION_DURATION_SECONDS = 900;
const MAX_CONCURRENT_MEDIA_EXTRACTIONS = 2;
const MAX_QUEUED_MEDIA_EXTRACTIONS = 16;
const LOCAL_MEDIA_PROTOCOLS = 'file,pipe';
let activeExtractions = 0;
const extractionWaiters: Array<() => void> = [];

async function withExtractionSlot<T>(work: () => Promise<T>): Promise<T> {
  if (activeExtractions >= MAX_CONCURRENT_MEDIA_EXTRACTIONS) {
    if (extractionWaiters.length >= MAX_QUEUED_MEDIA_EXTRACTIONS) {
      throw new Error('MEDIA_EXTRACTION_QUEUE_FULL');
    }
    await new Promise<void>((resolveWaiter) => extractionWaiters.push(resolveWaiter));
  } else {
    activeExtractions += 1;
  }
  try {
    return await work();
  } finally {
    const next = extractionWaiters.shift();
    if (next) next();
    else activeExtractions -= 1;
  }
}

export function mediaEvidenceExtractionCapacity(): {
  active: number;
  queued: number;
  concurrencyLimit: number;
  queueLimit: number;
} {
  return {
    active:activeExtractions,
    queued:extractionWaiters.length,
    concurrencyLimit:MAX_CONCURRENT_MEDIA_EXTRACTIONS,
    queueLimit:MAX_QUEUED_MEDIA_EXTRACTIONS,
  };
}

function executable(name: 'ffmpeg' | 'ffprobe'): string | null {
  for (const candidate of [
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
    `/usr/bin/${name}`,
  ]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function run(file: string, args: string[], timeoutMs: number): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolveRun) => {
    // Running-time timeout: inside a paced job, time the pacer held the child paused does not count.
    const child = execFile(file, args, { maxBuffer: 4 * 1024 * 1024, windowsHide: true }, (error, stdout, stderr) => {
      timer.clear();
      resolveRun({ code: error ? 1 : 0, stdout: String(stdout), stderr: String(stderr) });
    });
    paceChild(child);
    const timer = runningTimeout(child, timeoutMs, () => child.kill('SIGTERM'));
  });
}

/** An ffmpeg decode (frame grab / audio extract) admitted as an ffmpeg-encode job in the shared 8GB
 *  budget — decode-only, so charged at half an encode. Paced: a busy Mac slows it down and a full slot makes
 *  it wait, never refuses it. A refusal that remains (CONFIG_HOLD) reads as a failed run with the reason,
 *  which the callers below already report honestly (FAILED_OR_OUT_OF_BOUNDS / AUDIO_DECODE_FAILED). */
async function runAdmittedFfmpeg(file: string, args: string[], timeoutMs: number, owner: string): Promise<{ code: number; stdout: string; stderr: string }> {
  const admitted = await runPacedHeavyJob(
    { kind: 'ffmpeg-encode', estimatedMb: Math.ceil(HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode / 2), owner },
    () => run(file, args, timeoutMs),
  );
  return admitted.ok ? admitted.value : { code: 1, stdout: '', stderr: describeHeavyRefusal(admitted.refusal) };
}

function governedMediaPath(filePath: string): string {
  const absolute = resolve(filePath);
  const root = realpathSync(resolve(getDataRoot()));
  if (!existsSync(absolute)) {
    throw new Error('MEDIA_SOURCE_NOT_FOUND');
  }
  const real = realpathSync(absolute);
  if (real !== root && !real.startsWith(`${root}${sep}`)) {
    throw new Error('MEDIA_SOURCE_OUTSIDE_GOVERNED_DATA_ROOT');
  }
  if (!statSync(real).isFile()) {
    throw new Error('MEDIA_SOURCE_NOT_FOUND');
  }
  return real;
}

function evidenceDirectory(tenantId: string, fileId: string): string {
  const tenantKey = createHash('sha256').update(tenantId).digest('hex').slice(0, 24);
  const safeFileId = fileId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 120) || 'unknown-file';
  return join(getDataRoot(), 'media-evidence', tenantKey, safeFileId);
}

function digest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function artifactRef(path: string): string {
  const ref = relative(resolve(getDataRoot()), resolve(path)).replace(/\\/g, '/');
  if (!ref || ref === '..' || ref.startsWith('../')) throw new Error('MEDIA_ARTIFACT_OUTSIDE_GOVERNED_DATA_ROOT');
  return ref;
}

function sanitizedDiagnostic(value: string, source: string): string {
  const root = resolve(getDataRoot());
  return value
    .replaceAll(source, '[governed-media-source]')
    .replaceAll(root, '[governed-data-root]')
    .replace(/(?:\/[A-Za-z0-9._-]+){2,}/g, '[local-path]')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

function rate(value: string | undefined): number | null {
  if (!value) return null;
  const [numerator, denominator = '1'] = value.split('/');
  const result = Number(numerator) / Number(denominator);
  return Number.isFinite(result) ? Number(result.toFixed(3)) : null;
}

function uniqueCaptureTimes(durationSeconds: number): number[] {
  const end = Math.max(0, durationSeconds - 0.1);
  return [...new Set([0, durationSeconds / 2, end].map((value) => Number(value.toFixed(3))))];
}

/**
 * Turn an intentionally uploaded audio/video source into locally derived evidence.
 * No cloud model is called. ffprobe supplies stream facts, ffmpeg supplies bounded
 * frame samples, and the existing local STT lane is used only when installed.
 */
async function extractMediaEvidenceWithinSlot(input: {
  filePath: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  tenantId: string;
  fileId: string;
}): Promise<MediaEvidenceResult> {
  const source = governedMediaPath(input.filePath);
  const label = input.mimeType.startsWith('audio/') ? 'Audio' : 'Video';
  const fallbackMetadata: Record<string, unknown> = {
    format: (input.filename.split('.').pop() || 'unknown').toUpperCase(),
    mediaType: label.toLowerCase(),
    sizeBytes: input.sizeBytes,
    sourceDigest: digest(source),
    extractionMode: 'LOCAL_ONLY',
  };
  const ffprobe = executable('ffprobe');
  const ffmpeg = executable('ffmpeg');
  if (!ffprobe) {
    return {
      summary: `${label} file: ${basename(input.filename)}, ${(input.sizeBytes / 1_048_576).toFixed(1)}MB — stored; local probe unavailable`,
      metadata: { ...fallbackMetadata, probeState: 'UNAVAILABLE', frameExtractionState: 'UNAVAILABLE', transcriptionState: 'UNAVAILABLE' },
      parseNotes: 'Media was cataloged, but ffprobe is not installed. No stream, frame, or transcript evidence is claimed.',
      hasUsefulMetadata: true,
      extractedText: null,
    };
  }

  const probeRun = await run(ffprobe, [
    '-v', 'error', '-protocol_whitelist', LOCAL_MEDIA_PROTOCOLS,
    '-show_streams', '-show_format', '-of', 'json', source,
  ], 15_000);
  if (probeRun.code !== 0) {
    return {
      summary: `${label} file: ${basename(input.filename)} — stored; stream probe failed`,
      metadata: { ...fallbackMetadata, probeState: 'FAILED', frameExtractionState: 'NOT_RUN', transcriptionState: 'NOT_RUN' },
      parseNotes: `ffprobe could not validate this media container: ${sanitizedDiagnostic(probeRun.stderr, source) || 'no diagnostic returned'}`,
      hasUsefulMetadata: true,
      extractedText: null,
    };
  }

  let probe: MediaProbe;
  try {
    probe = JSON.parse(probeRun.stdout) as MediaProbe;
  } catch {
    throw new Error('MEDIA_PROBE_RETURNED_INVALID_JSON');
  }
  const durationSeconds = Number(probe.format?.duration ?? 0);
  const video = probe.streams?.find((stream) => stream.codec_type === 'video');
  const audio = probe.streams?.find((stream) => stream.codec_type === 'audio');
  const metadata: Record<string, unknown> = {
    ...fallbackMetadata,
    probeState: 'EXTRACTED',
    container: probe.format?.format_name ?? null,
    durationSeconds: Number.isFinite(durationSeconds) ? durationSeconds : null,
    bitRate: Number(probe.format?.bit_rate ?? 0) || null,
    video: video ? {
      codec: video.codec_name ?? null,
      width: video.width ?? null,
      height: video.height ?? null,
      frameRate: rate(video.r_frame_rate),
    } : null,
    audio: audio ? {
      codec: audio.codec_name ?? null,
      channels: audio.channels ?? null,
      sampleRate: Number(audio.sample_rate ?? 0) || null,
    } : null,
  };
  const evidenceDir = evidenceDirectory(input.tenantId, input.fileId);
  mkdirSync(evidenceDir, { recursive: true });

  const frames: Array<{ artifactRef: string; timestampSeconds: number; sha256: string; bytes: number }> = [];
  if (video && ffmpeg && durationSeconds > 0 && durationSeconds <= MAX_CAPTURE_DURATION_SECONDS) {
    for (const [index, timestampSeconds] of uniqueCaptureTimes(durationSeconds).entries()) {
      const path = join(evidenceDir, `frame-${index + 1}.jpg`);
      const frameRun = await runAdmittedFfmpeg(ffmpeg, [
        '-nostdin', '-y', '-v', 'error', '-protocol_whitelist', LOCAL_MEDIA_PROTOCOLS,
        '-ss', String(timestampSeconds), '-i', source,
        '-frames:v', '1', '-vf', 'scale=1280:-2:force_original_aspect_ratio=decrease', '-q:v', '3', path,
      ], 30_000, 'media-evidence-extractor:frame');
      if (frameRun.code === 0 && existsSync(path) && statSync(path).size > 0) {
        frames.push({ artifactRef:artifactRef(path), timestampSeconds, sha256: digest(path), bytes: statSync(path).size });
      } else if (existsSync(path)) {
        unlinkSync(path);
      }
    }
  }
  metadata.frameExtractionState = frames.length ? 'EXTRACTED' : ffmpeg && video ? 'FAILED_OR_OUT_OF_BOUNDS' : 'UNAVAILABLE_OR_NOT_APPLICABLE';
  metadata.frames = frames;

  let extractedText: string | null = null;
  let transcriptionState = audio ? 'UNAVAILABLE' : 'NOT_APPLICABLE';
  let transcriptionLane: string | null = null;
  if (audio && ffmpeg && durationSeconds > 0 && durationSeconds <= MAX_TRANSCRIPTION_DURATION_SECONDS) {
    const wavPath = join(evidenceDir, 'transcription-input.wav');
    try {
      const audioRun = await runAdmittedFfmpeg(ffmpeg, [
        '-nostdin', '-y', '-v', 'error', '-protocol_whitelist', LOCAL_MEDIA_PROTOCOLS,
        '-i', source, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wavPath,
      ], 60_000, 'media-evidence-extractor:audio');
      if (audioRun.code === 0 && existsSync(wavPath)) {
        const transcription = await transcribeLocal(wavPath, { timeoutMs: 120_000 });
        if (transcription.ok && transcription.transcript?.trim()) {
          extractedText = transcription.transcript.trim().slice(0, 120_000);
          transcriptionState = 'EXTRACTED';
          transcriptionLane = transcription.lane;
        } else {
          transcriptionState = 'LOCAL_STT_UNAVAILABLE_OR_FAILED';
        }
      } else {
        transcriptionState = 'AUDIO_DECODE_FAILED';
      }
    } finally {
      if (existsSync(wavPath)) unlinkSync(wavPath);
    }
  } else if (audio && durationSeconds > MAX_TRANSCRIPTION_DURATION_SECONDS) {
    transcriptionState = 'SKIPPED_DURATION_LIMIT';
  }
  metadata.transcriptionState = transcriptionState;
  metadata.transcriptionLane = transcriptionLane;
  metadata.transcriptDigest = extractedText ? createHash('sha256').update(extractedText).digest('hex') : null;

  const facts = [
    Number.isFinite(durationSeconds) && durationSeconds > 0 ? `${durationSeconds.toFixed(2)}s` : 'duration unavailable',
    video?.width && video?.height ? `${video.width}×${video.height}` : null,
    frames.length ? `${frames.length} sampled frame${frames.length === 1 ? '' : 's'}` : null,
    extractedText ? 'local transcript extracted' : null,
  ].filter(Boolean);
  return {
    summary: `${label} evidence: ${basename(input.filename)} — ${facts.join(', ')}`,
    metadata,
    parseNotes: `Local ffprobe stream metadata extracted; ${frames.length ? `${frames.length} bounded frame samples extracted` : 'no frame samples extracted'}; transcription=${transcriptionState}. No cloud media service was called.`,
    hasUsefulMetadata: true,
    extractedText,
  };
}

export async function extractMediaEvidence(input: {
  filePath: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  tenantId: string;
  fileId: string;
}): Promise<MediaEvidenceResult> {
  return withExtractionSlot(() => extractMediaEvidenceWithinSlot(input));
}

export function removeMediaEvidence(tenantId: string, fileId: string): boolean {
  const directory = evidenceDirectory(tenantId, fileId);
  if (!existsSync(directory)) return false;
  rmSync(directory, { recursive: true, force: true });
  return !existsSync(directory);
}
