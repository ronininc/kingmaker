// `solomon-server` — run the Solomon runtime with NO Electron window (Linux home base under systemd).
//
// The desktop shell (desktop/main.mjs) is the reference: it bootstraps <userData>/runtime (.env, data/,
// keys/), then spawns the bundled server (solomon-runtime/server/index.mjs) under its own binary with
// ELECTRON_RUN_AS_NODE=1. This launcher does exactly that much and nothing that needs a window:
//
//   packaged  ELECTRON_RUN_AS_NODE=1 /opt/Solomon/solomon /opt/Solomon/resources/app.asar/desktop/headless-server.mjs
//             (resources/linux/solomon-server is that line; the systemd units call it)
//   checkout  node desktop/headless-server.mjs      (after npm run build:all; serves desktop/build/runtime)
//
// It runs the same server bundle the desktop app ships, so a headless box and the Mac daily driver run
// the same code. What lives only in the Electron main process (the live microphone voice loop, tray,
// windows, the macOS permission panes, the Chrome connector host) is absent here and the server already
// reports it UNREPORTED rather than pretending it works.
//
// The non-window jobs main.mjs does at launch are done here too (Sol Ghost on macOS and the Linux service
// both rely on them): the same backend env (tests/ghost-package guards key parity with startBackend), one
// runtime per data folder (desktop/runtime-lock.mjs), and once the server listens, the sovereign services
// bootstrap (local SearXNG) and the Ollama supervisor (starts an installed `ollama serve` only when nothing
// listens; never pulls a model). SOLOMON_HEADLESS_SERVICES=0 skips those two.
//
// Permission checks are always on: the backend gets the two per-launch authority secrets the desktop mints
// (SOLOMON_DESKTOP_CONTROL_NONCE, SOLOMON_VOICE_ATTESTATION_KEY), so principal enforcement runs and a local
// program can only propose. Sol Ghost hands its own in (its console keeps the nonce in memory, never on
// disk); with none handed in (the Linux service) this launcher mints both, never logs them, keeps them out
// of every child but the backend, and leaves the nonce for the local owner in <runtimeHome>/owner-console.nonce
// (0600, this launch only, removed on exit) so a local owner CLI can act as the owner console.
//
// Exit codes: the server's own code when it exits; 78 (EX_CONFIG) for a bundle or config problem that a
// restart cannot fix, so systemd's RestartPreventExitStatus=78 stops a pointless restart loop.
//
//   --print-plan        print the resolved layout + env keys (no secrets) and exit
//   --wait-healthy [s]  poll /api/health until ok (default 240 s); for ExecStartPost

import { spawn, spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { constants as osConstants, homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';
import { desktopKnowledgeEnv } from './knowledge-provision.mjs';
import { ensureOllamaServing, managedToolEnv, managedToolsRoot, resolveTool as resolveManagedTool } from './managed-tools.mjs';
import { acquireRuntimeLock, holderSentence } from './runtime-lock.mjs';
import { createOllamaSupervisor } from './shell-controls.mjs';

export const EX_CONFIG = 78;
const DEFAULT_PORT = 3001;
const DEFAULT_SEARCH_PORT = 8890;

/** The per-launch authority secrets (server control-surface contracts ENV.desktopNonce / ENV.voiceAttestationKey). */
export const NONCE_KEY = 'SOLOMON_DESKTOP_CONTROL_NONCE';
export const VOICE_KEY = 'SOLOMON_VOICE_ATTESTATION_KEY';
const LAUNCH_SECRET_KEYS = [NONCE_KEY, VOICE_KEY];
/** Where a minted owner nonce waits for the local owner CLI, next to runtime.lock. */
export const OWNER_NONCE_FILE = 'owner-console.nonce';

/**
 * The launch secrets the backend runs with: the launcher's own when it handed them in (Sol Ghost), otherwise
 * two fresh 64-hex secrets. `mintedNonce` says whether this launcher made the nonce (and so owns its file). Pure.
 */
export function launchSecrets(env = process.env, mint = () => randomBytes(32).toString('hex')) {
  const given = (key) => String(env[key] ?? '').trim();
  const nonce = given(NONCE_KEY);
  const voiceKey = given(VOICE_KEY);
  return { env: { [NONCE_KEY]: nonce || mint(), [VOICE_KEY]: voiceKey || mint() }, mintedNonce: !nonce, mintedVoiceKey: !voiceKey };
}

/** A copy of `env` without the launch secrets: only the backend itself holds them, never its siblings. Pure. */
export function withoutLaunchSecrets(env) {
  const out = { ...env };
  for (const key of LAUNCH_SECRET_KEYS) delete out[key];
  return out;
}

/**
 * Leave a minted nonce for the local owner: <runtimeHome>/owner-console.nonce, 0600, created fresh (O_EXCL, so a
 * planted file or symlink is replaced, never written through). Returns { path, release }; release removes it only
 * while it still holds this launch's nonce.
 */
export function writeOwnerNonceFile(runtimeHome, nonce, fs = { open: openSync, write: writeSync, close: closeSync, unlink: unlinkSync, read: (p) => readFileSync(p, 'utf8'), chmod: chmodSync }) {
  const path = join(runtimeHome, OWNER_NONCE_FILE);
  try { fs.unlink(path); } catch { /* none yet */ }
  const fd = fs.open(path, 'wx', 0o600);
  try { fs.write(fd, `${nonce}\n`); } finally { fs.close(fd); }
  try { fs.chmod(path, 0o600); } catch { /* the create mode already holds under the usual umask */ }
  let released = false;
  return {
    path,
    release() {
      if (released) return;
      released = true;
      try { if (fs.read(path).trim() === nonce) fs.unlink(path); } catch { /* gone */ }
    },
  };
}

function validPort(value, fallback) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1024 && n <= 65535 ? n : fallback;
}

/** Where the runtime bundle and native resources are, from where this file sits. Pure. */
export function resolveLayout({ scriptPath = fileURLToPath(import.meta.url), env = process.env } = {}) {
  const asarMarker = `${sep}app.asar${sep}`;
  const at = scriptPath.indexOf(asarMarker);
  const packaged = at >= 0;
  const override = String(env.SOLOMON_RESOURCE_ROOT ?? '').trim();
  // Packaged: <resources>/app.asar/desktop/headless-server.mjs → <resources>. Checkout: <repo>/desktop/build.
  const resourceRoot = override
    ? resolve(override)
    : packaged ? scriptPath.slice(0, at) : join(dirname(dirname(scriptPath)), 'desktop', 'build');
  // A Kingmaker bundle names its runtime kingmaker-runtime; the desktop app (and an older Kingmaker) solomon-runtime.
  const runtimeBundleRoot = packaged || override
    ? ['kingmaker-runtime', 'solomon-runtime'].map((name) => join(resourceRoot, name)).find((dir) => existsSync(dir)) ?? join(resourceRoot, 'solomon-runtime')
    : join(resourceRoot, 'runtime');
  return {
    packaged,
    resourceRoot,
    runtimeBundleRoot,
    serverEntry: join(runtimeBundleRoot, 'server', 'index.mjs'),
    workerEntry: join(runtimeBundleRoot, 'server', 'worker.mjs'),
    frontendDist: join(runtimeBundleRoot, 'app', 'dist'),
    authorityBootstrapPath: join(runtimeBundleRoot, 'authority-bootstrap.json'),
    buildStampPath: join(runtimeBundleRoot, 'solomon-build.json'),
    runtimeManifestPath: join(runtimeBundleRoot, 'runtime-manifest.json'),
  };
}

/**
 * The runtime home (.env, data/, keys/). An explicit SOLOMON_HEADLESS_HOME wins; under a systemd system
 * unit with StateDirectory=solomon it is $STATE_DIRECTORY/runtime (/var/lib/solomon/runtime); otherwise it
 * is the desktop app's own profile (its Electron userData + /runtime: ~/Library/Application Support/
 * solomon-desktop on macOS, <XDG_CONFIG_HOME>/solomon-desktop on Linux), so one user can switch between the
 * window and headless mode on the same data — never both at once (runtime-lock.mjs). Pure.
 */
export function resolveRuntimeHome(env = process.env, home = homedir(), platform = process.platform) {
  const explicit = String(env.SOLOMON_HEADLESS_HOME ?? env.SOLOMON_DESKTOP_RUNTIME_HOME ?? '').trim();
  if (explicit) return resolve(explicit);
  const state = String(env.STATE_DIRECTORY ?? '').split(':')[0].trim();
  if (state) return join(state, 'runtime');
  if (platform === 'darwin') return join(home, 'Library', 'Application Support', 'solomon-desktop', 'runtime');
  const config = String(env.XDG_CONFIG_HOME ?? '').trim() || join(home, '.config');
  return join(config, 'solomon-desktop', 'runtime');
}

function readJson(path, fallback) {
  try { return existsSync(path) ? { ...fallback, ...JSON.parse(readFileSync(path, 'utf8')) } : fallback; } catch { return fallback; }
}

/** Edition + default surface, read from the bundle's runtime-manifest.json exactly as main.mjs does. */
export function resolveEditionAndSurface(layout, env = process.env) {
  const manifest = readJson(layout.runtimeManifestPath, { runtimeEdition: 'PAID_CORE', defaultRuntimeSurface: 'merchant' });
  const requested = String(env.SOLOMON_RUNTIME_EDITION ?? '').trim().toUpperCase();
  const fromManifest = String(manifest.runtimeEdition ?? '').trim().toUpperCase();
  // DEV_NONCOMMERCIAL (Kingmaker) has PAID_CORE's gating and default surface; only its label differs.
  const runtimeEdition = requested === 'FABRICATION_ONLY' || fromManifest === 'FABRICATION_ONLY' ? 'FABRICATION_ONLY'
    : requested === 'DEV_NONCOMMERCIAL' || fromManifest === 'DEV_NONCOMMERCIAL' ? 'DEV_NONCOMMERCIAL' : 'PAID_CORE';
  const surface = String(manifest.defaultRuntimeSurface ?? '').trim().toLowerCase();
  const runtimeSurface = surface === 'operator' || surface === 'root' ? surface : runtimeEdition === 'FABRICATION_ONLY' ? 'operator' : 'merchant';
  return { runtimeEdition, runtimeSurface };
}

/** Same rule as main.mjs ownerEmailProblem: null when fine or unset. */
export function ownerEmailProblem(env = process.env) {
  const configured = String(env.SOLOMON_PRIMARY_OWNER_EMAIL ?? '').trim().toLowerCase();
  if (!configured) return null;
  if (configured.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configured)) return 'invalid';
  if (/[#"'`\\]/.test(configured) || /[\u0000-\u001f\u007f]/.test(configured)) return 'unstorable';
  return null;
}

/**
 * First-start runtime .env. Kept key-for-key identical to defaultRuntimeEnv() in desktop/main.mjs
 * (tests/linux-headless-server guards that), so a headless install and a desktop install start from the
 * same settings. Never rewritten once it exists. Pure.
 */
export function defaultRuntimeEnv({ env = process.env, port = DEFAULT_PORT, searchPort = DEFAULT_SEARCH_PORT, runtimeEdition = 'PAID_CORE', runtimeSurface = 'merchant' } = {}) {
  const ownerEmail = ownerEmailProblem(env) ? '' : String(env.SOLOMON_PRIMARY_OWNER_EMAIL ?? '').trim().toLowerCase();
  return [
    '# Solomon packaged runtime environment',
    'OPERATOR_API_KEY=',
    'SOLOMON_MODE=local',
    'SOLOMON_EXECUTION_MODE=standard',
    `SOLOMON_RUNTIME_EDITION=${runtimeEdition}`,
    `SOLOMON_RUNTIME_SURFACE=${runtimeSurface}`,
    `SOLOMON_PRIMARY_OWNER_EMAIL=${ownerEmail}`,
    `PORT=${port}`,
    'SOLOMON_PROVIDER=local',
    'SOLOMON_PROVIDERS=local',
    'SOLOMON_CONNECTORS=[{"id":"local-core","type":"local","label":"Solomon Core","enabled":true,"order":0,"model":"solomon-core-v1","auth":{},"config":{}}]',
    'ANTHROPIC_API_KEY=',
    'ANTHROPIC_MODEL=',
    'ANTHROPIC_BASE_URL=',
    'OPENAI_API_KEY=',
    'OPENAI_MODEL=',
    'OPENAI_BASE_URL=',
    'SOLOMON_WEB_SEARCH_ENABLED=true',
    'SOLOMON_INTERNET_ACCESS=1',
    `SOLOMON_SEARXNG_PORT=${searchPort}`,
    'SEARCH_API_PROVIDER=tavily',
    'SEARCH_API_KEY=',
    `CORS_ORIGINS=http://127.0.0.1:${port},http://localhost:${port}`,
    '',
  ].join('\n');
}

/** Create the runtime home the way main.mjs ensureRuntimeBootstrap does (0600 secrets, never overwrite). */
export function ensureRuntimeBootstrap({ runtimeHome, env = process.env, port, searchPort, runtimeEdition, runtimeSurface }) {
  const dataDir = join(runtimeHome, 'data');
  const keysDir = join(dataDir, 'keys');
  const envPath = join(runtimeHome, '.env');
  mkdirSync(keysDir, { recursive: true, mode: 0o700 });
  if (!existsSync(envPath)) {
    if (ownerEmailProblem(env) === 'unstorable') {
      throw Object.assign(new Error('SOLOMON_PRIMARY_OWNER_EMAIL contains a character the runtime .env cannot store (# or a quote, backtick or backslash). Set a plain address, or unset it to use owner@solomon.local.'), { exitCode: EX_CONFIG });
    }
    writeFileSync(envPath, defaultRuntimeEnv({ env, port, searchPort, runtimeEdition, runtimeSurface }), { encoding: 'utf8', mode: 0o600 });
  }
  try { chmodSync(envPath, 0o600); } catch { /* not ours */ }
  for (const name of ['runtime-seal.key', 'worker-enrollment.token']) {
    const path = join(keysDir, name);
    if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { encoding: 'utf8', mode: 0o600 });
  }
  const workerEnrollmentToken = readFileSync(join(keysDir, 'worker-enrollment.token'), 'utf8').trim();
  if (!workerEnrollmentToken) throw Object.assign(new Error('Local worker enrollment token is empty.'), { exitCode: EX_CONFIG });
  return { runtimeHome, dataDir, keysDir, envPath, workerEnrollmentToken };
}

function envFileValues(envPath) {
  try { return parseEnv(readFileSync(envPath, 'utf8')); } catch { return {}; }
}

function venvBin(root, name) {
  return join(root, 'bin', name);
}

/**
 * Natively staged voice pieces the server-side voice lane can use headless (whisper.cpp STT). Only paths
 * that exist are exported; the server reports a missing piece NOT_INSTALLED instead of failing.
 */
export function stagedVoiceEnv(resourceRoot, exists = existsSync) {
  const voice = join(resourceRoot, 'voice-runtime');
  const out = {};
  const stt = join(voice, 'stt', 'whisper-cli');
  // The multilingual base model is what solomon-build-voice-runtime*.mjs stage; tiny.en is the fallback.
  const sttModel = ['ggml-base.bin', 'ggml-base.en.bin', 'ggml-tiny.en.bin'].map((name) => join(voice, 'models', 'stt', name)).find(exists);
  const vad = join(voice, 'models', 'vad', 'ggml-silero-v5.1.2.bin');
  if (exists(stt)) out.SOLOMON_WHISPERCPP_BIN = stt;
  if (sttModel) out.SOLOMON_WHISPERCPP_MODEL = sttModel;
  if (exists(vad)) out.SOLOMON_VAD_MODEL = vad;
  // The Kokoro reply-voice entry ships in resources/linux/voice; its venv is set up by setup-voice.sh, which
  // writes SOLOMON_KOKORO_PYTHON into the service env (the server reports Kokoro unavailable until then).
  const kokoroEntry = join(resourceRoot, 'linux', 'voice', 'kokoro_tts.py');
  if (exists(kokoroEntry)) out.SOLOMON_KOKORO_ENTRY = kokoroEntry;
  return out;
}

// main.mjs GOVERNED_NODE_FLOOR: generated programs and node packs need a current Node (node:sqlite).
const GOVERNED_NODE_FLOOR = [22, 13, 0];

export function nodeVersionMeetsFloor(version, floor = GOVERNED_NODE_FLOOR) {
  const parts = String(version ?? '').trim().replace(/^v/, '').split('.').map((part) => Number.parseInt(part, 10));
  if (parts.length < 3 || parts.some((part) => !Number.isInteger(part))) return false;
  for (let i = 0; i < 3; i += 1) {
    if (parts[i] > floor[i]) return true;
    if (parts[i] < floor[i]) return false;
  }
  return true;
}

function probeNodeVersion(bin) {
  try {
    const out = spawnSync(bin, ['-p', 'process.versions.node'], { encoding: 'utf8', timeout: 3000, env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } });
    return out.status === 0 ? String(out.stdout || '').trim() : null;
  } catch { return null; }
}

/** main.mjs resolveGovernedNodeExecutable: the operator's own Node ≥ 22.13 first, the bundled runtime last. */
export function governedNodeExecutable({ env = process.env, platform = process.platform, execPath = process.execPath, exists = existsSync, probe = probeNodeVersion } = {}) {
  const candidates = [env.SOLOMON_NODE_EXECUTABLE, ...(platform === 'win32' ? [] : ['/opt/homebrew/bin/node', '/usr/local/bin/node'])]
    .filter((candidate, index, all) => candidate && all.indexOf(candidate) === index && exists(candidate));
  for (const candidate of candidates) {
    if (candidate === execPath) break;
    if (nodeVersionMeetsFloor(probe(candidate))) return candidate;
  }
  return execPath;
}

/** main.mjs chromeHeadlessShellPlatformDir. Pure. */
export function chromeHeadlessShellPlatformDir(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return arch === 'arm64' ? 'chrome-headless-shell-mac-arm64' : 'chrome-headless-shell-mac-x64';
  if (platform === 'win32') return 'chrome-headless-shell-win64';
  return arch === 'arm64' ? 'chrome-headless-shell-linux-arm64' : 'chrome-headless-shell-linux64';
}

/** The newest managed chrome-headless-shell under a Playwright root, or '' (evidence screenshots). */
export function managedHeadlessShell(playwrightRoot, { platform = process.platform, arch = process.arch, exists = existsSync, listDir = readdirSync } = {}) {
  let dir = null;
  try { dir = exists(playwrightRoot) ? listDir(playwrightRoot).filter((name) => String(name).startsWith('chromium_headless_shell-')).sort().at(-1) : null; } catch { dir = null; }
  if (!dir) return '';
  const binary = join(playwrightRoot, dir, chromeHeadlessShellPlatformDir(platform, arch), platform === 'win32' ? 'chrome-headless-shell.exe' : 'chrome-headless-shell');
  return exists(binary) ? binary : '';
}

/** Homebrew first on macOS (a Finder/launchd start has a bare PATH: no ghost, ollama, blender, godot). Pure. */
export function backendPath(env = process.env, platform = process.platform) {
  if (platform === 'win32') return env.PATH;
  return [...new Set(['/opt/homebrew/bin', '/usr/local/bin', ...String(env.PATH || '').split(':').filter(Boolean)])].join(':');
}

/**
 * The window-independent keys main.mjs startBackend() hands its backend that the Linux-first launcher did
 * not: the operator's Node, ghost-os, the system TTS, the wake model dir, the evidence-screenshot browser,
 * and the current governed defaults. Same values, same "operator env wins" rule (the caller merges env on
 * top). tests/ghost-package checks every non-window startBackend key is here or in buildBackendEnv.
 */
export function desktopParityEnv({ env = process.env, resourceRoot, playwrightRoot, platform = process.platform, arch = process.arch, exists = existsSync, listDir = readdirSync, execPath = process.execPath, probeNode = probeNodeVersion }) {
  const ghost = ['/opt/homebrew/bin/ghost', '/usr/local/bin/ghost'].find((p) => exists(p));
  const voice = join(resourceRoot, 'voice-runtime');
  let wakeModel = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';
  try { wakeModel = JSON.parse(readFileSync(join(voice, 'manifest.json'), 'utf8')).model || wakeModel; } catch { /* default name */ }
  const wakeModelDir = join(voice, 'models', wakeModel);
  return {
    SOLOMON_NODE_EXECUTABLE: governedNodeExecutable({ env, platform, execPath, exists, probe: probeNode }),
    SOLOMON_GHOST_MCP_CMD: ghost ? JSON.stringify([ghost, 'mcp']) : '',
    SOLOMON_SYSTEM_TTS_EXECUTABLE: join(voice, 'tts', 'solomon-system-tts'),
    SOLOMON_WAKE_MODEL_DIR: exists(wakeModelDir) ? wakeModelDir : '',
    SOLOMON_EVIDENCE_SCREENSHOT_BROWSER: managedHeadlessShell(playwrightRoot, { platform, arch, exists, listDir }),
    SOLOMON_APPROVED_OUTBOUND_CHANNELS: 'search,external-llm,rest,crm,github-capability-search,osv-advisories,openssf-scorecard,feature-watch',
    SOLOMON_CAPABILITY_SEARCH_GITHUB_AUTH: 'auto',
    SOLOMON_DIMOS_UPSTREAM_SHA: '29f35555284bfb0b45567fce6680efd249bb0e19',
  };
}

/**
 * The backend env: the subset of main.mjs startBackend()'s env that does not depend on a window, plus the
 * operator's own overrides (anything already in the environment wins, as on the desktop). Pure except for
 * the managed-tool and knowledge resolvers, which only read the filesystem.
 */
export function buildBackendEnv({ env = process.env, layout, bootstrap, port, searchPort, runtimeEdition, runtimeSurface, exists = existsSync, platform = process.platform, parity = desktopParityEnv }) {
  const { resourceRoot, runtimeBundleRoot } = layout;
  const libraryEnv = desktopKnowledgeEnv({ env, dataDir: bootstrap.dataDir, envPath: bootstrap.envPath });
  const machineRuntimes = String(env.SOLOMON_MANAGED_RUNTIME_ROOT ?? '').trim()
    || join(String(env.XDG_CONFIG_HOME ?? '').trim() || join(env.HOME || homedir(), '.config'), 'solomon-desktop', 'runtimes');
  const playwrightRoot = String(env.PLAYWRIGHT_BROWSERS_PATH ?? '').trim()
    || (exists(join(resourceRoot, 'playwright-browsers')) ? join(resourceRoot, 'playwright-browsers') : join(machineRuntimes, 'playwright-browsers'));
  const guardrailsBin = join(resourceRoot, 'guardrails-runtime', 'solomon-guardrails');
  const guardrails = exists(guardrailsBin)
    ? { SOLOMON_GUARDRAILS_BIN: guardrailsBin, SOLOMON_GUARDRAILS_RUNTIME: join(resourceRoot, 'guardrails-runtime'), SOLOMON_GUARDRAILS_CONFIG: join(resourceRoot, 'guardrails-config'), SOLOMON_GUARDRAILS_PACKAGED: layout.packaged ? '1' : '0' }
    : { SOLOMON_GUARDRAILS_PACKAGED: layout.packaged ? '1' : '0' };
  let toolEnv = {};
  try { toolEnv = managedToolEnv({ env }); } catch { toolEnv = {}; }
  const defaults = {
    ...toolEnv,
    ...stagedVoiceEnv(resourceRoot, exists),
    ...guardrails,
    ...libraryEnv,
    ...parity({ env, resourceRoot, playwrightRoot, platform, exists }),
    // Same governed defaults the desktop shell hands its backend (see main.mjs startBackend for the why).
    SOLOMON_NATIVE_DIRECT_ACQUISITION: '1',
    SOLOMON_ALLOW_EXTERNAL_NETWORK: '1',
    SOLOMON_LOCAL_CODING_MODEL: 'qwen2.5-coder:1.5b',
    // 8 GB defaults. A bigger host raises these in its env file (/etc/solomon/solomon.env), not in code.
    OLLAMA_MAX_LOADED_MODELS: '1',
    OLLAMA_NUM_PARALLEL: '1',
    // No Electron renderer runs headless, so the RAM budget does not reserve one (heavy-job-admission.ts).
    SOLOMON_BUDGET_ELECTRON_MB: '0',
    SOLOMON_GOOSE_CLI: join(resourceRoot, 'agent-runtime', 'goose'),
    SOLOMON_KNOWLEDGE_PYTHON: venvBin(join(resourceRoot, 'knowledge-runtime', 'venv'), 'python'),
    SOLOMON_DOCLING_CLI: venvBin(join(resourceRoot, 'knowledge-runtime', 'venv'), 'docling'),
    SOLOMON_DOCLING_ARTIFACTS: join(resourceRoot, 'knowledge-runtime', 'models', 'docling'),
    SOLOMON_MEDIAPIPE_MODEL: join(resourceRoot, 'knowledge-runtime', 'models', 'holistic_landmarker.task'),
    SOLOMON_MEDIAPIPE_WORKER: join(runtimeBundleRoot, 'server', 'mediapipe_task_context.py'),
    SOLOMON_RIVER_WORKER: join(runtimeBundleRoot, 'server', 'river_routing_worker.py'),
    SOLOMON_DIMOS_CLI: venvBin(join(machineRuntimes, 'dimos-venv'), 'dimos'),
    SOLOMON_DIMOS_PYTHON: venvBin(join(machineRuntimes, 'dimos-venv'), 'python'),
    SOLOMON_DIMOS_MCP_SCRIPT: join(runtimeBundleRoot, 'server', 'dimos_mcp_server.py'),
    SOLOMON_DIMOS_SKILLS_SCRIPT: join(runtimeBundleRoot, 'server', 'dimos_skills.py'),
    SOLOMON_OPEN3D_PYTHON: venvBin(join(machineRuntimes, 'dimos-venv'), 'python'),
    SOLOMON_OPEN3D_WORKER: join(runtimeBundleRoot, 'server', 'open3d_spatial_worker.py'),
    // The operator's own wake phrase, read fresh by the server (assistant-identity.ts): the desktop keeps it
    // in <userData>/wake-word.txt, and the runtime home is <userData>/runtime.
    SOLOMON_WAKE_WORD_PATH: join(dirname(bootstrap.runtimeHome), 'wake-word.txt'),
    SOLOMON_KNOWLEDGE_FOUNDATION_ROOT: join(runtimeBundleRoot, 'knowledge-foundation'),
    SOLOMON_KNOWLEDGE_FIELDS: libraryEnv.SOLOMON_KNOWLEDGE_FIELDS ?? join(runtimeBundleRoot, 'contracts', 'knowledge-fields.json'),
    PLAYWRIGHT_BROWSERS_PATH: playwrightRoot,
  };
  const merged = { ...defaults };
  for (const [key, value] of Object.entries(env)) if (value !== undefined) merged[key] = value;
  return {
    ...merged,
    PATH: backendPath(merged, platform),
    // Fixed by the launcher (the operator sets the port with SOLOMON_PORT, not PORT, so a stray PORT in a
    // login shell cannot move the runtime).
    ELECTRON_RUN_AS_NODE: '1',
    DOTENV_CONFIG_PATH: bootstrap.envPath,
    SOLOMON_ENV_PATH: bootstrap.envPath,
    PORT: String(port),
    SOLOMON_SEARXNG_PORT: String(searchPort),
    SOLOMON_PACKAGED_RUNTIME: '1',
    SOLOMON_HEADLESS: '1',
    SOLOMON_RUNTIME_EDITION: runtimeEdition,
    SOLOMON_RUNTIME_SURFACE: runtimeSurface,
    SOLOMON_RUNTIME_ROOT: bootstrap.runtimeHome,
    SOLOMON_FRONTEND_DIST: '',   // headless: no web interface (the server serves none while SOLOMON_HEADLESS=1)
    SOLOMON_AUTHORITY_BOOTSTRAP_PATH: layout.authorityBootstrapPath,
    SOLOMON_BUILD_STAMP_PATH: layout.buildStampPath,
    SOLOMON_RESOURCE_ROOT: resourceRoot,
    SOLOMON_WORKER_ENROLLMENT_TOKEN: bootstrap.workerEnrollmentToken,
  };
}

/** The worker env, mirroring main.mjs startLocalWorker (whose worker never sees the launch secrets either). */
export function buildWorkerEnv({ backendEnv, layout, bootstrap, port, workerPort }) {
  const r = layout.runtimeBundleRoot;
  const state = join(bootstrap.dataDir, 'worker-node');
  return {
    ...withoutLaunchSecrets(backendEnv),
    SOLOMON_WORKER_ROOT: r,
    SOLOMON_WORKER_STATE_ROOT: state,
    // Without this the worker keeps its artifact store inside the runtime bundle (read-only under /opt).
    SOLOMON_WORKER_ARTIFACT_STORE_ROOT: backendEnv.SOLOMON_WORKER_ARTIFACT_STORE_ROOT || join(state, 'artifact-store'),
    SOLOMON_WORKER_PORT: String(workerPort),
    SOLOMON_WORKER_BIND: '127.0.0.1',
    SOLOMON_WORKER_ENDPOINT: `http://127.0.0.1:${workerPort}`,
    SOLOMON_COORDINATOR_URL: `http://127.0.0.1:${port}`,
    SOLOMON_BLENDER_TITAN_WORKER: join(r, 'server', 'blender_titan_worker.py'),
    SOLOMON_BLENDER_AUTHORED_RUNNER: join(r, 'server', 'blender_authored_runner.py'),
    SOLOMON_LTX_VIDEO_ROOT: join(r, 'engines', 'ltx-video'),
    SOLOMON_LTX_WORKER: join(r, 'server', 'ltx_video_worker.py'),
    SOLOMON_COMFY_ROOT: join(r, 'engines', 'comfyui'),
    SOLOMON_COMFY_LTX_WORKER: join(r, 'server', 'comfy_ltx_worker.py'),
    SOLOMON_WAN_ROOT: join(r, 'engines', 'wan2.1'),
    SOLOMON_WAN_WORKER: join(r, 'server', 'wan_vace_worker.py'),
    SOLOMON_VIDEO_MODEL_ACQUIRER: join(r, 'server', 'acquire_video_model.py'),
    SOLOMON_LTX_PYTHON: backendEnv.SOLOMON_LTX_PYTHON || venvBin(join(state, 'runtimes', 'ltx-video-venv'), 'python'),
    SOLOMON_COMFY_PYTHON: backendEnv.SOLOMON_COMFY_PYTHON || venvBin(join(state, 'runtimes', 'comfyui-venv'), 'python'),
    SOLOMON_WAN_PYTHON: backendEnv.SOLOMON_WAN_PYTHON || venvBin(join(state, 'runtimes', 'wan-vace-venv'), 'python'),
  };
}

/** Everything the launcher needs, resolved once. Throws {exitCode: 78} for a missing bundle piece. */
export function planHeadlessLaunch({ env = process.env, scriptPath, home = homedir(), mintSecret } = {}) {
  const layout = resolveLayout({ scriptPath, env });
  // No 'frontend dist': headless serves no web interface, and the Kingmaker bundle carries none.
  for (const [label, path] of [['server entry', layout.serverEntry], ['authority bootstrap', layout.authorityBootstrapPath], ['build stamp', layout.buildStampPath]]) {
    if (!existsSync(path)) {
      const hint = layout.packaged ? 'reinstall the Solomon package' : 'run npm run build:all first';
      throw Object.assign(new Error(`Solomon runtime ${label} is missing: ${path} (${hint}).`), { exitCode: EX_CONFIG });
    }
  }
  const runtimeHome = resolveRuntimeHome(env, home);
  const fileValues = envFileValues(join(runtimeHome, '.env'));
  const port = validPort(env.SOLOMON_PORT || env.SOLOMON_DESKTOP_PORT || fileValues.PORT, DEFAULT_PORT);
  const searchPort = validPort(env.SOLOMON_SEARXNG_PORT || fileValues.SOLOMON_SEARXNG_PORT, DEFAULT_SEARCH_PORT);
  const { runtimeEdition, runtimeSurface } = resolveEditionAndSurface(layout, env);
  const bootstrap = ensureRuntimeBootstrap({ runtimeHome, env, port, searchPort, runtimeEdition, runtimeSurface });
  // Principal enforcement is never off headless: the launcher's secrets, or this launch's own.
  const secrets = launchSecrets(env, mintSecret);
  const backendEnv = { ...buildBackendEnv({ env, layout, bootstrap, port, searchPort, runtimeEdition, runtimeSurface }), ...secrets.env };
  const workerEnabled = String(env.SOLOMON_ENABLE_LOCAL_WORKER ?? '').trim() === '1';
  const workerPort = validPort(env.SOLOMON_WORKER_PORT, 3901);
  return {
    layout,
    bootstrap,
    port,
    searchPort,
    runtimeEdition,
    runtimeSurface,
    backendEnv,
    ownerNonceMinted: secrets.mintedNonce,
    worker: workerEnabled ? { entry: layout.workerEntry, env: buildWorkerEnv({ backendEnv, layout, bootstrap, port, workerPort }), port: workerPort } : null,
    serverArgs: ['--experimental-sqlite', '--disable-warning=DEP0040', `--env-file=${bootstrap.envPath}`, layout.serverEntry],
  };
}

const SECRET_KEY = /KEY|TOKEN|SECRET|PASSWORD|NONCE/i;

function printPlan(plan) {
  const keys = Object.keys(plan.backendEnv).filter((k) => k.startsWith('SOLOMON_') || k.startsWith('OLLAMA_') || k === 'PORT' || k === 'PLAYWRIGHT_BROWSERS_PATH').sort();
  console.log(JSON.stringify({
    layout: plan.layout,
    runtimeHome: plan.bootstrap.runtimeHome,
    envPath: plan.bootstrap.envPath,
    port: plan.port,
    runtimeEdition: plan.runtimeEdition,
    runtimeSurface: plan.runtimeSurface,
    worker: plan.worker ? { entry: plan.worker.entry, port: plan.worker.port } : 'off (SOLOMON_ENABLE_LOCAL_WORKER=1 turns it on)',
    env: Object.fromEntries(keys.map((k) => [k, SECRET_KEY.test(k) ? '<set>' : plan.backendEnv[k]])),
  }, null, 2));
}

export async function waitHealthy({ port, timeoutSec = 240, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const deadline = Date.now() + timeoutSec * 1000;
  let last = 'no answer yet';
  while (Date.now() < deadline) {
    try {
      const res = await fetchImpl(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(5000) });
      const body = await res.json().catch(() => ({}));
      if (res.ok && body?.ok === true) return { ok: true };
      last = `HTTP ${res.status}`;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await sleep(2000);
  }
  return { ok: false, reason: `no healthy answer on 127.0.0.1:${port}/api/health within ${timeoutSec}s (last: ${last})` };
}

function log(event, detail = {}) {
  console.log(`[solomon-server] ${JSON.stringify({ event, ...detail })}`);
}

// The server's own "listening" log line: the event that starts the post-boot jobs (never a health poll).
export const SERVER_READY_LINE = /Solomon runtime listening on/;

/**
 * The jobs main.mjs runs once the shell is live, minus the window: the sovereign services bootstrap (local
 * SearXNG, Docker or the native venv; installs nothing) and the local reasoner (a MANAGED Ollama from the
 * first-run tools dir is served first, then the supervisor starts an installed `ollama serve` only when
 * nothing listens; never pulls a model). Both are fire-and-forget: a down service degrades its lane, never
 * the runtime. Returns { stop } for shutdown (only the Ollama this launcher started is stopped).
 */
export function startPostBootServices({ plan, env = process.env, spawnImpl = spawn, exists = existsSync, logImpl = log, supervisorFactory = createOllamaSupervisor, ensureServing = ensureOllamaServing }) {
  if (String(env.SOLOMON_HEADLESS_SERVICES ?? '').trim() === '0') {
    logImpl('post_boot_services_skipped', { reason: 'SOLOMON_HEADLESS_SERVICES=0' });
    return { stop() {} };
  }
  const script = join(plan.layout.runtimeBundleRoot, 'scripts', 'solomon-bootstrap-sovereign-services.mjs');
  // Only the backend holds the launch secrets: SearXNG's bootstrap and Ollama never see them.
  const serviceEnv = withoutLaunchSecrets(plan.backendEnv);
  if (!exists(script)) {
    logImpl('sovereign_bootstrap_missing', { script });
  } else {
    try {
      const child = spawnImpl(process.execPath, [script, '--start'], {
        env: { ...serviceEnv, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let output = '';
      const collect = (chunk) => { output = `${output}${String(chunk)}`.slice(-4000); };
      child.stdout?.on('data', collect);
      child.stderr?.on('data', collect);
      child.once('close', (code) => logImpl('sovereign_bootstrap_complete', { code, output: output.trim().slice(-600) }));
      child.once('error', (error) => logImpl('sovereign_bootstrap_failed', { message: error.message }));
    } catch (error) {
      logImpl('sovereign_bootstrap_failed', { message: error instanceof Error ? error.message : String(error) });
    }
  }
  const supervisor = supervisorFactory({ spawn: spawnImpl, existsSync: exists, env: serviceEnv, log: (_tag, data) => logImpl('ollama', data) });
  let managedChild = null;
  void (async () => {
    try {
      const managed = resolveManagedTool('ollama', { root: managedToolsRoot(serviceEnv) });
      if (managed.source === 'managed') {
        const up = await ensureServing({ binary: managed.path, env: serviceEnv });
        if (up.child) managedChild = up.child;
        logImpl('ollama_managed', { ok: up.ok, source: up.source ?? null, reason: up.reason ?? null });
      }
    } catch { /* optional */ }
    const st = await supervisor.ensure();
    logImpl('ollama_ensure', { state: st.state, managed: st.managed, reason: st.reason });
  })().catch(() => { /* the lane reports itself */ });
  return {
    stop() {
      try { supervisor.stop(); } catch { /* */ }
      try { managedChild?.kill('SIGTERM'); } catch { /* gone */ }
    },
  };
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  if (argv[0] === '--wait-healthy') {
    const runtimeHome = resolveRuntimeHome(env);
    const port = validPort(env.SOLOMON_PORT || env.SOLOMON_DESKTOP_PORT || envFileValues(join(runtimeHome, '.env')).PORT, DEFAULT_PORT);
    const result = await waitHealthy({ port, timeoutSec: Number(argv[1]) > 0 ? Number(argv[1]) : 240 });
    if (result.ok) { log('healthy', { port }); return 0; }
    console.error(`[solomon-server] ${result.reason}`);
    return 1;
  }

  let plan;
  try {
    plan = planHeadlessLaunch({ env });
  } catch (error) {
    console.error(`[solomon-server] FAIL_CLOSED: ${error instanceof Error ? error.message : String(error)}`);
    return error?.exitCode ?? 1;
  }
  if (argv.includes('--print-plan')) { printPlan(plan); return 0; }

  // One runtime per data folder: refuse while the window app or another headless launcher runs on it.
  const lock = acquireRuntimeLock({ runtimeHome: plan.bootstrap.runtimeHome, launcher: String(env.SOLOMON_HEADLESS_LAUNCHER || 'solomon-server'), port: plan.port });
  if (!lock.ok) {
    console.error(`[solomon-server] FAIL_CLOSED: ${holderSentence(lock.holder, plan.bootstrap.runtimeHome)}`);
    return EX_CONFIG;
  }
  process.once('exit', () => lock.release());

  // A nonce this launch minted goes to the local owner, and only there (a handed-in one stays with its launcher).
  let ownerNonce = null;
  if (plan.ownerNonceMinted) {
    try {
      ownerNonce = writeOwnerNonceFile(plan.bootstrap.runtimeHome, plan.backendEnv[NONCE_KEY]);
      process.once('exit', () => ownerNonce?.release());
    } catch (error) {
      console.error(`[solomon-server] FAIL_CLOSED: could not leave the owner console secret in ${plan.bootstrap.runtimeHome} (${error?.code ?? 'error'}).`);
      lock.release();
      return EX_CONFIG;
    }
  }

  log('starting', { port: plan.port, runtimeHome: plan.bootstrap.runtimeHome, packaged: plan.layout.packaged, worker: Boolean(plan.worker), ownerConsole: ownerNonce ? ownerNonce.path : 'held by the launcher' });
  const children = new Set();
  let stopping = false;
  let services = null;
  const onReady = () => {
    if (services || stopping) return;
    log('backend_ready', { port: plan.port });
    services = startPostBootServices({ plan, env });
  };
  const run = (label, args, childEnv) => {
    const child = spawn(process.execPath, args, { cwd: plan.bootstrap.runtimeHome, env: childEnv, stdio: ['ignore', 'pipe', 'pipe'] });
    // Tee the child's output unchanged (journald / Sol Ghost's log read it); the backend's own "listening"
    // line is the readiness event.
    let tail = '';
    const tee = (sink) => (chunk) => {
      sink.write(chunk);
      if (label !== 'backend' || services) return;
      tail = (tail + chunk.toString('utf8')).slice(-4096);
      if (SERVER_READY_LINE.test(tail)) onReady();
    };
    child.stdout.on('data', tee(process.stdout));
    child.stderr.on('data', tee(process.stderr));
    children.add(child);
    log(`${label}_spawned`, { pid: child.pid });
    return new Promise((resolveExit) => {
      child.once('error', (error) => { log(`${label}_spawn_failed`, { message: error.message }); resolveExit({ label, code: 1 }); });
      child.once('exit', (code, signal) => { children.delete(child); resolveExit({ label, code: code ?? 128 + (osConstants.signals[signal] ?? 0), signal }); });
    });
  };
  const stop = (signal) => {
    if (stopping) return;
    stopping = true;
    log('stopping', { signal });
    services?.stop();
    for (const child of children) { try { child.kill('SIGTERM'); } catch { /* gone */ } }
    // The desktop gives the backend 4 s; a server mid-write gets 20 s before it is killed.
    setTimeout(() => { for (const child of children) { try { child.kill('SIGKILL'); } catch { /* gone */ } } }, 20_000).unref();
  };
  process.on('SIGTERM', () => stop('SIGTERM'));
  process.on('SIGINT', () => stop('SIGINT'));

  const exits = [run('backend', plan.serverArgs, plan.backendEnv)];
  if (plan.worker) {
    if (existsSync(plan.worker.entry)) exits.push(run('worker', ['--disable-warning=DEP0040', plan.worker.entry], plan.worker.env));
    else log('worker_unavailable', { reason: `worker entry missing: ${plan.worker.entry}` });
  }
  // One process down means the unit is down: stop the rest and exit non-zero so systemd restarts it.
  const first = await Promise.race(exits);
  const requested = stopping;
  log('child_exited', { ...first, requested });
  stop('child_exit');
  await Promise.allSettled(exits);
  ownerNonce?.release();
  lock.release();
  if (requested) return 0;
  return first.code === 0 ? 1 : first.code;
}

function invokedDirectly() {
  if (!process.argv[1]) return false;
  try { return resolve(fileURLToPath(import.meta.url)) === resolve(process.argv[1]); } catch { return false; }
}

if (invokedDirectly()) {
  main().then((code) => process.exit(code), (error) => { console.error(error); process.exit(1); });
}
