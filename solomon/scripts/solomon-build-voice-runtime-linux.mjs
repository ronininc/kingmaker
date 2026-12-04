// Build the Linux voice runtime that electron-builder packages as resources/voice-runtime.
//
// The macOS builder (scripts/solomon-build-voice-runtime.mjs) is the reference for the layout. On Linux the
// runtime is the speech-to-text half only:
//
//   stt/whisper-cli, stt/whisper-server   pinned whisper.cpp (docs/provisioning/upstream-inventory.json)
//   stt/lib*.so*                          libwhisper + ggml, rpath $ORIGIN (self-contained)
//   stt/libggml-vulkan.so                 Vulkan backend (Mesa RADV on the Strix Halo iGPU), loaded at runtime
//   stt/libggml-cpu-*.so                  CPU backends for every x86-64 level; ggml picks the best one
//   models/stt/ggml-base.bin              pinned multilingual Whisper base (sha1 from whisper.cpp v1.9.4)
//   models/vad/ggml-silero-v5.1.2.bin     pinned Silero VAD (ggml magic checked)
//   manifest.json, checksums.json, LICENSE.whisper-cpp
//
// ggml is built with GGML_BACKEND_DL: when no Vulkan device (or no libvulkan) is present the Vulkan module
// simply does not load and whisper runs on the best CPU backend, so one binary serves the iGPU box and a
// CPU-only machine. Not built here, because they are macOS builds today: the wake spotter and speaker-ID
// executables, the Kokoro onnx TTS bundle, FluidAudio/Parakeet, and the ANE Kokoro voice. Server-side TTS
// on Linux is the Kokoro venv lane (docs/LINUX_HEADLESS_SERVER.md).
//
//   node scripts/solomon-build-voice-runtime-linux.mjs           build + stage from provisioned sources
//   node scripts/solomon-build-voice-runtime-linux.mjs --fetch   first clone the pinned whisper.cpp and
//                                                                fetch the pinned models (network)
//   SOLOMON_WHISPER_VULKAN=0                                     CPU backends only
//   SOLOMON_WHISPER_CPU_VARIANTS=0                               one x86-64-v3 (AVX2) CPU backend instead of
//                                                                every x86-64 level: for slow (emulated) build
//                                                                hosts; loses AVX-512 on Zen 4/5 CPU fallback

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, copyFileSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, realpathSync, renameSync, rmSync, statSync, writeFileSync, chmodSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';
import { writeVoiceRuntimeChecksums } from './lib/voice-runtime-checksums.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UP = resolveSolomonDevAssetRoot(ROOT, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT');
const MODELS = resolveSolomonDevAssetRoot(ROOT, '.solomon-models', 'SOLOMON_MODEL_ROOT');
const OUT = path.join(ROOT, 'desktop', 'build', 'voice-runtime');
const FETCH = process.argv.includes('--fetch');

const inventory = JSON.parse(readFileSync(path.join(ROOT, 'docs', 'provisioning', 'upstream-inventory.json'), 'utf8'));
const upstreamList = Array.isArray(inventory) ? inventory : (inventory.upstreams ?? inventory.repos ?? inventory.entries ?? Object.values(inventory).find(Array.isArray) ?? []);
const WHISPER_PIN = upstreamList.find((entry) => entry?.dir === 'whisper.cpp');
const voiceModels = JSON.parse(readFileSync(path.join(ROOT, 'docs', 'provisioning', 'voice-models.json'), 'utf8'));
const modelList = voiceModels.models ?? voiceModels.assets ?? voiceModels.entries ?? Object.values(voiceModels).find(Array.isArray) ?? [];
const MODEL_PINS = ['whisper-base', 'silero-vad'].map((id) => modelList.find((entry) => entry.id === id));

function fail(message) { console.error(`linux voice-runtime build FAILED: ${message}`); process.exit(1); }
function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.error) fail(`${cmd}: ${r.error.message}`);
  if (r.status !== 0) fail(`${cmd} ${args.slice(0, 3).join(' ')}… exited ${r.status}`);
  return r;
}
function capture(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', ...opts });
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`, status: r.status };
}
const onPath = (cmd) => capture('sh', ['-c', `command -v ${cmd}`]).ok;

if (process.platform !== 'linux') fail(`this is the Linux builder (host is ${process.platform}); macOS uses scripts/solomon-build-voice-runtime.mjs`);
if (!WHISPER_PIN?.sha || !WHISPER_PIN?.repo) fail('whisper.cpp pin missing from docs/provisioning/upstream-inventory.json');
if (MODEL_PINS.some((m) => !m)) fail('whisper-base / silero-vad missing from docs/provisioning/voice-models.json');

// ── 1. pinned source ──────────────────────────────────────────────────────────────────────────────
const SRC = String(process.env.SOLOMON_WHISPERCPP_ROOT ?? '').trim() || path.join(UP, 'whisper.cpp');
if (!existsSync(path.join(SRC, 'CMakeLists.txt'))) {
  if (!FETCH) fail(`no whisper.cpp source at ${SRC} (run with --fetch, or npm run provision)`);
  mkdirSync(path.dirname(SRC), { recursive: true });
  run('git', ['init', '-q', SRC]);
  run('git', ['-C', SRC, 'fetch', '-q', '--depth', '1', WHISPER_PIN.repo, WHISPER_PIN.sha]);
  run('git', ['-C', SRC, 'checkout', '-q', 'FETCH_HEAD']);
}
const head = capture('git', ['-C', SRC, 'rev-parse', 'HEAD']).out.trim();
if (head !== WHISPER_PIN.sha) fail(`whisper.cpp at ${SRC} is ${head || 'not a git checkout'}, the pin is ${WHISPER_PIN.sha} (${WHISPER_PIN.tag})`);

// ── 2. pinned models (sha1 for Whisper base as published by whisper.cpp v1.9.4; ggml magic for both) ──
function magicOk(file, hex) {
  const want = Buffer.from(hex, 'hex');
  const got = Buffer.alloc(want.length);
  const fd = openSync(file, 'r');
  try { readSync(fd, got, 0, want.length, 0); } finally { closeSync(fd); }
  return got.equals(want);
}
function modelProblem(file, pin) {
  if (!existsSync(file)) return 'missing';
  if (pin.magic && !magicOk(file, pin.magic)) return 'bad ggml magic';
  if (pin.sha1) {
    const got = createHash('sha1').update(readFileSync(file)).digest('hex');
    if (got !== pin.sha1) return `sha1 ${got.slice(0, 12)}… ≠ pinned ${pin.sha1.slice(0, 12)}…`;
  }
  return null;
}
async function fetchModel(pin, dest) {
  const url = String(process.env[pin.overrideEnv] ?? '').trim() || pin.url;
  console.log(`fetching ${pin.id} from ${url}`);
  const res = await fetch(url, { redirect: 'follow' });
  if (!res.ok) fail(`${pin.id}: HTTP ${res.status} from ${url}`);
  mkdirSync(path.dirname(dest), { recursive: true });
  const tmp = `${dest}.download`;
  writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
  const problem = modelProblem(tmp, pin);
  if (problem) { rmSync(tmp, { force: true }); fail(`${pin.id}: downloaded file rejected (${problem})`); }
  renameSync(tmp, dest);
}
const modelFiles = {};
for (const pin of MODEL_PINS) {
  const dest = path.join(MODELS, pin.dest);
  let problem = modelProblem(dest, pin);
  if (problem && FETCH) { await fetchModel(pin, dest); problem = modelProblem(dest, pin); }
  if (problem) fail(`${pin.id} at ${dest}: ${problem} (run with --fetch, or npm run solomon:provision-voice-models)`);
  modelFiles[pin.id] = dest;
}

// ── 3. build (separate build dir: never clobbers a macOS build/ in a shared upstream checkout) ──────
const wantVulkan = process.env.SOLOMON_WHISPER_VULKAN !== '0';
const vulkanToolchain = onPath('glslc') && (existsSync('/usr/include/vulkan/vulkan.h') || existsSync('/usr/local/include/vulkan/vulkan.h'));
if (wantVulkan && !vulkanToolchain) console.warn('WARN Vulkan toolchain absent (glslc + vulkan headers: apt install libvulkan-dev glslc) — building CPU backends only');
const vulkan = wantVulkan && vulkanToolchain;
const allCpuVariants = process.env.SOLOMON_WHISPER_CPU_VARIANTS !== '0';
const BUILD = path.join(SRC, `build-linux-${process.arch}${vulkan ? '-vulkan' : ''}${allCpuVariants ? '' : '-v3'}`);
const jobs = String(Math.max(1, Math.min(Number(process.env.SOLOMON_BUILD_JOBS) || os.availableParallelism?.() || os.cpus().length, 8)));
const cpuFlags = allCpuVariants
  ? ['-DGGML_CPU_ALL_VARIANTS=ON']
  : ['-DGGML_CPU_ALL_VARIANTS=OFF', ...(process.arch === 'x64' ? ['-DGGML_AVX=ON', '-DGGML_AVX2=ON', '-DGGML_FMA=ON', '-DGGML_F16C=ON', '-DGGML_BMI2=ON'] : [])];
if (!existsSync(path.join(BUILD, 'CMakeCache.txt')) || process.env.SOLOMON_WHISPER_REBUILD === '1') {
  run('cmake', ['-S', SRC, '-B', BUILD,
    '-DCMAKE_BUILD_TYPE=Release',
    '-DBUILD_SHARED_LIBS=ON',
    '-DGGML_BACKEND_DL=ON',
    ...cpuFlags,
    '-DGGML_NATIVE=OFF',
    `-DGGML_VULKAN=${vulkan ? 'ON' : 'OFF'}`,
    '-DWHISPER_BUILD_TESTS=OFF',
    '-DWHISPER_BUILD_EXAMPLES=ON',
    '-DWHISPER_SDL2=OFF',
    '-DCMAKE_BUILD_WITH_INSTALL_RPATH=ON',
    '-DCMAKE_INSTALL_RPATH=$ORIGIN',
  ]);
}
// The CLI/server and the CPU backend(s) first, then the Vulkan module: with GGML_BACKEND_DL the binaries do not
// link the backends, so `all` would also build every unrelated example.
const cpuTargets = allCpuVariants
  ? capture('cmake', ['--build', BUILD, '--target', 'help']).out.split('\n').map((l) => /\b(ggml-cpu-[\w-]+)\b/.exec(l)?.[1]).filter((t) => t && !t.endsWith('-feats'))
  : ['ggml-cpu'];
run('cmake', ['--build', BUILD, '--config', 'Release', '-j', jobs, '--target', 'whisper-cli', 'whisper-server', ...new Set(cpuTargets)]);
if (vulkan) run('cmake', ['--build', BUILD, '--config', 'Release', '-j', jobs, '--target', 'ggml-vulkan']);
const BIN = path.join(BUILD, 'bin');
for (const exe of ['whisper-cli', 'whisper-server']) if (!existsSync(path.join(BIN, exe))) fail(`${exe} was not built in ${BIN}`);

// ── 4. stage ───────────────────────────────────────────────────────────────────────────────────────
rmSync(OUT, { recursive: true, force: true });
const sttDir = path.join(OUT, 'stt');
mkdirSync(sttDir, { recursive: true });
mkdirSync(path.join(OUT, 'models', 'stt'), { recursive: true });
mkdirSync(path.join(OUT, 'models', 'vad'), { recursive: true });
for (const exe of ['whisper-cli', 'whisper-server']) {
  copyFileSync(realpathSync(path.join(BIN, exe)), path.join(sttDir, exe));
  chmodSync(path.join(sttDir, exe), 0o755);
}
// Shared libraries + backend modules: wherever cmake put them (bin/ for modules, src/ + ggml/src/ for libs).
// Every name (libwhisper.so, .so.1, .so.1.x) is copied as real content, so the SONAME the binary asks for exists.
const libs = new Map();
const scan = (dir, depth = 0) => {
  if (depth > 4 || !existsSync(dir)) return;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) { if (!name.startsWith('CMakeFiles')) scan(full, depth + 1); continue; }
    if (/^lib(whisper|ggml)[\w-]*\.so(\.\d+)*$/.test(name) && !libs.has(name)) libs.set(name, full);
  }
};
scan(BUILD);
if (![...libs.keys()].some((name) => name.startsWith('libwhisper.so'))) fail('libwhisper.so not found in the build');
for (const [name, full] of libs) copyFileSync(realpathSync(full), path.join(sttDir, name));
const backends = [...libs.keys()].filter((name) => /^libggml-(cpu|vulkan)/.test(name)).sort();
if (!backends.some((name) => name.startsWith('libggml-cpu'))) fail('no CPU backend module was built');
if (vulkan && !backends.some((name) => name.startsWith('libggml-vulkan'))) fail('Vulkan was requested but libggml-vulkan.so was not built');
copyFileSync(modelFiles['whisper-base'], path.join(OUT, 'models', 'stt', 'ggml-base.bin'));
copyFileSync(modelFiles['silero-vad'], path.join(OUT, 'models', 'vad', 'ggml-silero-v5.1.2.bin'));
if (existsSync(path.join(SRC, 'LICENSE'))) copyFileSync(path.join(SRC, 'LICENSE'), path.join(OUT, 'LICENSE.whisper-cpp'));

const arch = capture('file', ['-b', path.join(sttDir, 'whisper-cli')]).out.trim();
const wantArch = process.arch === 'x64' ? /x86-64/ : process.arch === 'arm64' ? /aarch64|ARM aarch64/ : /./;
if (!wantArch.test(arch)) fail(`whisper-cli is "${arch}", expected ${process.arch}`);
// Self-contained: every shared library the binaries and backend modules need that is NOT part of a base Linux
// install (glibc, libstdc++, libgcc_s, the loader) is copied next to them and found through $ORIGIN. A clean
// Ubuntu 24.04 has no libgomp.so.1 (ggml-cpu's OpenMP runtime; GCC Runtime Library Exception), for one.
// libvulkan.so.1 is the system Vulkan loader: it is NOT bundled; without it the Vulkan module just does not load.
const BASE_SYSTEM_LIBS = /^(linux-vdso\.so|ld-linux[\w-]*\.so|libc\.so|libm\.so|libdl\.so|libpthread\.so|librt\.so|libstdc\+\+\.so|libgcc_s\.so|libvulkan\.so)/;
const elfs = () => readdirSync(sttDir).filter((name) => name === 'whisper-cli' || name === 'whisper-server' || /\.so(\.\d+)*$/.test(name)).map((name) => path.join(sttDir, name));
for (let pass = 0; pass < 3; pass += 1) {
  let copied = 0;
  for (const file of elfs()) {
    for (const line of capture('ldd', [file], { env: { ...process.env, LD_LIBRARY_PATH: '' } }).out.split('\n')) {
      const m = /^\s*(\S+) => (\/\S+)/.exec(line);
      if (!m || BASE_SYSTEM_LIBS.test(m[1]) || m[2].startsWith(`${sttDir}/`) || existsSync(path.join(sttDir, m[1]))) continue;
      copyFileSync(realpathSync(m[2]), path.join(sttDir, m[1]));
      console.log(`bundled ${m[1]} (from ${m[2]})`);
      copied += 1;
    }
  }
  if (!copied) break;
}
for (const file of elfs()) {
  const out = capture('ldd', [file], { env: { ...process.env, LD_LIBRARY_PATH: '' } }).out;
  if (/not found/.test(out)) fail(`${path.basename(file)} has unresolved libraries:\n${out.split('\n').filter((l) => /not found/.test(l)).join('\n')}`);
  const outside = out.split('\n').map((l) => /^\s*(\S+) => (\/\S+)/.exec(l)).filter((m) => m && !BASE_SYSTEM_LIBS.test(m[1]) && !m[2].startsWith(`${sttDir}/`));
  if (outside.length) fail(`${path.basename(file)} still loads ${outside.map((m) => m[2]).join(', ')} from the build host`);
}

// ── 5. smoke: a REAL transcription from the staged copy (not the build tree) ───────────────────────
const sample = path.join(SRC, 'samples', 'jfk.wav');
let smoke = { ran: false, reason: 'samples/jfk.wav absent' };
if (existsSync(sample)) {
  const started = Date.now();
  // LD_LIBRARY_PATH cleared: the staged copy must resolve its libraries through its own $ORIGIN rpath.
  const r = spawnSync(path.join(sttDir, 'whisper-cli'), ['-m', path.join(OUT, 'models', 'stt', 'ggml-base.bin'), '-f', sample, '-nt', '-np', '-l', 'en', '-t', String(Math.min(8, Number(jobs)))], { cwd: os.tmpdir(), encoding: 'utf8', env: { ...process.env, LD_LIBRARY_PATH: '' } });
  const log = String(r.stderr ?? '');
  const text = String(r.stdout ?? '').replace(/\s+/g, ' ').trim();
  const vulkanDevices = [...log.matchAll(/ggml_vulkan: \d+ = ([^|\n]+)/g)].map((m) => m[1].trim());
  const backend = /using (Vulkan\d*) backend/i.exec(log)?.[1] ?? 'CPU';
  smoke = { ran: true, ok: r.status === 0 && /ask not what your country/i.test(text), ms: Date.now() - started, backend, vulkanDevices, transcript: text.slice(0, 200) };
  if (!smoke.ok) fail(`staged whisper-cli did not transcribe samples/jfk.wav (exit ${r.status}):\n${(log + text).slice(-1500)}`);
  console.log(`smoke: "${text.slice(0, 80)}" in ${smoke.ms} ms on ${backend}${vulkanDevices.length ? ` (Vulkan devices: ${vulkanDevices.join('; ')})` : ''}`);
}

const manifest = {
  schema: 'solomon.voice-runtime.v1',
  platform: 'linux',
  arch: process.arch,
  builtAt: new Date().toISOString(),
  stt: {
    engine: 'whisper.cpp',
    upstream: { repo: WHISPER_PIN.repo, tag: WHISPER_PIN.tag, sha: WHISPER_PIN.sha },
    executable: 'stt/whisper-cli',
    residentExecutable: 'stt/whisper-server',
    model: 'models/stt/ggml-base.bin',
    vadModel: 'models/vad/ggml-silero-v5.1.2.bin',
    backends,
    vulkan,
    cpuVariants: allCpuVariants ? 'all x86-64 levels (runtime-selected)' : 'x86-64-v3 (AVX2) only',
    elf: arch,
    license: 'MIT (whisper.cpp / ggml)',
  },
  wake: null,
  tts: null,
  notBuiltOnLinux: ['wake spotter (sherpa-onnx PyInstaller exe)', 'speaker-id', 'Kokoro onnx TTS bundle', 'FluidAudio/Parakeet', 'Kokoro ANE server', 'macOS system voice'],
  smoke,
};
writeFileSync(path.join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);
writeVoiceRuntimeChecksums(OUT);
console.log(`linux voice runtime staged at ${path.relative(ROOT, OUT)}: whisper.cpp ${WHISPER_PIN.tag} (${backends.length} backend modules${vulkan ? ', Vulkan' : ', CPU only'})`);
