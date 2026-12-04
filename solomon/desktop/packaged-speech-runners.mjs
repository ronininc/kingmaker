// Real stage-runner adapters for the PackagedSpeechOrchestrator (mission items
// 3–8). Each wraps a genuinely packaged component through a bounded supervisor:
// no shell:true, allowlisted args only, per-call timeout + cancellation, typed
// results, stale/superseded rejection, and secure temp-file cleanup. The SAME
// factories are used by the deterministic integration test (real packaged
// executables + TEST_FIXTURE PCM) and by the live main-process runtime.
//
// Governed-turn + render runners are provided by the caller (they live in
// server-side TS and are injected), so this module stays free of the server build.

import { spawn as nodeSpawn, spawnSync as nodeSpawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync, createReadStream } from 'node:fs';
import { join, dirname } from 'node:path';
import { createResidentStt } from './resident-stt.mjs';
import { ttsReplyDir } from './tts-session-cache.mjs';
import { tmpdir, cpus } from 'node:os';

/** Leading wake phrases to strip: a getter (live, follows a CRM's lease on his name) or a fixed list. */
const stripPhraseList = (phrases) => (typeof phrases === 'function' ? (phrases() || []) : (phrases || []));

// Bounded worker-thread count for the packaged voice executables. Leave headroom
// so speech never pegs every core (keeps the app responsive + runs smoother on
// weaker hardware) while still using enough parallelism to stay fast.
function boundedThreads(max) {
  let n = 4;
  try { n = Array.isArray(cpus()) ? cpus().length : 4; } catch { n = 4; }
  return Math.max(2, Math.min(max, n - 2));
}

export function stripLeadingWakeInvocation(input, phrases = []) {
  return splitLeadingWakeInvocation(input, phrases).text;
}

/**
 * The command text without its leading wake invocation, AND the invocation itself.
 * The command goes to reasoning without the summon; the addressee check needs the
 * summon back ("Solomon, check…" calls him; "Solomon booked it" talks about him).
 */
export function splitLeadingWakeInvocation(input, phrases = []) {
  let text = String(input || '').trim();
  let invocation = '';
  for (const phrase of phrases) {
    const esc = String(phrase || '').trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    if (!esc) continue;
    const m = new RegExp(`^(?:(?:h(?:ey|ay)|a(?:y|h)?|ok(?:ay)?)\\s+)?${esc}[,.!?]*\\s*`, 'i').exec(text);
    if (m && m[0]) { invocation = `${invocation} ${m[0].trim()}`.trim(); text = text.slice(m[0].length).trim(); }
  }
  return { text, invocation: invocation || null };
}

// Trim captured frames to the voiced span (+padding) and drop leading/trailing
// silence. whisper.cpp HALLUCINATES repeated phrases ("broken record") when fed
// long stretches of silence/room-noise — which is exactly what the command buffer
// holds (the endpointer captures the whole ~9s window, most of it quiet). Handing
// whisper just the speech both stops the hallucination AND makes STT far faster
// (short clip, no temperature-fallback retry storms). Returns the original frames
// only if nothing clears the bar (STT then yields empty text → clean stt_empty).
function trimFramesToSpeech(frames, sampleRate, { thresh = 0.006, padFrames = 8, maxMs = 12000 } = {}) {
  if (!frames || frames.length === 0) return null;
  let first = -1; let last = -1;
  for (let i = 0; i < frames.length; i += 1) {
    const f = frames[i]; let s = 0; for (let j = 0; j < f.length; j += 1) s += f[j] * f[j];
    if (Math.sqrt(s / (f.length || 1)) > thresh) { if (first < 0) first = i; last = i; }
  }
  // NOTHING voiced → null, and the caller fails FAST. The old fallback returned the
  // whole untrimmed buffer, and live-watch showed the result: whisper crawled ~60s on
  // 10-20s of near-silence and returned empty — every turn, silently. Never again.
  if (first < 0) return null;
  const a = Math.max(0, first - padFrames);
  const b = Math.min(frames.length, last + padFrames + 1);
  let out = frames.slice(a, b);
  const perFrame = out[0] ? out[0].length : Math.round(sampleRate * 0.03);
  const maxFrames = Math.ceil((maxMs / 1000) * sampleRate / (perFrame || 480));
  if (out.length > maxFrames) out = out.slice(0, maxFrames);
  return out;
}

// Collapse consecutive repeated phrases (whisper's "broken record" tail): fold any
// immediately repeated 1-6 word group down to one occurrence. Conservative — only
// back-to-back repeats collapse, so normal speech is untouched. Iterated to a fixed
// point so "A A A A" folds fully regardless of how the repeats nest.
function collapseRepeats(text) {
  if (!text) return text;
  let s = text.replace(/\s+/g, ' ').trim();
  let prev;
  do {
    prev = s;
    s = s.replace(/\b(\w+(?:\s+\w+){0,5})(?:\s+\1\b)+/gi, '$1');
  } while (s !== prev);
  return s.trim();
}

// Whisper's most common silence/room-noise hallucinations are video outro text.
// They are never operator commands. Match only the whole normalized transcript so
// a legitimate sentence that happens to mention a video is left untouched.
export function isKnownWhisperHallucination(text) {
  const normalized = String(text || '').replace(/[.!?…]+$/g, '').replace(/\s+/g, ' ').trim().toLowerCase()
    .normalize('NFKD').replace(/\p{M}/gu, '');
  return /^(?:thanks? for watching|thank you for watching|izlediğiniz için teşekkürler|izlediginiz icin tesekkurler|please subscribe|subtitles by .+|captions by .+|amara\.org)$/.test(normalized);
}

// --- Domain vocabulary bias (whisper initial prompt) --------------------------
// Whisper decodes each utterance as if the INITIAL PROMPT had just been said, so the words in it become
// the likely spellings for what it hears next. Without one, the operator's own vocabulary loses to
// everyday English: live 2026-10-06 "the status of my bots in my CRM" came back "the status of my butt
// to my CRMR", and "bot" came back "bought". The prompt carries the operator's domain terms and the
// assistant's CURRENT name (the custom wake word — never a hardcoded "Solomon"; it follows a CRM's
// leased name because it is read from the same configured phrase list the wake strip uses).
//
// It is a list of names, deliberately not a sentence: whisper sometimes regurgitates its prompt on
// near-silence, and a list can be recognised as an echo (isSttPromptEcho) without ever discarding a
// real command, because a real command is not made only of glossary words.
export const STT_DOMAIN_TERMS = Object.freeze(['Ronin CRM', 'Orosolu', 'Mia', 'Kingmaker', 'Ronin Atlas', "God's Eye", 'Titan', 'the bot', 'my bots']);
const WAKE_ADDRESS_PREFIX = /^(?:h(?:ey|ay|i)|hello|yo|a(?:y|h)?|ok(?:ay)?)\s+/i;

/** The assistant's name(s) from the configured wake phrases ("hey mia" → "Mia"). */
export function wakeNamesFromPhrases(phrases = []) {
  const names = [];
  for (const phrase of Array.isArray(phrases) ? phrases : []) {
    const bare = String(phrase || '').trim().replace(/\s+/g, ' ').replace(WAKE_ADDRESS_PREFIX, '').replace(/[^\p{L}\p{N}' -]/gu, '').trim();
    if (!bare) continue;
    const titled = bare.split(' ').map((w) => (w ? w[0].toUpperCase() + w.slice(1) : w)).join(' ');
    if (!names.some((n) => n.toLowerCase() === titled.toLowerCase())) names.push(titled);
  }
  return names;
}

/** The initial prompt: the assistant's current name(s), then the domain terms, deduplicated. */
export function buildSttDomainPrompt(wakePhrases = []) {
  const seen = new Set();
  const terms = [];
  for (const term of [...wakeNamesFromPhrases(wakePhrases), ...STT_DOMAIN_TERMS]) {
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return `${terms.join(', ')}.`;
}

const promptTokens = (text) => String(text || '').toLowerCase().replace(/’/g, "'").split(/[^\p{L}\p{N}']+/u).map((t) => t.replace(/^'+|'+$/g, '')).filter(Boolean);
/**
 * TRUE when a transcript is the prompt coming back rather than speech. A regurgitated prompt comes back
 * IN ORDER: four or more words that are one contiguous run of the prompt ("Ronin CRM, Orosolu, Mia"),
 * or a long transcript (six+ words) made only of glossary words. Merely USING glossary words is
 * speech: a short reply to "which CRM?" — "the Orosolu CRM", "the Ronin CRM", "Mia, my bots" — is kept,
 * and so is any command carrying a word of its own ("check", "status", "open").
 */
export function isSttPromptEcho(text, prompt) {
  const words = promptTokens(text);
  if (words.length < 4 || !prompt) return false;
  const sequence = promptTokens(prompt);
  for (let start = 0; start + words.length <= sequence.length; start += 1) {
    if (words.every((w, i) => sequence[start + i] === w)) return true;
  }
  const vocab = new Set(sequence);
  return words.length >= 6 && words.every((w) => vocab.has(w));
}

// --- WAV helpers -------------------------------------------------------------
/** Write mono 16-bit PCM WAV from concatenated Float32 frames. */
export function writeWavFromFloat32(frames, sampleRate, filePath) {
  let total = 0;
  for (const f of frames) total += f.length;
  const buf = Buffer.alloc(44 + total * 2);
  buf.write('RIFF', 0); buf.writeUInt32LE(36 + total * 2, 4); buf.write('WAVE', 8);
  buf.write('fmt ', 12); buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(sampleRate, 24); buf.writeUInt32LE(sampleRate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write('data', 36); buf.writeUInt32LE(total * 2, 40);
  let off = 44;
  for (const f of frames) {
    for (let i = 0; i < f.length; i += 1) {
      let s = Math.max(-1, Math.min(1, f[i]));
      buf.writeInt16LE(s < 0 ? s * 0x8000 : s * 0x7fff, off); off += 2;
    }
  }
  writeFileSync(filePath, buf);
  return { path: filePath, samples: total, durationMs: Math.round((total / sampleRate) * 1000) };
}

/** Decode a mono 16-bit PCM WAV into a single Float32Array (for fixture ingress). */
export function readWavToFloat32(filePath) {
  const buf = readFileSync(filePath);
  // Find 'data' chunk.
  let off = 12; let dataOff = -1; let dataLen = 0; let sampleRate = 16000; let bits = 16;
  while (off + 8 <= buf.length) {
    const id = buf.toString('ascii', off, off + 4);
    const size = buf.readUInt32LE(off + 4);
    if (id === 'fmt ') { sampleRate = buf.readUInt32LE(off + 12); bits = buf.readUInt16LE(off + 22); }
    if (id === 'data') { dataOff = off + 8; dataLen = size; break; }
    off += 8 + size + (size % 2);
  }
  if (dataOff < 0) throw new Error('no data chunk');
  const n = Math.floor(dataLen / (bits / 8));
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = buf.readInt16LE(dataOff + i * 2) / 0x8000;
  return { pcm: out, sampleRate };
}

/** Chunk a Float32Array into fixed-size frames (default 480 = 30ms @16k). */
export function frameFloat32(pcm, frameSize = 480) {
  const frames = [];
  for (let i = 0; i < pcm.length; i += frameSize) frames.push(pcm.slice(i, Math.min(i + frameSize, pcm.length)));
  return frames;
}

function isolatedTempDir(prefix) { return mkdtempSync(join(tmpdir(), prefix)); }
function secureCleanup(dir) { try { if (dir && existsSync(dir)) rmSync(dir, { recursive: true, force: true }); } catch { /* */ } }

// --- Packaged whisper.cpp: VAD (Silero) + STT --------------------------------
/**
 * @param {object} o
 * @param {string} o.sttExecutable  packaged whisper-cli
 * @param {string} o.sttModel       ggml-tiny.en.bin
 * @param {string} o.vadModel       ggml-silero-v5.1.2.bin
 * @param {string} [o.fluidAudioExecutable] packaged/local FluidAudio CLI (Apple Silicon primary)
 * @param {string} [o.fluidAudioModelDir] packaged FluidAudio model (prevents runtime downloads)
 */
export function createWhisperRunners(o) {
  const spawnSync = o.spawnSync || nodeSpawnSync; // retained for the (unused) legacy VAD path
  const spawn = o.spawn || nodeSpawn;
  const sampleRate = 16000;
  const timeoutMs = o.timeoutMs || 60000;
  const sttThreads = boundedThreads(3); // capped: STT at 8/6 threads pegged every core on the 8GB M3 (thermal)
  const vocabBiasEnabled = String(o.vocabBias ?? process.env.SOLOMON_STT_VOCAB_BIAS ?? '1') !== '0';
  const residentExecutable = o.sttServerExecutable || join(dirname(o.sttExecutable || '.'), 'whisper-server');
  let resident = existsSync(residentExecutable)
    ? createResidentStt({ executable: residentExecutable, model: o.sttModel, threads: sttThreads, idleReleaseMs: o.sttIdleReleaseMs,
      onDiagnostic: (data) => o.log?.('[resident-stt]', data) }) : null;
  const fluidAudioExecutable = String(o.fluidAudioExecutable || '').trim();
  const fluidAudioModelDir = String(o.fluidAudioModelDir || '').trim();
  // Run whisper.cpp OFF the main thread and resolve its stdout. spawnSync blocked the
  // Electron main-process event loop for the WHOLE transcription (~1-2s with the base
  // model) → the UI froze/glitched every turn. Async spawn keeps the app responsive.
  const runWhisper = (args, capMs) => new Promise((resolve) => {
    let out = ''; let settled = false; let child = null;
    const done = () => { if (settled) return; settled = true; clearTimeout(timer); resolve(out); };
    const timer = setTimeout(() => { try { if (child) child.kill('SIGKILL'); } catch { /* */ } done(); }, capMs || timeoutMs);
    try {
      child = spawn(o.sttExecutable, args, { env: { HOME: process.env.HOME || '', TMPDIR: tmpdir(), OMP_NUM_THREADS: String(sttThreads) } });
      child.stdout.on('data', (d) => { out += d; });
      if (child.stderr) child.stderr.on('data', () => {});
      child.on('error', done);
      child.on('close', done);
    } catch { done(); }
  });

  // FluidAudio is a transcript backend, not another microphone owner. Solomon
  // writes the same bounded, normalized WAV it would hand to whisper.cpp, then
  // asks the local Parakeet model for JSON. A failure, timeout, missing model, or
  // malformed response falls straight through to the already-proven Whisper
  // path; voice availability is never coupled to an optional adapter.
  const runFluidAudio = (wav, jsonPath, capMs = 12000) => new Promise((resolve) => {
    if (!fluidAudioExecutable || !existsSync(fluidAudioExecutable)) { resolve(null); return; }
    let settled = false; let child = null;
    const done = (value = null) => { if (settled) return; settled = true; clearTimeout(timer); resolve(value); };
    const timer = setTimeout(() => { try { child?.kill('SIGKILL'); } catch { /* bounded cleanup */ } done(null); }, capMs);
    try {
      const args = [
        'transcribe', wav,
        '--model-version', 'tdt-ctc-110m',
        '--output-json', jsonPath,
      ];
      if (fluidAudioModelDir && existsSync(fluidAudioModelDir)) args.push('--model-dir', fluidAudioModelDir);
      child = spawn(fluidAudioExecutable, args, {
        env: { ...process.env, TMPDIR: tmpdir() },
        stdio: ['ignore', 'ignore', 'ignore'],
      });
      child.on('error', () => done(null));
      child.on('close', (code) => {
        if (code !== 0 || !existsSync(jsonPath)) { done(null); return; }
        try {
          const parsed = JSON.parse(readFileSync(jsonPath, 'utf8'));
          const text = collapseRepeats(String(parsed?.text || '').replace(/\s+/g, ' ').trim());
          done(text ? { text, confidence: Number.isFinite(Number(parsed?.confidence)) ? Number(parsed.confidence) : null, modelVersion: String(parsed?.modelVersion || 'tdt-ctc-110m') } : null);
        } catch { done(null); }
      });
    } catch { done(null); }
  });

  // VAD stage: endpoint the captured utterance. The frames handed here already come
  // from the main-process energy endpointer (only voiced frames are captured), so a
  // cheap RMS gate is sufficient — and it is ~instant. The old path ran a FULL cold
  // whisper.cpp --vad pass (loading ggml-tiny.en + the Silero model) that cost ~9s
  // on the first turn purely to answer "is there speech?", then STT re-ran whisper a
  // second time for the actual text. That double cold-load was the "absorbs speech
  // too slowly" latency. STT below remains the authoritative gate: if whisper returns
  // empty text the turn ends in stt_empty, so a lenient energy bar here is safe.
  const vad = {
    _buf: [],
    async start({ preRoll = [] } = {}) { this._buf = [...preRoll]; return { ok: true }; },
    pushPcm(frame) { this._buf.push(frame); },
    async endOfTurn({ captured } = {}) {
      const frames = captured && captured.length ? captured : this._buf;
      if (frames.length === 0) return { ok: false, reason: 'no_pcm' };
      let sumSq = 0; let total = 0; let peak = 0;
      for (const f of frames) { for (let i = 0; i < f.length; i += 1) { const s = f[i]; sumSq += s * s; if (s > peak) peak = s; else if (-s > peak) peak = -s; } total += f.length; }
      const rms = total > 0 ? Math.sqrt(sumSq / total) : 0;
      const speechMs = Math.round((total / sampleRate) * 1000);
      // Lenient bar: any real utterance clears it; only true silence is rejected.
      const hasSpeech = rms > 0.004 && total >= sampleRate * 0.2; // >=200ms of audible signal
      return { ok: hasSpeech, speechMs, vadModel: 'energy-rms', segmentedTextLength: hasSpeech ? total : 0, rms, peak, reason: hasSpeech ? 'speech' : 'no_speech' };
    },
    cancel() { this._buf = []; },
  };

  // STT stage: transcribe the captured utterance via packaged whisper.cpp.
  const stt = {
    async transcribe({ captured = [], generation } = {}) {
      if (captured.length === 0) return { ok: false, reason: 'no_pcm' };
      const dir = isolatedTempDir('solomon-asr-');
      const wav = join(dir, `capture-${generation ?? 0}.wav`);
      const fluidJson = join(dir, `fluid-${generation ?? 0}.json`);
      try {
        // Trim to the voiced span first — no whisper hallucination on silence.
        const speech = trimFramesToSpeech(captured, sampleRate);
        if (!speech) return { ok: false, reason: 'no_speech_energy' }; // fail fast, not 60s of whisper-on-silence
        // PEAK-NORMALIZE before whisper. Live-watch showed the operator's mic sits
        // just above the noise floor — whisper needs healthy amplitude, and this makes
        // transcription independent of how quiet the microphone or speaker is.
        let peak = 0;
        for (const f of speech) for (let j = 0; j < f.length; j += 1) { const a = Math.abs(f[j]); if (a > peak) peak = a; }
        let frames = speech;
        if (peak > 0.001 && peak < 0.6) {
          const gain = Math.min(0.85 / peak, 24);
          frames = speech.map((f) => { const out = new Float32Array(f.length); for (let j = 0; j < f.length; j += 1) out[j] = f[j] * gain; return out; });
        }
        const w = writeWavFromFloat32(frames, sampleRate, wav);
        const t0 = Date.now();
        const multilingual = !/\.en\.bin$/i.test(String(o.sttModel || ''));
        const requestedLanguage = String(o.language || process.env.SOLOMON_STT_LANGUAGE || (multilingual ? 'auto' : 'en')).trim().toLowerCase();
        const sttLanguage = ['en', 'es', 'auto'].includes(requestedLanguage) ? requestedLanguage : 'en';
        // The bundled 110M Parakeet is the fast English lane. Explicit Spanish
        // bypasses it, and an uncalibrated/low-confidence result falls through to
        // multilingual Whisper instead of turning a weak guess into a command.
        const fluid = resident || sttLanguage === 'es' ? null : await runFluidAudio(wav, fluidJson);
        if (fluid?.text && (fluid.confidence === null || fluid.confidence >= 0.45)) {
          const split = splitLeadingWakeInvocation(fluid.text, stripPhraseList(o.stripPhrases));
          const text = split.text;
          if (!text) return { ok: false, reason: 'empty_transcript' };
          if (isKnownWhisperHallucination(text)) return { ok: false, reason: 'known_asr_hallucination' };
          return {
            ok: true,
            result: {
              voiceSessionId: o.voiceSessionId || null,
              utteranceId: `utt:${createHash('sha256').update(wav).digest('hex').slice(0, 12)}`,
              text,
              invocation: split.invocation,
              language: 'en',
              confidenceClass: fluid.confidence === null ? 'UNAVAILABLE' : fluid.confidence >= 0.75 ? 'HIGH' : fluid.confidence >= 0.45 ? 'MEDIUM' : 'LOW',
              durationMs: w.durationMs,
              modelId: `fluid-audio:${fluid.modelVersion}`,
              modelDigest: 'upstream-managed-cache',
              runtimeVersion: 'FluidAudio',
              sequence: (generation ?? 0) + 1,
            },
            latencyMs: Date.now() - t0,
            tempArtifact: null,
          };
        }
        // -sns suppress non-speech tokens + -nf no temperature-fallback: kills the
        // "broken record" hallucination on quiet audio and the retry storm that made
        // STT stall for tens of seconds. Bounded thread count keeps load in check.
        // A multilingual model defaults to language auto-detection so Spanish and
        // code-switched utterances survive the physical STT boundary. Hallucination
        // suppression remains handled by VAD, -sns/-nf and the bounded phrase filter.
        // English-only artifacts still force English because whisper cannot infer a
        // language that the model does not contain.
        const args = ['-m', o.sttModel, '-f', wav, '-nt', '-np', '-sns', '-nf', '-bo', '1', '-t', String(sttThreads)];
        if (multilingual) args.push('-l', sttLanguage);
        // DOMAIN VOCABULARY BIAS — the same initial prompt on the resident worker (the path the app
        // actually uses) and the per-turn whisper-cli fallback. English/auto only: an explicit Spanish
        // turn is not conditioned on an English glossary. SOLOMON_STT_VOCAB_BIAS=0 turns it off.
        const sttPrompt = vocabBiasEnabled && sttLanguage !== 'es' ? buildSttDomainPrompt(stripPhraseList(o.stripPhrases)) : '';
        if (sttPrompt) args.push('--prompt', sttPrompt);
        const stdout = resident ? await resident.transcribe(wav, sttLanguage, { prompt: sttPrompt }) : await runWhisper(args, 25000); // async, hard-capped at 25s — a hung whisper never holds a turn for a minute
        let text = String(stdout || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean).join(' ').trim();
        // Strip whisper non-speech markers ([BLANK_AUDIO], (silence), *music*) so quiet
        // audio never becomes a spoken/acted "command", then collapse any residual
        // repeated-phrase hallucination (the "broken record": "go there go there go
        // there" → "go there") that survived VAD/flags.
        text = collapseRepeats(text.replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*/g, ' ').replace(/\s+/g, ' ').trim());
        // Strip a leading wake phrase ("Hey Solomon," / the custom word) — the wake
        // word's audio tail can open the capture, and its words are the summon, not
        // the command. Only the LEADING occurrence is removed; mid-sentence mentions
        // of the name survive untouched.
        // Whisper commonly hears the short unstressed wake onset in "Hey
        // Solomon" as "A Solomon", "Ay Solomon", or "Hay Solomon". These are
        // pronunciation variants only when immediately before the configured
        // name at the start of the utterance; mid-sentence mentions survive.
        const split = splitLeadingWakeInvocation(text, stripPhraseList(o.stripPhrases));
        text = split.text;
        if (!text) return { ok: false, reason: 'empty_transcript' };
        if (isKnownWhisperHallucination(text)) return { ok: false, reason: 'known_whisper_hallucination' };
        // The prompt regurgitated on near-silence is not a command (see isSttPromptEcho).
        if (sttPrompt && isSttPromptEcho(text, sttPrompt)) return { ok: false, reason: 'stt_prompt_echo' };
        const result = {
          voiceSessionId: o.voiceSessionId || null,
          utteranceId: `utt:${createHash('sha256').update(wav).digest('hex').slice(0, 12)}`,
          text, invocation: split.invocation, language: sttLanguage === 'auto' ? 'und' : sttLanguage,
          // whisper.cpp gives no calibrated confidence → truthful class, never fabricated.
          confidenceClass: 'UNAVAILABLE',
          durationMs: w.durationMs, modelId: String(o.sttModel || '').split('/').pop() || 'whisper', modelDigest: modelDigest(o.sttModel),
          runtimeVersion: 'whisper.cpp', sequence: (generation ?? 0) + 1,
        };
        return { ok: true, result, latencyMs: Date.now() - t0, tempArtifact: null }; // wav already cleaned below
      } catch (error) {
        return { ok: false, reason: resident ? 'resident_stt_failed' : 'stt_failed' };
      } finally { secureCleanup(dir); } // cleanup on success, failure, timeout, cancel
    },
    // Prime the whisper model + OS disk cache at arm time (transcribe a tiny silent
    // clip) so the operator's FIRST real command isn't slowed by the cold model load.
    async warm() {
      if (resident) {
        try { return await resident.warm(); } catch (error) {
          const reason = /^stt_[a-z_]+$/.test(error.message) ? error.message : 'resident_stt_unavailable';
          if (reason === 'stt_cancelled' || reason === 'stt_disposed') return { ok: false, reason, diagnostic: error.diagnostic };
          // The resident worker could not start. Retire it for this session and
          // serve turns from the per-turn lane (FluidAudio English, whisper-cli
          // multilingual) so a resident failure never leaves voice without STT.
          resident.dispose(); resident = null;
          o.log?.('[resident-stt]', { event: 'resident_fallback', reason, diagnostic: error.diagnostic });
        }
      }
      const dir = isolatedTempDir('solomon-asr-warm-');
      const wav = join(dir, 'warm.wav');
      const fluidJson = join(dir, 'warm-fluid.json');
      try {
        writeWavFromFloat32([new Float32Array(Math.round(sampleRate * 0.3))], sampleRate, wav);
        // Warm the PRIMARY English command engine (FluidAudio Parakeet) FIRST. Its Metal-shader/model cold
        // compile is what timed out on the operator's first real command and silently dropped it to whisper
        // base — which then HALLUCINATED the words ("who won the last UFC main event" → "Aerospace…Apollo").
        // Warmed here, the first utterance hits a hot Parakeet (~100ms, zero-hallucination class) and is
        // transcribed correctly. runFluidAudio resolves null (never throws) when the CLI is absent, so a
        // whisper-only build is unaffected; whisper is still warmed below as the es/multilingual/low-conf fallback.
        await runFluidAudio(wav, fluidJson);
        await runWhisper(['-m', o.sttModel, '-f', wav, '-nt', '-np', '-nf', '-bo', '1', '-t', String(sttThreads)]); // fallback engine — async, no main-thread block at arm
        return { ok: true };
      } catch { return { ok: false }; } finally { secureCleanup(dir); }
    },
    // Voice pipeline stage release (voice-pipeline.mjs): stop the idle resident worker now; the next warm or
    // utterance re-warms it. The per-turn fallback lane (whisper-cli / FluidAudio) holds nothing between turns.
    release(opts = {}) { return resident ? resident.release(opts) : { released: false, why: 'not_resident' }; },
    cancel() { resident?.cancel(); },
    dispose() { resident?.dispose(); },
  };

  return { vad, stt };
}

// --- Packaged Kokoro TTS -----------------------------------------------------

// Answer text is written for the SCREEN — full of markdown (*, **, #, `, bullet
// dashes), links and hard newlines. Feeding that raw to Kokoro is a big reason the
// packaged voice pauses in unnatural places (it reads a newline as dead air and
// stumbles on the symbols). This turns display text into clean SPOKEN text so the
// words are identical but the typography that isn't meant to be heard is gone, and
// the voice flows in natural clauses. Mirrors the web narrator's normalizeForSpeech.
// Initialisms said as letters — KEPT spelled; every other all-caps run is spoken as a word
// so the engine stops spelling out emphasis caps (NEVER) and word-acronyms (NASA). MIRROR of
// SPEAK_AS_LETTERS in server/src/runtime/voice-text-normalize.ts — keep the two in sync.
const SPEAK_AS_LETTERS = new Set([
  'API', 'URL', 'URI', 'HTTP', 'HTTPS', 'SQL', 'JSON', 'XML', 'HTML', 'CSS', 'DNS', 'TCP', 'IP',
  'SSL', 'TLS', 'CPU', 'GPU', 'RAM', 'ROM', 'SSD', 'USB', 'SDK', 'CLI', 'UI', 'UX', 'OS', 'IDE',
  'PDF', 'CSV', 'ID', 'FAQ', 'CRM', 'KPI', 'ROI', 'SEO', 'LLC', 'CEO', 'CTO', 'CFO', 'COO',
  'USA', 'US', 'UK', 'EU', 'UN', 'FBI', 'CIA', 'IRS', 'SSN', 'VPN', 'GPS', 'PIN', 'ATM', 'AI',
  'ML', 'AR', 'VR', 'AWS', 'GCP', 'RFC', 'DOI', 'ISBN', 'VIN', 'SKU', 'B2B', 'B2C', 'HR', 'PR',
  'QA', 'OK', 'TSS', 'GDP', 'NDA', 'POS', 'ACH', 'EIN',
  // Sports/media initialisms people say AS LETTERS (not words) — keep them spelled so they are not
  // title-cased to "Mma"/"Pfl" and mangled by the voice. MIRROR of voice-text-normalize.ts.
  'MMA', 'UFC', 'PFL', 'NFL', 'NBA', 'MLB', 'NHL', 'MLS', 'WWE', 'PGA', 'ESPN',
]);

// Stop letter-by-letter spelling of acronyms (RFC9110→"RFC 9110"; NEVER→Never; NASA→Nasa).
// Genuine letter-initialisms stay spelled. Pronunciation only; displayed text is untouched.
export function speakAcronymsNaturally(value) {
  return String(value ?? '')
    .replace(/\b([A-Z]{2,})(\d)/g, '$1 $2')
    .replace(/\b([A-Z]{2,})\b/g, (_m, word) => (SPEAK_AS_LETTERS.has(word) ? word : word.charAt(0) + word.slice(1).toLowerCase()));
}

// Say dates, money, and symbols the way a person would, so the voice does not read
// "2026-08-15" as "two thousand twenty six dash zero eight dash fifteen" (the operator's
// "jumbled date"). Pure string ops — zero extra compute, helps every speech path.
export function speakDatesAndNumbers(value) {
  const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const ord = (n) => { const s = ['th', 'st', 'nd', 'rd']; const v = n % 100; return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`; };
  return String(value ?? '')
    // ISO date 2026-08-15 -> August 15th, 2026
    .replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y, mo, d) => {
      const mi = parseInt(mo, 10) - 1; const day = parseInt(d, 10);
      return MONTHS[mi] && day >= 1 && day <= 31 ? `${MONTHS[mi]} ${ord(day)}, ${y}` : m;
    })
    // US slash date 8/15/2026 or 08/15/26 -> August 15th, 2026 (only when it is a real date)
    .replace(/\b(\d{1,2})\/(\d{1,2})\/(\d{2,4})\b/g, (m, mo, d, y) => {
      const mi = parseInt(mo, 10) - 1; const day = parseInt(d, 10);
      const year = y.length === 2 ? `20${y}` : y;
      return MONTHS[mi] && day >= 1 && day <= 31 ? `${MONTHS[mi]} ${ord(day)}, ${year}` : m;
    })
    // Currency, magnitude-aware: "$500 million" -> "500 million dollars" (not "500 dollars million").
    // The magnitude word (and its leading space) is optional and only consumed when present, so a
    // plain "$500" -> "500 dollars" and "$5 basis" keeps its trailing word intact.
    .replace(/\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(trillion|billion|bn|million|thousand|k|m|b|t))?\b/gi, (m, n, mag) => {
      const MAG = { k: 'thousand', m: 'million', b: 'billion', bn: 'billion', t: 'trillion', thousand: 'thousand', million: 'million', billion: 'billion', trillion: 'trillion' };
      const scale = mag ? (MAG[mag.toLowerCase()] || '') : '';
      return scale ? `${n} ${scale} dollars` : `${n} dollars`;
    })
    .replace(/(\d)\s?%/g, '$1 percent')
    .replace(/\s&\s/g, ' and ');
}

export function normalizeSpokenText(value) {
  const cleaned = String(value ?? '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1').replace(/_([^_]+)_/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'the link')
    .replace(/\s*\n{2,}\s*/g, '. ')
    .replace(/\s*\n\s*/g, ' ')
    .replace(/\.{3,}/g, '… ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/([.!?])\s*\1+/g, '$1')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return speakAcronymsNaturally(speakDatesAndNumbers(cleaned));
}

// Robotic lead-ins that bury the answer. MIRROR of ROBOTIC_LEADINS in
// server/src/runtime/voice-text-normalize.ts — keep in sync.
const ROBOTIC_LEADINS = [
  /^(?:i(?:'m| am) (?:happy|glad|pleased) to (?:report|say|inform you|tell you) that )/i,
  /^(?:i(?:'d| would) (?:like|want) to (?:inform|let) you(?: know)? that )/i,
  /^(?:i (?:want|wanted) to let you know that )/i,
  /^(?:just (?:so you know|to let you know),? )/i,
  /^(?:please (?:note|be advised) that )/i,
  /^(?:it(?:'s| is) (?:important|worth) (?:to note|noting|to understand|to mention|mentioning) that )/i,
  /^(?:it should be noted that )/i,
  /^(?:as you (?:can see|may know|might know),? )/i,
  /^(?:based on the (?:information|data)(?: available| provided| i have| i found)?,? )/i,
  /^(?:according to the (?:information|data),? )/i,
  /^(?:here(?:'s| is) what i (?:found|see):?\s*)/i,
  /^(?:to answer your question,? )/i,
  /^(?:in response to your (?:question|request),? )/i,
  /^(?:the answer to your question is(?: that)?,? )/i,
  /^(?:what i can tell you is(?: that)?,? )/i,
  /^(?:(?:to (?:be clear|summarize)|in summary|long story short),? )/i,
  /^(?:i(?:'ll| will) go ahead and )/i,
];

// Spoken-conciseness pass — strips robotic lead-ins/filler so speech leads with the answer.
// Applied under advisory urgency/load so speech stays crisp; fail-safe (returns the original
// if it would empty the text). MIRROR of tightenForSpeech in voice-text-normalize.ts.
export function tightenForSpeech(value) {
  const original = String(value ?? '').trim();
  if (!original) return '';
  let text = original;
  for (let i = 0; i < 3; i += 1) {
    const before = text;
    for (const re of ROBOTIC_LEADINS) text = text.replace(re, '').trimStart();
    if (text === before) break;
  }
  text = text
    .replace(/\bin order to\b/gi, 'to')
    .replace(/\b(?:basically|essentially|at the end of the day|to be honest|for what it(?:'s| i)s worth)\b,?\s*/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  if (!text) return original;
  if (text !== original && /^[a-z]/.test(text)) text = text.charAt(0).toUpperCase() + text.slice(1);
  return text;
}

// SPOKEN-ANSWER PURIFIER — SPEAK ONLY THE ANSWER. Strips process/coverage/attribution/audit meta
// from the SPOKEN rendering only (evidence box stays intact). MIRROR of purifySpokenText in
// server/src/runtime/voice-text-normalize.ts (proven by test:spoken-purifier) — keep in sync.
const SPOKEN_REFUSAL = "I don't have a grounded answer for that yet.";
const WHOLE_ANSWER_REFUSAL = [
  /^\s*Searched and found \d+ candidate page/i,
  /^\s*No search provider returned results/i,
  /^\s*INTERNET_UNAVAILABLE:/i,
  /^\s*Runtime mode:\s*LOCAL_ONLY\b/i,
  /^\s*I have nothing to go on\b/i,
  /^\s*I don'?t have a grounded answer to that\b/i,
];
const STRIP_TO_END = [
  /\n*\s*Local operating framework\s*\((?:not live proof|separate from the live findings)\):[\s\S]*$/i,
  /\n*\s*Sources used:[\s\S]*$/i,
  /\n*\s*Sources:\s*\n[\s\S]*$/i,
  /\n*\s*Release Boundary\b[\s\S]*$/i,
  /\n*\s*Retrieved Content Summary\b[\s\S]*$/i,
  /\n*\s*Validation Details\b[\s\S]*$/i,
];
const DROP_SENTENCE = [
  /\bSource coverage is (?:high|medium|low)\b/i, /^\s*Main uncertainty:/i,
  /\b(?:I|Solomon) found \d+ usable references?\b/i, /\b(?:I|Solomon) validated \d+ sources?\b/i,
  /\bThe practical next move is to inspect Source\b/i, /\bCoverage is bounded to the \d+ accepted sources\b/i,
  /\bOnly \d+ accepted sources? survived validation\b/i, /\bI would treat this as a current snapshot\b/i,
  /\bThe source set is narrow, so the conclusion stays\b/i, /^\s*No external sources used\.?\s*$/i,
  /^\s*Runtime mode:/i, /\b\d+ sources? met validation criteria\b/i, /^\s*LIMITED EVIDENCE\b/i,
  /^\s*Not used: \d+ page/i, /\bpublisher article bodies were not read\b/i, /\bnothing here is corroborated\b/i,
  /\bthat count describes my search, not the state of the evidence\b/i, /\bwritten in marketing language\b/i,
  /\bsearched specifically for evidence against this\b/i, /\bcandidate pages? discovered\b/i, /\bset aside \d+ weaker candidates?\b/i,
];
const STRIP_PREFIX = [
  /^\s*(?:Here'?s )?[Tt]he short version:\s*/i, /^\s*The most relevant accepted evidence indicates:\s*/i,
  /^\s*The supporting signal I would keep next to it is:\s*/i, /^\s*A second useful signal is:\s*/i,
  /^\s*Current indexed headline:\s*/i,
];
const SECTION_HEADERS = new Set([
  'executive summary', 'narrated summary', 'key developments', 'source coverage', 'evidence summary',
  'recommended next action', 'validation details', 'release boundary', 'retrieved content summary',
  'what the sources said', 'sources that disagree on a number', 'what would change this',
  'still unknown', 'what would settle it',
]);
// The voice layer (answerWithSpokenSources) appends a natural attribution as a single trailing
// line: "Sources used: <name> from <host>; <name2> from <host2>." SPEAK the source NAMES so Solomon
// says how it got the answer, but DROP the robotic parts — the "Sources used:" label, the
// "from <host>" domain read-aloud, and the semicolon list — rendering one short spoken clause.
// Matches ONLY the inline form (a space/tab after the colon); the multi-line raw dump
// ("Sources used:\n- …") has a newline after the colon, fails this, and is deleted by STRIP_TO_END.
const SPOKEN_SOURCES_TAIL = /\s*\n*\s*Sources used:[ \t]+([^\n]+?)\s*$/i;
const SPOKEN_SOURCE_LEAD = "That's from"; // single tunable lead phrase for the spoken attribution
const BARE_DOMAIN = /^(?:https?:\/\/)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)+(?:\/\S*)?$/i;
function naturalSourceClause(rawList) {
  const names = String(rawList)
    .split(';')
    .map((item) => item.replace(/[.;,\s]+$/, '').replace(/\s+from\s+\S+$/i, '').trim())
    .filter(Boolean)
    .filter((name) => !BARE_DOMAIN.test(name)); // never speak a raw domain/URL as a "source name"
  if (names.length === 0) return '';
  const joined = names.length === 1
    ? names[0]
    : names.length === 2
      ? `${names[0]} and ${names[1]}`
      : `${names.slice(0, -1).join(', ')}, and ${names[names.length - 1]}`;
  return `${SPOKEN_SOURCE_LEAD} ${joined}.`;
}
export function purifySpokenText(value) {
  const original = String(value ?? '').trim();
  if (!original) return '';
  if (WHOLE_ANSWER_REFUSAL.some((re) => re.test(original))) return SPOKEN_REFUSAL;
  let text = original;
  // Preserve the natural spoken source attribution BEFORE the meta-strip deletes it.
  text = text.replace(SPOKEN_SOURCES_TAIL, (_m, list) => {
    const clause = naturalSourceClause(list);
    return clause ? ` ${clause}` : '';
  });
  for (const re of STRIP_TO_END) text = text.replace(re, '');
  text = text.replace(/This is a personal [^.]*\.\s*I am (?:built for|optimized for) institutional decision accountability, but[^:]*:\s*/i, '');
  text = text.replace(/\s*\[\d+\]/g, '');
  text = text.replace(/\(Recalled —[^)]*\)/gi, '').replace(/\s*\(\d+ discarded as being about other subjects\)/gi, '');
  const segments = text.split(/(?<=[.!?…])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  const kept = [];
  for (const seg of segments) {
    if (SECTION_HEADERS.has(seg.toLowerCase().replace(/[:.]+$/, '').trim())) continue;
    if (DROP_SENTENCE.some((re) => re.test(seg))) continue;
    let s = seg;
    for (const re of STRIP_PREFIX) s = s.replace(re, '');
    s = s.trim();
    if (s) kept.push(s);
  }
  const purified = kept.join(' ').replace(/\s{2,}/g, ' ').trim();
  return purified || original;
}

/**
 * @param {object} o
 * @param {string} o.ttsExecutable  packaged solomon-kokoro-tts
 * @param {string} o.ttsModel       kokoro-v1.0.onnx
 * @param {string} o.ttsVoices      voices-v1.0.bin
 */
export function createKokoroRunner(o) {
  const spawn = o.spawn || nodeSpawn;
  // The Kokoro executable loads a 326MB ONNX model + boots a frozen Python runtime,
  // which takes ~17s cold (much more under app load). The OLD runner spawned a fresh
  // process for EVERY synthesis and killed it after — paying that entire cold start on
  // every single reply (measured 50-90s, sometimes hanging → no_audio). But the
  // executable speaks a persistent stdin protocol (tts.ready → {op:'synthesize'} →
  // tts.synthesized, repeatably), so we keep ONE process WARM: the model loads once
  // (ideally pre-warmed at arm time via warm()), and each subsequent synthesis is just
  // inference — ~2-3s. Calls are serialized (one op in flight) since turns are
  // serialized upstream; a dead process is lazily respawned on the next call.
  const synthTimeoutMs = o.synthTimeoutMs || 30000;
  // Kokoro cold-load is ~35s idle on this host (misaki G2P init + PyInstaller onefile unpack, NOT the
  // ONNX model — measured); under memory pressure (a research turn's Chrome captures competing during
  // warm on 8GB) it can exceed the old 120s and fail as `load_timeout`, so voice never starts. Give it
  // real headroom (240s) so warm SURVIVES contention. Env-tunable. The permanent fix is cutting the
  // ~35s itself (onedir build + lazy misaki), which needs a voice-runtime rebuild.
  const loadTimeoutMs = o.loadTimeoutMs || Number(process.env.SOLOMON_KOKORO_LOAD_TIMEOUT_MS || 0) || 240000;
  const outDir = o.outDir || null; // if provided, WAVs are kept there for playback then cleaned
  const requestedThreads = Number(o.threads ?? process.env.SOLOMON_KOKORO_THREADS);
  const ttsThreads = Number.isInteger(requestedThreads) && requestedThreads > 0
    ? Math.min(requestedThreads, boundedThreads(3)) : boundedThreads(3);

  let child = null;
  let ready = false;
  let readyWaiters = [];
  let pending = null;      // resolver for the in-flight synthesize (single slot — serialized)
  let buf = '';
  let chain = Promise.resolve();
  let cancelEpoch = 0;     // synth requests with generation < this are abandoned unstarted
  let disposed = false;
  let fingerprintPromise = null;
  let fingerprintStream = null;
  const fingerprintWaiters = new Set();
  const klog = (data) => { try { (o.log || (() => {}))('[kokoro]', data); } catch { /* */ } };

  function flushReady(ok) { const w = readyWaiters; readyWaiters = []; for (const r of w) { try { r(ok); } catch { /* */ } } }

  // Stream the model digest during loading instead of synchronously buffering
  // hundreds of MB after synthesis, when the operator may be trying to interrupt.
  function primeFingerprint() {
    if (!fingerprintPromise) fingerprintPromise = new Promise((resolve) => {
      const hash = createHash('sha256');
      let stream;
      try { stream = (o.modelStream || createReadStream)(o.ttsModel); }
      catch { resolve('unknown'); return; }
      fingerprintStream = stream;
      const timer = setTimeout(() => stream.destroy(new Error('fingerprint_timeout')), loadTimeoutMs);
      const finish = (value) => { clearTimeout(timer); if (fingerprintStream === stream) fingerprintStream = null; resolve(value); };
      stream.on('data', chunk => hash.update(chunk));
      stream.once('end', () => finish(hash.digest('hex').slice(0,16)));
      stream.once('error', () => finish('unknown'));
    });
    return fingerprintPromise;
  }

  function waitFingerprint() {
    return new Promise((resolve) => {
      const cancel = () => { fingerprintWaiters.delete(cancel); resolve(null); };
      fingerprintWaiters.add(cancel);
      primeFingerprint().then(value => { fingerprintWaiters.delete(cancel); resolve(value); });
    });
  }

  function cancelFingerprintWaiters() { for (const cancel of fingerprintWaiters) cancel(); }

  function killProc(proc) {
    // Frozen Python may have a bootloader child. Kill only this worker's own
    // process group so cancellation cannot leave the model running as an orphan.
    try {
      if (process.platform !== 'win32' && Number.isInteger(proc?.pid)) process.kill(-proc.pid, 'SIGKILL');
      else proc?.kill('SIGKILL');
    } catch { try { proc?.kill('SIGKILL'); } catch { /* already exited */ } }
  }

  function stopProc(reason) {
    const proc = child;
    child = null; ready = false;
    flushReady(false);
    const p = pending; pending = null;
    if (p) p({ event: 'tts.error', reason });
    killProc(proc);
  }

  function spawnProc() {
    ready = false; buf = '';
    klog({ event: 'spawning' });
    // Capture THIS child instance. cancel()/synth_timeout can SIGKILL + respawn, leaving an
    // old child's async 'data'/'exit' callbacks still attached and closing over the shared
    // module state. Guard every handler with `child !== proc` so a replaced child's late
    // output or exit can't clobber the freshly spawned warm process or resolve the next
    // turn's synth with a stale result.
    const proc = spawn(o.ttsExecutable, [], { shell: false, detached: process.platform !== 'win32', env: {
      HOME: process.env.HOME || '', TMPDIR: tmpdir(),
      // Voice is switchable: the operator picks it with SOLOMON_KOKORO_VOICE (any
      // Kokoro voice id, e.g. af_bella / am_michael / bm_george). af_heart is the
      // natural default when unset. A per-turn voiceAssetId (from personality
      // selection) still overrides this at synth time (see the synthesize op below).
      SOLOMON_KOKORO_ONNX_MODEL: o.ttsModel, SOLOMON_KOKORO_ONNX_VOICES: o.ttsVoices,
      SOLOMON_KOKORO_VOICE: process.env.SOLOMON_KOKORO_VOICE || 'af_heart',
      // Bound ONNX Runtime / OpenMP threads so synthesis doesn't peg every core.
      OMP_NUM_THREADS: String(ttsThreads), ORT_INTRA_OP_NUM_THREADS: String(ttsThreads),
    } });
    child = proc;
    // Frozen Python/ONNX can log enough to fill a pipe. Drain it so diagnostics
    // cannot deadlock synthesis; utterance content is not copied into app logs.
    proc.stderr?.resume?.();
    proc.stdout.on('data', (d) => {
      if (child !== proc) return; // output from a replaced/killed child — ignore
      buf += d; let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const l = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (!l) continue;
        let e; try { e = JSON.parse(l); } catch { continue; }
        if (e.event === 'tts.ready') { ready = true; klog({ event: 'ready', intraOpThreads: e.intraOpThreads, interOpThreads: e.interOpThreads, spinning: e.spinning }); flushReady(true); }
        else if (e.event === 'tts.synthesized' || e.event === 'tts.error') { const p = pending; pending = null; if (p) p(e); }
      }
    });
    const onGone = () => { if (child !== proc) return; klog({ event: 'process_gone', wasReady: ready }); child = null; ready = false; flushReady(false); const p = pending; pending = null; if (p) p({ event: 'tts.error', reason: 'process_exit' }); };
    proc.on('exit', onGone);
    proc.on('error', onGone);
  }

  function ensureReady() {
    return new Promise((resolve) => {
      if (disposed) { resolve(false); return; }
      if (child && ready) { resolve(true); return; }
      if (!child) spawnProc();
      const loadingChild = child;
      let done = false;
      let timer = null;
      const settle = (ok) => {
        if (done) return;
        done = true;
        if (timer) clearTimeout(timer);
        resolve(ok);
      };
      readyWaiters.push(settle);
      timer = setTimeout(() => {
        if (child === loadingChild && !ready) stopProc('load_timeout');
        settle(child === loadingChild && ready);
      }, loadTimeoutMs);
    });
  }

  async function doSynth(request, generation) {
    // Drop work for a superseded turn BEFORE touching the warm process — this is what
    // stops the identical sentence being re-synthesized once per superseded turn.
    if (disposed) return { ok: false, reason: 'disposed' };
    if (typeof generation === 'number' && generation < cancelEpoch) return { ok: false, reason: 'superseded' };
    primeFingerprint();
    const okReady = await ensureReady();
    if (disposed) return { ok: false, reason: 'disposed' };
    if (typeof generation === 'number' && generation < cancelEpoch) return { ok: false, reason: 'superseded' };
    if (!okReady || !child) return { ok: false, reason: 'tts_not_ready' };
    const modelFingerprint = await waitFingerprint();
    if (disposed || modelFingerprint === null || (typeof generation === 'number' && generation < cancelEpoch)) {
      return { ok: false, reason: disposed ? 'disposed' : 'superseded' };
    }
    // Reply audio is session-scoped (tts-session-cache.mjs): its folder is removed when the app quits.
    const dir = outDir || ttsReplyDir('kokoro-onnx-');
    const wav = join(dir, `cue-${request.cueId.replace(/[^a-z0-9]/gi, '_')}-${generation ?? 0}.wav`);
    const ev = await new Promise((resolve) => {
      let settled = false;
      const deadline = Date.now() + synthTimeoutMs;
      const finish = (v) => {
        if (settled) return;
        // A busy event loop may dispatch data before an overdue timer callback.
        // Such a response is still late; never turn it into a successful reply.
        if (v?.event === 'tts.synthesized' && Date.now() > deadline) {
          killProc(child); child = null; ready = false; flushReady(false);
          v = { event: 'tts.error', reason: 'synth_timeout' };
        }
        settled = true; clearTimeout(timer); resolve(v);
      };
      const timer = setTimeout(() => {
        if (pending === finish) pending = null;
        // A synth that never answers means the process is WEDGED — kill it so the
        // next turn respawns clean instead of timing out against the same corpse.
        klog({ event: 'synth_timeout', killing: !!child });
        killProc(child);
        child = null; ready = false;
        finish({ event: 'tts.error', reason: 'synth_timeout' });
      }, synthTimeoutMs);
      pending = finish;
      try {
        const requestedSpeed = Number(request?.prosody?.rateMultiplier);
        // Operator speed knob. SOLOMON_VOICE_SPEED scales the delivery so the operator can make
        // Solomon talk faster WITHOUT changing the voice — Kokoro's `speed` only changes pace, not
        // timbre, so the natural neural voice is preserved. Widened clamp (0.7–1.6) gives real
        // headroom to speed up; default 1.0 keeps today's pace. Set e.g. SOLOMON_VOICE_SPEED=1.3.
        const voiceSpeedKnob = Number(process.env.SOLOMON_VOICE_SPEED);
        const knob = Number.isFinite(voiceSpeedKnob) && voiceSpeedKnob > 0 ? voiceSpeedKnob : 1;
        const base = Number.isFinite(requestedSpeed) ? requestedSpeed : 1;
        // HUMAN-QUALITY SPEED PIN (operator directive): Kokoro turns robotic/clipped when driven fast,
        // so the delivery pace is hardcoded to a natural human band — ceiling 1.05, floor 0.85 — and no
        // SOLOMON_VOICE_SPEED knob or prosody rate can push it past human. Kokoro's `speed` changes pace
        // only, not timbre, so the natural neural voice is preserved at this band.
        const speed = Math.min(1.05, Math.max(0.85, base * knob));
        child.stdin.write(JSON.stringify({ op: 'synthesize', text: normalizeSpokenText(request.text), out: wav, voice: request.voiceAssetId || process.env.SOLOMON_KOKORO_VOICE || 'af_heart', speed }) + '\n');
      }
      catch { if (pending === finish) pending = null; finish({ event: 'tts.error', reason: 'stdin_write_failed' }); }
    });
    const synth = ev && ev.event === 'tts.synthesized' ? ev : null;
    if (disposed || (typeof generation === 'number' && generation < cancelEpoch)) {
      if (outDir) { try { rmSync(wav, { force: true }); } catch { /* best effort */ } }
      else secureCleanup(dir);
      return { ok: false, reason: disposed ? 'disposed' : 'superseded' };
    }
    if (!synth || !(synth.samples > 0) || !(synth.rms > 0.001) || !existsSync(wav)) {
      if (!outDir) secureCleanup(dir);
      return { ok: false, reason: (ev && ev.reason) || 'no_audio' };
    }
    const digestStarted = Date.now();
    const audioDigest = fileDigest(wav);
    const result = {
      responseId: request.responseId, cueId: request.cueId,
      sampleRate: synth.sampleRate, channels: synth.channels,
      durationMs: Math.round((synth.durationSec || 0) * 1000), samples: synth.samples, rms: synth.rms,
      audioDigest, runtimeVersion: 'kokoro-onnx', modelDigest: modelFingerprint,
      timing: { ...synth.timing, artifactDigestMs: Date.now() - digestStarted },
      sequence: request.sequence,
      // Carry the synthesized WAV path THROUGH the orchestrator's narrationResults
      // (which forwards `result` to playback.play) so the live main-process player
      // can actually sound it. The temp file is still cleaned by the playback owner.
      wavPath: wav,
    };
    return { ok: true, result, wavPath: wav, tempArtifact: outDir ? wav : null, _cleanupDir: outDir ? null : dir };
  }

  return {
    // Pre-load the model WITHOUT synthesizing (call at arm time to hide the cold start).
    async warm() {
      if (disposed) return { ok: false, reason: 'disposed' };
      primeFingerprint();
      const ok = await ensureReady();
      if (ok) await waitFingerprint();
      return { ok: ok && !disposed, reason: disposed ? 'disposed' : ok ? undefined : 'load_timeout' };
    },
    async synthesize({ request, generation } = {}) {
      const run = chain.then(() => doSynth(request, generation));
      chain = run.then(() => {}, () => {}); // keep the serialization chain alive on failure
      return run;
    },
    // Real cancel. `generation` is the NEW (superseding) generation: everything below it
    // is abandoned. Setting cancelEpoch makes queued cues bail in doSynth before they
    // ever hit the process. If a synth is ACTUALLY in flight (pending set — only true
    // mid-SYNTHESIZING), reject it now so the orchestrator's await returns immediately
    // instead of after the full 3.4s decode, then kill+respawn the warm child so its
    // abandoned decode can't corrupt the serialized protocol for the next op and the
    // fresh process warms in the background during the new turn's capture/STT/governed
    // stages. Barges are SPEAKING-gated, where pending is normally null (synth already
    // done, audio playing) — so this rarely kills, avoiding a respawn storm.
    cancel(generation) {
      if (typeof generation === 'number') cancelEpoch = Math.max(cancelEpoch, generation);
      cancelFingerprintWaiters();
      // Release old callers waiting for load, while retaining the warming child
      // for the new turn. doSynth rechecks ownership after this await.
      flushReady(false);
      const p = pending;
      if (p) {
        pending = null;
        try { p({ event: 'tts.error', reason: 'cancelled' }); } catch { /* */ }
        killProc(child);
        child = null; ready = false; flushReady(false);
        if (!disposed) { try { spawnProc(); } catch { /* */ } }
      }
    },
    dispose() {
      disposed = true; cancelFingerprintWaiters();
      fingerprintStream?.destroy(new Error('disposed'));
      stopProc('disposed');
    },
  };
}

// --- Headless playback owner (validates + times the audio; no speaker) -------
/**
 * The ONE narration player for headless/deterministic runs. It validates the WAV,
 * accounts duration, supports stop/barge-in, and cleans up temp audio after play.
 * The live renderer supplies the real audible player; this proves the contract.
 */
export function createHeadlessPlaybackRunner(opts = {}) {
  const clock = opts.clock || (() => Date.now());
  const state = { playing: null, stopped: false, cueEvents: [] };
  return {
    state,
    async play({ cueId, result, wavPath }) {
      state.playing = cueId; state.stopped = false;
      state.cueEvents.push({ type: 'cue_start', cueId, atMs: clock() });
      // Validate the audio is real before "playing" it.
      const valid = result && result.samples > 0 && result.sampleRate > 0 && (!wavPath || existsSync(wavPath));
      if (!valid) { state.cueEvents.push({ type: 'cue_invalid', cueId }); return { ok: false }; }
      state.cueEvents.push({ type: 'cue_end', cueId, atMs: clock(), durationMs: result.durationMs });
      state.playing = null;
      // Reply audio is session-scoped (tts-session-cache.mjs) and cleared when the app quits — never per reply.
      return { ok: true };
    },
    stop({ reason } = {}) { state.stopped = true; state.playing = null; state.cueEvents.push({ type: 'stopped', reason: reason || 'stop', atMs: clock() }); },
    pause() {}, resume() {},
    position() { return 0; },
    events() { return state.cueEvents.slice(); },
  };
}

function fileDigest(p) { try { return createHash('sha256').update(readFileSync(p)).digest('hex').slice(0, 16); } catch { return 'unknown'; } }
// The STT (145MB) and TTS (326MB) model files are immutable for the app's lifetime,
// but their digest was recomputed on EVERY transcribe/synth just to fill a diagnostic
// field — hashing ~470MB per voice turn. Memoize by path; unique per-turn WAV files
// still go through fileDigest directly, so nothing accumulates.
const _modelDigestCache = new Map();
function modelDigest(p) { let d = _modelDigestCache.get(p); if (d === undefined) { d = fileDigest(p); _modelDigestCache.set(p, d); } return d; }
