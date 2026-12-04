// Fallback transport when the desktop native host is unavailable.
// No window.postMessage listener: Google page text cannot submit bridge commands.
//
// POLL CADENCE (2026-09-28: a fixed 2 s poll was ~3,900 requests in 4 h on a swapping 8 GB Mac).
// A server that holds polls (reply `longPoll: true`) is re-polled right away: it answers only when a job
// exists or ~25 s pass. An older server is polled with an idle backoff (2 s → 10 s, inside its 15 s
// connection window). Failures back off 2 s → 60 s. Nothing polls while this tab is hidden, while no
// account is connected, or while the native host is carrying the bridge.
let stopped = false;
let timer = null;
let polling = false;
let failures = 0;
let idleStreak = 0;
const LONG_POLL_WAIT_MS = 25000;
addEventListener('pagehide', () => { stopped = true; if (timer) clearTimeout(timer); timer = null; });
document.addEventListener('visibilitychange', () => { if (!document.hidden && !stopped && !timer && !polling) schedule(250); });
async function call(path, body, timeoutMs = 5000) {
  const response = await fetch(`/api/google-browser${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
  if (!response.ok) throw new Error('Local Solomon bridge unavailable');
  return response.json();
}
function schedule(ms) {
  if (stopped || document.hidden) return; // resumed by visibilitychange
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => { timer = null; void poll(); }, ms);
}
async function poll() {
  if (polling || stopped || document.hidden) return;
  polling = true;
  let delay = 2000;
  try {
    const { account, nativeStatus } = await chrome.storage.local.get(['account', 'nativeStatus']);
    if (!account) delay = 30000; // nothing connected: look again rarely
    else if (nativeStatus?.connected && Date.now() - nativeStatus.at < 10000) delay = 10000; // the native host has it
    else {
      const reply = await call('/poll', { account, waitMs: LONG_POLL_WAIT_MS }, LONG_POLL_WAIT_MS + 5000);
      failures = 0;
      if (reply.job) {
        idleStreak = 0;
        const pages = await chrome.runtime.sendMessage({ kind: 'google-read', job: reply.job });
        await call(`/result/${encodeURIComponent(reply.job.id)}`, { pages });
        delay = 0;
      } else if (reply.longPoll === true) delay = 250;
      else { idleStreak += 1; delay = Math.min(10000, 2000 * 2 ** Math.max(0, idleStreak - 1)); }
    }
  } catch {
    /* Retry after server restart, extension reload or Google failure. */
    failures += 1;
    delay = Math.min(60000, 2000 * 2 ** Math.max(0, failures - 1));
  } finally { polling = false; }
  schedule(delay);
}
poll();
