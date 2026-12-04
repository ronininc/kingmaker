// FLUX-LOCAL through stable-diffusion.cpp — the governed executor behind open-gen model 'flux-local'.
//
// stable-diffusion.cpp runs FLUX.1 when it is handed the model as FOUR separate files:
//   --diffusion-model <flux1-schnell.{safetensors,gguf}>  --clip_l <clip_l>  --t5xxl <t5xxl>  --vae <ae>
// plus the schnell sampling contract (--cfg-scale 1.0, --sampling-method euler, ~4 steps). This lane builds
// exactly that invocation, and only after EVERY one of the four files has passed the hash-pinned media-weights
// gate (media-weights-manifest.ts: manifest → pin → streamed sha256 → licence). One pinned diffusion file does
// not vouch for the text encoders or the VAE; a PENDING_PIN component blocks the whole lane with its name.
//
// The spawn is admitted through the unified heavy-job door (admitHeavyJob kind 'sd-raster') with a RAM
// estimate derived from the pinned component sizes — so on the 8GB M3 profile a FLUX.1 component set that
// cannot fit is refused CONFIG_HOLD instead of being started and swapping the box to death. The refusal is a
// typed deferral (open-gen-deferral.ts): the adapter reports it as status CONFIG_HOLD, not as a failed render.
//
// Generation is capped at SOLOMON_FLUX_MAX_SIDE (default 1024) on the long side, snapped to multiples of 64;
// a larger delivery size is reached by an ffmpeg lanczos upscale of the generated frame (same seam as the SD
// raster lane). Nothing here downloads a weight, and nothing here fabricates pixels: no binary / no pinned
// set → an honest RENDER_EXECUTION_DEFERRED with the reason, never an image.

import { existsSync, mkdirSync, renameSync, rmdirSync, rmSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { describeHeavyRefusal } from '../heavy-job-admission.js';
import { pacedExecFile, runPacedHeavyJob } from '../paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from '../heavy-slot-manager.js';
import { resolveFfmpeg } from '../hardware-video-encode.js';
import {
  findManifestEntry, gatePinnedMediaWeight, loadMediaWeightsManifest, pinnedMediaWeightPreHashRefusal,
  type MediaWeightsManifest, type PinnedGateStage,
} from '../media-weights-manifest.js';
import { resolveSdcppBinary, runLanczosUpscale, type LanczosUpscaleArgs } from './sdcpp-raster-lane.js';
import { OpenGenExecutionDeferred } from './open-gen-deferral.js';
import type { OpenGenExecutor, OpenGenRenderRequest } from './open-gen-adapter.js';

export type FluxComponentRole = 'diffusion' | 'clip_l' | 't5xxl' | 'vae';

export interface FluxComponentSpec {
  role: FluxComponentRole;
  /** The media-weights manifest entry that must pin this file. */
  manifestId: string;
  /** The stable-diffusion.cpp flag that receives the path. */
  flag: string;
  /** Explicit per-file path overrides, checked before SOLOMON_FLUX_WEIGHTS_DIR. */
  envKeys: string[];
}

export const FLUX_COMPONENTS: readonly FluxComponentSpec[] = Object.freeze([
  { role: 'diffusion', manifestId: 'flux1-schnell', flag: '--diffusion-model', envKeys: ['SOLOMON_FLUX_WEIGHTS', 'SOLOMON_FLUX_DIFFUSION'] },
  { role: 'clip_l', manifestId: 'flux1-clip-l', flag: '--clip_l', envKeys: ['SOLOMON_FLUX_CLIP_L'] },
  { role: 't5xxl', manifestId: 'flux1-t5xxl', flag: '--t5xxl', envKeys: ['SOLOMON_FLUX_T5XXL'] },
  { role: 'vae', manifestId: 'flux1-schnell-vae', flag: '--vae', envKeys: ['SOLOMON_FLUX_VAE'] },
]);

/** Directory searched for each component's manifest filenames when no per-file override is set. */
export const FLUX_WEIGHTS_DIR_ENV = 'SOLOMON_FLUX_WEIGHTS_DIR';
export const FLUX_MAX_SIDE_ENV = 'SOLOMON_FLUX_MAX_SIDE';
export const FLUX_DEFAULT_MAX_SIDE = 1024;

export interface FluxComponentStatus {
  role: FluxComponentRole;
  manifestId: string;
  path: string | null;
  allowed: boolean;
  /**
   * Where it was decided: a gate stage, MISSING_FILE (nothing on disk), ROLE_MISMATCH (a file pinned for another
   * role), or HASH_NOT_SPENT (manifest + pin are fine, but the lane cannot run — no sd.cpp binary — so the
   * multi-GB streamed hash was deliberately not spent; the file is NOT claimed verified).
   */
  stage: PinnedGateStage | 'MISSING_FILE' | 'ROLE_MISMATCH' | 'HASH_NOT_SPENT';
  bytes: number | null;
  sha256: string | null;
  reason: string;
}

export interface FluxLocalReadiness {
  ready: boolean;
  sdcpp: string | null;
  /** Needed only when the delivery size exceeds the generation cap. */
  ffmpeg: string | null;
  components: FluxComponentStatus[];
  /** RAM estimate for the admission door, from the pinned component sizes (null until all are pinned). */
  estimatedMb: number | null;
  reason: string;
}

function resolveComponentPath(spec: FluxComponentSpec, manifest: MediaWeightsManifest, env: NodeJS.ProcessEnv): string | null {
  for (const key of spec.envKeys) {
    const v = String(env[key] ?? '').trim();
    if (v) return v; // an explicit path is used as given — a missing file is reported, not silently replaced
  }
  // the weights dir, then the folder the diffusion model lives in (operators keep the set together)
  const diffusion = String(env.SOLOMON_FLUX_WEIGHTS ?? '').trim();
  const dirs = [String(env[FLUX_WEIGHTS_DIR_ENV] ?? '').trim(), diffusion ? dirname(diffusion) : ''].filter(Boolean);
  const entry = manifest.entries.find((e) => e.id === spec.manifestId);
  for (const dir of dirs) for (const name of entry?.filenames ?? []) {
    const candidate = join(dir, name);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/**
 * RAM the FLUX job is expected to need: the weights it maps (sum of the pinned file sizes) + ~10% for
 * dequant/working copies + a compute-buffer allowance. An ESTIMATE, stated as one — the admission door
 * turns it into ADMIT / SERIALIZE / CONFIG_HOLD against the box's real budget.
 */
export function estimateFluxRamMb(componentBytes: number[]): number {
  const mib = componentBytes.reduce((s, b) => s + Math.max(0, b), 0) / (1024 * 1024);
  return Math.ceil(mib * 1.1) + 768;
}

/**
 * Truthful readiness: the sd.cpp binary AND every FLUX component through the pinned-weight gate.
 *
 * COST. The binary is checked FIRST: without it the lane cannot run, so the components get only the cheap
 * checks (on disk, right role, in the manifest, pinned) and the streamed sha256 of ~10–17GB of weights is not
 * spent (stage HASH_NOT_SPENT — never reported as verified). With the binary, each component goes through the
 * full gate, whose digest is cached by file identity + change stamps (media-weights-manifest), so a render after
 * the first reads only stat() — and a file that changed is re-hashed.
 */
export async function fluxLocalReadiness(opts: { env?: NodeJS.ProcessEnv; manifest?: MediaWeightsManifest } = {}): Promise<FluxLocalReadiness> {
  const env = opts.env ?? process.env;
  const manifest = opts.manifest ?? loadMediaWeightsManifest(env).manifest;
  const sdcpp = resolveSdcppBinary(env);
  const ffmpeg = resolveFfmpeg(env);
  const components: FluxComponentStatus[] = [];
  for (const spec of FLUX_COMPONENTS) {
    const path = resolveComponentPath(spec, manifest, env);
    const base = { role: spec.role, manifestId: spec.manifestId, path, bytes: null, sha256: null };
    if (!path || !existsSync(path)) {
      const names = manifest.entries.find((e) => e.id === spec.manifestId)?.filenames.join(' | ') ?? spec.manifestId;
      components.push({ ...base, allowed: false, stage: 'MISSING_FILE', reason: path ? `${spec.role} file ${path} does not exist` : `no ${spec.role} file (set ${spec.envKeys[0]} or ${FLUX_WEIGHTS_DIR_ENV} containing one of: ${names})` });
      continue;
    }
    const entry = findManifestEntry(manifest, path);
    if (entry && entry.id !== spec.manifestId) {
      components.push({ ...base, allowed: false, stage: 'ROLE_MISMATCH', reason: `${basename(path)} is the manifest's ${entry.id}, not ${spec.manifestId} — refused as the ${spec.role} component` });
      continue;
    }
    if (!sdcpp) {
      const refusal = pinnedMediaWeightPreHashRefusal(path, { manifest });
      components.push(refusal
        ? { ...base, allowed: false, stage: refusal.stage, reason: refusal.reason }
        : { ...base, allowed: false, stage: 'HASH_NOT_SPENT', reason: `${basename(path)} is pinned, but its sha256 was not checked: the sd.cpp binary is missing, so the lane cannot run and its weights were not read` });
      continue;
    }
    const gate = await gatePinnedMediaWeight(path, { manifest });
    components.push({
      ...base, allowed: gate.allowed, stage: gate.stage,
      bytes: gate.verification?.actualBytes ?? null, sha256: gate.verification?.actualSha256 ?? null, reason: gate.reason,
    });
  }
  const blocked = components.filter((c) => !c.allowed);
  const estimatedMb = blocked.length ? null : estimateFluxRamMb(components.map((c) => c.bytes ?? 0));
  if (!sdcpp) return { ready: false, sdcpp, ffmpeg, components, estimatedMb, reason: 'sd.cpp binary not found (set SOLOMON_SDCPP_BIN or install stable-diffusion.cpp).' };
  if (blocked.length) {
    return { ready: false, sdcpp, ffmpeg, components, estimatedMb, reason: `FLUX component set not cleared: ${blocked.map((c) => `${c.role}=${c.stage}`).join(', ')} — ${blocked[0].reason}` };
  }
  return { ready: true, sdcpp, ffmpeg, components, estimatedMb, reason: `sd.cpp + all four FLUX components sha256-pinned and licence-cleared (~${estimatedMb}MB estimated).` };
}

/** Long side capped (8GB tier), both sides snapped DOWN to multiples of 64 (floor 256), aspect preserved. */
export function fluxGenerationSize(width: number, height: number, maxSide = FLUX_DEFAULT_MAX_SIDE): { width: number; height: number } {
  const cap = Math.max(256, Math.floor(maxSide / 64) * 64);
  const scale = Math.min(1, cap / Math.max(width, height));
  const snap = (v: number) => Math.max(256, Math.min(cap, Math.floor((v * scale) / 64) * 64));
  return { width: snap(width), height: snap(height) };
}

export interface FluxArgsInput {
  paths: Record<FluxComponentRole, string>;
  request: OpenGenRenderRequest;
  width: number;
  height: number;
  output: string;
}

/** The exact stable-diffusion.cpp FLUX.1-schnell invocation (argv — no shell, the prompt is one argument). */
export function buildFluxSdcppArgs({ paths, request, width, height, output }: FluxArgsInput): string[] {
  const args: string[] = [];
  for (const spec of FLUX_COMPONENTS) args.push(spec.flag, paths[spec.role]);
  args.push(
    '-p', request.prompt,
    '--cfg-scale', '1.0',
    '--sampling-method', 'euler',
    '--steps', String(Math.max(1, Math.min(request.steps, 8))),
    '-W', String(width),
    '-H', String(height),
    '--seed', String(request.seed),
    '-o', output,
  );
  return args;
}

export interface FluxSdcppExecutorDeps {
  readiness: FluxLocalReadiness;
  /** Injected for tests; defaults to execFile of the resolved sd.cpp binary (inside the admitted lease). */
  runSd?: (bin: string, args: string[]) => Promise<void>;
  runLanczos?: (args: LanczosUpscaleArgs) => Promise<void>;
  maxSide?: number;
}

async function defaultRunSd(bin: string, args: string[]): Promise<void> {
  // Paced with its admitted job; the 30 min limit counts running time only.
  await pacedExecFile(bin, args, { timeout: 30 * 60_000, maxBuffer: 8_000_000 });
}

export function createFluxSdcppExecutor(deps: FluxSdcppExecutorDeps): OpenGenExecutor {
  return async (request, context) => {
    const readiness = deps.readiness;
    if (!readiness.ready || !readiness.sdcpp) throw new OpenGenExecutionDeferred('BLOCKED', `flux-local not ready — ${readiness.reason}`);
    if (request.model !== 'flux-local') throw new Error(`FLUX_LANE_MODEL_MISMATCH: ${request.model}`);
    const paths = Object.fromEntries(readiness.components.map((c) => [c.role, c.path])) as Record<FluxComponentRole, string>;
    const maxSide = deps.maxSide ?? (Number(process.env[FLUX_MAX_SIDE_ENV]) || FLUX_DEFAULT_MAX_SIDE);
    const gen = fluxGenerationSize(request.width, request.height, maxSide);
    const needsUpscale = gen.width !== request.width || gen.height !== request.height;
    if (needsUpscale && !readiness.ffmpeg) throw new OpenGenExecutionDeferred('BLOCKED', `${request.width}x${request.height} exceeds the ${gen.width}x${gen.height} FLUX generation size and ffmpeg (lanczos upscale) is not available.`, ['ffmpeg']);
    mkdirSync(context.outDir, { recursive: true });
    const delivered = join(context.outDir, request.outputName.endsWith('.png') ? request.outputName : `${request.outputName}.png`);
    // outDir is typically SERVED (Titan's evidence-screenshots). Everything is written under flux-work/ first and
    // only a finished image is renamed into place: a crash, timeout or failed upscale (any exit but success)
    // removes the partial generation, the partial upscale and the work dir — never a half-written PNG left
    // behind, and never a pre-existing delivered file clobbered by a failed run.
    const workDir = join(dirname(delivered), 'flux-work');
    mkdirSync(workDir, { recursive: true });
    const stem = `flux-${context.inputHash.slice(0, 16)}`;
    const generated = join(workDir, `${stem}-${gen.width}x${gen.height}.png`);
    const staged = join(workDir, `${stem}-deliver-${request.width}x${request.height}.png`);
    try {
      rmSync(generated, { force: true });
      rmSync(staged, { force: true });
      const args = buildFluxSdcppArgs({ paths, request, width: gen.width, height: gen.height, output: generated });
      const runSd = deps.runSd ?? defaultRunSd;
      const run = await runPacedHeavyJob({
        kind: 'sd-raster',
        estimatedMb: readiness.estimatedMb ?? HEAVY_JOB_RAM_ESTIMATES_MB.sdRaster,
        owner: 'flux-sdcpp-lane',
        maxHoldMs: 31 * 60_000,
      }, () => runSd(readiness.sdcpp!, args));
      // Paced: memory pressure, a shed, a busy slot or a timeout make the job wait and slow down, never fail. A
      // refusal that remains is a DEFERRAL, never a failed render: CONFIG_HOLD (the budget cannot fit this
      // component set on this machine) surfaces as the OpenGenResult status CONFIG_HOLD; a cancel as BLOCKED.
      if (!run.ok) {
        const hold = run.refusal.state === 'CONFIG_HOLD';
        throw new OpenGenExecutionDeferred(hold ? 'CONFIG_HOLD' : 'BLOCKED',
          `heavy admission refused the FLUX job (${run.refusal.state}) — ${describeHeavyRefusal(run.refusal)}`,
          hold ? [`heavy-admission-budget:sd-raster:${run.refusal.estimatedMb}MB`] : [], run.refusal.retryable);
      }
      if (!existsSync(generated)) throw new Error('FLUX_NO_OUTPUT: sd.cpp exited without writing the image');
      if (needsUpscale) {
        await (deps.runLanczos ?? runLanczosUpscale)({ ffmpeg: readiness.ffmpeg!, input: generated, output: staged, width: request.width, height: request.height });
        renameSync(staged, delivered);
      } else renameSync(generated, delivered);
    } finally {
      rmSync(generated, { force: true });
      rmSync(staged, { force: true });
      try { rmdirSync(workDir); } catch { /* not empty: a concurrent render is still using it */ }
    }
    return { filePath: delivered, mimeType: 'image/png' };
  };
}
