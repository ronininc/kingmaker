// ADAPTIVE PACER — background work that scales back and up with the Mac, like a download on a metered link.
//
// Operator (2026-10-07): "ghost os shouldnt have a budget. it should work like download speed over a metered
// network autoscaling back to preserve congruent performance on the mac rather than hitting a ceiling".
//
// So a long background job is never refused or failed for being on a busy Mac. It runs at a DUTY CYCLE: in each
// 2 s period its process group runs for duty × 2 s and is paused (SIGSTOP) for the rest, then resumed (SIGCONT).
// The duty follows AIMD, the rule TCP uses to share a link: under congestion it halves, with headroom it grows by
// a tenth, so the job converges on whatever share keeps the Mac responsive and takes all of it when the Mac is
// idle. A paused process holds its memory but stops touching it, so the paging it causes falls with the duty too.
//
// Congestion = memory pressure warning/critical, paging over 8 MB/s, a recorded thermal or performance warning,
// or under 8% CPU idle. The signals come from the memory monitor's own samples (memory-pressure-guardrail.ts,
// every ~3 s), so pacing adds no poll; CPU idle is computed in-process from os.cpus() between those samples.
import { execFile } from 'node:child_process';
import { cpus, platform } from 'node:os';
import { memoryMonitorRunning, onMemorySample, readMemorySample, type MemorySample } from './memory-pressure-guardrail.js';
import { parsePmsetTherm } from './studio-project/host-guard.js';

export const MIN_DUTY = 0.1;
export const DUTY_STEP_UP = 0.1;
export const PACE_PERIOD_MS = 2_000;
const PAGING_CONGESTED_BPS = 8 * 1024 * 1024;
const CPU_IDLE_CONGESTED = 0.08;

export interface PaceSignals {
  pressureLevel: MemorySample['pressureLevel'];
  pagingBytesPerSecond: number | null;
  thermal: 'nominal' | 'hot' | 'unknown';
  /** 0..1, or null when not yet measured. */
  cpuIdle: number | null;
}

export interface PaceDecision { duty: number; congested: boolean; why: string }

/** Pure: one AIMD step. Critical pressure drops straight to the floor; any other congestion halves; headroom adds a tenth. */
export function nextDuty(duty: number, s: PaceSignals): PaceDecision {
  const reasons: string[] = [];
  if (s.pressureLevel === 'critical') reasons.push('memory pressure critical');
  else if (s.pressureLevel === 'warning') reasons.push('memory pressure warning');
  if (s.pagingBytesPerSecond !== null && s.pagingBytesPerSecond > PAGING_CONGESTED_BPS) reasons.push(`paging ${Math.round(s.pagingBytesPerSecond / 1048576)} MB/s`);
  if (s.thermal === 'hot') reasons.push('the Mac is hot');
  if (s.cpuIdle !== null && s.cpuIdle < CPU_IDLE_CONGESTED) reasons.push(`CPU ${Math.round((1 - s.cpuIdle) * 100)}% busy`);
  if (reasons.length) {
    const next = s.pressureLevel === 'critical' ? MIN_DUTY : Math.max(MIN_DUTY, round(duty / 2));
    return { duty: next, congested: true, why: reasons.join(', ') };
  }
  return { duty: Math.min(1, round(duty + DUTY_STEP_UP)), congested: false, why: 'headroom' };
}
const round = (n: number) => Math.round(n * 100) / 100;

/** Pure: where a job starts, from one reading — a busy Mac starts it gently rather than holding it back. */
export function startingDuty(s: PaceSignals): number {
  if (s.pressureLevel === 'critical') return MIN_DUTY;
  const d = nextDuty(1, s);
  return d.congested ? Math.max(0.25, d.duty / 2) : 1;
}

/** CPU idle fraction between two os.cpus() snapshots. */
export function cpuIdleBetween(a: ReturnType<typeof cpus>, b: ReturnType<typeof cpus>): number | null {
  let idle = 0; let total = 0;
  for (let i = 0; i < Math.min(a.length, b.length); i += 1) {
    const ta = a[i].times; const tb = b[i].times;
    const d = (k: keyof typeof ta) => Math.max(0, tb[k] - ta[k]);
    const sum = d('user') + d('nice') + d('sys') + d('idle') + d('irq');
    idle += d('idle'); total += sum;
  }
  return total > 0 ? idle / total : null;
}

function readThermal(): Promise<PaceSignals['thermal']> {
  if (platform() !== 'darwin') return Promise.resolve('unknown');
  return new Promise((resolve) => execFile('/usr/bin/pmset', ['-g', 'therm'], { timeout: 2_000, encoding: 'utf8' }, (e, out) => resolve(e ? 'unknown' : parsePmsetTherm(String(out)).thermal)));
}

/** Where pace signals come from. The live source rides the memory monitor's samples; tests inject their own. */
export interface PaceSignalSource { subscribe(fn: (s: PaceSignals) => void): () => void }

export const LIVE_SIGNAL_SOURCE: PaceSignalSource = {
  subscribe(fn) {
    let last = cpus();
    let thermal: PaceSignals['thermal'] = 'unknown';
    let samples = 0;
    const onSample = (m: MemorySample) => {
      const now = cpus();
      const idle = cpuIdleBetween(last, now);
      last = now;
      // Heat changes slowly: read it every 5th sample (~15 s) while a job is being paced.
      if (samples++ % 5 === 0) void readThermal().then((t) => { thermal = t; });
      fn({ pressureLevel: m.pressureLevel ?? 'unknown', pagingBytesPerSecond: m.swapActivityBytesPerSecond ?? null, thermal, cpuIdle: idle });
    };
    if (memoryMonitorRunning()) return onMemorySample(onSample);
    // No monitor in this process (a test or a stripped runtime): sample on its cadence, only while pacing.
    // Justified, bounded poll: there is no OS event for "memory pressure changed" reachable from Node.
    let busy = false;
    const timer = setInterval(() => {
      if (busy) return; busy = true;
      void readMemorySample({ observeOnly: true }).then(onSample, () => undefined).finally(() => { busy = false; });
    }, 3_000);
    timer.unref();
    return () => clearInterval(timer);
  },
};

export interface PacerReport { duty: number; minDuty: number; pausedMs: number; changes: number; lastWhy: string; /** Why it was paced lowest. */ minWhy: string }

/**
 * Pace one running process group. start() begins the duty cycle; stop() always leaves the group RUNNING
 * (SIGCONT), whatever happened, so a job is never left frozen. onChange reports duty changes (for status).
 */
export function pacerFor(pgid: number, opts: {
  initialDuty?: number;
  source?: PaceSignalSource;
  onChange?: (d: PaceDecision) => void;
  signal?: (pgid: number, sig: NodeJS.Signals) => void;
  periodMs?: number;
} = {}) {
  const send = opts.signal ?? ((id, sig) => { try { process.kill(-id, sig); } catch { /* the group is gone */ } });
  const period = opts.periodMs ?? PACE_PERIOD_MS;
  let duty = Math.min(1, Math.max(MIN_DUTY, opts.initialDuty ?? 1));
  let minDuty = duty; let minWhy = 'start'; let pausedMs = 0; let changes = 0; let lastWhy = 'start';
  let paused = false; let pausedAt = 0; let timer: ReturnType<typeof setTimeout> | null = null; let stopped = false;
  let unsubscribe: (() => void) | null = null;

  const resume = () => { if (paused) { send(pgid, 'SIGCONT'); paused = false; pausedMs += Date.now() - pausedAt; } };
  const pause = () => { if (!paused) { send(pgid, 'SIGSTOP'); paused = true; pausedAt = Date.now(); } };
  const cycle = () => {
    if (stopped) return;
    resume();
    if (duty >= 1) { timer = setTimeout(cycle, period); timer.unref?.(); return; }
    timer = setTimeout(() => {
      if (stopped) return;
      pause();
      timer = setTimeout(cycle, Math.round(period * (1 - duty)));
      timer.unref?.();
    }, Math.max(1, Math.round(period * duty)));
    timer.unref?.();
  };

  return {
    start() {
      unsubscribe = (opts.source ?? LIVE_SIGNAL_SOURCE).subscribe((s) => {
        const d = nextDuty(duty, s);
        if (d.duty !== duty) {
          duty = d.duty; changes += 1; lastWhy = d.why;
          if (duty < minDuty) { minDuty = duty; minWhy = d.why; }
          opts.onChange?.(d);
        }
      });
      cycle();
    },
    stop(): PacerReport {
      stopped = true;
      if (timer) clearTimeout(timer);
      unsubscribe?.();
      resume();
      return { duty, minDuty, pausedMs, changes, lastWhy, minWhy };
    },
    get duty() { return duty; },
    /** Paused time so far, including a pause in progress (a running-time timeout leaves it out). */
    get pausedMs() { return pausedMs + (paused ? Date.now() - pausedAt : 0); },
  };
}
