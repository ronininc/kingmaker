// ISOLATED CINEMATIC PRODUCTION — the authored-motion contract for Solomon/Titan.
//
// This module deliberately does not execute Blender. It prepares a sealed, tenant/job-scoped
// production bundle that the existing durable production runner and shared heavy-render slot can
// execute. Source assets are copied by content digest; renderers never receive arbitrary source
// paths and an active production never mutates the operator's originals.

import { createHash, randomUUID } from 'node:crypto';
import {
  chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, closeSync,
  readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync,
} from 'node:fs';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { getDataRoot, safeTenantSegment } from '../utils/runtime-paths.js';

const MAX_ASSET_BYTES = 512 * 1024 * 1024;
const MAX_DURATION_FRAMES = 1_440; // one minute at the fixed 24fps production clock
const ALLOWED_EXTENSIONS = new Set(['.glb', '.gltf', '.fbx', '.blend', '.png', '.jpg', '.jpeg', '.exr', '.wav', '.mp3', '.ogg']);

export type CinematicAssetRole = 'character' | 'environment' | 'animation' | 'texture' | 'audio';
export interface CinematicAssetInput {
  id: string;
  role: CinematicAssetRole;
  sourcePath: string;
  license: string;
}
export interface SealedCinematicAsset {
  id: string;
  role: CinematicAssetRole;
  fileName: string;
  path: string;
  sha256: string;
  bytes: number;
  license: string;
}
export type TraversalMove = 'launch' | 'flight' | 'dive' | 'bank' | 'swing' | 'landing';
export type CameraMode = 'pursuit' | 'aerial' | 'close' | 'orbit';
export interface TraversalKeyframe {
  frame: number;
  position: [number, number, number];
  move: TraversalMove;
  rollDeg?: number;
  pitchDeg?: number;
}
export interface CameraShot {
  startFrame: number;
  endFrame: number;
  mode: CameraMode;
  lensMm?: number;
  distance?: number;
}
export interface HeroTraversalPlan {
  title: string;
  width: number;
  height: number;
  fps: 24;
  frames: number;
  trajectory: TraversalKeyframe[];
  shots: CameraShot[];
  cape: { enabled: boolean; windStrength: number; quality: number };
  city: { blocks: number; traffic: number; seed: number };
}
export interface CinematicBundle {
  version: 1;
  bundleId: string;
  tenantId: string;
  jobId: string;
  createdAt: string;
  root: string;
  manifestPath: string;
  plan: HeroTraversalPlan;
  assets: SealedCinematicAsset[];
  manifestSha256: string;
}

const sha256 = (value: Buffer | string): string => createHash('sha256').update(value).digest('hex');
const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const inside = (candidate: string, root: string): boolean => candidate === root || candidate.startsWith(`${root}${sep}`);

function assertId(value: string, label: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(value)) throw new Error(`${label} must be a bounded identifier.`);
}

export function validateHeroTraversalPlan(plan: HeroTraversalPlan): HeroTraversalPlan {
  if (!plan || typeof plan !== 'object') throw new Error('Cinematic plan is required.');
  if (!Number.isInteger(plan.frames) || plan.frames < 24 || plan.frames > MAX_DURATION_FRAMES) throw new Error(`frames must be 24..${MAX_DURATION_FRAMES}.`);
  if (plan.fps !== 24) throw new Error('Cinematic production uses a fixed 24fps clock.');
  if (!Number.isInteger(plan.width) || plan.width < 320 || plan.width > 3840 || !Number.isInteger(plan.height) || plan.height < 180 || plan.height > 2160) throw new Error('resolution is outside the bounded production envelope.');
  if (!Array.isArray(plan.trajectory) || plan.trajectory.length < 2 || plan.trajectory.length > 64) throw new Error('trajectory requires 2..64 keyframes.');
  let lastFrame = 0;
  for (const key of plan.trajectory) {
    if (!Number.isInteger(key.frame) || key.frame <= lastFrame || key.frame > plan.frames) throw new Error('trajectory frames must be strictly increasing and within the production.');
    if (!Array.isArray(key.position) || key.position.length !== 3 || !key.position.every(finite) || key.position.some((v) => Math.abs(v) > 2_000)) throw new Error('trajectory positions must be finite and bounded.');
    if (!['launch', 'flight', 'dive', 'bank', 'swing', 'landing'].includes(key.move)) throw new Error('unsupported traversal move.');
    lastFrame = key.frame;
  }
  if (plan.trajectory[0].frame !== 1 || plan.trajectory.at(-1)?.frame !== plan.frames) throw new Error('trajectory must cover frame 1 through the final frame.');
  if (!Array.isArray(plan.shots) || plan.shots.length < 1 || plan.shots.length > 24) throw new Error('camera director requires 1..24 shots.');
  const coverage = new Array(plan.frames).fill(false);
  for (const shot of plan.shots) {
    if (!Number.isInteger(shot.startFrame) || !Number.isInteger(shot.endFrame) || shot.startFrame < 1 || shot.endFrame < shot.startFrame || shot.endFrame > plan.frames) throw new Error('camera shot range is invalid.');
    if (!['pursuit', 'aerial', 'close', 'orbit'].includes(shot.mode)) throw new Error('unsupported camera mode.');
    for (let frame = shot.startFrame; frame <= shot.endFrame; frame += 1) {
      if (coverage[frame - 1]) throw new Error('camera shots may not overlap.');
      coverage[frame - 1] = true;
    }
  }
  if (coverage.some((covered) => !covered)) throw new Error('camera shots must cover every frame without gaps.');
  if (!finite(plan.cape?.windStrength) || plan.cape.windStrength < 0 || plan.cape.windStrength > 50 || !Number.isInteger(plan.cape.quality) || plan.cape.quality < 1 || plan.cape.quality > 12) throw new Error('cape simulation settings are outside the bounded envelope.');
  if (!Number.isInteger(plan.city?.blocks) || plan.city.blocks < 4 || plan.city.blocks > 256 || !Number.isInteger(plan.city.traffic) || plan.city.traffic < 0 || plan.city.traffic > 128 || !Number.isInteger(plan.city.seed)) throw new Error('city settings are outside the bounded envelope.');
  return structuredClone(plan);
}

export function defaultHeroTraversalPlan(title = 'Solomon Hero Traversal Proof'): HeroTraversalPlan {
  return {
    title: String(title).slice(0, 120), width: 720, height: 1280, fps: 24, frames: 144,
    trajectory: [
      { frame: 1, position: [0, 0, 1.4], move: 'launch', pitchDeg: -18 },
      { frame: 28, position: [2, 10, 15], move: 'flight', pitchDeg: 8 },
      { frame: 62, position: [-8, 28, 28], move: 'bank', rollDeg: -32 },
      { frame: 96, position: [9, 48, 13], move: 'dive', pitchDeg: -28, rollDeg: 22 },
      { frame: 124, position: [2, 66, 7], move: 'flight', pitchDeg: 4 },
      { frame: 144, position: [0, 78, 1.4], move: 'landing', pitchDeg: 0 },
    ],
    shots: [
      { startFrame: 1, endFrame: 46, mode: 'pursuit', lensMm: 32, distance: 9 },
      { startFrame: 47, endFrame: 94, mode: 'aerial', lensMm: 42, distance: 18 },
      { startFrame: 95, endFrame: 144, mode: 'close', lensMm: 52, distance: 6 },
    ],
    cape: { enabled: true, windStrength: 8, quality: 5 },
    city: { blocks: 72, traffic: 18, seed: 1701 },
  };
}

function cinematicRoot(tenantId: string, jobId: string): string {
  const tenant = safeTenantSegment(tenantId, 'tenant', 48);
  const job = safeTenantSegment(jobId, 'job', 48);
  return join(getDataRoot(), 'cinematic-productions', tenant, job);
}

/** Prepare an immutable input bundle. allowedRoots is mandatory: a typo or forged path cannot make
 * the renderer copy an arbitrary host file into production. Symlinks and non-regular files fail closed. */
export function createCinematicBundle(input: {
  tenantId: string; jobId: string; plan: HeroTraversalPlan; assets?: CinematicAssetInput[]; allowedRoots: string[]; now?: Date;
}): CinematicBundle {
  assertId(input.tenantId, 'tenantId'); assertId(input.jobId, 'jobId');
  const plan = validateHeroTraversalPlan(input.plan);
  const allowedRoots = input.allowedRoots.map((path) => realpathSync(resolve(path)));
  if (allowedRoots.length < 1) throw new Error('At least one explicit asset root is required.');
  const root = cinematicRoot(input.tenantId, input.jobId);
  if (existsSync(root)) throw new Error('A production bundle already exists for this tenant/job; immutable jobs cannot be replaced.');
  mkdirSync(dirname(root), { recursive: true, mode: 0o700 });
  const preparingRoot = `${root}.preparing-${randomUUID()}`;
  mkdirSync(join(preparingRoot, 'assets'), { recursive: true, mode: 0o700 });
  mkdirSync(join(preparingRoot, 'outputs'), { recursive: true, mode: 0o700 });
  const assets: SealedCinematicAsset[] = [];
  const seenIds = new Set<string>();
  try {
    for (const asset of input.assets ?? []) {
      assertId(asset.id, 'asset id');
      if (!['character', 'environment', 'animation', 'texture', 'audio'].includes(asset.role)) throw new Error(`Asset ${asset.id} has an unsupported role.`);
      if (seenIds.has(asset.id)) throw new Error(`Duplicate asset id: ${asset.id}`);
      seenIds.add(asset.id);
      if (!asset.license?.trim()) throw new Error(`Asset ${asset.id} requires explicit license provenance.`);
      const unresolved = resolve(asset.sourcePath);
      if (lstatSync(unresolved).isSymbolicLink()) throw new Error(`Asset ${asset.id} may not be a symbolic link.`);
      const source = realpathSync(unresolved);
      if (!allowedRoots.some((allowed) => inside(source, allowed))) throw new Error(`Asset ${asset.id} is outside the explicit allowlist.`);
      const stat = statSync(source);
      if (!stat.isFile() || stat.size < 1 || stat.size > MAX_ASSET_BYTES) throw new Error(`Asset ${asset.id} is not a bounded regular file.`);
      const extension = extname(source).toLowerCase();
      if (!ALLOWED_EXTENSIONS.has(extension)) throw new Error(`Asset ${asset.id} has an unsupported format.`);
      const bytes = readFileSync(source);
      const digest = sha256(bytes);
      const fileName = `${digest}${extension}`;
      const preparingDestination = join(preparingRoot, 'assets', fileName);
      if (!existsSync(preparingDestination)) copyFileSync(source, preparingDestination);
      chmodSync(preparingDestination, 0o400);
      assets.push({ id: asset.id, role: asset.role, fileName, path: join(root, 'assets', fileName), sha256: digest, bytes: stat.size, license: asset.license.trim() });
    }
    const bundleId = randomUUID();
    const manifestBody = {
      version: 1 as const, bundleId, tenantId: input.tenantId, jobId: input.jobId,
      createdAt: (input.now ?? new Date()).toISOString(), plan, assets,
    };
    const manifestBytes = `${JSON.stringify(manifestBody, null, 2)}\n`;
    const manifestPath = join(root, 'manifest.json');
    const temporary = join(preparingRoot, `.manifest-${randomUUID()}.tmp`);
    writeFileSync(temporary, manifestBytes, { mode: 0o600, flag: 'wx' });
    renameSync(temporary, join(preparingRoot, 'manifest.json'));
    chmodSync(join(preparingRoot, 'manifest.json'), 0o400);
    renameSync(preparingRoot, root);
    return { ...manifestBody, root, manifestPath, manifestSha256: sha256(manifestBytes) };
  } catch (error) {
    rmSync(preparingRoot, { recursive: true, force: true });
    throw error;
  }
}

/** Atomic, cross-process lease. It supplements (not replaces) the global heavy-render slot: the slot
 * protects memory/GPU capacity; this lease protects one immutable production from two executors. */
export function acquireCinematicLease(bundle: CinematicBundle): { leasePath: string; release: () => void } {
  const leasePath = join(bundle.root, '.active-render');
  let fd: number;
  try { fd = openSync(leasePath, 'wx', 0o600); }
  catch { throw new Error('This cinematic production is already owned by another executor.'); }
  writeFileSync(fd, `${JSON.stringify({ pid: process.pid, bundleId: bundle.bundleId, manifestSha256: bundle.manifestSha256 })}\n`);
  closeSync(fd);
  let released = false;
  return {
    leasePath,
    release: () => {
      if (released) return;
      released = true;
      // Rename instead of deleting: the durable ownership receipt survives process review.
      renameSync(leasePath, join(bundle.root, `.render-released-${Date.now()}`));
    },
  };
}

/** Scene payload accepted by the bounded Blender worker. It contains no original source paths: only
 * the sealed plan and its immutable manifest address/digest. Asset import/retargeting is activated
 * later from that manifest after structural rig QA. */
export function heroTraversalBlenderScene(bundle: CinematicBundle): Record<string, unknown> {
  return {
    preset: 'hero_traversal', title: bundle.plan.title, trajectory: bundle.plan.trajectory,
    shots: bundle.plan.shots, cape: bundle.plan.cape, city: bundle.plan.city,
    productionManifestPath: bundle.manifestPath,
    productionManifestSha256: bundle.manifestSha256,
  };
}

export const CINEMATIC_LIMITS = Object.freeze({ maxAssetBytes: MAX_ASSET_BYTES, maxDurationFrames: MAX_DURATION_FRAMES, fps: 24 });
