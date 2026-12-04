import { spawn as nodeSpawn } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { ttsSessionCache } from './tts-session-cache.mjs';
import { AUDIO_GATE, conditionWavFile, createPieceStream, joinWavFiles, splitForStream } from './voice-stream.mjs';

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
// FluidAudio reports an over-long pass as `phonemeSequenceTooLong(<n>)` (live: 865, 2026-09-27 23:34Z).
export const isPhonemeOverflow = (reason) => /phonemeSequenceTooLong/i.test(String(reason || ''));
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
 * @param {number} [o.idleReleaseMs] stop the resident server after this long with no synthesis
 *   (SOLOMON_TTS_IDLE_RELEASE_MS, default 600000 — the same 10 min as the resident whisper). 0 disables.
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
  const firstSynthMs = Number(o.firstSynthMs) > 0 ? Number(o.firstSynthMs) : 60000;
  const envOff = (v) => /^(?:0|false|off|no)$/i.test(String(v ?? '').trim());
  // SENTENCE STREAMING (voice-stream.mjs): a multi-sentence reply returns as soon as its FIRST piece is voiced;
  // the rest are voiced one ahead while it plays. SOLOMON_TTS_STREAM=0 restores whole-reply synthesis.
  const streamEnabled = o.stream ?? !envOff(process.env.SOLOMON_TTS_STREAM);
  // AUDIO GATE: every piece is checked (non-finite, near silence, clipping, speech rate) and conditioned
  // (edge trim, peak normalize, fades) before it can play. SOLOMON_TTS_AUDIO_GATE=0 turns it off.
  const gateEnabled = o.audioGate ?? !envOff(process.env.SOLOMON_TTS_AUDIO_GATE);
  const gateOpts = { ...AUDIO_GATE, ...(o.gateOptions || {}) };
  // PROGRESS-EXTENDED DEADLINE: a piece's soft deadline is extended only while progress is observed, up to
  // hardDeadlineFactor x the soft deadline. A silent or hung job still dies at the soft deadline.
  const hardFactor = Number(o.hardDeadlineFactor) > 1 ? Number(o.hardDeadlineFactor) : 3;
  // MAKE ROOM (voice-make-room.mjs): called before the server is spawned and before the first reply.
  const makeRoom = typeof o.makeRoom === 'function' ? o.makeRoom : null;
  const makeRoomCapMs = Number(o.makeRoomCapMs) > 0 ? Number(o.makeRoomCapMs) : 4000;
  let firstReplyRoomChecked = false;
  // Every queued or running synthesis job, and every live piece stream: cancel() stops them all at once.
  const jobs = new Set();
  const streams = new Set();
  let disposed = false;
  // IDLE RELEASE (owner, 2026-10-06: "Bots' idle footprint: OFF means unloaded"). The resident server holds the
  // Kokoro CoreML graph (~350 MB) for the whole session on an 8 GB machine; whisper already lets go of its
  // worker after 10 idle minutes (resident-stt.mjs). Mirror that: after idleReleaseMs with no synthesis the
  // server is stopped, and the next reply (or a forced warm) loads it again. It is NEVER released mid-utterance:
  // a queued or running job, a reply still streaming its pieces, or a request the server is still answering
  // (a timed-out reply it keeps working on) all count as busy. The cached short clips stay on disk and in
  // memory, so an acknowledgement still plays instantly without reloading anything.
  // The cost is the reload: measured ~2 s normally and up to 112 s under swap (2026-09-27 18:18). That is why
  // the default is the same long idle window as whisper, not a per-turn release (voice-pipeline.mjs owns that).
  const idleReleaseMs = Number(o.idleReleaseMs ?? process.env.SOLOMON_TTS_IDLE_RELEASE_MS ?? 600_000);
  let idleTimer = null;
  // The voice bridge calls warm() before EVERY acknowledgement. Re-synthesizing "Ready." each turn put a
  // second Neural Engine job beside the real reply while the backend and LLM were busy (every turn timed
  // out at 6s, 2026-09-27 02:17). Once one warm has succeeded the CoreML cache is primed: later calls are free.
  let warmed = false;
  // Short phrases repeat (acknowledgements like "Let me check.") and are spoken at the busiest moment of
  // a turn. Keep their audio: a repeat plays a copy instantly with no Neural Engine job. Bounded.
  const SHORT_TEXT = 48;
  const clipCache = new Map(); // text -> { wav, info }
  // SESSION-SCOPED AUDIO: every reply folder lives in the app session's cache and is removed only when the
  // app quits (tts-session-cache.mjs). Deleting a reply's folder at its timeout made the server's LATE write
  // fail (`NSCocoaErrorDomain Code=4`, 2026-09-28 08:50), so nothing here deletes a reply folder any more.
  const session = o.sessionCache || ttsSessionCache();
  const replyDir = () => session.replyDir('kokoro-ane-');
  let cacheDir = null;
  const clipDir = () => { if (!cacheDir) cacheDir = session.pinnedDir('clips'); return cacheDir; };

  const serverExecutable = String(o.serverExecutable || '');
  const useServer = () => Boolean(serverExecutable) && existsSync(serverExecutable);
  const available = () => (useServer() || (Boolean(executable) && existsSync(executable)))
    && KOKORO_ANE_MODEL_DIRS.every((d) => existsSync(join(modelRoot, d)));

  // ── Resident server ────────────────────────────────────────────────────────────────────────────
  let server = null;
  let seq = 0;
  function ensureServer() {
    if (server && !server.dead) return server.ready;
    // served: requests this process has answered. The FIRST synthesis after a (cold) load pages the CoreML
    // graph onto the Neural Engine; see firstSynthMs below.
    // inflight: request ids written to the server and not yet answered (a timed-out or cancelled request stays
    // inflight until the server answers it). lastAnswerAt: the server's last answer to anything (progress).
    const s = { dead: false, isReady: false, pending: new Map(), inflight: new Set(), idleWaiters: new Set(), lastAnswerAt: 0, buf: '', served: 0, settleReady: () => {} };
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
    const launch = () => {
      try {
        s.proc = spawn(serverExecutable, [], {
          env: { HOME: homedir(), TMPDIR: tmpdir(), PATH: process.env.PATH || '/usr/bin:/bin', SOLOMON_KOKORO_VOICE: voice },
          stdio: ['pipe', 'pipe', 'ignore'],
        });
      } catch { s.dead = true; s.settleReady(false); if (server === s) server = null; return; }
      const gone = (why) => {
        if (s.dead) return;
        s.dead = true; s.settleReady(false);
        for (const reply of s.pending.values()) reply({ event: 'error', reason: 'server_exit' });
        s.pending.clear(); s.inflight.clear(); flushIdle(s);
        // A deliberate release (idle, or the voice pipeline) already logged why; it is not a crash.
        if (!s.released) log({ event: 'server_exit', reason: why });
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
            s.isReady = true;
            armIdle();
            s.settleReady(true);
            // Ready after a timeout already resolved the start as failed: the server IS usable now.
            s.ready = Promise.resolve(true); warmed = false;
          }
          else if (ev.event === 'fatal') { log({ event: 'server_fatal', reason: String(ev.reason || '').slice(0, 120) }); s.settleReady(false); }
          else if (ev.id) {
            if (s.inflight.delete(ev.id)) { s.lastAnswerAt = Date.now(); if (!s.inflight.size) { flushIdle(s); armIdle(); } }
            if (s.pending.has(ev.id)) { const reply = s.pending.get(ev.id); s.pending.delete(ev.id); reply(ev); }
          }
        }
      });
      s.proc.stdin.on('error', () => {});
      s.proc.once('error', () => gone('spawn_error'));
      s.proc.once('exit', (code, signal) => gone(`exit:${code ?? signal}`));
    };
    server = s;
    // MAKE ROOM BEFORE KOKORO LOADS: under memory pressure, release the idle models Solomon itself loaded
    // (bounded; never whisper, never a model Solomon did not load) before the model pages in.
    if (makeRoom) {
      bounded(Promise.resolve().then(() => makeRoom('before_kokoro_load')), makeRoomCapMs).then(() => {
        if (disposed || server !== s) { s.dead = true; s.settleReady(false); return; }
        launch();
      });
    } else launch();
    return s.ready;
  }

  // ── Serial synthesis lane ─────────────────────────────────────────────────────────────────────────
  // ONE Neural Engine job at a time, in order. A job's deadline clock starts when the lane reaches it, so
  // time spent WAITING behind another synthesis is never charged to it: two concurrent cues used to write
  // both requests at once, and the second one's clock ran while the server was still busy with the first.
  const lane = [];
  let laneBusy = false;
  const pump = () => {
    if (laneBusy) return;
    const task = lane.shift();
    if (!task) { armIdle(); return; } // the lane just drained: the idle clock starts now
    laneBusy = true;
    clearIdle();
    Promise.resolve().then(task).catch(() => {}).finally(() => { laneBusy = false; pump(); });
  };

  // ── Release (idle, or a voice-pipeline stage boundary) ────────────────────────────────────────────
  // Busy = anything that is or may still become audio for a reply in hand: never released mid-utterance.
  const busy = () => laneBusy || lane.length > 0 || jobs.size > 0 || streams.size > 0 || Boolean(server && server.inflight.size > 0);
  function clearIdle() { if (idleTimer) clearTimeout(idleTimer); idleTimer = null; }
  function releaseServer(reason) {
    const s = server;
    if (!s || s.dead) return { released: false, why: 'not_loaded' };
    if (busy()) return { released: false, why: 'busy' };
    clearIdle();
    const pid = s.proc?.pid ?? null;
    s.released = true;
    server = null;
    try { s.proc?.kill('SIGTERM'); } catch { /* already gone */ }
    s.dead = true; s.settleReady(false);
    if (reason === 'idle') log({ event: 'idle_release', idleMs: idleReleaseMs, pid });
    else log({ event: 'server_released', reason, pid });
    return { released: true, pid };
  }
  function armIdle() {
    clearIdle();
    if (!(idleReleaseMs > 0) || disposed || !server || server.dead) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      if (disposed || !server || server.dead) return;
      if (busy()) { armIdle(); return; } // still working (a late answer, a live stream): look again later
      releaseServer('idle');
    }, idleReleaseMs);
    idleTimer.unref?.();
  }
  function bounded(promise, ms) {
    return Promise.race([promise, new Promise((resolve) => { const t = setTimeout(resolve, ms); t.unref?.(); })]).catch(() => {});
  }
  function flushIdle(s) { for (const wake of [...s.idleWaiters]) wake(); s.idleWaiters.clear(); }
  // Resolve true once the server has answered everything written to it (a timed-out or cancelled request it
  // is still working on), false after graceMs. That wait is queue time, not this job's synthesis time.
  function waitIdle(s, graceMs) {
    return new Promise((resolve) => {
      if (!s.inflight.size || s.dead) { resolve(true); return; }
      const wake = () => { clearTimeout(t); resolve(true); };
      const t = setTimeout(() => { s.idleWaiters.delete(wake); resolve(false); }, graceMs);
      t.unref?.();
      s.idleWaiters.add(wake);
    });
  }

  function runOnServer(text, timeoutMs, job, ctx) {
    return new Promise((resolve) => {
      const dir = replyDir();
      const wav = join(dir, 'reply.wav');
      const started = Date.now();
      let settled = false; let timer = null; let owner = null; let clockStart = 0; let extendedFor = null; const id = `r${++seq}`;
      const done = (value) => {
        if (settled) return; settled = true; clearTimeout(timer); job.onCancel = null;
        if (owner && !owner.dead && owner.inflight.has(id)) {
          if (value.reason === 'kokoro_ane_timeout') {
            // The server answers requests in order and keeps working on a timed-out one. Keep listening:
            // a LATE answer is logged (it proves the voice is alive, just slow). Its folder stays in the
            // session cache — the server is still writing into it — and goes when the app quits.
            owner.pending.set(id, (ev) => {
              owner.served += 1;
              log({ event: 'late_synthesized', ok: ev.event === 'synthesized', reason: ev.reason ? String(ev.reason).slice(0, 60) : undefined, lateByMs: Date.now() - clockStart - (value.deadlineMs || timeoutMs), serverMs: ev.ms });
            });
          } else owner.pending.set(id, () => { owner.served += 1; }); // cancelled: drain its answer quietly
        } else owner?.pending.delete(id);
        resolve({ ...value, wallMs: Date.now() - started });
      };
      job.onCancel = () => done({ ok: false, reason: 'speech_cancelled' });
      ensureServer().then(async (ok) => {
        if (settled) return;
        if (!ok || !server) { done({ ok: false, reason: 'kokoro_ane_server_unavailable' }); return; }
        owner = server;
        // A request the server is still finishing (timed out or cancelled earlier) is queue time for this job.
        if (owner.inflight.size) {
          const outstanding = owner.inflight.size;
          const idle = await waitIdle(owner, timeoutMs);
          if (settled) return;
          if (!idle) log({ event: 'queue_wait_grace_expired', outstanding, graceMs: timeoutMs });
          if (owner.dead || server !== owner) { done({ ok: false, reason: 'server_exit' }); return; }
        }
        // The deadline covers synthesis only; a (one-time) model load has its own bound above.
        // COMPILE-PHASE-AWARE: the first request on a freshly loaded server also pays the first Neural
        // Engine prediction, which pages the model in. Normally ~2 s, but under swap it ran past the 12 s
        // reply cap (2026-09-28 07:54Z: server_ready loadMs 40611, then warm_failed kokoro_ane_timeout at
        // 52773 ms = 12.0 s after ready) and that one miss left the whole session unarmed. That first pass
        // counts as LOADING: its soft deadline extends while the process lives, up to firstSynthMs.
        // PROGRESS-EXTENDED DEADLINE: otherwise the soft deadline (the reply cap) extends only while progress
        // is observed — the server still loading, the server answering an earlier request during this one,
        // or the previous piece of THIS reply finishing recently — up to hardFactor x soft. A silent or hung
        // job with no such progress dies at the soft deadline.
        const soft = timeoutMs;
        const firstPass = owner.served === 0;
        const hard = firstPass ? Math.max(soft, firstSynthMs) : Math.round(soft * hardFactor);
        const recentMs = Number(o.progressWindowMs) > 0 ? Number(o.progressWindowMs) : 2 * soft;
        const step = Math.max(50, Math.round(soft / 4));
        clockStart = Date.now();
        const progress = () => {
          if (owner.dead) return null;
          if (!owner.isReady || owner.served === 0) return 'server_loading';
          if (owner.lastAnswerAt > clockStart) return 'server_answering';
          if (ctx?.lastPieceDoneAt && Date.now() - ctx.lastPieceDoneAt < recentMs) return 'previous_piece_recent';
          return null;
        };
        const check = () => {
          const elapsed = Date.now() - clockStart;
          const why = elapsed < hard ? progress() : null;
          if (!why) {
            done({ ok: false, reason: 'kokoro_ane_timeout', deadlineMs: elapsed });
            if (extendedFor) log({ event: 'deadline_expired', softMs: soft, hardMs: hard, elapsedMs: elapsed, extendedFor, hardCap: elapsed >= hard });
            return;
          }
          if (extendedFor !== why) { extendedFor = why; log({ event: 'deadline_extended', reason: why, softMs: soft, hardMs: hard, elapsedMs: elapsed }); }
          timer = setTimeout(check, Math.max(1, Math.min(step, hard - elapsed)));
        };
        timer = setTimeout(check, soft);
        owner.pending.set(id, (ev) => {
          owner.served += 1;
          if (ev.event !== 'synthesized' || !existsSync(wav)) { done({ ok: false, reason: ev.reason ? String(ev.reason).slice(0, 60) : 'kokoro_ane_no_audio' }); return; }
          const info = wavInfo(wav);
          // With the audio gate on, the gate judges silence / non-finite audio (and retries it in the same voice).
          if (!info || !(info.samples > 0) || (!gateEnabled && !(info.rms > 0.001))) { done({ ok: false, reason: 'kokoro_ane_no_audio' }); return; }
          done({ ok: true, wav, dir, info, synthMs: Date.now() - clockStart });
        });
        try { owner.inflight.add(id); owner.proc.stdin.write(JSON.stringify({ id, text, out: wav, voice }) + '\n'); }
        catch { owner.inflight.delete(id); done({ ok: false, reason: 'kokoro_ane_server_write_failed' }); }
      });
    });
  }

  function runCli(text, timeoutMs, job) {
    return new Promise((resolve) => {
      const dir = replyDir();
      const wav = join(dir, 'reply.wav');
      const started = Date.now();
      let settled = false;
      let child = null;
      let timer = null;
      const done = (value) => {
        if (settled) return; settled = true; clearTimeout(timer); job.onCancel = null;
        resolve({ ...value, wallMs: Date.now() - started });
      };
      try {
        child = spawn(executable, ['tts', text, '--output', wav, '--voice', voice], {
          env: { HOME: homedir(), TMPDIR: tmpdir(), PATH: process.env.PATH || '/usr/bin:/bin' },
          stdio: ['ignore', 'ignore', 'ignore'],
        });
      } catch { done({ ok: false, reason: 'kokoro_ane_spawn_failed' }); return; }
      timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* exited */ } done({ ok: false, reason: 'kokoro_ane_timeout' }); }, timeoutMs);
      job.onCancel = () => { try { child.kill('SIGKILL'); } catch { /* exited */ } done({ ok: false, reason: 'speech_cancelled' }); };
      child.once('error', () => done({ ok: false, reason: 'kokoro_ane_spawn_failed' }));
      child.once('close', (code) => {
        if (settled) return;
        if (code !== 0 || !existsSync(wav) || statSync(wav).size < 44) { done({ ok: false, reason: 'kokoro_ane_no_audio' }); return; }
        const info = wavInfo(wav);
        // With the audio gate on, the gate judges silence / non-finite audio (and retries it in the same voice).
        if (!info || !(info.samples > 0) || (!gateEnabled && !(info.rms > 0.001))) { done({ ok: false, reason: 'kokoro_ane_no_audio' }); return; }
        done({ ok: true, wav, dir, info });
      });
    });
  }

  // Queue one synthesis on the lane. It resolves at once on cancel (queued or running); `ctx` groups the jobs
  // of one reply (its stream cancels them together; its lastPieceDoneAt is progress for the next piece).
  function run(text, timeoutMs = timeoutFor(text), ctx = null) {
    return new Promise((resolve) => {
      const job = { settled: false, onCancel: null, enqueuedAt: Date.now() };
      const finish = (value) => {
        if (job.settled) return; job.settled = true;
        jobs.delete(job); ctx?.jobs?.delete(job);
        resolve(value);
      };
      job.cancel = () => { if (job.onCancel) job.onCancel(); else finish({ ok: false, reason: 'speech_cancelled', wallMs: Date.now() - job.enqueuedAt }); };
      jobs.add(job); ctx?.jobs?.add(job);
      lane.push(async () => {
        if (job.settled) return;
        const queueWaitMs = Date.now() - job.enqueuedAt;
        const r = await (useServer() ? runOnServer(text, timeoutMs, job, ctx) : runCli(text, timeoutMs, job));
        finish({ ...r, queueWaitMs, wallMs: (r.wallMs || 0) + queueWaitMs });
      });
      pump();
    });
  }

  // ── Conditioned + streamed synthesis ────────────────────────────────────────────────────────────────
  const GATE_REJECT = /^audio_gate_rejected:/;
  const buildResult = (request, info, wav, extra = {}) => ({
    responseId: request.responseId, cueId: request.cueId, sequence: request.sequence,
    sampleRate: info.sampleRate, channels: info.channels, durationMs: info.durationMs,
    samples: info.samples, rms: info.rms, runtimeVersion: 'kokoro-ane', modelDigest: 'fluidaudio-kokoro-82m-coreml',
    voice, wavPath: wav, ...extra,
  });
  const joinFiles = (paths, out) => (gateEnabled ? joinWavFiles(paths, out, { crossfadeMs: gateOpts.crossfadeMs }) : (concatWavs(paths, out) ? wavInfo(out) : null));
  // Only finished pieces are removed, once joined or rejected: the server has answered, so nothing writes there.
  const dropParts = (parts) => { for (const p of parts) { try { rmSync(p.dir, { recursive: true, force: true }); } catch { /* owned temp */ } } };
  const skipPiece = (request, index, text, reason) => {
    log({ event: 'speech_stream', phase: 'piece_skipped', index, reason, chars: text.length, shownAsText: true });
    try { o.onPieceSkipped?.({ index, text, reason, cueId: request.cueId, responseId: request.responseId }); } catch { /* presentation only */ }
  };

  // Voice ONE piece into ONE file. A piece the model rejects as too many phonemes (numbers, dates and
  // symbols expand when spoken) is halved (bounded) and the halves joined, instead of failing the reply.
  async function voicePieceFile(piece, ctx, perRun, depth = 0) {
    const part = await run(piece, perRun(piece), ctx);
    if (part.ok || !(isPhonemeOverflow(part.reason) && depth < 4 && piece.length >= 24)) return part;
    const halves = splitForKokoro(piece, Math.ceil(piece.length / 2));
    if (halves.length < 2) return part;
    log({ event: 'phoneme_overflow_split', chars: piece.length, pieces: halves.length, depth });
    const got = [];
    for (const h of halves) {
      const r = await voicePieceFile(h, ctx, perRun, depth + 1);
      if (!r.ok) { dropParts(got); return r; }
      got.push(r);
    }
    const dir = replyDir(); const wav = join(dir, 'reply.wav');
    const info = joinFiles(got.map((p) => p.wav), wav);
    dropParts(got);
    return info ? { ok: true, wav, dir, info } : { ok: false, reason: 'kokoro_ane_join_failed' };
  }

  // Voice + gate one piece. A piece the AUDIO GATE rejects is voiced again in the SAME voice (attempts=2);
  // the piece stream passes attempts=1 because it owns the retry itself. Never another voice.
  async function gatedPiece(piece, ctx, perRun, { attempts = 2, index = 0 } = {}) {
    let last = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      const r = await voicePieceFile(piece, ctx, perRun);
      if (!r.ok) return r;
      ctx.lastPieceDoneAt = Date.now();
      if (!gateEnabled) return r;
      const g = conditionWavFile(r.wav, piece, gateOpts);
      if (g.ok) return { ...r, info: g.info, gate: g.stats };
      last = { ok: false, reason: `audio_gate_rejected:${g.reason}`, gate: g.stats };
      log({ event: 'audio_gate_rejected', reason: g.reason, index, attempt, chars: piece.length, voice, ...g.stats, retrySameVoice: attempt < attempts });
      dropParts([r]);
    }
    return last;
  }

  async function synthesizeConditioned(text, request, perRun) {
    const started = Date.now();
    const ctx = { jobs: new Set(), lastPieceDoneAt: 0 };
    // Only a genuinely LONG reply is streamed. A short line (the 90-char startup status, a one-sentence
    // answer) split in two paid a 5.2 s mid-sentence gap under swap waiting for its second piece
    // (2026-09-28 live log) — one synthesis is faster and has no seam. Stream at >= 160 chars or 3+ sentences.
    const streamMinChars = Number.isFinite(o.streamMinChars) ? o.streamMinChars : 160;
    const longEnough = text.length >= streamMinChars || (streamMinChars > 0 && (text.match(/[.!?](?:\s|$)/g) || []).length >= 3);
    const plan = streamEnabled && longEnough ? splitForStream(text, { max: KOKORO_CHUNK_CHARS }) : splitForKokoro(text);
    if (!plan.length) return { ok: false, reason: 'empty_text' };
    const fail = (reason) => { log({ event: 'synth_failed', reason, wallMs: Date.now() - started }); return { ok: false, reason }; };
    const stopped = (r) => r.reason === 'speech_cancelled' || disposed;
    if (streamEnabled && plan.length >= 2) {
      // The opening piece: voiced (gate retry included) before anything is returned. A synthesis failure
      // here fails the reply (the same-voice retry wrapper owns it); a piece the gate rejects twice is
      // skipped and the next piece opens the reply instead.
      let first = null; let next = 0; let lastReject = null;
      while (next < plan.length && !first) {
        const index = next; const pieceText = plan[next]; next += 1;
        const r = await gatedPiece(pieceText, ctx, perRun, { attempts: 2, index });
        if (r.ok) { first = { ...r, text: pieceText }; break; }
        if (stopped(r)) return { ok: false, reason: disposed ? 'disposed' : 'speech_cancelled' };
        if (!GATE_REJECT.test(r.reason)) return fail(r.reason);
        lastReject = r; skipPiece(request, index, pieceText, r.reason);
      }
      if (!first) return fail(lastReject?.reason || 'kokoro_ane_no_audio');
      const rest = plan.slice(next);
      const firstMs = first.info.durationMs;
      // SLOWER THAN REAL TIME → HOLD, DON'T STREAM. When the opening piece took longer to voice than it
      // lasts (live 2026-09-28: 10.9 s to voice 5.2 s under swap), piece 2 can't be ready when piece 1
      // ends: the operator hears a clear sentence, then silence ("speaks clearly then dies"). Voice the
      // rest first and play ONE continuous reply — one longer wait up front, never a gap mid-answer.
      const rtf = (Date.now() - started) / Math.max(1, firstMs);
      const maxRtf = Number.isFinite(o.streamMaxRtf) ? o.streamMaxRtf : 1.0;
      if (rest.length && rtf > maxRtf) {
        log({ event: 'speech_stream', phase: 'hold_for_whole', rtf: Math.round(rtf * 100) / 100, pieces: plan.length });
        const parts = [first];
        for (let k = 0; k < rest.length; k += 1) {
          const index = next + k;
          const r = await gatedPiece(rest[k], ctx, perRun, { attempts: 2, index });
          if (r.ok) { parts.push(r); continue; }
          if (stopped(r)) { dropParts(parts); return { ok: false, reason: disposed ? 'disposed' : 'speech_cancelled' }; }
          if (!GATE_REJECT.test(r.reason)) { dropParts(parts); return fail(r.reason); }
          skipPiece(request, index, rest[k], r.reason);
        }
        let whole = parts[0];
        if (parts.length > 1) {
          const dir = replyDir(); const wav = join(dir, 'reply.wav');
          const info = joinFiles(parts.map((p) => p.wav), wav);
          if (!info) { dropParts(parts); return fail('kokoro_ane_join_failed'); }
          dropParts(parts);
          whole = { ok: true, wav, dir, info };
        }
        log({ event: 'synthesized', wallMs: Date.now() - started, audioMs: whole.info.durationMs, held: true });
        return { ok: true, result: buildResult(request, whole.info, whole.wav, { synthesisLatencyMs: Date.now() - started }), wavPath: whole.wav, tempArtifact: null };
      }
      if (rest.length) {
        const estimatedTotalMs = Math.round(firstMs + (firstMs / Math.max(1, first.text.length)) * rest.join(' ').length);
        const stream = createPieceStream({
          texts: rest, startedAt: started, estimatedTotalMs, abandonMs: o.streamAbandonMs,
          synthPiece: (t, { index }) => gatedPiece(t, ctx, perRun, { attempts: 1, index }),
          cancelInFlight: () => { for (const j of [...ctx.jobs]) j.cancel(); },
          log: (d) => log(d),
          onSkip: ({ index, text: t, reason }) => { try { o.onPieceSkipped?.({ index, text: t, reason, cueId: request.cueId, responseId: request.responseId }); } catch { /* presentation only */ } },
          onClose: () => { streams.delete(stream); armIdle(); },
        });
        streams.add(stream);
        stream.begin(); // voice piece 2 while piece 1 plays
        log({ event: 'speech_stream', phase: 'first_piece', pieces: plan.length, firstChars: first.text.length, synthMs: Date.now() - started, audioMs: firstMs, queueWaitMs: first.queueWaitMs || 0 });
        const result = buildResult(request, first.info, first.wav, { synthesisLatencyMs: Date.now() - started, streaming: true, streamPieces: plan.length, estimatedTotalMs });
        // Non-enumerable: receipts and logs that serialize the result never try to serialize a live stream.
        Object.defineProperty(result, 'stream', { value: stream, enumerable: false });
        return { ok: true, result, wavPath: first.wav, tempArtifact: null };
      }
      log({ event: 'synthesized', wallMs: Date.now() - started, audioMs: firstMs, queueWaitMs: first.queueWaitMs || 0 });
      return { ok: true, result: buildResult(request, first.info, first.wav, { synthesisLatencyMs: Date.now() - started }), wavPath: first.wav, tempArtifact: null };
    }
    // One piece, or streaming off: voice every piece (gated), then ONE crossfaded WAV.
    const parts = []; let lastReject = null;
    for (let index = 0; index < plan.length; index += 1) {
      const r = await gatedPiece(plan[index], ctx, perRun, { attempts: 2, index });
      if (r.ok) { parts.push(r); continue; }
      if (stopped(r)) { dropParts(parts); return { ok: false, reason: disposed ? 'disposed' : 'speech_cancelled' }; }
      if (!GATE_REJECT.test(r.reason)) { dropParts(parts); return fail(r.reason); }
      lastReject = r; skipPiece(request, index, plan[index], r.reason);
    }
    if (!parts.length) return fail(lastReject?.reason || 'kokoro_ane_no_audio');
    let out = parts[0];
    if (parts.length > 1) {
      const dir = replyDir(); const wav = join(dir, 'reply.wav');
      const info = joinFiles(parts.map((p) => p.wav), wav);
      if (!info) return fail('kokoro_ane_join_failed');
      dropParts(parts);
      out = { ok: true, wav, dir, info };
      log({ event: 'chunked', pieces: parts.length, chars: text.length, crossfadeMs: gateEnabled ? gateOpts.crossfadeMs : 0, ...(lastReject ? { skipped: plan.length - parts.length } : {}) });
    }
    if (text.length <= SHORT_TEXT && clipCache.size < 32 && !lastReject) {
      try { const keep = join(clipDir(), `clip-${clipCache.size}.wav`); copyFileSync(out.wav, keep); clipCache.set(text, { wav: keep, info: out.info }); } catch { /* cache is an optimization */ }
    }
    log({ event: 'synthesized', wallMs: Date.now() - started, audioMs: out.info.durationMs, queueWaitMs: out.queueWaitMs || 0 });
    return { ok: true, result: buildResult(request, out.info, out.wav, { synthesisLatencyMs: Date.now() - started }), wavPath: out.wav, tempArtifact: null };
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
      if (r.ok && !force) {
        for (const phrase of o.precache || []) {
          if (clipCache.has(phrase) || phrase.length > SHORT_TEXT) continue;
          const clip = await run(phrase);
          if (!clip.ok) continue;
          if (gateEnabled && !conditionWavFile(clip.wav, phrase, gateOpts).ok) continue;
          try { const keep = join(clipDir(), `clip-${clipCache.size}.wav`); copyFileSync(clip.wav, keep); clipCache.set(phrase, { wav: keep, info: clip.info }); } catch { /* optimization */ }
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
        // Nothing deletes a played file during the session any more, so the cached clip is handed out as is.
        const wav = cached.wav;
        log({ event: 'synthesized', wallMs: 0, audioMs: cached.info.durationMs, cached: true });
        return { ok: true, wavPath: wav, tempArtifact: null, result: {
          responseId: request.responseId, cueId: request.cueId, sequence: request.sequence,
          sampleRate: cached.info.sampleRate, channels: cached.info.channels, durationMs: cached.info.durationMs,
          samples: cached.info.samples, rms: cached.info.rms, runtimeVersion: 'kokoro-ane', modelDigest: 'fluidaudio-kokoro-82m-coreml',
          synthesisLatencyMs: 0, voice, wavPath: wav } };
      }
      const perRun = (t) => (Number(request.timeoutMs) > 0 ? Number(request.timeoutMs) : timeoutFor(t));
      if (makeRoom && !firstReplyRoomChecked) {
        firstReplyRoomChecked = true;
        await bounded(Promise.resolve().then(() => makeRoom('before_first_reply')), makeRoomCapMs);
        if (disposed) return { ok: false, reason: 'disposed' };
      }
      if (streamEnabled || gateEnabled) return synthesizeConditioned(text, request, perRun);
      // LEGACY whole-reply path (stream and gate both off): unchanged behaviour.
      // Voice each piece in turn; any failure fails the reply (the caller shows it as text). A piece the model
      // rejects as too many phonemes (numbers, dates and symbols expand when spoken) is halved and retried
      // instead of failing the whole reply and tripping the breaker.
      const started = Date.now(); const parts = [];
      // Only the finished PIECES of a chunked reply are removed, once they are joined into one file: each
      // piece's write has completed and nothing else holds its path. A reply's own folder is never removed.
      const cleanup = () => { for (const p of parts) { try { rmSync(p.dir, { recursive: true, force: true }); } catch { /* owned temp */ } } };
      let halved = 0;
      const voicePiece = async (piece, depth) => {
        const part = await run(piece, perRun(piece));
        if (part.ok) { parts.push(part); return null; }
        if (isPhonemeOverflow(part.reason) && depth < 4 && piece.length >= 24) {
          const halves = splitForKokoro(piece, Math.ceil(piece.length / 2));
          if (halves.length >= 2) {
            halved += 1;
            log({ event: 'phoneme_overflow_split', chars: piece.length, pieces: halves.length, depth });
            for (const h of halves) { const failed = await voicePiece(h, depth + 1); if (failed) return failed; }
            return null;
          }
        }
        return part;
      };
      let r = null;
      for (const chunk of splitForKokoro(text)) {
        const failed = await voicePiece(chunk, 0);
        if (failed) { r = failed; break; }
      }
      if (!r && parts.length === 1) r = parts[0];
      else if (!r) {
        const dir = replyDir();
        const wav = join(dir, 'reply.wav');
        const joined = concatWavs(parts.map((p) => p.wav), wav);
        if (joined) cleanup();
        const info = joined ? wavInfo(wav) : null;
        r = info ? { ok: true, wav, dir, info, wallMs: Date.now() - started } : { ok: false, reason: 'kokoro_ane_join_failed', wallMs: Date.now() - started };
        if (r.ok) log({ event: 'chunked', pieces: parts.length, chars: text.length, ...(halved ? { halved } : {}) });
      }
      if (r.ok && text.length <= SHORT_TEXT && clipCache.size < 32) {
        try { const keep = join(clipDir(), `clip-${clipCache.size}.wav`); copyFileSync(r.wav, keep); clipCache.set(text, { wav: keep, info: r.info }); } catch { /* cache is an optimization */ }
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
    /** Whether the resident server is loaded right now (diagnostics, the voice pipeline). */
    get loaded() { return Boolean(server && !server.dead); },
    /**
     * Stop the resident server NOW if it is idle — the voice pipeline's "speak → release TTS" (voice-pipeline.mjs).
     * Busy (a reply still voicing, streaming, or being answered) → not released. Never disposes: the next reply
     * loads it again. The cached clips are kept.
     */
    release({ reason = 'release' } = {}) {
      if (disposed) return { released: false, why: 'disposed' };
      return releaseServer(reason);
    },
    // Barge-in / cancel: every live stream and every queued or running synthesis stops NOW.
    cancel() {
      for (const s of [...streams]) s.cancel('cancelled');
      for (const j of [...jobs]) j.cancel();
    },
    dispose() {
      disposed = true;
      clearIdle();
      for (const s of [...streams]) s.cancel('disposed');
      for (const j of [...jobs]) j.cancel();
      try { server?.proc?.kill('SIGTERM'); } catch { /* already gone */ }
      server = null;
      // The clip files belong to the app session and are removed with it on quit (tts-session-cache.mjs).
      clipCache.clear();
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
    release(...args) { return primary.release ? primary.release(...args) : { released: false, why: 'no_release' }; },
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
      // The audio gate already voiced the rejected piece twice in this voice; a third pass is a loop, not a retry.
      if (/^audio_gate_rejected:/.test(String(first?.reason || ''))) { note({ event: 'reply_voice_unavailable', reason: first.reason, shownAsText: true }); return first; }
      note({ event: 'reply_voice_retry', reason: first?.reason || 'unknown', timeoutMs: retryTimeoutMs });
      const second = await primary.synthesize({ ...input, request: { ...(input.request || {}), timeoutMs: retryTimeoutMs } });
      if (second?.ok || ['speech_cancelled', 'disposed'].includes(second?.reason)) return second;
      note({ event: 'reply_voice_unavailable', reason: second?.reason || 'unknown', shownAsText: true });
      return second;
    },
    cancel: (...a) => primary.cancel?.(...a),
    release: (...a) => (primary.release ? primary.release(...a) : { released: false, why: 'no_release' }),
    dispose: (...a) => primary.dispose?.(...a),
  };
}
