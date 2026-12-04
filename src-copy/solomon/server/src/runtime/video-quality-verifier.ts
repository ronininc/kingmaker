import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';
import { pacedExecFile, runPacedHeavyJobOrThrow } from './paced-heavy-job.js';

// Each decode pass runs through pacedExecFile: paced with the job, its timeout counting running time only.
const limits = { timeout: 180_000, maxBuffer: 8_000_000 } as const;

export interface VideoQualityReceipt {
  schemaVersion: 'solomon-video-quality-v1';
  outputSha256: string;
  sourceSha256: string | null;
  output: { width: number; height: number; durationSeconds: number; frames: number; frameRate: number };
  source: { width: number; height: number; durationSeconds: number; frames: number; frameRate: number } | null;
  shotBoundariesSeconds: number[];
  sourceShotBoundariesSeconds: number[];
  temporalDifference: { mean: number | null; peak: number | null; samples: number };
  sourceOutputSsim: number | null;
  preservationThreshold: number | null;
  preservationPassed: boolean | null;
  correctionRequired: boolean;
  correctionReasons: string[];
}

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function rate(value: string | undefined): number {
  if (!value) return 0;
  const [numerator = 0, denominator = 1] = value.split('/').map(Number);
  return denominator ? numerator / denominator : 0;
}

async function probe(path: string) {
  const { stdout } = await pacedExecFile('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=width,height,avg_frame_rate,nb_read_frames,duration', '-of', 'json', path], limits);
  const stream = JSON.parse(stdout).streams?.[0] ?? {};
  const frameRate = rate(stream.avg_frame_rate);
  const reportedDuration = Number(stream.duration ?? 0);
  const frames = Number(stream.nb_read_frames ?? Math.round(reportedDuration * frameRate));
  const durationSeconds = reportedDuration > 0 ? reportedDuration : frameRate > 0 ? frames / frameRate : 0;
  return { width: Number(stream.width ?? 0), height: Number(stream.height ?? 0), durationSeconds, frames, frameRate };
}

async function shotBoundaries(path: string): Promise<number[]> {
  const result = await pacedExecFile('ffmpeg', ['-hide_banner', '-i', path, '-vf', "select='gt(scene,0.35)',showinfo", '-an', '-f', 'null', '-'], limits).catch((error: { stderr?: string }) => ({ stdout:'', stderr:error.stderr ?? '' }));
  return [...String(result.stderr).matchAll(/pts_time:([0-9.]+)/g)].map((match) => Number(match[1])).filter(Number.isFinite);
}

async function temporalDifference(path: string) {
  const result = await pacedExecFile('ffmpeg', ['-hide_banner', '-i', path, '-vf', 'tblend=all_mode=difference,signalstats,metadata=print', '-an', '-f', 'null', '-'], limits).catch((error: { stdout?: string; stderr?: string }) => ({ stdout:error.stdout ?? '', stderr:error.stderr ?? '' }));
  const values = [...`${result.stdout}\n${result.stderr}`.matchAll(/lavfi\.signalstats\.YAVG=([0-9.]+)/g)].map((match) => Number(match[1])).filter(Number.isFinite);
  return { mean: values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null, peak: values.length ? Math.max(...values) : null, samples: values.length };
}

async function ssim(sourcePath: string, outputPath: string, source: Awaited<ReturnType<typeof probe>>): Promise<number | null> {
  const fps = Math.max(1, Math.min(60, source.frameRate || 24));
  const filter = `[0:v]fps=${fps},scale=${source.width}:${source.height},format=yuv420p[a];[1:v]fps=${fps},scale=${source.width}:${source.height},format=yuv420p[b];[a][b]ssim`;
  const result = await pacedExecFile('ffmpeg', ['-hide_banner', '-i', sourcePath, '-i', outputPath, '-filter_complex', filter, '-shortest', '-an', '-f', 'null', '-'], limits).catch((error: { stderr?: string }) => ({ stdout:'', stderr:error.stderr ?? '' }));
  const matches = [...String(result.stderr).matchAll(/All:([0-9.]+)/g)];
  return matches.length ? Number(matches.at(-1)?.[1]) : null;
}

export async function verifyVideoQuality(input: { outputPath: string; sourcePath?: string; preservationThreshold?: number }): Promise<VideoQualityReceipt> {
  if (!existsSync(input.outputPath)) throw new Error('VIDEO_QUALITY_OUTPUT_NOT_FOUND');
  if (input.sourcePath && !existsSync(input.sourcePath)) throw new Error('VIDEO_QUALITY_SOURCE_NOT_FOUND');
  // The analysis runs up to four ffmpeg decode passes in PARALLEL (scene cuts x2, temporal diff, SSIM).
  // Decode-only to a null muxer costs about half an encode each; the whole batch is one ffmpeg-encode
  // lease in the shared 8GB budget, paced: a busy Mac slows the passes and a full slot makes them wait. A refusal
  // that remains (CONFIG_HOLD, a cancel) throws before any decoder starts.
  const passes = input.sourcePath ? 4 : 2;
  return runPacedHeavyJobOrThrow(
    { kind: 'ffmpeg-encode', estimatedMb: Math.ceil(passes * HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode / 2), owner: 'video-quality-verifier' },
    () => analyzeVideoQuality(input),
  );
}

async function analyzeVideoQuality(input: { outputPath: string; sourcePath?: string; preservationThreshold?: number }): Promise<VideoQualityReceipt> {
  const output = await probe(input.outputPath);
  const source = input.sourcePath ? await probe(input.sourcePath) : null;
  const [boundaries, sourceBoundaries, temporal, similarity] = await Promise.all([
    shotBoundaries(input.outputPath),
    input.sourcePath ? shotBoundaries(input.sourcePath) : Promise.resolve([]),
    temporalDifference(input.outputPath),
    input.sourcePath && source ? ssim(input.sourcePath, input.outputPath, source) : Promise.resolve(null),
  ]);
  const threshold = similarity === null ? null : Math.max(0, Math.min(1, input.preservationThreshold ?? 0.55));
  const preservationPassed = similarity === null || threshold === null ? null : similarity >= threshold;
  const correctionReasons: string[] = [];
  if (output.frames < 2) correctionReasons.push('OUTPUT_HAS_INSUFFICIENT_VIDEO_FRAMES');
  if (temporal.samples === 0) correctionReasons.push('TEMPORAL_DIFFERENCE_UNMEASURED');
  if (preservationPassed === false) correctionReasons.push('UNEDITED_CONTENT_PRESERVATION_BELOW_THRESHOLD');
  return {
    schemaVersion: 'solomon-video-quality-v1', outputSha256: sha256(input.outputPath), sourceSha256: input.sourcePath ? sha256(input.sourcePath) : null,
    output, source, shotBoundariesSeconds: boundaries, sourceShotBoundariesSeconds: sourceBoundaries, temporalDifference: temporal, sourceOutputSsim: similarity,
    preservationThreshold: threshold, preservationPassed, correctionRequired: correctionReasons.length > 0, correctionReasons,
  };
}
