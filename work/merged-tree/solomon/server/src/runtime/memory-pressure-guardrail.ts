// React to OS memory pressure and measured paging, not retained swap occupancy.
// Reclaim once per pressure episode; require consecutive healthy samples before
// reopening admission. Unknown telemetry falls back to available/free memory.

import os from 'node:os';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { releaseOllamaResidency, preloadClassifierModel, pinnedFastTierModels } from './ollama-local-provider.js';
import { DISK_FLOOR_SAMPLE_MS, diskFloorDeferral, sampleDiskFloor, __resetDiskFloor, type DiskFloorDeps } from './disk-floor-guard.js';
import { runtimeSetting } from './runtime-profile.js';

const MiB = 1024 * 1024;

export interface MemorySample {
  /** Live free physical RAM in bytes (os.freemem), sampled now — NOT a cached totalmem figure. */
  freeBytes: number;
  /** Total physical RAM in bytes — reported for disclosure only; never used for predictive sizing. */
  totalBytes: number;
  /** Retained swap occupancy is diagnostic only; it does not establish active paging. */
  swapUsedBytes: number;
  /** Total swap configured, for disclosure. */
  swapTotalBytes: number;
  availableBytes?: number;
  pressureLevel?: 'normal' | 'warning' | 'critical' | 'unknown';
  swapActivityBytesPerSecond?: number | null;
}

export interface PressureThresholds {
  /** Real pressure if live free RAM falls below this absolute floor. Default 640 MiB. */
  minFreeBytes: number;
  /** Legacy configuration retained for compatibility; occupancy no longer drives pressure. */
  maxSwapUsedBytes: number;
  maxSwapActivityBytesPerSecond?: number;
}

export const DEFAULT_THRESHOLDS: PressureThresholds = {
  minFreeBytes: 640 * MiB,
  maxSwapUsedBytes: 256 * MiB,
  maxSwapActivityBytesPerSecond: 8 * MiB,
};

/**
 * Prefer the OS pressure classification over raw free RAM (file cache can make
 * raw free memory small on a healthy host). Paging rate can independently signal
 * contention. Without OS classification, use available memory, then free RAM.
 */
export function isUnderMemoryPressure(sample: MemorySample, thresholds: PressureThresholds = DEFAULT_THRESHOLDS): boolean {
  const activity = sample.swapActivityBytesPerSecond;
  const paging = typeof activity === 'number' && Number.isFinite(activity)
    && activity > (thresholds.maxSwapActivityBytesPerSecond ?? 8 * MiB);
  if (sample.pressureLevel === 'warning' || sample.pressureLevel === 'critical') return true;
  if (sample.pressureLevel === 'normal') return paging;
  return (sample.availableBytes ?? sample.freeBytes) < thresholds.minFreeBytes || paging;
}

/** Stateful only within one monitor, so tests/callers cannot share pressure episodes. */
export function createPressureEpisodeTracker(healthySamplesRequired = 3) {
  let active = false;
  let healthySamples = 0;
  const required = Number.isFinite(healthySamplesRequired) ? Math.max(1, Math.ceil(healthySamplesRequired)) : 3;
  return (pressure: boolean) => {
    const entered = pressure && !active;
    if (pressure) { active = true; healthySamples = 0; }
    else if (active && ++healthySamples >= required) { active = false; healthySamples = 0; }
    return { active, entered };
  };
}

// ── Heavy-job deferral gate ──────────────────────────────────────────────────────────────────────
// Under real pressure the guardrail ENGAGES a short, bounded deferral window. The existing heavy
// lanes (a new automation-browser launch, a heavy render) consult it and briefly wait — giving the
// residency release time to land and the OS time to page back in — instead of stacking more heavy
// work onto a thrashing box. A deadline ends the admission attempt, not the pressure signal:
// callers must report deferred work if clearance has not arrived.

const DEFAULT_DEFERRAL_MS = 5_000;
let _heavyDeferUntil = 0;

/** Engage (or extend) the heavy-job deferral window. */
export function engageHeavyJobDeferral(cooldownMs: number = DEFAULT_DEFERRAL_MS, now: number = Date.now()): void {
  const until = now + Math.max(0, cooldownMs);
  if (until > _heavyDeferUntil) _heavyDeferUntil = until;
}

/** Whether heavy jobs are currently being deferred. */
export function heavyJobsDeferred(now: number = Date.now()): boolean {
  return now < _heavyDeferUntil;
}

/**
 * Background (batch) heavy work waits on more than RAM: on an 8 GB-class machine whose system volume is
 * under the disk floor (disk-floor-guard.ts) swap cannot grow, so batch work is deferred first while the
 * floor is breached. Live / voice paths keep reading heavyJobsDeferred(), which the disk floor never opens.
 */
export function backgroundJobsDeferred(now: number = Date.now()): boolean {
  return heavyJobsDeferred(now) || diskFloorDeferral(now) !== null;
}

/**
 * Bounded wait for the heavy-job deferral window to clear. Returns immediately when no deferral is
 * active (the normal, no-pressure case — so existing heavy lanes are unaffected). Never waits longer
 * than maxWaitMs, so a lane can never be blocked indefinitely.
 */
export async function awaitHeavyJobClearance(maxWaitMs = 8_000, pollMs = 250): Promise<{ waitedMs: number; cleared: boolean }> {
  const started = Date.now();
  while (heavyJobsDeferred() && Date.now() - started < maxWaitMs) {
    await new Promise<void>((r) => setTimeout(r, pollMs));
  }
  return { waitedMs: Date.now() - started, cleared: !heavyJobsDeferred() };
}

export class HeavyJobDeferredError extends Error {
  readonly code = 'MEMORY_PRESSURE_DEFERRED';
  readonly retryable = true;
  constructor(readonly waitedMs: number) {
    super('Heavy work was not started because memory pressure is still active. Retry after pressure clears.');
    this.name = 'HeavyJobDeferredError';
  }
}

/** Require clearance immediately before launch, including after waiting for a worker slot. */
export async function requireHeavyJobClearance(maxWaitMs = 8_000): Promise<void> {
  const result = await awaitHeavyJobClearance(maxWaitMs);
  if (!result.cleared) throw new HeavyJobDeferredError(result.waitedMs);
}

// ── Reaction ───────────────────────────────────────────────────────────────────────────────────
export interface PressureHandlers {
  /** Reclaim path — defaults to a pinned-tier-sparing releaseOllamaResidency(). */
  releaseResidency: () => Promise<unknown>;
  /** Defer path — defaults to engaging the bounded heavy-job deferral gate. */
  deferHeavyJobs: (info: { sample: MemorySample }) => void;
  /**
   * COLD-START RE-WARM. releaseResidency() unloads EVERY resident model, including the pinned
   * always-on fast tier (qwen3:0.6b, ~500MB) the route planner runs on every voice turn. Left
   * alone, that tier then cold-loads (~2.6s) on the NEXT turn's critical path — right after a
   * pressure event, exactly when the operator is most likely mid-conversation — and blows the
   * planner's 8s budget (governed_http:0). So eviction SCHEDULES a background re-warm of the fast
   * tier instead: fire-and-forget, off the critical path, and self-arbitrated through the heavy
   * slot (it yields the instant a live turn arrives). Optional so existing injected handler sets
   * (and tests) stay valid; the default wires it to preloadClassifierModel(). */
  reWarmFastTier?: (info: { sample: MemorySample }) => void;
}

/**
 * The pinned fast/reflex tier this reclaim must never evict. Reclaiming under pressure
 * frees the big resident models but keeps the cheap ~500MB reflex model (qwen3:0.6b)
 * warm — evicting it here would reintroduce the exact ~2.6s cold-reload voice-thrash the
 * launcher pins it to avoid. Resolved live so an operator override is honoured.
 */
export function memoryPressureReclaimKeepModels(env: NodeJS.ProcessEnv = process.env): string[] {
  return pinnedFastTierModels(env);
}

export function defaultPressureHandlers(): PressureHandlers {
  return {
    releaseResidency: () => releaseOllamaResidency(5000, { keepModels: memoryPressureReclaimKeepModels() }).catch(() => undefined),
    deferHeavyJobs: () => engageHeavyJobDeferral(),
    reWarmFastTier: () => {
      // Opt out with SOLOMON_MEMORY_PRESSURE_REWARM=0 (the lean runtime profile's default: the next turn loads
      // what it needs instead of refilling memory that just ran short). Background + fail-soft: preloadClassifierModel
      // is fully bounded, never throws, and arbitrates through the heavy slot, so a live turn always
      // wins the single instance ahead of this re-warm. We do NOT await it — the reaction returns and
      // the re-warm lands off the turn's critical path.
      if (runtimeSetting('SOLOMON_MEMORY_PRESSURE_REWARM') === '0') return;
      void preloadClassifierModel().catch(() => undefined);
    },
  };
}

export interface PressureReaction {
  pressure: boolean;
  released: boolean;
  deferred: boolean;
  /** True when eviction scheduled a background re-warm of the pinned fast tier (item a). */
  reWarmed: boolean;
  sample: MemorySample;
}

/**
 * React to a single sample. Under REAL pressure it fires the reclaim path, engages heavy-job
 * deferral, AND schedules a background re-warm of the pinned fast tier (so the freed classifier
 * does not cold-load on the next turn's critical path); otherwise it is a no-op. Handlers are
 * injectable so the reaction is deterministically testable and so the reclaim/defer/re-warm wiring
 * can be verified without a live Ollama or a thrashing host. The re-warm is SCHEDULED after the
 * release so it re-warms what eviction just freed, and it is fire-and-forget — never awaited on the
 * reaction's path.
 */
export async function reactToMemorySample(
  sample: MemorySample,
  handlers: PressureHandlers = defaultPressureHandlers(),
  thresholds: PressureThresholds = DEFAULT_THRESHOLDS,
): Promise<PressureReaction> {
  if (!isUnderMemoryPressure(sample, thresholds)) {
    return { pressure: false, released: false, deferred: false, reWarmed: false, sample };
  }
  await handlers.releaseResidency();
  handlers.deferHeavyJobs({ sample });
  let reWarmed = false;
  if (handlers.reWarmFastTier) { handlers.reWarmFastTier({ sample }); reWarmed = true; }
  return { pressure: true, released: true, deferred: true, reWarmed, sample };
}

// ── Live sampling ────────────────────────────────────────────────────────────────────────────────
/** Live swap-in-use bytes, best-effort per platform. Returns { used, total } or zeros if unreadable. */
export async function readSwapUsage(): Promise<{ swapUsedBytes: number; swapTotalBytes: number }> {
  try {
    if (process.platform === 'linux') {
      const meminfo = readFileSync('/proc/meminfo', 'utf8');
      const totalKb = Number(/SwapTotal:\s+(\d+)\s*kB/.exec(meminfo)?.[1] ?? 0);
      const freeKb = Number(/SwapFree:\s+(\d+)\s*kB/.exec(meminfo)?.[1] ?? 0);
      const total = totalKb * 1024;
      return { swapUsedBytes: Math.max(0, total - freeKb * 1024), swapTotalBytes: total };
    }
    if (process.platform === 'darwin') {
      // sysctl vm.swapusage → "total = 2048.00M  used = 512.25M  free = 1535.75M ..."
      const out: string = await new Promise((resolve) => {
        execFile('/usr/sbin/sysctl', ['-n', 'vm.swapusage'], { timeout: 1500 }, (err, stdout) => resolve(err ? '' : String(stdout)));
      });
      const toBytes = (m: RegExpExecArray | null): number => {
        if (!m) return 0;
        const n = Number(m[1]);
        const unit = (m[2] || 'M').toUpperCase();
        return Math.round(n * (unit === 'G' ? 1024 * MiB : unit === 'K' ? 1024 : MiB));
      };
      const total = toBytes(/total\s*=\s*([\d.]+)([KMG])/i.exec(out));
      const used = toBytes(/used\s*=\s*([\d.]+)([KMG])/i.exec(out));
      return { swapUsedBytes: used, swapTotalBytes: total };
    }
  } catch { /* best-effort — RAM floor still covers the leading pressure signal */ }
  return { swapUsedBytes: 0, swapTotalBytes: 0 };
}

export function parseDarwinPressureLevel(value: string): MemorySample['pressureLevel'] {
  // sysctl exports NOTE_MEMORYSTATUS flags, not the internal kVMPressure enum.
  // https://github.com/apple-oss-distributions/xnu/blob/main/bsd/kern/kern_memorystatus_notify.c
  const flag = value.trim();
  return flag === '1' ? 'normal' : flag === '2' ? 'warning' : flag === '4' ? 'critical' : 'unknown';
}

export function parseDarwinSwapCounters(text: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const ins = /Swapins:\s+(\d+)/.exec(text);
  const outs = /Swapouts:\s+(\d+)/.exec(text);
  if (!Number.isFinite(pageSize) || pageSize <= 0 || !ins || !outs) return null;
  return (Number(ins[1]) + Number(outs[1])) * pageSize;
}

/**
 * Page-cache-aware available memory from the SAME vm_stat output the sampler already reads (no new
 * probe): free + inactive pages, the psutil `virtual_memory().available` formula for macOS. vm_stat's
 * "Pages free" already excludes speculative pages. Raw os.freemem() on macOS is only the free list, which
 * a healthy box keeps tiny because the file cache holds the rest — so a headroom check must read this,
 * not freemem. Null when the page size or either counter is missing.
 */
export function parseDarwinAvailableBytes(text: string): number | null {
  const pageSize = Number(/page size of (\d+) bytes/.exec(text)?.[1]);
  const free = /Pages free:\s+(\d+)/.exec(text);
  const inactive = /Pages inactive:\s+(\d+)/.exec(text);
  if (!Number.isFinite(pageSize) || pageSize <= 0 || !free || !inactive) return null;
  return (Number(free[1]) + Number(inactive[1])) * pageSize;
}

const boundedRead = (file: string, args: string[]) => new Promise<string>((resolve) => {
  execFile(file, args, { timeout: 1500, maxBuffer: 128 * 1024 }, (err, stdout) => resolve(err ? '' : String(stdout)));
});
let previousPaging: { bytes: number; time: number } | null = null;

// ── One available-RAM reading on demand (heavy-job admission) ────────────────────────────────────────
/** How long one vm_stat reading stands in for "now". Read on demand, never on a timer. */
export const DARWIN_AVAILABLE_TTL_MS = 2_000;
let _darwinAvailable: { bytes: number | null; at: number } | null = null;
let _darwinAvailableRead: Promise<number | null> | null = null;
const LIVE_VM_STAT = (): Promise<string> => boundedRead('/usr/bin/vm_stat', []);
let _vmStatSource: () => Promise<string> = LIVE_VM_STAT;

function rememberDarwinAvailable(vmStatText: string): number | null {
  const parsed = parseDarwinAvailableBytes(vmStatText);
  const bytes = parsed === null ? null : Math.min(parsed, os.totalmem());
  _darwinAvailable = { bytes, at: Date.now() };
  return bytes;
}

/**
 * macOS available bytes for a caller that needs one reading now (heavy-job admission), not a full
 * sample: parseDarwinAvailableBytes over one vm_stat run (1.5s timeout), capped at physical RAM. A
 * reading is reused for DARWIN_AVAILABLE_TTL_MS, concurrent callers share one vm_stat run, and the
 * monitor's own samples refresh the same reading. Null when vm_stat is unreadable.
 */
export function readDarwinAvailableBytes(now: number = Date.now()): Promise<number | null> {
  if (_darwinAvailable && now - _darwinAvailable.at < DARWIN_AVAILABLE_TTL_MS) return Promise.resolve(_darwinAvailable.bytes);
  _darwinAvailableRead ??= _vmStatSource()
    .then(rememberDarwinAvailable, () => null)
    .finally(() => { _darwinAvailableRead = null; });
  return _darwinAvailableRead;
}

/** TEST ONLY: feed vm_stat text (real captured output) instead of running /usr/bin/vm_stat. Null restores
 *  the live binary. Either way the cached reading is dropped. */
export function __setVmStatSourceForTests(source: (() => Promise<string>) | null): void {
  _vmStatSource = source ?? LIVE_VM_STAT;
  _darwinAvailable = null;
  _darwinAvailableRead = null;
}

export function pagingRate(previous: { bytes: number; time: number } | null, current: { bytes: number; time: number }): number | null {
  if (!previous || current.time <= previous.time || current.time - previous.time > 60_000 || current.bytes < previous.bytes) return null;
  return (current.bytes - previous.bytes) * 1000 / (current.time - previous.time);
}

/** Shortest baseline an observe-only read will turn into a paging rate: a rate over a few ms is noise. */
export const OBSERVE_ONLY_MIN_PAGING_WINDOW_MS = 1000;

/**
 * Read-only host telemetry; never triggers a memory-pressure event or purges caches.
 * `observeOnly` (a one-off reader such as the 8 GB floor-model guard) measures paging against the
 * monitor's last baseline WITHOUT moving it, so an extra read never shortens or skews the monitor's own
 * paging window; its rate is null unless that baseline is at least OBSERVE_ONLY_MIN_PAGING_WINDOW_MS old.
 */
export async function readMemorySample(opts: { observeOnly?: boolean } = {}): Promise<MemorySample> {
  const swap = await readSwapUsage();
  let pressureLevel: MemorySample['pressureLevel'] = 'unknown';
  let availableBytes: number | undefined;
  let pagingBytes: number | null = null;
  if (process.platform === 'darwin') {
    const [pressure, vm] = await Promise.all([
      boundedRead('/usr/sbin/sysctl', ['-n', 'kern.memorystatus_vm_pressure_level']),
      boundedRead('/usr/bin/vm_stat', []),
    ]);
    pressureLevel = parseDarwinPressureLevel(pressure);
    pagingBytes = parseDarwinSwapCounters(vm);
    availableBytes = rememberDarwinAvailable(vm) ?? undefined;
  } else if (process.platform === 'linux') {
    try {
      const meminfo = readFileSync('/proc/meminfo', 'utf8');
      const available = /MemAvailable:\s+(\d+)\s*kB/.exec(meminfo);
      if (available) availableBytes = Number(available[1]) * 1024;
      const vm = readFileSync('/proc/vmstat', 'utf8');
      const ins = /^pswpin\s+(\d+)$/m.exec(vm), outs = /^pswpout\s+(\d+)$/m.exec(vm);
      const pageSize = Number((await boundedRead('getconf', ['PAGESIZE'])).trim());
      if (ins && outs && Number.isFinite(pageSize) && pageSize > 0) pagingBytes = (Number(ins[1]) + Number(outs[1])) * pageSize;
    } catch { /* available/free memory fallback */ }
  }
  const current = pagingBytes === null ? null : { bytes: pagingBytes, time: performance.now() };
  const baselineOldEnough = !opts.observeOnly || (previousPaging !== null && current !== null
    && current.time - previousPaging.time >= OBSERVE_ONLY_MIN_PAGING_WINDOW_MS);
  const swapActivityBytesPerSecond = current && baselineOldEnough ? pagingRate(previousPaging, current) : null;
  if (!opts.observeOnly) previousPaging = current;
  return {
    freeBytes: os.freemem(),
    totalBytes: os.totalmem(),
    swapUsedBytes: swap.swapUsedBytes,
    swapTotalBytes: swap.swapTotalBytes,
    availableBytes, pressureLevel, swapActivityBytesPerSecond,
  };
}

// ── Monitor ──────────────────────────────────────────────────────────────────────────────────────
let _monitorTimer: ReturnType<typeof setInterval> | null = null;

/**
 * Start the reactive monitor: sample live memory every sampleMs and react under real pressure only.
 * Fire-and-forget, fully bounded, and self-guarded against overlapping samples. The timer is unref'd
 * so it never keeps the process alive. Returns a stop() function. Idempotent (a second call is a no-op
 * until stop() is called).
 */
export function startMemoryPressureMonitor(opts: {
  sampleMs?: number;
  thresholds?: PressureThresholds;
  handlers?: PressureHandlers;
  /** Disk-floor input (disk-floor-guard.ts): injected readers, or false to leave the disk unread. */
  diskFloor?: DiskFloorDeps | false;
} = {}): () => void {
  if (_monitorTimer) return stopMemoryPressureMonitor;
  const sampleMs = Math.max(1000, opts.sampleMs ?? 3000);
  const thresholds = opts.thresholds ?? DEFAULT_THRESHOLDS;
  const handlers = opts.handlers ?? defaultPressureHandlers();
  const episode = createPressureEpisodeTracker();
  // Free disk is read at start and then once a minute (one statfs, synchronous and cheap).
  const diskDeps = opts.diskFloor === false ? null : opts.diskFloor ?? {};
  let diskSampledAt = Number.NEGATIVE_INFINITY;
  const sampleDisk = (): void => {
    if (!diskDeps || Date.now() - diskSampledAt < DISK_FLOOR_SAMPLE_MS) return;
    diskSampledAt = Date.now();
    try { sampleDiskFloor(diskDeps); } catch { /* a disk read never crashes the runtime */ }
  };
  sampleDisk();
  let sampling = false;
  _monitorTimer = setInterval(async () => {
    if (sampling) return; // never let a slow sample overlap the next tick
    sampling = true;
    try {
      sampleDisk();
      const sample = await readMemorySample();
      // A stopped/replaced monitor cannot mutate runtime state after its async read.
      if (_monitorTimer !== timer) return;
      for (const fn of [...sampleListeners]) { try { fn(sample); } catch { /* a listener never breaks the monitor */ } }
      const state = episode(isUnderMemoryPressure(sample, thresholds));
      if (state.active) handlers.deferHeavyJobs({ sample });
      if (state.entered) await reactToMemorySample(sample, handlers, thresholds);
    } catch { /* a sampling error must never crash the runtime */ }
    finally { sampling = false; }
  }, sampleMs);
  const timer = _monitorTimer;
  if (typeof _monitorTimer.unref === 'function') _monitorTimer.unref();
  return stopMemoryPressureMonitor;
}

const sampleListeners = new Set<(sample: MemorySample) => void>();
/**
 * Every live sample the monitor takes (about every 3 s). For a pacer that scales work back and up with the
 * Mac's pressure, the way a download adapts to a metered link, without a poll of its own. A listener never
 * breaks the monitor.
 */
export function onMemorySample(fn: (sample: MemorySample) => void): () => void {
  sampleListeners.add(fn);
  return () => { sampleListeners.delete(fn); };
}
export function memoryMonitorRunning(): boolean { return _monitorTimer !== null; }

export function stopMemoryPressureMonitor(): void {
  if (_monitorTimer) { clearInterval(_monitorTimer); _monitorTimer = null; }
  previousPaging = null;
}

/** Test-only reset of the deferral gate. Never used by the runtime. */
export function __resetMemoryPressureGuardrail(): void {
  _heavyDeferUntil = 0;
  stopMemoryPressureMonitor();
  __setVmStatSourceForTests(null);
  __resetDiskFloor();
}
