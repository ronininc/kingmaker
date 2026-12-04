import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createKokoroAneRunner, withSameVoiceRetry, withSpeechFallback, KOKORO_ANE_MODEL_DIRS } from '../../desktop/kokoro-ane-tts.mjs';

// RESIDENT TTS IDLE RELEASE + STAGE RELEASE (owner, 2026-10-06: "Bots' idle footprint: OFF means unloaded").
// The resident Kokoro Neural Engine server mirrors the resident whisper (tests/resident-stt/idle-release.mjs):
// after idleReleaseMs with no synthesis it is stopped (logged), the next reply loads it again, 0 disables it,
// SOLOMON_TTS_IDLE_RELEASE_MS sets it. It is NEVER released mid-utterance: a reply being voiced, or one the server
// is still answering after its deadline, keeps it. release() (the voice pipeline's "speak → release TTS") obeys
// the same busy rule. A fake kokoro-ane-server (one JSON line per reply) stands in for the CoreML one.
const dir = mkdtempSync(join(tmpdir(), 'resident-tts-'));
process.env.SOLOMON_TTS_SESSION_ROOT = join(dir, 'tts-sessions');
const models = join(dir, 'models');
for (const d of KOKORO_ANE_MODEL_DIRS) mkdirSync(join(models, d), { recursive: true });
// synthMs: how long each reply takes. Writes a 0.5 s 24 kHz WAV, like the real server.
const server = (name, synthMs) => {
  const f = join(dir, name);
  writeFileSync(f, `#!${process.execPath}
const fs = require('fs'); let buf = '';
const out = (e) => process.stdout.write(JSON.stringify(e) + '\\n');
setTimeout(() => out({ event: 'ready', loadMs: 5 }), 20);
process.stdin.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\\n')) >= 0) {
  const r = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
  setTimeout(() => {
    const n = 12000, b = Buffer.alloc(44 + n * 2);
    b.write('RIFF'); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVE', 8); b.write('fmt ', 12); b.writeUInt32LE(16, 16);
    b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(24000, 24); b.writeUInt32LE(48000, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
    b.write('data', 36); b.writeUInt32LE(n * 2, 40); for (let k = 0; k < n; k++) b.writeInt16LE(Math.round(Math.sin(k / 9) * 7000), 44 + k * 2);
    fs.writeFileSync(r.out, b); out({ event: 'synthesized', id: r.id, out: r.out, samples: n, sampleRate: 24000, ms: ${synthMs} });
  }, ${synthMs});
} });`, { mode: 0o755 });
  return f;
};
const fast = server('fast-server', 5);
const slow = server('slow-server', 600);
const LEGACY = { stream: false, audioGate: false, modelRoot: models };
const logs = [];
const log = (tag, data) => logs.push({ tag, ...data });
const settle = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readyCount = () => logs.filter((l) => l.event === 'server_ready').length;
const waitFor = async (pred, ms = 3000) => { const t = Date.now(); while (!pred() && Date.now() - t < ms) await settle(20); return pred(); };
let passed = 0;
const ok = (cond, label) => { assert.ok(cond, label); passed += 1; console.log(`  ok  ${label}`); };
const runners = [];
const make = (o) => { const r = createKokoroAneRunner({ ...LEGACY, log, ...o }); runners.push(r); return r; };
try {
  // 1) Idle release: logged with the server pid, process gone, the next reply reloads it.
  const idle = make({ serverExecutable: fast, idleReleaseMs: 300, precache: ['Let me check.'] });
  ok((await idle.warm()).ok === true && idle.loaded === true, 'warm loads the resident server');
  const idleReleases = () => logs.filter((l) => l.event === 'idle_release').length;
  ok(await waitFor(() => idleReleases() === 1, 3000), 'after idleReleaseMs with no synthesis the server is released');
  const released = logs.find((l) => l.event === 'idle_release');
  ok(released.tag === '[kokoro-ane]' && released.idleMs === 300 && Number.isInteger(released.pid), 'idle release logged with idleMs and pid');
  await settle(150);
  ok(!alive(released.pid) && idle.loaded === false, 'the released server process is gone');
  ok(!logs.some((l) => l.event === 'server_exit'), 'a deliberate release is not logged as a crash');
  const readyBefore = readyCount();
  const ack = await idle.synthesize({ request: { text: 'Let me check.', cueId: 'ack' } });
  ok(ack.ok === true && readyCount() === readyBefore && idle.loaded === false, 'a cached acknowledgement still plays without reloading Kokoro');
  const reply = await idle.synthesize({ request: { text: 'Paris is the capital of France.', cueId: 'c1' } });
  ok(reply.ok === true && readyCount() === readyBefore + 1 && idle.loaded === true, 'the next real reply loads the server again');
  idle.dispose(); // each section disposes its runner, so no earlier idle timer logs into the next section

  // 2) Never mid-utterance: a reply being voiced keeps the server past idleReleaseMs.
  logs.length = 0;
  const busy = make({ serverExecutable: slow, idleReleaseMs: 150 });
  ok((await busy.warm()).ok === true, 'slow server warmed');
  const before = logs.filter((l) => l.event === 'idle_release').length;
  const voicing = busy.synthesize({ request: { text: 'A reply that takes a while to voice.', cueId: 'long' } });
  await settle(400); // well past idleReleaseMs, reply still voicing
  ok(logs.filter((l) => l.event === 'idle_release').length === before && busy.loaded === true, 'no idle release while a reply is being voiced');
  ok(busy.release({ reason: 'pipeline_strict:spoken' }).why === 'busy', 'release() refuses mid-utterance');
  ok((await voicing).ok === true, 'the reply completes in the same voice');
  ok(await waitFor(() => logs.some((l) => l.event === 'idle_release'), 2000), 'once idle, the release happens');
  busy.dispose();

  // 2b) A streamed reply keeps the server until the player has taken its last piece (voice-stream.mjs).
  logs.length = 0;
  const streaming = make({ serverExecutable: fast, idleReleaseMs: 150, stream: true, streamMaxRtf: 100 });
  await streaming.warm();
  const long = await streaming.synthesize({ request: { text: 'The first sentence is short. The second one follows it. The third closes the reply.', cueId: 'stream' } });
  const stream = long.result?.stream;
  ok(long.ok === true && stream && typeof stream.next === 'function', 'a multi-sentence reply streams its pieces');
  await settle(400); // past idleReleaseMs while the player still holds the stream
  ok(!logs.some((l) => l.event === 'idle_release') && streaming.release().why === 'busy', 'no release while the streamed reply is still being played');
  let pieces = 1;
  for (;;) { const next = await stream.next(); if (!next.ok) break; pieces += 1; }
  ok(pieces >= 3, `the player took every piece (${pieces})`);
  ok(await waitFor(() => logs.some((l) => l.event === 'idle_release'), 2000), 'after the last piece, the idle release follows');
  streaming.dispose();

  // 3) A reply the server is still answering after its deadline (a late answer) keeps it too.
  logs.length = 0;
  const late = make({ serverExecutable: slow, idleReleaseMs: 0, timeoutMs: 100, firstSynthMs: 100 });
  ok((await late.warm({ force: true })).ok === false, 'the first synthesis times out at the 100 ms cap (server still working)');
  ok(late.release({ reason: 'pipeline_strict:spoken' }).why === 'busy', 'release() waits for the late answer: the server is still writing audio');
  ok(await waitFor(() => logs.some((l) => l.event === 'late_synthesized'), 3000), 'the late answer lands');
  const freed = late.release({ reason: 'pipeline_strict:spoken' });
  ok(freed.released === true && Number.isInteger(freed.pid), 'then release() stops the idle server');
  const relLog = logs.find((l) => l.event === 'server_released');
  ok(relLog && relLog.reason === 'pipeline_strict:spoken' && relLog.pid === freed.pid, 'stage release logged with its reason and pid');
  ok(late.release().why === 'not_loaded', 'a second release has nothing to stop');
  late.dispose();

  // 4) Configuration: 0 disables, SOLOMON_TTS_IDLE_RELEASE_MS sets it, the wrappers forward release().
  logs.length = 0;
  const kept = make({ serverExecutable: fast, idleReleaseMs: 0 });
  await kept.warm();
  await settle(400);
  ok(kept.loaded === true && !logs.some((l) => l.event === 'idle_release'), 'idleReleaseMs=0 keeps the server resident');
  process.env.SOLOMON_TTS_IDLE_RELEASE_MS = '200';
  const envRunner = make({ serverExecutable: fast });
  delete process.env.SOLOMON_TTS_IDLE_RELEASE_MS;
  await envRunner.warm();
  ok(await waitFor(() => logs.some((l) => l.event === 'idle_release' && l.idleMs === 200), 2000), 'SOLOMON_TTS_IDLE_RELEASE_MS sets the idle window');
  const wrapped = make({ serverExecutable: fast, idleReleaseMs: 0 });
  await wrapped.warm();
  await settle(10); // the lane frees a few microtasks after the warm resolves
  const viaRetry = withSameVoiceRetry(wrapped, log).release({ reason: 'wrapper' });
  ok(viaRetry.released === true, 'withSameVoiceRetry forwards release() to the Kokoro runner');
  const say = { warm: async () => ({ ok: true }), synthesize: async () => ({ ok: true }) };
  ok(withSpeechFallback(wrapped, say, log).release().why === 'not_loaded', 'withSpeechFallback forwards release() too');
  ok(withSameVoiceRetry(say, log).release().why === 'no_release', 'a voice with nothing resident reports no_release');
  wrapped.dispose();
  ok(wrapped.release().why === 'disposed', 'a disposed runner reports disposed');
  console.log(`PASS ${passed}/${passed} resident TTS: idle release (logged, process gone, reload on next reply, cached ack), never mid-utterance or mid-stream, late answer kept, stage release, 0 disables, env, wrappers`);
} finally {
  for (const r of runners) { try { r.dispose(); } catch { /* */ } }
  rmSync(dir, { recursive: true, force: true });
}
