#!/usr/bin/env tsx
// REAL CAM++ OWNER-GATE PROOF (gated). Runs the REAL speaker sidecar (server/voice-sidecar/speaker_id.py,
// sherpa-onnx + the pinned CAM++ model) through the REAL bridge (attachSpeakerSidecar, embed_pcm —
// the production no-temp-file path) and the REAL supervisor, then asks the REAL owner gate whether
// two different TTS voices are separated: voice A is enrolled from its own utterances, a held-out
// A utterance must be owner_match, and every utterance of voice B must be owner_mismatch.
//
// Needs (all staged only on a build machine / the Mac):
//   SOLOMON_SPEAKER_MODEL (or .solomon-models/speaker-id/speaker-embedding-campplus-zh-en.onnx)
//   SOLOMON_SPEAKER_TEST_AUDIO (or .solomon-models/speaker-id/test-audio) with 16-bit mono WAVs named
//     <voice>__<n>.wav — at least 3 of voice A (default adam) and 1 of voice B (default bella)
//   SOLOMON_WAKE_PYTHON (or .solomon-upstreams/venv-wake/bin/python3) with sherpa_onnx + numpy
// Absent ⇒ exit 2 (an honest SKIP, never a PASS). Nothing is persisted.
import { spawn } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeChecker, makeFakeSafeStorage, tempUserData } from '../owner-voice-gate/fixtures.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SIDECAR = path.resolve(HERE, '..', '..', 'server', 'voice-sidecar', 'speaker_id.py');
function findUp(rel: string): string | null {
  let dir = HERE;
  for (let i = 0; i < 8; i += 1) {
    const c = path.join(dir, rel); if (existsSync(c)) return c;
    const up = path.dirname(dir); if (up === dir) break; dir = up;
  }
  return null;
}
const MODEL = process.env.SOLOMON_SPEAKER_MODEL || findUp(path.join('.solomon-models', 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx'));
const AUDIO = process.env.SOLOMON_SPEAKER_TEST_AUDIO || findUp(path.join('.solomon-models', 'speaker-id', 'test-audio'));
const PY = process.env.SOLOMON_WAKE_PYTHON || findUp(path.join('.solomon-upstreams', 'venv-wake', 'bin', 'python3'));
const VOICE_A = process.env.SOLOMON_OWNER_TEST_VOICE_A || 'adam';
const VOICE_B = process.env.SOLOMON_OWNER_TEST_VOICE_B || 'bella';

function skip(reason: string): never {
  console.log(`SKIP owner-voice-camplus-real: ${reason} (staged only on a build machine / the Mac).`);
  process.exit(2);
}

/** 16-bit PCM mono WAV → 16 kHz Float32 30 ms frames (linear resample if needed). */
function wavToFrames(file: string): Float32Array[] {
  const b = readFileSync(file);
  if (b.toString('ascii', 0, 4) !== 'RIFF' || b.toString('ascii', 8, 12) !== 'WAVE') throw new Error(`${file}: not a WAV`);
  let off = 12; let fmt: { ch: number; sr: number; bits: number } | null = null; let data: Buffer | null = null;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4); const size = b.readUInt32LE(off + 4);
    if (id === 'fmt ') fmt = { ch: b.readUInt16LE(off + 10), sr: b.readUInt32LE(off + 12), bits: b.readUInt16LE(off + 22) };
    if (id === 'data') data = b.subarray(off + 8, off + 8 + size);
    off += 8 + size + (size % 2);
  }
  if (!fmt || !data || fmt.ch !== 1 || fmt.bits !== 16) throw new Error(`${file}: need 16-bit mono PCM`);
  const src = new Float32Array(data.length / 2);
  for (let i = 0; i < src.length; i += 1) src[i] = data.readInt16LE(i * 2) / 32768;
  const ratio = fmt.sr / 16000;
  const n = Math.floor(src.length / ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) { const x = i * ratio; const i0 = Math.floor(x); const f = x - i0; out[i] = src[i0] * (1 - f) + (src[Math.min(i0 + 1, src.length - 1)] ?? 0) * f; }
  const frames: Float32Array[] = [];
  for (let i = 0; i + 480 <= out.length; i += 480) frames.push(out.subarray(i, i + 480));
  return frames;
}

async function main() {
  if (!MODEL || !existsSync(MODEL)) skip('CAM++ model absent');
  if (!AUDIO || !existsSync(AUDIO)) skip('two-voice TTS fixture audio absent');
  if (!PY || !existsSync(PY)) skip('sidecar python (venv-wake with sherpa_onnx) absent');
  if (!existsSync(SIDECAR)) skip('speaker_id.py absent');
  const wavs = readdirSync(AUDIO!).filter((f) => f.endsWith('.wav')).sort();
  const a = wavs.filter((f) => f.startsWith(`${VOICE_A}__`));
  const bw = wavs.filter((f) => f.startsWith(`${VOICE_B}__`));
  if (a.length < 4 || bw.length < 1) skip(`need ≥4 ${VOICE_A}__*.wav and ≥1 ${VOICE_B}__*.wav in the fixture dir`);

  const { attachSpeakerSidecar } = await import('../../desktop/speaker-sidecar-bridge.mjs');
  const { createSpeakerSupervisor } = await import('../../desktop/owner-voice/speaker-supervisor.mjs');
  const { createOwnerPrintStore } = await import('../../desktop/owner-voice/owner-print-store.mjs');
  const { createOwnerVoiceGate } = await import('../../desktop/owner-voice/owner-voice-gate.mjs');
  const c = makeChecker('owner-voice-camplus-real');
  const procs: any[] = [];
  const supervisor = createSpeakerSupervisor({
    env: { SOLOMON_OWNER_EMBED_TIMEOUT_MS: '20000' },
    createSpeakerBridge: () => {
      const proc = spawn(PY!, [SIDECAR], { env: { ...process.env, SOLOMON_SPEAKER_MODEL: MODEL! }, stdio: ['pipe', 'pipe', 'inherit'] });
      procs.push(proc);
      return attachSpeakerSidecar(proc);
    },
  });
  const warm = await supervisor.warm({ timeoutMs: 120_000 });
  c.check('CAMR-01 the real sidecar loads CAM++ and completes a warm embed through the supervisor', warm.ok === true, JSON.stringify(warm));
  const embed = async (f: string) => (await supervisor.identify(wavToFrames(path.join(AUDIO!, f)), { timeoutMs: 20_000 }))?.embedding ?? null;

  const enrollA = await Promise.all(a.slice(0, 3).map(embed));
  const heldOutA = await embed(a[3]);
  const bEmb = await Promise.all(bw.map(embed));
  c.check('CAMR-02 every fixture produced a real embedding (embed_pcm path, no temp file)', enrollA.every(Boolean) && !!heldOutA && bEmb.every(Boolean));

  const dir = tempUserData('camplus');
  const store = createOwnerPrintStore({ dir: path.join(dir, 'owner-voice'), safeStorage: makeFakeSafeStorage(), env: {} });
  const dim = enrollA[0]!.length;
  const sum = new Array(dim).fill(0);
  for (const e of enrollA) for (let i = 0; i < dim; i += 1) sum[i] += e![i];
  store.save({ centroid: sum, sampleCount: enrollA.length, embeddingModelId: '3dspeaker-campplus-sv-zh-en' });
  const gate = createOwnerVoiceGate({ store, env: {} });
  const ok = { speechMs: 2000, capturedDuringNarration: false, playbackOverlap: 'NONE', pad: 'UNAVAILABLE' };
  const dA = gate.evaluate({ embedding: heldOutA, ...ok });
  const dB = bEmb.map((e) => gate.evaluate({ embedding: e, ...ok }));
  console.log(`  measured: ${VOICE_A} held-out similarity ${dA.similarity}; ${VOICE_B} similarities ${dB.map((d) => d.similarity).join(', ')}; threshold ${dA.threshold}`);
  c.check(`CAMR-03 a held-out ${VOICE_A} utterance is owner_match`, dA.reason === 'owner_match', JSON.stringify(dA));
  c.check(`CAMR-04 every ${VOICE_B} utterance is owner_mismatch (CAM++ separates the two TTS voices)`, dB.every((d) => d.reason === 'owner_mismatch'), JSON.stringify(dB));
  c.check('CAMR-05 the margin is real: owner similarity exceeds every other voice by ≥ 0.15', dB.every((d) => (dA.similarity ?? 0) - (d.similarity ?? 1) >= 0.15));

  supervisor.stop();
  for (const p of procs) { try { p.stdin.write(JSON.stringify({ op: 'shutdown' }) + '\n'); } catch { /* */ } try { p.kill('SIGTERM'); } catch { /* */ } }
  rmSync(dir, { recursive: true, force: true });
  c.done();
}

main().catch((e) => { console.error(e); process.exit(1); });
