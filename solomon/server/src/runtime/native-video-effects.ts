import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { sha256 } from '../utils/hashing.js';
import { withGovernedMutation } from '../storage/db.js';
import { describeHeavyRefusal } from './heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from './paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';

export type NativeVideoEffect = { kind: 'exposure' | 'contrast' | 'saturation' | 'gamma' | 'hue' | 'vignette' | 'blur' | 'speed' | 'reframe'; value?: number; x?: number; y?: number; width?: number; height?: number };
export const NATIVE_VIDEO_EFFECTS = ['exposure', 'contrast', 'saturation', 'gamma', 'hue', 'vignette', 'blur', 'speed', 'reframe'] as const;
export const MODEL_REQUIRED_VIDEO_EFFECTS = ['character_replace', 'object_remove', 'background_replace', 'semantic_relight', 'generative_vfx', 'viewpoint_synthesis'] as const;
type Probe = { streams?: Array<{ codec_type?: string; width?: number; height?: number; r_frame_rate?: string }>; format?: { duration?: string } };

// The timeout counts running time only: inside a paced job, time the pacer held ffmpeg paused does not count.
const run = (file: string, args: string[], timeout = 30_000) => new Promise<{ code: number; stdout: string; stderr: string }>((done) => {
  const child = execFile(file, args, { maxBuffer: 1024 * 1024 * 4, windowsHide: true }, (error, stdout, stderr) => { timer.clear(); done({ code: error ? 1 : 0, stdout: String(stdout), stderr: String(stderr) }); });
  paceChild(child);
  const timer = runningTimeout(child, timeout, () => child.kill('SIGTERM'));
});
const digestFile = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');

function resolveBin(names: string[], override: string | undefined): string | null {
  const configured = String(override ?? '').trim();
  if (configured && existsSync(configured)) return configured;
  return names.find((p) => existsSync(p)) ?? null;
}
const resolveFfprobe = () => resolveBin(['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe'], process.env.SOLOMON_FFPROBE_BIN);
const resolveFfmpeg = () => resolveBin(['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'], process.env.SOLOMON_FFMPEG_BIN);

function tenantId(value: unknown): string {
  const normalized = String(value ?? '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,159}$/.test(normalized) || normalized.includes('..')) throw new Error('VIDEO_TENANT_INVALID');
  return normalized;
}

function governedInput(path: string) {
  const absolute = resolve(path);
  const root = resolve(getDataRoot());
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) throw new Error('VIDEO_INPUT_OUTSIDE_GOVERNED_DATA_ROOT');
  if (!existsSync(absolute) || !statSync(absolute).isFile()) throw new Error('VIDEO_INPUT_NOT_FOUND');
  return absolute;
}

export async function inspectNativeVideo(path: string) {
  const input = governedInput(path);
  const ffprobe = resolveFfprobe();
  if (!ffprobe) throw new Error('VIDEO_PROBE_FFPROBE_UNAVAILABLE: ffprobe was not found; install ffmpeg or set SOLOMON_FFPROBE_BIN.');
  const result = await run(ffprobe, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', input], 10_000);
  if (result.code !== 0) throw new Error(`VIDEO_PROBE_FAILED:${result.stderr.slice(0, 160)}`);
  const probe = JSON.parse(result.stdout) as Probe;
  const video = probe.streams?.find((stream) => stream.codec_type === 'video');
  const durationSeconds = Number(probe.format?.duration ?? 0);
  if (!video || !(durationSeconds > 0 && durationSeconds <= 300)) throw new Error('VIDEO_STREAM_OR_DURATION_INVALID');
  return { inputPath: input, inputDigest: digestFile(input), durationSeconds, width: video.width ?? 0, height: video.height ?? 0 };
}

export function validateNativeEffectGraph(effects: NativeVideoEffect[]) {
  const blockers: string[] = [];
  if (!Array.isArray(effects) || !effects.length) blockers.push('EFFECTS_REQUIRED');
  if (effects.length > 32) blockers.push('EFFECT_GRAPH_TOO_LARGE');
  for (const [index, effect] of (effects ?? []).entries()) {
    if (!NATIVE_VIDEO_EFFECTS.includes(effect.kind as any)) blockers.push(`NATIVE_EFFECT_UNSUPPORTED:${index}:${String(effect.kind)}`);
    if (effect.kind === 'speed' && (!(Number(effect.value) >= 0.5) || !(Number(effect.value) <= 2))) blockers.push(`SPEED_OUT_OF_RANGE:${index}`);
    if (effect.kind === 'reframe' && (!(Number(effect.width) > 0) || !(Number(effect.height) > 0))) blockers.push(`REFRAME_DIMENSIONS_REQUIRED:${index}`);
  }
  return { valid: blockers.length === 0, blockers, nativeEffects: NATIVE_VIDEO_EFFECTS, modelRequiredEffects: MODEL_REQUIRED_VIDEO_EFFECTS, noExternalProvider: true };
}

function filters(effects: NativeVideoEffect[]) {
  const output: string[] = [];
  let speed = 1;
  for (const effect of effects) {
    const value = Number(effect.value);
    if (effect.kind === 'exposure') output.push(`eq=brightness=${Math.max(-1, Math.min(1, value))}`);
    if (effect.kind === 'contrast') output.push(`eq=contrast=${Math.max(0, Math.min(3, value))}`);
    if (effect.kind === 'saturation') output.push(`eq=saturation=${Math.max(0, Math.min(3, value))}`);
    if (effect.kind === 'gamma') output.push(`eq=gamma=${Math.max(0.1, Math.min(10, value))}`);
    if (effect.kind === 'hue') output.push(`hue=h=${Math.max(-180, Math.min(180, value))}`);
    if (effect.kind === 'vignette') output.push('vignette');
    if (effect.kind === 'blur') output.push(`boxblur=${Math.max(1, Math.min(20, value || 2))}`);
    if (effect.kind === 'speed') { speed = value; output.push(`setpts=${(1 / value).toFixed(6)}*PTS`); }
    if (effect.kind === 'reframe') output.push(`crop=${Math.floor(Number(effect.width))}:${Math.floor(Number(effect.height))}:${Math.max(0, Math.floor(Number(effect.x ?? 0)))}:${Math.max(0, Math.floor(Number(effect.y ?? 0)))}`);
  }
  return { video: output.join(','), speed };
}

export async function executeNativeVideoEffects(input: { tenantId: string; inputPath: string; effects: NativeVideoEffect[]; operatorConfirmed: boolean }) {
  if (!input.operatorConfirmed) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
  const tenant = tenantId(input.tenantId);
  const validation = validateNativeEffectGraph(input.effects);
  if (!validation.valid) throw new Error(`EFFECT_GRAPH_INVALID:${validation.blockers.join(',')}`);
  const source = await inspectNativeVideo(input.inputPath);
  const id = randomUUID();
  const created = new Date().toISOString();
  const graphDigest = sha256(input.effects);
  const directory = join(getDataRoot(), 'native-video-effects', tenant);
  mkdirSync(directory, { recursive: true });
  const output = join(directory, `${id}.mp4`);
  withGovernedMutation({
    tenantId: tenant,
    userId: 'native-video-runtime',
    mutationType: 'NATIVE_VIDEO_EFFECT_JOB_STARTED',
    entityType: 'native_video_effect_job',
    entityId: id,
    operation: 'nativeVideoEffect.start',
    payload: { inputDigest: source.inputDigest, graphDigest, effectCount: input.effects.length, rawGraphIncluded: false, inputPathIncluded: false },
  }, (db) => db.prepare(`INSERT INTO native_video_effect_jobs
    (id,tenantId,inputDigest,graphJson,graphDigest,status,outputPath,outputDigest,summary,createdAt,updatedAt)
    VALUES (?,?,?,?,?,'EXECUTING',NULL,NULL,?,?,?)`).run(
      id, tenant, source.inputDigest, canonicalJson(input.effects), graphDigest, 'Local effect graph admitted.', created, created,
    ));

  try {
    const ffmpeg = resolveFfmpeg();
    if (!ffmpeg) throw new Error('NATIVE_VIDEO_EFFECT_FFMPEG_UNAVAILABLE: ffmpeg was not found; install ffmpeg or set SOLOMON_FFMPEG_BIN.');
    const graph = filters(input.effects);
    const args = ['-y', '-v', 'error', '-i', source.inputPath, ...(graph.video ? ['-vf', graph.video] : []), ...(graph.speed !== 1 ? ['-filter:a', `atempo=${graph.speed}`] : []), '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', output];
    // The libx264 re-encode is an ffmpeg-encode job in the shared 8GB budget (the ffprobe inspection is not),
    // paced: a busy Mac slows it down rather than refusing it.
    const admitted = await runPacedHeavyJob(
      { kind: 'ffmpeg-encode', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.ffmpegEncode, owner: 'native-video-effects' },
      () => run(ffmpeg, args, 120_000),
    );
    if (!admitted.ok) throw new Error(`NATIVE_VIDEO_EFFECT_ADMISSION_REFUSED:${describeHeavyRefusal(admitted.refusal).slice(0, 200)}`);
    const rendered = admitted.value;
    if (rendered.code !== 0 || !existsSync(output)) throw new Error(`NATIVE_VIDEO_EFFECT_RENDER_FAILED:${rendered.stderr.slice(0, 160)}`);
    const proof = await inspectNativeVideo(output);
    const outputDigest = digestFile(output);
    const updated = new Date().toISOString();
    withGovernedMutation({
      tenantId: tenant,
      userId: 'native-video-runtime',
      mutationType: 'NATIVE_VIDEO_EFFECT_JOB_PRODUCED',
      entityType: 'native_video_effect_job',
      entityId: id,
      operation: 'nativeVideoEffect.finish',
      payload: { outputDigest, graphDigest, outputPathIncluded: false },
    }, (db) => {
      const result = db.prepare(`UPDATE native_video_effect_jobs SET status='PRODUCED',outputPath=?,outputDigest=?,summary=?,updatedAt=?
        WHERE id=? AND tenantId=? AND status='EXECUTING'`).run(output, outputDigest, 'Locally encoded video verified from output bytes.', updated, id, tenant);
      if (result.changes !== 1) throw new Error('NATIVE_VIDEO_EFFECT_JOB_STATE_CONFLICT');
    });
    return { id, status: 'PRODUCED', artifact: { path: output, filename: basename(output), sha256: outputDigest, bytes: statSync(output).size, width: proof.width, height: proof.height, durationSeconds: proof.durationSeconds }, graphDigest, engines: {}, toolInvocations: [{ tool: 'ffmpeg', executionObserved: true, purpose: 'local frame and audio execution' }, { tool: 'ffprobe', executionObserved: true, purpose: 'input and output artifact verification' }], externalProviderUsed: false, semanticModelUsed: false, truthBoundary: 'Deterministic local post-production effects were applied by FFmpeg and verified by FFprobe. Titan, CodeGen, DimOS, and Godot were not invoked. Semantic replacement/inpainting was not performed.' };
  } catch (error) {
    const failure = error instanceof Error ? error.message : String(error);
    const orphanOutputRemoved = existsSync(output);
    if (orphanOutputRemoved) rmSync(output, { force: true });
    withGovernedMutation({
      tenantId: tenant,
      userId: 'native-video-runtime',
      mutationType: 'NATIVE_VIDEO_EFFECT_JOB_FAILED',
      entityType: 'native_video_effect_job',
      entityId: id,
      operation: 'nativeVideoEffect.fail',
      payload: { errorDigest: sha256(failure), rawErrorIncluded: false, orphanOutputRemoved, orphanOutputPresentAfterFailure: existsSync(output) },
    }, (db) => {
      const result = db.prepare(`UPDATE native_video_effect_jobs SET status='FAILED',summary=?,updatedAt=?
        WHERE id=? AND tenantId=? AND status='EXECUTING'`).run(`Local renderer failed: ${failure.slice(0, 300)}`, new Date().toISOString(), id, tenant);
      if (result.changes !== 1) throw new Error('NATIVE_VIDEO_EFFECT_JOB_STATE_CONFLICT');
    });
    throw error;
  }
}
