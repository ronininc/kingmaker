// TURN PHASE TIMING — where does a turn's wall-clock actually go?
//
// A codegen turn measured ~160s end to end while its snippet lane needed ~50-100s, and nothing in the
// pipeline recorded per-phase time (the runtime trace only covers the last ~1.5s). This is a tiny,
// always-on stopwatch: mark() after each major phase; finish() logs one `turn-timing` line with the
// per-phase milliseconds, so a slow turn explains itself in the server log instead of being guessed at.

import { logger } from '../utils/logging.js';

export interface TurnTimer {
  mark(phase: string): void;
  /** Record a phase that ran CONCURRENTLY with others (its own measured ms; does not advance the clock). */
  record(phase: string, ms: number): void;
  finish(meta?: Record<string, unknown>): Array<{ phase: string; ms: number; parallel?: boolean }>;
}

export function startTurnTimer(label = 'turn'): TurnTimer {
  const t0 = Date.now();
  let last = t0;
  const phases: Array<{ phase: string; ms: number; parallel?: boolean }> = [];
  let done = false;
  return {
    mark(phase) {
      const now = Date.now();
      phases.push({ phase, ms: now - last });
      last = now;
    },
    record(phase, ms) {
      phases.push({ phase, ms: Math.max(0, Math.round(ms)), parallel: true });
    },
    finish(meta = {}) {
      if (done) return phases;
      done = true;
      const totalMs = Date.now() - t0;
      const slowest = [...phases].sort((a, b) => b.ms - a.ms).slice(0, 3).map((p) => `${p.phase}=${p.ms}ms`).join(' ');
      logger.info('turn-timing', `${label} ${totalMs}ms (slowest: ${slowest || 'n/a'})`, { totalMs, phases, ...meta });
      return phases;
    },
  };
}
