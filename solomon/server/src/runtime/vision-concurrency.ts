// ONE global budget for ALL local vision inference — the dedicated /api/vision-context/analyze route AND the
// conversation turn lane. admitLocalModelLoad only PROBES headroom (it reserves no slot), so without a shared
// counter each entry point sees its own budget and several VLM generations can run at once on the 8 GB host.
// Single process, so a module-level counter IS the semaphore. Per-principal caps stay with each caller.

const GLOBAL_MAX_INFLIGHT = 3; // the documented global ceiling, now actually global across both entry points
let inFlight = 0;

/** Try to take a global vision slot. Returns false when the global ceiling is already reached (shed the load). */
export function acquireVisionSlot(): boolean {
  if (inFlight >= GLOBAL_MAX_INFLIGHT) return false;
  inFlight += 1;
  return true;
}

/** Release a slot taken by acquireVisionSlot(). Never drops below zero. */
export function releaseVisionSlot(): void {
  if (inFlight > 0) inFlight -= 1;
}

/** Current global in-flight count (diagnostics/tests). */
export function visionInFlightCount(): number {
  return inFlight;
}
