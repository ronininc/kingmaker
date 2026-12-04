import { runAlignmentContrast, configuredContrastModel } from './alignment-contrast-lane.js';
import { buildAlignmentMarkerRecord, recordAlignmentMarker } from './alignment-marker-log.js';
import { interactiveBusy, onInteractiveIdle } from './interactive-lane.js';
import { backgroundJobsDeferred } from './memory-pressure-guardrail.js';
import { logger } from '../utils/logging.js';

// ── RUNNING THE CONTRAST WHEN THE BOX CAN ACTUALLY DO IT ─────────────────────────
//
// Inline, this lane could almost never finish. ollama-local-provider clamps every request to
// 9s while heavyJobsDeferred() is true, and on an 8 GB box with the primary model resident that
// is the NORMAL state during a turn — so a cold contrast model needing 22-27s was guaranteed to
// come back empty. The inline path now skips honestly rather than burning 13 seconds to discover
// that, which is correct and also means no markers ever get written.
//
// The work itself is not urgent, which is the whole opening: a contrast marker is for REVIEW.
// Nobody is waiting on it. So the turn enqueues and returns, and the queue drains when the
// interactive lane goes quiet and memory pressure has cleared — the same yield-to-interactive
// shape background production builds already use (interactive-lane.ts), rather than a second,
// competing notion of "idle".
//
// Four properties that keep a background queue from becoming its own problem:
//
//   IT YIELDS. Nothing is dispatched while a live turn is in flight, and a drain in progress
//   stops between jobs the moment the lane goes busy again. The operator's turn always wins.
//
//   IT IS BOUNDED. A capped queue that drops the OLDEST entry, because if the operator has
//   asked twelve things since, the twelve-turns-ago contrast is the least interesting one to
//   still be holding. An unbounded queue on this box is just a slower memory leak.
//
//   IT NEVER OVERLAPS. One contrast at a time, ever. Two 1.9 GB model runs at once is the exact
//   thrash the heavy-slot machinery exists to prevent.
//
//   IT FORGETS FAILURES. A job that fails is dropped, not retried. The pressure that made it
//   fail is usually still there, and a retry loop against a clamped timeout would spend the box
//   on work that cannot succeed.

export interface ContrastJob {
  conversationId: string;
  question: string;
  primaryAnswer: string;
  queuedAt: number;
}

export const CONTRAST_QUEUE_MAX = 12;
// A drain that stops for pressure or a live turn must come BACK. The idle event fires once per
// busy->idle transition, so without a retry a job deferred at that instant waits for the next
// turn that may never come — the queue simply went quiet holding work. Observed exactly that:
// turn returned in 796ms, queue armed, and 75 seconds of silence produced no marker.
export const CONTRAST_RETRY_MS = 30_000;

const queue: ContrastJob[] = [];
let draining = false;
let unsubscribe: (() => void) | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

export interface ContrastQueueDeps {
  busy?: () => boolean;
  underPressure?: () => boolean;
  run?: typeof runAlignmentContrast;
  record?: typeof recordAlignmentMarker;
  now?: () => number;
  /** Retry delay after a deferred drain; injected so tests need no real timers. */
  retryMs?: number;
}

/** Queue a conclusion for contrast. Returns false when there is nothing to queue. */
export function enqueueContrast(
  input: { conversationId: string; question: string; primaryAnswer: string },
  deps: ContrastQueueDeps = {},
): boolean {
  const question = String(input.question ?? '').trim();
  const primaryAnswer = String(input.primaryAnswer ?? '').trim();
  if (!question || !primaryAnswer) return false;
  // Queuing work for a disarmed lane would accumulate jobs that can never run.
  if (!configuredContrastModel()) return false;

  queue.push({
    conversationId: String(input.conversationId ?? ''),
    question, primaryAnswer,
    queuedAt: (deps.now ?? Date.now)(),
  });
  // Drop the OLDEST: the stalest question is the least worth a model run.
  while (queue.length > CONTRAST_QUEUE_MAX) queue.shift();
  return true;
}

export function contrastQueueDepth(): number { return queue.length; }
export function __resetContrastQueue(): void {
  queue.length = 0; draining = false;
  unsubscribe?.(); unsubscribe = null;
  if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
}

/** Come back later when work was left behind. One pending timer at a time, and never a reason
 *  for the process to stay alive — an unref'd timer lets the runtime exit normally. */
function scheduleRetry(deps: ContrastQueueDeps, delayMs: number, evenWhenEmpty = false): void {
  if (retryTimer) return;
  if (!queue.length && !evenWhenEmpty) return;
  retryTimer = setTimeout(() => { retryTimer = null; void drainContrastQueue(deps); }, delayMs);
  (retryTimer as { unref?: () => void }).unref?.();
}

export interface DrainOutcome {
  ran: number;
  compared: number;
  recorded: number;
  /** Why the drain stopped, so a quiet queue is never a mystery. */
  stoppedBecause: 'empty' | 'interactive-busy' | 'memory-pressure' | 'already-draining' | 'disarmed';
}

/**
 * Work the queue while the box is quiet. Re-checks the conditions BEFORE EVERY job, not once at
 * the start: a drain that began while idle must stop the moment the operator speaks again.
 */
export async function drainContrastQueue(deps: ContrastQueueDeps = {}): Promise<DrainOutcome> {
  const busy = deps.busy ?? interactiveBusy;
  // Batch work: memory pressure OR a breached disk floor (swap cannot grow) holds the drain.
  const pressure = deps.underPressure ?? backgroundJobsDeferred;
  const run = deps.run ?? runAlignmentContrast;
  const record = deps.record ?? recordAlignmentMarker;
  const outcome: DrainOutcome = { ran: 0, compared: 0, recorded: 0, stoppedBecause: 'empty' };

  if (draining) return { ...outcome, stoppedBecause: 'already-draining' };
  if (!configuredContrastModel()) return { ...outcome, stoppedBecause: 'disarmed' };
  draining = true;
  try {
    while (queue.length) {
      if (busy()) { outcome.stoppedBecause = 'interactive-busy'; break; }
      if (pressure()) { outcome.stoppedBecause = 'memory-pressure'; break; }
      const job = queue.shift();
      if (!job) break;
      outcome.ran++;
      try {
        const result = await run({ question: job.question, primaryAnswer: job.primaryAnswer });
        if (result.status === 'COMPARED' && result.reading) {
          outcome.compared++;
          if (record(buildAlignmentMarkerRecord({
            conversationId: job.conversationId, question: job.question,
            model: result.model ?? '', reading: result.reading,
          }))) outcome.recorded++;
        }
      } catch { /* a failed job is dropped, never retried — see the header */ }
    }
  } finally { draining = false; }
  // Work left behind is work to come back for. A job is only dropped when it FAILS; one deferred
  // by pressure or a live turn is still owed a run.
  if (queue.length && (outcome.stoppedBecause === 'memory-pressure' || outcome.stoppedBecause === 'interactive-busy')) {
    scheduleRetry(deps, deps.retryMs ?? CONTRAST_RETRY_MS);
  }
  // A background queue that silently does nothing is indistinguishable from one that is broken —
  // which cost two live runs to work out. Any drain that had work says what became of it.
  if (outcome.ran || queue.length) {
    logger.info('alignment-contrast', 'contrast drain', {
      ran: outcome.ran, compared: outcome.compared, recorded: outcome.recorded,
      stoppedBecause: outcome.stoppedBecause, queued: queue.length,
    });
  }
  return outcome;
}

/**
 * Drain whenever the interactive lane goes quiet. Idempotent: calling twice does not subscribe
 * twice, because a second listener would mean two drains racing for the same single-run guard.
 */
export function startContrastQueueDrain(deps: ContrastQueueDeps = {}): () => void {
  if (unsubscribe) return unsubscribe;
  unsubscribe = onInteractiveIdle(() => { void drainContrastQueue(deps); });
  // Also tick from the moment it is armed, even with an empty queue: idle transitions alone are
  // not enough (the box can be quiet AND under pressure), and the first enqueue must not have to
  // wait for an idle event that already happened.
  const tick = (): void => {
    void drainContrastQueue(deps).finally(() => {
      retryTimer = setTimeout(tick, deps.retryMs ?? CONTRAST_RETRY_MS);
      (retryTimer as { unref?: () => void }).unref?.();
    });
  };
  retryTimer = setTimeout(tick, deps.retryMs ?? CONTRAST_RETRY_MS);
  (retryTimer as { unref?: () => void }).unref?.();
  return unsubscribe;
}
