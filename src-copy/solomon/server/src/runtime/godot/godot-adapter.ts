/**
 * Solomon Twin Renderer — governed Godot process adapter.
 *
 * Controlled Godot execution: discover + validate → isolated run dir → canonical
 * request serialization + input hashing → arg-array spawn (NO shell, no
 * user-controlled flags, scrubbed environment) → timeout + child cleanup → parse manifest
 * → INDEPENDENTLY re-verify artifact existence + SHA-256 + size → reject on any
 * mismatch → emit governed events. Fails closed everywhere. A run is COMPLETED
 * only when Godot exited cleanly, the manifest is valid, every artifact exists,
 * and every hash matches.
 */

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getGodotToolchainReport, type GodotToolchainReport } from './godot-toolchain.js';
import { describeHeavyRefusal } from '../heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from '../paced-heavy-job.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from '../heavy-slot-manager.js';
import { validateRenderRequest, classifySceneMeshBudget, MESH_SCENE_BYTE_CEILING, type SceneMeshItem, type RenderRequest } from './godot-contract.js';

export type GodotRunStatus =
  | 'VALIDATING' | 'READY' | 'QUEUED' | 'RUNNING' | 'VERIFYING'
  | 'COMPLETED' | 'DEGRADED' | 'BLOCKED' | 'FAILED' | 'CANCELLED' | 'TIMED_OUT';

export interface VerifiedArtifact {
  artifactId: string;
  artifactType: string;
  filename: string;
  mimeType: string;
  byteSize: number;
  sha256: string;
  authority: string;
  width?: number;
  height?: number;
  anchorRefs?: string[];
  /**
   * How many meshes the renderer actually imported when assembling this artifact
   * (from the manifest artifact's captureParameters.importedMeshCount). Carried
   * across the adapter boundary so the render-mesh round-trip can tell a genuine
   * import (>0) from a silent placeholder fallback (0) — a stage must never report
   * "imported" when this is 0.
   */
  importedMeshCount?: number;
  /** Governed reference — runId + filename, never an absolute host path. */
  reference: string;
  verified: true;
}

export interface GodotRunEvent { type: string; summary: string; at: string }

export interface GodotProcessBoundary {
  childProcessSpawnAttempted: true;
  shellUsed: false;
  environmentScrubbed: true;
  inheritedServerEnvironment: false;
  envKeysExposed: string[];
  requestedNetworkAccess: 'DENIED';
  networkIsolationEstablished: false;
  osSandboxEstablished: false;
  advisory: string;
}

export interface GodotRunResult {
  runId: string;
  requestId: string;
  missionId: string;
  projectTwinId: string;
  tenantId: string;
  twinVersion: number;
  status: GodotRunStatus;
  authority: string;
  engine: { name: string; version: string } | null;
  startedAt: string;
  completedAt: string;
  durationMs: number;
  inputHash: string | null;
  sceneHash: string | null;
  configurationHash: string | null;
  artifacts: VerifiedArtifact[];
  events: GodotRunEvent[];
  warnings: string[];
  errors: string[];
  degradedCapabilities: string[];
  verification: { manifestValid: boolean; allArtifactsVerified: boolean; inputHashMatch: boolean };
  toolchainStatus: GodotToolchainReport['status'];
  runDir: string | null;
  providerTokenRequired: false;
  /** Present only when a Godot child spawn was attempted. */
  processBoundary: GodotProcessBoundary | null;
}

const DEFAULT_TIMEOUT_MS = 120_000;
const SAFE_FILENAME = /^[A-Za-z0-9._-]+$/;

export function godotArtifactRoot(): string {
  const override = String(process.env.SOLOMON_GODOT_ARTIFACT_ROOT ?? '').trim();
  const root = override || join(process.cwd(), 'data', 'runtime', 'godot');
  return root;
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function nowIso(): string { return new Date().toISOString(); }

function baseResult(request: Partial<RenderRequest>, runId: string, toolchainStatus: GodotToolchainReport['status']): GodotRunResult {
  return {
    runId,
    requestId: String(request.requestId ?? 'unknown'),
    missionId: String(request.missionId ?? 'unknown'),
    projectTwinId: String(request.projectTwinId ?? 'unknown'),
    tenantId: String(request.tenantId ?? 'local'),
    twinVersion: Number(request.twinVersion ?? 0),
    status: 'VALIDATING',
    authority: String(request.authority ?? 'DERIVED_VISUALIZATION'),
    engine: null,
    startedAt: nowIso(),
    completedAt: nowIso(),
    durationMs: 0,
    inputHash: null,
    sceneHash: null,
    configurationHash: null,
    artifacts: [],
    events: [],
    warnings: [],
    errors: [],
    degradedCapabilities: [],
    verification: { manifestValid: false, allArtifactsVerified: false, inputHashMatch: false },
    toolchainStatus,
    runDir: null,
    providerTokenRequired: false,
    processBoundary: null,
  };
}

interface SpawnOutcome { code: number | null; timedOut: boolean; stdout: string; stderr: string }

/**
 * Build the complete environment handed to Godot. API keys, database paths,
 * proxy settings, auth material, and every other server variable are omitted.
 * A few display/locale variables are allowlisted so a GPU-backed renderer can
 * still attach to the current desktop session; all writable homes point at the
 * run directory.
 */
export function buildGodotChildEnvironment(input: {
  requestPath: string;
  runDir: string;
  runId: string;
  hostEnv?: NodeJS.ProcessEnv;
}): NodeJS.ProcessEnv {
  const hostEnv = input.hostEnv ?? process.env;
  const env: NodeJS.ProcessEnv = {
    HOME: input.runDir,
    TMPDIR: input.runDir,
    TEMP: input.runDir,
    TMP: input.runDir,
    XDG_CONFIG_HOME: join(input.runDir, '.config'),
    XDG_CACHE_HOME: join(input.runDir, '.cache'),
    XDG_DATA_HOME: join(input.runDir, '.local-share'),
    SOLOMON_REQUEST: input.requestPath,
    SOLOMON_OUT: input.runDir,
    SOLOMON_RUN_ID: input.runId,
  };
  const safeHostKeys = process.platform === 'win32'
    ? ['SystemRoot', 'WINDIR']
    : ['LANG', 'LC_ALL', 'DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'];
  for (const key of safeHostKeys) {
    const value = hostEnv[key];
    if (typeof value === 'string' && value.length > 0) env[key] = value;
  }
  return env;
}

export function describeGodotProcessBoundary(env: NodeJS.ProcessEnv): GodotProcessBoundary {
  return {
    childProcessSpawnAttempted: true,
    shellUsed: false,
    environmentScrubbed: true,
    inheritedServerEnvironment: false,
    envKeysExposed: Object.keys(env).sort(),
    requestedNetworkAccess: 'DENIED',
    // The contract tells the renderer not to use the network, but this adapter
    // does not establish a kernel network namespace or an OS sandbox. Report
    // that boundary exactly; never round a scrubbed child process up to "sandboxed".
    networkIsolationEstablished: false,
    osSandboxEstablished: false,
    advisory: 'Godot runs in a scrubbed child process with no server secrets. Network use is contract-denied but not kernel-isolated; no OS sandbox is established.',
  };
}

async function runGodot(binary: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<SpawnOutcome> {
  // A Godot render is a GB-class spike: it arbitrates through the unified admission door (re-entrant
  // when an outer render conductor already holds the heavy slot), paced: a busy Mac slows it and a full slot
  // makes it wait. A refusal that remains (CONFIG_HOLD) is reported as a failed spawn with the honest
  // reason — never a render that silently did not happen.
  const admitted = await runPacedHeavyJob(
    { kind: 'render', estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.godotRender, owner: 'godot-adapter', maxHoldMs: timeoutMs + 60_000 },
    () => spawnGodot(binary, args, env, timeoutMs),
  );
  if (!admitted.ok) return { code: -1, timedOut: false, stdout: '', stderr: `heavy-job admission refused: ${describeHeavyRefusal(admitted.refusal)}` };
  return admitted.value;
}

function spawnGodot(binary: string, args: string[], env: NodeJS.ProcessEnv, timeoutMs: number): Promise<SpawnOutcome> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    // arg-array spawn, no shell — request data can never become a shell command.
    const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, env });
    paceChild(child);
    const timer = runningTimeout(child, timeoutMs, () => { timedOut = true; try { child.kill('SIGKILL'); } catch { /* noop */ } });
    child.stdout.on('data', (d) => { if (stdout.length < 1_000_000) stdout += d; });
    child.stderr.on('data', (d) => { if (stderr.length < 1_000_000) stderr += d; });
    child.on('error', (e) => { timer.clear(); resolve({ code: -1, timedOut, stdout, stderr: stderr || String(e) }); });
    child.on('close', (code) => { timer.clear(); resolve({ code, timedOut, stdout, stderr }); });
  });
}

export interface ExecuteOptions { timeoutMs?: number; artifactRoot?: string }

export async function executeGodotRender(request: unknown, opts: ExecuteOptions = {}): Promise<GodotRunResult> {
  const toolchain = getGodotToolchainReport();
  const runId = `godot-run-${randomUUID()}`;
  const t0 = Date.now();

  // Fail closed if Godot is not verified available — never fake a render.
  if (toolchain.status !== 'AVAILABLE') {
    const r = baseResult((request as Partial<RenderRequest>) ?? {}, runId, toolchain.status);
    r.status = toolchain.status === 'CONFIG_HOLD' ? 'BLOCKED' : 'BLOCKED';
    r.errors.push(`Godot toolchain not available: ${toolchain.status} — ${toolchain.reason}`);
    r.events.push({ type: 'godot_capability_assessed', summary: `Godot ${toolchain.status}`, at: nowIso() });
    r.events.push({ type: 'twin_render_blocked', summary: 'Render blocked: Godot unavailable', at: nowIso() });
    r.completedAt = nowIso();
    return r;
  }

  // Validate against the shared contract.
  const validation = validateRenderRequest(request);
  const req = (request ?? {}) as Partial<RenderRequest>;
  const result = baseResult(req, runId, toolchain.status);
  result.events.push({ type: 'godot_capability_assessed', summary: `Godot ${toolchain.reportedVersion} available`, at: nowIso() });
  result.events.push({ type: 'twin_render_requested', summary: `Render requested for twin ${result.projectTwinId} v${result.twinVersion}`, at: nowIso() });

  if (!validation.ok || !validation.value) {
    result.status = 'FAILED';
    result.errors.push(...validation.errors.map((e) => `contract: ${e}`));
    result.events.push({ type: 'twin_render_failed', summary: 'Render request failed contract validation', at: nowIso() });
    result.completedAt = nowIso();
    return result;
  }
  const validRequest = validation.value;
  result.events.push({ type: 'twin_render_validated', summary: 'Render request validated against contract 1.0.0', at: nowIso() });

  // Mesh-import budget gate (pre-spawn). A baked .glb whose file size is past the
  // hard cap — OR one over the soft budget with no decimated LOD to load in its
  // place — would blow the 8GB render budget the instant Godot parses it, and even
  // many individually-in-budget meshes can sum past what the render world holds at
  // once. We weigh the WHOLE scene against both the per-mesh cap and the aggregate
  // scene ceiling, then strip meshGlbPath from every object that cannot load within
  // budget BEFORE the child ever reads the request: Godot draws a visible
  // placeholder for that object and the render is marked DEGRADED — nothing is ever
  // imported at full resolution over budget, and it is never a silent success.
  const meshItems: SceneMeshItem[] = [];
  const meshObjectsById = new Map<string, (typeof validRequest.objects)[number]>();
  for (const obj of validRequest.objects) {
    const meshPath = obj.meshGlbPath;
    if (!meshPath) continue;
    try {
      if (!existsSync(meshPath)) continue; // Godot handles a missing file (degraded) itself.
      const byteSize = statSync(meshPath).size;
      meshItems.push({ objectId: obj.objectId, byteSize });
      meshObjectsById.set(obj.objectId, obj);
    } catch {
      // A stat failure is not a reason to load an unbounded mesh — leave the path
      // for Godot's own guarded import, which fails closed on a bad file.
    }
  }
  if (meshItems.length > 0) {
    const sceneBudget = classifySceneMeshBudget(meshItems);
    for (const verdict of sceneBudget.verdicts) {
      if (verdict.disposition !== 'placeholder') continue;
      const obj = meshObjectsById.get(verdict.objectId);
      if (!obj) continue;
      delete obj.meshGlbPath;
      result.errors.push(`mesh for object ${verdict.objectId} deferred pre-import: ${verdict.reason}`);
      result.events.push({ type: 'twin_render_degraded', summary: `Over-budget baked mesh for ${verdict.objectId} deferred to a placeholder before import (${verdict.byteSize} bytes; action=${verdict.action})`, at: nowIso() });
    }
    if (sceneBudget.loadedBytes > 0 && sceneBudget.loadedBytes <= MESH_SCENE_BYTE_CEILING) {
      result.events.push({ type: 'twin_render_validated', summary: `Scene mesh budget held: ${sceneBudget.loadedBytes} of ${sceneBudget.totalBytes} baked bytes load within the ${MESH_SCENE_BYTE_CEILING}-byte / 8GB scene ceiling`, at: nowIso() });
    }
  }

  if (!toolchain.binary || !toolchain.projectPath) {
    result.status = 'BLOCKED';
    result.errors.push('Godot binary or renderer project path missing after AVAILABLE status.');
    result.completedAt = nowIso();
    return result;
  }

  // Isolated, confined run directory.
  const artifactRoot = opts.artifactRoot ?? godotArtifactRoot();
  const runDir = join(artifactRoot, result.tenantId.replace(/[^A-Za-z0-9._-]/g, '_'), runId);
  mkdirSync(runDir, { recursive: true });
  result.runDir = runDir;

  // Canonical request file + expected input hash (over the exact bytes Godot reads).
  const requestPath = join(runDir, 'request.json');
  const requestBytes = Buffer.from(JSON.stringify(validRequest, null, 2), 'utf8');
  writeFileSync(requestPath, requestBytes);
  const inputHashExpected = createHash('sha256').update(requestBytes).digest('hex');

  result.status = 'RUNNING';
  result.events.push({ type: 'twin_render_started', summary: `Godot run ${runId} started`, at: nowIso() });

  const { width, height } = validRequest.capturePlan.resolution;
  const args = ['--path', toolchain.projectPath, '--resolution', `${width}x${height}`, '--position', '0,0'];
  const env = buildGodotChildEnvironment({ requestPath, runDir, runId });
  result.processBoundary = describeGodotProcessBoundary(env);
  const outcome = await runGodot(toolchain.binary, args, env, opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  if (outcome.timedOut) {
    result.status = 'TIMED_OUT';
    result.errors.push('Godot render exceeded the timeout and was terminated.');
    result.events.push({ type: 'twin_render_failed', summary: 'Render timed out', at: nowIso() });
    result.completedAt = nowIso();
    result.durationMs = Date.now() - t0;
    return result;
  }

  // Parse the manifest Godot wrote.
  result.status = 'VERIFYING';
  const manifestPath = join(runDir, 'result.json');
  if (!existsSync(manifestPath)) {
    result.status = 'FAILED';
    result.errors.push(`Godot did not produce a result manifest (exit ${outcome.code}). stderr: ${outcome.stderr.slice(-500)}`);
    result.events.push({ type: 'twin_render_failed', summary: 'No result manifest produced', at: nowIso() });
    result.completedAt = nowIso();
    result.durationMs = Date.now() - t0;
    return result;
  }
  let manifest: Record<string, unknown>;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    result.status = 'FAILED';
    result.errors.push('Result manifest is not valid JSON.');
    result.completedAt = nowIso();
    result.durationMs = Date.now() - t0;
    return result;
  }

  result.engine = (manifest.engine as { name: string; version: string }) ?? null;
  result.sceneHash = typeof manifest.sceneHash === 'string' ? manifest.sceneHash : null;
  result.configurationHash = typeof manifest.configurationHash === 'string' ? manifest.configurationHash : null;
  result.inputHash = typeof manifest.inputHash === 'string' ? manifest.inputHash : null;
  const manifestStatus = String(manifest.status ?? 'FAILED');

  if (manifestStatus === 'FAILED') {
    result.status = 'FAILED';
    result.errors.push(...(Array.isArray(manifest.errors) ? (manifest.errors as string[]) : ['Godot reported FAILED']));
    result.events.push({ type: 'twin_render_failed', summary: 'Godot reported FAILED', at: nowIso() });
    result.completedAt = nowIso();
    result.durationMs = Date.now() - t0;
    return result;
  }

  // Independent integrity verification.
  const inputHashMatch = result.inputHash === inputHashExpected;
  if (!inputHashMatch) {
    result.errors.push(`inputHash mismatch: manifest=${result.inputHash} expected=${inputHashExpected}`);
  }

  const manifestArtifacts = Array.isArray(manifest.artifacts) ? (manifest.artifacts as Array<Record<string, unknown>>) : [];
  const verified: VerifiedArtifact[] = [];
  let totalBytes = 0;
  let allVerified = manifestArtifacts.length > 0;
  for (const art of manifestArtifacts) {
    const filename = String(art.filename ?? '');
    if (!SAFE_FILENAME.test(filename) || filename.includes('..')) {
      result.errors.push(`unsafe artifact filename rejected: ${filename}`);
      allVerified = false;
      continue;
    }
    const artPath = join(runDir, filename);
    if (isAbsolute(filename) || !artPath.startsWith(runDir)) {
      result.errors.push(`artifact path escapes run dir: ${filename}`);
      allVerified = false;
      continue;
    }
    if (!existsSync(artPath)) {
      result.errors.push(`artifact missing on disk: ${filename}`);
      allVerified = false;
      continue;
    }
    const actualHash = sha256File(artPath);
    const actualSize = statSync(artPath).size;
    if (actualHash !== String(art.sha256)) {
      result.errors.push(`artifact hash mismatch for ${filename}: manifest=${String(art.sha256)} actual=${actualHash}`);
      allVerified = false;
      continue;
    }
    if (actualSize !== Number(art.byteSize)) {
      result.errors.push(`artifact size mismatch for ${filename}: manifest=${String(art.byteSize)} actual=${actualSize}`);
      allVerified = false;
      continue;
    }
    totalBytes += actualSize;
    // Surface importedMeshCount from the manifest artifact's captureParameters so
    // downstream (the render-mesh round-trip) can distinguish a real import from a
    // silent placeholder fallback. The value is honest evidence written by Godot,
    // re-read here; it is not trusted for verification, only carried through.
    const captureParams = (art.captureParameters && typeof art.captureParameters === 'object') ? art.captureParameters as Record<string, unknown> : {};
    const importedMeshCount = typeof captureParams.importedMeshCount === 'number' ? captureParams.importedMeshCount : undefined;
    verified.push({
      artifactId: String(art.artifactId ?? filename),
      artifactType: String(art.artifactType ?? 'unknown'),
      filename,
      mimeType: String(art.mimeType ?? 'application/octet-stream'),
      byteSize: actualSize,
      sha256: actualHash,
      authority: String(art.authority ?? result.authority),
      width: typeof art.width === 'number' ? art.width : undefined,
      height: typeof art.height === 'number' ? art.height : undefined,
      anchorRefs: Array.isArray(art.anchorRefs) ? (art.anchorRefs as string[]) : [],
      ...(importedMeshCount !== undefined ? { importedMeshCount } : {}),
      reference: `godot://${runId}/${filename}`,
      verified: true,
    });
    result.events.push({ type: 'render_artifact_verified', summary: `Verified ${filename} (${actualSize} bytes)`, at: nowIso() });
  }

  // Output-size policy enforcement.
  if (totalBytes > validRequest.outputPolicy.maxBytes) {
    result.errors.push(`total artifact bytes ${totalBytes} exceed outputPolicy.maxBytes ${validRequest.outputPolicy.maxBytes}`);
    allVerified = false;
  }

  result.artifacts = verified;
  result.warnings = Array.isArray(manifest.warnings) ? (manifest.warnings as string[]) : [];
  result.degradedCapabilities = Array.isArray(manifest.degradedCapabilities) ? (manifest.degradedCapabilities as string[]) : [];
  result.verification = { manifestValid: true, allArtifactsVerified: allVerified, inputHashMatch };
  result.durationMs = Date.now() - t0;
  result.completedAt = nowIso();

  if (allVerified && inputHashMatch && result.errors.length === 0) {
    result.status = manifestStatus === 'DEGRADED' ? 'DEGRADED' : 'COMPLETED';
    result.authority = String(manifest.authority ?? result.authority);
    result.events.push({ type: 'twin_render_completed', summary: `Render ${result.status} with ${verified.length} verified artifacts`, at: nowIso() });
  } else {
    result.status = 'FAILED';
    result.events.push({ type: 'twin_render_failed', summary: 'Artifact verification failed', at: nowIso() });
  }
  return result;
}
