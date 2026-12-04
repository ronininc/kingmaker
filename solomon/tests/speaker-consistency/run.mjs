// Durable proof of the speaker-consistency gate (noise / unrelated-voice rejection). Computes
// REAL voiceprints via the local speaker_id.py sidecar, then drives the gate exactly as the live
// session will: the clap-initiating speaker enrolls; their later utterances are accepted; every
// UNRELATED voice (a different person, or a voice from a TV) is rejected. SKIPS honestly if the
// dev assets are absent. Persists nothing.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';
import { createSpeakerConsistencyGate } from '../../desktop/speaker-consistency.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR = path.resolve(HERE, '..', '..', 'server', 'voice-sidecar', 'speaker_id.py');
function findUp(rel) {
  let dir = HERE;
  for (let i = 0; i < 8; i++) {
    const c = path.join(dir, rel); if (existsSync(c)) return c;
    const up = path.dirname(dir); if (up === dir) break; dir = up;
  }
  return null;
}
const MODEL = process.env.SOLOMON_SPEAKER_MODEL || findUp(path.join('.solomon-models', 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx'));
const AUDIO = process.env.SOLOMON_SPEAKER_TEST_AUDIO || findUp(path.join('.solomon-models', 'speaker-id', 'test-audio'));
const PY = process.env.SOLOMON_WAKE_PYTHON || findUp(path.join('.solomon-upstreams', 'venv-wake', 'bin', 'python3'));
if (!MODEL || !AUDIO || !PY || !existsSync(SIDECAR)) {
  console.log('SKIP speaker-consistency proof: voiceprint model / audio / venv-wake absent (staged only on a build machine).');
  process.exit(2); // reserved SKIP code — not a pass
}

// --- compute real voiceprints for every fixture via the sidecar -------------------------------
const wavs = readdirSync(AUDIO).filter((f) => f.endsWith('.wav')).sort();
const emb = {};
await new Promise((resolve, reject) => {
  const child = spawn(PY, [SIDECAR], { env: { ...process.env, SOLOMON_SPEAKER_MODEL: MODEL }, stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  child.stdout.on('data', (d) => {
    buf += d.toString(); let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue; let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.event === 'speaker.embedding') emb[ev.utteranceId] = ev.embedding;
      else if (ev.event === 'speaker.error') reject(new Error(`${ev.reason} ${ev.detail || ''}`));
    }
  });
  child.on('exit', resolve); child.on('error', reject);
  for (const f of wavs) child.stdin.write(JSON.stringify({ op: 'embed_wav', path: path.join(AUDIO, f), utteranceId: f }) + '\n');
  child.stdin.write(JSON.stringify({ op: 'shutdown' }) + '\n'); child.stdin.end();
});
const E = (name) => { const k = Object.keys(emb).find((x) => x.startsWith(name)); assert.ok(k, `fixture ${name} embedded`); return emb[k]; };

// --- Session 1: an English speaker (adam) opens the session; others are unrelated voices/TV -----
const g1 = createSpeakerConsistencyGate();
const enroll = g1.evaluate(E('adam__1'));
assert.ok(enroll.accepted && enroll.enrolled, 'first utterance enrolls the addressed speaker');

const sameSpeaker = g1.evaluate(E('adam__2'));
assert.ok(sameSpeaker.accepted, `addressed speaker's next utterance must be ACCEPTED (sim=${sameSpeaker.similarity?.toFixed(3)})`);

for (const other of ['bella__1', 'george__1', 'fangjun-sr-1', 'leijun-sr-1']) {
  const d = g1.evaluate(E(other));
  assert.equal(d.accepted, false, `unrelated voice ${other} must be REJECTED (sim=${d.similarity?.toFixed(3)})`);
  assert.equal(d.reason, 'unrelated_voice');
}
console.log(`  session1: enrolled adam; adam__2 accepted (sim=${sameSpeaker.similarity.toFixed(3)}); bella/george/fangjun/leijun rejected`);

// --- reset ⇒ a fresh session enrolls a DIFFERENT addressed speaker (real-human Mandarin) --------
g1.reset();
assert.equal(g1.enrolled, false, 'reset clears the enrolled speaker');
const g2 = createSpeakerConsistencyGate();
g2.evaluate(E('fangjun-sr-1'));
assert.ok(g2.evaluate(E('fangjun-sr-2')).accepted, 'new session: same real-human speaker accepted');
assert.equal(g2.evaluate(E('adam__1')).accepted, false, 'new session: the previous speaker is now an unrelated voice');

// --- explicit degraded-open and production strict behavior on embedding loss -------------------
const g3 = createSpeakerConsistencyGate();
g3.evaluate(E('adam__1'));
assert.ok(g3.evaluate(null).accepted, 'null embedding must fail OPEN (never lock out the user)');
assert.equal(g3.evaluate(null).reason, 'no_embedding_degraded_open');
const strict = createSpeakerConsistencyGate({ missingEmbeddingPolicy: 'reject' });
strict.evaluate(E('adam__1'));
assert.equal(strict.evaluate(null).accepted, false, 'strict production isolation must reject a missing embedding');
assert.equal(strict.evaluate(null).reason, 'embedding_unavailable');

console.log('speaker-consistency proof passed: addressed speaker accepted across a session; unrelated voices rejected; embedding-loss policy is explicit; session-scoped.');
