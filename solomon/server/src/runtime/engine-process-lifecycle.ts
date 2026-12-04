// Governed engine process lifecycle — the REAL compute layer that sits UNDER the
// UI's active-engine signal (app/src/dashboard/activeEnginesStore.ts).
//
// The store is a pure in-memory projection: "parking" an engine there deletes a
// Map entry so the orb lamp goes dark. That is honest for the UI, but it does not
// itself start or stop anything — no OS process, no RSS, no released compute. On an
// 8 GB machine the thing that actually matters is whether a heavy managed engine
// (ollama, godot, blender, …) is holding a live process and its resident memory.
//
// This module is that missing layer. Activating a managed engine can spawn a real
// child process; parking it sends SIGTERM (escalating to SIGKILL after a grace
// window), waits for the OS to reap it, and releases its reserved memory budget.
// It keeps real accounting: pid, an ordered state-transition log
// (started → running → parking → parked | terminated | failed), a memory budget
// sourced from the same engine catalog the installation resolver uses, and a
// live RSS sample taken from the OS for the actual pid.
//
// It deliberately does NOT import the browser store (that would break the app
// bundle). The linkage is by contract: the same runtime phase that lights a lamp
// in the store ('executing' / 'executed' / 'failed') maps here to
// start / park / park, via applyEngineProcessEvent — so a real runtime producer
// can feed both from one source of truth.

import { spawn, type ChildProcess, execFileSync } from 'node:child_process';
import engineCatalogJson from '../../../contracts/solomon-engine-catalog.json' with { type: 'json' };

export type EngineProcessState =
  | 'started'   // spawn() returned a handle; the OS has not confirmed exec yet
  | 'running'   // the child emitted 'spawn' — a live pid is drawing compute
  | 'parking'   // a terminate signal has been sent; awaiting reap
  | 'parked'    // terminated on purpose to release compute (the start-stop exit)
  | 'terminated'// the child exited on its own (not via a park request)
  | 'failed';   // spawn/exec error — never became a live process

const TERMINAL_STATES: ReadonlySet<EngineProcessState> = new Set(['parked', 'terminated', 'failed']);

export interface EngineProcessSpec {
  /** Executable to run. For a heavy engine this is its real binary; tests pass a harmless stub. */
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /**
   * Reserved memory budget in MB. When omitted it is resolved from the engine
   * catalog's minimumMemoryGb for a known engine id, else a conservative default.
   */
  memoryBudgetMb?: number;
}

export interface EngineProcessTransition {
  state: EngineProcessState;
  at: number;
}

export interface EngineProcessSnapshot {
  engineId: string;
  pid: number | null;
  state: EngineProcessState;
  /** true only while the OS reports the pid as a live process (process.kill(pid,0)). */
  alive: boolean;
  memoryBudgetMb: number;
  /** Live resident-set sample in KB for the actual pid, or null when unavailable/gone. */
  rssKb: number | null;
  startedAt: number;
  runningAt: number | null;
  parkedAt: number | null;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  transitions: EngineProcessTransition[];
}

interface ManagedEngineProcess {
  engineId: string;
  child: ChildProcess;
  pid: number | null;
  state: EngineProcessState;
  memoryBudgetMb: number;
  startedAt: number;
  runningAt: number | null;
  parkedAt: number | null;
  exitCode: number | null;
  exitSignal: NodeJS.Signals | null;
  transitions: EngineProcessTransition[];
  exited: Promise<void>;
}

const catalog = engineCatalogJson as { engines: { id: string; minimumMemoryGb: number; installKind: string }[] };

const CATALOG_BUDGET_MB = new Map<string, number>(
  catalog.engines.map((engine) => [engine.id, Math.round(engine.minimumMemoryGb * 1024)] as const),
);

// Short logical ids used by the UI store (activeEnginesStore.RUNTIME_ENGINE) mapped
// to their heaviest catalog engine, so a budget resolved here matches the engine the
// operator sees light up. Only managed (out-of-process) engines are listed; bundled
// in-process engines never own a child process and are intentionally absent.
const STORE_ID_TO_CATALOG: Record<string, string> = {
  titan: 'titan.blender',
  'titan-stack': 'titan.stack',
  godot: 'spatial.godot',
  blender: 'titan.blender',
  dimos: 'spatial.dimos',
  aleph: 'intelligence.openaleph',
  openaleph: 'intelligence.openaleph',
  fabrication: 'fabrication.freecad',
};

const DEFAULT_BUDGET_MB = 512;

const registry = new Map<string, ManagedEngineProcess>();
const processListeners = new Set<() => void>();
export function onManagedEngineProcessChanged(changed: () => void): () => void {
  processListeners.add(changed);
  return () => processListeners.delete(changed);
}
function notifyProcesses(): void {
  for (const changed of [...processListeners]) { try { changed(); } catch { /* observation only */ } }
}

/** Only process state/liveness; no RSS subprocess, command, environment, PID or transition history. */
export function observedManagedEngineProcesses(): Array<{ engineId: string; state: EngineProcessState; alive: boolean }> {
  return [...registry.values()].map((rec) => ({ engineId: rec.engineId, state: rec.state,
    alive: rec.pid !== null && !TERMINAL_STATES.has(rec.state) && pidAlive(rec.pid) }));
}

/** Only catalog identifiers may leave the process registry through status views. */
export function canonicalManagedEngineId(engineId: string): string | null {
  return CATALOG_BUDGET_MB.has(engineId) ? engineId : STORE_ID_TO_CATALOG[engineId.toLowerCase()] ?? null;
}

/** Resolve a grounded memory budget (MB) for an engine id from the catalog. */
export function resolveEngineBudgetMb(engineId: string, override?: number): number {
  if (Number.isFinite(override) && Number(override) > 0) return Math.round(Number(override));
  const id = String(engineId).trim();
  const direct = CATALOG_BUDGET_MB.get(id);
  if (direct) return direct;
  const mapped = STORE_ID_TO_CATALOG[id.toLowerCase()];
  if (mapped && CATALOG_BUDGET_MB.has(mapped)) return CATALOG_BUDGET_MB.get(mapped)!;
  return DEFAULT_BUDGET_MB;
}

/** Real resident-set sample for a pid, in KB, read from the OS. Null when the pid is gone. */
export function sampleRssKb(pid: number | null | undefined): number | null {
  if (!pid || pid <= 0) return null;
  try {
    // `ps -o rss= -p <pid>` prints resident-set size in KB (POSIX). Best-effort:
    // if ps is unavailable (e.g. win32) or the pid is gone, we return null and fall
    // back to the authoritative liveness check (process.kill(pid, 0)).
    const out = execFileSync('ps', ['-o', 'rss=', '-p', String(pid)], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    const value = Number(out.trim());
    return Number.isFinite(value) ? value : null;
  } catch {
    return null;
  }
}

/** Authoritative OS liveness check: signal 0 probes without delivering a signal. */
export function isEngineProcessAlive(engineId: string): boolean {
  const rec = registry.get(engineId);
  if (!rec || rec.pid == null) return false;
  return pidAlive(rec.pid);
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means it exists but we cannot signal it — still alive.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function transition(rec: ManagedEngineProcess, state: EngineProcessState): void {
  if (rec.state === state) return;
  rec.state = state;
  rec.transitions.push({ state, at: Date.now() });
  notifyProcesses();
}

function snapshotOf(rec: ManagedEngineProcess): EngineProcessSnapshot {
  return {
    engineId: rec.engineId,
    pid: rec.pid,
    state: rec.state,
    alive: rec.pid != null && !TERMINAL_STATES.has(rec.state) && pidAlive(rec.pid),
    memoryBudgetMb: rec.memoryBudgetMb,
    rssKb: TERMINAL_STATES.has(rec.state) ? null : sampleRssKb(rec.pid),
    startedAt: rec.startedAt,
    runningAt: rec.runningAt,
    parkedAt: rec.parkedAt,
    exitCode: rec.exitCode,
    exitSignal: rec.exitSignal,
    transitions: [...rec.transitions],
  };
}

/**
 * Activate an engine by spawning a real managed child process. Idempotent per
 * engine id: a second call while one is live returns the existing snapshot. The
 * returned promise resolves once the OS confirms exec ('spawn') or rejects on a
 * spawn error, so callers can await a genuinely running process.
 */
export function startEngineProcess(engineId: string, spec: EngineProcessSpec): Promise<EngineProcessSnapshot> {
  const id = String(engineId).trim();
  if (!id) return Promise.reject(new Error('ENGINE_ID_REQUIRED'));
  const existing = registry.get(id);
  if (existing && !TERMINAL_STATES.has(existing.state)) {
    return Promise.resolve(snapshotOf(existing));
  }

  const budget = resolveEngineBudgetMb(id, spec.memoryBudgetMb);
  const child = spawn(spec.command, spec.args ?? [], {
    stdio: 'ignore',
    windowsHide: true,
    detached: false,
    env: spec.env ? { ...process.env, ...spec.env } : process.env,
  });

  let markExited: () => void = () => {};
  const exited = new Promise<void>((resolve) => { markExited = resolve; });

  const rec: ManagedEngineProcess = {
    engineId: id,
    child,
    pid: child.pid ?? null,
    state: 'started',
    memoryBudgetMb: budget,
    startedAt: Date.now(),
    runningAt: null,
    parkedAt: null,
    exitCode: null,
    exitSignal: null,
    transitions: [{ state: 'started', at: Date.now() }],
    exited,
  };
  registry.set(id, rec);
  notifyProcesses();

  return new Promise<EngineProcessSnapshot>((resolve, reject) => {
    let settled = false;
    child.once('spawn', () => {
      rec.pid = child.pid ?? rec.pid;
      rec.runningAt = Date.now();
      transition(rec, 'running');
      if (!settled) { settled = true; resolve(snapshotOf(rec)); }
    });
    child.once('error', (error) => {
      rec.exitCode = null;
      transition(rec, 'failed');
      markExited();
      if (!settled) { settled = true; reject(error); }
    });
    child.once('exit', (code, signal) => {
      rec.exitCode = code;
      rec.exitSignal = signal;
      // A self-exit before any park request is 'terminated'; a park sets 'parking'
      // first, so we don't clobber that intent here.
      if (rec.state !== 'parking' && rec.state !== 'parked') transition(rec, 'terminated');
      markExited();
    });
  });
}

export interface ParkResult {
  engineId: string;
  parked: boolean;
  alreadyParked: boolean;
  pid: number | null;
  /** Memory budget (MB) handed back to the pool by terminating the process. */
  releasedBudgetMb: number;
  /** RSS sampled immediately before the terminate signal (KB), for accounting. */
  releasedRssKb: number | null;
  exitSignal: NodeJS.Signals | null;
  exitCode: number | null;
  escalatedToKill: boolean;
  durationMs: number;
}

/**
 * Park an engine: terminate its managed process to release compute. Sends SIGTERM,
 * then SIGKILL if it has not exited within graceMs, and only resolves once the OS
 * has actually reaped the process. This is the real analogue of the store's
 * per-engine park (a terminal 'executed'/'failed' event).
 */
export async function parkEngineProcess(engineId: string, opts: { graceMs?: number } = {}): Promise<ParkResult> {
  const id = String(engineId).trim();
  const rec = registry.get(id);
  const graceMs = Number.isFinite(opts.graceMs) && Number(opts.graceMs) >= 0 ? Number(opts.graceMs) : 2000;
  if (!rec) {
    return { engineId: id, parked: false, alreadyParked: true, pid: null, releasedBudgetMb: 0, releasedRssKb: null, exitSignal: null, exitCode: null, escalatedToKill: false, durationMs: 0 };
  }
  if (TERMINAL_STATES.has(rec.state)) {
    return { engineId: id, parked: rec.state === 'parked', alreadyParked: true, pid: rec.pid, releasedBudgetMb: 0, releasedRssKb: null, exitSignal: rec.exitSignal, exitCode: rec.exitCode, escalatedToKill: false, durationMs: 0 };
  }

  const startedAt = Date.now();
  const releasedRssKb = sampleRssKb(rec.pid);
  transition(rec, 'parking');

  let escalatedToKill = false;
  try { rec.child.kill('SIGTERM'); } catch { /* already gone */ }

  const graceElapsed = new Promise<'timeout'>((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), graceMs);
    timer.unref?.();
  });
  const raced = await Promise.race([rec.exited.then(() => 'exited' as const), graceElapsed]);
  if (raced === 'timeout') {
    escalatedToKill = true;
    try { rec.child.kill('SIGKILL'); } catch { /* already gone */ }
    await rec.exited;
  }

  // The 'exit' handler set state to 'terminated'; a deliberate park overrides it.
  rec.parkedAt = Date.now();
  transition(rec, 'parked');

  return {
    engineId: id,
    parked: true,
    alreadyParked: false,
    pid: rec.pid,
    releasedBudgetMb: rec.memoryBudgetMb,
    releasedRssKb,
    exitSignal: rec.exitSignal,
    exitCode: rec.exitCode,
    escalatedToKill,
    durationMs: Date.now() - startedAt,
  };
}

/** Park every running engine at once — the real analogue of resetEngineRuntimeGraph(). */
export async function parkAllEngineProcesses(opts: { graceMs?: number } = {}): Promise<ParkResult[]> {
  const running = [...registry.values()].filter((rec) => !TERMINAL_STATES.has(rec.state)).map((rec) => rec.engineId);
  return Promise.all(running.map((id) => parkEngineProcess(id, opts)));
}

export function getManagedEngineProcess(engineId: string): EngineProcessSnapshot | null {
  const rec = registry.get(String(engineId).trim());
  return rec ? snapshotOf(rec) : null;
}

export function listManagedEngineProcesses(): EngineProcessSnapshot[] {
  return [...registry.values()].map(snapshotOf);
}

/**
 * Total memory budget (MB) currently reserved by live engine processes. This is the
 * number that must fall when idle engines are parked — the concrete claim behind
 * "parking idle engines conserves compute" on an 8 GB device.
 */
export function engineComputeReservationMb(): number {
  let total = 0;
  for (const rec of registry.values()) {
    if (!TERMINAL_STATES.has(rec.state)) total += rec.memoryBudgetMb;
  }
  return total;
}

/** Drop terminal (parked/terminated/failed) records so the registry does not grow unbounded. */
export function reapParkedEngineProcesses(): number {
  let removed = 0;
  for (const [id, rec] of registry) {
    if (TERMINAL_STATES.has(rec.state)) { registry.delete(id); removed += 1; }
  }
  if (removed) notifyProcesses();
  return removed;
}

export interface EngineProcessEvent {
  engine?: string | null;
  phase?: string;
  spec?: EngineProcessSpec;
}

/**
 * Contract bridge to the UI store's runtime phases: an 'executing' phase for a
 * managed engine (one with a registered spec) starts its process; a terminal
 * 'executed'/'failed' phase parks it. This lets one real runtime producer drive
 * both the UI lamp (activeEnginesStore.applyEngineRuntimeEvent) and this real
 * process layer from a single event stream. Phases for engines without a spec are
 * ignored here (bundled in-process engines own no child process).
 */
export async function applyEngineProcessEvent(event: EngineProcessEvent): Promise<EngineProcessSnapshot | ParkResult | null> {
  const id = String(event.engine ?? '').trim();
  if (!id) return null;
  if (event.phase === 'executing') {
    if (!event.spec) return getManagedEngineProcess(id);
    return startEngineProcess(id, event.spec);
  }
  if (event.phase === 'executed' || event.phase === 'failed') {
    return parkEngineProcess(id);
  }
  return getManagedEngineProcess(id);
}
