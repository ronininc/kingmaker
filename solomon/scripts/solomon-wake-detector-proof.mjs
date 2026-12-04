// Native sherpa-onnx wake-detector proof (deterministic PCM injection).
//
// Drives the REAL wake_spotter.py sidecar over the pinned model + Solomon
// keywords on prerecorded speech fixtures. Proves: model load + checksum,
// positive "Hey Solomon" accept, negative reject, "Solomon stop" interrupt,
// one-utterance/one-wake (refractory), mute fail-closed, and self-trigger
// suppression (Solomon's own TTS — even saying the phrase — does not wake, while
// the interrupt phrase stays operational). No transcript/PCM leaves the sidecar.
//
// This is the DETERMINISTIC fixture proof — NOT a physical-microphone proof.
// Skips honestly (exit 2 — SKIP, never counted as passed) if the git-ignored
// venv/model are absent.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UP = path.join(ROOT, '.solomon-upstreams');
const PY = process.env.SOLOMON_WAKE_PY || path.join(UP, 'venv-wake', 'bin', 'python');
const MODEL_DIR = process.env.SOLOMON_WAKE_MODEL_DIR || path.join(UP, 'models', 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01');
const KEYWORDS = path.join(ROOT, 'server', 'voice-sidecar', 'solomon-wake-keywords.txt');
const SIDECAR = path.join(ROOT, 'server', 'voice-sidecar', 'wake_spotter.py');
const OUT = path.join(ROOT, '.test-runtime', 'proofs', 'wake-detector');
const FX = path.join(OUT, 'fixtures');

function sha256(p) { return crypto.createHash('sha256').update(readFileSync(p)).digest('hex'); }

function skip(reason) {
  console.log(`SKIP wake-detector proof: ${reason}`);
  process.exit(2); // reserved SKIP code — run-all counts this as skipped, never passed
}

if (!existsSync(PY)) skip(`python venv absent (${PY})`);
if (!existsSync(MODEL_DIR)) skip(`model dir absent (${MODEL_DIR})`);
if (!existsSync(SIDECAR) || !existsSync(KEYWORDS)) skip('sidecar/keywords absent');
for (const f of ['hey_solomon', 'negative', 'solomon_stop', 'narration_normal', 'narration_says_hey']) {
  if (!existsSync(path.join(FX, `${f}.wav`))) skip(`fixture ${f}.wav absent`);
}
mkdirSync(OUT, { recursive: true });

const events = [];
let resolveNext = null;

const proc = spawn(PY, [SIDECAR], {
  env: {
    ...process.env,
    SOLOMON_WAKE_MODEL_DIR: MODEL_DIR,
    SOLOMON_WAKE_KEYWORDS: KEYWORDS,
    SOLOMON_WAKE_SESSION: 'wake-proof',
  },
});
let buf = '';
proc.stdout.on('data', (d) => {
  buf += d.toString();
  let nl;
  while ((nl = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    try {
      const ev = JSON.parse(line);
      events.push(ev);
      if (resolveNext) { const r = resolveNext; resolveNext = null; r(ev); }
    } catch { /* ignore non-json */ }
  }
});
proc.stderr.on('data', () => { /* onnxruntime noise; ignored */ });

function send(cmd) { proc.stdin.write(JSON.stringify(cmd) + '\n'); }
function waitFor(pred, timeoutMs = 8000) {
  const found = events.find(pred);
  if (found) return Promise.resolve(found);
  return new Promise((resolve, reject) => {
    const to = setTimeout(() => reject(new Error('event timeout')), timeoutMs);
    const tick = () => {
      const e = events.find(pred);
      if (e) { clearTimeout(to); resolve(e); }
      else resolveNext = () => tick();
    };
    resolveNext = () => tick();
  });
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function eventsAfterSidecarSettles(before, timeoutMs = 3000, quietMs = 250) {
  const startedAt = Date.now();
  let lastLength = events.length;
  let lastChangeAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    await sleep(25);
    if (events.length !== lastLength) {
      lastLength = events.length;
      lastChangeAt = Date.now();
      continue;
    }
    // Do not declare the command settled until the sidecar has emitted at least
    // one event for it. Native decode can take longer than the old fixed 600 ms;
    // that allowed a result to be attributed to the following fixture.
    if (events.length > before && Date.now() - lastChangeAt >= quietMs) break;
  }
  return events.slice(before);
}
async function pushAndSettle(wav, audioSource) {
  const before = events.length;
  send({ op: 'push_wav', path: path.join(FX, `${wav}.wav`), audioSource });
  return eventsAfterSidecarSettles(before);
}
// Read a 16k mono int16 WAV → Float32 (matches the AudioWorklet output). Finds
// the actual 'data' chunk (afconvert headers are not a fixed 44 bytes).
function readWavFloat32(wav) {
  const b = readFileSync(path.join(FX, `${wav}.wav`));
  let off = 12; // skip RIFF/WAVE
  let dataOff = -1;
  let dataLen = 0;
  while (off + 8 <= b.length) {
    const id = b.toString('ascii', off, off + 4);
    const size = b.readUInt32LE(off + 4);
    if (id === 'data') { dataOff = off + 8; dataLen = size; break; }
    off += 8 + size + (size & 1);
  }
  if (dataOff < 0) { dataOff = 44; dataLen = b.length - 44; }
  const n = Math.min(dataLen, b.length - dataOff) >> 1;
  const f = new Float32Array(n);
  for (let i = 0; i < n; i += 1) f[i] = b.readInt16LE(dataOff + i * 2) / 32768;
  return f;
}
// Stream the fixture as 480-sample Float32 frames via push_pcm — exactly the
// live renderer→main→sidecar transport shape (not the one-shot wav path).
async function pushPcmStream(wav, audioSource) {
  const f = readWavFloat32(wav);
  const before = events.length;
  for (let i = 0; i < f.length; i += 480) {
    const chunk = new Float32Array(f.subarray(i, i + 480));
    send({ op: 'push_pcm', pcm: Buffer.from(chunk.buffer).toString('base64'), sampleRate: 16000, audioSource });
  }
  send({ op: 'push_pcm', pcm: Buffer.from(new Float32Array(4800).buffer).toString('base64'), sampleRate: 16000, audioSource });
  return eventsAfterSidecarSettles(before);
}

const results = [];
function check(name, cond, detail = '') {
  results.push({ name, pass: !!cond, detail });
  console.log(`  ${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main() {
  const t0 = Date.now();
  const loaded = await waitFor((e) => e.event === 'wake.model_loaded');
  const loadMs = Date.now() - t0;
  check('WAK-01 native sherpa model loads on this Mac', !!loaded && !!loaded.checksums);

  // Verify model checksums match the SBOM-recorded values.
  const expected = {
    'encoder-epoch-12-avg-2-chunk-16-left-64.onnx': '063fbc1aeae8a9b574607a331a00e60371846ef9eaa3c1d9ea48176665dfc693',
    'decoder-epoch-12-avg-2-chunk-16-left-64.onnx': 'f61ebd3eed3773a44d088d53dfae92dbb6aec4839f4dcaee2d402414741663a3',
    'joiner-epoch-12-avg-2-chunk-16-left-64.onnx': '0d7a37e749d8055223029318d6ffae82db1dae2d315d0892a68ba5dad17c1d2d',
    'tokens.txt': 'fd2ded4050a55d2b1578870ba8697d02371980217806b7558bd0a5cc60f3ba53',
  };
  const csMatch = Object.entries(expected).every(([k, v]) => loaded.checksums?.[k] === v);
  check('WAK-02 model checksums match the SBOM', csMatch);

  send({ op: 'update_wake_config', threshold: 0.15, boost: 2.0, refractoryMs: 1500 });
  send({ op: 'arm_wake' });
  await waitFor((e) => e.event === 'wake.armed');
  check('WAK-03 detector arms', true);

  // Positive
  const tPos = Date.now();
  let evs = await pushAndSettle('hey_solomon', 'fixture');
  const accepted = evs.find((e) => e.event === 'wake.accepted' && e.phraseId === 'hey_solomon');
  const detectMs = Date.now() - tPos;
  check('WAK-04 positive "Hey Solomon" ACCEPTED', !!accepted);
  check('WAK-05 accepted event carries no PCM/transcript', accepted && !('pcm' in accepted) && !('transcript' in accepted) && !!accepted.phraseId);

  send({ op: 'reset_refractory' });
  // Negative
  evs = await pushAndSettle('negative', 'fixture');
  check('WAK-06 negative speech REJECTED (candidate, no accept)',
    evs.some((e) => e.event === 'wake.candidate') && !evs.some((e) => e.event === 'wake.accepted'));

  send({ op: 'reset_refractory' });
  // Interrupt phrase
  evs = await pushAndSettle('solomon_stop', 'fixture');
  check('WAK-07 "Solomon stop" produces interrupt event',
    evs.some((e) => e.event === 'wake.interrupt_detected' && e.phraseId === 'solomon_stop'));

  send({ op: 'reset_refractory' });
  // One utterance / one wake — two rapid pushes → second refractory-rejected
  await pushAndSettle('hey_solomon', 'fixture');
  evs = await pushAndSettle('hey_solomon', 'fixture');
  check('WAK-08 one utterance → one wake (refractory rejects the rapid repeat)',
    evs.some((e) => e.event === 'wake.rejected' && e.reason === 'refractory'));

  send({ op: 'reset_refractory' });
  // Self-trigger: normal Solomon narration → NO wake
  evs = await pushAndSettle('narration_normal', 'tts_playback');
  check('WAK-09 own normal TTS narration does NOT wake', !evs.some((e) => e.event === 'wake.accepted'));

  // Self-trigger: narration that SAYS the phrase, tagged playback → suppressed
  evs = await pushAndSettle('narration_says_hey', 'tts_playback');
  check('WAK-10 own TTS saying the wake phrase is SUPPRESSED (playback-origin)',
    !evs.some((e) => e.event === 'wake.accepted') && evs.some((e) => e.event === 'wake.rejected' && e.reason === 'playback_origin_suppressed'));

  // Interrupt stays operational during playback
  send({ op: 'reset_refractory' });
  evs = await pushAndSettle('solomon_stop', 'tts_playback');
  check('WAK-11 "Solomon stop" interrupt still works during playback (not disabled)',
    evs.some((e) => e.event === 'wake.interrupt_detected'));

  // LIVE STREAMING PCM (push_pcm) — the actual renderer→main→sidecar transport shape.
  send({ op: 'reset_refractory' });
  evs = await pushPcmStream('hey_solomon', 'microphone');
  check('WAK-13 streamed Float32 PCM frames (push_pcm) accept "Hey Solomon" (live transport shape)',
    evs.some((e) => e.event === 'wake.accepted' && e.phraseId === 'hey_solomon'));
  send({ op: 'reset_refractory' });
  evs = await pushPcmStream('negative', 'microphone');
  check('WAK-14 streamed negative PCM rejected', !evs.some((e) => e.event === 'wake.accepted'));

  // Mute fail-closed
  send({ op: 'reset_refractory' });
  send({ op: 'mute_wake' });
  await waitFor((e) => e.event === 'wake.muted' && e.muted === true);
  evs = await pushAndSettle('hey_solomon', 'fixture');
  check('WAK-12 muted detector does not wake', !evs.some((e) => e.event === 'wake.accepted' || e.event === 'wake.candidate'));
  send({ op: 'unmute_wake' });

  send({ op: 'get_wake_readiness' });
  const readiness = await waitFor((e) => e.event === 'wake.readiness');
  send({ op: 'shutdown' });

  // Artifacts
  writeFileSync(path.join(OUT, 'event-trace.jsonl'), events.map((e) => JSON.stringify(e)).join('\n'));
  writeFileSync(path.join(OUT, 'model-checksums.json'), JSON.stringify(loaded.checksums, null, 2));
  writeFileSync(path.join(OUT, 'readiness.json'), JSON.stringify(readiness, null, 2));
  const benchmarks = {
    note: 'DETERMINISTIC fixture conformance on this Mac (macOS say fixtures) — NOT physical-room qualification, NOT physical-mic capture.',
    modelLoadMs: loadMs,
    detectionLatencyMs: detectMs,
    fixtures: Object.fromEntries(['hey_solomon', 'negative', 'solomon_stop', 'narration_normal', 'narration_says_hey']
      .map((f) => [f, sha256(path.join(FX, `${f}.wav`))])),
  };
  writeFileSync(path.join(OUT, 'benchmarks.json'), JSON.stringify(benchmarks, null, 2));
  writeFileSync(path.join(OUT, 'ownership.json'), JSON.stringify({
    note: 'PCM-injection mode: the sidecar does NOT open a physical device. Physical-mic capture is a SEPARATE, unproven claim.',
    physicalAudioDeviceOwners: 0,
    wakeDetectorOwners: 1,
    sidecarProcesses: 1,
  }, null, 2));

  const failed = results.filter((r) => !r.pass);
  writeFileSync(path.join(OUT, 'summary.json'), JSON.stringify({ results, benchmarks, passed: results.length - failed.length, failed: failed.length }, null, 2));

  console.log(`\n  model load: ${loadMs}ms · detection latency: ${detectMs}ms`);
  console.log(`  artifacts: ${OUT}`);
  console.log(`\nWAKE DETECTOR: ${results.length - failed.length}/${results.length} PASSED | ${failed.length} FAILED`);
  proc.kill();
  process.exit(failed.length > 0 ? 1 : 0);
}

main().catch((e) => { console.error('wake proof error:', e.message); try { proc.kill(); } catch { /* */ } process.exit(1); });
