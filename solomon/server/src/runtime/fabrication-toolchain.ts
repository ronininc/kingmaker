// Fabrication toolchain: CAD/mesh binaries (OpenSCAD, FreeCAD, Blender) + the Manifold WASM engine.
//
// 8GB ADMISSION: every RENDER/EXPORT spawn in this file (the Blender mesh-qualification worker and the
// OpenSCAD mesh + PNG export) runs INSIDE tryRunAdmittedHeavyJob — the unified heavy-job door
// (heavy-job-admission.ts) — so it is counted against the one RAM budget and serialized behind the heavy
// slot like every other render. A refusal (memory pressure, CONFIG_HOLD, slot timeout) is returned as an
// honest ADMISSION_REFUSED result and NOTHING is spawned. The only unadmitted spawns left are the bounded
// `<binary> --version` executability probes (≤5–8 s, FD stdio + SIGKILL), the same PROBE_ONLY class as
// cad-binary-resolver.ts.
//
// generateOpenScadEnclosure() stays SYNCHRONOUS for existing sync callers but no longer renders: a sync
// call cannot wait for admission, so it validates, writes the .scad source, health-probes the binary and
// returns ADMISSION_REQUIRED. The real render is generateOpenScadEnclosureAdmitted() (async).

import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawn, spawnSync, type StdioOptions } from 'node:child_process';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { getFabricationPreviewDir, getRuntimeRoot } from '../utils/runtime-paths.js';
import { detectManifoldAdapter, manifoldRecommendation, safeTenantSegment } from './fabrication-manifold.js';
import { resolveCadBinary } from './cad-binary-resolver.js';
import { describeHeavyRefusal, type HeavyAdmissionRefused } from './heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from './paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';
import { analyzeStlTopology, type StlTopology } from './fabrication-stl-topology.js';

type SubprocessToolId = 'openscad' | 'freecad' | 'blender';

export interface FabricationToolchainEntry {
  id: SubprocessToolId | 'manifold';
  label: string;
  executable: string | null;
  /**
   * AVAILABLE            — binary is present AND a bounded `--version` probe exited 0 in time.
   * PRESENT_NOT_RUNNABLE — binary is present on disk but the bounded probe hung (killed) or
   *                        exited non-zero; it must NEVER be treated as usable.
   * CONFIG_HOLD          — binary is not installed / not resolvable at all.
   */
  state: 'AVAILABLE' | 'CONFIG_HOLD' | 'PRESENT_NOT_RUNNABLE';
  role: string;
  reason?: string;
  license?: string;
  preferred?: boolean;
}

// All CAD/render binary path knowledge lives in cad-binary-resolver.ts (single source of
// truth; its Blender candidates come from THE shared blender-resolver.ts, so this lane looks
// Blender up exactly like Titan, the worker, the media catalog and the engine inventory). This lane RENDERS, so it resolves in probe mode: the resolver skips present-but-
// dead candidates (an empty 2021.01 bundle, a dangling symlink) and returns a genuinely
// runnable binary if one exists — a broken /Applications app can never shadow a working
// brew build. The resolver is driven by THIS module's injectable runner so the executability
// test seam (__setFabricationProbeRunner) still reaches every probe.
function executable(id: SubprocessToolId): string | null {
  return resolveCadBinary(id, { probe: true, runner: activeProbeRunner }).path;
}

// ── Bounded subprocess execution ────────────────────────────────────────────────
// Native CAD binaries (notably OpenSCAD) can hang indefinitely when run headless on
// a host without a GL/display context. spawnSync's `timeout` alone is not enough:
// a child that spawns grandchildren holding the inherited stdout/stderr PIPES keeps
// spawnSync blocked past the timeout. We defeat both failure modes by
//   (1) redirecting stdout/stderr to temp FILES — no pipe for a grandchild to hold
//       open, so spawnSync returns as soon as the direct child is reaped; and
//   (2) using SIGKILL as the timeout kill signal — a stuck process cannot ignore it.
// Result: every CAD subprocess FAILS FAST with an honest state instead of hanging.

interface BoundedRun {
  status: number | null;
  timedOut: boolean;
  stdout: string;
  stderr: string;
  errorMessage?: string;
}

const CAD_PROBE_TIMEOUT_MS = Math.max(1_000, Number(process.env.SOLOMON_CAD_PROBE_TIMEOUT_MS) || 5_000);
const CAD_RENDER_TIMEOUT_MS = Math.max(2_000, Number(process.env.SOLOMON_CAD_RENDER_TIMEOUT_MS) || 30_000);

function readTextFileSafe(file: string): string {
  try { return existsSync(file) ? readFileSync(file, 'utf8') : ''; } catch { return ''; }
}

function boundedSubprocess(executablePath: string, args: string[], options: { timeoutMs: number; env?: NodeJS.ProcessEnv }): BoundedRun {
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const outPath = path.join(tmpdir(), `solomon-cad-${stamp}.out`);
  const errPath = path.join(tmpdir(), `solomon-cad-${stamp}.err`);
  let outFd: number | null = null;
  let errFd: number | null = null;
  try {
    outFd = openSync(outPath, 'w');
    errFd = openSync(errPath, 'w');
    // File-descriptor stdio (never pipes) so a grandchild can never hold the stream open past the timeout.
    const stdio: StdioOptions = ['ignore', outFd, errFd];
    const result = spawnSync(executablePath, args, {
      stdio,
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
      windowsHide: true,
      ...(options.env ? { env: options.env } : {}),
    });
    const errno = (result.error as NodeJS.ErrnoException | undefined)?.code;
    const timedOut = result.signal === 'SIGKILL' || errno === 'ETIMEDOUT';
    return {
      status: result.status,
      timedOut,
      stdout: readTextFileSafe(outPath),
      stderr: readTextFileSafe(errPath),
      ...(result.error ? { errorMessage: result.error.message } : {}),
    };
  } catch (error) {
    return { status: null, timedOut: false, stdout: '', stderr: '', errorMessage: (error as Error).message };
  } finally {
    if (outFd !== null) { try { closeSync(outFd); } catch { /* already closed */ } }
    if (errFd !== null) { try { closeSync(errFd); } catch { /* already closed */ } }
    for (const file of [outPath, errPath]) { try { if (existsSync(file)) unlinkSync(file); } catch { /* best-effort cleanup */ } }
  }
}

// ── Async bounded subprocess (for ADMITTED renders) ─────────────────────────────
// Same anti-hang recipe as boundedSubprocess (FD stdio, never pipes), but asynchronous so a render
// never blocks the event loop, and run in its OWN PROCESS GROUP: at the deadline the whole group is
// SIGKILLed, so a hung grandchild (e.g. the Xvfb that xvfb-run starts) cannot outlive the timeout.

interface AsyncBoundedRun extends BoundedRun {
  elapsedMs: number;
  pid: number | null;
  signal: NodeJS.Signals | null;
}

function killProcessGroup(pid: number | undefined): void {
  if (!pid) return;
  try { process.kill(process.platform === 'win32' ? pid : -pid, 'SIGKILL'); } catch {
    try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
  }
}

function boundedSubprocessAsync(executablePath: string, args: string[], options: { timeoutMs: number; env?: NodeJS.ProcessEnv }): Promise<AsyncBoundedRun> {
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const outPath = path.join(tmpdir(), `solomon-cad-${stamp}.out`);
  const errPath = path.join(tmpdir(), `solomon-cad-${stamp}.err`);
  const started = Date.now();
  let outFd: number | null = null;
  let errFd: number | null = null;
  const cleanup = (): { stdout: string; stderr: string } => {
    for (const fd of [outFd, errFd]) if (fd !== null) { try { closeSync(fd); } catch { /* closed */ } }
    outFd = null; errFd = null;
    const out = { stdout: readTextFileSafe(outPath), stderr: readTextFileSafe(errPath) };
    for (const file of [outPath, errPath]) { try { if (existsSync(file)) unlinkSync(file); } catch { /* best effort */ } }
    return out;
  };
  return new Promise((resolve) => {
    let settled = false;
    let timedOut = false;
    const settle = (run: Omit<AsyncBoundedRun, 'stdout' | 'stderr' | 'elapsedMs'>) => {
      if (settled) return;
      settled = true;
      resolve({ ...run, ...cleanup(), elapsedMs: Date.now() - started });
    };
    let child: ReturnType<typeof spawn>;
    try {
      outFd = openSync(outPath, 'w');
      errFd = openSync(errPath, 'w');
      child = spawn(executablePath, args, {
        stdio: ['ignore', outFd, errFd],
        detached: process.platform !== 'win32',
        windowsHide: true,
        ...(options.env ? { env: options.env } : {}),
      });
    } catch (error) {
      settle({ status: null, timedOut: false, pid: null, signal: null, errorMessage: (error as Error).message });
      return;
    }
    // Detached, so the child leads its own group: a paced job paces the whole group, and the deadline counts
    // running time only (time the pacer held the group paused does not count).
    paceChild(child, { group: true });
    const timer = runningTimeout(child, options.timeoutMs, () => { timedOut = true; killProcessGroup(child.pid); });
    child.on('error', (error) => { timer.clear(); settle({ status: null, timedOut, pid: child.pid ?? null, signal: null, errorMessage: error.message }); });
    child.on('exit', (code, signal) => {
      timer.clear();
      if (timedOut) killProcessGroup(child.pid); // reap anything the hung child left in its group
      settle({ status: code, timedOut, pid: child.pid ?? null, signal });
    });
  });
}

// ── Admission for render/export spawns ───────────────────────────────────────────

/** OpenSCAD's CGAL export on an enclosure-class model; a documented estimate (override: SOLOMON_BUDGET_OPENSCAD_MB). */
export const OPENSCAD_RENDER_ESTIMATE_MB = Math.max(64, Number(process.env.SOLOMON_BUDGET_OPENSCAD_MB) || 700);
/** Blender background STL import + two EEVEE preview stills + re-export ≈ a Blender still. */
export const BLENDER_QUALIFY_ESTIMATE_MB = HEAVY_JOB_RAM_ESTIMATES_MB.blenderStill;
/** How long one try of an HTTP-driven CAD job waits for the heavy slot; a paced job then tries again (no ceiling). */
const CAD_ADMISSION_WAIT_MS = Math.max(1_000, Number(process.env.SOLOMON_CAD_ADMISSION_WAIT_MS) || 120_000);

export interface FabricationAdmissionRefusal {
  state: HeavyAdmissionRefused['state'];
  code: string;
  reason: string;
  retryable: boolean;
}

async function runAdmittedFabricationSpawn<T>(owner: string, estimatedMb: number, holdMs: number, job: () => Promise<T>):
  Promise<{ ok: true; value: T } | { ok: false; refusal: FabricationAdmissionRefusal }> {
  // Paced: a busy Mac slows the spawn and a full slot makes it wait; only CONFIG_HOLD or a cancel come back.
  const run = await runPacedHeavyJob({
    kind: 'render',
    estimatedMb,
    owner,
    lane: 'background',
    waitDeadlineMs: CAD_ADMISSION_WAIT_MS,
    maxHoldMs: holdMs + 60_000,
  }, job);
  if (run.ok) return run;
  return { ok: false, refusal: { state: run.refusal.state, code: run.refusal.code, reason: describeHeavyRefusal(run.refusal), retryable: run.refusal.retryable } };
}

// ── Runnable-executability probe (injectable seam) ───────────────────────────────
// Presence on disk (existsSync) does NOT prove a binary can run: it may be the wrong
// architecture, miss a shared library, or block forever on a display/window-server it
// cannot reach. Every toolchain entry is therefore probed by actually running
// `<binary> --version` through `boundedSubprocess` above — the same FD-stdio + SIGKILL
// anti-hang path used for real renders — so a present-but-hanging binary is reported as the
// distinct PRESENT_NOT_RUNNABLE, never a false AVAILABLE (or a misleading CONFIG_HOLD, which
// means "not installed"). The probe RUNNER is injectable (see __setFabricationProbeRunner)
// so the executability contract can be proven deterministically without a real binary
// hanging the test.

const versionMatch: Record<SubprocessToolId, RegExp> = {
  openscad: /openscad/i,
  freecad: /freecad/i,
  blender: /blender/i,
};

/**
 * Environment for a fabrication probe/spawn. OpenSCAD's Qt builds honour
 * QT_QPA_PLATFORM=offscreen / QT_OPENGL=software to run headless; the flag is silently
 * ignored by non-Qt builds, so it is never harmful.
 */
function invocationEnv(id: SubprocessToolId): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME || homedir(),
    TMPDIR: process.env.TMPDIR ?? '/tmp',
  };
  if (id === 'openscad') {
    env.QT_QPA_PLATFORM = 'offscreen';
    env.QT_OPENGL = 'software';
  }
  return env;
}

export interface FabricationProbeInvocation {
  id: SubprocessToolId;
  executable: string;
  args: string[];
  timeoutMs: number;
  env: NodeJS.ProcessEnv;
}

export interface FabricationProbeOutcome {
  status: number | null;
  signal: NodeJS.Signals | null;
  /** True when the probe did not exit on its own inside the bound (i.e. it hung and was killed). */
  timedOut: boolean;
  output: string;
  errorMessage?: string;
}

export type FabricationProbeRunner = (invocation: FabricationProbeInvocation) => FabricationProbeOutcome;

// The real runner routes through boundedSubprocess: file-descriptor stdio (never a pipe)
// plus SIGKILL means a grandchild holding an inherited stream can never keep the probe alive
// past its timeout — the strongest available anti-hang, shared with the render lane.
const defaultProbeRunner: FabricationProbeRunner = (invocation) => {
  const run = boundedSubprocess(invocation.executable, invocation.args, { timeoutMs: invocation.timeoutMs, env: invocation.env });
  return {
    status: run.status,
    signal: run.timedOut ? 'SIGKILL' : null,
    timedOut: run.timedOut,
    output: `${run.stdout}\n${run.stderr}`.trim(),
    ...(run.errorMessage ? { errorMessage: run.errorMessage } : {}),
  };
};

let activeProbeRunner: FabricationProbeRunner = defaultProbeRunner;
const probeCache = new Map<string, { state: FabricationToolchainEntry['state']; reason?: string }>();

/**
 * Test seam. Injects a deterministic probe runner (fake "runs" / "hangs" / "nonzero") so the
 * executability contract can be proven without a real binary hanging the test, and clears the
 * probe cache. Pass null to restore the real boundedSubprocess runner.
 */
export function __setFabricationProbeRunner(runner: FabricationProbeRunner | null): void {
  activeProbeRunner = runner ?? defaultProbeRunner;
  probeCache.clear();
}

/** FreeCAD's first-run import can be slow; give it the same allowance the direct probe did. */
function probeTimeoutFor(id: SubprocessToolId): number {
  return id === 'freecad' ? Math.max(CAD_PROBE_TIMEOUT_MS, 8_000) : CAD_PROBE_TIMEOUT_MS;
}

/** Classify a resolved binary by actually (or, under injection, deterministically) probing it. */
function probeRunnable(id: SubprocessToolId, resolved: string): { state: FabricationToolchainEntry['state']; reason?: string } {
  const cacheKey = `${id}::${resolved}`;
  const cached = probeCache.get(cacheKey);
  if (cached) return cached;
  const outcome = activeProbeRunner({ id, executable: resolved, args: ['--version'], timeoutMs: probeTimeoutFor(id), env: invocationEnv(id) });
  let result: { state: FabricationToolchainEntry['state']; reason?: string };
  if (outcome.timedOut) {
    result = { state: 'PRESENT_NOT_RUNNABLE', reason: `${id.toUpperCase()}_PROBE_TIMED_OUT_AFTER_${probeTimeoutFor(id)}MS (present on disk but did not return headlessly; this host likely lacks a GL/display context)` };
  } else if (outcome.status === 0 && versionMatch[id].test(outcome.output)) {
    result = { state: 'AVAILABLE' };
  } else {
    const detail = (outcome.output || outcome.errorMessage || `EXIT_${outcome.status}${outcome.signal ? `_SIGNAL_${outcome.signal}` : ''}`).slice(0, 300);
    result = { state: 'PRESENT_NOT_RUNNABLE', reason: `${id.toUpperCase()}_PROBE_FAILED: ${detail}` };
  }
  probeCache.set(cacheKey, result);
  return result;
}

/** Resolve a binary AND prove it can actually run before any caller relies on it. */
function runnableExecutable(id: SubprocessToolId): { executable: string | null; state: FabricationToolchainEntry['state']; reason?: string } {
  const resolved = executable(id);
  if (!resolved) return { executable: null, state: 'CONFIG_HOLD', reason: `${id.toUpperCase()}_NOT_FOUND` };
  const probe = probeRunnable(id, resolved);
  return { executable: resolved, state: probe.state, reason: probe.reason };
}

export function fabricationToolchainInventory(): FabricationToolchainEntry[] {
  const entries: Array<[SubprocessToolId, string, string]> = [
    ['openscad', 'OpenSCAD', 'Deterministic parameterized solid generation and STL/PNG export'],
    ['freecad', 'FreeCAD', 'Engineering CAD, BREP/STEP workflows, and validation adapter'],
    ['blender', 'Blender', 'Mesh, scene, animation, and visual render adapter'],
  ];
  const inventory: FabricationToolchainEntry[] = entries.map(([id, label, role]) => {
    // Prove every binary can actually RUN — a present-but-hanging one is PRESENT_NOT_RUNNABLE,
    // never a false AVAILABLE and never a misleading CONFIG_HOLD ("not installed").
    const resolved = runnableExecutable(id);
    if (!resolved.executable) {
      return { id, label, executable: null, state: 'CONFIG_HOLD' as const, role, reason: resolved.reason ?? `${label.toUpperCase()}_NOT_FOUND` };
    }
    return { id, label, executable: resolved.executable, state: resolved.state, role, ...(resolved.reason ? { reason: resolved.reason } : {}) };
  });
  // Preferred headless-reliable Apache-2.0 alternative (manifold-3d WASM). AVAILABLE only when the package is installed.
  const manifold = detectManifoldAdapter();
  inventory.push({
    id: 'manifold',
    label: manifold.label,
    executable: manifold.packagePath,
    state: manifold.state,
    role: manifold.role,
    license: manifold.license,
    preferred: manifold.available,
    ...(manifold.reason ? { reason: manifold.reason } : {}),
  });
  return inventory;
}

function bounded(value: unknown, name: string, min: number, max: number): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < min || parsed > max) throw new Error(`${name} must be between ${min} and ${max} millimeters`);
  return Math.round(parsed * 1000) / 1000;
}

function hash(file: string): string { return `sha256:${createHash('sha256').update(readFileSync(file)).digest('hex')}`; }

function fabricationWorker(): string | null {
  const candidates = [
    String(process.env.SOLOMON_FABRICATION_BLENDER_WORKER ?? '').trim(),
    path.join(getRuntimeRoot(), 'server', 'voice-sidecar', 'blender_fabrication_worker.py'),
    path.join(getRuntimeRoot(), 'voice-sidecar', 'blender_fabrication_worker.py'),
  ];
  return candidates.find((entry) => entry && existsSync(entry)) ?? null;
}

interface ImportedMeshMetrics {
  vertices: number;
  edges: number;
  triangles: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  manifold: boolean;
  volumeCubicUnits: number | null;
  bounds: { minimum: number[]; maximum: number[]; dimensions: number[] };
}

interface ImportedMeshWorkerResult {
  ok: boolean;
  error?: string;
  source?: string;
  sourceSha256?: string;
  before?: ImportedMeshMetrics;
  after?: ImportedMeshMetrics;
  transform?: { scale: number[]; rotateDegrees: number[]; translate: number[] };
  artifacts?: {
    beforePreview: string;
    beforePreviewSha256: string;
    afterPreview: string;
    afterPreviewSha256: string;
    modifiedStl: string;
    modifiedStlSha256: string;
  };
  networkUsed?: boolean;
}

function parseWorkerResult(stdout: string): ImportedMeshWorkerResult | null {
  for (const line of stdout.split(/\r?\n/).map((entry) => entry.trim()).filter(Boolean).reverse()) {
    if (!line.startsWith('{')) continue;
    try {
      const parsed = JSON.parse(line) as ImportedMeshWorkerResult;
      if (typeof parsed.ok === 'boolean') return parsed;
    } catch { /* Blender progress is not JSON. */ }
  }
  return null;
}

/**
 * Validate an untrusted STL source path for the mesh lane. Fail-closed tenant isolation + symlink-escape
 * defense: the source must resolve (realpathSync, collapsing every symlink) to a CANONICAL path inside the
 * CALLING tenant's own fabrication storage subtree — getFabricationPreviewDir()/<tenant> — never merely
 * under the shared runtime root. The prior lexical (path.resolve) check let a Building-tier caller name
 * another tenant's STL, and a symlink under the root could point at an external file. Both ends are
 * realpath'd so a symlinked storage root (e.g. macOS /tmp -> /private/tmp) still compares correctly.
 * Exported so the isolation is unit-testable without a Blender install (qualifyImportedStl returns
 * CONFIG_HOLD before its own path checks when Blender is absent).
 */
export function validateTenantStlSource(sourcePath: unknown, tenantId: unknown):
  | { ok: true; canonical: string }
  | { ok: false; reason: string } {
  const requested = path.resolve(String(sourcePath ?? ''));
  if (!requested.toLowerCase().endsWith('.stl') || !existsSync(requested) || !statSync(requested).isFile()) {
    return { ok: false, reason: 'SOURCE_MUST_BE_EXISTING_STL' };
  }
  // MUST use the SAME segment derivation the WRITE path uses (fabrication-manifold.safeTenantSegment,
  // which appends a raw-id digest to keep distinct tenants collision-safe) — otherwise this validator
  // reconstructs a DIFFERENT, plain `previewDir/<tenant>` boundary and rejects the tenant's own
  // Manifold-generated STL (whose real path is `previewDir/<tenant>-<digest>/...`) as out-of-storage.
  const safeTenant = safeTenantSegment(tenantId, 'default', 80);
  let canonical: string;
  let tenantRoot: string;
  try {
    canonical = realpathSync(requested);
    // safeTenant is sanitized (no separators / '..'), so this join stays inside the tenant's own dir.
    // Ensure the base exists so realpath resolves it, and realpath it so a symlinked root still matches.
    const previewDir = getFabricationPreviewDir();
    mkdirSync(path.join(previewDir, safeTenant), { recursive: true });
    tenantRoot = path.join(realpathSync(previewDir), safeTenant);
  } catch {
    return { ok: false, reason: 'SOURCE_PATH_UNRESOLVABLE' };
  }
  if (!(canonical === tenantRoot || canonical.startsWith(`${tenantRoot}${path.sep}`))) {
    return { ok: false, reason: 'SOURCE_MUST_BE_INSIDE_CALLING_TENANT_STORAGE' };
  }
  // Re-validate the CANONICAL target (not the symlink name) as a real, bounded .stl file.
  if (!canonical.toLowerCase().endsWith('.stl') || !statSync(canonical).isFile() || statSync(canonical).size > 128 * 1024 * 1024) {
    return { ok: false, reason: 'SOURCE_STL_INVALID_OR_TOO_LARGE' };
  }
  return { ok: true, canonical };
}

const BLENDER_QUALIFY_TIMEOUT_MS = Math.max(10_000, Number(process.env.SOLOMON_BLENDER_QUALIFY_TIMEOUT_MS) || 300_000);

/** Import and manipulate an STL through Solomon's bounded, offline Blender lane (admitted as a heavy render). */
export async function qualifyImportedStl(input: {
  tenantId: string;
  artifactId: string;
  sourcePath: string;
  transform?: { scale?: unknown; rotateDegrees?: unknown; translate?: unknown };
}) {
  const blender = executable('blender');
  const worker = fabricationWorker();
  if (!blender || !worker) {
    return { ok: false, state: 'CONFIG_HOLD', reason: 'BLENDER_FABRICATION_WORKER_NOT_AVAILABLE', toolchain: fabricationToolchainInventory() };
  }
  // Tenant isolation + symlink-escape defense — see validateTenantStlSource. Rejects another tenant's STL
  // and any symlink whose real target escapes the calling tenant's fabrication storage, before Blender runs.
  const validated = validateTenantStlSource(input.sourcePath, input.tenantId);
  if (!validated.ok) {
    return { ok: false, state: 'INVALID_SOURCE', reason: validated.reason, toolchain: fabricationToolchainInventory() };
  }
  const source = validated.canonical;

  const safeTenant = safeTenantSegment(input.tenantId, 'default', 80);
  const safeArtifact = safeTenantSegment(input.artifactId, 'imported-mesh', 100);
  const outputDir = path.join(getFabricationPreviewDir(), safeTenant, safeArtifact, 'mesh-qualification');
  mkdirSync(outputDir, { recursive: true });
  const requestPath = path.join(outputDir, 'request.json');
  writeFileSync(requestPath, JSON.stringify({
    source,
    outputDir,
    transform: input.transform ?? {},
  }), 'utf8');
  // The Blender spawn runs ONLY inside an admitted heavy-job lease (one RAM budget, one heavy slot).
  const admitted = await runAdmittedFabricationSpawn(`fabrication-mesh-qualification:${safeArtifact}`, BLENDER_QUALIFY_ESTIMATE_MB, BLENDER_QUALIFY_TIMEOUT_MS,
    () => boundedSubprocessAsync(blender, ['--factory-startup', '--background', '--python', worker, '--', '--request', requestPath], {
      timeoutMs: BLENDER_QUALIFY_TIMEOUT_MS,
      env: { PATH: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin', TMPDIR: process.env.TMPDIR ?? '/tmp', HOME: process.env.HOME || homedir() },
    }));
  if (!admitted.ok) {
    return { ok: false, state: 'ADMISSION_REFUSED', reason: admitted.refusal.reason, admission: admitted.refusal, toolchain: fabricationToolchainInventory() };
  }
  const execution = admitted.value;
  const workerResult = parseWorkerResult(String(execution.stdout ?? ''));
  if (execution.errorMessage || execution.timedOut || execution.status !== 0 || !workerResult?.ok || !workerResult.before || !workerResult.after || !workerResult.artifacts) {
    return {
      ok: false,
      state: execution.timedOut ? 'TIMED_OUT' : 'FAILED',
      reason: String(execution.timedOut
        ? `BLENDER_HUNG_KILLED_AFTER_${BLENDER_QUALIFY_TIMEOUT_MS}MS`
        : workerResult?.error ?? execution.errorMessage ?? (execution.stderr || `BLENDER_EXIT_${execution.status}`)).slice(0, 500),
      toolchain: fabricationToolchainInventory(),
    };
  }
  const topologyConsistent = workerResult.before.triangles === workerResult.after.triangles
    && workerResult.before.vertices === workerResult.after.vertices
    && workerResult.before.manifold === workerResult.after.manifold;
  const artifactsExist = Object.values(workerResult.artifacts).filter((value) => typeof value === 'string' && value.startsWith('/'))
    .every((artifactPath) => existsSync(artifactPath));
  if (!topologyConsistent || !artifactsExist || workerResult.networkUsed !== false) {
    return { ok: false, state: 'VERIFICATION_FAILED', reason: 'IMPORTED_MESH_POSTCONDITION_FAILED', workerResult, toolchain: fabricationToolchainInventory() };
  }
  return {
    ok: true,
    state: 'PREVIEW_VALIDATED',
    backend: 'blender-bounded-stl-qualification-v1',
    source: { path: source, hash: `sha256:${workerResult.sourceSha256}` },
    before: workerResult.before,
    after: workerResult.after,
    transform: workerResult.transform,
    artifacts: [
      { kind: 'SOURCE_PREVIEW', path: workerResult.artifacts.beforePreview, hash: `sha256:${workerResult.artifacts.beforePreviewSha256}` },
      { kind: 'MODIFIED_PREVIEW', path: workerResult.artifacts.afterPreview, hash: `sha256:${workerResult.artifacts.afterPreviewSha256}` },
      { kind: 'MODIFIED_STL', path: workerResult.artifacts.modifiedStl, hash: `sha256:${workerResult.artifacts.modifiedStlSha256}` },
    ],
    topologyConsistent,
    printability: {
      manifoldBefore: workerResult.before.manifold,
      manifoldAfter: workerResult.after.manifold,
      boundaryEdgesBefore: workerResult.before.boundaryEdges,
      boundaryEdgesAfter: workerResult.after.boundaryEdges,
      proofScope: 'mesh topology only; slicer, material, tolerance, support, machine, and human engineering qualification remain required',
    },
    manufacturingReady: false,
    networkUsed: false,
    disclosure: 'Solomon imported, rendered, transformed, re-exported, and topology-checked this STL locally. This is a verified mesh-manipulation proof, not manufacturing approval.',
    toolchain: fabricationToolchainInventory(),
  };
}

export interface OpenScadEnclosureInput {
  tenantId: string; artifactId: string; widthMm: unknown; depthMm: unknown; heightMm: unknown; wallMm: unknown;
}

interface PreparedEnclosure {
  openscad: string;
  width: number; depth: number; height: number; wall: number;
  out: string; scad: string; stl: string; png: string;
  scadArtifact: { kind: 'OPENSCAD_SOURCE'; path: string; hash: string };
}

type EnclosureFailure = Record<string, unknown> & { ok: false; state: string };

/**
 * Shared, spawn-free preparation: bounded dimensions (throws on invalid input — callers map that to
 * INVALID_SPECIFICATION), the parameterized .scad source, and the bounded `--version` health probe.
 */
function prepareOpenScadEnclosure(input: OpenScadEnclosureInput): { ready: PreparedEnclosure } | { failure: EnclosureFailure } {
  const openscad = executable('openscad');
  if (!openscad) return { failure: { ok: false, state: 'CONFIG_HOLD', reason: 'OPENSCAD_NOT_AVAILABLE', toolchain: fabricationToolchainInventory() } };
  const width = bounded(input.widthMm, 'width', 5, 2000);
  const depth = bounded(input.depthMm, 'depth', 5, 2000);
  const height = bounded(input.heightMm, 'height', 5, 2000);
  const wall = bounded(input.wallMm, 'wall thickness', 0.4, Math.min(width, depth, height) / 3);
  const safeTenant = safeTenantSegment(input.tenantId, 'default', 80);
  const safeArtifact = safeTenantSegment(input.artifactId, 'enclosure', 100);
  const out = path.join(getFabricationPreviewDir(), safeTenant, safeArtifact, 'cad');
  mkdirSync(out, { recursive: true });
  const scad = path.join(out, 'enclosure.scad'); const stl = path.join(out, 'enclosure.stl'); const png = path.join(out, 'enclosure.png');
  writeFileSync(scad, `// Solomon bounded OpenSCAD adapter — explicit millimeter inputs only\n$fn=64;\ndifference(){\n  cube([${width},${depth},${height}], center=true);\n  translate([0,0,${wall}]) cube([${width - wall * 2},${depth - wall * 2},${height}], center=true);\n}\n`, 'utf8');
  const scadArtifact = { kind: 'OPENSCAD_SOURCE' as const, path: scad, hash: hash(scad) };

  // Fail-fast health gate: a bounded `--version` probe through the injectable runner. If
  // OpenSCAD cannot even return its version headlessly on this host, do NOT attempt a render
  // that would hang the request — retain the .scad source and degrade truthfully. A present
  // binary that will not run is surfaced as PRESENT_NOT_RUNNABLE (distinct from not-installed).
  const health = probeRunnable('openscad', openscad);
  if (health.state !== 'AVAILABLE') {
    return {
      failure: {
        ok: false,
        state: health.state === 'PRESENT_NOT_RUNNABLE' ? 'PRESENT_NOT_RUNNABLE' : 'TOOLCHAIN_UNAVAILABLE',
        reason: health.reason ?? 'OPENSCAD_HEALTHCHECK_FAILED',
        backend: 'openscad-bounded-enclosure-v1',
        units: 'millimeters', dimensions: { width, depth, height, wall },
        artifacts: [scadArtifact],
        manufacturingReady: false,
        disclosure: 'OpenSCAD is installed but did not pass a bounded headless health check on this host, so NO mesh or render was produced. The parameterized .scad source was generated and retained. Install the recommended headless-reliable engine to produce a verified mesh.',
        recommendedAlternative: manifoldRecommendation(),
        toolchain: fabricationToolchainInventory(),
      },
    };
  }
  return { ready: { openscad, width, depth, height, wall, out, scad, stl, png, scadArtifact } };
}

/**
 * SYNC entry kept for existing synchronous callers. A synchronous call cannot wait for heavy-job
 * admission, and an unadmitted render is exactly what the 8GB budget forbids — so this validates,
 * writes the .scad source and health-probes OpenSCAD, then returns ADMISSION_REQUIRED without
 * spawning a render. Use generateOpenScadEnclosureAdmitted() for the real mesh.
 */
export function generateOpenScadEnclosure(input: OpenScadEnclosureInput) {
  const prepared = prepareOpenScadEnclosure(input);
  if ('failure' in prepared) return prepared.failure;
  const { width, depth, height, wall, scadArtifact } = prepared.ready;
  return {
    ok: false,
    state: 'ADMISSION_REQUIRED',
    reason: 'OPENSCAD_RENDER_RUNS_ONLY_THROUGH_HEAVY_JOB_ADMISSION (call generateOpenScadEnclosureAdmitted)',
    backend: 'openscad-bounded-enclosure-v1',
    units: 'millimeters', dimensions: { width, depth, height, wall },
    artifacts: [scadArtifact],
    manufacturingReady: false,
    disclosure: 'The parameterized .scad source was generated and OpenSCAD passed its health probe, but a synchronous call cannot be admitted against the 8GB heavy-job budget, so no mesh was rendered here.',
    toolchain: fabricationToolchainInventory(),
  };
}

/** A virtual display for OpenSCAD's GL-based PNG export on a display-less Linux host (xvfb-run), if installed. */
function virtualDisplayWrapper(): { needed: boolean; wrapper: string | null } {
  const needed = process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY;
  if (!needed) return { needed, wrapper: null };
  for (const dir of String(process.env.PATH ?? '/usr/bin:/bin').split(path.delimiter).filter(Boolean)) {
    const candidate = path.join(dir, 'xvfb-run');
    if (existsSync(candidate)) return { needed, wrapper: candidate };
  }
  return { needed, wrapper: null };
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function validPng(file: string): boolean {
  try {
    if (!existsSync(file) || statSync(file).size <= PNG_SIGNATURE.length) return false;
    return readFileSync(file).subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE);
  } catch { return false; }
}

export interface EnclosureMeshVerification {
  passed: boolean;
  topology: StlTopology;
  /** w·d·h − (w − 2t)(d − 2t)(h − t): the open-top box the .scad describes. */
  expectedVolumeMm3: number;
  relativeVolumeError: number | null;
  dimensionsMatch: boolean;
  issues: string[];
}

/** Re-measure the exported STL (not trusting the exit code): manifold, the analytic volume, the bounding box. */
export function verifyEnclosureMesh(stlBuffer: Buffer, dims: { width: number; depth: number; height: number; wall: number }): EnclosureMeshVerification {
  const topology = analyzeStlTopology(stlBuffer);
  const { width: w, depth: d, height: h, wall: t } = dims;
  const expectedVolumeMm3 = w * d * h - (w - 2 * t) * (d - 2 * t) * (h - t);
  const relativeVolumeError = topology.volumeCubicUnits === null ? null : Math.abs(topology.volumeCubicUnits - expectedVolumeMm3) / expectedVolumeMm3;
  const dimensionsMatch = topology.triangles > 0 && [w, d, h].every((value, axis) => Math.abs(topology.bounds.dimensions[axis] - value) <= 1e-3 * Math.max(1, value));
  const issues: string[] = [];
  if (topology.triangles === 0) issues.push('STL_HAS_NO_TRIANGLES');
  if (!topology.manifold) issues.push('STL_NOT_MANIFOLD');
  if (relativeVolumeError === null || relativeVolumeError > 1e-3) issues.push('STL_VOLUME_DOES_NOT_MATCH_THE_SCAD_GEOMETRY');
  if (!dimensionsMatch) issues.push('STL_BOUNDS_DO_NOT_MATCH_THE_DIMENSIONS');
  return { passed: issues.length === 0, topology, expectedVolumeMm3, relativeVolumeError, dimensionsMatch, issues };
}

/**
 * The REAL OpenSCAD lane: health probe → heavy-job admission → bounded async mesh export (process-group
 * SIGKILL at the deadline = honest hang detection) → the STL is re-measured (manifold, analytic volume,
 * bounds) → a PNG preview through a virtual display when the host has none. Every spawn happens inside
 * ONE admitted lease; a refusal spawns nothing.
 */
export async function generateOpenScadEnclosureAdmitted(input: OpenScadEnclosureInput, options: { timeoutMs?: number } = {}) {
  const prepared = prepareOpenScadEnclosure(input);
  if ('failure' in prepared) return prepared.failure;
  const { openscad, width, depth, height, wall, stl, png, scadArtifact, scad } = prepared.ready;
  // Per-call bound (2 s – 10 min); default SOLOMON_CAD_RENDER_TIMEOUT_MS / 30 s.
  const timeoutMs = Math.min(600_000, Math.max(2_000, Number(options.timeoutMs) || CAD_RENDER_TIMEOUT_MS));
  const base = {
    backend: 'openscad-bounded-enclosure-v2-admitted',
    units: 'millimeters' as const,
    dimensions: { width, depth, height, wall },
    manufacturingReady: false as const,
  };
  for (const stale of [stl, png]) { try { if (existsSync(stale)) unlinkSync(stale); } catch { /* best effort */ } }
  const display = virtualDisplayWrapper();
  const env = invocationEnv('openscad');
  const admitted = await runAdmittedFabricationSpawn(`fabrication-openscad-enclosure:${path.basename(path.dirname(path.dirname(scad)))}`, OPENSCAD_RENDER_ESTIMATE_MB, timeoutMs * 2, async () => {
    const mesh = await boundedSubprocessAsync(openscad, ['-o', stl, scad], { timeoutMs, env });
    if (mesh.status !== 0 || mesh.timedOut || !existsSync(stl)) return { mesh, preview: null };
    const previewArgs = ['--imgsize=960,540', '--viewall', '--autocenter', '-o', png, scad];
    const preview = display.needed && !display.wrapper
      ? null
      : await boundedSubprocessAsync(display.wrapper ?? openscad, display.wrapper ? ['-a', openscad, ...previewArgs] : previewArgs, { timeoutMs, env });
    return { mesh, preview };
  });
  if (!admitted.ok) {
    return {
      ok: false, state: 'ADMISSION_REFUSED', reason: admitted.refusal.reason, admission: admitted.refusal, ...base,
      artifacts: [scadArtifact],
      disclosure: 'The heavy-job admission door refused this render (memory budget / pressure / slot). Nothing was spawned; the .scad source was retained.',
      toolchain: fabricationToolchainInventory(),
    };
  }
  const { mesh, preview } = admitted.value;
  if (mesh.timedOut || mesh.status !== 0 || !existsSync(stl)) {
    return {
      ok: false,
      state: mesh.timedOut ? 'TIMED_OUT' : 'FAILED',
      hangDetected: mesh.timedOut,
      reason: (mesh.timedOut
        ? `OPENSCAD_MESH_HUNG_KILLED_AFTER_${timeoutMs}MS (process group SIGKILLed; no partial mesh returned)`
        : (mesh.stderr || mesh.errorMessage || `OPENSCAD_EXIT_${mesh.status}`)).slice(0, 500),
      elapsedMs: mesh.elapsedMs,
      ...base,
      artifacts: [scadArtifact],
      disclosure: 'OpenSCAD did not export a mesh within the bounded time. The .scad source was retained; no mesh or render was produced.',
      recommendedAlternative: manifoldRecommendation(),
      toolchain: fabricationToolchainInventory(),
    };
  }
  const verification = verifyEnclosureMesh(readFileSync(stl), { width, depth, height, wall });
  if (!verification.passed) {
    return {
      ok: false, state: 'VERIFICATION_FAILED', reason: verification.issues.join(','), meshVerification: verification, ...base,
      artifacts: [scadArtifact],
      disclosure: 'OpenSCAD exited 0 but the exported STL does not re-measure as the requested enclosure, so it is not returned as a result.',
      toolchain: fabricationToolchainInventory(),
    };
  }
  const pngOk = !!preview && preview.status === 0 && !preview.timedOut && validPng(png);
  if (!pngOk) { try { if (existsSync(png)) unlinkSync(png); } catch { /* best effort */ } }
  const previewReport = pngOk
    ? { state: 'RENDERED' as const, virtualDisplay: display.wrapper ? 'xvfb-run' : null }
    : {
        state: 'NOT_RENDERED' as const,
        reason: !preview
          ? 'NO_DISPLAY_AND_NO_XVFB_RUN (OpenSCAD PNG export needs an OpenGL context)'
          : preview.timedOut
            ? `OPENSCAD_PREVIEW_HUNG_KILLED_AFTER_${timeoutMs}MS`
            : `OPENSCAD_PREVIEW_FAILED_EXIT_${preview.status ?? preview.signal ?? 'UNKNOWN'} (no valid PNG written)`,
      };
  return {
    ok: true,
    state: pngOk ? 'PREVIEW_RENDER_GENERATED' : 'PREVIEW_CAD_GENERATED',
    ...base,
    artifacts: [
      scadArtifact,
      { kind: 'STL_MESH', path: stl, hash: hash(stl) },
      ...(pngOk ? [{ kind: 'PNG_PREVIEW', path: png, hash: hash(png) }] : []),
    ],
    meshVerification: verification,
    preview: previewReport,
    elapsedMs: mesh.elapsedMs,
    admitted: true,
    disclosure: 'Real parameterized CAD artifact generated from explicit dimensions under heavy-job admission; the STL was re-measured (manifold, analytic volume, bounds). Manufacturing readiness still requires tolerances, material, process, fastener, load, and human engineering validation.',
    toolchain: fabricationToolchainInventory(),
  };
}
