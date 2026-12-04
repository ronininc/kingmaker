// Supervised speaker-embedding lane for the owner gate.
//
// The old wiring captured the sidecar bridge ONCE at voice arm (main.mjs) and nulled it on exit with
// no restart, so after one crash every later turn silently had no voiceprint. This supervisor:
//   * resolves the bridge LAZILY per call through the injected createSpeakerBridge() (nothing is
//     spawned until the first identify()/warm());
//   * restarts it after a CRASH with backoff, at most 5 consecutive times, then reports `failed`
//     honestly (a bridge that stayed up 5 minutes resets the count; a deliberate stop by its owner —
//     bridge.dispose() before the exit, e.g. main disarming voice — is not a crash and is not counted);
//   * bounds every identify() with a per-call timeout (SOLOMON_OWNER_EMBED_TIMEOUT_MS, default
//     4000 ms — CAM++ measured ~3.5 s on the 8 GB M3) and resolves null on timeout or error;
//   * warm() does a dummy embed so the first real utterance does not pay the model load;
//   * reports the loaded model's IDENTITY — the id label plus the sha256 of the model file the sidecar
//     loaded — through onModelIdentity() BEFORE handing back the first embedding it produced, so the
//     owner print can be checked against the embedding space it was enrolled in (install.mjs);
//   * reports every change of its own state (ready / restarting / failed / idle / stopped /
//     unavailable) through onStateChange() — an empty notice, so the owner-voice status can be pushed
//     to the windows watching it instead of read on a timer.
//
// A null embedding is not "fail open": the owner gate turns it into `embedding_unavailable`, the
// turn continues as unverified conversation only, and nothing can be committed by that voice.
//
// `createSpeakerBridge()` may return a bridge, `{ ok, bridge }`, null, or a promise of any of those.
// A bridge is the object speaker-sidecar-bridge.mjs attachSpeakerSidecar() returns:
//   { identify({ captured, utteranceId, timeoutMs }), whenReady?(), onExit?(cb), alive?, dispose?(),
//     modelId?, checksum? }

export const OWNER_EMBED_TIMEOUT_MS_DEFAULT = 4000;
export const SPEAKER_MAX_RESTARTS = 5;
const BACKOFF_MS = [250, 500, 1000, 2000, 4000];

export function resolveEmbedTimeoutMs(env = process.env) {
  const n = Number(env?.SOLOMON_OWNER_EMBED_TIMEOUT_MS);
  return Number.isFinite(n) && n > 0 ? n : OWNER_EMBED_TIMEOUT_MS_DEFAULT;
}

function asBridge(r) {
  if (r && typeof r.identify === 'function') return r;
  if (r && r.bridge && typeof r.bridge.identify === 'function') return r.bridge;
  return null;
}

/** The loaded model's identity from a bridge: its label and the model file's sha256, or null if unknown. */
export function bridgeModelIdentity(b) {
  let label = null; let checksum = null;
  try { label = typeof b?.modelId === 'string' && b.modelId ? b.modelId : null; } catch { label = null; }
  try { checksum = typeof b?.checksum === 'string' && /^[0-9a-f]{64}$/i.test(b.checksum) ? b.checksum.toLowerCase() : null; } catch { checksum = null; }
  return checksum ? { label, checksum } : null;
}

function validEmbedding(v) {
  return Array.isArray(v) && v.length >= 2 && v.every((x) => typeof x === 'number' && Number.isFinite(x));
}

/** One second of low-amplitude deterministic noise at 16 kHz, as 30 ms frames (not silence: CAM++ rejects empty speech). */
export function dummyWarmPcm() {
  const frames = [];
  let seed = 1;
  for (let f = 0; f < 34; f += 1) {
    const frame = new Float32Array(480);
    for (let i = 0; i < frame.length; i += 1) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; frame[i] = ((seed / 0x7fffffff) - 0.5) * 0.02; }
    frames.push(frame);
  }
  return frames;
}

/**
 * @param {{ createSpeakerBridge: () => any, log?: Function, env?: object, maxRestarts?: number,
 *           backoffMs?: number[], timers?: { setTimeout: Function, clearTimeout: Function },
 *           onModelIdentity?: (identity: { label: string|null, checksum: string }) => void,
 *           onStateChange?: () => void }} opts
 */
export function createSpeakerSupervisor({ createSpeakerBridge, log = () => {}, env = process.env, maxRestarts = SPEAKER_MAX_RESTARTS, backoffMs = BACKOFF_MS, timers = { setTimeout, clearTimeout }, now = Date.now, healthyResetMs = 5 * 60 * 1000, onModelIdentity, onStateChange } = {}) {
  let bridge = null;
  let bridgeAcquiredAt = 0;
  let starts = 0;          // successful bridge acquisitions
  let restarts = 0;        // CONSECUTIVE crash restarts (reset by a healthy run)
  let nextIsRestart = false;
  let restartTimer = null;
  let stopped = false;
  let state = 'idle';      // idle | ready | restarting | failed | stopped | unavailable
  let creating = null;     // in-flight createSpeakerBridge() promise
  let seq = 0;
  let reportedChecksum = null; // the model-file digest last reported through onModelIdentity
  let reportedState = 'idle|false|0'; // the state last reported through onStateChange

  /** Report a change of state (crash, restart, give-up, stop). Repeats of the same state are not reported. */
  function noteStateChange() {
    const next = `${state}|${!!bridge && bridge.alive !== false}|${restarts}`;
    if (next === reportedState) return;
    reportedState = next;
    try { onStateChange?.(); } catch { /* presentation only: a listener error never breaks the lane */ }
  }

  /** Report a (changed) model identity. Runs before the embedding that revealed it is returned. */
  function noteModelIdentity(b) {
    const identity = bridgeModelIdentity(b);
    if (!identity || identity.checksum === reportedChecksum) return;
    reportedChecksum = identity.checksum;
    safeLog('model_identity', { label: identity.label, checksum: `${identity.checksum.slice(0, 12)}…` });
    try { onModelIdentity?.(identity); } catch { /* the owner store decides; a listener error never breaks the lane */ }
  }

  const safeLog = (event, detail) => { try { log('[owner-voice:speaker]', { event, ...(detail || {}) }); } catch { /* */ } };

  function onBridgeExit(exited) {
    if (bridge !== exited) return;
    bridge = null;
    if (stopped) return;
    if (exited && exited.disposed === true) {
      // Its owner stopped it on purpose (voice disarmed). Not a crash: the next call starts fresh.
      state = 'idle';
      safeLog('bridge_stopped_by_owner', {});
      noteStateChange();
      return;
    }
    if (now() - bridgeAcquiredAt >= healthyResetMs) restarts = 0; // it ran healthily; a new crash starts a new count
    if (restarts >= maxRestarts) { state = 'failed'; safeLog('restart_exhausted', { restarts }); noteStateChange(); return; }
    nextIsRestart = true;
    state = 'restarting';
    const delay = backoffMs[Math.min(restarts, backoffMs.length - 1)] ?? 1000;
    safeLog('restart_scheduled', { delayMs: delay, restarts });
    if (restartTimer) timers.clearTimeout(restartTimer);
    restartTimer = timers.setTimeout(() => { restartTimer = null; void acquire(); }, delay);
    noteStateChange();
  }

  async function acquire() {
    if (stopped) return null;
    if (bridge && bridge.alive !== false) return bridge;
    if (bridge && bridge.alive === false) { const dead = bridge; onBridgeExit(dead); }
    if (creating) return creating;
    if (state === 'failed') return null;
    if (typeof createSpeakerBridge !== 'function') { state = 'unavailable'; noteStateChange(); return null; }
    creating = (async () => {
      let b = null;
      try { b = asBridge(await createSpeakerBridge()); } catch { b = null; }
      if (!b || stopped) {
        if (b && stopped) { try { b.dispose?.(); } catch { /* */ } }
        if (!stopped) { state = nextIsRestart ? 'restarting' : 'unavailable'; noteStateChange(); }
        return null;
      }
      if (nextIsRestart) { restarts += 1; nextIsRestart = false; }
      starts += 1;
      bridge = b;
      bridgeAcquiredAt = now();
      state = 'ready';
      if (restartTimer) { timers.clearTimeout(restartTimer); restartTimer = null; }
      try { b.onExit?.(() => onBridgeExit(b)); } catch { /* bridge without exit notification */ }
      safeLog('bridge_acquired', { starts, restarts });
      noteStateChange();
      return b;
    })().finally(() => { creating = null; });
    return creating;
  }

  function withTimeout(promise, ms) {
    let timer = null;
    return Promise.race([
      Promise.resolve(promise).catch(() => null),
      new Promise((resolve) => { timer = timers.setTimeout(() => resolve(null), ms); }),
    ]).finally(() => { if (timer) timers.clearTimeout(timer); });
  }

  /**
   * @param {Float32Array[]|Float32Array} pcm mono 16 kHz frames
   * @param {{ timeoutMs?: number, utteranceId?: string }} [opts]
   * @returns {Promise<{ embedding: number[], dim: number } | null>}
   */
  async function identify(pcm, { timeoutMs, utteranceId } = {}) {
    const budget = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : resolveEmbedTimeoutMs(env);
    const captured = Array.isArray(pcm) ? pcm : (pcm ? [pcm] : []);
    if (captured.length === 0 || stopped) return null;
    const started = Date.now();
    const result = await withTimeout((async () => {
      const b = await acquire();
      if (!b) return null;
      const remaining = Math.max(1, budget - (Date.now() - started));
      const r = await b.identify({ captured, utteranceId: utteranceId || `owner-spk-${(seq += 1)}`, timeoutMs: remaining });
      // The model identity is known once the sidecar has loaded (model_loaded precedes every
      // embedding). Report it BEFORE this embedding reaches the owner gate.
      noteModelIdentity(b);
      return r;
    })(), budget);
    if (!result || !validEmbedding(result.embedding)) {
      if (result === null) safeLog('identify_null', { timeoutMs: budget });
      return null;
    }
    return { embedding: result.embedding, dim: result.embedding.length };
  }

  async function warm({ timeoutMs = 60_000 } = {}) {
    const b = await withTimeout(acquire(), timeoutMs);
    if (!b) return { ok: false, reason: state === 'failed' ? 'speaker_restarts_exhausted' : 'speaker_unavailable' };
    try { if (typeof b.whenReady === 'function') await withTimeout(b.whenReady(), timeoutMs); } catch { /* identify below decides */ }
    const r = await identify(dummyWarmPcm(), { timeoutMs: Math.max(resolveEmbedTimeoutMs(env), 8000), utteranceId: 'owner-spk-warm' });
    return r ? { ok: true, dim: r.dim } : { ok: false, reason: 'warm_embed_failed' };
  }

  function stop() {
    stopped = true;
    state = 'stopped';
    if (restartTimer) { timers.clearTimeout(restartTimer); restartTimer = null; }
    const b = bridge; bridge = null;
    try { b?.dispose?.(); } catch { /* */ }
    noteStateChange();
  }

  function status() {
    return { state, starts, restarts, maxRestarts, alive: !!bridge && bridge.alive !== false, modelChecksum: reportedChecksum };
  }

  return { identify, warm, stop, status };
}
