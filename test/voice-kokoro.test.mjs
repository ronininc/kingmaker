// The reply voice truth (lib/voice.mjs): English supplies speak through the bundled Kokoro ANE server when it
// answers, and synthesizeKokoroWav returns null (so the caller falls back to `say`) when Kokoro is off or
// missing. No real server, audio or `say` runs here: the child processes are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { speak, synthesizeKokoroWav } from '../lib/voice.mjs';

function fakeKokoroProc(log, { reply = true } = {}) {
  const proc = new EventEmitter();
  proc.stdout = new EventEmitter();
  proc.stdout.setEncoding = () => {};
  proc.stdout.ref = () => {}; proc.stdout.unref = () => {};
  proc.stdin = new EventEmitter();
  proc.stdin.ref = () => {}; proc.stdin.unref = () => {};
  proc.ref = () => {}; proc.unref = () => {};
  proc.kill = () => {};
  proc.stdin.write = (raw) => {
    const msg = JSON.parse(raw);
    log.push({ step: 'kokoro-line', ...msg });
    if (reply) {
      writeFileSync(msg.out, Buffer.from('RIFF....WAVE'));
      proc.stdout.emit('data', JSON.stringify({ event: 'synthesized', id: msg.id, out: msg.out }) + '\n');
    }
    return true;
  };
  setImmediate(() => proc.stdout.emit('data', JSON.stringify({ event: 'ready' }) + '\n'));
  return proc;
}

function fakeSpawn(log, { reply = true } = {}) {
  return (cmd, args) => {
    if (cmd === '/usr/bin/afplay') {
      log.push({ step: 'afplay', cmd, args });
      const child = new EventEmitter();
      child.kill = () => {};
      setImmediate(() => child.emit('exit', 0));
      return child;
    }
    log.push({ step: 'spawn', cmd, args });
    return fakeKokoroProc(log, { reply });
  };
}

test('synthesizeKokoroWav uses the default Kokoro voice af_heart and returns the WAV path', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-voice-kokoro-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const exe = join(dir, 'kokoro-ane-server');
  writeFileSync(exe, '');
  const log = [];
  const wav = await synthesizeKokoroWav('There are 11 files on your desktop.',
    { executable: exe, exists: () => true, spawnImpl: fakeSpawn(log) });
  assert.ok(wav?.out && existsSync(wav.out), 'a WAV was written');
  const line = log.find((l) => l.step === 'kokoro-line');
  assert.ok(line, 'the line went to the Kokoro server');
  assert.equal(line.voice, 'af_heart');
  assert.equal(line.text, 'There are 11 files on your desktop.');
  assert.equal(log.some((l) => l.step === 'afplay'), false, 'synthesize returns the file; the caller plays it');
  rmSync(wav.dir, { recursive: true, force: true });
});

test('synthesizeKokoroWav returns null when Kokoro is forced off or the server is not bundled', async () => {
  const log = [];
  assert.equal(await synthesizeKokoroWav('Hello.', { engine: 'say', executable: '/x', exists: () => true, spawnImpl: fakeSpawn(log) }), null);
  assert.equal(log.length, 0, 'engine say spawns nothing');
  assert.equal(await synthesizeKokoroWav('Hello.', { executable: '/missing/kokoro-ane-server', exists: () => false, spawnImpl: fakeSpawn(log) }), null);
  assert.equal(log.length, 0, 'missing server spawns nothing, so the caller falls back to say');
});

test('speak plays the Kokoro WAV with afplay for an English reply and removes the temp folder', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-voice-kokoro-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const exe = join(dir, 'kokoro-ane-server');
  writeFileSync(exe, '');
  const log = [];
  const handle = speak('The report is ready.', { engine: 'kokoro', executable: exe, spawnImpl: fakeSpawn(log) });
  await handle.done;
  const play = log.find((l) => l.step === 'afplay');
  assert.ok(play, 'afplay played the Kokoro WAV');
  assert.ok(play.args[0].endsWith('reply.wav'));
  assert.equal(existsSync(join(play.args[0], '..')), false, 'the temp WAV folder is removed');
  assert.equal(log.some((l) => l.step === 'spawn' && l.cmd === '/usr/bin/say'), false, 'say was not used');
});
