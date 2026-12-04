// Relocation / no-checkout-dependency proof.
//
// Copies the completed Solomon.app to a temp dir OUTSIDE the repo, then launches
// the PACKAGED wake sidecar from there — with a clean environment (no SOLOMON_WAKE_*
// pointing at .solomon-upstreams, PATH stripped of any venv) — loads the PACKAGED
// model, and runs a deterministic wake fixture. Proves the packaged runtime does
// not depend on the repo checkout, .solomon-upstreams, a dev venv, or system/
// Homebrew Python. Skips honestly if the bundle is not built.

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const APP = path.join(ROOT, 'desktop', 'dist', 'mac-arm64', 'Solomon.app');
const FX = path.join(ROOT, '.test-runtime', 'proofs', 'wake-detector', 'fixtures');
const OUT = path.join(ROOT, '.test-runtime', 'proofs', 'relocation');

// Reserved SKIP code (2) — never counted as passed; the suite did not run.
if (process.platform !== 'darwin') { console.log('SKIP relocation proof: not macOS'); process.exit(2); }
if (!existsSync(APP)) { console.log('SKIP relocation proof: Solomon.app not built'); process.exit(2); }
if (!existsSync(path.join(FX, 'hey_solomon.wav'))) { console.log('SKIP relocation proof: fixtures absent'); process.exit(2); }
mkdirSync(OUT, { recursive: true });

const results = [];
const check = (name, cond, detail = '') => { results.push({ name, pass: !!cond, detail }); console.log(`  ${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ` — ${detail}` : ''}`); };

// 1) Copy the app OUTSIDE the repo (a clean temp dir).
const tmp = mkdtempSync(path.join(os.tmpdir(), 'solomon-reloc-'));
console.log(`relocating Solomon.app → ${tmp}`);
const cp = spawnSync('ditto', [APP, path.join(tmp, 'Solomon.app')], { encoding: 'utf8' });
if (cp.status !== 0) { console.error('ditto failed:', cp.stderr); process.exit(1); }

const relApp = path.join(tmp, 'Solomon.app');
const vr = path.join(relApp, 'Contents', 'Resources', 'voice-runtime');
const exe = path.join(vr, 'solomon-wake-spotter');
const manifest = JSON.parse(readFileSync(path.join(vr, 'manifest.json'), 'utf8'));
const modelDir = path.join(vr, 'models', manifest.model);
const keywords = path.join(vr, 'solomon-wake-keywords.txt');

check('REL-01 relocated bundle carries the sidecar executable + model', existsSync(exe) && existsSync(modelDir) && existsSync(keywords));
check('REL-02 relocated sidecar path is OUTSIDE the repo checkout', !exe.startsWith(ROOT));

// 2) Run the relocated sidecar with a CLEAN env (no repo/venv/upstreams).
function runSidecar(wavName, audioSource) {
  return new Promise((resolve) => {
    const events = [];
    const child = spawn(exe, [], {
      shell: false,
      // Minimal env: HOME + TMPDIR only. No PATH venv, no SOLOMON_WAKE_* pointing
      // at .solomon-upstreams, no repo dir. The exe must be fully self-contained.
      env: {
        HOME: os.homedir(),
        TMPDIR: os.tmpdir(),
        SOLOMON_WAKE_MODEL_DIR: modelDir,
        SOLOMON_WAKE_KEYWORDS: keywords,
        SOLOMON_WAKE_SESSION: 'relocation',
      },
      cwd: tmp, // run from the relocated dir, not the repo
    });
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim(); buf = buf.slice(nl + 1);
        if (line) { try { events.push(JSON.parse(line)); } catch { /* ignore */ } }
      }
    });
    const send = (o) => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch { /* ignore */ } };
    const waitLoaded = setInterval(() => {
      if (events.some((e) => e.event === 'wake.model_loaded')) {
        clearInterval(waitLoaded);
        // Defaults are already threshold 0.15 / boost 2.0 (no reload needed).
        send({ op: 'arm_wake' });
        send({ op: 'push_wav', path: path.join(FX, `${wavName}.wav`), audioSource });
        setTimeout(() => { send({ op: 'shutdown' }); }, 3000);
      }
    }, 100);
    child.on('exit', () => resolve(events));
    // Generous: PyInstaller onefile cold-extraction (36 MB) + sherpa model load
    // can be slow under CPU contention (e.g. inside the full test:all run).
    setTimeout(() => { try { child.kill(); } catch { /* ignore */ } resolve(events); }, 60000);
  });
}

const posEvents = await runSidecar('hey_solomon', 'microphone');
const loaded = posEvents.find((e) => e.event === 'wake.model_loaded');
check('REL-03 relocated sidecar loads the packaged model (clean env, no venv)', !!loaded);
check('REL-04 relocated sidecar accepts "Hey Solomon"', posEvents.some((e) => e.event === 'wake.accepted' && e.phraseId === 'hey_solomon'));
const negEvents = await runSidecar('negative', 'microphone');
check('REL-05 relocated sidecar rejects negative speech', !negEvents.some((e) => e.event === 'wake.accepted'));

// 3) The relocated model checksums match the committed manifest (integrity across relocation).
try {
  const { createHash } = await import('node:crypto');
  const sums = JSON.parse(readFileSync(path.join(vr, 'checksums.json'), 'utf8'));
  let allMatch = true;
  for (const [rel, want] of Object.entries(sums)) {
    const got = createHash('sha256').update(readFileSync(path.join(vr, rel))).digest('hex');
    if (got !== want) allMatch = false;
  }
  check('REL-06 relocated voice-runtime checksums all match the manifest', allMatch);
} catch (e) { check('REL-06 relocated voice-runtime checksums all match the manifest', false, String(e?.message ?? e)); }

// 4) Packaged whisper.cpp STT + Silero VAD from the RELOCATED bundle, clean env.
const sttExe = path.join(vr, 'stt', 'whisper-cli');
const sttModel = existsSync(path.join(vr, 'models', 'stt', 'ggml-base.bin'))
  ? path.join(vr, 'models', 'stt', 'ggml-base.bin')
  : path.join(vr, 'models', 'stt', 'ggml-tiny.en.bin');
const vadModel = path.join(vr, 'models', 'vad', 'ggml-silero-v5.1.2.bin');
const sttFixture = path.join(FX, 'stt_question.wav');
if (existsSync(sttExe) && existsSync(sttModel) && existsSync(sttFixture)) {
  check('REL-07 relocated bundle carries whisper.cpp STT + VAD models', existsSync(sttExe) && existsSync(sttModel) && existsSync(vadModel));
  // rpath must be @loader_path (no developer checkout path).
  const rpath = spawnSync('otool', ['-l', sttExe], { encoding: 'utf8' }).stdout;
  check('REL-08 relocated whisper-cli rpath is @loader_path (no checkout path)', rpath.includes('@loader_path') && !/Hermes\/whisper\.cpp\/build/.test(rpath));
  // Transcribe with a CLEAN env from the relocated bundle.
  const r = spawnSync(sttExe, ['-m', sttModel, '-f', sttFixture, '-nt', '-np'], {
    encoding: 'utf8', cwd: tmp,
    env: { HOME: os.homedir(), TMPDIR: os.tmpdir() }, // no PATH/venv/upstreams/checkout
  });
  const transcript = (r.stdout || '').replace(/\s+/g, ' ').trim().toLowerCase();
  check('REL-09 relocated whisper.cpp transcribes the fixture (clean env)', transcript.includes('evidence') && transcript.includes('visible'), `got: "${transcript}"`);
  // VAD segmentation from the relocated bundle.
  if (existsSync(vadModel)) {
    const rv = spawnSync(sttExe, ['-m', sttModel, '-f', sttFixture, '-nt', '-np', '--vad', '--vad-model', vadModel], {
      encoding: 'utf8', cwd: tmp, env: { HOME: os.homedir(), TMPDIR: os.tmpdir() },
    });
    const vt = (rv.stdout || '').replace(/\s+/g, ' ').trim().toLowerCase();
    check('REL-10 relocated Silero VAD + whisper.cpp endpoint+transcribe (clean env)', vt.includes('evidence') && vt.includes('visible'), `got: "${vt}"`);
  }
} else {
  console.log('  SKIP REL-07..10 (packaged whisper.cpp STT/VAD absent)');
}

// 5) Packaged Kokoro TTS from the RELOCATED bundle, clean env → real audio.
const ttsExe = path.join(vr, 'tts', 'solomon-kokoro-tts', 'solomon-kokoro-tts');
const ttsModel = path.join(vr, 'models', 'tts', 'kokoro-v1.0.onnx');
const ttsVoices = path.join(vr, 'models', 'tts', 'voices-v1.0.bin');
if (existsSync(ttsExe) && existsSync(ttsModel) && existsSync(ttsVoices)) {
  check('REL-11 relocated bundle carries packaged Kokoro runtime + model + voices', true);
  const outWav = path.join(OUT, 'relocated-kokoro.wav');
  const ttsEvents = await new Promise((resolve) => {
    const evs = [];
    const child = spawn(ttsExe, [], {
      shell: false, cwd: tmp,
      env: { HOME: os.homedir(), TMPDIR: os.tmpdir(), SOLOMON_KOKORO_ONNX_MODEL: ttsModel, SOLOMON_KOKORO_ONNX_VOICES: ttsVoices },
    });
    let b = '';
    child.stdout.on('data', (d) => {
      b += d; let nl;
      while ((nl = b.indexOf('\n')) >= 0) { const l = b.slice(0, nl).trim(); b = b.slice(nl + 1); if (l) { try { evs.push(JSON.parse(l)); } catch { /* */ } } }
    });
    const send = (o) => { try { child.stdin.write(JSON.stringify(o) + '\n'); } catch { /* */ } };
    const poll = setInterval(() => {
      if (evs.some((e) => e.event === 'tts.ready')) {
        clearInterval(poll);
        send({ op: 'synthesize', text: 'The build passed thirty eight tests, but deployment remains blocked until signing proof exists.', out: outWav, voice: 'af_heart' });
        setTimeout(() => send({ op: 'shutdown' }), 8000);
      }
    }, 150);
    child.on('exit', () => resolve(evs));
    setTimeout(() => { try { child.kill(); } catch { /* */ } resolve(evs); }, 90000);
  });
  const synth = ttsEvents.find((e) => e.event === 'tts.synthesized');
  check('REL-12 relocated Kokoro synthesizes real local audio (clean env, no venv)',
    !!synth && synth.samples > 0 && synth.rms > 0.001 && existsSync(outWav), `synth=${JSON.stringify(synth ?? null)}`);
}

writeFileSync(path.join(OUT, 'relocation-report.json'), JSON.stringify({
  relocatedTo: tmp, sidecar: exe, model: manifest.model, results,
  modelLoaded: !!loaded, detectorVersion: loaded?.modelVersion,
  sttPackaged: existsSync(sttExe), ttsPackaged: existsSync(ttsExe),
}, null, 2));

const failed = results.filter((r) => !r.pass).length;
console.log(`\n  relocated bundle: ${relApp}`);
console.log(`RELOCATION: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
process.exit(failed > 0 ? 1 : 0);
