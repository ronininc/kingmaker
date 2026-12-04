import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { getDataRoot, getRuntimeRoot } from '../utils/runtime-paths.js';
import type { SceneGraph, SceneObject, Vec3 } from './spatial-exploration-engine.js';

export interface Open3dToolchainReport {
  state: 'AVAILABLE' | 'CONFIG_HOLD';
  python: string | null;
  worker: string | null;
  version: string | null;
  role: 'OBSERVATION_ONLY';
}

export interface Open3dAugmentationRequest {
  environmentId: string;
  points?: unknown;
  artifactPath?: string;
  voxelSize?: unknown;
  clusterEps?: unknown;
  minClusterPoints?: unknown;
}

interface WorkerObject {
  id: string;
  kind: string;
  label: string;
  position: Vec3;
  extent: Vec3;
  pointCount: number;
  sourceDigest: string;
}

interface WorkerResult {
  ok: boolean;
  error?: string;
  operation?: string;
  engine?: { name?: string; version?: string };
  inputPointCount?: number;
  derivedPointCount?: number;
  sourceDigest?: string;
  geometryKind?: string;
  vertexCount?: number;
  triangleCount?: number;
  objects?: WorkerObject[];
  authority?: string;
  physicalActionPerformed?: boolean;
  networkUsed?: boolean;
}

const MAX_REQUEST_BYTES = 6 * 1024 * 1024;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const MAX_ARTIFACT_BYTES = 256 * 1024 * 1024;

function pythonCandidates(): string[] {
  const override = String(process.env.SOLOMON_OPEN3D_PYTHON ?? '').trim();
  return [
    override,
    join(homedir(), 'Library', 'Application Support', 'solomon-desktop', 'runtimes', 'dimos-venv', 'bin', 'python'),
    join(getRuntimeRoot(), '.solomon-upstreams', 'venv-dimos', 'bin', 'python'),
    resolve(process.cwd(), '.solomon-upstreams', 'venv-dimos', 'bin', 'python'),
    '/opt/homebrew/bin/python3.12',
    '/usr/local/bin/python3.12',
  ].filter(Boolean);
}

function workerCandidates(): string[] {
  const override = String(process.env.SOLOMON_OPEN3D_WORKER ?? '').trim();
  return [
    override,
    join(getRuntimeRoot(), 'server', 'open3d_spatial_worker.py'),
    join(getRuntimeRoot(), 'server', 'voice-sidecar', 'open3d_spatial_worker.py'),
    join(process.cwd(), 'server', 'voice-sidecar', 'open3d_spatial_worker.py'),
  ].filter(Boolean);
}

function resolveToolchain(): { python: string | null; worker: string | null; version: string | null } {
  const worker = workerCandidates().find((candidate) => existsSync(candidate)) ?? null;
  for (const python of pythonCandidates()) {
    if (!existsSync(python)) continue;
    // Discovery must stay cheap on the 8 GB coordinator. Importing Open3D loads
    // its native geometry stack and intermittently exceeded this synchronous
    // readiness probe under aggregate render load, falsely reporting the
    // installed runtime as missing. Package metadata + module-spec discovery
    // proves the interpreter can resolve the pinned package; runWorker performs
    // the real native import and operation before any result is accepted.
    const check = spawnSync(python, ['-I', '-c', 'import importlib.util; from importlib.metadata import version; assert importlib.util.find_spec("open3d"); print(version("open3d"))'], {
      encoding: 'utf8', timeout: 10_000, windowsHide: true,
      env: { PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp', PYTHONDONTWRITEBYTECODE: '1' },
    });
    if (check.status === 0 && String(check.stdout).trim()) return { python, worker, version: String(check.stdout).trim().slice(0, 40) };
  }
  return { python: null, worker, version: null };
}

export function open3dToolchainReport(): Open3dToolchainReport {
  const resolved = resolveToolchain();
  return {
    state: resolved.python && resolved.worker ? 'AVAILABLE' : 'CONFIG_HOLD',
    python: resolved.python,
    worker: resolved.worker,
    version: resolved.version,
    role: 'OBSERVATION_ONLY',
  };
}

function governedArtifactPath(value: string): string {
  const root = resolve(getDataRoot());
  const absolute = resolve(isAbsolute(value) ? value : join(root, value));
  if (absolute !== root && !absolute.startsWith(`${root}${sep}`)) throw new Error('OPEN3D_ARTIFACT_OUTSIDE_GOVERNED_DATA_ROOT');
  if (!existsSync(absolute) || !statSync(absolute).isFile()) throw new Error('OPEN3D_ARTIFACT_NOT_FOUND');
  if (statSync(absolute).size > MAX_ARTIFACT_BYTES) throw new Error('OPEN3D_ARTIFACT_TOO_LARGE');
  return absolute;
}

async function runWorker(request: Record<string, unknown>): Promise<WorkerResult> {
  const toolchain = resolveToolchain();
  if (!toolchain.python || !toolchain.worker) throw new Error('OPEN3D_RUNTIME_CONFIG_HOLD');
  const serialized = JSON.stringify(request);
  if (Buffer.byteLength(serialized) > MAX_REQUEST_BYTES) throw new Error('OPEN3D_REQUEST_TOO_LARGE');
  return new Promise<WorkerResult>((done, reject) => {
    const child = spawn(toolchain.python!, ['-I', toolchain.worker!], {
      stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true,
      env: {
        PATH: process.env.PATH ?? '', TMPDIR: process.env.TMPDIR ?? '/tmp',
        PYTHONDONTWRITEBYTECODE: '1', OMP_NUM_THREADS: '4', OPENBLAS_NUM_THREADS: '4',
      },
    });
    let stdout = Buffer.alloc(0); let stderr = Buffer.alloc(0); let settled = false;
    const finish = (error?: Error) => {
      if (settled) return; settled = true; clearTimeout(timer);
      if (error) return reject(error);
      try {
        const parsed = JSON.parse(stdout.toString('utf8')) as WorkerResult;
        if (!parsed.ok) return reject(new Error(parsed.error || 'OPEN3D_WORKER_FAILED'));
        done(parsed);
      } catch { reject(new Error(`OPEN3D_WORKER_INVALID_OUTPUT:${stderr.toString('utf8').slice(0, 160)}`)); }
    };
    const timer = setTimeout(() => { child.kill('SIGKILL'); finish(new Error('OPEN3D_WORKER_TIMEOUT')); }, 60_000);
    child.stdout.on('data', (chunk: Buffer) => {
      stdout = Buffer.concat([stdout, chunk]);
      if (stdout.length > MAX_OUTPUT_BYTES) { child.kill('SIGKILL'); finish(new Error('OPEN3D_OUTPUT_TOO_LARGE')); }
    });
    child.stderr.on('data', (chunk: Buffer) => { stderr = Buffer.concat([stderr, chunk]).subarray(0, 64 * 1024); });
    child.on('error', (error) => finish(error));
    child.on('close', () => finish());
    child.stdin.end(serialized);
  });
}

function accentFor(sourceDigest: string, index: number): string {
  const bytes = createHash('sha256').update(`${sourceDigest}:${index}`).digest();
  return `#${[0, 1, 2].map((offset) => (80 + bytes[offset]! % 160).toString(16).padStart(2, '0')).join('')}`;
}

function sceneObject(row: WorkerObject, index: number, engineVersion: string): SceneObject {
  const largestExtent = Math.max(Math.abs(row.extent.x), Math.abs(row.extent.y), Math.abs(row.extent.z), 0.2);
  return {
    id: row.id,
    kind: row.kind,
    label: row.label,
    position: row.position,
    style: { accent: accentFor(row.sourceDigest, index), material: 'open3d-derived-surface', emissive: false, scale: Math.min(20, largestExtent) },
    props: {
      source: 'open3d', authority: 'DERIVED_OBSERVATION', sourceDigest: row.sourceDigest,
      pointCount: row.pointCount, extent: row.extent, engineVersion,
      physicalActionPerformed: false, networkUsed: false,
    },
  };
}

export async function augmentSceneWithOpen3d(input: Open3dAugmentationRequest): Promise<{
  graph: SceneGraph; proof: Record<string, unknown>;
}> {
  const environmentId = String(input.environmentId ?? '').trim().slice(0, 128);
  if (!environmentId) throw new Error('OPEN3D_ENVIRONMENT_ID_REQUIRED');
  const operation = input.artifactPath ? 'inspect_artifact' : 'augment_points';
  const request: Record<string, unknown> = {
    operation, points: input.points, voxelSize: input.voxelSize, clusterEps: input.clusterEps,
    minClusterPoints: input.minClusterPoints,
    ...(input.artifactPath ? { artifactPath: governedArtifactPath(input.artifactPath) } : {}),
  };
  const result = await runWorker(request);
  const version = String(result.engine?.version ?? 'unknown');
  const objects = (result.objects ?? []).slice(0, 200).map((row, index) => sceneObject(row, index, version));
  if (!objects.length) throw new Error('OPEN3D_DERIVED_OBJECTS_EMPTY');
  return {
    graph: { environmentId, objects },
    proof: {
      engine: 'Open3D', engineVersion: version, operation,
      inputPointCount: result.inputPointCount ?? null, derivedPointCount: result.derivedPointCount ?? null,
      geometryKind: result.geometryKind ?? null, vertexCount: result.vertexCount ?? null, triangleCount: result.triangleCount ?? null,
      sourceDigest: result.sourceDigest ?? null, objectCount: objects.length,
      authority: 'DERIVED_OBSERVATION', physicalActionPerformed: false, networkUsed: false,
    },
  };
}
