// PHASE-4 (8GB condensation plan): a repo-wide semaphore so AT MOST ONE automation Chromium is
// launched at a time. A login-portal write and an evidence screenshot can no longer stack (~600MB
// transient -> ~250MB, and 0MB idle — Chromium is dynamic-import()ed per job, never resident, so
// this bounds the *concurrent* footprint, which is the real runtime cost).
//
// Usage: wrap a launch expression — `const b = await launchWithSlot(() => chromium.launch(...))`.
// The slot is released automatically when the returned browser/context emits 'disconnected'/'close',
// or after a safety timeout so a leaked browser can never deadlock the whole automation lane
// (deadlock-avoidance is preferred over a hard guarantee of exactly-one under a genuine leak).
//
// Additive and behaviour-preserving: same launches, same options — only serialized. No feature cut.
//
// SHARED BUDGET (heavy-job-admission.ts): every launch also registers as a 'browser' job in the unified
// admission ledger, so the ~250MB Chromium is COUNTED against the 8GB budget alongside a running render
// or a resident model. When it fits it co-runs (no heavy slot); when it does not, the launch serializes
// behind the heavy slot instead of stacking onto a render. Lock order is always browser lock -> admission,
// the same order admitHeavyJob uses for browser kinds, so the two can never deadlock.

import { requireHeavyJobClearance, HeavyJobDeferredError } from './memory-pressure-guardrail.js';
import { admitHeavyJob, HeavyJobAdmissionRefusedError, type HeavyAdmissionGranted } from './heavy-job-admission.js';
import { HEAVY_JOB_RAM_ESTIMATES_MB } from './heavy-slot-manager.js';

interface Closable {
  on?: (event: string, cb: () => void) => unknown;
}

let active = 0;
const waiters: Array<() => void> = [];
const SAFETY_RELEASE_MS = 10 * 60_000;

/** Count of LIVE/interactive contexts currently exempt from holding the slot (introspection only). */
let liveExempt = 0;

function grantSlot(): () => void {
  active += 1;
  let released = false;
  let timer: ReturnType<typeof setTimeout>;
  const release = (): void => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    active -= 1;
    const next = waiters.shift();
    if (next) next();
  };
  timer = setTimeout(release, SAFETY_RELEASE_MS);
  if (typeof timer.unref === 'function') timer.unref();
  return release;
}

/** Acquire the single browser slot (FIFO). Resolves to a release() that is safe to call once. */
export function acquireBrowserSlot(): Promise<() => void> {
  if (active === 0) return Promise.resolve(grantSlot());
  return new Promise<() => void>((resolve) => waiters.push(() => resolve(grantSlot())));
}

export interface LaunchWithSlotOptions {
  /**
   * EXEMPT-LIVE-CONTEXTS PATH. A login-portal window (or any persistent context deliberately KEPT
   * ALIVE for reuse — the warm keep-alive sessions the comms/portal lanes hold open) is NOT a
   * transient job. Holding the single slot for its whole idle-alive lifetime makes every later
   * governed browser action STALL behind it — up to SAFETY_RELEASE_MS, since a kept-alive context
   * never emits 'close'/'disconnected'. With liveContext:true the slot is acquired only to serialize
   * the heavy LAUNCH spike (still gated by awaitHeavyJobClearance() beforehand), then released the
   * moment the context is live — so a kept-alive interactive context no longer blocks the lane. The
   * context is tracked in a separate exempt registry (activeLiveExemptContexts) purely for
   * introspection; it never re-arbitrates the slot.
   */
  liveContext?: boolean;
  /** Label for the shared admission ledger (diagnostics only). */
  owner?: string;
}

/** Budget lease TTL for a kept-alive interactive context (tracked by its close event; the TTL only
 *  bounds a context whose close never fires). */
const LIVE_CONTEXT_LEASE_MS = 6 * 60 * 60_000;

/**
 * Launch under the single-instance slot; releases the slot when the browser/context closes.
 * With `opts.liveContext`, the slot is freed as soon as the launch settles (the EXEMPT-LIVE-CONTEXTS
 * path) so a kept-alive interactive context does not stall transient governed browser actions.
 */
export async function launchWithSlot<T extends Closable>(launch: () => Promise<T>, opts: LaunchWithSlotOptions = {}): Promise<T> {
  // Anti-swap: a Chromium launch is heavy work. Under REAL memory pressure the guardrail engages a
  // short, bounded deferral so a new browser does not stack onto a thrashing box while the residency
  // release lands. No pressure → this returns immediately, so normal launches are unaffected.
  await requireHeavyJobClearance();
  const slotRelease = await acquireBrowserSlot();
  let admission: HeavyAdmissionGranted | null = null;
  // One release for both the browser lock and the budget lease — idempotent, like the slot's own.
  let releasedAll = false;
  const release = (): void => {
    if (releasedAll) return;
    releasedAll = true;
    admission?.release();
    slotRelease();
  };
  let obj: T;
  try {
    // Pressure may have started while this launch was queued behind another browser.
    await requireHeavyJobClearance();
    // Register in the shared 8GB budget (we already hold the browser lock, so admission must not take it).
    const decision = await admitHeavyJob({
      kind: 'browser',
      estimatedMb: HEAVY_JOB_RAM_ESTIMATES_MB.browser,
      lane: opts.liveContext ? 'live' : 'background',
      owner: opts.owner ?? 'launchWithSlot',
      takeBrowserLock: false,
      // A kept-alive interactive context is tracked by its close event; a transient one by the
      // mutex's own safety timeout — the lease TTL matches so neither can outlive the other.
      maxHoldMs: opts.liveContext ? LIVE_CONTEXT_LEASE_MS : SAFETY_RELEASE_MS,
    });
    if (!decision.admitted) {
      if (decision.state === 'DEFERRED') throw new HeavyJobDeferredError(0);
      throw new HeavyJobAdmissionRefusedError(decision);
    }
    admission = decision;
    obj = await launch();
  } catch (err) {
    release();
    throw err;
  }
  // The launch SPIKE is what needed serializing; the running Chromium's ~250MB stays counted in the
  // budget (the lease) but the heavy slot goes back so a long browser session never blocks renders or
  // model loads that still fit beside it.
  admission?.demoteToCoRun();
  if (opts.liveContext) {
    // The launch spike is over; a kept-alive interactive context must NOT keep occupying the single
    // slot for its whole lifetime. Free the FIFO slot now and account for it in the exempt registry,
    // decrementing on close/disconnected. Transient governed actions then never stall behind it.
    liveExempt += 1;
    // Its ~250MB stays counted in the shared budget until the context closes.
    const liveLease = admission;
    let cleared = false;
    const clearExempt = (): void => {
      if (cleared) return;
      cleared = true;
      liveExempt = Math.max(0, liveExempt - 1);
      liveLease?.release();
    };
    try {
      obj.on?.('disconnected', clearExempt);
      obj.on?.('close', clearExempt);
    } catch {
      // best-effort accounting only — the slot is already freed below regardless
    }
    slotRelease();
    return obj;
  }
  // A Browser emits 'disconnected' on close; a persistent BrowserContext emits 'close'. Attaching
  // both is harmless for whichever the object does not emit, and release() is idempotent.
  try {
    obj.on?.('disconnected', release);
    obj.on?.('close', release);
  } catch {
    release();
  }
  return obj;
}

/** Test/introspection helper: how many slots are currently held (0 or 1). */
export function activeBrowserSlots(): number {
  return active;
}

/** Test/introspection helper: how many LIVE/interactive contexts are currently exempt from the slot. */
export function activeLiveExemptContexts(): number {
  return liveExempt;
}

/** Test-only reset of the slot state. Never called by runtime code. */
export function __resetBrowserSlotForTests(): void {
  active = 0;
  waiters.length = 0;
  liveExempt = 0;
}
