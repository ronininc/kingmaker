// IDENTITY LEASE — the desktop half (the server half is server/src/runtime/identity-lease.ts; README Amendment IV).
//
// A CRM Solomon docks into lends him its assistant's name ("Mia") as a lease on the backend
// (POST /api/identity/wake-word). This side makes him actually ANSWER to it: it reads the backend's identity stream
// (GET /api/identity/wake-word/events — events, never polling), and whenever the name he should answer to changes
// it rewrites the wake spotter's keyword file with the same compiler used for the operator's own wake word,
// restarts the spotter if it is running, and reports back what happened (POST /api/identity/wake-word/spotter):
// compiled → loaded once the restarted spotter has loaded the new file, or failed with the reason. A failure ends
// the lease on the backend, so he never keeps listening for the old name while claiming the new one.
//
// The operator's own wake word (userData wake-word.txt) is never written here; the lease is a layer above it. A
// local timer at the lease's expiry reverts him even if the backend went away mid-dock — a deadline, not a poll.
//
// Pure: no Electron, no fs. main.mjs passes in the compile / restart / report / clock it owns.
import { parseSseEvents } from './shell-controls.mjs';

/** The adoption in one identity snapshot, normalised, or null. */
export function leaseFromSnapshot(snapshot) {
  const a = snapshot && typeof snapshot === 'object' ? snapshot.adopted : null;
  if (!a || typeof a !== 'object') return null;
  const name = typeof a.name === 'string' ? a.name.trim() : '';
  const expiresAtMs = Date.parse(String(a.expires_at ?? ''));
  if (!name || !Number.isFinite(expiresAtMs)) return null;
  return { name, phrase: name, source: typeof a.source === 'string' ? a.source : '', expiresAtMs };
}

/** The phrase the spotter should listen for: the lease while it lasts, otherwise the operator's own. */
export function effectiveWakePhrase(lease, ownPhrase, nowMs) {
  if (lease && lease.expiresAtMs > nowMs) return lease.phrase;
  return String(ownPhrase || '').trim() || 'Hey Solomon';
}

/**
 * The lease applier. accept(snapshot) on every identity event; phrase() is what getWakePhrase() returns;
 * modelLoaded() when the wake sidecar emits wake.model_loaded.
 *   compile(phrase)   → { ok, reason?, controls?, omitted? }  — writes the spotter keyword file for that phrase
 *   restartSpotter()  → true when a running spotter was restarted on the new file (false: none running; the next
 *                       arm compiles getWakePhrase() itself)
 *   report(body)      → POST /api/identity/wake-word/spotter (fire and forget)
 */
export function createIdentityLeaseApplier({
  ownPhrase, compile, restartSpotter, report, onChange, initialPhrase = null,
  now = () => Date.now(),
  setTimer = (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimer = (t) => clearTimeout(t),
  log,
} = {}) {
  let lease = null;
  // The phrase the keyword file was last compiled for. Starts at what the spotter already compiles on arm (the
  // operator's own phrase), so the stream's first snapshot without a lease restarts nothing.
  let applied = initialPhrase;
  let awaitingLoad = null; // { name, controls, omitted } — reported 'loaded' on the next wake.model_loaded
  let expiryTimer = null;
  const say = (data) => { try { log?.('[identity]', data); } catch { /* */ } };
  // Reports go out one after another: a 'loaded' must never overtake the 'compiled' it follows and leave the backend
  // showing the older state.
  let reportChain = Promise.resolve();
  const send = (body) => { reportChain = reportChain.then(() => report?.(body)).catch(() => {}); };
  const own = () => { try { return ownPhrase?.() ?? ''; } catch { return ''; } };
  const phrase = () => effectiveWakePhrase(lease, own(), now());
  const nameOf = (p) => (lease && p === lease.phrase ? lease.name : p);

  function reconcile(reason) {
    const target = phrase();
    if (target === applied) return { changed: false, phrase: target };
    let built;
    try { built = compile(target) || { ok: false, reason: 'compile_failed' }; } catch (error) { built = { ok: false, reason: String(error?.message || error).slice(0, 120) }; }
    if (!built.ok) {
      say({ event: 'keyword_compile_failed', phrase: target, reason: built.reason || 'compile_failed', lease: Boolean(lease) });
      send({ name: nameOf(target), state: 'failed', reason: built.reason || 'compile_failed' });
      if (lease && target === lease.phrase) {
        // The spotter cannot hear the lent name: drop it here at once (the backend ends it on our report) and
        // go back to the operator's own name rather than keep listening for one he no longer claims.
        lease = null;
        if (expiryTimer) { clearTimer(expiryTimer); expiryTimer = null; }
        return reconcile('lease_refused');
      }
      return { changed: false, phrase: target, failed: true };
    }
    applied = target;
    const controls = Array.isArray(built.controls) ? built.controls : [];
    const omitted = Array.isArray(built.omitted) ? built.omitted.map((o) => (typeof o === 'string' ? o : `${o.id}:${o.reason}`)) : [];
    let restarted = false;
    try { restarted = Boolean(restartSpotter?.()); } catch { restarted = false; }
    awaitingLoad = restarted ? { name: nameOf(target), controls, omitted } : null;
    say({ event: 'wake_word_applied', phrase: target, reason, restarted, lease: lease ? { name: lease.name, source: lease.source } : null });
    send({ name: nameOf(target), state: 'compiled', controls, omitted });
    try { onChange?.(target, lease); } catch { /* observer only */ }
    return { changed: true, phrase: target, restarted };
  }

  function scheduleExpiry() {
    if (expiryTimer) { clearTimer(expiryTimer); expiryTimer = null; }
    if (!lease) return;
    const held = lease;
    expiryTimer = setTimer(() => {
      expiryTimer = null;
      if (lease !== held) return;
      say({ event: 'lease_expired_locally', name: held.name });
      lease = null;
      reconcile('lease_expired');
    }, Math.max(0, held.expiresAtMs - now()) + 50);
  }

  return {
    /** One identity snapshot from the backend stream (or a GET). */
    accept(snapshot) {
      const next = leaseFromSnapshot(snapshot);
      lease = next && next.expiresAtMs > now() ? next : null;
      scheduleExpiry();
      return reconcile(lease ? 'lease' : 'own');
    },
    /** The operator changed his own wake word in Voice settings. */
    ownChanged() { return reconcile('own_changed'); },
    /** The Voice-settings path compiled and restarted the spotter itself for this phrase. */
    markApplied(p) { applied = p; },
    /** The wake sidecar loaded its keyword file (wake.model_loaded). */
    modelLoaded() {
      if (!awaitingLoad) return;
      const { name, controls, omitted } = awaitingLoad;
      awaitingLoad = null;
      send({ name, state: 'loaded', controls, omitted });
    },
    phrase,
    lease: () => (lease && lease.expiresAtMs > now() ? { ...lease } : null),
    stop() { if (expiryTimer) { clearTimer(expiryTimer); expiryTimer = null; } },
  };
}

/**
 * Read GET /api/identity/wake-word/events: one JSON snapshot per `identity-wake-word` event. Reconnects with backoff
 * while the backend is starting or restarting (a 404 means a backend without the identity routes: retried slowly).
 * Returns { stop }.
 */
export function watchIdentitySnapshots({ url, fetchImpl = globalThis.fetch, headers = {}, onSnapshot, log, backoffMs = [1000, 2000, 5000, 15000, 60000], wait } = {}) {
  let stopped = false;
  let controller = null;
  let attempt = 0;
  const sleep = typeof wait === 'function' ? wait : (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
  const say = (data) => { try { log?.('[identity]', data); } catch { /* */ } };
  const run = async () => {
    while (!stopped) {
      controller = new AbortController();
      try {
        const response = await fetchImpl(url, { headers: { accept: 'text/event-stream', ...headers }, signal: controller.signal });
        if (response.status === 404) { say({ event: 'identity_stream_unavailable' }); await sleep(backoffMs[backoffMs.length - 1]); continue; }
        if (!response.ok || !response.body) { await sleep(backoffMs[Math.min(attempt++, backoffMs.length - 1)]); continue; }
        attempt = 0;
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parsed = parseSseEvents(buffer);
          buffer = parsed.rest;
          for (const frame of parsed.events) {
            if (frame.event !== 'identity-wake-word') continue;
            let snapshot = null;
            try { snapshot = JSON.parse(frame.data); } catch { continue; }
            try { onSnapshot?.(snapshot); } catch { /* a consumer bug never kills the stream */ }
          }
        }
      } catch (error) {
        if (stopped) break;
        say({ event: 'identity_stream_error', reason: String(error?.name || error?.message || error).slice(0, 60) });
      }
      if (!stopped) await sleep(backoffMs[Math.min(attempt++, backoffMs.length - 1)]);
    }
  };
  void run();
  return { stop() { stopped = true; try { controller?.abort(); } catch { /* */ } } };
}
