// Backend readiness wait for the desktop launch handoff.
//
// A fixed deadline cannot tell a SLOW boot from a HUNG one. On the 8GB M3 under swap the
// packaged backend has needed 133s to listen (2026-09-27: spawned 16:59:34Z, listening
// 17:01:47Z) while the old hard 120s wait declared it dead 13s early — the operator got
// "Could Not Start" over a backend that was about to serve, and voice never armed.
//
// Policy: the base window is unchanged. Past it, keep waiting ONLY while the child is alive
// AND still producing output (a booting backend logs; a hung one goes silent). Fail fast if
// the process exits, after `stallMs` of silence, or at the hard `capMs` ceiling. Before its FIRST
// line the backend is silently importing modules — 118s of the observed 133s boot — so silence
// before any output is allowed `firstOutputMs` instead of `stallMs`.

export const BACKEND_READY_BASE_MS = 120_000;
export const BACKEND_READY_STALL_MS = 120_000;
export const BACKEND_READY_FIRST_OUTPUT_MS = 300_000;
export const BACKEND_READY_CAP_MS = 600_000;

/**
 * @param {object} io
 * @param {() => Promise<{ ok: boolean, value?: unknown, error?: string }>} io.probe  one health probe
 * @param {() => number | null} io.exitCode       child exit code, or null while alive
 * @param {() => number} io.lastOutputAt          epoch ms of the backend's most recent output (0 = none)
 * @param {() => string} [io.recentLogs]           tail of backend output for the error message
 * @param {() => number} [io.now]
 * @param {(ms: number) => Promise<void>} [io.sleep]
 * @param {(event: object) => void} [io.log]
 */
export async function waitForBackendReady(io, {
  baseMs = BACKEND_READY_BASE_MS, stallMs = BACKEND_READY_STALL_MS, firstOutputMs = BACKEND_READY_FIRST_OUTPUT_MS,
  capMs = BACKEND_READY_CAP_MS, pollMs = 500,
} = {}) {
  const now = io.now || Date.now;
  const sleep = io.sleep || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const startedAt = now();
  let lastError = 'Backend not ready yet.';
  let extended = false;
  for (;;) {
    const code = io.exitCode();
    if (code !== null && code !== undefined) {
      throw new Error(`Backend exited early with code ${code}. ${io.recentLogs?.() || ''}`);
    }
    const probe = await io.probe();
    if (probe.ok) {
      if (extended) io.log?.({ event: 'backend_ready_after_extension', elapsedMs: now() - startedAt });
      return probe.value;
    }
    lastError = probe.error || lastError;
    const elapsed = now() - startedAt;
    if (elapsed >= baseMs) {
      const lastOutput = io.lastOutputAt() || 0;
      const spoke = lastOutput >= startedAt; // a prior child's output never counts
      const silentMs = now() - (spoke ? lastOutput : startedAt);
      if (elapsed >= capMs || silentMs >= (spoke ? stallMs : firstOutputMs)) {
        const why = elapsed >= capMs ? `no health after ${Math.round(elapsed / 1000)}s` : `no backend output for ${Math.round(silentMs / 1000)}s`;
        throw new Error(`Timed out waiting for Solomon backend (${why}). ${lastError}`);
      }
      if (!extended) { extended = true; io.log?.({ event: 'backend_ready_wait_extended', elapsedMs: elapsed, silentMs }); }
    }
    await sleep(pollMs);
  }
}
