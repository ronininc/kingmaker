// Build the self-contained voice runtime that electron-builder packages into
// Solomon.app via extraResources → Contents/Resources/voice-runtime.
//
// Output (git-ignored desktop/build/voice-runtime):
//   solomon-wake-spotter            standalone arm64 executable (PyInstaller):
//                                    wake_spotter.py + sherpa-onnx + numpy embedded
//   models/<model>/...              sherpa KWS model files (onnx + tokens + bpe)
//   solomon-wake-keywords.txt       BPE wake phrases
//   manifest.json                   detector/model version + digest
//   checksums.json                  SHA-256 of every packaged file
//   LICENSE.sherpa-onnx             Apache-2.0 attribution
//
// The packaged app depends on NONE of: .solomon-upstreams, the dev venv, system/
// Homebrew Python, or the repo checkout. This script builds FROM those dev
// sources but emits a hermetic runtime. Nothing large is committed (staging dir
// is git-ignored).

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, copyFileSync, cpSync, readdirSync, readFileSync, writeFileSync, rmSync, chmodSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';
import { writeVoiceRuntimeChecksums } from './lib/voice-runtime-checksums.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOME = process.env.HOME || '';
const UP = resolveSolomonDevAssetRoot(ROOT, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
const MODELS = resolveSolomonDevAssetRoot(ROOT, '.solomon-models', 'SOLOMON_MODEL_ROOT');
const VENV_PY = path.join(UP, 'venv-wake', 'bin', 'python');
const WAKE_SCRIPT = path.join(ROOT, 'server', 'voice-sidecar', 'wake_spotter.py');
const KEYWORDS = path.join(ROOT, 'server', 'voice-sidecar', 'solomon-wake-keywords.txt');
const MODEL_NAME = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';
const MODEL_SRC = path.join(UP, 'models', MODEL_NAME);
const OUT = path.join(ROOT, 'desktop', 'build', 'voice-runtime');
// desktop/build is disposable staging. Cache the deterministic PyInstaller
// result with the pinned upstreams so every package validation does not spend
// minutes rebuilding the same executable.
const SIDECAR_BUILD = path.join(UP, '.build-cache', 'pyinstaller-wake');
const CACHED_EXE = path.join(SIDECAR_BUILD, 'dist', 'solomon-wake-spotter');
const KOKORO_BUILD = path.join(UP, '.build-cache', 'pyinstaller-kokoro');
// onedir bundle: a DIRECTORY holding the exe + _internal/ (kills PyInstaller onefile's
// per-launch extraction, the measured ~32s of Kokoro's ~35s cold-load). The cached exe
// lives INSIDE that directory.
const CACHED_KOKORO_DIR = path.join(KOKORO_BUILD, 'dist', 'solomon-kokoro-tts');
const CACHED_KOKORO_EXE = path.join(CACHED_KOKORO_DIR, 'solomon-kokoro-tts');
const SPEAKER_BUILD = path.join(UP, '.build-cache', 'pyinstaller-speaker');
const CACHED_SPEAKER_EXE = path.join(SPEAKER_BUILD, 'dist', 'solomon-speaker-id');
const MODEL_FILES = [
  'encoder-epoch-12-avg-2-chunk-16-left-64.onnx',
  'decoder-epoch-12-avg-2-chunk-16-left-64.onnx',
  'joiner-epoch-12-avg-2-chunk-16-left-64.onnx',
  'tokens.txt',
  'bpe.model',
  'keywords.txt',
];

function fail(msg) { console.error(`voice-runtime build FAILED: ${msg}`); process.exit(1); }

if (process.platform !== 'darwin') fail('macOS arm64 required for the sidecar build');
if (!existsSync(VENV_PY)) fail(`wake venv absent (${VENV_PY}); create it + pip install sherpa-onnx pyinstaller numpy`);
if (!existsSync(MODEL_SRC)) fail(`model absent (${MODEL_SRC})`);
if (!existsSync(WAKE_SCRIPT) || !existsSync(KEYWORDS)) fail('wake_spotter.py / keywords absent');

mkdirSync(OUT, { recursive: true });
const modelOut = path.join(OUT, 'models', MODEL_NAME);
mkdirSync(modelOut, { recursive: true });

// 1) Build the standalone arm64 executable (PyInstaller onefile).
const exeOut = path.join(OUT, 'solomon-wake-spotter');
if (existsSync(CACHED_EXE)) {
  copyFileSync(CACHED_EXE, exeOut);
  console.log('reusing pinned cached sidecar executable');
} else if (process.env.SOLOMON_VOICE_RUNTIME_SKIP_PYINSTALLER === 'true') {
  fail(`cached sidecar absent (${CACHED_EXE}) while SOLOMON_VOICE_RUNTIME_SKIP_PYINSTALLER=true`);
} else {
  console.log('building standalone sidecar (PyInstaller)…');
  const work = path.join(SIDECAR_BUILD, 'work');
  rmSync(work, { recursive: true, force: true });
  mkdirSync(path.join(SIDECAR_BUILD, 'dist'), { recursive: true });
  const r = spawnSync(path.join(UP, 'venv-wake', 'bin', 'pyinstaller'), [
    '--onefile', '--name', 'solomon-wake-spotter',
    '--collect-all', 'sherpa_onnx', '--collect-submodules', 'numpy',
    '--distpath', path.join(SIDECAR_BUILD, 'dist'), '--workpath', work, '--specpath', work,
    WAKE_SCRIPT,
  ], { encoding: 'utf8' });
  if (r.status !== 0) fail(`pyinstaller: ${(r.stderr || '').trim().split('\n').pop()}`);
  rmSync(work, { recursive: true, force: true });
  if (!existsSync(CACHED_EXE)) fail('cached sidecar executable not produced');
  copyFileSync(CACHED_EXE, exeOut);
}
if (!existsSync(exeOut)) fail('sidecar executable not produced');
chmodSync(exeOut, 0o755); // ensure the executable bit survives packaging
// Verify arch = arm64.
const arch = spawnSync('lipo', ['-archs', exeOut], { encoding: 'utf8' }).stdout.trim();
if (!/arm64/.test(arch)) fail(`sidecar arch is "${arch}", expected arm64`);

// 2) Stage model files + keywords + license.
for (const f of MODEL_FILES) {
  const src = path.join(MODEL_SRC, f);
  if (!existsSync(src)) fail(`model file missing: ${f}`);
  copyFileSync(src, path.join(modelOut, f));
}
copyFileSync(KEYWORDS, path.join(OUT, 'solomon-wake-keywords.txt'));
const sherpaLicense = path.join(UP, 'sherpa-onnx', 'LICENSE');
if (existsSync(sherpaLicense)) copyFileSync(sherpaLicense, path.join(OUT, 'LICENSE.sherpa-onnx'));
else writeFileSync(path.join(OUT, 'LICENSE.sherpa-onnx'), 'sherpa-onnx is Apache-2.0 (k2-fsa/sherpa-onnx). See the pinned SBOM.\n');

// 2b) Stage whisper.cpp STT + Silero VAD (one arm64 runtime for both stages).
// Copies whisper-cli + its @rpath dylibs, RELOCATES the rpath from the developer
// checkout to @loader_path so the bundle is self-contained, and stages the
// pinned GGML STT model + Silero VAD model. Absent → wake-only runtime (honest).
// whisper.cpp resolution (contract C2): SOLOMON_WHISPERCPP_BIN > SOLOMON_WHISPERCPP_ROOT > the pinned
// ${SOLOMON_UPSTREAM_ROOT:-.solomon-upstreams}/whisper.cpp that `npm run provision` clones + builds. No
// developer home-directory layout is searched (M9).
const WHISPER_ROOT_CANDIDATES = [process.env.SOLOMON_WHISPERCPP_ROOT, path.join(UP, 'whisper.cpp')].filter(Boolean);
const WHISPER_ROOT = process.env.SOLOMON_WHISPERCPP_BIN
  ? path.resolve(path.dirname(process.env.SOLOMON_WHISPERCPP_BIN), '..', '..')
  : (WHISPER_ROOT_CANDIDATES.find((root) => existsSync(path.join(root, 'build', 'bin', 'whisper-cli'))) ?? (process.env.SOLOMON_WHISPERCPP_ROOT || path.join(UP, 'whisper.cpp')));
const WHISPER_BIN = process.env.SOLOMON_WHISPERCPP_BIN || path.join(WHISPER_ROOT, 'build', 'bin', 'whisper-cli');
const WHISPER_DYLIB_DIR = path.dirname(WHISPER_BIN);
const WHISPER_SERVER_BIN = path.join(WHISPER_DYLIB_DIR, 'whisper-server');
// Prefer the multilingual model. The English-only `.en` artifact made Spanish and
// code-switched room speech physically impossible to transcribe, regardless of the
// language selected in the UI.
const DEFAULT_MULTILINGUAL_STT_MODEL = path.join(MODELS, 'whisper-cpp', 'ggml-base.bin');
const STT_MODEL = process.env.SOLOMON_STT_MODEL
  || (existsSync(DEFAULT_MULTILINGUAL_STT_MODEL)
    ? DEFAULT_MULTILINGUAL_STT_MODEL
    : path.join(MODELS, 'whisper-cpp', 'ggml-tiny.en.bin'));
const STT_MODEL_FILE = path.basename(STT_MODEL);
const STT_MODEL_ID = STT_MODEL_FILE.replace(/^ggml-/, '').replace(/\.bin$/, '');
const VAD_MODEL = process.env.SOLOMON_VAD_MODEL || path.join(MODELS, 'whisper-cpp', 'ggml-silero-v5.1.2.bin');
const WHISPER_LIBS = ['libwhisper.1.dylib', 'libggml.0.dylib', 'libggml-cpu.0.dylib', 'libggml-blas.0.dylib', 'libggml-metal.0.dylib', 'libggml-base.0.dylib'];
let whisperStaged = false;
let sttArch = '';
if (existsSync(WHISPER_BIN) && existsSync(STT_MODEL) && existsSync(VAD_MODEL)) {
  const sttDir = path.join(OUT, 'stt');
  const sttModelDir = path.join(OUT, 'models', 'stt');
  const vadModelDir = path.join(OUT, 'models', 'vad');
  // A reused staging directory must not retain an older English-only model.
  // Main resolves by preference, so stale model artifacts would make the bundle
  // contents and manifest disagree.
  rmSync(sttModelDir, { recursive: true, force: true });
  mkdirSync(sttDir, { recursive: true }); mkdirSync(sttModelDir, { recursive: true }); mkdirSync(vadModelDir, { recursive: true });
  // whisper-cli + dylibs, resolving symlinks to real content.
  const copyResolved = (src, dst) => { copyFileSync(realpathSync(src), dst); };
  copyResolved(WHISPER_BIN, path.join(sttDir, 'whisper-cli'));
  chmodSync(path.join(sttDir, 'whisper-cli'), 0o755);
  for (const lib of WHISPER_LIBS) {
    const src = path.join(WHISPER_DYLIB_DIR, lib);
    if (!existsSync(src)) fail(`whisper dylib missing: ${lib}`);
    copyResolved(src, path.join(sttDir, lib));
  }
  // Relocate rpath: strip the absolute checkout path, add @loader_path.
  const fixRpath = (target) => {
    const abs = WHISPER_DYLIB_DIR;
    spawnSync('install_name_tool', ['-delete_rpath', abs, target], { encoding: 'utf8' });
    spawnSync('install_name_tool', ['-add_rpath', '@loader_path', target], { encoding: 'utf8' });
  };
  if (!existsSync(WHISPER_SERVER_BIN)) fail('resident whisper-server binary missing');
  copyResolved(WHISPER_SERVER_BIN, path.join(sttDir, 'whisper-server'));
  chmodSync(path.join(sttDir, 'whisper-server'), 0o755);
  fixRpath(path.join(sttDir, 'whisper-server'));
  fixRpath(path.join(sttDir, 'whisper-cli'));
  for (const lib of WHISPER_LIBS) fixRpath(path.join(sttDir, lib));
  copyFileSync(STT_MODEL, path.join(sttModelDir, STT_MODEL_FILE));
  copyFileSync(VAD_MODEL, path.join(vadModelDir, 'ggml-silero-v5.1.2.bin'));
  const whisperLicense = path.join(WHISPER_ROOT, 'LICENSE');
  if (existsSync(whisperLicense)) copyFileSync(whisperLicense, path.join(OUT, 'LICENSE.whisper-cpp'));
  sttArch = spawnSync('lipo', ['-archs', path.join(sttDir, 'whisper-cli')], { encoding: 'utf8' }).stdout.trim();
  if (!/arm64/.test(sttArch)) fail(`whisper-cli arch is "${sttArch}", expected arm64`);
  whisperStaged = true;
} else {
  console.log(`whisper.cpp STT/VAD NOT staged (${!existsSync(WHISPER_BIN) ? `no whisper-cli at ${WHISPER_BIN} — run: npm run provision` : 'STT or VAD model absent — run: npm run solomon:provision-voice-models'}) — wake-only runtime`);
  // A Homebrew whisper-cpp links absolute /opt/homebrew dylib paths, so it cannot be staged into a
  // self-contained bundle; say so instead of silently ignoring it.
  const brewWhisper = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'].find(existsSync);
  if (brewWhisper && !existsSync(WHISPER_BIN)) console.log(`  (Homebrew whisper-cli found at ${brewWhisper}: fine for dev STT, but not stageable into the packaged runtime — npm run provision builds the pinned whisper.cpp into ${path.join(UP, 'whisper.cpp')})`);
}

// 2b.1) FluidAudio/Parakeet is the Apple-silicon English hot path. It receives
// the exact same bounded WAV as Whisper and never owns the microphone. The
// multilingual Whisper bundle remains the fallback and the non-English lane.
const FLUID_ROOT = path.join(UP, 'fluid-audio');
const FLUID_BUILD_BIN = path.join(FLUID_ROOT, '.build', 'release', 'fluidaudiocli');
const FLUID_MODEL_SOURCE = process.env.SOLOMON_FLUID_AUDIO_MODEL_DIR || path.join(HOME, 'Library', 'Application Support', 'FluidAudio', 'Models', 'parakeet-tdt-ctc-110m');
let fluidAudioStaged = false;
let fluidAudioArch = '';
if (existsSync(path.join(FLUID_ROOT, 'Package.swift')) && existsSync(FLUID_MODEL_SOURCE)) {
  if (!existsSync(FLUID_BUILD_BIN)) {
    const built = spawnSync('swift', ['build', '-c', 'release', '--product', 'fluidaudiocli'], { cwd: FLUID_ROOT, encoding: 'utf8', timeout: 20 * 60_000 });
    if (built.status !== 0) fail(`FluidAudio build: ${(built.stderr || built.stdout || '').trim().split('\n').pop()}`);
  }
  const fluidBin = path.join(OUT, 'stt', 'fluidaudiocli');
  const fluidModel = path.join(OUT, 'models', 'fluid-audio', 'parakeet-tdt-ctc-110m');
  mkdirSync(path.dirname(fluidBin), { recursive: true });
  rmSync(fluidModel, { recursive: true, force: true });
  mkdirSync(path.dirname(fluidModel), { recursive: true });
  copyFileSync(FLUID_BUILD_BIN, fluidBin); cpSync(FLUID_MODEL_SOURCE, fluidModel, { recursive: true }); chmodSync(fluidBin, 0o755);
  const license = path.join(FLUID_ROOT, 'LICENSE'); if (existsSync(license)) copyFileSync(license, path.join(OUT, 'LICENSE.FluidAudio'));
  fluidAudioArch = spawnSync('lipo', ['-archs', fluidBin], { encoding: 'utf8' }).stdout.trim();
  if (!/arm64/.test(fluidAudioArch)) fail(`FluidAudio arch is "${fluidAudioArch}", expected arm64`);
  fluidAudioStaged = true;
} else {
  console.log('FluidAudio NOT staged (source or local model absent) — multilingual Whisper remains authoritative');
}

// 2b.2) Kokoro on the Neural Engine, RESIDENT. The FluidAudio CLI reloads the CoreML model for every
// reply (6-11s under a live turn on the 8GB M3, so replies fell back to the macOS voice); this small
// server (desktop/native/kokoro-ane-server, built against the same pinned FluidAudio checkout) loads
// it once (~16s at arm, ~172 MB footprint) and answers in ~1.7-2s. Models stay in FluidAudio's cache;
// the runtime refuses to start the server when they are absent rather than downloading at inference.
const KANE_ROOT = path.join(ROOT, 'desktop', 'native', 'kokoro-ane-server');
const KANE_BUILD_BIN = path.join(KANE_ROOT, '.build', 'release', 'KokoroAneServer');
let kokoroAneServerStaged = false;
if (existsSync(path.join(KANE_ROOT, 'Package.swift')) && existsSync(path.join(FLUID_ROOT, 'Package.swift'))) {
  if (!existsSync(KANE_BUILD_BIN)) {
    const built = spawnSync('swift', ['build', '-c', 'release'], { cwd: KANE_ROOT, encoding: 'utf8', timeout: 20 * 60_000, env: { ...process.env, SOLOMON_UPSTREAM_ROOT: UP } });
    if (built.status !== 0) fail(`kokoro-ane-server build: ${(built.stderr || built.stdout || '').trim().split('\n').pop()}`);
  }
  const kaneBin = path.join(OUT, 'tts', 'kokoro-ane-server');
  mkdirSync(path.dirname(kaneBin), { recursive: true });
  copyFileSync(KANE_BUILD_BIN, kaneBin); chmodSync(kaneBin, 0o755);
  kokoroAneServerStaged = true;
} else {
  console.log('kokoro-ane-server NOT staged (source absent) — replies use the per-call FluidAudio CLI');
}

// 2c) Stage Kokoro TTS as a standalone arm64 executable (kokoro-onnx, torch-free)
// + the Kokoro-82M ONNX model + voices. Hermetic: no torch, no Homebrew Python,
// no dev venv, no checkout, no user cache, no network at inference.
const KOKORO_VENV = path.join(UP, 'venv-kokoro-onnx');
const KOKORO_ENTRY = path.join(ROOT, 'server', 'voice-sidecar', 'kokoro_onnx_tts.py');
// Tiny resident macOS system-voice worker: avoids a new `say` process per reply.
// Compiled at package time; the installed app never needs Xcode or Swift tools.
if (process.platform === 'darwin') {
  const target = path.join(OUT, 'tts', 'solomon-system-tts');
  mkdirSync(path.dirname(target), { recursive: true });
  const compiled = spawnSync('xcrun', ['swiftc', '-swift-version', '5', '-O',
    path.join(ROOT, 'server', 'voice-sidecar', 'system_tts.swift'), '-o', target], { stdio: 'inherit' });
  if (compiled.status !== 0) fail('system speech worker compilation failed');
  console.log('resident system speech worker compiled');
}

// Call detection for the addressee check: which OTHER apps run audio input/output (Core Audio
// process objects, event-driven). Compiled at package time like the speech worker above.
if (process.platform === 'darwin') {
  const target = path.join(OUT, 'system', 'solomon-audio-activity');
  mkdirSync(path.dirname(target), { recursive: true });
  const compiled = spawnSync('xcrun', ['swiftc', '-swift-version', '5', '-O',
    path.join(ROOT, 'server', 'voice-sidecar', 'audio_activity.swift'), '-o', target], { stdio: 'inherit' });
  if (compiled.status !== 0) fail('audio activity (call detection) helper compilation failed');
  console.log('call detection helper compiled');
}

const KOKORO_MODEL = process.env.SOLOMON_KOKORO_ONNX_MODEL || path.join(UP, 'models', 'kokoro', 'kokoro-v1.0.onnx');
const KOKORO_VOICES = process.env.SOLOMON_KOKORO_ONNX_VOICES || path.join(UP, 'models', 'kokoro', 'voices-v1.0.bin');
// PyInstaller args for the Kokoro exe. Named (not inlined) so the licence
// declaration below is derived from the ARGS THAT ACTUALLY BUILT THE BINARY —
// the SBOM cannot drift from the build.
//
// kokoro-onnx's own phonemiser is NOT used and NOT bundled. Its tokenizer
// imports phonemizer-fork and ctypes-loads libespeak-ng (both GPL-3.0-or-later)
// INTO THE SHIPPED PROCESS — dynamic linking, categorically different from the
// arm's-length pattern used for ffmpeg (resolved from the system and spawned as
// a separate executable). server/voice-sidecar/solomon_g2p.py installs a
// pure-vocab tokenizer before kokoro_onnx is imported and phonemises with
// misaki (Apache-2.0) + spaCy/en_core_web_sm (MIT) instead, so Solomon
// distributes NOTHING copyleft on the speech path.
const KOKORO_PYINSTALLER_COLLECTS = [
  'kokoro_onnx', 'onnxruntime',
  // Permissive G2P stack that replaces espeak-ng + phonemizer. (misaki itself is
  // collected separately below — see the --collect-submodules note.)
  'spacy', 'en_core_web_sm',
  'thinc', 'srsly', 'blis', 'catalogue', 'confection', 'wasabi',
  'preshed', 'cymem', 'murmurhash', 'spacy_legacy', 'spacy_loggers',
];

// Distributions that must never end up inside the shipped executable. These are
// the GPL phonemisation stack — kokoro_onnx/tokenizer.py still `import`s
// phonemizer at module scope, so without this exclusion PyInstaller would
// happily re-collect it even though nothing calls it — plus num2words, which is
// LGPL-2.1 and is replaced by server/voice-sidecar/solomon_num2words.py.
// This list drives BOTH the --exclude-module flags and the post-build scan.
const KOKORO_FORBIDDEN_DISTRIBUTIONS = ['phonemizer', 'phonemizer_fork', 'espeakng_loader', 'num2words'];

// misaki.espeak is misaki's OWN Apache-2.0 espeak wrapper. It is permissively
// licensed and never imported (it would fail — phonemizer is excluded), but it
// is dropped so no "espeak" filename appears in the bundle or the SBOM. Kept
// apart from the list above because excluding it is hygiene, not a licence
// requirement, and because scanning for "misaki" would flag the whole package.
const KOKORO_EXCLUDED_FOR_HYGIENE = ['misaki.espeak'];

// Not forbidden, but not permissive either, so the SBOM must say so. tqdm is
// MPL-2.0 AND MIT and arrives via spacy.training (which misaki uses); MPL-2.0 is
// FILE-level weak copyleft — the obligation is to make modified MPL files
// available, and it does not reach Solomon's own code the way in-process GPL
// would. Presence is CHECKED against the built binary, not assumed, so this
// disclosure disappears on its own if the dependency ever drops out.
const KOKORO_DISCLOSED_NONPERMISSIVE = [
  { root: 'tqdm', name: 'tqdm', spdx: 'MPL-2.0 AND MIT', reason: 'pulled in by spacy.training; not modified by Solomon' },
];

// Dead weight in a TTS sidecar: spaCy pulls its whole CLI (typer/weasel/
// requests/httpx/jinja2/rich/click/certifi) in through `from .cli.info import
// info`. solomon_g2p.install_spacy_cli_stub() satisfies that one import, so all
// of it can be dropped — smaller binary, faster cold start, fewer licences to
// account for (certifi is MPL-2.0), and no code path that could reach the
// network to "download" a model.
const KOKORO_TRIMMED_MODULES = [
  'spacy.cli', 'weasel', 'typer', 'rich', 'requests', 'httpx', 'jinja2', 'click', 'certifi',
];

// Attribution staged next to the executable. Every entry is a permissive
// licence; if a copyleft component ever reappears the post-build scan below
// fails the build rather than letting this list quietly become a lie.
const KOKORO_LICENSE_COMPONENTS = [
  {
    name: 'misaki',
    spdx: 'Apache-2.0',
    role: 'English grapheme-to-phoneme (replaces espeak-ng/phonemizer)',
    licenseFile: 'LICENSE.misaki',
    distInfoLicense: 'misaki-*.dist-info/licenses/LICENSE',
    source: 'https://github.com/hexgrad/misaki (misaki 0.9.4)',
  },
  {
    name: 'spaCy',
    spdx: 'MIT',
    role: 'tokenisation + POS tagging for misaki',
    licenseFile: 'LICENSE.spacy',
    distInfoLicense: 'spacy-*.dist-info/licenses/LICENSE',
    source: 'https://github.com/explosion/spaCy (spacy 3.8.13)',
  },
  {
    name: 'en_core_web_sm',
    spdx: 'MIT',
    role: 'bundled spaCy English pipeline (loaded by path; never downloaded)',
    licenseFile: 'LICENSE.en-core-web-sm',
    // The model wheel puts LICENSE at the dist-info root, not under licenses/.
    distInfoLicense: 'en_core_web_sm-*.dist-info/LICENSE',
    source: 'https://github.com/explosion/spacy-models (en_core_web_sm 3.8.0)',
  },
];

// Attribution files written by PREVIOUS (GPL) builds. The staging directory is
// reused across builds, so these are deleted explicitly — a stale
// LICENSE.espeak-ng sitting next to a GPL-free binary would be checksummed into
// manifest.json and would claim an obligation that no longer exists.
const KOKORO_STALE_LICENSE_FILES = ['LICENSE.espeak-ng', 'LICENSE.phonemizer-fork'];

function kokoroSitePackages() {
  const libDir = path.join(KOKORO_VENV, 'lib');
  if (!existsSync(libDir)) return null;
  for (const e of readdirSync(libDir, { withFileTypes: true })) {
    const sp = path.join(libDir, e.name, 'site-packages');
    if (e.isDirectory() && existsSync(sp)) return sp;
  }
  return null;
}

// Resolve a dist-info licence file by glob-ish prefix (version is not pinned here).
function findDistInfoLicense(sitePackages, pattern) {
  if (!sitePackages || !pattern) return null;
  const [distGlob, ...rest] = pattern.split('/');
  const prefix = distGlob.split('*')[0]; // text BEFORE the wildcard, e.g. "misaki-"
  for (const e of readdirSync(sitePackages, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith(prefix) || !e.name.endsWith('.dist-info')) continue;
    const p = path.join(sitePackages, e.name, ...rest);
    if (existsSync(p)) return p;
  }
  return null;
}

// Read the installed version of a distribution straight from its dist-info, so
// the SBOM reports what was actually frozen rather than a hardcoded guess.
function installedVersion(sitePackages, distPrefix) {
  if (!sitePackages) return 'unknown';
  for (const e of readdirSync(sitePackages, { withFileTypes: true })) {
    if (!e.isDirectory() || !e.name.startsWith(`${distPrefix}-`) || !e.name.endsWith('.dist-info')) continue;
    return e.name.slice(distPrefix.length + 1, -'.dist-info'.length);
  }
  return 'unknown';
}

// GROUND TRUTH, not a build-flag promise: crack the built executable open and
// list every CArchive entry plus every module inside the embedded PYZ. The SBOM
// is only allowed to say "no copyleft" because this came back empty. A
// --exclude-module that silently stopped working, or a transitive import that
// dragged espeak back in, fails the build here instead of shipping a false SBOM.
function scanBundle(exePath, roots, what) {
  const scanner = path.join(ROOT, 'scripts', 'lib', 'solomon-bundle-license-scan.py');
  if (!existsSync(scanner)) fail(`bundle licence scanner missing: ${scanner}`);
  const r = spawnSync(path.join(KOKORO_VENV, 'bin', 'python'), [scanner, exePath, JSON.stringify(roots)], { encoding: 'utf8' });
  let report;
  try { report = JSON.parse((r.stdout || '').trim().split('\n').pop() || '{}'); }
  catch { report = { error: `unparseable scanner output: ${(r.stderr || r.stdout || '').trim().slice(-200)}` }; }
  if (r.status !== 0 || report.error) {
    fail(`${what} scan of ${path.basename(exePath)} could not be completed (${report.error || `exit ${r.status}`}); `
      + 'an unverifiable bundle must not be reported as licence-clean');
  }
  return { entries: report.entries || 0, hits: report.hits || [] };
}

function scanBundleForForbidden(exePath) {
  const roots = KOKORO_FORBIDDEN_DISTRIBUTIONS;
  const { entries, hits } = scanBundle(exePath, roots, 'copyleft');
  if (hits.length) {
    fail(`FORBIDDEN components found inside ${path.basename(exePath)}: ${hits.slice(0, 8).join(', ')}`
      + `${hits.length > 8 ? ` (+${hits.length - 8} more)` : ''}. `
      + 'Solomon is a commercial product and must not link GPL/LGPL code in-process.');
  }
  // Second pass, non-fatal: disclose what IS bundled but is not permissive.
  const disclosed = KOKORO_DISCLOSED_NONPERMISSIVE
    .filter((c) => scanBundle(exePath, [c.root], 'weak-copyleft').hits.length > 0)
    .map((c) => ({ name: c.name, spdx: c.spdx, reason: c.reason }));
  return { scannedEntries: entries, forbiddenRoots: roots, disclosed };
}

let kokoroStaged = false;
let ttsArch = '';
let kokoroLicenses = [];
let kokoroScan = null;
let misakiVersion = 'unknown';
let spacyModelVersion = 'unknown';
if (existsSync(KOKORO_VENV) && existsSync(KOKORO_ENTRY) && existsSync(KOKORO_MODEL) && existsSync(KOKORO_VOICES)) {
  const ttsDir = path.join(OUT, 'tts');
  const ttsModelDir = path.join(OUT, 'models', 'tts');
  mkdirSync(ttsDir, { recursive: true }); mkdirSync(ttsModelDir, { recursive: true });
  // onedir: the bundle is a DIRECTORY (ttsBundleDir) with the exe + _internal/ inside it.
  const ttsBundleDir = path.join(ttsDir, 'solomon-kokoro-tts');
  const ttsExe = path.join(ttsBundleDir, 'solomon-kokoro-tts');
  // Clear any stale staged bundle (an older onefile build left a FILE at this path).
  rmSync(ttsBundleDir, { recursive: true, force: true });
  if (existsSync(CACHED_KOKORO_EXE)) {
    cpSync(CACHED_KOKORO_DIR, ttsBundleDir, { recursive: true, verbatimSymlinks: true });
    console.log('reusing pinned cached kokoro onedir bundle');
  } else if (process.env.SOLOMON_VOICE_RUNTIME_SKIP_PYINSTALLER === 'true') {
    fail(`cached kokoro bundle absent (${CACHED_KOKORO_EXE}) while SOLOMON_VOICE_RUNTIME_SKIP_PYINSTALLER=true`);
  } else {
    console.log('building standalone Kokoro TTS (PyInstaller onedir)…');
    const work = path.join(KOKORO_BUILD, 'work');
    const dist = path.join(KOKORO_BUILD, 'dist');
    rmSync(work, { recursive: true, force: true });
    // Clear a stale dist (a prior onefile build left a FILE where the onedir dir must go).
    rmSync(dist, { recursive: true, force: true });
    mkdirSync(dist, { recursive: true });
    const r = spawnSync(path.join(KOKORO_VENV, 'bin', 'pyinstaller'), [
      '--onedir', '--name', 'solomon-kokoro-tts',
      ...KOKORO_PYINSTALLER_COLLECTS.flatMap((m) => ['--collect-all', m]),
      // misaki is collected WITHOUT --collect-all on purpose: collect_all also
      // copies every .py source file in as data, which would put misaki/espeak.py
      // (its unused Apache-2.0 espeak wrapper) into the bundle and leave an
      // "espeak" filename in a runtime that no longer has anything to do with it.
      '--collect-submodules', 'misaki', '--collect-data', 'misaki',
      ...[...KOKORO_FORBIDDEN_DISTRIBUTIONS, ...KOKORO_EXCLUDED_FOR_HYGIENE, ...KOKORO_TRIMMED_MODULES]
        .flatMap((m) => ['--exclude-module', m]),
      '--distpath', dist, '--workpath', work, '--specpath', work, KOKORO_ENTRY,
    ], { encoding: 'utf8' });
    if (r.status !== 0) fail(`kokoro pyinstaller: ${(r.stderr || '').trim().split('\n').pop()}`);
    rmSync(work, { recursive: true, force: true });
    if (!existsSync(CACHED_KOKORO_EXE)) fail('cached kokoro executable not produced');
    cpSync(CACHED_KOKORO_DIR, ttsBundleDir, { recursive: true, verbatimSymlinks: true });
  }
  if (!existsSync(ttsExe)) fail('kokoro executable not produced');
  chmodSync(ttsExe, 0o755);
  ttsArch = spawnSync('lipo', ['-archs', ttsExe], { encoding: 'utf8' }).stdout.trim();
  if (!/arm64/.test(ttsArch)) fail(`kokoro exe arch is "${ttsArch}", expected arm64`);
  copyFileSync(KOKORO_MODEL, path.join(ttsModelDir, 'kokoro-v1.0.onnx'));
  copyFileSync(KOKORO_VOICES, path.join(ttsModelDir, 'voices-v1.0.bin'));
  const kokoroLicense = path.join(UP, 'kokoro', 'LICENSE');
  if (existsSync(kokoroLicense)) copyFileSync(kokoroLicense, path.join(OUT, 'LICENSE.kokoro'));
  else writeFileSync(path.join(OUT, 'LICENSE.kokoro'), 'Kokoro-82M is Apache-2.0 (hexgrad/kokoro @ dfb907a0). kokoro-onnx MIT. See SBOM.\n');

  // 2c-i) VERIFY, then attribute. The scan reads the binary that was just built;
  // if anything copyleft is inside it the build dies here rather than emitting a
  // manifest that claims otherwise.
  // Scan the WHOLE onedir bundle (exe + _internal/), not just the exe — the modules and
  // dylibs live under _internal now, so scanning only the exe would miss them.
  kokoroScan = scanBundleForForbidden(ttsBundleDir);
  console.log(`  copyleft scan: ${kokoroScan.scannedEntries} bundle entries, 0 forbidden components`);

  // Delete attribution left behind by earlier GPL builds — the staging dir is
  // reused, and a stale LICENSE.espeak-ng would be checksummed into the manifest
  // and would assert an obligation this runtime no longer carries.
  for (const stale of KOKORO_STALE_LICENSE_FILES) {
    const p = path.join(OUT, stale);
    if (existsSync(p)) { rmSync(p, { force: true }); console.log(`  removed stale copyleft attribution: ${stale}`); }
  }

  // Stage attribution for the permissive phonemisation stack that actually ships.
  const sitePackages = kokoroSitePackages();
  misakiVersion = installedVersion(sitePackages, 'misaki');
  spacyModelVersion = installedVersion(sitePackages, 'en_core_web_sm');
  kokoroLicenses = KOKORO_LICENSE_COMPONENTS.map((c) => {
    const bodyPath = findDistInfoLicense(sitePackages, c.distInfoLicense);
    const body = bodyPath ? readFileSync(bodyPath, 'utf8') : null;
    const header = [
      `${c.name} — ${c.spdx}`,
      '',
      `Redistributed inside Solomon's packaged text-to-speech executable`,
      `(tts/solomon-kokoro-tts). Role: ${c.role}.`,
      '',
      'UPSTREAM:',
      `  ${c.source}`,
      '',
      body
        ? `The complete ${c.spdx} licence text follows.`
        : `NOTE: no licence text shipped in this package's dist-info; the canonical`
          + `\n  ${c.spdx} text applies. See the upstream repository above.`,
      '',
      '='.repeat(72),
      '',
      '',
    ].join('\n');
    writeFileSync(path.join(OUT, c.licenseFile), header + (body || ''));
    return { name: c.name, spdx: c.spdx, role: c.role, licenseFile: c.licenseFile, source: c.source, licenseTextBundled: Boolean(body) };
  });
  kokoroStaged = true;
} else {
  console.log('Kokoro TTS NOT staged (venv/model absent) — no packaged narration');
}

// 2d) Stage the speaker-identification sidecar as a standalone arm64 executable
// (sherpa-onnx SpeakerEmbeddingExtractor) + the vendored bilingual CAM++ voiceprint
// model. A SEPARATE process from the wake spotter on purpose: an embedding pass must
// never queue behind — or starve — the real-time wake keyword stream. The embedding it
// computes is IRREVOCABLE biometric data, handled locally and NEVER egressed (the
// server-side biometric shield enforces that). Absent model → no speaker-id (honest).
const SPEAKER_ENTRY = path.join(ROOT, 'server', 'voice-sidecar', 'speaker_id.py');
const SPEAKER_MODEL = process.env.SOLOMON_SPEAKER_MODEL || path.join(MODELS, 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx');
const SPEAKER_MODEL_ID = '3dspeaker-campplus-sv-zh-en';
let speakerStaged = false;
let speakerArch = '';
if (existsSync(VENV_PY) && existsSync(SPEAKER_ENTRY) && existsSync(SPEAKER_MODEL)) {
  const spkDir = path.join(OUT, 'speaker');
  const spkModelDir = path.join(OUT, 'models', 'speaker-id');
  mkdirSync(spkDir, { recursive: true }); mkdirSync(spkModelDir, { recursive: true });
  const spkExe = path.join(spkDir, 'solomon-speaker-id');
  if (existsSync(CACHED_SPEAKER_EXE)) {
    copyFileSync(CACHED_SPEAKER_EXE, spkExe);
    console.log('reusing pinned cached speaker-id executable');
  } else if (process.env.SOLOMON_VOICE_RUNTIME_SKIP_PYINSTALLER === 'true') {
    fail(`cached speaker-id executable absent (${CACHED_SPEAKER_EXE}) while SOLOMON_VOICE_RUNTIME_SKIP_PYINSTALLER=true`);
  } else {
    console.log('building standalone speaker-id (PyInstaller)…');
    const work = path.join(SPEAKER_BUILD, 'work');
    rmSync(work, { recursive: true, force: true });
    mkdirSync(path.join(SPEAKER_BUILD, 'dist'), { recursive: true });
    // Reuses venv-wake — it already carries sherpa-onnx (KeywordSpotter + SpeakerEmbeddingExtractor).
    const r = spawnSync(path.join(UP, 'venv-wake', 'bin', 'pyinstaller'), [
      '--onefile', '--name', 'solomon-speaker-id',
      '--collect-all', 'sherpa_onnx', '--collect-submodules', 'numpy',
      '--distpath', path.join(SPEAKER_BUILD, 'dist'), '--workpath', work, '--specpath', work, SPEAKER_ENTRY,
    ], { encoding: 'utf8' });
    if (r.status !== 0) fail(`speaker pyinstaller: ${(r.stderr || '').trim().split('\n').pop()}`);
    rmSync(work, { recursive: true, force: true });
    if (!existsSync(CACHED_SPEAKER_EXE)) fail('cached speaker-id executable not produced');
    copyFileSync(CACHED_SPEAKER_EXE, spkExe);
  }
  if (!existsSync(spkExe)) fail('speaker-id executable not produced');
  chmodSync(spkExe, 0o755);
  speakerArch = spawnSync('lipo', ['-archs', spkExe], { encoding: 'utf8' }).stdout.trim();
  if (!/arm64/.test(speakerArch)) fail(`speaker-id exe arch is "${speakerArch}", expected arm64`);
  copyFileSync(SPEAKER_MODEL, path.join(spkModelDir, 'speaker-embedding-campplus-zh-en.onnx'));
  speakerStaged = true;
} else {
  console.log('speaker-id NOT staged (venv or voiceprint model absent) — no speaker recognition');
}

// 3) checksum + manifest. Checksum the IMMUTABLE data files (models, config,
// keywords, licenses). Every Mach-O binary and dylib is excluded — detected by its magic bytes,
// not by name — because packaging re-signs it and codesign guarantees its integrity
// (scripts/lib/voice-runtime-checksums.mjs).
const checksums = writeVoiceRuntimeChecksums(OUT);

const manifest = {
  schemaVersion: 'solomon-voice-runtime-v1',
  detector: 'sherpa-onnx-keyword-spotter',
  detectorVersion: (spawnSync(VENV_PY, ['-c', 'import sherpa_onnx;print(getattr(sherpa_onnx,"__version__","unknown"))'], { encoding: 'utf8' }).stdout || 'unknown').trim(),
  model: MODEL_NAME,
  modelFiles: MODEL_FILES,
  sidecar: 'solomon-wake-spotter',
  sidecarArch: arch,
  keywords: 'solomon-wake-keywords.txt',
  wakePhrases: ['hey_solomon'], // the bare name; stop/go quiet ride the barge-in (operator, 2026-10-01)
  builtOn: 'macos-arm64',
  license: 'Apache-2.0 (sherpa-onnx)',
  stt: whisperStaged ? {
    engine: 'whisper.cpp',
    executable: 'stt/whisper-cli',
    residentExecutable: 'stt/whisper-server',
    arch: sttArch,
    model: `models/stt/${STT_MODEL_FILE}`,
    modelId: STT_MODEL_ID,
    dylibs: WHISPER_LIBS.map((l) => `stt/${l}`),
    vadModel: 'models/vad/ggml-silero-v5.1.2.bin',
    vad: 'silero-v5.1.2 (via whisper.cpp --vad)',
    sampleRate: 16000,
    upstreamSha: (spawnSync('git', ['-C', WHISPER_ROOT, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).stdout || 'unknown').trim().slice(0, 12),
    license: 'MIT (whisper.cpp)',
  } : null,
  fluidAudio: fluidAudioStaged ? {
    engine: 'FluidAudio Parakeet TDT-CTC-110M',
    executable: 'stt/fluidaudiocli',
    arch: fluidAudioArch,
    model: 'models/fluid-audio/parakeet-tdt-ctc-110m',
    scope: 'english-fast-path-with-multilingual-whisper-fallback',
    microphoneOwner: false,
    license: 'MIT (FluidAudio)',
  } : null,
  kokoroAneServer: kokoroAneServerStaged ? { engine: 'Kokoro-82M CoreML (FluidAudio KokoroAneManager), resident', executable: 'tts/kokoro-ane-server', license: 'MIT (FluidAudio) / Apache-2.0 (Kokoro)' } : null,
  tts: kokoroStaged ? {
    engine: 'kokoro-onnx',
    executable: 'tts/solomon-kokoro-tts',
    arch: ttsArch,
    model: 'models/tts/kokoro-v1.0.onnx',
    voices: 'models/tts/voices-v1.0.bin',
    modelId: 'Kokoro-82M (v1.0 ONNX)',
    defaultVoice: 'af_heart',
    sampleRate: 24000,
    // Phonemisation is Solomon's own permissive stack, NOT kokoro-onnx's espeak
    // tokenizer. See server/voice-sidecar/solomon_g2p.py.
    phonemizer: {
      engine: 'misaki-en',
      version: misakiVersion,
      spdx: 'Apache-2.0',
      posModel: `en_core_web_sm ${spacyModelVersion} (MIT, bundled; loaded by path, never downloaded)`,
      numberWriter: 'solomon_num2words (first-party; replaces LGPL-2.1 num2words)',
      note: 'kokoro-onnx is driven with is_phonemes=True and its espeak-backed Tokenizer is replaced in sys.modules before import, so libespeak-ng is never loaded into the process.',
    },
    license: [
      'Apache-2.0 (Kokoro-82M)', 'MIT (kokoro-onnx)',
      ...kokoroLicenses.map((c) => `${c.spdx} (${c.name})`),
    ].join(' + '),
    licenseComponents: kokoroLicenses,
    // Machine-readable and greppable by a release gate. VERIFIED_ABSENT is
    // written only after scanning the built executable; the build fails rather
    // than downgrading this field, so it can never be an unbacked claim.
    copyleft: null,
    copyleftVerification: kokoroScan ? {
      status: 'VERIFIED_ABSENT',
      method: 'PyInstaller CArchive + embedded PYZ enumeration of the built executable (scripts/lib/solomon-bundle-license-scan.py)',
      scannedEntries: kokoroScan.scannedEntries,
      forbiddenRoots: kokoroScan.forbiddenRoots,
      note: 'espeak-ng and phonemizer-fork (GPL-3.0-or-later) and num2words (LGPL-2.1) are absent from the isolated build environment and the shipped binary. Nothing GPL or LGPL is linked in-process; nothing GPL or LGPL is distributed.',
      // Detected in the built binary, not assumed. MPL-2.0 is file-level weak
      // copyleft: the obligation attaches to those files, not to Solomon's code.
      // Disclosed rather than omitted so the SBOM is complete, not merely clean.
      weakCopyleftDisclosed: kokoroScan.disclosed,
    } : null,
  } : null,
  speaker: speakerStaged ? {
    engine: 'sherpa-onnx-speaker-embedding',
    executable: 'speaker/solomon-speaker-id',
    arch: speakerArch,
    model: 'models/speaker-id/speaker-embedding-campplus-zh-en.onnx',
    modelId: SPEAKER_MODEL_ID,
    embeddingDim: 192,
    sampleRate: 16000,
    // Doctrine: identity PERSONALIZES (address by name, attribute projects) and never gates
    // a Solomon action; the fail-closed voice-gate belongs to Kingmaker (bound to one voice).
    scope: 'personalize-only',
    biometric: 'local-only, sealed at rest, no egress on any channel',
    license: 'Apache-2.0 (3D-Speaker CAM++ via sherpa-onnx)',
  } : null,
};
writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));

console.log(`voice runtime staged at ${OUT}`);
console.log(`  sidecar: solomon-wake-spotter (${arch})`);
console.log(`  model:   ${MODEL_NAME} (${MODEL_FILES.length} files)`);
if (whisperStaged) console.log(`  stt/vad: whisper.cpp (${sttArch}) + ${STT_MODEL_ID} + silero VAD`);
if (fluidAudioStaged) console.log(`  stt fast: FluidAudio (${fluidAudioArch}) + Parakeet TDT-CTC-110M; Whisper fallback retained`);
if (kokoroStaged) console.log(`  tts:     kokoro-onnx (${ttsArch}) + Kokoro-82M v1.0 + voices; g2p misaki ${misakiVersion} (Apache-2.0), no copyleft`);
if (speakerStaged) console.log(`  speaker: sherpa speaker-embedding (${speakerArch}) + CAM++ voiceprint (192-dim, personalize-only)`);
console.log(`  files:   ${Object.keys(checksums).length} checksummed`);
