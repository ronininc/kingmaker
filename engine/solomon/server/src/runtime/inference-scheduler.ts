// Central inference admission queue — the priority gate in front of the SINGLE local Ollama
// instance (one process at :11434). The box can only run ONE inference at a time without swapping,
// so historically a background job (startup warm-up, a planning classification, a speculative
// preload) that reached Ollama first held the instance while a LIVE voice turn arrived and waited
// behind it — the true voice-lag root. The old mitigation was a blunt per-call timeout on the
// planner (semantic-voice-planner's 4s ceiling) that just gave up rather than reordering.
//
// This module adds ORDERING and removes nothing:
//   • one inference runs at a time (the real hardware constraint, made explicit);
//   • two lanes — 'live' (a live voice turn) and 'background' (warm-up / planning / preload);
//   • a LIVE inference is admitted ahead of ANY queued background inference, even one enqueued
//     earlier. A background inference already RUNNING is never killed (that would waste the work
//     and the tokens already produced); the next slot simply goes to the waiting live turn.
//
// It is a pure scheduler: it never changes what an inference does, only the order slots are
// granted. If nothing is queued it is a no-op — an inference with an idle instance runs immediately.

export type InferenceLane = 'live' | 'background';

/**
 * COORDINATION WITH THE HEAVY SLOT. Every real Ollama call first holds the shared heavy slot
 * (heavy-slot-manager.ts — the one occupant across model loads AND renders) and only THEN reaches this
 * scheduler. Ordering here alone therefore could not help a live voice turn that was stuck in the heavy
 * slot's queue behind background renders. The inference lane is exposed to the slot through this mapping:
 * ollama-local-provider.ts acquires the slot with `lane: heavySlotLaneForInference(priority)`, and the slot
 * grants a LIVE waiter ahead of queued BACKGROUND waiters (with aging, so background is never starved).
 * A running occupant is never preempted — a live turn still waits for an in-flight render to finish.
 */
export function heavySlotLaneForInference(lane: InferenceLane): 'live' | 'background' {
  return lane === 'live' ? 'live' : 'background';
}

interface Waiter {
  lane: InferenceLane;
  /** Monotonic enqueue order, so FIFO holds WITHIN a lane. */
  seq: number;
  grant: () => void;
}

let activeCount = 0;
let seqCounter = 0;
const liveWaiters: Waiter[] = [];
const backgroundWaiters: Waiter[] = [];

/** How many inferences may hold the single instance at once. One is the hardware truth on the
 *  8GB box; kept as a named constant (not a magic 1) so a bigger host could raise it deliberately. */
const MAX_CONCURRENT_INFERENCES = 1;

function nextWaiter(): Waiter | undefined {
  // Live lane always drains first; FIFO within each lane via seq.
  if (liveWaiters.length > 0) return liveWaiters.shift();
  return backgroundWaiters.shift();
}

function pump(): void {
  while (activeCount < MAX_CONCURRENT_INFERENCES) {
    const waiter = nextWaiter();
    if (!waiter) return;
    activeCount += 1;
    waiter.grant();
  }
}

/** Acquire an inference slot on the given lane. Resolves to a release() that MUST be called once
 *  (in a finally) when the inference completes, so the next slot is granted. Idempotent release. */
export function acquireInferenceSlot(lane: InferenceLane): Promise<() => void> {
  return new Promise<() => void>((resolve) => {
    const seq = seqCounter++;
    const grant = (): void => {
      let released = false;
      const release = (): void => {
        if (released) return;
        released = true;
        activeCount -= 1;
        pump();
      };
      resolve(release);
    };
    (lane === 'live' ? liveWaiters : backgroundWaiters).push({ lane, seq, grant });
    pump();
  });
}

/**
 * Run an inference under a scheduled slot. The task keeps the single instance for its whole
 * duration; the slot is released (even on throw) when it settles, so a failing inference can
 * never wedge the queue. Live tasks are admitted ahead of any waiting background task.
 */
export async function runScheduledInference<T>(lane: InferenceLane, task: () => Promise<T>): Promise<T> {
  const release = await acquireInferenceSlot(lane);
  try {
    return await task();
  } finally {
    release();
  }
}

/** Test/introspection: current queue depth and how many slots are held. */
export function inferenceSchedulerState(): { active: number; liveQueued: number; backgroundQueued: number } {
  return { active: activeCount, liveQueued: liveWaiters.length, backgroundQueued: backgroundWaiters.length };
}

/** Test-only reset. Never used by the runtime. */
export function __resetInferenceScheduler(): void {
  activeCount = 0;
  seqCounter = 0;
  liveWaiters.length = 0;
  backgroundWaiters.length = 0;
}
