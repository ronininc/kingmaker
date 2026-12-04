import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKokoroAneRunner, withSameVoiceRetry, KOKORO_ANE_MODEL_DIRS } from '../../desktop/kokoro-ane-tts.mjs';
import {
  splitForStream, sentencesOf, gateAndConditionPcm, crossfadeJoin, readPcmWav, playStreamed, createPieceStream,
} from '../../desktop/voice-stream.mjs';
import { makeRoomForKokoro, planRelease, solomonModelRoster, assessPressure, parseMemoryReadout } from '../../desktop/voice-make-room.mjs';

// SENTENCE-STREAMED SPEECH, PROGRESS-EXTENDED DEADLINES, AUDIO GATE, CLEAN SEAMS, MAKE ROOM.
// Fake resident servers (node scripts speaking the kokoro-ane-server JSON-lines protocol) and fake players.
// No real model, no audio device, no network.
const dir = mkdtempSync(join(tmpdir(), 'voice-stream-test-'));
process.env.SOLOMON_TTS_SESSION_ROOT = join(dir, 'tts-sessions');
const models = join(dir, 'models');
for (const d of KOKORO_ANE_MODEL_DIRS) mkdirSync(join(models, d), { recursive: true });
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let passed = 0; let failed = 0;
async function check(name, fn) {
  const t0 = Date.now();
  try { await fn(); passed += 1; console.log(`  ok  ${name} (${Date.now() - t0}ms)`); }
  catch (e) { failed += 1; console.log(`  FAIL ${name}: ${e.message}`); }
}

// ── fake resident server ────────────────────────────────────────────────────────────────────────────────
// Speech audio: 220 Hz sine at 0.25 (−12 dBFS peak), text.length/14 s long (14 chars/s), with 150 ms of
// silence at both ends. Markers in the text pick a defect: NANPIECE / ALWAYSBAD (NaN float WAV), FLAKY (NaN
// the first time only), SILENTPIECE, CLIPPIECE (full-scale square), FASTPIECE (0.2 s for the whole text),
// SLOW (answers after `slow` ms), HANG (never answers). Every request is logged with its arrival time + voice.
let serverN = 0;
function fakeServer({ readyMs = 20, firstDelay = 5, delay = 5, slow = 300 } = {}) {
  const log = join(dir, `server-${++serverN}.jsonl`);
  writeFileSync(log, '');
  const file = join(dir, `server-${serverN}`);
  writeFileSync(file, `#!${process.execPath}
const fs = require('fs'); let buf = ''; let n0 = 0; let queue = Promise.resolve(); const seen = {};
const LOG = ${JSON.stringify(log)};
fs.appendFileSync(LOG, JSON.stringify({ boot: Date.now() }) + '\\n');
const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
setTimeout(() => out({ event: 'ready', loadMs: ${readyMs} }), ${readyMs});
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
function header(b, dataLen, format, bits, sr) { b.write('RIFF'); b.writeUInt32LE(36 + dataLen, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16); b.writeUInt16LE(format, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * bits / 8, 28); b.writeUInt16LE(bits / 8, 32); b.writeUInt16LE(bits, 34); b.write('data', 36); b.writeUInt32LE(dataLen, 40); }
function wav(path, kind, text) {
  const sr = 24000;
  if (kind === 'nan') { const n = sr / 2; const b = Buffer.alloc(44 + n * 4); header(b, n * 4, 3, 32, sr); for (let k = 0; k < n; k++) b.writeFloatLE(k % 50 === 0 ? NaN : Math.sin(k / 9) * 0.25, 44 + k * 4); fs.writeFileSync(path, b); return n; }
  const speechSec = kind === 'fast' ? 0.2 : Math.max(0.4, text.length / 14);
  const pad = Math.round(sr * 0.15); const sp = Math.round(sr * speechSec); const n = pad * 2 + sp;
  const b = Buffer.alloc(44 + n * 2); header(b, n * 2, 1, 16, sr);
  for (let k = 0; k < n; k++) {
    const inSpeech = k >= pad && k < pad + sp; let v = 0;
    if (kind === 'clip') v = inSpeech ? (Math.sin(k / 9) >= 0 ? 1 : -1) : 0;
    else if (kind !== 'silent' && inSpeech) { const j = k - pad; v = Math.sin((2 * Math.PI * 220 * j) / sr) * 0.25 * Math.min(1, j / 120, (sp - j) / 120); } // phase-0 onset, 5 ms ramps
    b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(v * 32767))), 44 + k * 2);
  }
  fs.writeFileSync(path, b); return n;
}
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) {
  const r = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
  fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), text: r.text, voice: r.voice, id: r.id }) + '\\n');
  if (r.text.includes('HANG')) continue;
  queue = queue.then(async () => {
    const first = n0++ === 0;
    await wait(first ? ${firstDelay} : (r.text.includes('SLOW') ? ${slow} : ${delay}));
    seen[r.text] = (seen[r.text] || 0) + 1;
    const kind = r.text.includes('ALWAYSBAD') || r.text.includes('NANPIECE') || (r.text.includes('FLAKY') && seen[r.text] === 1) ? 'nan'
      : r.text.includes('SILENTPIECE') ? 'silent' : r.text.includes('CLIPPIECE') ? 'clip' : r.text.includes('FASTPIECE') ? 'fast' : 'speech';
    try { const n = wav(r.out, kind, r.text); fs.appendFileSync(LOG, JSON.stringify({ done: Date.now(), text: r.text }) + '\\n'); out({ event: 'synthesized', id: r.id, out: r.out, samples: n, sampleRate: 24000, ms: 3 }); }
    catch (e) { out({ event: 'error', id: r.id, reason: 'synthesize_failed: ' + e.message }); }
  });
} });`, { mode: 0o755 });
  const requests = () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { file, requests: () => requests().filter((e) => e.text !== undefined && e.t), boot: () => requests().find((e) => e.boot)?.boot, done: () => requests().filter((e) => e.done) };
}

// ── fake player (the afplay owner): records each piece's window; stop() kills the sounding piece ──────────
function fakePlayer({ msPerPiece = 100 } = {}) {
  const played = []; let current = null;
  return {
    played,
    playOne(wav, durationMs, { index, onStart }) {
      return new Promise((resolve) => {
        const rec = { wav, index, start: Date.now(), end: null };
        played.push(rec); onStart?.();
        const t = setTimeout(() => { rec.end = Date.now(); current = null; resolve({ ok: true, runtime: 'afplay' }); }, msPerPiece);
        current = { stop: () => { clearTimeout(t); rec.end = Date.now(); current = null; resolve({ ok: false, reason: 'wav_playback_failed' }); } };
      });
    },
    stop() { current?.stop(); },
  };
}

const logs = [];
const log = (tag, data) => logs.push({ tag, ...data });
const streamLogs = (phase) => logs.filter((l) => l.event === 'speech_stream' && (!phase || l.phase === phase));
const runners = [];
const runner = (server, extra = {}) => { const r = createKokoroAneRunner({ streamMinChars: 0, serverExecutable: server.file, modelRoot: models, log, ...extra }); runners.push(r); return r; };
const S = (topic) => `This sentence talks about the ${topic} and nothing else at all.`;
const REPLY4 = [S('weather in Mesa'), S('three new leads'), S('calendar for Friday'), S('invoice that is due')].join(' ');
const play = (result, player, stream = result.result.stream) => playStreamed({ first: { wav: result.wavPath, durationMs: result.result.durationMs }, stream, playOne: player.playOne, log: (e) => log('[voice]', e) });

try {
  console.log('voice-stream: splitting');
  await check('first piece is the first sentence; later pieces are sentences', () => {
    const p = splitForStream(REPLY4);
    assert.equal(p.length, 4); assert.equal(p[0], S('weather in Mesa'));
  });
  await check('a long first sentence opens with its first clause of 40+ characters at a comma', () => {
    const p = splitForStream('I checked every account you asked me about this morning, and the balances all line up with the ledger from last week. Done.');
    assert.equal(p[0], 'I checked every account you asked me about this morning,');
    assert.ok(p[0].length >= 40 && p.length >= 2);
  });
  await check('never splits inside $1,850.25, "Dr." or an initial; punctuation-only fragments merge', () => {
    assert.equal(sentencesOf('The total was $1,850.25 today. Dr. Smith agreed with J. Doe.').length, 2);
    const p = splitForStream('Okay, here is the whole summary for you now. ... — Then the second sentence follows right here. !');
    assert.ok(p.every((x) => /[\p{L}\p{N}]/u.test(x)), JSON.stringify(p));
  });

  console.log('voice-stream: audio gate (pure)');
  const sr = 24000;
  const sine = (sec, amp = 0.25, padSec = 0) => {
    const pad = Math.round(sr * padSec); const n = Math.round(sr * sec); const s = new Float32Array(n + 2 * pad);
    for (let k = 0; k < n; k++) s[pad + k] = Math.sin((2 * Math.PI * 220 * k) / sr) * amp;
    return { sampleRate: sr, channels: 1, samples: s };
  };
  const text40 = 'A normal piece of speech, forty chars ok'; // 40 chars ≈ 2.9 s at 14 chars/s
  await check('rejects NaN / infinite samples', () => {
    const p = sine(2.9); p.samples[100] = NaN; assert.equal(gateAndConditionPcm(p, text40).reason, 'non_finite');
    const q = sine(2.9); q.samples[5] = Infinity; assert.equal(gateAndConditionPcm(q, text40).reason, 'non_finite');
  });
  await check('rejects near silence (< −50 dBFS RMS)', () => {
    assert.equal(gateAndConditionPcm(sine(2.9, 0), text40).reason, 'silent');
    assert.equal(gateAndConditionPcm(sine(2.9, 0.003), text40).reason, 'silent'); // −53 dBFS RMS
  });
  await check('rejects severe clipping (> 1% at full scale), tolerates a few full-scale samples', () => {
    const p = sine(2.9); for (let k = 0; k < p.samples.length; k += 40) p.samples[k] = 1; // 2.5%
    assert.equal(gateAndConditionPcm(p, text40).reason, 'clipped');
    const q = sine(2.9); for (let k = 0; k < q.samples.length; k += 400) q.samples[k] = 1; // 0.25%
    assert.equal(gateAndConditionPcm(q, text40).ok, true);
  });
  await check('rejects speech-rate outliers (truncated or babbling); digits count as spoken length', () => {
    assert.equal(gateAndConditionPcm(sine(0.5), text40).reason, 'rate_fast');   // 80 chars/s
    assert.equal(gateAndConditionPcm(sine(12), text40).reason, 'rate_slow');    // 3.3 chars/s
    assert.equal(gateAndConditionPcm(sine(4.5), 'Due 2026 12 28 total 1850 25 ok').ok, true); // digits expand when spoken
  });
  await check('peak-normalizes to −2 dBFS but never lifts frames under the silence floor', () => {
    // 0.5 s speech | 0.5 s room noise at −66 dBFS | 0.5 s speech
    const a = sine(0.5); const b = sine(0.5); const n = new Float32Array(sr / 2);
    for (let k = 0; k < n.length; k++) n[k] = (k % 2 ? 1 : -1) * 0.0005;
    const pcm = { sampleRate: sr, channels: 1, samples: Float32Array.from([...a.samples, ...n, ...b.samples]) };
    const g = gateAndConditionPcm(pcm, 'Twenty one chars text');
    assert.equal(g.ok, true, g.reason);
    let peak = 0; for (const v of g.pcm.samples) peak = Math.max(peak, Math.abs(v));
    assert.ok(Math.abs(20 * Math.log10(peak) + 2) < 0.2, `peak ${20 * Math.log10(peak)} dBFS`);
    assert.ok(g.stats.gainDb > 9, 'the speech really was boosted ~10 dB');
    const mid = g.pcm.samples.subarray(sr / 2 + 480, sr - 480); // noise region, away from interpolation edges
    let noisePeak = 0; for (const v of mid) noisePeak = Math.max(noisePeak, Math.abs(v));
    assert.ok(noisePeak <= 0.00051, `noise was amplified to ${noisePeak}`);
  });

  console.log('voice-stream: seams (pure)');
  await check('trims edge silence to ~40 ms and fades both edges to zero', () => {
    const g = gateAndConditionPcm(sine(2.9, 0.25, 0.3), text40);
    assert.equal(g.ok, true, g.reason);
    assert.ok(Math.abs(g.stats.trimmedHeadMs - 260) <= 10 && Math.abs(g.stats.trimmedTailMs - 260) <= 10, JSON.stringify(g.stats));
    const s = g.pcm.samples;
    assert.ok(Math.abs(s[0]) < 1e-3 && Math.abs(s[s.length - 1]) < 1e-3, 'edges start/end at zero (no click)');
    assert.ok(Math.abs(g.stats.durationMs - 2980) <= 15, `2.9 s speech + 2x40 ms pad, got ${g.stats.durationMs}`);
  });
  await check('crossfade join: 40 ms overlap, no step at the seam', () => {
    const A = new Float32Array(sr / 2).fill(0.5); const B = new Float32Array(sr / 2).fill(-0.5); // naive concat = a 1.0 step
    const j = crossfadeJoin([{ sampleRate: sr, channels: 1, samples: A }, { sampleRate: sr, channels: 1, samples: B }], 40);
    assert.equal(j.samples.length, sr - Math.round(sr * 0.04));
    let maxStep = 0; for (let k = 1; k < j.samples.length; k++) maxStep = Math.max(maxStep, Math.abs(j.samples[k] - j.samples[k - 1]));
    assert.ok(maxStep < 0.002, `largest sample step ${maxStep}`);
  });

  console.log('voice-stream: streamed runner');
  const fast = fakeServer({ delay: 150, firstDelay: 5 });
  await check('time to first audio ≈ one piece, not the whole reply', async () => {
    const streamed = runner(fast); await streamed.warm();
    const whole = runner(fakeServer({ delay: 150 }), { stream: false }); await whole.warm();
    // 8 sentences (~500 chars): the whole-reply path voices it as three 220-char chunks before any audio.
    const LONG = `${REPLY4} ${REPLY4.replace(/This sentence/g, 'That line')}`;
    const t0 = Date.now(); const r = await streamed.synthesize({ request: { text: LONG, cueId: 'c:0' } }); const ttfa = Date.now() - t0;
    const t1 = Date.now(); const w = await whole.synthesize({ request: { text: LONG, cueId: 'c:0' } }); const wholeMs = Date.now() - t1;
    assert.ok(r.ok && r.result.streaming && r.result.streamPieces === 8, 'a streamed result');
    assert.ok(w.ok && !w.result.streaming, 'whole-reply result');
    assert.ok(ttfa < 350, `first piece ready in ${ttfa}ms (one piece ≈ 150 ms)`);
    assert.ok(wholeMs >= 450 && ttfa < wholeMs / 2, `whole reply ${wholeMs}ms vs streamed ${ttfa}ms`);
    assert.ok(!JSON.stringify(r.result).includes('"stream"'), 'the live stream is not serialized into receipts');
    r.result.stream.cancel('test');
  });
  await check('look-ahead: next piece voiced while one plays, never more than one ahead; played in order once', async () => {
    logs.length = 0;
    const srv = fakeServer({ delay: 60 }); const k = runner(srv); await k.warm();
    const r = await k.synthesize({ request: { text: REPLY4, cueId: 'c:0' } });
    const player = fakePlayer({ msPerPiece: 250 });
    const out = await play(r, player);
    assert.equal(out.ok, true, out.reason);
    assert.equal(player.played.length, 4); assert.deepEqual(player.played.map((p) => p.index), [0, 1, 2, 3]);
    assert.equal(new Set(player.played.map((p) => p.wav)).size, 4, 'no piece played twice');
    const req = srv.requests().filter((e) => e.text !== 'Ready.');
    assert.equal(req.length, 4, 'each piece voiced once');
    assert.ok(req[1].t < player.played[0].end, 'piece 2 was voiced WHILE piece 1 played');
    for (let i = 2; i < 4; i++) assert.ok(req[i].t >= player.played[i - 2].end - 2, `piece ${i + 1} not requested before piece ${i - 1} finished (one ahead)`);
    const done = streamLogs('done').at(-1); const fa = streamLogs('first_audio').at(-1);
    assert.ok(done && done.played === 4 && done.underruns === 0 && fa.ttfaMs >= 0, JSON.stringify(done));
  });
  await check('barge-in mid-stream stops playback and pending synthesis at once; no fallback, no retry', async () => {
    logs.length = 0;
    const srv = fakeServer({ delay: 60 }); const base = runner(srv); await base.warm();
    const voice = withSameVoiceRetry(base, log);
    const r = await voice.synthesize({ request: { text: REPLY4, cueId: 'c:0' } });
    const player = fakePlayer({ msPerPiece: 300 });
    const playing = play(r, player);
    await wait(120);
    const cancelAt = Date.now(); player.stop(); voice.cancel(); // what requestInterrupt does: playback.stop + kokoro.cancel
    const out = await playing;
    assert.equal(out.reason, 'speech_cancelled');
    assert.ok(Date.now() - cancelAt < 50, 'stopped at once');
    await wait(250);
    assert.equal(player.played.length, 1, 'nothing played after the barge-in');
    assert.equal(srv.requests().filter((e) => e.t > cancelAt + 20).length, 0, 'no piece voiced after the barge-in');
    assert.ok(!logs.some((l) => l.event === 'reply_voice_retry'), 'a cancel is never retried or substituted');
    // Cancel while the player WAITS on a piece that is not ready (no audio sounding): wakes it immediately.
    const slowSrv = fakeServer({ delay: 20, slow: 800 }); const k2 = runner(slowSrv); await k2.warm();
    const r2 = await k2.synthesize({ request: { text: `${S('opening line')} ${S('SLOW part')}`, cueId: 'c:0' } });
    const p2 = fakePlayer({ msPerPiece: 30 }); const playing2 = play(r2, p2);
    await wait(150); const at2 = Date.now(); k2.cancel();
    assert.equal((await playing2).reason, 'speech_cancelled'); assert.ok(Date.now() - at2 < 50, 'underrun wait woken by the cancel');
  });

  console.log('voice-stream: deadlines');
  await check('first pass (model paging in) is LOADING: soft deadline extended, finishes', async () => {
    logs.length = 0;
    const k = runner(fakeServer({ firstDelay: 400 }), { timeoutMs: 150, firstSynthMs: 3000 });
    assert.equal((await k.warm()).ok, true);
    assert.ok(logs.some((l) => l.event === 'deadline_extended' && l.reason === 'server_loading'), 'extension logged with its reason');
  });
  await check('a hung job with no progress dies at the soft deadline (not the 3x hard cap)', async () => {
    const k = runner(fakeServer(), { timeoutMs: 150 }); await k.warm();
    await wait(50); logs.length = 0;
    const t0 = Date.now(); const r = await k.synthesize({ request: { text: 'Please HANG on this one sentence forever.' } }); const ms = Date.now() - t0;
    assert.equal(r.reason, 'kokoro_ane_timeout');
    assert.ok(ms >= 140 && ms < 300, `died at ${ms}ms (soft 150, hard 450)`);
    assert.ok(!logs.some((l) => l.event === 'deadline_extended'), 'no progress, no extension');
  });
  await check('the piece right after a finished piece is extended (progress) up to its cap', async () => {
    logs.length = 0;
    const k = runner(fakeServer({ delay: 20, slow: 300 }), { timeoutMs: 200 }); await k.warm();
    const r = await k.synthesize({ request: { text: `${S('opening line')} ${S('SLOW middle')}`, cueId: 'c:0' } });
    const out = await play(r, fakePlayer({ msPerPiece: 30 }));
    assert.equal(out.ok, true); assert.equal(out.streamed.played, 2, 'the slow piece was not killed at 200 ms');
    assert.ok(logs.some((l) => l.event === 'deadline_extended' && l.reason === 'previous_piece_recent'));
  });
  await check('time waiting behind another synthesis is not counted against a piece', async () => {
    logs.length = 0;
    const k = runner(fakeServer({ delay: 250, firstDelay: 5 }), { timeoutMs: 350 }); await k.warm();
    const t0 = Date.now();
    const [a, b] = await Promise.all([k.synthesize({ request: { text: S('first cue') } }), k.synthesize({ request: { text: S('second cue') } })]);
    const wall = Date.now() - t0;
    assert.ok(a.ok && b.ok, `${a.reason} / ${b.reason}`);
    assert.ok(wall >= 480, `the second waited behind the first (${wall}ms > its 350 ms deadline)`);
    const waited = logs.filter((l) => l.event === 'synthesized').map((l) => l.queueWaitMs);
    assert.ok(Math.max(...waited) >= 200, `queue wait recorded separately: ${waited}`);
  });

  console.log('voice-stream: gate in the runner');
  await check('a rejected piece is retried ONCE in the same voice and then plays', async () => {
    logs.length = 0;
    const srv = fakeServer({ delay: 10 }); const k = runner(srv); await k.warm();
    const r = await k.synthesize({ request: { text: `${S('opening line')} This FLAKY sentence should come back on the retry.`, cueId: 'c:0' } });
    const out = await play(r, fakePlayer({ msPerPiece: 20 }));
    assert.equal(out.ok, true); assert.equal(out.streamed.played, 2);
    const flaky = srv.requests().filter((e) => e.text.includes('FLAKY'));
    assert.equal(flaky.length, 2, 'voiced twice'); assert.ok(flaky.every((e) => e.voice === 'af_heart'), 'same voice');
    assert.ok(logs.some((l) => l.event === 'audio_gate_rejected' && l.reason === 'non_finite'));
  });
  await check('a piece rejected twice is skipped as text; the reply continues; never another voice', async () => {
    logs.length = 0;
    const skipped = [];
    const srv = fakeServer({ delay: 10 }); const k = runner(srv, { onPieceSkipped: (s) => skipped.push(s) }); await k.warm();
    const r = await k.synthesize({ request: { text: `${S('opening line')} This ALWAYSBAD sentence can never be voiced well. ${S('closing line')}`, cueId: 'c:0' } });
    const player = fakePlayer({ msPerPiece: 20 }); const out = await play(r, player);
    assert.equal(out.ok, true); assert.equal(out.streamed.played, 2); assert.equal(out.streamed.skipped, 1);
    assert.equal(skipped.length, 1); assert.match(skipped[0].reason, /audio_gate_rejected:non_finite/); assert.match(skipped[0].text, /ALWAYSBAD/);
    assert.equal(srv.requests().filter((e) => e.text.includes('ALWAYSBAD')).length, 2, 'one same-voice retry, no more');
    assert.ok(srv.requests().every((e) => e.voice === 'af_heart'), 'one voice for every request');
    assert.ok(streamLogs('piece_skipped').some((l) => l.shownAsText));
  });
  await check('silence, clipping and a truncated rate are rejected with a same-voice retry, then shown as text', async () => {
    const srv = fakeServer({ delay: 5 }); const k = runner(srv); await k.warm();
    const voice = withSameVoiceRetry(k, log);
    for (const [marker, why] of [['SILENTPIECE', 'silent'], ['CLIPPIECE', 'clipped'], ['FASTPIECE', 'rate_fast']]) {
      logs.length = 0;
      const text = `This ${marker} reply has one sentence only.`;
      const r = await voice.synthesize({ request: { text } });
      assert.equal(r.reason, `audio_gate_rejected:${why}`, marker);
      assert.equal(srv.requests().filter((e) => e.text === text).length, 2, `${marker}: exactly one same-voice retry`);
      assert.ok(logs.some((l) => l.event === 'reply_voice_unavailable' && l.shownAsText), `${marker} shown as text`);
    }
  });
  await check('the played audio is trimmed, faded and normalized to −2 dBFS', async () => {
    const k = runner(fakeServer()); await k.warm();
    const r = await k.synthesize({ request: { text: S('normalization check') } });
    const pcm = readPcmWav(r.wavPath); const s = pcm.samples;
    let peak = 0; for (const v of s) peak = Math.max(peak, Math.abs(v));
    assert.ok(Math.abs(20 * Math.log10(peak) + 2) < 0.2, `peak ${(20 * Math.log10(peak)).toFixed(2)} dBFS (server gave −12)`);
    const lead = s.findIndex((v) => Math.abs(v) > 0.01) / pcm.sampleRate * 1000;
    assert.ok(lead <= 60, `leading silence ${lead.toFixed(0)} ms (server gave 150)`);
    assert.ok(Math.abs(s[0]) < 1e-3 && Math.abs(s[s.length - 1]) < 1e-3, 'faded edges');
  });
  await check('whole-reply path joins gated pieces with a crossfade and no clicks', async () => {
    logs.length = 0;
    const k = runner(fakeServer(), { stream: false }); await k.warm();
    const r = await k.synthesize({ request: { text: REPLY4 } });
    assert.ok(r.ok && existsSync(r.wavPath));
    assert.ok(logs.some((l) => l.event === 'chunked' && l.pieces === 2 && l.crossfadeMs === 40), 'REPLY4 (~250 chars) = two 220-char chunks, crossfaded');
    const s = readPcmWav(r.wavPath).samples;
    let maxStep = 0; for (let i = 1; i < s.length; i++) maxStep = Math.max(maxStep, Math.abs(s[i] - s[i - 1]));
    assert.ok(maxStep < 0.06, `largest sample step ${maxStep.toFixed(3)} (a click would be ≥ 0.2)`);
  });

  console.log('voice-stream: underrun');
  await check('an underrun waits silently and resumes with the next piece: no stutter, no replay', async () => {
    logs.length = 0;
    const k = runner(fakeServer({ delay: 20, slow: 400 })); await k.warm();
    const r = await k.synthesize({ request: { text: `${S('opening line')} ${S('second line')} ${S('SLOW third line')}`, cueId: 'c:0' } });
    const player = fakePlayer({ msPerPiece: 40 });
    const out = await play(r, player);
    assert.equal(out.ok, true); assert.equal(out.streamed.underruns >= 1, true);
    const u = streamLogs('underrun').find((l) => l.index === 2);
    assert.ok(u && u.waitMs >= 200, `underrun before piece 3 logged: ${JSON.stringify(u)}`);
    assert.deepEqual(player.played.map((p) => p.index), [0, 1, 2], 'each piece exactly once, in order');
    assert.equal(new Set(player.played.map((p) => p.wav)).size, 3, 'no audio replayed');
    for (let i = 1; i < player.played.length; i++) assert.ok(player.played[i].start >= player.played[i - 1].end, 'no overlap');
  });
  await check('a stream nobody plays is abandoned (its look-ahead does not linger)', async () => {
    logs.length = 0;
    let calls = 0;
    const s = createPieceStream({ texts: ['a b c', 'd e f'], synthPiece: async () => { calls += 1; return { ok: true, wav: 'x', info: { durationMs: 1 } }; }, abandonMs: 80, log: (e) => log('[t]', e) });
    s.begin(); await wait(150);
    assert.equal(s.cancelled, true); assert.equal(s.cancelReason, 'abandoned'); assert.equal(calls, 1, 'only the one look-ahead piece');
  });

  console.log('voice-stream: make room');
  const PS = (names) => ({ models: names.map((n) => (typeof n === 'string' ? { name: n, expires_at: new Date(Date.now() + 600000).toISOString() } : n)) });
  const fakeOllama = (resident) => {
    const calls = []; let live = [...resident];
    const fetchImpl = async (url, init = {}) => {
      calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null });
      if (url.endsWith('/api/ps')) return { ok: true, json: async () => PS(live) };
      if (url.endsWith('/api/generate')) { const m = JSON.parse(init.body).model; live = live.filter((x) => (x.name || x) !== m); return { ok: true, json: async () => ({ done: true }) }; }
      return { ok: false, status: 404, json: async () => ({}) };
    };
    return { calls, fetchImpl };
  };
  const sysctl = (out) => { const seen = []; const exec = async (file, args) => { seen.push([file, ...args]); if (out instanceof Error) throw out; return out; }; exec.seen = seen; return exec; };
  const HIGH = '12\ntotal = 6144.00M  used = 5300.00M  free = 844.00M  (encrypted)\n';
  const env = {};
  await check('high pressure: unloads ONLY Solomon\'s idle model via keep_alive 0 on 127.0.0.1:11434', async () => {
    logs.length = 0;
    const o = fakeOllama(['qwen3:1.7b', 'qwen3:0.6b', 'llama3.1:8b', 'whisper-large-v3-turbo']);
    const exec = sysctl(HIGH);
    const r = await makeRoomForKokoro({ reason: 'before_kokoro_load', log, env, exec, fetchImpl: o.fetchImpl });
    const unloads = o.calls.filter((c) => c.method === 'POST');
    assert.deepEqual(unloads.map((c) => c.body), [{ model: 'qwen3:1.7b', keep_alive: 0 }]);
    assert.ok(o.calls.every((c) => c.url.startsWith('http://127.0.0.1:11434/')), 'loopback Ollama only');
    assert.deepEqual(r.released, ['qwen3:1.7b'], 'verified released');
    const why = Object.fromEntries(r.kept.map((k) => [k.model, k.why]));
    assert.deepEqual(why, { 'qwen3:0.6b': 'voice_model', 'llama3.1:8b': 'not_solomons', 'whisper-large-v3-turbo': 'never_whisper' });
    assert.ok(logs.some((l) => l.event === 'make_room' && l.released?.[0] === 'qwen3:1.7b'), 'what was released is logged');
    assert.deepEqual(exec.seen, [['/usr/sbin/sysctl', '-n', 'kern.memorystatus_level', 'vm.swapusage']], 'one cheap sysctl, nothing else run');
  });
  await check('a model pinned forever is not Solomon\'s and is kept; whisper is never touched even if listed', () => {
    const roster = solomonModelRoster({ SOLOMON_RELEASABLE_OLLAMA_MODELS: 'qwen3:1.7b,qwen3:4b,whisper-server' });
    const plan = planRelease([{ name: 'qwen3:4b', expires_at: '2318-01-01T00:00:00Z' }, { name: 'whisper-server' }, { name: 'qwen3:1.7b' }], roster);
    assert.deepEqual(plan.release, ['qwen3:1.7b']);
    assert.deepEqual(plan.kept.map((k) => k.why).sort(), ['never_whisper', 'pinned_forever_not_solomons']);
  });
  await check('uncertain or calm: nothing is unloaded (low pressure, unreadable pressure, Ollama down)', async () => {
    for (const exec of [sysctl('60\ntotal = 6144.00M  used = 1000.00M  free = 5144.00M\n'), sysctl(new Error('sysctl missing')), sysctl('garbage')]) {
      const o = fakeOllama(['qwen3:1.7b']);
      const r = await makeRoomForKokoro({ log, env, exec, fetchImpl: o.fetchImpl });
      assert.equal(o.calls.length, 0, 'Ollama not even asked'); assert.deepEqual(r.released, []);
    }
    const down = await makeRoomForKokoro({ log, env, exec: sysctl(HIGH), fetchImpl: async () => { throw new Error('ECONNREFUSED'); } });
    assert.deepEqual(down.released, [], 'unreachable Ollama: no throw, nothing released');
    assert.equal(assessPressure(parseMemoryReadout('40\ntotal = 6144.00M  used = 5000.00M  free = 1144.00M')).high, true, 'heavy swap with <45% free is high');
    const src = readFileSync(new URL('../../desktop/voice-make-room.mjs', import.meta.url), 'utf8');
    assert.doesNotMatch(src, /\.kill\(|pkill|killall|spawn\(/, 'no process is ever signalled');
  });
  await check('runner makes room BEFORE the server spawns and before the FIRST reply only', async () => {
    const calls = [];
    const srv = fakeServer();
    const k = runner(srv, { makeRoom: async (reason) => { calls.push({ reason, t: Date.now() }); await wait(40); } });
    await k.warm();
    assert.equal(calls[0]?.reason, 'before_kokoro_load');
    assert.ok(srv.boot() >= calls[0].t + 35, 'server spawned after make-room finished');
    await k.synthesize({ request: { text: S('first reply') } });
    await k.synthesize({ request: { text: S('second reply') } });
    assert.deepEqual(calls.map((c) => c.reason), ['before_kokoro_load', 'before_first_reply']);
  });
  await check('live wiring: playback streams through playStreamed, stop cancels the stream, runner gets makeRoom', () => {
    const src = readFileSync(new URL('../../desktop/packaged-speech-live-runners.mjs', import.meta.url), 'utf8');
    assert.match(src, /makeRoom: \(reason\) => makeRoomForKokoro\(/);
    assert.match(src, /return await playStreamed\(\{/);
    assert.match(src, /if \(activeStream\) \{ const s = activeStream; activeStream = null; try \{ s\.cancel\(/);
  });
} finally {
  for (const r of runners) { try { r.dispose(); } catch { /* */ } }
  await wait(50);
  rmSync(dir, { recursive: true, force: true });
}
console.log(`${failed ? 'FAIL' : 'PASS'} ${passed}/${passed + failed} voice-stream: streaming, look-ahead, barge-in, progress deadlines, queue wait, audio gate, seams, underrun, make-room`);
if (failed) process.exit(1);
