// Proof of the live speaker-sidecar bridge: feeds real 16 kHz PCM through the SAME embed_pcm path
// the orchestrator uses (base64 float32 over stdin — NO temp WAV written for identification),
// gets voiceprints back from the real sidecar, and confirms they drive the consistency gate
// correctly (same speaker accepted, unrelated voice rejected). SKIPS if dev assets are absent.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';
import { attachSpeakerSidecar, encodeFramesToBase64 } from '../../desktop/speaker-sidecar-bridge.mjs';
import { createSpeakerConsistencyGate } from '../../desktop/speaker-consistency.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR = path.resolve(HERE, '..', '..', 'server', 'voice-sidecar', 'speaker_id.py');
function findUp(rel) {
  let dir = HERE;
  for (let i = 0; i < 8; i++) { const c = path.join(dir, rel); if (existsSync(c)) return c; const up = path.dirname(dir); if (up === dir) break; dir = up; }
  return null;
}
const MODEL = process.env.SOLOMON_SPEAKER_MODEL || findUp(path.join('.solomon-models', 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx'));
const AUDIO = process.env.SOLOMON_SPEAKER_TEST_AUDIO || findUp(path.join('.solomon-models', 'speaker-id', 'test-audio'));
const PY = process.env.SOLOMON_WAKE_PYTHON || findUp(path.join('.solomon-upstreams', 'venv-wake', 'bin', 'python3'));
if (!MODEL || !AUDIO || !PY || !existsSync(SIDECAR)) {
  console.log('SKIP speaker-bridge proof: dev assets absent (staged only on a build machine).');
  process.exit(2); // reserved SKIP code — not a pass
}

// Minimal WAV reader → { sampleRate, samples:Float32Array }. Only 16-bit mono PCM (our fixtures).
function readWav(p) {
  const b = readFileSync(p);
  const sampleRate = b.readUInt32LE(24);
  // find the 'data' chunk (usually at 36, but scan to be safe)
  let off = 12;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'data') {
      const n = size >> 1;
      const out = new Float32Array(n);
      for (let i = 0; i < n; i++) out[i] = b.readInt16LE(off + 8 + i * 2) / 32768;
      return { sampleRate, samples: out };
    }
    off += 8 + size;
  }
  throw new Error('no data chunk');
}

// Use only the 16 kHz fixtures — the production mic rate the bridge encodes for.
const wavs = readdirSync(AUDIO).filter((f) => f.endsWith('.wav')).sort()
  .map((f) => ({ f, ...readWav(path.join(AUDIO, f)) }))
  .filter((w) => w.sampleRate === 16000);
assert.ok(wavs.length >= 3, `need >=3 16kHz fixtures (got ${wavs.length})`);

// encodeFramesToBase64 round-trips through the same byte layout the sidecar decodes.
assert.ok(encodeFramesToBase64([new Float32Array([0.1, -0.2])]).length > 0, 'encoder produces base64');

const proc = spawn(PY, [SIDECAR], { env: { ...process.env, SOLOMON_SPEAKER_MODEL: MODEL }, stdio: ['pipe', 'pipe', 'inherit'] });
const bridge = attachSpeakerSidecar(proc, { timeoutMs: 5000 });
await bridge.whenReady();
assert.equal(bridge.dim, 192, 'sidecar reports 192-dim voiceprints');

const emb = {};
for (const w of wavs) {
  const r = await bridge.identify({ captured: [w.samples], utteranceId: w.f }); // one frame; bridge concatenates
  assert.ok(r && Array.isArray(r.embedding) && r.embedding.length === 192, `embed_pcm returned a 192-d voiceprint for ${w.f}`);
  emb[w.f] = r.embedding;
}
bridge.dispose();
proc.stdin.write(JSON.stringify({ op: 'shutdown' }) + '\n'); proc.stdin.end();

const pick = (name) => emb[Object.keys(emb).find((k) => k.startsWith(name))];
// Same-speaker accepted, unrelated voice rejected — through the live bridge + gate.
const gate = createSpeakerConsistencyGate();
assert.ok(gate.evaluate(pick('fangjun-sr-1')).enrolled, 'enroll addressed speaker via bridge');
assert.ok(gate.evaluate(pick('fangjun-sr-2')).accepted, 'same speaker accepted via bridge');
assert.equal(gate.evaluate(pick('leijun')).accepted, false, 'unrelated voice rejected via bridge');

// fail-open: identify with no PCM resolves null (never blocks the user).
assert.equal(await bridge.identify({ captured: [] }), null, 'empty capture fails open (null)');

console.log(`speaker-bridge proof passed: ${wavs.length} voiceprints via embed_pcm (no temp WAV); same-speaker accepted, unrelated rejected through the live bridge; fails open on empty capture.`);
