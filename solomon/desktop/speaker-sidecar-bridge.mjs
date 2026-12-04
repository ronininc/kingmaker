// Bridge between Electron main and the local speaker-identification sidecar (speaker_id.py /
// solomon-speaker-id). Main OWNS the process lifecycle (spawn/teardown, like the wake sidecar);
// restarts after an exit are supervised by desktop/owner-voice/speaker-supervisor.mjs. This module
// owns the request/response protocol: it encodes the post-clap command PCM and asks the sidecar for
// a voiceprint via `embed_pcm` — the NO-TEMP-FILE path (raw audio is never written to disk for
// identification). It parses only structured `speaker.*` events.
//
// A timeout / error / unwritable stdin / exited process resolves to null. That null is NOT an
// authorization pass: the owner gate (desktop/owner-voice/owner-voice-gate.mjs) turns it into
// `embedding_unavailable`, so the utterance continues as UNVERIFIED conversation and can commit
// nothing. Only the conversation-routing layer degrades open; commit authority fails closed.

/**
 * Concatenate an array of Float32Array PCM frames (mono 16k) into one base64 string of the raw
 * little-endian float32 bytes — exactly what the sidecar's `embed_pcm` decodes with numpy.
 */
export function encodeFramesToBase64(frames) {
  let total = 0;
  for (const f of frames) total += f.length;
  const all = new Float32Array(total);
  let o = 0;
  for (const f of frames) { all.set(f, o); o += f.length; }
  return Buffer.from(all.buffer, all.byteOffset, all.byteLength).toString('base64');
}

/** One second of low-amplitude deterministic noise (34 × 30 ms frames) for a warm-up embed. */
function warmFrames() {
  const frames = [];
  let seed = 7;
  for (let f = 0; f < 34; f += 1) {
    const frame = new Float32Array(480);
    for (let i = 0; i < frame.length; i += 1) { seed = (seed * 1103515245 + 12345) & 0x7fffffff; frame[i] = ((seed / 0x7fffffff) - 0.5) * 0.02; }
    frames.push(frame);
  }
  return frames;
}

/**
 * Attach the request/response bridge to an already-spawned sidecar process.
 * @param {import('node:child_process').ChildProcess} proc
 * @param {object} [opts] { timeoutMs?, warmupMs?, log? }
 * @returns {{ ready: boolean, dim: number, modelId: string|null, checksum: string|null, alive: boolean, whenReady: () => Promise<boolean>,
 *            identify: (a:{captured:Float32Array[], utteranceId?:string, timeoutMs?:number}) => Promise<{embedding:number[], dim:number}|null>,
 *            warm: (a?:{timeoutMs?:number}) => Promise<{ok:boolean, dim?:number, reason?:string}>,
 *            onExit: (cb: (info:{code:number|null, signal:string|null}) => void) => () => void,
 *            dispose: () => void }}
 */
export function attachSpeakerSidecar(proc, opts = {}) {
  const log = opts.log || (() => {});
  // Speaker recognition runs concurrently with STT. The default bound stays short for legacy
  // callers; the owner-gate supervisor passes its own per-call budget (default 4000 ms, since
  // CAMPPlus measured ~3.5 s per turn on the 8 GB M3).
  const defaultTimeoutMs = opts.timeoutMs ?? 1200;
  // The first CAMPPlus inference in a fresh process pays ONNX allocation (measured
  // 817ms cold vs 42ms warm on the 8GB M3, longer for a live 4s utterance under arm
  // load), so the operator's FIRST command missed the window and identity degraded
  // open. Prime the model with one synthetic embedding as soon as it loads. Opt-in per caller
  // (main.mjs passes 3000 ms for the live sidecar); 0 / absent disables it.
  const warmupMs = Number.isFinite(Number(opts.warmupMs)) && Number(opts.warmupMs) > 0 ? Number(opts.warmupMs) : 0;
  const pending = new Map(); // utteranceId → { resolve, timer }
  const expired = new Map(); // timed-out utteranceId → { startedAt, budget }, to measure late arrivals
  const started = new Map(); // utteranceId → startedAt
  let warmupAt = 0;
  const readyWaiters = [];
  const exitListeners = new Set();
  let ready = false;
  let alive = true;
  let disposed = false; // set when the OWNER stops this bridge on purpose (not a crash)
  let dim = 0;
  let modelId = null;
  // sha256 of the model FILE the sidecar loaded (speaker_id.py → speaker.model_loaded.checksum). The
  // id label is a config string and says nothing about which weights are loaded; the digest does.
  let checksum = null;
  let seq = 0;
  let buf = '';

  const failAllPending = () => {
    for (const [, p] of pending) { clearTimeout(p.timer); p.resolve(null); }
    pending.clear(); started.clear();
  };

  proc.stdout?.on('data', (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev;
      try { ev = JSON.parse(line); } catch { continue; }
      if (ev.event === 'speaker.model_loaded') {
        ready = true; dim = ev.dim || 0; modelId = typeof ev.modelId === 'string' ? ev.modelId : null;
        checksum = typeof ev.checksum === 'string' && /^[0-9a-f]{64}$/i.test(ev.checksum) ? ev.checksum.toLowerCase() : null;
        readyWaiters.splice(0).forEach((r) => r(true));
        log('speaker.model_loaded', { dim, modelId: ev.modelId, checksum: checksum ? `${checksum.slice(0, 12)}…` : null });
        warmup();
      } else if (ev.event === 'speaker.embedding') {
        if (ev.utteranceId === 'spk-warmup') { log('speaker.warmed', { ms: Date.now() - warmupAt }); continue; }
        const p = pending.get(ev.utteranceId);
        if (p) { pending.delete(ev.utteranceId); started.delete(ev.utteranceId); clearTimeout(p.timer); p.resolve({ embedding: ev.embedding, dim: ev.dim }); }
        else if (expired.has(ev.utteranceId)) {
          const late = expired.get(ev.utteranceId);
          log('speaker.late', { utteranceId: ev.utteranceId, latencyMs: Date.now() - late.startedAt, timeoutMs: late.budget });
          expired.delete(ev.utteranceId);
        }
      } else if (ev.event === 'speaker.error') {
        // Resolve the matching request (detail carries the utteranceId) to null → embedding_unavailable.
        const p = pending.get(ev.detail);
        if (p) { pending.delete(ev.detail); started.delete(ev.detail); clearTimeout(p.timer); p.resolve(null); }
        log('speaker.error', { reason: ev.reason });
      }
    }
  });

  // A dead process can never answer: resolve everything in flight now instead of waiting out each
  // timeout, and tell the supervisor so it can restart.
  proc.once?.('exit', (code, signal) => {
    alive = false;
    failAllPending();
    readyWaiters.splice(0).forEach((r) => r(false));
    for (const cb of [...exitListeners]) { try { cb({ code: code ?? null, signal: signal ?? null }); } catch { /* listener errors never break teardown */ } }
  });

  // Automatic one-shot warm-up on model load; warm() below stays the explicit, awaited form.
  function warmup() {
    if (warmupMs <= 0 || !alive || !proc.stdin?.writable) return;
    // Deterministic low-level noise, not silence: the embedder normalizes energy.
    const pcm = new Float32Array(Math.round(16000 * warmupMs / 1000));
    let x = 1;
    for (let i = 0; i < pcm.length; i += 1) { x = (x * 16807) % 2147483647; pcm[i] = ((x / 2147483647) - 0.5) * 0.02; }
    warmupAt = Date.now();
    try {
      proc.stdin.write(JSON.stringify({ op: 'embed_pcm', pcm: encodeFramesToBase64([pcm]), sampleRate: 16000, utteranceId: 'spk-warmup' }) + '\n');
    } catch { /* warm-up is an optimization; identify() still resolves null → embedding_unavailable */ }
  }

  function identify({ captured, utteranceId, timeoutMs } = {}) {
    if (!alive || !proc.stdin || !proc.stdin.writable || !Array.isArray(captured) || captured.length === 0) {
      return Promise.resolve(null);
    }
    const budget = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : defaultTimeoutMs;
    const id = utteranceId || `spk-${(seq += 1)}`;
    let b64;
    try { b64 = encodeFramesToBase64(captured); } catch { return Promise.resolve(null); }
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        if (pending.has(id)) {
          pending.delete(id);
          // Remember the timed-out request so a late embedding is measured (speaker.late), not lost.
          expired.set(id, { startedAt: started.get(id) ?? Date.now(), budget }); started.delete(id);
          if (expired.size > 16) expired.delete(expired.keys().next().value);
          log('speaker.timeout', { utteranceId: id, timeoutMs: budget, capturedFrames: captured.length });
          resolve(null);
        }
      }, budget);
      pending.set(id, { resolve, timer }); started.set(id, Date.now());
      try {
        proc.stdin.write(JSON.stringify({ op: 'embed_pcm', pcm: b64, sampleRate: 16000, utteranceId: id }) + '\n');
      } catch {
        clearTimeout(timer); pending.delete(id); started.delete(id); resolve(null);
      }
    });
  }

  function whenReady() { return ready ? Promise.resolve(true) : (!alive ? Promise.resolve(false) : new Promise((r) => readyWaiters.push(r))); }

  return {
    get ready() { return ready; },
    get dim() { return dim; },
    get modelId() { return modelId; },
    get checksum() { return checksum; },
    get alive() { return alive; },
    get disposed() { return disposed; },
    whenReady,
    identify,
    /** Load the model and run one dummy embed so the first real utterance does not pay for it. */
    async warm({ timeoutMs = 8000 } = {}) {
      let readyTimer = null;
      const loaded = await Promise.race([whenReady(), new Promise((r) => { readyTimer = setTimeout(() => r(false), timeoutMs); })])
        .finally(() => clearTimeout(readyTimer));
      if (!loaded) return { ok: false, reason: alive ? 'model_not_loaded' : 'sidecar_exited' };
      const r = await identify({ captured: warmFrames(), utteranceId: `warm-${(seq += 1)}`, timeoutMs });
      return r && Array.isArray(r.embedding) ? { ok: true, dim: r.embedding.length } : { ok: false, reason: 'warm_embed_failed' };
    },
    onExit(cb) {
      if (typeof cb !== 'function') return () => {};
      if (!alive) { try { cb({ code: null, signal: null }); } catch { /* */ } return () => {}; }
      exitListeners.add(cb);
      return () => exitListeners.delete(cb);
    },
    dispose() {
      disposed = true;
      failAllPending();
      exitListeners.clear();
    },
  };
}

/**
 * A bridge facade that resolves the CURRENT bridge per call. main.mjs used to hand the voice
 * runners the bridge object captured at arm time; after a sidecar restart that reference was dead
 * (or null) for the rest of the session. `getBridge` is called on every identify()/warm().
 * @param {() => ReturnType<typeof attachSpeakerSidecar> | null | undefined} getBridge
 */
export function createLazySpeakerBridge(getBridge) {
  const current = () => { try { const b = typeof getBridge === 'function' ? getBridge() : null; return b && typeof b.identify === 'function' ? b : null; } catch { return null; } };
  return {
    get ready() { return current()?.ready === true; },
    get modelId() { const b = current(); return b && typeof b.modelId === 'string' ? b.modelId : null; },
    get checksum() { const b = current(); return b && typeof b.checksum === 'string' ? b.checksum : null; },
    get alive() { const b = current(); return !!b && b.alive !== false; },
    whenReady() { const b = current(); return b && typeof b.whenReady === 'function' ? b.whenReady() : Promise.resolve(false); },
    identify(args = {}) { const b = current(); return b ? b.identify(args) : Promise.resolve(null); },
    warm(args = {}) { const b = current(); return b && typeof b.warm === 'function' ? b.warm(args) : Promise.resolve({ ok: false, reason: 'speaker_unavailable' }); },
    onExit(cb) { const b = current(); return b && typeof b.onExit === 'function' ? b.onExit(cb) : () => {}; },
    dispose() { /* the lazy facade owns nothing; the underlying bridge is disposed by its owner */ },
  };
}
