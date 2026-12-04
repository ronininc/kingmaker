// Durable speaker-ID proof — drives the local speaker_id.py sidecar EXACTLY as Electron main
// will (spawn, JSON lines in, JSON events out) over real audio and asserts the biometric signal
// is real: every same-speaker pair is clearly closer than every different-speaker pair. Uses the
// bundled dev runtime (venv-wake sherpa-onnx) + the vendored CAM++ voiceprint model + real-human
// (Mandarin) and English (Kokoro-synthesized) fixtures. SKIPS honestly if those dev assets are
// absent (they are git-ignored, staged only on a build machine). Persists no audio or embedding.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR = path.resolve(HERE, '..', '..', 'server', 'voice-sidecar', 'speaker_id.py');

// Walk up from the test dir to find the shared, git-ignored dev assets (they live at the repo
// root that also contains the nested worktrees).
function findUp(rel) {
  let dir = HERE;
  for (let i = 0; i < 8; i++) {
    const cand = path.join(dir, rel);
    if (existsSync(cand)) return cand;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  return null;
}

const MODEL = process.env.SOLOMON_SPEAKER_MODEL || findUp(path.join('.solomon-models', 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx'));
const AUDIO = process.env.SOLOMON_SPEAKER_TEST_AUDIO || findUp(path.join('.solomon-models', 'speaker-id', 'test-audio'));
const PY = process.env.SOLOMON_WAKE_PYTHON || findUp(path.join('.solomon-upstreams', 'venv-wake', 'bin', 'python3'));

if (!MODEL || !AUDIO || !PY || !existsSync(SIDECAR)) {
  console.log('SKIP speaker-id proof: voiceprint model / test audio / venv-wake absent (staged only on a build machine).');
  process.exit(2); // reserved SKIP code — not a pass
}

const wavs = readdirSync(AUDIO).filter((f) => f.endsWith('.wav')).sort();
assert.ok(wavs.length >= 3, 'need >=3 test utterances');
const speakerOf = (f) => path.basename(f).split(/[-_]/)[0];

const child = spawn(PY, [SIDECAR], {
  env: { ...process.env, SOLOMON_SPEAKER_MODEL: MODEL, SOLOMON_SPEAKER_MODEL_ID: 'campplus-zh-en' },
  stdio: ['pipe', 'pipe', 'inherit'],
});

const emb = {};
let buf = '', loaded = false, dim = 0;
const done = new Promise((resolve, reject) => {
  child.stdout.on('data', (d) => {
    buf += d.toString();
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
      if (!line) continue;
      let ev; try { ev = JSON.parse(line); } catch { continue; }
      if (ev.event === 'speaker.model_loaded') { loaded = true; dim = ev.dim; }
      else if (ev.event === 'speaker.embedding') { emb[ev.utteranceId] = ev.embedding; }
      else if (ev.event === 'speaker.error') reject(new Error(`sidecar error: ${ev.reason} ${ev.detail || ''}`));
    }
  });
  child.on('exit', () => resolve());
  child.on('error', reject);
});

for (const f of wavs) child.stdin.write(JSON.stringify({ op: 'embed_wav', path: path.join(AUDIO, f), utteranceId: f }) + '\n');
child.stdin.write(JSON.stringify({ op: 'shutdown' }) + '\n');
child.stdin.end();
await done;

assert.ok(loaded, 'sidecar must load the voiceprint model');
assert.ok(dim > 0, 'embedding dim must be > 0');
assert.equal(Object.keys(emb).length, wavs.length, `expected ${wavs.length} voiceprints`);

// Vectors are L2-normalized by the sidecar → cosine similarity is a plain dot product.
const cos = (a, b) => a.reduce((s, x, i) => s + x * b[i], 0);
const labels = Object.keys(emb);
let minSame = Infinity, maxDiff = -Infinity, sameCount = 0;
for (let i = 0; i < labels.length; i++) {
  for (let j = i + 1; j < labels.length; j++) {
    const c = cos(emb[labels[i]], emb[labels[j]]);
    if (speakerOf(labels[i]) === speakerOf(labels[j])) { minSame = Math.min(minSame, c); sameCount++; }
    else maxDiff = Math.max(maxDiff, c);
  }
}
assert.ok(sameCount >= 1, 'need at least one same-speaker pair (a voice with >=2 utterances)');
const margin = minSame - maxDiff;
console.log(`speaker-id proof: dim=${dim} utterances=${wavs.length} minSAME=${minSame.toFixed(3)} maxDIFF=${maxDiff.toFixed(3)} margin=${margin >= 0 ? '+' : ''}${margin.toFixed(3)}`);
assert.ok(minSame > 0.45, `same-speaker cosine too low (${minSame.toFixed(3)}) — not discriminating`);
assert.ok(margin > 0.10, `separation margin too small (${margin.toFixed(3)})`);
console.log('speaker-id proof passed: voiceprints separate real speakers through the sidecar JSON protocol; no audio or embedding persisted.');
