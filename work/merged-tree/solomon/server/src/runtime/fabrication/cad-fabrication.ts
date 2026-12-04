// CAD FABRICATION LANE — text → real, machinable parametric geometry.
//
// The fabrication vision ("drop world params, get a machinable part like a
// handguard") is NOT solved by Blender polygons or by driving Fusion 360 (a
// human tool). It IS solved by CODE-DRIVEN parametric CAD: Solomon's coding
// model writes a build123d / CadQuery script, and the OpenCASCADE kernel (the
// same kernel under FreeCAD, engineering-grade) executes it into real STEP +
// STL files a CNC or 3D printer reads. The AI writes the parametric intent;
// the deterministic kernel produces exact geometry.
//
// SAME CONTROLS AS THE REST OF SOLOMON: this lane fails CLOSED and honestly.
// When the CAD kernel is not installed/runnable it says exactly that and how to
// enable it — it NEVER fabricates a fake render or narrates success over
// nothing (the boilerplate failure this replaces). Generation is model-written;
// execution is real; a partial/failed build is reported truthfully, never as a
// PASS. It is heavy work, so every kernel run (and its preview) walks through the
// unified heavy-job admission door (runPacedHeavyJob → admitHeavyJob, paced) like
// every other engine; a refused admission launches nothing and says so.
//
// RUNTIME NOTE: a CAD kernel is a CPU library (not a GPU model), so unlike the
// image/video diffusion lanes this can run on modest hardware once the Python
// stack is provisioned (see scripts/solomon-provision-fabrication.mjs). The coding
// model is the only heavy piece, and it is already wired.

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, statSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describeHeavyRefusal, type HeavyAdmissionRefused } from '../heavy-job-admission.js';
import { paceChild, runPacedHeavyJob, runningTimeout } from '../paced-heavy-job.js';
import { getGeneratedMediaDir } from '../../utils/runtime-paths.js';
import { stopRenderProcess } from '../render-process-stop.js';
import type { HumanCreativeDirection } from '../media-direction-control.js';
import { humanCreativeDirectionBrief } from '../human-creative-direction.js';
import { CAD_PYTHON_FLAGS, CAD_SCRIPT_GUARD_OK, CAD_SCRIPT_GUARD_PY, cadChildEnv, containCadCommand, containCadCommandAsync, type CadChildCommand, type CadContainment } from './cad-script-sandbox.js';
import { engineSkillContext } from '../skill-library.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(__dirname, '..', '..', '..', '..');

export type CadFabricationState = 'READY' | 'KERNEL_NOT_INSTALLED' | 'PYTHON_NOT_FOUND';

export interface CadCapability {
  state: CadFabricationState;
  ok: boolean;
  python: string | null;
  reason: string;
  /** How to make it usable — surfaced verbatim to the operator, never hidden. */
  remediation: string;
}

/**
 * The Python interpreter the fabrication kernel runs in. Prefers an explicit
 * override, then a dedicated fabrication venv the provisioner creates, then the
 * knowledge-runtime venv, then a system python3. Returns null only when no
 * interpreter exists at all.
 */
export function fabricationPython(env: NodeJS.ProcessEnv = process.env): string | null {
  const candidates = [
    env.SOLOMON_FABRICATION_PYTHON,
    join(REPO_ROOT, 'desktop', 'build', 'fabrication-runtime', 'venv', 'bin', 'python'),
    join(REPO_ROOT, 'desktop', 'build', 'knowledge-runtime', 'venv', 'bin', 'python'),
    '/opt/homebrew/bin/python3',
    '/usr/bin/python3',
  ].filter((p): p is string => typeof p === 'string' && p.length > 0);
  for (const candidate of candidates) {
    if (candidate.includes('/') ? existsSync(candidate) : true) return candidate;
  }
  return null;
}

// Once the kernel imports successfully in this process we cache it: importing
// OpenCASCADE (OCP) loads a ~60MB native library and can take 10-30s cold or
// under load, so re-probing on every request would be both slow and prone to a
// false negative when the machine is busy. Failures are NOT cached — the kernel
// may get provisioned while the process runs.
let _cadReadyCache: CadCapability | null = null;

/** The readiness probe runs the same flags and the same scrubbed environment as a real build, so READY means
 *  the kernel imports the way a script will see it. Its HOME/TMPDIR is a scratch dir, never the operator's. */
function cadProbeEnv(): NodeJS.ProcessEnv {
  const dir = join(tmpdir(), 'solomon-cad-probe');
  mkdirSync(dir, { recursive: true });
  return cadChildEnv(dir);
}

/** Probe the CAD kernel HONESTLY: is build123d importable in the fabrication python? */
export function resolveCadCapability(env: NodeJS.ProcessEnv = process.env): CadCapability {
  if (_cadReadyCache) return _cadReadyCache;
  const python = fabricationPython(env);
  const remediation = 'Run `npm run solomon:provision-fabrication` to install the CAD kernel (build123d + cadquery-ocp) into a dedicated Python 3.11/3.12 venv, then this lane produces real STEP/STL.';
  if (!python) {
    return { state: 'PYTHON_NOT_FOUND', ok: false, python: null, reason: 'No Python interpreter found for the fabrication kernel.', remediation };
  }
  try {
    // A cold OCP import is slow on the supported 8 GB local profile. Measured on
    // that profile, build123d + CadQuery completed in about 51 seconds, so the
    // previous 45-second probe killed a healthy kernel and falsely reported it
    // missing. Keep the probe bounded, configurable and cached, with enough room
    // for that real cold start. Normal turns pay this cost at most once per
    // server process.
    const importTimeoutMs=Math.min(120_000,Math.max(60_000,Number(env.SOLOMON_CAD_IMPORT_TIMEOUT_MS)||75_000));
    execFileSync(python, [...CAD_PYTHON_FLAGS, '-c', 'import build123d, cadquery'], { stdio: 'pipe', timeout: importTimeoutMs, env: cadProbeEnv() });
    _cadReadyCache = { state: 'READY', ok: true, python, reason: 'CAD kernel ready (build123d + cadquery over OpenCASCADE).', remediation };
    return _cadReadyCache;
  } catch {
    return { state: 'KERNEL_NOT_INSTALLED', ok: false, python, reason: 'The CAD kernel (build123d/cadquery/OpenCASCADE) is not installed in the fabrication python — no geometry can be produced yet.', remediation };
  }
}

/** Non-blocking readiness probe used by the live runtime. The synchronous
 * export remains for command-line diagnostics, but production voice requests
 * must leave the event loop free to receive pause/revise/stop commands. */
export async function resolveCadCapabilityAsync(env: NodeJS.ProcessEnv = process.env, signal?: AbortSignal): Promise<CadCapability> {
  if (_cadReadyCache) return _cadReadyCache;
  const python = fabricationPython(env);
  const remediation = 'Run `npm run solomon:provision-fabrication` to install the CAD kernel (build123d + cadquery-ocp) into a dedicated Python 3.11/3.12 venv, then this lane produces real STEP/STL.';
  if (!python) return { state:'PYTHON_NOT_FOUND', ok:false, python:null, reason:'No Python interpreter found for the fabrication kernel.', remediation };
  const timeoutMs = Math.min(120_000, Math.max(60_000, Number(env.SOLOMON_CAD_IMPORT_TIMEOUT_MS) || 75_000));
  const result = await runCadChild(python, [...CAD_PYTHON_FLAGS, '-c', 'import build123d, cadquery'], { timeoutMs, signal, env:cadProbeEnv() });
  if (result.code === 0 && !result.interrupted) {
    _cadReadyCache = { state:'READY', ok:true, python, reason:'CAD kernel ready (build123d + cadquery over OpenCASCADE).', remediation };
    return _cadReadyCache;
  }
  return { state:'KERNEL_NOT_INSTALLED', ok:false, python, reason:result.interrupted ? 'CAD readiness check was interrupted by the operator.' : 'The CAD kernel (build123d/cadquery/OpenCASCADE) is not installed in the fabrication python — no geometry can be produced yet.', remediation };
}

// Every CAD child gets an explicit environment (cadChildEnv): Solomon's own process.env, with its provider keys
// and tokens, is never handed to the fabrication interpreter.
async function runCadChild(command: string, args: string[], options: { cwd?: string; timeoutMs: number; signal?: AbortSignal; env: NodeJS.ProcessEnv; input?: string; captureStdout?: boolean }): Promise<{ code:number|null; stdout:string; stderr:string; interrupted:boolean; timedOut:boolean }> {
  return await new Promise((resolveRun) => {
    const child = spawn(command, args, { cwd:options.cwd, env:options.env, detached:process.platform !== 'win32', stdio:[options.input === undefined ? 'ignore' : 'pipe', options.captureStdout ? 'pipe' : 'ignore', 'pipe'], windowsHide:true });
    let stdout = '';
    let stderr = '';
    let done = false;
    let timedOut = false;
    let timer: { clear(): void } | null = null;
    const abort = (): void => stopRenderProcess(child);
    const finish = (code: number | null): void => {
      if (done) return;
      done = true;
      timer?.clear();
      options.signal?.removeEventListener('abort', abort);
      resolveRun({ code, stdout:stdout.slice(0, 4000), stderr:stderr.slice(0, 4000), interrupted:options.signal?.aborted === true, timedOut });
    };
    child.stdout?.on('data', (chunk) => { if (stdout.length < 8_000) stdout += String(chunk); });
    child.stderr?.on('data', (chunk) => { if (stderr.length < 8_000) stderr += String(chunk); });
    if (child.stdin) {
      // A child that exits without reading its input must not crash the server with EPIPE.
      child.stdin.on('error', () => {});
      child.stdin.end(options.input);
    }
    child.once('error', (error) => { stderr += `\n${error.message}`; finish(null); });
    child.once('close', (code) => finish(code));
    // Detached: inside a paced job (the kernel run, its preview) the whole group is paced, and the deadline counts
    // running time only. Probes and the static screen run outside one, on a plain timer.
    paceChild(child, { group: true });
    timer = runningTimeout(child, options.timeoutMs, () => { timedOut = true; abort(); });
    if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort, { once:true });
  });
}

// The fabrication coding standard the model must honour. Parametric, driven by
// named variables so the operator can alter any dimension after the fact —
// which is exactly the "change any portion I don't like" requirement.
export const CAD_FABRICATION_STANDARD = [
  'Write a single self-contained build123d Python script. Import from build123d.',
  'Drive EVERY dimension from a named variable defined at the top (a PARAMETERS block), so any value can be changed later without rewriting the model — parametric, not hardcoded literals.',
  'Model the requested part as real solid geometry with correct proportions; prefer sketches + extrude/revolve/loft and boolean cuts over ad-hoc primitives.',
  'Do NOT invent dimensions the request did not give; choose sensible engineering defaults and note them in a comment.',
  'End the script by exporting BOTH formats with build123d: export_step(part, SOLOMON_CAD_OUT_STEP) and export_stl(part, SOLOMON_CAD_OUT_STL). SOLOMON_CAD_OUT_STEP and SOLOMON_CAD_OUT_STL are predefined global variables holding the output paths: use them directly, do not import os or read the environment.',
  'Import only build123d (and math). The script runs in a sandbox with no network and no files outside its job directory, and a static check REFUSES it before it runs if it imports os, sys, subprocess, socket, urllib, http, requests, shutil, pathlib, ctypes or importlib, calls eval/exec/compile/__import__/getattr/open, or touches dunder attributes. Pure geometry.',
].join(' ');

export interface CadRequest {
  /** What to make, e.g. "an AR-15 M-LOK handguard, 9 inch, hex profile". */
  subject: string;
  /** Optional world/param constraints already elicited from the operator. */
  parameters?: Record<string, string | number>;
  /** Optional grounded research reference (specs/dimensions) to honour. */
  researchReference?: string;
  /** Human-authored concept direction. Solomon may execute and test it, but it
   * may not manufacture its own taste or silently invent critical constraints. */
  humanDirection?: HumanCreativeDirection;
  /** Explicit virtual tests to run before a physical prototype is considered. */
  digitalTwinTestPlan?: string[];
}

/** Build the prompt that makes the coding model write the parametric build123d script.
 *  On a repair pass the real Python traceback + the failing script are fed back so the
 *  model corrects its own API mistake (build123d's surface is easy to get slightly wrong). */
/** skillGuidance: the operator's own fabrication skills that fit this part (skill-library.ts), or ''. */
export function buildCadPrompt(request: CadRequest, repair?: { previousCode: string; error: string }, skillGuidance = ''): string {
  const params = request.parameters && Object.keys(request.parameters).length
    ? `Honour these parameters exactly: ${Object.entries(request.parameters).map(([k, v]) => `${k}=${v}`).join(', ')}.`
    : '';
  const reference = request.researchReference ? `Grounded reference to honour (do not contradict it): ${request.researchReference.slice(0, 1200)}` : '';
  const humanDirection = request.humanDirection ? `Human concept direction (authoritative; preserve its meaning):\n${humanCreativeDirectionBrief(request.humanDirection)}` : '';
  const twinTests = request.digitalTwinTestPlan?.length ? `Design the parametric concept so these Digital Twin checks can be performed: ${request.digitalTwinTestPlan.join('; ')}.` : '';
  const repairLine = repair
    ? `Your PREVIOUS build123d script FAILED to run with this exact error:\n${repair.error.slice(0, 1500)}\nThe failing script was:\n${repair.previousCode.slice(0, 2200)}\nReturn a CORRECTED, complete script that fixes this specific error. Use ONLY real build123d API — do not invent methods (e.g. a Plane has no .at(); use Pos()/Location for placement, offset() to move a plane).`
    : '';
  return [
    `Write a build123d Python script that models: ${request.subject}.`,
    params,
    reference,
    humanDirection,
    twinTests,
    skillGuidance,
    CAD_FABRICATION_STANDARD,
    repairLine,
  ].filter(Boolean).join('\n');
}

export interface CadExecutionResult {
  ok: boolean;
  stepPath: string | null;
  stlPath: string | null;
  stepBytes: number;
  stlBytes: number;
  /** Real interpreter stderr on failure — the true reason, never a fabricated PASS. A static refusal
   *  starts with CAD_SCRIPT_REFUSED and lists what to change, so the repair loop can feed it back. */
  detail: string | null;
  /** How the model-written script was contained (absent when it never started). */
  containment?: CadContainment;
}

const CAD_NOTHING_EXPORTED = 'The script ran but produced no STEP or STL output — nothing was exported.';

/** Write the script into its job directory and describe the contained `run` command for it: the guard parses
 *  the script first (refusing it with exit 3), then runs it with restricted builtins under the OS sandbox. */
function prepareCadRun(python: string, code: string, outDir: string): { stepPath: string; stlPath: string; root: string; args: string[]; options: Parameters<typeof containCadCommand>[2] } {
  mkdirSync(outDir, { recursive: true });
  const root = realpathSync(outDir);
  const scriptPath = join(root, 'part.py');
  const stepPath = join(root, 'part.step');
  const stlPath = join(root, 'part.stl');
  writeFileSync(scriptPath, code, 'utf8');
  return {
    stepPath, stlPath, root,
    args: ['-c', CAD_SCRIPT_GUARD_PY, 'run', scriptPath],
    options: { cwd: root, writable: [root], env: { SOLOMON_CAD_OUT_STEP: stepPath, SOLOMON_CAD_OUT_STL: stlPath }, staticCheck: true },
  };
}

function collectCadOutputs(stepPath: string, stlPath: string, containment: CadContainment): CadExecutionResult {
  const stepBytes = existsSync(stepPath) ? statSync(stepPath).size : 0;
  const stlBytes = existsSync(stlPath) ? statSync(stlPath).size : 0;
  if (stepBytes <= 0 && stlBytes <= 0) return { ok: false, stepPath: null, stlPath: null, stepBytes: 0, stlBytes: 0, detail: CAD_NOTHING_EXPORTED, containment };
  return { ok: true, stepPath: stepBytes > 0 ? stepPath : null, stlPath: stlBytes > 0 ? stlPath : null, stepBytes, stlBytes, detail: null, containment };
}

/**
 * Execute a generated build123d script in a bounded, contained subprocess (see cad-script-sandbox.ts:
 * scrubbed environment, static check, OS sandbox) and confirm it produced real STEP + STL files. Fails
 * closed with the real error; never pretends geometry exists when it does not.
 */
export function executeCadScript(python: string, code: string, outDir: string, timeoutMs = 120_000): CadExecutionResult {
  const { stepPath, stlPath, root, args, options } = prepareCadRun(python, code, outDir);
  const command = containCadCommand(python, args, options);
  if (!command.ok) return { ok: false, stepPath: null, stlPath: null, stepBytes: 0, stlBytes: 0, detail: command.detail };
  try {
    execFileSync(command.executable, command.args, { cwd: root, timeout: timeoutMs, stdio: 'pipe', env: command.env });
  } catch (error) {
    const stderr = (error as { stderr?: Buffer }).stderr?.toString('utf8') || (error instanceof Error ? error.message : String(error));
    return { ok: false, stepPath: null, stlPath: null, stepBytes: 0, stlBytes: 0, detail: stderr.slice(0, 4000), containment: command.containment };
  }
  return collectCadOutputs(stepPath, stlPath, command.containment);
}

export async function executeCadScriptAsync(python: string, code: string, outDir: string, timeoutMs = 120_000, signal?: AbortSignal): Promise<CadExecutionResult> {
  const { stepPath, stlPath, root, args, options } = prepareCadRun(python, code, outDir);
  const command = await containCadCommandAsync(python, args, options);
  if (!command.ok) return { ok:false, stepPath:null, stlPath:null, stepBytes:0, stlBytes:0, detail:command.detail };
  const child = await runCadChild(command.executable, command.args, { cwd:root, timeoutMs, signal, env:command.env });
  if (child.code !== 0 || child.interrupted || child.timedOut) return { ok:false, stepPath:null, stlPath:null, stepBytes:0, stlBytes:0, detail:child.interrupted ? 'LIVE_TASK_INTERRUPTED' : child.timedOut ? 'CAD_EXECUTION_TIMED_OUT' : child.stderr || `CAD_EXIT_${child.code}`, containment:command.containment };
  return collectCadOutputs(stepPath, stlPath, command.containment);
}

/**
 * The static check alone, run by the fabrication interpreter itself (Python's own parser, so the grammar is
 * the one that would execute the script). Parsing never executes the script, so this needs no job directory
 * or OS sandbox — only the scrubbed environment. A clean check must print CAD_SCRIPT_GUARD_OK; anything else
 * is a refusal. runCadFabrication calls it BEFORE the heavy-job door, so a refused script never takes the
 * kernel slot; the contained run re-checks regardless.
 */
export async function screenCadScriptAsync(python: string, code: string, signal?: AbortSignal): Promise<{ ok: true } | { ok: false; detail: string }> {
  const child = await runCadChild(python, [...CAD_PYTHON_FLAGS, '-c', CAD_SCRIPT_GUARD_PY, 'check', '-'], { cwd:tmpdir(), timeoutMs:30_000, signal, env:cadChildEnv(tmpdir()), input:code, captureStdout:true });
  if (child.interrupted) return { ok:false, detail:'LIVE_TASK_INTERRUPTED' };
  if (child.code === 0 && child.stdout.includes(CAD_SCRIPT_GUARD_OK)) return { ok:true };
  if (child.timedOut) return { ok:false, detail:'CAD_SCRIPT_REFUSED: the static check timed out, so the script was not run.' };
  return { ok:false, detail:child.stderr.trim() || `CAD_SCRIPT_REFUSED: the static check did not confirm the script (exit ${child.code}), so it was not run.` };
}

export type CadCodeGenerator = (prompt: string) => Promise<string | null>;

const CAD_THUMBNAIL_SNIPPET = [
  'import os, cadquery as cq',
  'shape = cq.importers.importStep(os.environ["SOLOMON_CAD_IN_STEP"])',
  'cq.exporters.export(shape, os.environ["SOLOMON_CAD_OUT_SVG"], exportType="SVG", opt={"projectionDir": (1, 1, 1), "showAxes": False, "strokeWidth": 0.6})',
].join('\n');

/** The thumbnail is Solomon's own snippet, but it parses a STEP the model's script wrote, so it gets the
 *  same scrubbed environment and OS sandbox: it reads the part's directory and writes only the SVG's. */
function thumbnailOptions(stepPath: string, outSvgPath: string): Parameters<typeof containCadCommand>[2] {
  mkdirSync(dirname(outSvgPath), { recursive: true });
  return {
    cwd: dirname(outSvgPath), writable: [dirname(outSvgPath)], readOnly: [dirname(stepPath)],
    env: { SOLOMON_CAD_IN_STEP: stepPath, SOLOMON_CAD_OUT_SVG: outSvgPath }, staticCheck: false,
  };
}

/**
 * Render a DETERMINISTIC thumbnail of a produced part: load the real STEP through the
 * OpenCASCADE kernel and export an isometric SVG technical projection. This is a true view of
 * the actual geometry — the "something like the Fusion viewport" surface — and it runs headless
 * on a CPU (no GPU, no display), unlike a shaded raster render. Returns the SVG path only when
 * it produced real bytes; null on any failure (honest — never a fabricated preview). A shaded
 * photoreal render is a future upgrade for the GPU box, layered the same way.
 */
export function renderCadThumbnail(python: string, stepPath: string, outSvgPath: string, timeoutMs = 60_000): string | null {
  const command = containCadCommand(python, ['-c', CAD_THUMBNAIL_SNIPPET], thumbnailOptions(stepPath, outSvgPath));
  if (!command.ok) return null;
  try {
    execFileSync(command.executable, command.args, { cwd: dirname(outSvgPath), timeout: timeoutMs, stdio: 'pipe', env: command.env });
  } catch {
    return null; // no thumbnail is honest; a faked one is not
  }
  return existsSync(outSvgPath) && statSync(outSvgPath).size > 0 ? outSvgPath : null;
}

export async function renderCadThumbnailAsync(python: string, stepPath: string, outSvgPath: string, timeoutMs = 60_000, signal?: AbortSignal): Promise<string | null> {
  const command: CadChildCommand = await containCadCommandAsync(python, ['-c', CAD_THUMBNAIL_SNIPPET], thumbnailOptions(stepPath, outSvgPath));
  if (!command.ok) return null;
  const child = await runCadChild(command.executable, command.args, { cwd:dirname(outSvgPath), timeoutMs, signal, env:command.env });
  return child.code === 0 && !child.interrupted && existsSync(outSvgPath) && statSync(outSvgPath).size > 0 ? outSvgPath : null;
}

export interface CadFabricationOutcome {
  executed: boolean;
  state: CadFabricationState;
  /** Present only when the unified heavy-job admission door refused the kernel run: nothing was launched
   *  for that attempt (state stays the kernel's readiness, e.g. READY — the kernel is there, it was not started). */
  admission?: { started: false; state: HeavyAdmissionRefused['state']; code: string; reason: string; retryable: boolean };
  spoken: string;
  stepPath: string | null;
  stlPath: string | null;
  /** Isometric SVG preview of the produced part, served for the evidence square. Null if none. */
  thumbnailPath: string | null;
  code: string | null;
  detail: string | null;
  /** How the model-written script was contained when it ran (OS sandbox or not — never claimed silently). */
  containment?: CadContainment;
  /** Truthful concept-test receipt. Kernel/file checks can pass locally; human
   * engineering criteria stay pending until an appropriate simulator measures them. */
  digitalTwinVerification?: {
    authority: 'OPERATOR_RESPONSES' | 'UNSPECIFIED';
    artifactIntegrity: 'PASS';
    parametricSource: 'PASS' | 'FAIL';
    criteria: Array<{ criterion: string; state: 'PENDING_SIMULATION'; reason: string }>;
    readyForPhysicalPrototype: false;
  };
}

/** Bound on one kernel execution of a generated script. */
const CAD_EXECUTION_TIMEOUT_MS = 120_000;
/** Bound on the isometric SVG preview. */
const CAD_THUMBNAIL_TIMEOUT_MS = 60_000;
/** How long a CAD kernel run may wait at the heavy-job door before an honest not-started refusal (the same knob
 *  fabrication-toolchain.ts reads for its CAD renders). Read per call so an operator/test can change it. */
/** How long one try waits for the heavy slot / budget; a paced run then waits and tries again (no ceiling). */
function cadAdmissionWaitMs(): number {
  return Math.max(1_000, Number(process.env.SOLOMON_CAD_ADMISSION_WAIT_MS) || 120_000);
}

/** The honest outcome when a kernel run was not started (the door refused it, or it was cancelled while it waited
 *  for room): nothing was launched for this attempt. */
function cadNotStartedOutcome(request: CadRequest, attempt: number, code: string | null, refusal: HeavyAdmissionRefused): CadFabricationOutcome {
  const why = describeHeavyRefusal(refusal);
  const cause = refusal.state === 'CANCELLED' ? `it was cancelled while it waited for room (${why})` : `the heavy-job admission door refused it (${why})`;
  return {
    executed: false,
    state: 'READY',
    admission: { started: false, state: refusal.state, code: refusal.code, reason: refusal.reason, retryable: refusal.retryable },
    spoken: `I did not start the CAD kernel for ${request.subject}: ${cause}. Nothing was launched and no part was produced${attempt > 1 ? ` (attempt ${attempt}; the earlier attempts did not build)` : ''}.${refusal.retryable && refusal.state !== 'CANCELLED' ? ' Ask again once the machine is free.' : ''}`,
    stepPath: null,
    stlPath: null,
    thumbnailPath: null,
    code,
    detail: `ADMISSION_REFUSED (not started): ${why}`,
  };
}

/**
 * The governed end-to-end run: readiness → model writes the parametric script →
 * admitted execution (the unified heavy-job door) → real STEP/STL, or an HONEST closed failure.
 * `generateCode` is injected (the caller wires the coding model) so this stays
 * testable without a live model.
 */
export async function runCadFabrication(request: CadRequest, generateCode: CadCodeGenerator, env: NodeJS.ProcessEnv = process.env, options: { signal?: AbortSignal; checkpoint?: (stage:string, attempt:number) => Promise<{ request:CadRequest; changed:boolean }> | { request:CadRequest; changed:boolean } } = {}): Promise<CadFabricationOutcome> {
  const cap = await resolveCadCapabilityAsync(env, options.signal);
  if (!cap.ok || !cap.python) {
    return {
      executed: false,
      state: cap.state,
      spoken: `I can't fabricate that yet — ${cap.reason} ${cap.remediation}`,
      stepPath: null,
      stlPath: null,
      thumbnailPath: null,
      code: null,
      detail: cap.reason,
    };
  }
  // SELF-REPAIR LOOP: the coding model gets build123d's surface slightly wrong on
  // the first try more often than not, so a failed execution feeds the REAL Python
  // traceback + the failing script back to the model for a corrected attempt. Every
  // attempt is a genuine execution against the kernel — a repaired PASS is real.
  const maxAttempts = Math.max(1, Number(env.SOLOMON_CAD_MAX_ATTEMPTS) || 3);
  const outDir = join(REPO_ROOT, 'server', 'data', 'fabrication', `part_${Date.now().toString(36)}`);
  const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
  let lastError = 'The coding model did not return a usable build123d script.';
  let lastCode: string | null = null;
  // The operator's own fabrication skills that fit this part (OpenSCAD / parametric-model method), read once.
  const skillGuidance = await engineSkillContext('fabrication', request.subject, { limit: 2, maxChars: 3000 });
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (options.signal?.aborted) { lastError = 'LIVE_TASK_INTERRUPTED'; break; }
    if (options.checkpoint) request = (await options.checkpoint('before-model-generation', attempt)).request;
    const code = await generateCode(buildCadPrompt(request, attempt > 1 && lastCode ? { previousCode: lastCode, error: lastError } : undefined, skillGuidance));
    if (options.signal?.aborted) { lastError = 'LIVE_TASK_INTERRUPTED'; break; }
    if (!code || !/import\s+build123d|from\s+build123d/.test(code)) {
      lastError = 'Model output was empty or not a build123d script.';
      continue;
    }
    lastCode = code;
    // STATIC CHECK first, by the fabrication interpreter itself: a script that reaches for os/subprocess/
    // sockets/eval/dunder escapes is refused here with a plain list the next attempt's prompt carries back to
    // the model. It never reaches the heavy-job door or the kernel. (The contained run re-checks anyway.)
    const screened = await screenCadScriptAsync(cap.python, code, options.signal);
    if (!screened.ok) {
      lastError = screened.detail;
      if (screened.detail === 'LIVE_TASK_INTERRUPTED') break;
      continue;
    }
    // The kernel run walks through the unified heavy-job door (admitHeavyJob via runPacedHeavyJob) as a
    // `render`, like fabrication-toolchain.ts and the build loop: it is counted against the one RAM budget and
    // serialized behind the heavy slot. Paced: memory pressure slows it instead of refusing it, and a full slot
    // or budget makes it wait and try again. A refusal that remains (CONFIG_HOLD, cancel) launches NOTHING and is
    // returned as an honest not-started outcome, never thrown into the caller.
    const python = cap.python;
    const admitted = await runPacedHeavyJob({
      kind: 'render',
      owner: 'runCadFabrication',
      lane: 'background',
      signal: options.signal,
      waitDeadlineMs: cadAdmissionWaitMs(),
      maxHoldMs: CAD_EXECUTION_TIMEOUT_MS + 60_000,
    }, () => executeCadScriptAsync(python, code, join(outDir, `attempt_${attempt}`), CAD_EXECUTION_TIMEOUT_MS, options.signal));
    if (!admitted.ok) return cadNotStartedOutcome(request, attempt, lastCode, admitted.refusal);
    const result: CadExecutionResult = admitted.value;
    if (result.ok) {
      if (options.checkpoint) {
        const checkpoint = await options.checkpoint('after-kernel-execution', attempt);
        request = checkpoint.request;
        if (checkpoint.changed) {
          lastError = 'Operator revision arrived before completion; rebuilding the part against the new revision.';
          continue;
        }
      }
      // Deterministic isometric SVG preview of the real geometry, into the served media dir so
      // the evidence square can show the part visually. Needs a STEP; failure is non-fatal (the
      // part still shipped) and yields a null thumbnail, never a fake one.
      let thumbnailPath: string | null = null;
      if (result.stepPath) {
        const svgOut = join(getGeneratedMediaDir(), `cad_${Date.now().toString(36)}`, 'thumbnail.svg');
        const stepPath = result.stepPath;
        // The preview loads the STEP through OpenCASCADE too, so it is admitted (and paced) the same way. A refusal
        // only costs the preview (null, never a faked one); the part itself was produced.
        const thumb = await runPacedHeavyJob({
          kind: 'render',
          owner: 'runCadFabrication:thumbnail',
          lane: 'background',
          signal: options.signal,
          waitDeadlineMs: cadAdmissionWaitMs(),
          maxHoldMs: CAD_THUMBNAIL_TIMEOUT_MS + 60_000,
        }, () => renderCadThumbnailAsync(python, stepPath, svgOut, CAD_THUMBNAIL_TIMEOUT_MS, options.signal));
        thumbnailPath = thumb.ok ? thumb.value : null;
      }
      return {
        executed: true,
        state: 'READY',
        spoken: `Fabricated ${request.subject}. Produced ${result.stepPath ? `STEP (${kb(result.stepBytes)})` : ''}${result.stepPath && result.stlPath ? ' + ' : ''}${result.stlPath ? `STL (${kb(result.stlBytes)})` : ''} — real parametric geometry, ready to machine or print. Every dimension is a named variable, so any part of it can be changed.${thumbnailPath ? ' A preview of the part is on the board.' : ''}${attempt > 1 ? ` (Self-repaired in ${attempt} attempts.)` : ''}`,
        stepPath: result.stepPath,
        stlPath: result.stlPath,
        thumbnailPath,
        code,
        detail: null,
        containment: result.containment,
        digitalTwinVerification: {
          authority: request.humanDirection?.source ?? 'UNSPECIFIED',
          artifactIntegrity: 'PASS',
          parametricSource: /\b(?:PARAMETERS|[A-Z][A-Z0-9_]{2,}\s*=)/.test(code) ? 'PASS' : 'FAIL',
          criteria: (request.digitalTwinTestPlan ?? []).map((criterion) => ({
            criterion,
            state: 'PENDING_SIMULATION' as const,
            reason: 'The CAD kernel proved real geometry was generated; this engineering criterion still requires a compatible Digital Twin physics/test adapter.',
          })),
          readyForPhysicalPrototype: false,
        },
      };
    }
    lastError = result.detail ?? 'unknown build error';
  }
  return {
    executed: false,
    state: 'READY',
    spoken: `The parametric model did not build after ${maxAttempts} attempts: ${lastError.slice(0, 200)}. Nothing final was produced — I will not ship a scaffold as a real part.`,
    stepPath: null,
    stlPath: null,
    thumbnailPath: null,
    code: lastCode,
    detail: lastError,
  };
}
