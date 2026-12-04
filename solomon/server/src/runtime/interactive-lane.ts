// THE INTERACTIVE CONTROL PLANE — voice turns, MCP/connector command execution, and
// live conversation turns. On an 8GB box the reflex lane (wake→VAD→STT→Kokoro, the
// route classifier, the chat model) and the operator's MCP controls are already heavy;
// spinning a render or a codegen build up ALONGSIDE them is what thrashes the machine
// (see the 8GB systems/cost map — memory-bound, one heavy slot). This module is the
// priority signal that lets background heavy work YIELD to that control plane:
//
//   - An interactive op marks itself active for its (short) duration via enterInteractive().
//   - Background/queued heavy work (engine builds, renders dispatched from comms) awaits
//     waitForInteractiveQuiet() BEFORE it claims the one heavy slot, so it fills the gaps
//     between the operator's voice/MCP ops instead of contending with them.
//   - Interactive-SERVED heavy work does NOT yield — it would wait on itself (its own
//     turn holds the lane), which is the deadlock this opt-in design avoids. Only truly
//     background work calls waitForInteractiveQuiet.
//
// A starvation bound (maxHoldMs) guarantees a queued build eventually runs even during a
// long busy stretch — the operator cannot talk forever, and a build parked for minutes
// must still land.

let _active = 0;
type IdleListener = () => void;
const _idleListeners = new Set<IdleListener>();

/** True while any interactive op (voice turn, MCP command, live conversation turn) is in flight. */
export function interactiveBusy(): boolean { return _active > 0; }
/** Current nesting depth — diagnostics only. */
export function interactiveDepth(): number { return _active; }

/** Mark the interactive lane active for the duration of an op. Returns an idempotent
 * release; call it (once) when the op finishes. Nesting is reference-counted, so
 * overlapping voice + MCP ops keep the lane "busy" until the last one exits. */
export function enterInteractive(): () => void {
  _active += 1;
  let released = false;
  return function exitInteractive(): void {
    if (released) return;
    released = true;
    _active = Math.max(0, _active - 1);
    if (_active === 0) {
      // Copy first: a listener that removes itself must not mutate the set mid-iteration.
      for (const cb of [..._idleListeners]) {
        try { cb(); } catch { /* a view of the lane is never allowed to break it */ }
      }
    }
  };
}

/** Run `fn` inside an interactive scope — the lane is busy for its duration, released
 * even if it throws. Use for a voice/conversation turn or an MCP command execution. */
export async function withInteractive<T>(fn: () => Promise<T>): Promise<T> {
  const exit = enterInteractive();
  try { return await fn(); } finally { exit(); }
}

/** Subscribe to the moment the lane goes fully idle (depth returns to 0). Returns an
 * unsubscribe. Used by waitForInteractiveQuiet; exposed for a background drainer too. */
export function onInteractiveIdle(cb: IdleListener): () => void {
  _idleListeners.add(cb);
  return () => { _idleListeners.delete(cb); };
}

/** Injected so the max-hold path is deterministically testable without real timers. */
export interface QuietScheduler {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => { cancel: () => void };
}
const realScheduler: QuietScheduler = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    // Never keep the process alive for a background-yield timer.
    (t as { unref?: () => void }).unref?.();
    return { cancel: () => clearTimeout(t) };
  },
};

export type QuietReason = 'idle' | 'max-hold' | 'aborted';
/** Default starvation bound: a background build parked behind continuous interactive
 * activity for this long runs anyway. Long enough that ordinary short voice/MCP bursts
 * always win; short enough that a queued build is never stuck for an unreasonable time. */
export const DEFAULT_INTERACTIVE_MAX_HOLD_MS = 45_000;

/** Resolve once the interactive lane is quiet, or after maxHoldMs (starvation bound), or
 * immediately if the wait is aborted. Background heavy work awaits this BEFORE claiming
 * the heavy slot. Never throws; the reason says why it proceeded. */
export function waitForInteractiveQuiet(
  opts: { maxHoldMs?: number; signal?: AbortSignal; scheduler?: QuietScheduler } = {},
): Promise<{ waited: number; reason: QuietReason }> {
  const scheduler = opts.scheduler ?? realScheduler;
  const maxHoldMs = opts.maxHoldMs ?? DEFAULT_INTERACTIVE_MAX_HOLD_MS;
  const start = scheduler.now();
  return new Promise((resolve) => {
    if (opts.signal?.aborted) { resolve({ waited: 0, reason: 'aborted' }); return; }
    if (!interactiveBusy()) { resolve({ waited: 0, reason: 'idle' }); return; }
    // maxHoldMs <= 0 means "do not yield" — proceed immediately even while busy.
    if (maxHoldMs <= 0) { resolve({ waited: 0, reason: 'max-hold' }); return; }
    let settled = false;
    let offIdle = (): void => {};
    let timer: { cancel: () => void } = { cancel: () => {} };
    const onAbort = (): void => finish('aborted');
    function finish(reason: QuietReason): void {
      if (settled) return;
      settled = true;
      offIdle();
      timer.cancel();
      opts.signal?.removeEventListener('abort', onAbort);
      resolve({ waited: scheduler.now() - start, reason });
    }
    offIdle = onInteractiveIdle(() => { if (!interactiveBusy()) finish('idle'); });
    timer = scheduler.setTimeout(() => finish('max-hold'), maxHoldMs);
    opts.signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Test-only: reset lane state between cases. */
export function __resetInteractiveLaneForTests(): void { _active = 0; _idleListeners.clear(); }
