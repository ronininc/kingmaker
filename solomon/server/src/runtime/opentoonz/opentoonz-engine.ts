// OPENTOONZ 2-D ANIMATION ENGINE — governed production of game art (animated sprites).
//
// "make me an animated pixel sprite of a knight walking, 12 frames" →
//   1. detect OpenToonz honestly (opentoonz-resolver: NOT_INSTALLED / STUFF_MISSING / ROSETTA_REQUIRED
//      say exactly what is missing; nothing is downloaded or installed);
//   2. author a real OpenToonz project: one PNG level per rig part, a pegbar hierarchy, ease keyframes
//      for the action cycle (sprite-rig + opentoonz-scene);
//   3. render it HEADLESS with tcomposer inside the unified heavy-job door (kind 'render' is slot-bound,
//      so it never runs alongside another heavy job on the 8 GB box);
//   4. verify every frame from bytes on disk, fold the supersampled frames to pixel art, pack a sprite
//      sheet + JSON frame data, encode a GIF preview (ImageMagick, else ffmpeg) and an MP4 loop (ffmpeg);
//   5. hash every artifact into a manifest — the evidence record. Never a fake frame: any failure is
//      reported with the real reason and produces nothing that looks finished.
//
// PRODUCTION ONLY. Generating assets locally is a reversible local action. Listing, publishing, pricing
// or selling an asset is NOT done here: proposeAssetSale() returns a proposal that needs the operator's
// explicit go-ahead, and even then Solomon has no marketplace connector — no outbound network call and no
// money movement ever happens on this path.
//
// OpenToonz is © DWANGO Co., Ltd. and contributors, BSD-3-Clause ("Modified BSD"); it is invoked as an
// external installed program and never vendored. See THIRD_PARTY_NOTICES.txt in this folder.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describeHeavyRefusal } from '../heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout, withPacedChildren } from '../paced-heavy-job.js';
import { resolveFfmpeg } from '../hardware-video-encode.js';
import { getGeneratedMediaDir } from '../../utils/runtime-paths.js';
import { decodePngRgba, encodePngRgba, type RgbaImage } from './png-rgba.js';
import { resolveOpenToonz, type OpenToonzInstall } from './opentoonz-resolver.js';
import {
  buildOpenToonzProjectFile, buildOpenToonzScene, buildScenesXml,
  OPENTOONZ_PROJECT_DIRNAME, OPENTOONZ_PROJECT_FILENAME, RESAMPLE_CLOSEST_PIXEL, type SceneColumn,
} from './opentoonz-scene.js';
import { actionMotion, buildSpriteRig, restHipHeight, spritePalette, toCentred, type RigPart, type SpriteSpec } from './sprite-rig.js';
import { opaquePixelCount, packSpriteSheet, pixelateFrame } from './sprite-pack.js';

export const OPENTOONZ_ADAPTER_ID = 'media.opentoonz_animation';
export const OPENTOONZ_TRUTH_BOUNDARY = 'OpenToonz (tcomposer) renders a procedural cut-out pixel rig posed by keyframes. Not a generative model: the subject is matched to the nearest built-in archetype and that match is reported.';
/** Heavy-door RAM estimate. Measured: a 1-column 128 px test scene peaked at 50 MB RSS under Rosetta;
 *  a 9-column 256 px rig stays well under this. Generous because Rosetta + Qt startup is spiky. */
export const OPENTOONZ_RENDER_ESTIMATE_MB = 600;
/** The render itself (inside the heavy slot): scene load + compositing + any runtime-plugin translation. */
export const OPENTOONZ_DEFAULT_TIMEOUT_MS = 10 * 60_000;
/** The Rosetta warm-up (OUTSIDE the slot — it is CPU-bound, ~2 MB RSS): 559 s measured on a cold cache with
 *  an idle box, longer when another encode competes for the CPU, so the bound is generous. */
export const OPENTOONZ_WARM_TIMEOUT_MS = 25 * 60_000;
const CAMERA_DPI = 64;

function envMs(env: NodeJS.ProcessEnv, key: string, fallback: number): number {
  const v = Number(String(env[key] ?? '').trim());
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

// ── tcomposer command ───────────────────────────────────────────────────────────────────────────────

export interface TcomposerCommand { bin: string; args: string[]; cwd: string; timeoutMs: number }

/** The exact headless invocation (argv, no shell): scene, PNG output, 1-based frame range, one render
 *  thread (8 GB box), and the stuff folder passed explicitly instead of trusting SystemVar.ini. */
export function buildTcomposerCommand(input: { install: OpenToonzInstall; scenePath: string; outputPath: string; frames: number; cwd: string; timeoutMs?: number }): TcomposerCommand {
  if (!input.install.ok || !input.install.tcomposer || !input.install.stuffDir) throw new Error(`OPENTOONZ_NOT_READY: ${input.install.reason}`);
  if (!Number.isInteger(input.frames) || input.frames < 1) throw new Error('OPENTOONZ_BAD_FRAME_RANGE');
  if (!input.outputPath.endsWith('.png')) throw new Error('OPENTOONZ_OUTPUT_MUST_BE_PNG');
  return {
    bin: input.install.tcomposer,
    args: [input.scenePath, '-o', input.outputPath, '-range', '1', String(input.frames), '-nthreads', '1', '-TOONZROOT', input.install.stuffDir],
    cwd: input.cwd,
    timeoutMs: input.timeoutMs ?? OPENTOONZ_DEFAULT_TIMEOUT_MS,
  };
}

/** The Rosetta warm-up: `tcomposer -version` makes dyld load (and Rosetta translate) every linked library
 *  and exits before any scene work. Run OUTSIDE the heavy slot — it is CPU-bound with a ~2 MB footprint,
 *  so a cold translation cache never holds the one heavy slot for minutes. */
export function buildTcomposerWarmCommand(install: OpenToonzInstall, cwd: string, timeoutMs = OPENTOONZ_WARM_TIMEOUT_MS): TcomposerCommand {
  if (!install.ok || !install.tcomposer) throw new Error(`OPENTOONZ_NOT_READY: ${install.reason}`);
  return { bin: install.tcomposer, args: ['-version'], cwd, timeoutMs };
}

export interface ProcessResult { code: number; stdout: string; stderr: string; timedOut: boolean; aborted?: boolean; ms: number }

function runProcess(bin: string, args: string[], opts: { cwd?: string; timeoutMs: number; signal?: AbortSignal | null }): Promise<ProcessResult> {
  const started = Date.now();
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let aborted = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(bin, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) {
      resolve({ code: -1, stdout, stderr: String(error), timedOut, ms: 0 });
      return;
    }
    const cap = (s: string, d: Buffer) => (s.length > 64_000 ? s : s + String(d));
    child.stdout?.on('data', (d: Buffer) => { stdout = cap(stdout, d); });
    child.stderr?.on('data', (d: Buffer) => { stderr = cap(stderr, d); });
    // Inside a paced job the child is paced and the limit counts running time only; elsewhere a plain timer.
    paceChild(child);
    const timer = runningTimeout(child, opts.timeoutMs, () => { timedOut = true; child.kill('SIGKILL'); });
    const onAbort = () => { aborted = true; child.kill('SIGKILL'); };
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const done = (code: number, extra = '') => {
      timer.clear();
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ code, stdout, stderr: `${stderr}${extra}`, timedOut, aborted, ms: Date.now() - started });
    };
    child.on('error', (error) => done(-1, String(error)));
    child.on('close', (code) => done(code ?? -1));
  });
}

// ── Scene assembly ──────────────────────────────────────────────────────────────────────────────────

/** Rig + action → the scene's columns, in stage inches/degrees. Pure. */
export function rigToSceneColumns(parts: RigPart[], spec: SpriteSpec): SceneColumn[] {
  const toInch = (artPx: number) => (artPx * spec.supersample) / CAMERA_DPI;
  const index = new Map(parts.map((p, i) => [p.slot, i + 1]));
  const bySlot = new Map(parts.map((p) => [p.slot, p]));
  const { hipY } = restHipHeight(parts, spec.cell);
  const motion = actionMotion(spec.action, spec.frames, hipY);
  return parts.map((part) => {
    const pivot = toCentred(part, part.pivot);
    const parent = part.parent ? bySlot.get(part.parent)! : null;
    const joint = parent ? toCentred(parent, part.joint) : [0, hipY];
    const m = motion[part.slot] ?? {};
    const yKeys = m.y?.map((k) => ({ frame: k.frame, value: toInch(k.value) }));
    return {
      levelName: part.name,
      levelPath: `+extras/${part.name}..png`,
      levelDpi: CAMERA_DPI,
      parentColumn: part.parent ? index.get(part.parent)! : null,
      center: [toInch(pivot[0]), toInch(pivot[1])],
      x: { default: toInch(joint[0]) },
      y: { default: toInch(joint[1]), keys: yKeys },
      rot: { default: part.restRotation, keys: m.rot },
    } satisfies SceneColumn;
  });
}

function upscaleNearest(image: RgbaImage, factor: number): RgbaImage {
  const out = { width: image.width * factor, height: image.height * factor, data: new Uint8Array(image.width * factor * image.height * factor * 4) };
  for (let y = 0; y < out.height; y += 1) for (let x = 0; x < out.width; x += 1) {
    const src = (Math.floor(y / factor) * image.width + Math.floor(x / factor)) * 4;
    out.data.set(image.data.subarray(src, src + 4), (y * out.width + x) * 4);
  }
  return out;
}

export interface ProjectFiles { projectDir: string; scenePath: string; partPaths: string[] }

/** Write the OpenToonz project (project file, scenes.xml, scene, part levels). */
export function writeSpriteProject(jobDir: string, spec: SpriteSpec, parts: RigPart[]): ProjectFiles {
  const projectDir = join(jobDir, OPENTOONZ_PROJECT_DIRNAME);
  mkdirSync(join(projectDir, 'scenes'), { recursive: true });
  mkdirSync(join(projectDir, 'extras'), { recursive: true });
  writeFileSync(join(projectDir, OPENTOONZ_PROJECT_FILENAME), buildOpenToonzProjectFile());
  writeFileSync(join(projectDir, 'scenes', 'scenes.xml'), buildScenesXml());
  const partPaths = parts.map((part) => {
    const path = join(projectDir, 'extras', `${part.name}.0001.png`);
    writeFileSync(path, encodePngRgba(upscaleNearest(part.image, spec.supersample)));
    return path;
  });
  const scene = buildOpenToonzScene({
    frameCount: spec.frames,
    fps: spec.fps,
    cameraRes: [spec.cell * spec.supersample, spec.cell * spec.supersample],
    cameraDpi: CAMERA_DPI,
    resQuality: RESAMPLE_CLOSEST_PIXEL,
    columns: rigToSceneColumns(parts, spec),
  });
  const scenePath = join(projectDir, 'scenes', `${spec.slug}.tnz`);
  writeFileSync(scenePath, scene);
  return { projectDir, scenePath, partPaths };
}

// ── Encoders (optional host tools, detected — never installed) ─────────────────────────────────────

export function resolveImageMagick(env: NodeJS.ProcessEnv = process.env): string | null {
  const configured = String(env.SOLOMON_IMAGEMAGICK_BIN ?? '').trim();
  if (configured && existsSync(configured)) return configured;
  return ['/opt/homebrew/bin/magick', '/usr/local/bin/magick', '/usr/bin/magick'].find((p) => existsSync(p)) ?? null;
}

export function buildGifCommand(tool: { magick: string | null; ffmpeg: string | null }, framePattern: { dir: string; names: string[]; ffmpegPattern: string }, fps: number, scale: number, out: string): { bin: string; args: string[] } | null {
  if (tool.magick) {
    const delay = String(Math.max(2, Math.round(100 / fps)));
    return { bin: tool.magick, args: ['-delay', delay, '-loop', '0', '-dispose', 'Background', ...framePattern.names.map((n) => join(framePattern.dir, n)), '-filter', 'point', '-resize', `${scale * 100}%`, out] };
  }
  if (tool.ffmpeg) {
    return { bin: tool.ffmpeg, args: ['-y', '-loglevel', 'error', '-framerate', String(fps), '-i', join(framePattern.dir, framePattern.ffmpegPattern),
      '-filter_complex', `scale=iw*${scale}:ih*${scale}:flags=neighbor,split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128`, '-loop', '0', out] };
  }
  return null;
}

export function buildMp4Command(ffmpeg: string, framesDir: string, ffmpegPattern: string, fps: number, size: number, out: string): { bin: string; args: string[] } {
  // MP4 has no alpha: the loop is composited over a neutral backdrop and repeated 4× for a usable clip.
  return { bin: ffmpeg, args: ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i', `color=c=0x1d2330:s=${size}x${size}:r=${fps}`,
    '-stream_loop', '3', '-framerate', String(fps), '-i', join(framesDir, ffmpegPattern),
    '-filter_complex', `[1:v]scale=${size}:${size}:flags=neighbor[s];[0:v][s]overlay=shortest=1,format=yuv420p`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out] };
}

// ── Production ──────────────────────────────────────────────────────────────────────────────────────

export type SpriteProductionStatus = 'PRODUCED' | 'NOT_INSTALLED' | 'DEFERRED' | 'FAILED';

export interface VerifiedSpriteArtifact { role: 'frame' | 'sheet' | 'json' | 'gif' | 'mp4' | 'scene' | 'manifest'; path: string; bytes: number; sha256: string; mime: string }

export interface SpriteProductionResult {
  status: SpriteProductionStatus;
  executed: boolean;
  adapterId: string;
  spoken: string;
  reason: string | null;
  spec: SpriteSpec;
  install: Pick<OpenToonzInstall, 'state' | 'version' | 'binaryArch' | 'needsRosetta' | 'tcomposer' | 'stuffDir' | 'firstRunNote'>;
  jobDir: string | null;
  command: TcomposerCommand | null;
  framePaths: string[];
  sheetPath: string | null;
  jsonPath: string | null;
  gifPath: string | null;
  mp4Path: string | null;
  manifestPath: string | null;
  artifacts: VerifiedSpriteArtifact[];
  /** warmMs: the Rosetta warm-up outside the slot (null when native); renderMs: tcomposer inside the slot. */
  timings: { renderMs: number | null; warmMs?: number | null; totalMs: number };
  truthBoundary: string;
}

export interface SpriteProductionDeps {
  resolve?: () => OpenToonzInstall;
  /** Runs tcomposer (default: spawn the resolved binary). Injected for hermetic tests. */
  runTcomposer?: (cmd: TcomposerCommand, signal?: AbortSignal | null) => Promise<ProcessResult>;
  /** Runs an encoder (ImageMagick / ffmpeg). */
  runTool?: (bin: string, args: string[], timeoutMs: number) => Promise<ProcessResult>;
  /** The heavy-job door (default: the unified admission, paced for a background render). */
  admit?: typeof runPacedHeavyJob;
  outRoot?: string;
  magick?: string | null;
  ffmpeg?: string | null;
  lane?: 'live' | 'background';
  env?: NodeJS.ProcessEnv;
  now?: () => number;
}

function sha256File(path: string): { bytes: number; sha256: string } {
  const buf = readFileSync(path);
  return { bytes: buf.length, sha256: createHash('sha256').update(buf).digest('hex') };
}

function artifact(role: VerifiedSpriteArtifact['role'], path: string, mime: string): VerifiedSpriteArtifact {
  return { role, path, mime, ...sha256File(path) };
}

function tail(text: string, n = 600): string {
  const t = text.trim();
  return t.length > n ? `…${t.slice(-n)}` : t;
}

export async function produceSpriteAnimation(spec: SpriteSpec, deps: SpriteProductionDeps = {}): Promise<SpriteProductionResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const install = (deps.resolve ?? resolveOpenToonz)();
  const base: Omit<SpriteProductionResult, 'status' | 'executed' | 'spoken' | 'reason'> = {
    adapterId: OPENTOONZ_ADAPTER_ID, spec,
    install: { state: install.state, version: install.version, binaryArch: install.binaryArch, needsRosetta: install.needsRosetta, tcomposer: install.tcomposer, stuffDir: install.stuffDir, firstRunNote: install.firstRunNote },
    jobDir: null, command: null, framePaths: [], sheetPath: null, jsonPath: null, gifPath: null, mp4Path: null, manifestPath: null, artifacts: [],
    timings: { renderMs: null, totalMs: 0 }, truthBoundary: OPENTOONZ_TRUTH_BOUNDARY,
  };
  const finish = (status: SpriteProductionStatus, spoken: string, reason: string | null, extra: Partial<SpriteProductionResult> = {}): SpriteProductionResult => ({
    ...base, ...extra, status, executed: status === 'PRODUCED', spoken, reason, timings: { renderMs: extra.timings?.renderMs ?? base.timings.renderMs, warmMs: extra.timings?.warmMs ?? null, totalMs: now() - started },
  });

  if (!install.ok) {
    return finish('NOT_INSTALLED', `I can't animate that yet — ${install.reason} ${install.remediation} Nothing was produced.`, install.reason);
  }

  const stamp = now().toString(36);
  const jobDir = join(deps.outRoot ?? getGeneratedMediaDir(), `sprite_${spec.slug}_${stamp}`);
  const renderDir = join(jobDir, 'render');
  const framesDir = join(jobDir, 'frames');
  mkdirSync(renderDir, { recursive: true });
  mkdirSync(framesDir, { recursive: true });
  const parts = buildSpriteRig(spec.archetype);
  const project = writeSpriteProject(jobDir, spec, parts);
  const env = deps.env ?? process.env;
  const command = buildTcomposerCommand({ install, scenePath: project.scenePath, outputPath: join(renderDir, `${spec.slug}.png`), frames: spec.frames, cwd: jobDir, timeoutMs: envMs(env, 'SOLOMON_OPENTOONZ_TIMEOUT_MS', OPENTOONZ_DEFAULT_TIMEOUT_MS) });
  base.jobDir = jobDir;
  base.command = command;

  const runTool = deps.runTool ?? ((bin: string, args: string[], timeoutMs: number) => runProcess(bin, args, { timeoutMs }));
  const runTcomposer = deps.runTcomposer ?? ((cmd: TcomposerCommand, signal?: AbortSignal | null) => runProcess(cmd.bin, cmd.args, { cwd: cmd.cwd, timeoutMs: cmd.timeoutMs, signal }));
  // Background: pressure slows the render, a full slot makes it wait; a live render is admitted as is.
  const admit: typeof runPacedHeavyJob = deps.admit ?? ((req, job, opts) => runPacedHeavyJob(req, job, opts));
  const magick = deps.magick !== undefined ? deps.magick : resolveImageMagick();
  const ffmpeg = deps.ffmpeg !== undefined ? deps.ffmpeg : resolveFfmpeg();

  // 1) Warm Rosetta OUTSIDE the heavy slot (x86_64 build on Apple Silicon): a cold translation cache costs
  //    minutes of CPU but almost no RAM, so it must not hold the one heavy slot while it runs.
  let warmMs: number | null = null;
  if (install.needsRosetta) {
    // Minutes of CPU, almost no RAM: no slot, but a background warm-up is still paced so it never crowds the Mac.
    const warmCommand = buildTcomposerWarmCommand(install, jobDir, envMs(env, 'SOLOMON_OPENTOONZ_WARM_TIMEOUT_MS', OPENTOONZ_WARM_TIMEOUT_MS));
    const warm = (deps.lane ?? 'background') === 'live'
      ? await runTcomposer(warmCommand, null)
      : await withPacedChildren(() => runTcomposer(warmCommand, null));
    warmMs = warm.ms;
    if (warm.timedOut || !/OpenToonz/i.test(`${warm.stdout}${warm.stderr}`)) {
      const reason = warm.timedOut
        ? `Rosetta 2 was still translating OpenToonz's x86_64 libraries after ${Math.round(warm.ms / 1000)} s (a cold or purged translation cache — the disk being nearly full makes macOS purge it). Run it again once the box is quieter; the translation already done is kept.`
        : `tcomposer -version did not start cleanly (exit ${warm.code}): ${tail(`${warm.stdout}\n${warm.stderr}`, 300)}`;
      return finish('FAILED', `OpenToonz is not ready to render yet: ${reason} Nothing was produced.`, reason, { jobDir, command, timings: { renderMs: null, warmMs, totalMs: 0 } });
    }
  }

  // 2) Render + encoders inside ONE admitted 'render' job (slot-bound: never beside another heavy job).
  //    Preemptible: a live voice turn waiting on the slot stops the render (honest DEFERRED, retryable).
  const admitted = await admit({
    kind: 'render', estimatedMb: OPENTOONZ_RENDER_ESTIMATE_MB, owner: 'opentoonz-tcomposer', lane: deps.lane ?? 'background',
    maxHoldMs: command.timeoutMs + 5 * 60_000, preemptible: true,
  }, async (ctx) => {
    const render = await runTcomposer(command, ctx?.preemptSignal ?? null);
    if (render.aborted) return { ok: false as const, preempted: true, render, reason: 'a live turn needed the heavy slot, so the render was stopped to give it way.' };
    const expected = Array.from({ length: spec.frames }, (_, i) => join(renderDir, `${spec.slug}.${String(i + 1).padStart(4, '0')}.png`));
    const missing = expected.filter((p) => !existsSync(p));
    if (render.timedOut || missing.length) {
      return { ok: false as const, render, reason: render.timedOut
        ? `tcomposer did not finish within ${Math.round(command.timeoutMs / 1000)} s and was stopped.`
        : `tcomposer exited ${render.code} and wrote ${spec.frames - missing.length}/${spec.frames} frames. ${tail(`${render.stdout}\n${render.stderr}`)}` };
    }
    // Verify from bytes on disk, then fold to pixel art.
    const palette = spritePalette(spec.archetype);
    const frameNames = expected.map((_, i) => `${spec.slug}_${String(i).padStart(4, '0')}.png`);
    const frames: RgbaImage[] = [];
    for (const path of expected) {
      const decoded = decodePngRgba(readFileSync(path));
      if (decoded.width !== spec.cell * spec.supersample || decoded.height !== spec.cell * spec.supersample) {
        return { ok: false as const, render, reason: `tcomposer wrote ${decoded.width}x${decoded.height} frames, expected ${spec.cell * spec.supersample}px square.` };
      }
      const pixel = pixelateFrame(decoded, spec.supersample, palette);
      if (opaquePixelCount(pixel) === 0) return { ok: false as const, render, reason: `frame ${path} rendered empty — no sprite pixels.` };
      frames.push(pixel);
    }
    const framePaths = frames.map((frame, i) => { const p = join(framesDir, frameNames[i]); writeFileSync(p, encodePngRgba(frame)); return p; });
    const sheetName = `${spec.slug}_sheet.png`;
    const packed = packSpriteSheet(frames, {
      frameNames, animation: spec.action, fps: spec.fps, imageName: sheetName, app: 'Solomon OpenToonz engine',
      provenance: { renderer: `OpenToonz tcomposer ${install.version ?? ''}`.trim(), rendererLicense: 'BSD-3-Clause (OpenToonz, © DWANGO Co., Ltd. and contributors)', archetype: spec.archetype, archetypeFallback: spec.archetypeFallback, subject: spec.subject, method: 'procedural cut-out rig, keyframed in OpenToonz', generativeModel: false },
    });
    const sheetPath = join(jobDir, sheetName);
    writeFileSync(sheetPath, encodePngRgba(packed.sheet));
    const jsonPath = join(jobDir, `${spec.slug}_sheet.json`);
    writeFileSync(jsonPath, `${JSON.stringify(packed.json, null, 2)}\n`);
    const ffmpegPattern = `${spec.slug}_%04d.png`;
    let gifPath: string | null = null;
    let gifNote: string | null = null;
    const gifCmd = buildGifCommand({ magick, ffmpeg }, { dir: framesDir, names: frameNames, ffmpegPattern }, spec.fps, 4, join(jobDir, `${spec.slug}_preview.gif`));
    if (gifCmd) {
      const gif = await runTool(gifCmd.bin, gifCmd.args, 120_000);
      const out = gifCmd.args[gifCmd.args.length - 1];
      if (gif.code === 0 && existsSync(out) && statSync(out).size > 0) gifPath = out;
      else gifNote = `GIF encode failed (${gif.code}): ${tail(gif.stderr, 300)}`;
    } else gifNote = 'No GIF encoder on this host (ImageMagick or ffmpeg) — the GIF preview was skipped.';
    let mp4Path: string | null = null;
    if (ffmpeg) {
      const mp4Cmd = buildMp4Command(ffmpeg, framesDir, ffmpegPattern, spec.fps, spec.cell * 4, join(jobDir, `${spec.slug}_loop.mp4`));
      const mp4 = await runTool(mp4Cmd.bin, mp4Cmd.args, 180_000);
      const out = mp4Cmd.args[mp4Cmd.args.length - 1];
      if (mp4.code === 0 && existsSync(out) && statSync(out).size > 0) mp4Path = out;
    }
    return { ok: true as const, render, framePaths, sheetPath, jsonPath, gifPath, gifNote, mp4Path, layout: packed.layout };
  });

  if (!admitted.ok) {
    const reason = describeHeavyRefusal(admitted.refusal);
    return finish('DEFERRED', `The animation did not start: the heavy-job door held it (${admitted.refusal.state}) — ${admitted.refusal.reason} Nothing was rendered; it can run once the box is free.`, reason, { jobDir, command });
  }
  const run = admitted.value;
  const renderMs = run.render.ms;
  if (!run.ok) {
    if ('preempted' in run && run.preempted) {
      return finish('DEFERRED', `The animation was paused: ${run.reason} Nothing was produced; it can run again once the live turn is done.`, run.reason, { jobDir, command, timings: { renderMs, warmMs, totalMs: 0 } });
    }
    return finish('FAILED', `OpenToonz did not render the sprite: ${run.reason} Nothing was produced — I will not show a placeholder as a real animation.`, run.reason, { jobDir, command, timings: { renderMs, warmMs, totalMs: 0 } });
  }

  const artifacts: VerifiedSpriteArtifact[] = [
    ...run.framePaths.map((p) => artifact('frame', p, 'image/png')),
    artifact('sheet', run.sheetPath, 'image/png'),
    artifact('json', run.jsonPath, 'application/json'),
    artifact('scene', project.scenePath, 'application/xml'),
  ];
  if (run.gifPath) artifacts.push(artifact('gif', run.gifPath, 'image/gif'));
  if (run.mp4Path) artifacts.push(artifact('mp4', run.mp4Path, 'video/mp4'));
  const manifestPath = join(jobDir, 'manifest.json');
  writeFileSync(manifestPath, `${JSON.stringify({
    schema: 'solomon-opentoonz-sprite-v1', adapterId: OPENTOONZ_ADAPTER_ID, createdAt: new Date(started).toISOString(),
    spec, renderer: { name: 'OpenToonz tcomposer', version: install.version, license: 'BSD-3-Clause', binaryArch: install.binaryArch, viaRosetta: install.needsRosetta },
    command: { bin: command.bin, args: command.args }, renderMs, warmMs, sheet: run.layout, truthBoundary: OPENTOONZ_TRUTH_BOUNDARY,
    sale: { listed: false, published: false, priced: false, note: 'Production only. Any listing/publishing/pricing/sale is a separate proposal that needs the operator\'s explicit go-ahead.' },
    artifacts: artifacts.map(({ role, path, bytes, sha256, mime }) => ({ role, file: path.slice(jobDir.length + 1), bytes, sha256, mime })),
  }, null, 2)}\n`);
  artifacts.push(artifact('manifest', manifestPath, 'application/json'));

  const fallbackNote = spec.archetypeFallback ? ` I don't have a "${spec.subject}" rig, so this is the generic adventurer — say a knight, wizard, ninja, robot, skeleton or goblin for one of those.` : '';
  const extras = [run.gifPath ? 'a GIF preview' : null, run.mp4Path ? 'an MP4 loop' : null].filter(Boolean).join(' and ');
  const spoken = `Animated a ${spec.frames}-frame ${spec.archetype} ${spec.action} cycle in OpenToonz: ${spec.frames} PNG frames (${spec.cell}px), a ${run.layout.columns}×${run.layout.rows} sprite sheet with JSON frame data${extras ? `, plus ${extras}` : ''}.${run.gifNote ? ` ${run.gifNote}` : ''}${fallbackNote} It's saved locally only — nothing was listed, priced or published.`;
  return finish('PRODUCED', spoken, null, {
    jobDir, command, framePaths: run.framePaths, sheetPath: run.sheetPath, jsonPath: run.jsonPath, gifPath: run.gifPath, mp4Path: run.mp4Path,
    manifestPath, artifacts, timings: { renderMs, warmMs, totalMs: 0 },
  });
}

// ── Sell / list / publish / price: PROPOSAL ONLY ────────────────────────────────────────────────────

export type AssetSaleAction = 'list' | 'publish' | 'price' | 'sell' | 'upload';

export interface SpriteAssetRef { jobDir: string; slug: string; sheetPath: string | null; gifPath: string | null; manifestPath: string }

export interface AssetSaleProposal {
  status: 'PROPOSED';
  executed: false;
  requiresOperatorGoAhead: true;
  outboundNetwork: false;
  moneyMovement: false;
  actions: AssetSaleAction[];
  channel: string | null;
  priceUsd: number | null;
  asset: SpriteAssetRef | null;
  listingDraft: { title: string; description: string; tags: string[] } | null;
  spoken: string;
}

const SALE_CHANNELS: Array<[string, RegExp]> = [
  ['itch.io', /\bitch(?:\.io)?\b/i], ['Unity Asset Store', /\bunity\s+asset\s+store\b/i], ['Gumroad', /\bgumroad\b/i],
  ['Etsy', /\betsy\b/i], ['eBay', /\bebay\b/i], ['OpenGameArt', /\bopengameart\b/i], ['Shopify store', /\bshopify\b/i],
  ['the operator\'s store', /\b(?:my|our)\s+(?:store|shop)\b/i],
];

export function detectAssetSaleActions(transcript: string): AssetSaleAction[] {
  const t = String(transcript ?? '').toLowerCase();
  const actions: AssetSaleAction[] = [];
  if (/\b(?:sell|selling|for\s+sale)\b/.test(t)) actions.push('sell');
  if (/\blist(?:ing)?\b/.test(t)) actions.push('list');
  if (/\b(?:publish|post)\b/.test(t)) actions.push('publish');
  if (/\bupload\b/.test(t)) actions.push('upload');
  if (/\b(?:price|pricing|charge)\b|\$\s?\d/.test(t)) actions.push('price');
  return actions;
}

/** Newest produced sprite under the media root (by its manifest), or null. Read-only. */
export function findLatestSpriteAsset(outRoot: string = getGeneratedMediaDir()): SpriteAssetRef | null {
  let best: { ref: SpriteAssetRef; mtime: number } | null = null;
  let entries: string[] = [];
  try { entries = readdirSync(outRoot).filter((d) => d.startsWith('sprite_')); } catch { return null; }
  for (const dir of entries) {
    const manifestPath = join(outRoot, dir, 'manifest.json');
    try {
      const mtime = statSync(manifestPath).mtimeMs;
      if (best && mtime <= best.mtime) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { spec?: { slug?: string }; artifacts?: Array<{ role: string; file: string }> };
      const file = (role: string) => { const a = manifest.artifacts?.find((x) => x.role === role); return a ? join(outRoot, dir, a.file) : null; };
      best = { mtime, ref: { jobDir: join(outRoot, dir), slug: manifest.spec?.slug ?? dir, sheetPath: file('sheet'), gifPath: file('gif'), manifestPath } };
    } catch { /* not a finished sprite job */ }
  }
  return best?.ref ?? null;
}

/**
 * A sale/listing/publish/price request becomes a PROPOSAL — never an action. It names what would be done
 * and where, drafts the listing text locally, and states plainly that nothing was posted, priced or sold
 * and that no network call or money movement happened. The operator's explicit go-ahead is required,
 * and even then there is no marketplace connector wired, so the outcome is a ready listing package.
 */
export function proposeAssetSale(input: { transcript: string; asset: SpriteAssetRef | null }): AssetSaleProposal {
  const actions = detectAssetSaleActions(input.transcript);
  const channel = SALE_CHANNELS.find(([, re]) => re.test(input.transcript))?.[0] ?? null;
  const priceMatch = /\$\s?(\d{1,5}(?:\.\d{1,2})?)/.exec(input.transcript);
  const priceUsd = priceMatch ? Number(priceMatch[1]) : null;
  const asset = input.asset;
  const pretty = asset ? asset.slug.replace(/_/g, ' ') : null;
  const listingDraft = asset ? {
    title: `Pixel ${pretty} sprite sheet`,
    description: `Animated pixel-art ${pretty} cycle: PNG frames, a packed sprite sheet with JSON frame data${asset.gifPath ? ', and a GIF preview' : ''}. Rendered with OpenToonz.`,
    tags: ['pixel art', 'sprite sheet', 'game asset', ...asset.slug.split('_')],
  } : null;
  const what = [actions.length ? actions.join('/') : 'list', pretty ? `the ${pretty} sprite` : 'a sprite (none has been produced yet)', channel ? `on ${channel}` : null, priceUsd !== null ? `at $${priceUsd}` : null].filter(Boolean).join(' ');
  return {
    status: 'PROPOSED', executed: false, requiresOperatorGoAhead: true, outboundNetwork: false, moneyMovement: false,
    actions, channel, priceUsd, asset, listingDraft,
    spoken: `That's a sale step, so it stays a proposal: ${what}. Nothing has been listed, priced, published or sold, and no network call was made. It only moves with your explicit go-ahead — and Solomon has no marketplace connector wired, so after approval I hand you the ready listing package to post yourself.`,
  };
}

/** What a go-ahead on a sale proposal does: nothing outbound. Returns the honest settlement. */
export function settleAssetSaleProposal(proposal: AssetSaleProposal): { executed: false; spoken: string } {
  const where = proposal.asset ? ` The listing package is in ${proposal.asset.jobDir} (sheet, frames, JSON${proposal.asset.gifPath ? ', GIF' : ''}, manifest)${proposal.listingDraft ? ` with a drafted title: "${proposal.listingDraft.title}"` : ''}.` : ' There is no produced sprite to list yet.';
  return { executed: false, spoken: `No marketplace connector is wired in Solomon, so nothing was listed, priced, published or sold, and no money moved.${where}` };
}
