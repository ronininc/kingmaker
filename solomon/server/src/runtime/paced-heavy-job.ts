// PACED HEAVY JOBS — every background heavy spawn scales with the Mac instead of being refused for it.
//
// Operator (2026-10-07): "ghost os shouldnt have a budget. it should work like download speed over a metered
// network autoscaling back to preserve congruent performance on the mac rather than hitting a ceiling".
//
// runPacedHeavyJob() is tryRunAdmittedHeavyJob() for background work, with three differences:
//   1. ADMISSION — `paced: true`: memory pressure admits the job instead of refusing it (its pacer backs it off).
//      It still serializes through the one heavy slot and the disk floor still applies; the lease TTL is
//      stretched by 1/MIN_DUTY because a paced job may legitimately run that much slower.
//   2. WAIT, NEVER FAIL FOR ROOM — a transient refusal (DEFERRED by the disk floor, TIMEOUT behind a long
//      render, SHED, CAPACITY_HOLD) is waited out: the job tries again when the admission ledger changes (some
//      job finished) or after a backoff (5 s, 15 s, 30 s, then every minute). There is no last try. Only
//      CONFIG_HOLD (cannot fit on this box even alone) and CANCELLED (the caller's own signal) come back.
//   3. PACING — every child the job hands to paceChild() runs on adaptive-pacer.ts's duty cycle, and
//      runningTimeout() counts only the time a child actually ran, so a job slowed for a busy Mac is never
//      killed for being slow (its wall time stays bounded: at most 1/MIN_DUTY of its limit).
// paceChild() and runningTimeout() are no-ops (a plain timer) outside a paced job, so a spawn helper shared
// with live callers behaves exactly as before for them.
//
// A LIVE job (lane 'live') runs exactly as tryRunAdmittedHeavyJob does: no pacing, no retry. Ollama model
// loads never come here: the model lives in the Ollama server, not in a child Solomon could pause.
//
// NEVER LEFT FROZEN. A paused child holds its memory, so Solomon never leaves one paused behind it: every pacer
// stops (SIGCONT) when its job ends, when its child exits, and when this process exits. For an exit no handler
// sees (SIGKILL, a crash of the host), each paced child is recorded under <data>/paced-children with its start
// time, and resumeOrphanedPacedChildrenAtBoot() resumes and stops any recorded child still alive at the next boot.
//
// runPacedRenderJob() is the same contract for the older runRenderJobUnderHeavySlot() door (Titan's Blender,
// the Godot Movie Maker lane, the canonical media conductor): a shed or an unverified eviction waits instead of
// throwing, and the job's children are paced.
import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, execFileSync, type ChildProcess, type ExecFileOptions } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MIN_DUTY, pacerFor, startingDuty, type PaceDecision, type PacerReport } from './adaptive-pacer.js';
import {
  DEFAULT_MAX_HOLD_MS,
  HeavyJobAdmissionRefusedError,
  admitHeavyJob,
  subscribeHeavyJobLedger,
  tryRunAdmittedHeavyJob,
  type AdmittedJobContext,
  type AdmittedRun,
  type HeavyAdmission,
  type HeavyAdmissionRefused,
  type HeavyAdmissionRefusalState,
  type HeavyJobRequest,
} from './heavy-job-admission.js';
import {
  HeavySlotBackpressureError,
  HeavySlotCancelledError,
  HeavySlotCapacityHoldError,
  HeavySlotDeadlineExceededError,
  runRenderJobUnderHeavySlot,
  type HeavyJobEnvelope,
} from './heavy-slot-manager.js';
import { heavyJobsDeferred } from './memory-pressure-guardrail.js';
import { getDataRoot } from '../utils/runtime-paths.js';

/** Backoff between tries while there is no room; the last value repeats forever (no ceiling). */
export const PACED_RETRY_WAITS_MS: readonly number[] = [5_000, 15_000, 30_000, 60_000];
/** A ledger change wakes a waiting job early, but never sooner than this after its last try. */
export const PACED_MIN_RETRY_GAP_MS = 1_000;

/** Refusals a paced job waits out. CONFIG_HOLD never fits on this box; CANCELLED is the caller's own word. */
const WAITS_OUT: ReadonlySet<HeavyAdmissionRefusalState> = new Set<HeavyAdmissionRefusalState>(['DEFERRED', 'TIMEOUT', 'SHED', 'CAPACITY_HOLD']);

type Pacer = { start(): void; stop(): PacerReport; readonly duty: number; readonly pausedMs: number };

interface PacedDeps {
  admit: typeof tryRunAdmittedHeavyJob;
  admitLease: typeof admitHeavyJob;
  renderUnderSlot: typeof runRenderJobUnderHeavySlot;
  /** Start pacing `pid` (process scope) or its group. */
  pacer: (pid: number, opts: { group: boolean; initialDuty: number; onChange?: (d: PaceDecision) => void }) => Pacer;
  /** The duty a new child starts at: a Mac already under pressure starts it gently. */
  startDuty: () => number;
  /** Resolves after `ms`, or earlier on a ledger change (not sooner than the minimum gap), or on abort. */
  waitForRoom: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Where paced children are recorded, so a hard-killed Solomon's frozen children are found at the next boot. */
  recordsDir: () => string;
}

const sendTo = (group: boolean) => (pid: number, sig: NodeJS.Signals): void => {
  try { process.kill(group ? -pid : pid, sig); } catch { /* the child is gone */ }
};

function liveWaitForRoom(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    let done = false;
    let changed = false;
    let gapOver = false;
    const finish = (): void => {
      if (done) return;
      done = true;
      clearTimeout(timer); clearTimeout(gap);
      unsubscribe();
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    // The usual reason there is room again is that a job finished: wake on the ledger. A change inside the
    // short minimum gap is remembered and acted on when the gap ends, never lost.
    const unsubscribe = subscribeHeavyJobLedger(() => { changed = true; if (gapOver) finish(); });
    // Not unref'd: a job waiting for room must keep the process alive, or Node exits 0 mid-wait.
    const timer = setTimeout(finish, Math.max(1, ms));
    const gap = setTimeout(() => { gapOver = true; if (changed) finish(); }, Math.min(ms, PACED_MIN_RETRY_GAP_MS));
    signal?.addEventListener('abort', finish, { once: true });
  });
}

const LIVE_DEPS: PacedDeps = {
  admit: tryRunAdmittedHeavyJob,
  admitLease: admitHeavyJob,
  renderUnderSlot: runRenderJobUnderHeavySlot,
  pacer: (pid, opts) => pacerFor(pid, { initialDuty: opts.initialDuty, onChange: opts.onChange, signal: sendTo(opts.group) }),
  startDuty: () => startingDuty({ pressureLevel: heavyJobsDeferred() ? 'warning' : 'normal', pagingBytesPerSecond: null, thermal: 'unknown', cpuIdle: null }),
  waitForRoom: liveWaitForRoom,
  recordsDir: () => join(getDataRoot(), 'paced-children'),
};
let _deps: PacedDeps = LIVE_DEPS;

/** TEST ONLY: inject the admission door, the pacer and the wait. Null restores live. */
export function __setPacedHeavyJobDepsForTests(partial: Partial<PacedDeps> | null): void {
  _deps = partial ? { ...LIVE_DEPS, ...partial } : LIVE_DEPS;
}

// ── The paced context: which children belong to which paced job ─────────────────────────────────────

/** The pacers still running for one paced job (each entry stops one). */
interface PacedScope { live: Set<() => void> }
const _scope = new AsyncLocalStorage<PacedScope>();
/** Paused time per paced child, read by runningTimeout (a WeakMap: an exited child is simply collected). */
const _pausedOf = new WeakMap<ChildProcess, () => number>();
let _stats = { paced: 0, waits: 0, pacedChildren: 0 };
let _pacingNow = 0;
/** Every running pacer's stop, across jobs: the process-exit hook resumes them all. */
const _allLive = new Set<() => void>();
let _exitHook = false;

/** A process's start time (`ps -o lstart=`): with the pid, it identifies the process across a pid reuse. */
function startTimeOf(pid: number, done: (lstart: string | null) => void): void {
  execFile('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 2_000, encoding: 'utf8' }, (error, out) => done(error ? null : String(out).trim() || null));
}

/** Record a paced child (async, best-effort) until it stops; never blocks the spawn. */
function recordPacedChild(pid: number, group: boolean, isStopped: () => boolean): () => void {
  let file: string | null = null;
  let gone = false;
  startTimeOf(pid, (lstart) => {
    if (!lstart || gone || isStopped()) return;
    try {
      const dir = _deps.recordsDir();
      mkdirSync(dir, { recursive: true });
      file = join(dir, `${pid}.json`);
      writeFileSync(file, JSON.stringify({ pid, group, lstart }), { mode: 0o600 });
    } catch { file = null; }
  });
  return () => { gone = true; if (file) { try { rmSync(file, { force: true }); } catch { /* best-effort */ } } };
}

/** Run `fn` as a paced job: children it hands to paceChild() are paced until they exit, and every pacer still
 *  running when `fn` settles is stopped, which always leaves its child RUNNING (never frozen). */
export async function withPacedChildren<T>(fn: () => Promise<T>): Promise<T> {
  const scope: PacedScope = { live: new Set() };
  try {
    return await _scope.run(scope, fn);
  } finally {
    for (const stop of [...scope.live]) stop();
  }
}

/** A paced child, for a caller that keeps its own status (the studio lane): the live duty, and once the pacer has
 *  stopped (the child exited, or its job ended), its final report. */
export interface PacedChildHandle {
  readonly duty: number;
  /** adaptive-pacer.ts's PacerReport (duty, minDuty, pausedMs, changes, lastWhy, minWhy); null while still pacing. */
  report(): PacerReport | null;
}

/**
 * Pace `child` when this async path runs inside a paced job; a no-op (null) anywhere else. `group: true` only for
 * a child spawned `detached` (it leads its own process group, so its helpers are paced with it). Without it only
 * the child's own pid is signalled: a child that is not a group leader shares Solomon's group. `initialDuty`
 * overrides the default start (a caller that picked its own tier); `onChange` hears every duty change.
 */
export function paceChild(child: ChildProcess | null | undefined, opts: { group?: boolean; initialDuty?: number; onChange?: (d: PaceDecision) => void } = {}): PacedChildHandle | null {
  const scope = _scope.getStore();
  if (!scope || !child?.pid || child.exitCode !== null || child.signalCode !== null) return null;
  const group = opts.group === true;
  const pacer = _deps.pacer(child.pid, { group, initialDuty: opts.initialDuty ?? _deps.startDuty(), onChange: opts.onChange });
  let stopped = false;
  let finalReport: PacerReport | null = null;
  const unrecord = recordPacedChild(child.pid, group, () => stopped);
  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    _pacingNow -= 1;
    scope.live.delete(stop);
    _allLive.delete(stop);
    finalReport = pacer.stop();
    const { pausedMs } = finalReport;
    _pausedOf.set(child, () => pausedMs);
    unrecord();
  };
  if (!_exitHook) { _exitHook = true; process.once('exit', () => { for (const stopOne of [..._allLive]) stopOne(); }); }
  scope.live.add(stop);
  _allLive.add(stop);
  _pausedOf.set(child, () => pacer.pausedMs);
  // 'exit' fires as libuv reaps the child, before its pid can be reused: the pacer never signals a stranger.
  child.once('exit', stop);
  _stats.pacedChildren += 1;
  _pacingNow += 1;
  pacer.start();
  return { get duty() { return finalReport?.duty ?? pacer.duty; }, report: () => finalReport };
}

/**
 * A timeout on a child's RUNNING time: time the pacer held it paused does not count, so a job slowed for a busy
 * Mac is never killed for being slow. For a child that is not paced it is a plain timer of `timeoutMs`.
 */
export function runningTimeout(child: ChildProcess | null | undefined, timeoutMs: number, onTimeout: () => void): { clear(): void } {
  const started = Date.now();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const check = (): void => {
    timer = null;
    const paused = child ? (_pausedOf.get(child)?.() ?? 0) : 0;
    const ran = Date.now() - started - paused;
    if (ran >= timeoutMs) { onTimeout(); return; }
    timer = setTimeout(check, Math.max(1, timeoutMs - ran));
  };
  timer = setTimeout(check, Math.max(1, timeoutMs));
  return { clear() { if (timer) clearTimeout(timer); timer = null; } };
}

/**
 * promisify(execFile) with utf8 output, for a spawn site inside a paced job: the child is paced, and `timeout`
 * is running time (killSignal, default SIGTERM, as execFile does). Rejects like execFileAsync: the error carries
 * stdout, stderr and `killed`. Outside a paced job it behaves as execFileAsync.
 */
export function pacedExecFile(file: string, args: readonly string[], options: Omit<ExecFileOptions, 'encoding'> = {}): Promise<{ stdout: string; stderr: string }> {
  const { timeout, killSignal, ...rest } = options;
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, { ...rest, encoding: 'utf8' }, (error, stdout, stderr) => {
      timer?.clear();
      if (error) reject(Object.assign(error, { stdout, stderr }));
      else resolve({ stdout, stderr });
    });
    paceChild(child);
    const timer = timeout && timeout > 0 ? runningTimeout(child, timeout, () => { child.kill(killSignal ?? 'SIGTERM'); }) : null;
  });
}

/**
 * At boot: a child a previous Solomon was pacing when it was killed outright (no exit handler ran) may still be
 * frozen, holding its memory, with nobody left to read its result. Each recorded child that is still alive AND
 * still the same process (same start time) is resumed and asked to stop (SIGCONT, then SIGTERM). Returns how
 * many it stopped; every record is cleared.
 */
export function resumeOrphanedPacedChildrenAtBoot(): number {
  let stoppedCount = 0;
  let names: string[] = [];
  const dir = _deps.recordsDir();
  try { names = readdirSync(dir).filter((n) => n.endsWith('.json')); } catch { return 0; }
  for (const name of names) {
    const file = join(dir, name);
    try {
      const rec = JSON.parse(readFileSync(file, 'utf8')) as { pid?: unknown; group?: unknown; lstart?: unknown };
      const pid = Number(rec.pid);
      if (Number.isInteger(pid) && pid > 1 && typeof rec.lstart === 'string') {
        let lstart = '';
        try { lstart = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 2_000, encoding: 'utf8' }).trim(); } catch { lstart = ''; }
        if (lstart && lstart === rec.lstart) {
          const target = rec.group === true ? -pid : pid;
          for (const sig of ['SIGCONT', 'SIGTERM'] as const) { try { process.kill(target, sig); } catch { /* gone */ } }
          stoppedCount += 1;
        }
      }
    } catch { /* an unreadable record is just cleared */ }
    try { rmSync(file, { force: true }); } catch { /* best-effort */ }
  }
  return stoppedCount;
}

// ── The doors ──────────────────────────────────────────────────────────────────────────────────────

export interface PacedRunOptions {
  /** Told each time the job must wait for room (for a status line). Never throws into the job. */
  onWait?: (refusal: HeavyAdmissionRefused, waitMs: number, tries: number) => void;
}

function cancelledWhileWaiting(last: HeavyAdmissionRefused): HeavyAdmissionRefused {
  return { ...last, state: 'CANCELLED', code: 'HEAVY_JOB_CANCELLED', reason: `Cancelled while waiting for room (${last.code}: ${last.reason})`, retryable: true };
}

/**
 * The paced door for a background heavy job (see the module header). Same shape as tryRunAdmittedHeavyJob:
 * a granted job's value, or a refusal that is now only ever CONFIG_HOLD or CANCELLED. A live request is passed
 * straight to tryRunAdmittedHeavyJob, unpaced.
 */
export async function runPacedHeavyJob<T>(req: HeavyJobRequest, job: (ctx: AdmittedJobContext) => Promise<T>, opts: PacedRunOptions = {}): Promise<AdmittedRun<T>> {
  if (req.lane === 'live') return _deps.admit(req, job);
  const paced: HeavyJobRequest = { ...req, lane: 'background', paced: true, maxHoldMs: (req.maxHoldMs ?? DEFAULT_MAX_HOLD_MS) / MIN_DUTY };
  _stats.paced += 1;
  for (let tries = 1; ; tries += 1) {
    const run = await _deps.admit(paced, (ctx) => withPacedChildren(() => job(ctx)));
    if (run.ok || !WAITS_OUT.has(run.refusal.state)) return run;
    const waitMs = PACED_RETRY_WAITS_MS[Math.min(tries - 1, PACED_RETRY_WAITS_MS.length - 1)];
    _stats.waits += 1;
    try { opts.onWait?.(run.refusal, waitMs, tries); } catch { /* status only */ }
    await _deps.waitForRoom(waitMs, req.signal);
    if (req.signal?.aborted) return { ok: false, refusal: cancelledWhileWaiting(run.refusal) };
  }
}

/** runPacedHeavyJob for a call site whose contract is to throw (as runAdmittedHeavyJob does): a refusal that
 *  remains (CONFIG_HOLD, CANCELLED) throws HeavyJobAdmissionRefusedError and the job is never called. */
export async function runPacedHeavyJobOrThrow<T>(req: HeavyJobRequest, job: (ctx: AdmittedJobContext) => Promise<T>, opts: PacedRunOptions = {}): Promise<T> {
  const run = await runPacedHeavyJob(req, job, opts);
  if (!run.ok) throw new HeavyJobAdmissionRefusedError(run.refusal);
  return run.value;
}

/**
 * admitHeavyJob that waits for room instead of refusing for it, for a background job holding a lease by hand.
 * NOT paced: use it only where the job's children cannot be paced yet, so the pressure gate still applies, but a
 * pressure deferral, a timeout or a shed is waited out (same backoff and ledger wake as runPacedHeavyJob), never
 * returned. Only CONFIG_HOLD and CANCELLED come back.
 */
export async function admitHeavyJobWhenRoom(req: HeavyJobRequest, opts: PacedRunOptions = {}): Promise<HeavyAdmission> {
  if (req.lane === 'live') return _deps.admitLease(req);
  for (let tries = 1; ; tries += 1) {
    const admission = await _deps.admitLease({ ...req, lane: 'background' });
    if (admission.admitted || !WAITS_OUT.has(admission.state)) return admission;
    const waitMs = PACED_RETRY_WAITS_MS[Math.min(tries - 1, PACED_RETRY_WAITS_MS.length - 1)];
    _stats.waits += 1;
    try { opts.onWait?.(admission, waitMs, tries); } catch { /* status only */ }
    await _deps.waitForRoom(waitMs, req.signal);
    if (req.signal?.aborted) return cancelledWhileWaiting(admission);
  }
}

type RenderJobOptions<T> = Parameters<typeof runRenderJobUnderHeavySlot<T>>[0];

/** A slot error a paced render waits out (the slot's own deadline, a shed, an unverified eviction). */
function slotWaitsOut(err: unknown): err is Error {
  return err instanceof HeavySlotBackpressureError || err instanceof HeavySlotCapacityHoldError || err instanceof HeavySlotDeadlineExceededError;
}

/**
 * runRenderJobUnderHeavySlot for a background render, paced: the job's children are paced, and a shed or an
 * unverified eviction waits for room instead of throwing. Cancelling `signal` while it waits throws
 * HeavySlotCancelledError, as the slot itself does.
 */
export async function runPacedRenderJob<T>(opts: RenderJobOptions<T>, more: { onWait?: (reason: string, waitMs: number, tries: number) => void } = {}): Promise<HeavyJobEnvelope<T>> {
  _stats.paced += 1;
  for (let tries = 1; ; tries += 1) {
    try {
      return await _deps.renderUnderSlot({ ...opts, job: () => withPacedChildren(opts.job) });
    } catch (err) {
      if (!slotWaitsOut(err)) throw err;
      const waitMs = PACED_RETRY_WAITS_MS[Math.min(tries - 1, PACED_RETRY_WAITS_MS.length - 1)];
      _stats.waits += 1;
      try { more.onWait?.(err.message, waitMs, tries); } catch { /* status only */ }
      await _deps.waitForRoom(waitMs, opts.signal);
      if (opts.signal?.aborted) throw new HeavySlotCancelledError(`cancelled while waiting for room (${err.message})`);
    }
  }
}

/** Introspection for tests and diagnostics. */
export function pacedHeavyJobState(): { paced: number; waits: number; pacedChildren: number; pacingNow: number } {
  return { ..._stats, pacingNow: _pacingNow };
}

/** Test-only reset. */
export function __resetPacedHeavyJobs(): void {
  _stats = { paced: 0, waits: 0, pacedChildren: 0 };
  _pacingNow = 0;
  _deps = LIVE_DEPS;
}
