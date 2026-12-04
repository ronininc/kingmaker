import { spawn as nodeSpawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

// Kokoro on the Apple Neural Engine through the bundled FluidAudio CLI.
//
// The ONNX Kokoro runs on the CPU, which an 8GB M3 under memory pressure cannot
// spare: measured 16-22s to synthesize a 2-6s reply (fp32) and 8-19s (int8), both
// slower than real time. The same Kokoro voice compiled for CoreML/ANE measured
// 2.2-3.3s for 2.4-6.6s of audio INCLUDING process start, and a whisper round trip
// of its output was word-perfect. One process per reply keeps nothing resident
// between turns, so it adds no standing memory on this machine.
//
// Models live in FluidAudio's cache. The CLI auto-downloads missing models, and a
// runtime download is not allowed in the voice path, so this runner reports itself
// unavailable unless the models are already present.
export const KOKORO_ANE_MODEL_DIRS = ['kokoro-82m-coreml', 'kokoro'];

export function kokoroAneModelRoot(env = process.env) {
  return env.SOLOMON_KOKORO_ANE_MODEL_ROOT || join(homedir(), '.cache', 'fluidaudio', 'Models');
}

function wavInfo(path) {
  const b = readFileSync(path);
  if (b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12; let sampleRate = 24000; let channels = 1; let bits = 16;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') { channels = b.readUInt16LE(off + 10); sampleRate = b.readUInt32LE(off + 12); bits = b.readUInt16LE(off + 22); }
    if (id === 'data') {
      const end = Math.min(b.length, off + 8 + size);
      const step = (bits / 8) * channels;
      const samples = Math.floor((end - off - 8) / step);
      let sum = 0; let n = 0;
      for (let i = off + 8; i + step <= end; i += step) {
        const v = bits === 32 ? b.readFloatLE(i) : b.readInt16LE(i) / 32768;
        sum += v * v; n += 1;
      }
      return { sampleRate, channels, samples, durationMs: Math.round(samples / sampleRate * 1000), rms: n ? Math.sqrt(sum / n) : 0 };
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

// Kokoro's CoreML graph takes at most ~510 phonemes per pass: a long reply failed outright
// (phonemeSequenceTooLong(865), 2026-09-27) and long passes are what hit the timeout under load. Replies
// are voiced in sentence-sized pieces (each with its own bounded timeout) and joined into one WAV.
export const KOKORO_CHUNK_CHARS = 220;
export function splitForKokoro(text, max = KOKORO_CHUNK_CHARS) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean ? [clean] : [];
  const pieces = [];
  const pushPiece = (piece) => {
    let rest = piece.trim();
    while (rest.length > max) {
      // Prefer a clause break, then a space; never cut inside a word.
      let cut = Math.max(rest.lastIndexOf(', ', max), rest.lastIndexOf('; ', max), rest.lastIndexOf(': ', max));
      if (cut < max * 0.4) cut = rest.lastIndexOf(' ', max);
      if (cut <= 0) cut = max;
      pieces.push(rest.slice(0, cut + 1).trim());
      rest = rest.slice(cut + 1).trim();
    }
    if (rest) pieces.push(rest);
  };
  const sentences = clean.match(/[^.!?]+(?:[.!?]+["')\]]*|$)\s*/g) || [clean];
  let current = '';
  for (const sentence of sentences) {
    if ((current + sentence).trim().length <= max) { current += sentence; continue; }
    if (current.trim()) pushPiece(current);
    current = sentence;
  }
  if (current.trim()) pushPiece(current);
  return pieces.filter(Boolean);
}

// Join same-format PCM WAVs (Kokoro always emits one format) into one file for a single playback.
function concatWavs(paths, outPath) {
  const datas = []; let fmt = null;
  for (const path of paths) {
    const b = readFileSync(path);
    let off = 12;
    while (off + 8 <= b.length) {
      const id = b.toString('ascii', off, off + 4);
      const size = b.readUInt32LE(off + 4);
      if (id === 'fmt ' && !fmt) fmt = b.subarray(off, off + 8 + size);
      if (id === 'data') { datas.push(b.subarray(off + 8, Math.min(b.length, off + 8 + size))); break; }
      off += 8 + size + (size % 2);
    }
  }
  if (!fmt || !datas.length) return false;
  const data = Buffer.concat(datas);
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii'); header.writeUInt32LE(4 + fmt.length + 8 + data.length, 4); header.write('WAVE', 8, 'ascii');
  const dataHead = Buffer.alloc(8); dataHead.write('data', 0, 'ascii'); dataHead.writeUInt32LE(data.length, 4);
  writeFileSync(outPath, Buffer.concat([header, fmt, dataHead, data]));
  return true;
}

/**
 * @param {object} o
 * @param {string} o.executable  packaged fluidaudiocli
 * @param {string} [o.modelRoot] FluidAudio model cache root
 * @param {string} [o.voice]     Kokoro voice id (default af_heart, the ONNX default)
 * @param {number} [o.timeoutMs] per-reply cap; a miss falls back, never hangs a turn
 * @param {string} [o.serverExecutable] resident kokoro-ane-server (desktop/native/kokoro-ane-server).
 *   When present the model loads ONCE and each reply is a JSON line on stdin (~1.7-2s on the 8GB M3);
 *   the per-call CLI reloaded the model every reply and timed out under a live turn (6-11s).
 * @param {string[]} [o.precache] short phrases synthesized during warm(), while the machine is idle.
 *   The acknowledgement is spoken at the busiest moment of a turn (backend + LLM running), where a
 *   fresh Neural Engine job measured >6s on 2026-09-27; cached, it plays instantly.
 */
export function createKokoroAneRunner(o = {}) {
  const spawn = o.spawn || nodeSpawn;
  const log = (data) => { try { o.log?.('[kokoro-ane]', data); } catch { /* diagnostics only */ } };
  const executable = String(o.executable || '');
  const modelRoot = o.modelRoot || kokoroAneModelRoot();
  // Scaled to the reply: a one-line answer should not wait 15s before falling back. Normal load renders
  // ~2x faster than real time (~13 chars per spoken second), so this leaves ample headroom.
  // Floor 8s: a live turn loads the machine (measured 6.35s for a reply that then fell back, 2026-09-27
  // 03:08, before the server moved every stage onto the Neural Engine).
  // Floor 12s (was 8s): under swap on the 8GB host Kokoro needed ~9 s for a normal reply and the 8 s floor
  // swapped the operator's human voice for the Eloquence fallback (2026-09-27 16:54: "sounds like the
  // human that got turned into a dog"). A slightly slower reply in the right voice beats a fast wrong one.
  const timeoutFor = (text) => o.timeoutMs || Math.min(18000, Math.max(12000, 7000 + String(text).length * 30));
  const voice = o.voice || process.env.SOLOMON_KOKORO_VOICE || 'af_heart';
  let active = null;
  let disposed = false;
  // The voice bridge calls warm() before EVERY acknowledgement. Re-synthesizing "Ready." each turn put a
  // second Neural Engine job beside the real reply while the backend and LLM were busy (every turn timed
  // out at 6s, 2026-09-27 02:17). Once one warm has succeeded the CoreML cache is primed: later calls are free.
  let warmed = false;
  // Short phrases repeat (acknowledgements like "Let me check.") and are spoken at the busiest moment of
  // a turn. Keep their audio: a repeat plays a copy instantly with no Neural Engine job. Bounded.
  const SHORT_TEXT = 48;
  const clipCache = new Map(); // text -> { wav, info }
  const cacheDir = mkdtempSync(join(tmpdir(), 'solomon-kokoro-ane-cache-'));

  const serverExecutable = String(o.serverExecutable || '');
  const useServer = () => Boolean(serverExecutable) && existsSync(serverExecutable);
  const available = () => (useServer() || (Boolean(executable) && existsSync(executable)))
    && KOKORO_ANE_MODEL_DIRS.every((d) => existsSync(join(modelRoot, d)));

  // ── Resident server ────────────────────────────────────────────────────────────────────────────
  let server = null;
  let seq = 0;
  function ensureServer() {
    if (server && !server.dead) return server.ready;
    const s = { dead: false, pending: new Map(), buf: '', settleReady: () => {} };
    // LOADING-AWARE DEADLINE. Under swap on the 8 GB host the model took 112 s to load (2026-09-27 18:18),
    // past the old fixed 90 s cap: the warm failed, and because this promise had already resolved false,
    // every later reply failed too even after the server printed ready. Now the wait lasts while the
    // process is alive and loading (hard cap serverStartMs, default 240 s); a timeout that still happens is
    // logged, and a LATE ready re-opens the server so the next warm/reply uses it.
    s.ready = new Promise((resolve) => {
      const timer = setTimeout(() => { log({ event: 'server_start_timeout', capMs: o.serverStartMs || 240000 }); resolve(false); }, o.serverStartMs || 240000);
      timer.unref?.();
      s.settleReady = (ok) => { clearTimeout(timer); resolve(ok); };
    });
    try {
      s.proc = spawn(serverExecutable, [], {
        env: { HOME: homedir(), TMPDIR: tmpdir(), PATH: process.env.PATH || '/usr/bin:/bin', SOLOMON_KOKORO_VOICE: voice },
        stdio: ['pipe', 'pipe', 'ignore'],
      });
    } catch { s.dead = true; s.settleReady(false); return s.ready; }
    const gone = (why) => {
      if (s.dead) return;
      s.dead = true; s.settleReady(false);
      for (const reply of s.pending.values()) reply({ event: 'error', reason: 'server_exit' });
      s.pending.clear();
      log({ event: 'server_exit', reason: why });
      if (server === s) server = null;
    };
    s.proc.stdout.on('data', (d) => {
      s.buf += d;
      let nl;
      while ((nl = s.buf.indexOf('\n')) >= 0) {
        const line = s.buf.slice(0, nl).trim(); s.buf = s.buf.slice(nl + 1);
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.event === 'ready') {
          log({ event: 'server_ready', loadMs: ev.loadMs });
          s.settleReady(true);
          // Ready after a timeout already resolved the start as failed: the server IS usable now.
          s.ready = Promise.resolve(true); warmed = false;
        }
        else if (ev.event === 'fatal') { log({ event: 'server_fatal', reason: String(ev.reason || '').slice(0, 120) }); s.settleReady(false); }
        else if (ev.id && s.pending.has(ev.id)) { const reply = s.pending.get(ev.id); s.pending.delete(ev.id); reply(ev); }
      }
    });
    s.proc.stdin.on('error', () => {});
    s.proc.once('error', () => gone('spawn_error'));
    s.proc.once('exit', (code, signal) => gone(`exit:${code ?? signal}`));
    server = s;
    return s.ready;
  }

  function runOnServer(text, timeoutMs) {
    return new Promise((resolve) => {
      const dir = mkdtempSync(join(tmpdir(), 'solomon-kokoro-ane-'));
      const wav = join(dir, 'reply.wav');
      const started = Date.now();
      let settled = false; let timer = null; const id = `r${++seq}`;
      const done = (value) => {
        if (settled) return; settled = true; clearTimeout(timer);
        server?.pending.delete(id);
        if (active?.id === id) active = null;
        if (!value.ok) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* owned temp */ } }
        resolve({ ...value, wallMs: Date.now() - started });
      };
      active = { id, cancel: () => done({ ok: false, reason: 'speech_cancelled' }) };
      ensureServer().then((ok) => {
        if (settled) return;
        if (!ok || !server) { done({ ok: false, reason: 'kokoro_ane_server_unavailable' }); return; }
        // The deadline covers synthesis only; a (one-time) model load has its own bound above.
        timer = setTimeout(() => done({ ok: false, reason: 'kokoro_ane_timeout' }), timeoutMs);
        server.pending.set(id, (ev) => {
          if (ev.event !== 'synthesized' || !existsSync(wav)) { done({ ok: false, reason: ev.reason ? String(ev.reason).slice(0, 60) : 'kokoro_ane_no_audio' }); return; }
          const info = wavInfo(wav);
          if (!info || !(info.samples > 0) || !(info.rms > 0.001)) { done({ ok: false, reason: 'kokoro_ane_no_audio' }); return; }
          done({ ok: true, wav, dir, info });
        });
        try { server.proc.stdin.write(JSON.stringify({ id, text, out: wav, voice }) + '\n'); }
        catch { done({ ok: false, reason: 'kokoro_ane_server_write_failed' }); }
      });
    });
  }

  function run(text, timeoutMs = timeoutFor(text)) {
    if (useServer()) return runOnServer(text, timeoutMs);
    return new Promise((resolve) => {
      const dir = mkdtempSync(join(tmpdir(), 'solomon-kokoro-ane-'));
      const wav = join(dir, 'reply.wav');
      const started = Date.now();
      let settled = false;
      let child = null;
      let timer = null;
      const done = (value) => {
        if (settled) return; settled = true; clearTimeout(timer);
        if (active?.child === child) active = null;
        if (!value.ok) { try { rmSync(dir, { recursive: true, force: true }); } catch { /* owned temp */ } }
        resolve({ ...value, wallMs: Date.now() - started });
      };
      try {
        child = spawn(executable, ['tts', text, '--output', wav, '--voice', voice], {
          env: { HOME: homedir(), TMPDIR: tmpdir(), PATH: process.env.PATH || '/usr/bin:/bin' },
          stdio: ['ignore', 'ignore', 'ignore'],
        });
      } catch { done({ ok: false, reason: 'kokoro_ane_spawn_failed' }); return; }
      timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* exited */ } done({ ok: false, reason: 'kokoro_ane_timeout' }); }, timeoutMs);
      active = { child, cancel: () => { try { child.kill('SIGKILL'); } catch { /* exited */ } done({ ok: false, reason: 'speech_cancelled' }); } };
      child.once('error', () => done({ ok: false, reason: 'kokoro_ane_spawn_failed' }));
      child.once('close', (code) => {
        if (settled) return;
        if (code !== 0 || !existsSync(wav) || statSync(wav).size < 44) { done({ ok: false, reason: 'kokoro_ane_no_audio' }); return; }
        const info = wavInfo(wav);
        if (!info || !(info.samples > 0) || !(info.rms > 0.001)) { done({ ok: false, reason: 'kokoro_ane_no_audio' }); return; }
        done({ ok: true, wav, dir, info });
      });
    });
  }

  return {
    get available() { return available(); },
    /** @param {{force?: boolean}} [o] force=true really synthesizes (a recovery probe must test health). */
    async warm({ force = false } = {}) {
      if (disposed) return { ok: false, reason: 'disposed' };
      if (!available()) return { ok: false, reason: 'kokoro_ane_unavailable' };
      if (warmed && !force) return { ok: true, runtime: 'kokoro-ane' };
      const r = await run('Ready.');
      warmed = r.ok;
      log({ event: r.ok ? 'warmed' : 'warm_failed', reason: r.reason, wallMs: r.wallMs });
      if (r.ok) { try { rmSync(r.dir, { recursive: true, force: true }); } catch { /* owned temp */ } }
      if (r.ok && !force) {
        for (const phrase of o.precache || []) {
          if (clipCache.has(phrase) || phrase.length > SHORT_TEXT) continue;
          const clip = await run(phrase);
          if (!clip.ok) continue;
          try { const keep = join(cacheDir, `clip-${clipCache.size}.wav`); copyFileSync(clip.wav, keep); clipCache.set(phrase, { wav: keep, info: clip.info }); } catch { /* optimization */ }
          try { rmSync(clip.dir, { recursive: true, force: true }); } catch { /* owned temp */ }
        }
        if (o.precache?.length) log({ event: 'precached', phrases: clipCache.size });
      }
      return r.ok ? { ok: true, runtime: 'kokoro-ane' } : { ok: false, reason: r.reason };
    },
    async synthesize({ request = {} } = {}) {
      if (disposed) return { ok: false, reason: 'disposed' };
      if (!available()) return { ok: false, reason: 'kokoro_ane_unavailable' };
      const text = String(request.text || '').trim();
      if (!text) return { ok: false, reason: 'empty_text' };
      const cached = text.length <= SHORT_TEXT ? clipCache.get(text) : null;
      if (cached && existsSync(cached.wav)) {
        // Playback deletes the file it plays, so hand out a fresh copy of the cached clip.
        const dir = mkdtempSync(join(tmpdir(), 'solomon-kokoro-ane-'));
        const wav = join(dir, 'reply.wav');
        copyFileSync(cached.wav, wav);
        log({ event: 'synthesized', wallMs: 0, audioMs: cached.info.durationMs, cached: true });
        return { ok: true, wavPath: wav, tempArtifact: null, result: {
          responseId: request.responseId, cueId: request.cueId, sequence: request.sequence,
          sampleRate: cached.info.sampleRate, channels: cached.info.channels, durationMs: cached.info.durationMs,
          samples: cached.info.samples, rms: cached.info.rms, runtimeVersion: 'kokoro-ane', modelDigest: 'fluidaudio-kokoro-82m-coreml',
          synthesisLatencyMs: 0, voice, wavPath: wav } };
      }
      const chunks = splitForKokoro(text);
      const perRun = (t) => (Number(request.timeoutMs) > 0 ? Number(request.timeoutMs) : timeoutFor(t));
      let r;
      if (chunks.length <= 1) r = await run(text, perRun(text));
      else {
        // Voice each piece in turn; any failure fails the reply (the fallback voice then speaks all of it).
        const started = Date.now(); const parts = [];
        for (const chunk of chunks) {
          const part = await run(chunk, perRun(chunk));
          if (!part.ok) { for (const p of parts) { try { rmSync(p.dir, { recursive: true, force: true }); } catch { /* owned temp */ } } r = part; break; }
          parts.push(part);
        }
        if (!r) {
          const dir = mkdtempSync(join(tmpdir(), 'solomon-kokoro-ane-'));
          const wav = join(dir, 'reply.wav');
          const joined = concatWavs(parts.map((p) => p.wav), wav);
          for (const p of parts) { try { rmSync(p.dir, { recursive: true, force: true }); } catch { /* owned temp */ } }
          const info = joined ? wavInfo(wav) : null;
          r = info ? { ok: true, wav, dir, info, wallMs: Date.now() - started } : { ok: false, reason: 'kokoro_ane_join_failed', wallMs: Date.now() - started };
          if (r.ok) log({ event: 'chunked', pieces: parts.length, chars: text.length });
        }
      }
      if (r.ok && text.length <= SHORT_TEXT && clipCache.size < 32) {
        try { const keep = join(cacheDir, `clip-${clipCache.size}.wav`); copyFileSync(r.wav, keep); clipCache.set(text, { wav: keep, info: r.info }); } catch { /* cache is an optimization */ }
      }
      if (!r.ok) { log({ event: 'synth_failed', reason: r.reason, wallMs: r.wallMs }); return { ok: false, reason: r.reason }; }
      log({ event: 'synthesized', wallMs: r.wallMs, audioMs: r.info.durationMs });
      const result = {
        responseId: request.responseId, cueId: request.cueId, sequence: request.sequence,
        sampleRate: r.info.sampleRate, channels: r.info.channels, durationMs: r.info.durationMs,
        samples: r.info.samples, rms: r.info.rms, runtimeVersion: 'kokoro-ane', modelDigest: 'fluidaudio-kokoro-82m-coreml',
        synthesisLatencyMs: r.wallMs, voice, wavPath: r.wav,
      };
      return { ok: true, result, wavPath: r.wav, tempArtifact: null };
    },
    cancel() { active?.cancel(); },
    dispose() {
      disposed = true; active?.cancel();
      try { server?.proc?.kill('SIGTERM'); } catch { /* already gone */ }
      server = null;
      try { rmSync(cacheDir, { recursive: true, force: true }); } catch { /* owned temp */ }
    },
  };
}

// The reply voice on macOS: Kokoro on the Neural Engine first; the macOS voice only
// as a LOUD, logged fallback so a quality drop is never silent again.
//
// Circuit breaker: under heavy load on the 8GB M3 (2026-09-27 01:32, a knowledge-base benchmark
// running) every Kokoro call hit its 15s cap, so each reply waited 15s AND then spoke in the
// fallback voice. After one failure the circuit opens: replies go straight to the fallback for
// cooldownMs while ONE background warm probes Kokoro; the first successful probe closes it.
// Probes run only when speech has been quiet for quietMs, so recovery never competes with a live turn.
export function withSpeechFallback(primary, fallback, log, { cooldownMs = 60000, quietMs = 20000, now = () => Date.now() } = {}) {
  const note = (data) => { try { log?.('[tts]', data); } catch { /* diagnostics only */ } };
  let openUntil = 0;
  let probe = null;
  let probeTimer = null;
  let lastUse = 0;
  let consecutiveFailures = 0;
  const isOpen = () => now() < openUntil;
  // ONE slow synthesis under a load spike (a library sweep pegging the CPU) must not turn every reply
  // robotic for a minute: the first failure falls back for THAT reply only; the circuit opens (and stops
  // touching Kokoro on the turn path) only when it fails twice in a row. A warm failure trips at once —
  // it means Kokoro cannot start at all.
  const trip = (stage, reason, { immediate = false } = {}) => {
    consecutiveFailures += 1;
    if (!immediate && consecutiveFailures < 2) {
      note({ event: 'reply_voice_fallback', stage, reason: reason || 'unknown', using: 'macos-say', circuit: 'closed', consecutiveFailures });
      return;
    }
    openUntil = now() + cooldownMs;
    note({ event: 'reply_voice_fallback', stage, reason: reason || 'unknown', using: 'macos-say', circuit: 'open', cooldownMs, consecutiveFailures });
  };
  const probeRecovery = () => {
    if (probe || probeTimer) return;
    const wait = Math.max(0, quietMs - (now() - lastUse));
    probeTimer = setTimeout(() => {
      probeTimer = null;
      if (now() - lastUse < quietMs) { probeRecovery(); return; } // speech resumed: wait for quiet again
      probe = Promise.resolve().then(() => primary.warm({ force: true })).then((r) => {
        if (r?.ok) { openUntil = 0; consecutiveFailures = 0; note({ event: 'reply_voice_restored', using: 'kokoro-ane' }); }
      }).catch(() => {}).finally(() => { probe = null; });
    }, wait);
    probeTimer.unref?.();
  };
  return {
    get circuitOpen() { return isOpen(); },
    async warm() {
      lastUse = now();
      if (isOpen()) { probeRecovery(); return fallback.warm(); } // never touch Kokoro on the turn path while open
      const r = await primary.warm();
      if (r?.ok) { openUntil = 0; return r; }
      trip('warm', r?.reason, { immediate: true });
      return fallback.warm();
    },
    async synthesize(input) {
      lastUse = now();
      if (isOpen()) {
        probeRecovery();
        note({ event: 'reply_voice_fallback', stage: 'synthesize', reason: 'circuit_open', using: 'macos-say' });
        return fallback.synthesize(input);
      }
      const r = await primary.synthesize(input);
      if (r?.ok) { consecutiveFailures = 0; return r; }
      if (r?.reason === 'speech_cancelled' || r?.reason === 'disposed' || r?.reason === 'empty_text') return r;
      trip('synthesize', r?.reason);
      return fallback.synthesize(input);
    },
    cancel(...args) { primary.cancel?.(...args); fallback.cancel?.(...args); },
    dispose() { if (probeTimer) clearTimeout(probeTimer); probeTimer = null; primary.dispose?.(); fallback.dispose?.(); },
  };
}

// ONE VOICE PER DEVICE (operator, 2026-09-27: "only uses the best model for its device and the others
// don't get activated"). The device's best engine is chosen once at startup; a slow reply is retried ONCE
// in the SAME voice with a longer deadline, and if that also fails the answer stays on screen as text.
// No other voice is ever substituted mid-session (the Eloquence fallback read as a different, warped
// speaker — "the human that got turned into a dog").
export function withSameVoiceRetry(primary, log, { retryTimeoutMs = 25000 } = {}) {
  const note = (data) => { try { log?.('[tts]', data); } catch { /* diagnostics only */ } };
  return {
    get available() { return primary.available; },
    warm: (...a) => primary.warm(...a),
    async synthesize(input = {}) {
      const first = await primary.synthesize(input);
      if (first?.ok || ['speech_cancelled', 'disposed', 'empty_text'].includes(first?.reason)) return first;
      note({ event: 'reply_voice_retry', reason: first?.reason || 'unknown', timeoutMs: retryTimeoutMs });
      const second = await primary.synthesize({ ...input, request: { ...(input.request || {}), timeoutMs: retryTimeoutMs } });
      if (second?.ok || ['speech_cancelled', 'disposed'].includes(second?.reason)) return second;
      note({ event: 'reply_voice_unavailable', reason: second?.reason || 'unknown', shownAsText: true });
      return second;
    },
    cancel: (...a) => primary.cancel?.(...a),
    dispose: (...a) => primary.dispose?.(...a),
  };
}
