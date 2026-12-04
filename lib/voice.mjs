// The voice stack with no window: macOS microphone → endpointing → the bundled whisper.cpp → a governed
// turn → Apple's own `say`. Nothing stays resident between utterances (whisper loads per utterance).
//
// Authority: every voice turn is sent as mode 'voice' with a solvox2 owner attestation minted for the exact
// text sent (owner-voice.mjs). The server's PrincipalVerifier re-checks it: only the enrolled owner's live
// voice becomes owner_voice and can approve ("yes, go ahead"); anything else (no print, another voice,
// Solomon's own echo, a replayed token, speech over Solomon) stays unverified voice: ask, answer, propose.
// The wake phrase is never sent, so it can never approve anything.
//
// No raw audio touches the disk: whisper reads the WAV on stdin, the speaker sidecar gets PCM on stdin, and
// each utterance's samples (and its embedding) are zero-filled once it is handled.

import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';

export const SAMPLE_RATE = 16_000;

// ── wake word ────────────────────────────────────────────────────────────────
/**
 * The operator's wake phrases from the spotter's keywords file ("▁SO LO M ON @hey_solomon" → "hey solomon",
 * "solomon"). Never a hardcoded name: the file is what the desktop spotter hears. Pure.
 */
export function wakePhrasesFromKeywords(text) {
  const out = new Set();
  for (const line of String(text ?? '').split('\n')) {
    const label = /@([\w-]+)\s*$/.exec(line.trim())?.[1];
    if (!label) continue;
    const phrase = label.replace(/[_-]+/g, ' ').trim().toLowerCase();
    if (!phrase) continue;
    out.add(phrase);
    const bare = phrase.replace(/^(hey|ok|okay|hi|yo)\s+/, '');
    if (bare && bare !== phrase) out.add(bare);
  }
  return [...out].sort((a, b) => b.length - a.length);
}

export function readWakePhrases(files, read = (p) => readFileSync(p, 'utf8')) {
  for (const file of files) {
    try {
      const phrases = wakePhrasesFromKeywords(read(file));
      if (phrases.length) return phrases;
    } catch { /* next */ }
  }
  return [];
}

/** {addressed, command}: strips a leading wake phrase. Pure. */
export function splitWake(transcript, phrases) {
  const text = String(transcript ?? '').trim();
  const norm = text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();
  for (const phrase of phrases) {
    if (norm === phrase) return { addressed: true, command: '' };
    if (norm.startsWith(`${phrase} `)) {
      const words = phrase.split(' ').length;
      const command = text.split(/\s+/).slice(words).join(' ').replace(/^[\s,.:;!?-]+/, '').trim();
      return { addressed: true, command };
    }
  }
  return { addressed: false, command: text };
}

// ── sleep / wake ─────────────────────────────────────────────────────────────
export const DEFAULT_WAKE_PHRASES = Object.freeze(['ghost wake up', 'hey ghost', 'wake up ghost', 'ghost']);
export const DEFAULT_SLEEP_PHRASES = Object.freeze(['ghost go to sleep', 'go to sleep ghost', 'go to sleep', 'ghost sleep']);
/** Heard while already awake, these get "I'm here." locally: never a command sent to Solomon. */
export const AWAKE_CHECK_PHRASES = Object.freeze(['wake up', 'are you there', 'you there', 'are you awake', 'you awake', 'are you listening']);

const normPhrase = (t) => String(t ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').replace(/\s+/g, ' ').trim();

/**
 * Always on, asleep by default. Asleep, only a wake phrase does anything (nothing else heard is sent
 * anywhere). "Ghost, wake up" (or the operator's own Solomon wake word) wakes it; awake, every utterance
 * is a command with no wake word, until a sleep phrase or `idleMs` of silence. Waking is activation only:
 * it never approves anything. Pure: handle(transcript, nowMs) → {action, text}.
 */
export function createWakeState({ wakePhrases, sleepPhrases = DEFAULT_SLEEP_PHRASES, idleMs = 120_000 } = {}) {
  const wakes = [...new Set((wakePhrases ?? DEFAULT_WAKE_PHRASES).map(normPhrase).filter(Boolean))].sort((a, b) => b.length - a.length);
  const sleeps = [...new Set(sleepPhrases.map(normPhrase).filter(Boolean))];
  let awakeUntil = 0;
  return {
    get awake() { return awakeUntil > 0; },
    handle(transcript, now = Date.now()) {
      if (awakeUntil && now > awakeUntil) awakeUntil = 0;
      const said = normPhrase(transcript);
      if (!said) return { action: 'ignore', text: '' };
      if (awakeUntil && sleeps.includes(said)) { awakeUntil = 0; return { action: 'sleep', text: '' }; }
      if (awakeUntil && AWAKE_CHECK_PHRASES.includes(said)) { awakeUntil = now + idleMs; return { action: 'wake', text: '' }; }
      const { addressed, command } = splitWake(transcript, wakes);
      if (addressed) {
        awakeUntil = now + idleMs;
        return command && !sleeps.includes(normPhrase(command)) ? { action: 'command', text: command, woke: true } : { action: 'wake', text: '' };
      }
      if (!awakeUntil) return { action: 'ignore', text: '' };
      awakeUntil = now + idleMs;
      return { action: 'command', text: String(transcript).trim() };
    },
    touch(now = Date.now()) { if (awakeUntil) awakeUntil = now + idleMs; },
    sleep() { awakeUntil = 0; },
  };
}

/** Whisper's non-speech placeholders ("[BLANK_AUDIO]", "(music)") and empty strings. Pure. */
export function isNonSpeech(text) {
  const t = String(text ?? '').trim();
  return !t || /^[[(][^\])]*[\])]$/.test(t) || /^\W+$/.test(t);
}

// ── endpointing ──────────────────────────────────────────────────────────────
/**
 * Energy endpointer over 16 kHz mono s16le. push(Buffer) → completed utterances ({samples: Int16Array,
 * speechMs}[]; speechMs counts voiced frames only, never the pre-roll or the trailing silence, so it can only
 * under-state). The noise floor adapts on non-speech frames, so a fan or a quiet room both work. Pure (no I/O).
 */
export function createSegmenter({
  frameMs = 30, ratio = 3, absMin = 350, startFrames = 3, endSilenceMs = 750, maxMs = 15_000, minSpeechMs = 350,
} = {}) {
  const frameLen = (SAMPLE_RATE / 1000) * frameMs;
  let floor = 200;
  let carry = new Int16Array(0);
  let voicedRun = 0;
  let inSpeech = false;
  let silenceMs = 0;
  let speechMs = 0;
  let frames = [];
  let pre = [];

  const rms = (f) => { let s = 0; for (let i = 0; i < f.length; i += 1) s += f[i] * f[i]; return Math.sqrt(s / f.length); };

  function push(buffer) {
    const incoming = new Int16Array(buffer.buffer, buffer.byteOffset, Math.floor(buffer.byteLength / 2));
    const all = new Int16Array(carry.length + incoming.length);
    all.set(carry); all.set(incoming, carry.length);
    const done = [];
    let at = 0;
    for (; at + frameLen <= all.length; at += frameLen) {
      const frame = all.slice(at, at + frameLen);
      const level = rms(frame);
      const voiced = level > Math.max(floor * ratio, absMin);
      if (!inSpeech) {
        if (!voiced) floor = floor * 0.95 + level * 0.05;
        pre.push(frame); if (pre.length > startFrames + 5) pre.shift();
        voicedRun = voiced ? voicedRun + 1 : 0;
        if (voicedRun >= startFrames) { inSpeech = true; frames = [...pre]; speechMs = voicedRun * frameMs; silenceMs = 0; pre = []; }
        continue;
      }
      frames.push(frame);
      if (voiced) { speechMs += frameMs; silenceMs = 0; } else silenceMs += frameMs;
      if (silenceMs >= endSilenceMs || frames.length * frameMs >= maxMs) {
        if (speechMs >= minSpeechMs) done.push({ samples: concat(frames), speechMs });
        inSpeech = false; frames = []; voicedRun = 0; silenceMs = 0; speechMs = 0;
      }
    }
    carry = all.slice(at);
    return done;
  }
  function reset() { carry = new Int16Array(0); inSpeech = false; frames = []; pre = []; voicedRun = 0; silenceMs = 0; speechMs = 0; }
  return { push, reset, get floor() { return floor; }, get inSpeech() { return inSpeech; } };
}

function concat(frames) {
  const out = new Int16Array(frames.reduce((n, f) => n + f.length, 0));
  let o = 0; for (const f of frames) { out.set(f, o); o += f.length; }
  return out;
}

/** 16-bit PCM WAV bytes. Pure. */
export function wavBytes(samples, sampleRate = SAMPLE_RATE) {
  const data = Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8);
  h.write('fmt ', 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(sampleRate, 24); h.writeUInt32LE(sampleRate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

// ── native I/O ───────────────────────────────────────────────────────────────
function run(cmd, args, { timeoutMs = 30_000, input } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    let out = ''; let err = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    if (input) { child.stdin.on('error', () => {}); child.stdin.end(input); }
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.once('error', (e) => { clearTimeout(timer); resolve({ code: -1, out, err: String(e.message) }); });
    child.once('exit', (code) => { clearTimeout(timer); resolve({ code, out, err }); });
  });
}

/** whisper.cpp reads the WAV on stdin (`-f -`) and prints the text on stdout (`-otxt -of -`): no file. */
export async function transcribe(samples, { whisper, model, language = 'en' }) {
  const wav = wavBytes(samples);
  try {
    const r = await run(whisper, ['-m', model, '-f', '-', '-l', language, '-nt', '-np', '-otxt', '-of', '-'], { timeoutMs: 30_000, input: wav });
    return r.code === 0 ? r.out.replace(/\s+/g, ' ').trim() : '';
  } finally { wav.fill(0); }
}

/** Apple's own voice, headless and zero-resident. {done, stop}: stop() cuts it off at once (barge-in). */
export function speak(text, { voice = process.env.SOL_GHOST_SAY_VOICE } = {}) {
  const line = String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 1200);
  if (!line) return { done: Promise.resolve(), stop: () => {} };
  const child = spawn('/usr/bin/say', [...(voice ? ['-v', voice] : []), line], { stdio: 'ignore' });
  const done = new Promise((resolve) => { child.once('exit', resolve); child.once('error', resolve); });
  return { done, stop: () => { try { child.kill('SIGKILL'); } catch { /* already done */ } } };
}

/**
 * Barge-in while Solomon talks. The mic hears Solomon's own voice through the speakers, so the bar is
 * set from that echo: the first `warmupMs` of playback learn the echo level, then speech that stays
 * `ratio`× above it for `holdMs` is you talking over it. Pure: feed it chunk RMS levels with their ms.
 */
export function createBargeDetector({ ratio = 2.5, absMin = 900, warmupMs = 500, holdMs = 300, guardMs = 700, onsetRatio = 2 } = {}) {
  // `say` is silent for its first few hundred ms. Learning the "echo" from that silence made Solomon's own
  // voice look like you talking over it, so it cut itself off. Now: room level until playback is audible,
  // then `warmupMs` of the echo itself, and never a barge-in inside the first `guardMs`.
  let elapsed = 0; let room = 0; let roomN = 0; let onset = -1; let echo = 0; let echoN = 0; let over = 0;
  return {
    push(level, ms) {
      elapsed += ms;
      if (onset < 0) {
        if (roomN >= 2 && level > Math.max(room * onsetRatio, absMin / 3)) onset = elapsed;
        else { room = (room * roomN + level) / (roomN + 1); roomN += 1; return false; }
      }
      if (elapsed - onset <= warmupMs) { echo = Math.max(echo, level) * 0.5 + ((echo * echoN + level) / (echoN + 1)) * 0.5; echoN += 1; return false; }
      if (level > Math.max(echo * ratio, absMin)) over += ms; else { over = 0; echo = echo * 0.95 + Math.min(level, echo * ratio) * 0.05; }
      return elapsed >= guardMs && over >= holdMs;
    },
    reset() { elapsed = 0; room = 0; roomN = 0; onset = -1; echo = 0; echoN = 0; over = 0; },
  };
}

export function chunkLevel(buffer) {
  const n = Math.floor(buffer.byteLength / 2);
  if (!n) return { level: 0, ms: 0 };
  const a = new Int16Array(buffer.buffer, buffer.byteOffset, n);
  let sum = 0; for (let i = 0; i < n; i += 1) sum += a[i] * a[i];
  return { level: Math.sqrt(sum / n), ms: (n / SAMPLE_RATE) * 1000 };
}

/** The default input device as 16 kHz mono s16le on stdout (sox; ffmpeg avfoundation as the fallback). */
export function openMicrophone({ sox = '/opt/homebrew/bin/sox', ffmpeg = '/opt/homebrew/bin/ffmpeg', exists }) {
  if (exists(sox)) return spawn(sox, ['-q', '-d', '-t', 'raw', '-r', String(SAMPLE_RATE), '-e', 'signed', '-b', '16', '-c', '1', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
  if (exists(ffmpeg)) return spawn(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'avfoundation', '-i', ':0', '-ac', '1', '-ar', String(SAMPLE_RATE), '-f', 's16le', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
  return null;
}

/**
 * One captured utterance → at most one governed turn. `utt` = {samples, speechMs, overlap, endedAt, utteranceId}.
 * It is transcribed and, when an owner voice is installed (`embed`/`attest`), the SAME audio is embedded and
 * the owner attestation is minted for exactly the command text that `onCommand` will POST. Only a command is
 * ever sent: a wake or sleep phrase never reaches Solomon, so waking can never approve anything. Asleep, an
 * utterance is embedded only once it turns out to be addressed to Ghost. The samples and the embedding are
 * zero-filled before this resolves.
 */
export function createUtteranceHandler({ wake, transcribe: stt, embed = null, attest = null, onCommand, say, onState = () => {}, log = () => {}, resetSegmenter = () => {} }) {
  return async function handle(utt) {
    let early = null;
    let embedding = null;
    try {
      // Awake, nearly every utterance is a command: embed while whisper runs (the token must reach the
      // server within its 15 s age limit). Asleep, nothing heard is analysed beyond the wake check.
      if (embed && wake.awake) early = Promise.resolve(embed(utt)).catch(() => null);
      const heard = await stt(utt.samples);
      if (isNonSpeech(heard)) return { action: 'ignore' };
      const step = wake.handle(heard);
      if (step.action === 'ignore') { log('asleep_ignored', { chars: heard.length }); return step; }
      if (step.action === 'sleep') { log('sleep'); await say('Going to sleep.'); resetSegmenter(); onState('asleep'); return step; }
      if (step.action === 'wake') { log('wake'); onState('awake'); await say("I'm here."); resetSegmenter(); onState('awake'); return step; }
      log('heard', { text: step.text, woke: step.woke === true });
      onState('thinking');
      let owner = null;
      if (attest) {
        embedding = early ? await early : (embed ? await Promise.resolve(embed(utt)).catch(() => null) : null);
        early = null;
        owner = attest({ embedding, utt, transcript: step.text });
        log('owner_decision', { reason: owner?.decision?.reason ?? 'none', similarity: owner?.decision?.similarity ?? null, speechMs: utt.speechMs, overlap: utt.overlap === true, attested: Boolean(owner?.token) });
      }
      await onCommand(step.text, { attestation: owner?.token ?? null, decision: owner?.decision ?? null });
      wake.touch();
      resetSegmenter();
      onState(wake.awake ? 'awake' : 'asleep');
      return step;
    } finally {
      utt.samples?.fill?.(0);
      embedding?.fill?.(0);
      if (early) early.then((e) => e?.fill?.(0));
    }
  };
}

/**
 * The live loop. `onCommand(text, {attestation, decision})` runs a governed turn, speaks its reply through
 * `say`, and returns {followUp}. While `isSpeaking()` the mic only listens for barge-in (talking over Solomon
 * stops it at once); an utterance that was being captured when Solomon started speaking is marked as captured
 * during narration, so it can never be the owner's word. `ownerVoice` (owner-voice.mjs) is optional: without
 * it every turn carries no attestation and stays unverified voice.
 */
export function startVoiceLoop({ paths, exists, onCommand, say, isSpeaking, interrupt = () => {}, onState = () => {}, log = () => {}, language = process.env.SOL_GHOST_LANG || 'en', ownerVoice = null }) {
  // Ghost's own wake phrases, plus the operator's Solomon wake word from the spotter file (both wake it).
  const custom = String(process.env.SOL_GHOST_WAKE_PHRASES || '').split(',').map((p) => p.trim()).filter(Boolean);
  const phrases = [...(custom.length ? custom : DEFAULT_WAKE_PHRASES), ...readWakePhrases(paths.voice.wakeKeywords)];
  const wake = createWakeState({ wakePhrases: phrases });
  if (!exists(paths.voice.whisper) || !exists(paths.voice.sttModel)) return { ok: false, reason: 'the bundled whisper.cpp or its model is missing from Solomon.app' };
  const mic = openMicrophone({ exists });
  if (!mic) return { ok: false, reason: 'no microphone tool (brew install sox)' };

  const segmenter = createSegmenter();
  // True when Solomon spoke while the utterance now being captured was in progress.
  let capturedOverNarration = false;
  const handle = createUtteranceHandler({
    wake, say, onState, log, onCommand,
    transcribe: (samples) => transcribe(samples, { whisper: paths.voice.whisper, model: paths.voice.sttModel, language }),
    embed: ownerVoice?.embed ?? null,
    attest: ownerVoice?.attest ?? null,
    resetSegmenter: () => { segmenter.reset(); capturedOverNarration = false; },
  });
  let busy = false;
  const queue = [];

  async function drain() {
    if (busy) return;
    busy = true;
    try {
      while (queue.length) {
        const utt = queue.shift();
        try { await handle(utt); } catch (error) { log('utterance_failed', { message: String(error?.message || error).slice(0, 160) }); }
      }
    } finally { busy = false; }
  }

  const barge = createBargeDetector();
  let wasSpeaking = false;
  let lastAwake = false;
  const idleWatch = setInterval(() => { if (lastAwake && !wake.awake) onState('asleep'); lastAwake = wake.awake; }, 1_000);
  idleWatch.unref?.();
  mic.stdout.on('data', (chunk) => {
    if (isSpeaking()) {
      if (segmenter.inSpeech) capturedOverNarration = true;
      if (!wasSpeaking) { barge.reset(); wasSpeaking = true; }
      const { level, ms } = chunkLevel(chunk);
      if (process.env.SOL_GHOST_BARGE !== '0' && barge.push(level, ms)) {
        log('barge_in', { level: Math.round(level) });
        interrupt();
        wake.touch(); // still awake: what you say next is the command
        segmenter.reset();
        capturedOverNarration = false;
      }
      return;
    }
    wasSpeaking = false;
    const before = segmenter.inSpeech;
    if (!before) capturedOverNarration = false; // anything completed in this chunk started after Solomon spoke
    for (const { samples, speechMs } of segmenter.push(chunk)) {
      queue.push({ samples, speechMs, overlap: capturedOverNarration, endedAt: Date.now(), utteranceId: ownerVoice?.newUtteranceId?.() ?? null });
      capturedOverNarration = false;
    }
    // The indicator only says "hearing you" while awake; asleep it is listening for the wake phrase alone.
    if (wake.awake && segmenter.inSpeech !== before) onState(segmenter.inSpeech ? 'hearing' : 'awake');
    if (queue.length) void drain();
  });
  mic.stderr.on('data', (d) => log('mic_stderr', { line: String(d).trim().slice(0, 200) }));
  mic.once('exit', (code) => log('mic_exit', { code }));
  onState('asleep');
  return { ok: true, phrases, isAwake: () => wake.awake, stop: () => { clearInterval(idleWatch); try { mic.kill('SIGTERM'); } catch { /* gone */ } } };
}
