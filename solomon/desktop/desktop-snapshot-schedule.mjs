// Desktop health-snapshot schedule — when the Electron main process POSTs its voice / permissions /
// foundation snapshot to /api/health/self-assessment.
//
// It used to POST every 45 s, and every POST made the backend build a FULL self-assessment (connectors,
// providers, models, proofs…) whose answer the desktop threw away. Now:
//   - the snapshot is READ locally every SNAPSHOT_CHECK_MS (no network), and POSTed only when it
//     CHANGED (e.g. the mic grant was revoked) or when the HEARTBEAT is due, so the server's per-layer
//     freshness TTL (DESKTOP_SNAPSHOT_TTL_MS in server/src/routes/health.ts, > heartbeat) never lapses
//     while the app is running;
//   - the POST says `report: false`: the server only caches the layers and answers 202 — it never
//     builds a self-assessment nobody reads. That makes a refresh post cheap, so the heartbeat stays well
//     under the server's short (90 s) TTL instead of the TTL being widened to suit a rare heartbeat.
// Pure (no Electron), so the schedule is unit-checked by tests/self-assessment-poll-budget.

/** Local re-read of the snapshot (no network). */
export const SNAPSHOT_CHECK_MS = 30_000;
/** Longest gap between two POSTs of an UNCHANGED snapshot. Must stay below the server's layer TTL. */
export const SNAPSHOT_HEARTBEAT_MS = 60_000;
/** First post after launch. */
export const SNAPSHOT_FIRST_POST_DELAY_MS = 8_000;

/** Stable signature of a snapshot's content (key order independent). */
export function snapshotSignature(snapshot) {
  const canon = (value) => {
    if (Array.isArray(value)) return value.map(canon);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map((k) => [k, canon(value[k])]));
    return value;
  };
  return JSON.stringify(canon(snapshot ?? null));
}

/**
 * Whether to POST now. Posts the first snapshot, any CHANGED snapshot, and an unchanged one only once
 * the heartbeat is due; a failed post (lastPostOk false) is retried on the next check.
 */
export function shouldPostSnapshot({ now, signature, lastSignature, lastPostedAt, lastPostOk = true }) {
  if (lastPostedAt == null || lastSignature == null) return true;
  if (!lastPostOk) return true;
  if (signature !== lastSignature) return true;
  return now - lastPostedAt >= SNAPSHOT_HEARTBEAT_MS;
}

/** The request body the desktop sends: layers only, no report built server-side. */
export function snapshotPostBody(desktop) {
  return { desktop, report: false };
}
