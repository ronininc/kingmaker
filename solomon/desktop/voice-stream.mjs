import { readFileSync, writeFileSync } from 'node:fs';

// SENTENCE-STREAMED SPEECH for the device's one reply voice (Kokoro on the Neural Engine).
//
// A multi-sentence reply used to be voiced whole (every piece synthesized, then joined into one WAV) before
// the first word played, so time to first audio grew with the length of the answer. Here the reply is cut
// into speakable pieces; the first is voiced and played at once, and while it plays the NEXT piece is voiced
// (one ahead, never more, so the 8 GB host is not asked to hold a backlog of Neural Engine jobs).
//
// Every piece passes an AUDIO GATE before it is played (non-finite samples, near silence, hard clipping and
// an impossible speech rate are rejected; good audio is trimmed and peak-normalized) and is shaped for clean
// seams (edge silence trimmed to a short pad, raised-cosine fades so a piece never starts or stops on a
// click; a joined reply crossfades its pieces).
//
// Pure helpers + two small state machines (the look-ahead piece stream and the streamed player). The Kokoro
// runner (kokoro-ane-tts.mjs) produces the stream; the playback owner (packaged-speech-live-runners.mjs)
// consumes it. Written for this runtime; no third-party code.

// ── WAV I/O ─────────────────────────────────────────────────────────────────────────────────────────────
/** Parse a PCM/float WAV into interleaved float samples in [-1, 1] (non-finite values preserved for the gate). */
export function parsePcmWav(b) {
  if (!b || b.length < 44 || b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') return null;
  let off = 12; let fmt = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ' && off + 24 <= b.length) {
      let format = b.readUInt16LE(off + 8);
      // WAVE_FORMAT_EXTENSIBLE: the real format is the first two bytes of the sub-format GUID.
      if (format === 0xfffe && size >= 40 && off + 34 <= b.length) format = b.readUInt16LE(off + 32);
      fmt = { format, channels: Math.max(1, b.readUInt16LE(off + 10)), sampleRate: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    }
    if (id === 'data' && fmt) {
      const start = off + 8; const end = Math.min(b.length, start + size);
      const bps = fmt.bits / 8;
      if (!(bps >= 1)) return null;
      const n = Math.floor((end - start) / bps);
      const samples = new Float32Array(n);
      for (let i = 0; i < n; i += 1) {
        const p = start + i * bps;
        let v;
        if (fmt.format === 3) v = fmt.bits === 64 ? b.readDoubleLE(p) : b.readFloatLE(p);
        else if (fmt.bits === 16) v = b.readInt16LE(p) / 32768;
        else if (fmt.bits === 24) v = b.readIntLE(p, 3) / 8388608;
        else if (fmt.bits === 32) v = b.readInt32LE(p) / 2147483648;
        else if (fmt.bits === 8) v = (b.readUInt8(p) - 128) / 128;
        else return null;
        samples[i] = v;
      }
      return { sampleRate: fmt.sampleRate, channels: fmt.channels, samples, frames: Math.floor(n / fmt.channels) };
    }
    off += 8 + size + (size % 2);
  }
  return null;
}

export function readPcmWav(path) {
  try { return parsePcmWav(readFileSync(path)); } catch { return null; }
}

/** Write interleaved float samples as 16-bit PCM (clamped; a non-finite sample is written as silence). */
export function encodePcm16Wav(samples, sampleRate, channels = 1) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i += 1) {
    const v = Number.isFinite(samples[i]) ? Math.max(-1, Math.min(1, samples[i])) : 0;
    data.writeInt16LE(Math.round(v < 0 ? v * 32768 : v * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * channels * 2, 28); h.writeUInt16LE(channels * 2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

export function writePcm16Wav(path, samples, sampleRate, channels = 1) {
  writeFileSync(path, encodePcm16Wav(samples, sampleRate, channels));
}

const dbfs = (x) => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const fromDb = (db) => 10 ** (db / 20);
const round1 = (x) => (Number.isFinite(x) ? Math.round(x * 10) / 10 : x);

function pcmInfo(pcm) {
  let sum = 0;
  for (let i = 0; i < pcm.samples.length; i += 1) sum += pcm.samples[i] * pcm.samples[i];
  const frames = Math.floor(pcm.samples.length / pcm.channels);
  return {
    sampleRate: pcm.sampleRate, channels: pcm.channels, samples: frames,
    durationMs: Math.round((frames / pcm.sampleRate) * 1000),
    rms: pcm.samples.length ? Math.sqrt(sum / pcm.samples.length) : 0,
  };
}

// ── AUDIO GATE ──────────────────────────────────────────────────────────────────────────────────────────
// Thresholds. Speech rate: English conversational speech lands near 13-16 characters per second; Kokoro at
// its default speed measured inside that band. Under 8 means the model babbled/stalled, over 25 means the
// audio is truncated for its text. Digits expand when spoken ("2026" → "twenty twenty-six"), so the
// too-slow check counts a digit as ~4 spoken characters; the too-fast check uses the raw text.
export const AUDIO_GATE = Object.freeze({
  silenceDbfs: -50,       // whole-piece RMS under this = near silence
  clipLevel: 0.999,       // |sample| at or above this counts as full scale
  maxClipFraction: 0.01,  // more than 1% of samples at full scale = severe clipping
  minCharsPerSec: 8,
  maxCharsPerSec: 25,
  minCharsForRate: 12,    // a 3-word piece has too much timing variance to judge its rate
  trimDbfs: -40,          // edge frames quieter than this are trimmed…
  keepMs: 40,             // …down to this much pad
  fadeMs: 40,             // raised-cosine fade at each edge (no click at a seam)
  targetPeakDbfs: -2,     // peak normalization target
  maxGainDb: 20,          // never boost a piece more than this
  frameMs: 10,
  crossfadeMs: 40,        // joined pieces overlap this much
});

/** Characters the rate check counts: raw (collapsed whitespace) and a digit-expanded estimate. */
export function spokenLength(text) {
  const raw = String(text || '').replace(/\s+/g, ' ').trim();
  const digits = (raw.match(/\d/g) || []).length;
  return { raw: raw.length, expanded: raw.length + digits * 3 };
}

function frameLevels(pcm, frameLen) {
  const ch = pcm.channels; const frames = Math.floor(pcm.samples.length / ch);
  const out = [];
  for (let f = 0; f < frames; f += frameLen) {
    const end = Math.min(frames, f + frameLen); let sum = 0; let n = 0;
    for (let i = f * ch; i < end * ch; i += 1) { sum += pcm.samples[i] * pcm.samples[i]; n += 1; }
    out.push(n ? Math.sqrt(sum / n) : 0);
  }
  return out;
}

/**
 * Gate one piece and, when it passes, condition it: trim edge silence to a short pad, peak-normalize
 * (frames under the silence floor are never boosted), raised-cosine fade both edges.
 * @returns {{ok: true, pcm, stats} | {ok: false, reason: string, stats}}
 */
export function gateAndConditionPcm(pcm, text, options = {}) {
  const o = { ...AUDIO_GATE, ...options };
  if (!pcm || !pcm.samples || pcm.samples.length === 0 || !(pcm.sampleRate > 0)) return { ok: false, reason: 'no_audio', stats: {} };
  const s = pcm.samples; const ch = pcm.channels || 1; const sr = pcm.sampleRate;
  let nonFinite = 0; let sum = 0; let peak = 0; let clipped = 0;
  for (let i = 0; i < s.length; i += 1) {
    const v = s[i];
    if (!Number.isFinite(v)) { nonFinite += 1; continue; }
    const a = Math.abs(v);
    sum += v * v; if (a > peak) peak = a; if (a >= o.clipLevel) clipped += 1;
  }
  const rmsDbfs = dbfs(Math.sqrt(sum / s.length));
  const clipFraction = clipped / s.length;
  const stats = { rmsDbfs: round1(rmsDbfs), peakDbfs: round1(dbfs(peak)), clipFraction: Math.round(clipFraction * 10000) / 10000 };
  if (nonFinite > 0) return { ok: false, reason: 'non_finite', stats: { ...stats, nonFinite } };
  if (!(rmsDbfs >= o.silenceDbfs)) return { ok: false, reason: 'silent', stats };
  if (clipFraction > o.maxClipFraction) return { ok: false, reason: 'clipped', stats };

  // Trim edge silence (frame RMS under trimDbfs), keeping keepMs of pad on each side.
  const frameLen = Math.max(1, Math.round((sr * o.frameMs) / 1000));
  const levels = frameLevels(pcm, frameLen);
  const trimLin = fromDb(o.trimDbfs);
  let firstF = levels.findIndex((l) => l >= trimLin);
  let lastF = levels.length - 1 - [...levels].reverse().findIndex((l) => l >= trimLin);
  const totalFrames = Math.floor(s.length / ch);
  if (firstF < 0) { firstF = 0; lastF = levels.length - 1; } // nothing loud enough to anchor a trim: leave it whole
  const keep = Math.round((sr * o.keepMs) / 1000);
  const startF = Math.max(0, firstF * frameLen - keep);
  const endF = Math.min(totalFrames, (lastF + 1) * frameLen + keep);
  const speechSec = (endF - startF) / sr;
  stats.trimmedHeadMs = Math.round((startF / sr) * 1000);
  stats.trimmedTailMs = Math.round(((totalFrames - endF) / sr) * 1000);

  const len = spokenLength(text);
  if (len.raw >= o.minCharsForRate && speechSec > 0) {
    const fast = len.raw / speechSec; const slow = len.expanded / speechSec;
    stats.charsPerSec = round1(fast);
    if (fast > o.maxCharsPerSec) return { ok: false, reason: 'rate_fast', stats };
    if (slow < o.minCharsPerSec) return { ok: false, reason: 'rate_slow', stats };
  }

  const out = s.slice(startF * ch, endF * ch);
  // Peak normalization with a silence floor: a frame whose level is under the floor keeps unity gain (at
  // most), so breaths and room noise are never lifted. Per-frame gains are interpolated so a gain change
  // never lands as a step.
  let tPeak = 0; for (let i = 0; i < out.length; i += 1) tPeak = Math.max(tPeak, Math.abs(out[i]));
  const g = tPeak > 0 ? Math.min(fromDb(o.targetPeakDbfs) / tPeak, fromDb(o.maxGainDb)) : 1;
  const floorLin = fromDb(o.silenceDbfs);
  const outFrames = Math.floor(out.length / ch);
  const fl = frameLevels({ samples: out, channels: ch }, frameLen);
  const gains = fl.map((l) => (l < floorLin ? Math.min(g, 1) : g));
  for (let f = 0; f < outFrames; f += 1) {
    const pos = f / frameLen - 0.5; const k = Math.max(0, Math.min(gains.length - 1, Math.floor(pos)));
    const k2 = Math.min(gains.length - 1, k + 1); const t = Math.max(0, Math.min(1, pos - k));
    const gain = gains[k] * (1 - t) + gains[k2] * t;
    for (let c = 0; c < ch; c += 1) out[f * ch + c] *= gain;
  }
  // Raised-cosine fades at both edges: a piece starts and ends at zero, so a seam is never a click.
  const fade = Math.min(Math.floor(outFrames / 2), Math.round((sr * o.fadeMs) / 1000));
  for (let f = 0; f < fade; f += 1) {
    const w = 0.5 - 0.5 * Math.cos((Math.PI * f) / fade);
    for (let c = 0; c < ch; c += 1) { out[f * ch + c] *= w; out[(outFrames - 1 - f) * ch + c] *= w; }
  }
  stats.gainDb = round1(dbfs(g));
  const result = { sampleRate: sr, channels: ch, samples: out };
  stats.durationMs = pcmInfo(result).durationMs;
  return { ok: true, pcm: result, stats };
}

/** Gate + condition a WAV file in place. A rejected file is left untouched. */
export function conditionWavFile(path, text, options = {}) {
  const pcm = readPcmWav(path);
  const g = gateAndConditionPcm(pcm, text, options);
  if (!g.ok) return g;
  try { writePcm16Wav(path, g.pcm.samples, g.pcm.sampleRate, g.pcm.channels); } catch { return { ok: false, reason: 'write_failed', stats: g.stats }; }
  return { ok: true, info: pcmInfo(g.pcm), stats: g.stats };
}

// ── SEAMS ───────────────────────────────────────────────────────────────────────────────────────────────
/** Join same-format pieces with a short linear crossfade (default 40 ms) at each seam. */
export function crossfadeJoin(pieces, crossfadeMs = AUDIO_GATE.crossfadeMs) {
  const list = pieces.filter((p) => p && p.samples && p.samples.length);
  if (!list.length) return null;
  const { sampleRate, channels } = list[0];
  if (list.some((p) => p.sampleRate !== sampleRate || (p.channels || 1) !== channels)) return null;
  const xf = Math.round((sampleRate * crossfadeMs) / 1000);
  let total = list[0].samples.length;
  const overlaps = [];
  for (let i = 1; i < list.length; i += 1) {
    const ov = Math.min(xf, Math.floor(list[i - 1].samples.length / channels / 2), Math.floor(list[i].samples.length / channels / 2));
    overlaps.push(ov); total += list[i].samples.length - ov * channels;
  }
  const out = new Float32Array(total);
  out.set(list[0].samples, 0);
  let cursor = list[0].samples.length;
  for (let i = 1; i < list.length; i += 1) {
    const b = list[i].samples; const ov = overlaps[i - 1];
    const start = cursor - ov * channels;
    for (let f = 0; f < ov; f += 1) {
      const w = (f + 0.5) / ov;
      for (let c = 0; c < channels; c += 1) { const k = start + f * channels + c; out[k] = out[k] * (1 - w) + b[f * channels + c] * w; }
    }
    out.set(b.subarray(ov * channels), cursor);
    cursor = start + b.length;
  }
  return { sampleRate, channels, samples: out };
}

/** Join WAV files into one (crossfaded) 16-bit WAV; returns its info, or null when they cannot be joined. */
export function joinWavFiles(paths, outPath, { crossfadeMs = AUDIO_GATE.crossfadeMs } = {}) {
  const pcms = paths.map(readPcmWav);
  if (pcms.some((p) => !p)) return null;
  const joined = crossfadeJoin(pcms, crossfadeMs);
  if (!joined) return null;
  try { writePcm16Wav(outPath, joined.samples, joined.sampleRate, joined.channels); } catch { return null; }
  return pcmInfo(joined);
}

// ── SPLITTING ───────────────────────────────────────────────────────────────────────────────────────────
const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'sr', 'jr', 'vs', 'etc', 'e.g', 'i.e', 'no', 'approx', 'inc', 'ltd', 'co', 'ave', 'blvd', 'mt', 'ft', 'u.s']);
const hasWord = (s) => /[\p{L}\p{N}]/u.test(s);

/** Sentences, ending only at [.!?] followed by whitespace/end — never inside "$1,850.25", "e.g." or "Dr.". */
export function sentencesOf(text) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  const out = []; let start = 0;
  for (let i = 0; i < clean.length; i += 1) {
    if (!'.!?'.includes(clean[i])) continue;
    let j = i; while (j + 1 < clean.length && '.!?"\')]'.includes(clean[j + 1])) j += 1;
    if (j + 1 < clean.length && clean[j + 1] !== ' ') { i = j; continue; }
    if (clean[i] === '.') {
      const word = (clean.slice(start, i).split(' ').pop() || '').toLowerCase();
      if (ABBREVIATIONS.has(word) || /^\p{L}$/u.test(word)) { i = j; continue; }
    }
    out.push(clean.slice(start, j + 1).trim()); start = j + 1; i = j;
  }
  if (start < clean.length && clean.slice(start).trim()) out.push(clean.slice(start).trim());
  return out.filter(Boolean);
}

/** Hard-wrap one piece at a clause break, else a space, never inside a word. */
function wrapPiece(piece, max) {
  const out = []; let rest = piece.trim();
  while (rest.length > max) {
    let cut = Math.max(rest.lastIndexOf(', ', max), rest.lastIndexOf('; ', max), rest.lastIndexOf(': ', max));
    if (cut < max * 0.4) cut = rest.lastIndexOf(' ', max);
    if (cut <= 0) cut = max;
    out.push(rest.slice(0, cut + 1).trim()); rest = rest.slice(cut + 1).trim();
  }
  if (rest) out.push(rest);
  return out;
}

/**
 * Split a reply into STREAM pieces. The first piece is short so audio starts fast: the first sentence, or —
 * when that sentence is long — its first clause of at least `firstClauseMin` characters at a comma. Later
 * pieces are sentences (short ones merged with their neighbour, long ones wrapped at `max`). A fragment with
 * no letters or digits ("…", "—", ")") is merged into a neighbour, never voiced alone.
 */
export function splitForStream(text, { max = 220, firstClauseMin = 40, firstSentenceMax = 100, minPiece = 24 } = {}) {
  const sentences = sentencesOf(text);
  if (!sentences.length) return [];
  // Punctuation-only fragments join the previous sentence (or the next, when first).
  const merged = [];
  for (const s of sentences) {
    if (!hasWord(s)) { if (merged.length) merged[merged.length - 1] += s; else merged.push(s); continue; }
    if (merged.length && !hasWord(merged[merged.length - 1])) merged[merged.length - 1] = `${merged[merged.length - 1]} ${s}`.trim();
    else merged.push(s);
  }
  const pieces = [];
  let first = merged[0]; let rest = merged.slice(1);
  if (first.length > firstSentenceMax) {
    const m = /[,;:] /g; let cut = -1; let hit;
    while ((hit = m.exec(first))) { if (hit.index + 1 >= firstClauseMin && first.length - hit.index - 2 >= 12) { cut = hit.index + 1; break; } }
    if (cut > 0) { rest = [first.slice(cut).trim(), ...rest]; first = first.slice(0, cut).trim(); }
  }
  pieces.push(...wrapPiece(first, max));
  for (const s of rest) {
    const last = pieces[pieces.length - 1];
    // Merge a short sentence into the previous piece (never into the opening piece: it must stay short).
    if (pieces.length > 1 && (s.length < minPiece || last.length < minPiece) && last.length + 1 + s.length <= max) { pieces[pieces.length - 1] = `${last} ${s}`; continue; }
    pieces.push(...wrapPiece(s, max));
  }
  // A last piece that is only punctuation (from wrapping) folds into its neighbour.
  return pieces.reduce((acc, p) => { if (!hasWord(p) && acc.length) acc[acc.length - 1] += p; else acc.push(p); return acc; }, []);
}

// ── LOOK-AHEAD PIECE STREAM ─────────────────────────────────────────────────────────────────────────────
/**
 * The pieces after the first. Handing a piece to the player starts the synthesis of the one after it, so
 * at most ONE piece is ever being voiced ahead of what is sounding. A piece that fails (synthesis or audio
 * gate) is voiced once more in the same voice, then skipped (its text stays on screen) and the next piece
 * takes its place. cancel() stops pending synthesis at once and wakes a player waiting on next().
 *
 * @param {object} o
 * @param {string[]} o.texts            pieces after the first
 * @param {(text: string, meta: {attempt: number, index: number}) => Promise<object>} o.synthPiece
 * @param {() => void} [o.cancelInFlight] stop the piece being voiced right now
 * @param {(event: object) => void} [o.log]
 * @param {(skip: {index: number, text: string, reason: string}) => void} [o.onSkip]
 * @param {() => void} [o.onClose]      called once when the stream ends or is cancelled
 * @param {number} [o.startedAt]        when the reply's synthesis began (time-to-first-audio origin)
 * @param {number} [o.abandonMs]        a stream nobody reads for this long is cancelled
 */
export function createPieceStream(o) {
  const now = o.now || Date.now;
  const texts = [...(o.texts || [])];
  const note = (data) => { try { o.log?.({ event: 'speech_stream', ...data }); } catch { /* diagnostics only */ } };
  const abandonMs = Number(o.abandonMs) > 0 ? Number(o.abandonMs) : 60000;
  let nextText = 0; let pending = null; let cancelled = false; let closed = false; let cancelReason = null;
  let wakeCancel; const cancelSignal = new Promise((resolve) => { wakeCancel = resolve; });
  let abandonTimer = null;
  const stats = { pieces: texts.length + 1, handed: 1, retried: 0, skipped: [], underruns: 0, underrunMs: 0, startedAt: Number(o.startedAt) || now(), firstAudioAt: null };
  const close = () => { if (closed) return; closed = true; clearTimeout(abandonTimer); try { o.onClose?.(); } catch { /* owner bookkeeping */ } };
  const armAbandon = () => {
    clearTimeout(abandonTimer);
    abandonTimer = setTimeout(() => api.cancel('abandoned'), abandonMs);
    abandonTimer.unref?.();
  };
  async function produce(i) {
    const text = texts[i]; const index = i + 1; let last = null;
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      if (cancelled) return { cancelled: true };
      let r;
      try { r = await o.synthPiece(text, { attempt, index }); } catch (e) { r = { ok: false, reason: `piece_threw:${String(e?.message || e).slice(0, 40)}` }; }
      if (cancelled || r?.reason === 'speech_cancelled') return { cancelled: true };
      if (r?.ok) return { ok: true, piece: { ...r, text, index } };
      last = r;
      if (attempt === 1) { stats.retried += 1; note({ phase: 'piece_retry', index, reason: r?.reason || 'unknown', sameVoice: true }); }
    }
    const reason = last?.reason || 'unknown';
    stats.skipped.push({ index, reason });
    note({ phase: 'piece_skipped', index, reason, chars: text.length, shownAsText: true });
    try { o.onSkip?.({ index, text, reason }); } catch { /* presentation only */ }
    if (nextText < texts.length) return produce(nextText++);
    return { end: true };
  }
  function startNext() {
    if (cancelled || nextText >= texts.length) { pending = null; return; }
    const entry = { settled: false };
    entry.promise = produce(nextText++).then(
      (r) => { entry.settled = true; return r; },
      () => { entry.settled = true; return { end: true }; },
    );
    pending = entry;
  }
  const api = {
    stats,
    estimatedTotalMs: o.estimatedTotalMs,
    get cancelled() { return cancelled; },
    get cancelReason() { return cancelReason; },
    /** Called when the FIRST piece is handed over: start voicing the second while the first plays. */
    begin() { startNext(); if (pending) armAbandon(); else close(); },
    /** The next piece to play (waits when it is not ready yet — an underrun). Never hands a piece twice. */
    async next() {
      if (cancelled) return { cancelled: true };
      const entry = pending;
      if (!entry) { close(); return { end: true }; }
      armAbandon();
      const ready = entry.settled; const t0 = now();
      const r = await Promise.race([entry.promise, cancelSignal]);
      if (cancelled || r?.cancelled) return { cancelled: true };
      if (!r?.ok) { pending = null; close(); return { end: true }; }
      const waitMs = now() - t0;
      if (!ready) { stats.underruns += 1; stats.underrunMs += waitMs; }
      stats.handed += 1;
      startNext();
      if (!pending) clearTimeout(abandonTimer);
      return { ok: true, piece: r.piece, underrun: !ready, waitMs };
    },
    markFirstAudio() {
      if (stats.firstAudioAt) return;
      stats.firstAudioAt = now();
      note({ phase: 'first_audio', ttfaMs: stats.firstAudioAt - stats.startedAt, pieces: stats.pieces });
    },
    cancel(reason = 'cancelled') {
      if (cancelled) return;
      cancelled = true; cancelReason = reason;
      try { o.cancelInFlight?.(); } catch { /* best effort */ }
      wakeCancel({ cancelled: true });
      note({ phase: 'cancelled', reason, handed: stats.handed, pieces: stats.pieces });
      close();
    },
  };
  return api;
}

// ── STREAMED PLAYER ─────────────────────────────────────────────────────────────────────────────────────
/**
 * Play the first piece, then each next piece back to back. When the next piece is not ready as the current
 * one ends, wait SILENTLY and resume with that piece (an underrun is logged, nothing is replayed). A stopped
 * stream or a failed piece ends playback at once.
 *
 * @param {object} o
 * @param {{wav: string, durationMs: number}} o.first
 * @param {ReturnType<typeof createPieceStream>} o.stream
 * @param {(wav: string, durationMs: number, meta: {index: number, onStart: (() => void) | null}) => Promise<{ok: boolean, reason?: string, runtime?: string}>} o.playOne
 * @param {(event: object) => void} [o.log]
 */
export async function playStreamed(o) {
  const now = o.now || Date.now;
  const stream = o.stream;
  const note = (data) => { try { o.log?.({ event: 'speech_stream', ...data }); } catch { /* diagnostics only */ } };
  let piece = { wav: o.first.wav, durationMs: Number(o.first.durationMs) || 0, index: 0 };
  let played = 0; let playedMs = 0; let runtime = 'afplay';
  const end = (out) => {
    const s = stream.stats;
    const summary = { pieces: s.pieces, played, skipped: s.skipped.length, underruns: s.underruns, underrunMs: s.underrunMs, playedMs };
    note({ phase: 'done', ...summary, retried: s.retried, ttfaMs: s.firstAudioAt ? s.firstAudioAt - s.startedAt : null, totalMs: now() - s.startedAt, ok: out.ok, ...(out.reason ? { reason: out.reason } : {}) });
    return { ...out, streamed: summary };
  };
  for (;;) {
    if (stream.cancelled) return end({ ok: false, reason: 'speech_cancelled' });
    const r = await o.playOne(piece.wav, piece.durationMs, { index: piece.index, onStart: piece.index === 0 ? () => stream.markFirstAudio() : null });
    if (stream.cancelled) return end({ ok: false, reason: 'speech_cancelled' });
    if (!r || r.ok === false) { stream.cancel(`playback_failed:${r?.reason || 'unknown'}`); return end({ ok: false, reason: r?.reason || 'wav_playback_failed' }); }
    if (r.runtime) runtime = r.runtime;
    played += 1; playedMs += piece.durationMs;
    const nx = await stream.next();
    if (nx.cancelled) return end({ ok: false, reason: 'speech_cancelled' });
    if (nx.end) return end({ ok: true, audible: true, runtime });
    if (nx.underrun) note({ phase: 'underrun', index: nx.piece.index, waitMs: nx.waitMs });
    piece = { wav: nx.piece.wav, durationMs: Number(nx.piece.info?.durationMs ?? nx.piece.durationMs) || 0, index: nx.piece.index };
  }
}
