// ADAPTIVE CADENCE FOR THE INBOUND WATCHERS — the one place a timer is still the event source.
//
// Operator rule: subscribe to events as they happen, never poll. The social/comms inboxes the
// *-inbound-watcher.ts files read (WhatsApp, Instagram, Messenger, LinkedIn, X, TikTok, Telegram,
// Discord, Nextdoor, Yelp, Google Business, plus Gmail and iMessage) expose NO push API to a governed
// login-portal session, so a periodic check is the only way to learn a message arrived. What this
// removes is the BLIND fixed interval:
//   • idle back-off — after IDLE_CHECKS_BEFORE_BACKOFF consecutive checks that ingested nothing, the
//     delay doubles each check up to MAX_WATCH_DELAY_MS (~10 min);
//   • reset — any check that ingests something, or any operator activity (noteOperatorActivity),
//     snaps every watcher back to its base cadence (never faster than it);
//   • memory pressure — while the memory-pressure guardrail is deferring heavy jobs, the Playwright
//     eval is skipped entirely (a DOM scrape on a swapping 8 GB host makes the swap worse) and only
//     the cheap flag is re-read at base cadence.
// A single chained setTimeout, never setInterval: each next check is scheduled from the outcome of
// the last one, so a slow check can never stack a second on top of itself.

import { heavyJobsDeferred } from './memory-pressure-guardrail.js';

export const IDLE_CHECKS_BEFORE_BACKOFF = 3;
export const MAX_WATCH_DELAY_MS = 10 * 60_000;

export interface AdaptiveWatcherOptions {
  name: string;
  baseMs: number;
  /** One check. Returns how many new items it ingested (0 = nothing changed). */
  check: () => Promise<number>;
  maxMs?: number;
  idleChecksBeforeBackoff?: number;
  /** Defaults to the memory-pressure guardrail's heavy-job deferral. */
  underPressure?: () => boolean;
  onError?: (error: unknown) => void;
  /** Injected for tests. */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

export interface AdaptiveWatcherHandle {
  stop(): void;
  /** Reset to base cadence: a backed-off check is pulled back to within baseMs (operator activity). */
  nudge(): void;
  /** The delay the NEXT check was scheduled with (tests / diagnostics). */
  currentDelayMs(): number;
  idleChecks(): number;
  /** Resolves once the in-flight check (if any) settles — tests only. */
  settled(): Promise<void>;
}

const live = new Set<AdaptiveWatcherHandle>();

/** Operator activity (a turn, a portal sign-in): every watcher returns to base cadence. */
export function noteOperatorActivity(): void {
  for (const handle of [...live]) { try { handle.nudge(); } catch { /* one watcher never blocks the rest */ } }
}

export function activeAdaptiveWatcherCount(): number { return live.size; }

export function startAdaptiveWatcher(options: AdaptiveWatcherOptions): AdaptiveWatcherHandle {
  const baseMs = Math.max(1, options.baseMs);
  const maxMs = Math.max(baseMs, options.maxMs ?? MAX_WATCH_DELAY_MS);
  const idleThreshold = Math.max(1, options.idleChecksBeforeBackoff ?? IDLE_CHECKS_BEFORE_BACKOFF);
  const underPressure = options.underPressure ?? (() => heavyJobsDeferred());
  const setTimer = options.setTimer ?? ((fn: () => void, ms: number) => { const t = setTimeout(fn, ms); t.unref?.(); return t; });
  const clearTimer = options.clearTimer ?? ((h: unknown) => clearTimeout(h as NodeJS.Timeout));
  let delay = baseMs;
  let idle = 0;
  let timer: unknown = null;
  let dueAt = 0;
  let stopped = false;
  let inFlight: Promise<void> | null = null;

  const schedule = (ms: number) => {
    if (timer !== null) clearTimer(timer);
    timer = null;
    if (stopped) return;
    dueAt = Date.now() + ms;
    timer = setTimer(() => { timer = null; void tick(); }, ms);
  };

  const tick = (): Promise<void> => {
    if (stopped) return Promise.resolve();
    if (inFlight) return inFlight;
    if (underPressure()) { schedule(baseMs); return Promise.resolve(); } // paused: no scrape under pressure
    inFlight = (async () => {
      try {
        const ingested = await options.check();
        if (ingested > 0) { idle = 0; delay = baseMs; }
        else {
          idle += 1;
          if (idle >= idleThreshold) delay = Math.min(maxMs, delay * 2);
        }
      } catch (error) {
        idle += 1;
        if (idle >= idleThreshold) delay = Math.min(maxMs, delay * 2);
        try { options.onError?.(error); } catch { /* logging only */ }
      } finally {
        inFlight = null;
        schedule(delay);
      }
    })();
    return inFlight;
  };

  const handle: AdaptiveWatcherHandle = {
    stop: () => {
      stopped = true;
      if (timer !== null) clearTimer(timer);
      timer = null;
      live.delete(handle);
    },
    nudge: () => {
      if (stopped) return;
      idle = 0;
      delay = baseMs;
      // Never an immediate scrape: a nudge only pulls a backed-off check back to base cadence, so a
      // burst of activity (or a guest spamming /turn) can never drive checks faster than the original loop.
      if (!inFlight && (timer === null || dueAt - Date.now() > baseMs)) schedule(baseMs);
    },
    currentDelayMs: () => delay,
    idleChecks: () => idle,
    settled: () => inFlight ?? Promise.resolve(),
  };
  live.add(handle);
  void tick(); // the first check runs immediately, exactly as the old armed loops did
  return handle;
}
