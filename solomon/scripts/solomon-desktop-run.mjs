/**
 * solomon-desktop-run.mjs  (npm run desktop:run)
 *
 * Launch the Electron shell behind a preflight, so the operator never boots into a
 * half-wired stack.
 *
 * Preflight rows:
 *   1. runtime-bundle  HARD  — desktop/build/runtime (built by `npm run build:all`) holds every
 *                              file main.mjs refuses to start without: server/index.mjs,
 *                              server/worker.mjs, app/dist, authority-bootstrap.json and
 *                              solomon-build.json. A half-written bundle FAILS here instead of
 *                              passing and crashing in Electron.
 *   2. voice-runtime   SOFT  — prefer the staged self-contained bundle at
 *                              desktop/build/voice-runtime (what main.mjs.wakeSidecarPaths() uses
 *                              in dev). When it is absent we WIRE the dev-fallback wake/STT/VAD env
 *                              vars that the final `return` branch of wakeSidecarPaths() reads,
 *                              resolved from the provisioning layout (contract C2):
 *                              ${SOLOMON_UPSTREAM_ROOT:-.solomon-upstreams}/{venv-wake,whisper.cpp,models}
 *                              and ${SOLOMON_MODEL_ROOT:-.solomon-models}/whisper-cpp. A missing or
 *                              partial voice runtime is a WARN: the shell launches typed-only (main.mjs
 *                              degrades the wake sidecar when its env is absent). It is a HARD gate
 *                              only when asked: `--require-voice`, SOLOMON_REQUIRE_VOICE=1, or
 *                              `npm run desktop:run --require-voice` (npm_config_require_voice).
 *                              `--allow-degraded-voice` is still accepted, as a no-op.
 *   3. ollama          HARD  — GET {SOLOMON_OLLAMA_ENDPOINT|http://localhost:11434}/api/tags must list
 *                              the model the app is actually pinned to (the effective launch env,
 *                              default qwen3:0.6b). When a loopback endpoint does not answer and an
 *                              `ollama` binary exists, a capped local Ollama is started
 *                              (OLLAMA_MAX_LOADED_MODELS=1, OLLAMA_NUM_PARALLEL=1 unless the operator
 *                              set them) — SOLOMON_OLLAMA_AUTOSTART=0 disables that.
 *   4. coding-model    SOFT  — SOLOMON_LOCAL_CODING_MODEL is pinned only to a coder that is
 *                              INSTALLED (or the operator's explicit choice); otherwise it is left
 *                              unset and the row WARNs with the exact `ollama pull`.
 *
 * --preflight-only runs the checks and exits without launching Electron (exit 0 = launchable).
 *
 * Exported functions are pure/injectable so the M0 proof can exercise the gates
 * deterministically without a network, a display, or a real Ollama.
 */

import { closeSync, existsSync, openSync, readFileSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir, totalmem } from 'node:os';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import http from 'node:http';
import { resolveSolomonDevAssetRoot } from './lib/solomon-dev-assets.mjs';
import { resolveSolomonOllamaModelsDir } from './lib/solomon-user-data.mjs';
import https from 'node:https';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const ROOT = join(__dirname, '..');

const WAKE_MODEL_NAME = 'sherpa-onnx-kws-zipformer-gigaspeech-3.3M-2024-01-01';

/** The reasoning/voice model the launcher pins (locked 8 GB model-selection decision). */
export const DEFAULT_OLLAMA_MODEL = 'qwen3:0.6b';
/** Coders the launcher may pin — each only when it is actually installed (contract C3). */
export const SMALL_CODING_MODEL = 'qwen2.5-coder:1.5b';
export const LARGE_CODING_MODEL = 'qwen2.5-coder:7b';
/** Hosts with at least this much RAM may pin the 7B coder when it is installed. */
export const LARGE_CODER_MIN_RAM_GB = 16;

const TRUTHY = /^(1|true|yes|on)$/i;
function truthy(value) {
  return TRUTHY.test(String(value ?? '').trim());
}

function firstExisting(candidates) {
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return null;
}

function nonEmpty(value) {
  const trimmed = String(value ?? '').trim();
  return trimmed || '';
}

// ── Launch options ────────────────────────────────────────────────────────────

/**
 * Parse the desktop:run switches from argv AND from the npm_config_* form npm produces when a
 * flag is given without `--` (`npm run desktop:run --require-voice` sets
 * npm_config_require_voice=true and never reaches argv).
 */
export function parseLaunchOptions(argv = process.argv.slice(2), env = process.env) {
  const has = (flag) => argv.includes(flag);
  const npmFlag = (name) => truthy(env[`npm_config_${name}`]);
  const requireVoiceBy = [];
  if (has('--require-voice')) requireVoiceBy.push('--require-voice');
  if (npmFlag('require_voice')) requireVoiceBy.push('npm --require-voice');
  if (truthy(env.SOLOMON_REQUIRE_VOICE)) requireVoiceBy.push('SOLOMON_REQUIRE_VOICE');
  return {
    requireVoice: requireVoiceBy.length > 0,
    requireVoiceBy,
    // Accepted for backwards compatibility; voice is already soft by default, so it changes nothing.
    allowDegradedVoice: has('--allow-degraded-voice') || npmFlag('allow_degraded_voice'),
    preflightOnly: has('--preflight-only') || npmFlag('preflight_only'),
  };
}

// ── Gate 1: runtime bundle ────────────────────────────────────────────────────

export function runtimeBundleRoot(root = ROOT) {
  return join(root, 'desktop', 'build', 'runtime');
}
export function runtimeBundleEntry(root = ROOT) {
  return join(runtimeBundleRoot(root), 'server', 'index.mjs');
}
export function runtimeFrontendDist(root = ROOT) {
  return join(runtimeBundleRoot(root), 'app', 'dist');
}
export function stagedVoiceRuntimeBase(root = ROOT) {
  return join(root, 'desktop', 'build', 'voice-runtime');
}

/** Every file desktop/main.mjs requires before it will spawn the backend (startBackend). */
export function requiredRuntimeBundleFiles(root = ROOT) {
  const base = runtimeBundleRoot(root);
  return [
    ['server/index.mjs', join(base, 'server', 'index.mjs')],
    ['server/worker.mjs', join(base, 'server', 'worker.mjs')],
    ['app/dist', join(base, 'app', 'dist')],
    ['authority-bootstrap.json', join(base, 'authority-bootstrap.json')],
    ['solomon-build.json', join(base, 'solomon-build.json')],
  ];
}

/** Gate 1: the dev runtime bundle main.mjs spawns must be built — and complete. */
export function checkRuntimeBundle(root = ROOT) {
  const entry = runtimeBundleEntry(root);
  const dist = runtimeFrontendDist(root);
  const missing = requiredRuntimeBundleFiles(root).filter(([, path]) => !existsSync(path)).map(([label]) => label);
  const ok = missing.length === 0;
  const absent = !existsSync(runtimeBundleRoot(root));
  return {
    id: 'runtime-bundle',
    gate: true,
    ok,
    entry,
    dist,
    missing,
    detail: ok
      ? `runtime bundle present (${entry})`
      : absent
        ? `runtime bundle missing (${runtimeBundleRoot(root)})`
        : `runtime bundle incomplete — missing ${missing.join(', ')} (a build:desktop did not finish)`,
    remediation: 'build it: npm run build:all (or just npm run build:desktop when server + app are already built)',
  };
}

// ── Gate 2: voice runtime (soft unless required) ─────────────────────────────

/** A venv's interpreter: Scripts\python.exe on Windows, bin/python elsewhere. */
export function venvPython(venvDir, platform = process.platform) {
  return platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python');
}

/**
 * The provisioning layout roots (contract C2). An explicit SOLOMON_UPSTREAM_ROOT / SOLOMON_MODEL_ROOT
 * resolves against the repo root; otherwise the SAME discovery `npm run provision` writes to and the
 * voice build reads from (M20: scripts/lib/solomon-dev-assets.mjs — an existing .solomon-* in the
 * primary checkout or a parent dir, else <repo>/.solomon-*).
 */
export function devVoiceAssetRoots(root = ROOT, env = process.env) {
  const upstreamOverride = nonEmpty(env.SOLOMON_UPSTREAM_ROOT);
  const modelOverride = nonEmpty(env.SOLOMON_MODEL_ROOT);
  return {
    upstream: upstreamOverride ? resolve(root, upstreamOverride) : resolveSolomonDevAssetRoot(root, '.solomon-upstreams', 'SOLOMON_UPSTREAM_ROOT', env),
    models: modelOverride ? resolve(root, modelOverride) : resolveSolomonDevAssetRoot(root, '.solomon-models', 'SOLOMON_MODEL_ROOT', env),
  };
}

/** Where a missing speech-to-text binary comes from (M9: named in the voice remediation). */
export const WHISPER_FIX = 'the pinned whisper.cpp build from `npm run provision` (= ./install.sh --full), or `brew install whisper-cpp` on macOS';

/** The default Homebrew prefixes searched for whisper-cli on macOS (Apple silicon, then Intel). */
export const DEFAULT_HOMEBREW_PREFIXES = Object.freeze(['/opt/homebrew', '/usr/local']);

/**
 * Candidate paths for each dev-fallback voice asset, in priority order: an explicit env var, then the
 * provisioning contract (C2: the provisioned asset root and its pinned whisper.cpp build), then the
 * Homebrew whisper-cli (HOMEBREW_PREFIX, then `homebrewPrefixes`). Nothing else: no developer
 * home-directory layout is searched (M9).
 */
export function devVoiceCandidates(root = ROOT, env = process.env, platform = process.platform, { homebrewPrefixes = DEFAULT_HOMEBREW_PREFIXES } = {}) {
  const { upstream, models } = devVoiceAssetRoots(root, env);
  const exe = (name) => (platform === 'win32' ? `${name}.exe` : name);
  const whisperBuild = join(upstream, 'whisper.cpp', 'build', 'bin');
  const whisperModels = join(models, 'whisper-cpp');
  const wakePy = [env.SOLOMON_WAKE_PY, venvPython(join(upstream, 'venv-wake'), platform)];
  return {
    wakePy,
    wakeScript: [env.SOLOMON_WAKE_SCRIPT, join(root, 'server', 'voice-sidecar', 'wake_spotter.py')],
    wakeModelDir: [env.SOLOMON_WAKE_MODEL_DIR, join(upstream, 'models', WAKE_MODEL_NAME)],
    wakeKeywords: [env.SOLOMON_WAKE_KEYWORDS, join(root, 'server', 'voice-sidecar', 'solomon-wake-keywords.txt')],
    whisperBin: [
      env.SOLOMON_WHISPERCPP_BIN,
      join(whisperBuild, exe('whisper-cli')),
      // MSVC (multi-config) CMake builds put the binary under a configuration folder.
      platform === 'win32' ? join(whisperBuild, 'Release', 'whisper-cli.exe') : null,
      // A Homebrew `brew install whisper-cpp` whisper-cli is a supported STT binary too (brew shellenv's
      // HOMEBREW_PREFIX first, then the two default prefixes).
      ...(platform === 'darwin'
        ? [nonEmpty(env.HOMEBREW_PREFIX) ? join(env.HOMEBREW_PREFIX, 'bin', 'whisper-cli') : null, ...homebrewPrefixes.map((prefix) => join(prefix, 'bin', 'whisper-cli'))]
        : []),
    ],
    sttModel: [
      env.SOLOMON_STT_MODEL,
      join(whisperModels, 'ggml-base.bin'),
      join(whisperModels, 'ggml-base.en.bin'),
      join(whisperModels, 'ggml-tiny.en.bin'),
    ],
    vadModel: [
      env.SOLOMON_VAD_MODEL,
      join(whisperModels, 'ggml-silero-v5.1.2.bin'),
      join(stagedVoiceRuntimeBase(root), 'models', 'vad', 'ggml-silero-v5.1.2.bin'),
    ],
    speakerPy: [env.SOLOMON_SPEAKER_PY, ...wakePy],
    speakerScript: [env.SOLOMON_SPEAKER_SCRIPT, join(root, 'server', 'voice-sidecar', 'speaker_id.py')],
    // The owner-voice (speaker-id) model, where the provisioning layout keeps it (the same default the
    // server's diarization and the voice-runtime build read). Wired only when it is actually present:
    // without it main's dev speaker sidecar has no model and owner-voice approvals stay off.
    speakerModel: [env.SOLOMON_SPEAKER_MODEL, join(models, 'speaker-id', 'speaker-embedding-campplus-zh-en.onnx')],
  };
}

function voiceRemediation(requireVoice) {
  const provision = 'provision live voice with `npm run provision` (= ./install.sh --full; the packaged voice runtime is built on macOS arm64) then `npm run solomon:build-voice-runtime` (on macOS, `brew install whisper-cpp` also supplies whisper-cli), or point SOLOMON_WAKE_PY / SOLOMON_WAKE_MODEL_DIR / SOLOMON_WHISPERCPP_BIN / SOLOMON_STT_MODEL at an existing install';
  return requireVoice
    ? `live voice was required (--require-voice / SOLOMON_REQUIRE_VOICE=1): ${provision}; or launch typed-only without the flag: npm run desktop:run`
    : `launching typed-only (live voice off) — ${provision}; to refuse launching without voice: npm run desktop:run -- --require-voice`;
}

/**
 * Gate 2: prefer the staged self-contained voice-runtime; otherwise wire the dev-fallback
 * wake/STT/VAD env vars main.mjs reads when no bundle is staged. `gate` is true only when
 * voice is required; by default an absent or partial runtime is a WARN.
 */
export function checkVoiceRuntime(root = ROOT, env = process.env, { requireVoice = false, platform = process.platform, homebrewPrefixes = DEFAULT_HOMEBREW_PREFIXES } = {}) {
  const base = stagedVoiceRuntimeBase(root);
  const manifest = join(base, 'manifest.json');
  const spotter = join(base, 'solomon-wake-spotter');
  const gate = Boolean(requireVoice);
  const remediation = voiceRemediation(gate);
  if (existsSync(manifest) && existsSync(spotter)) {
    // A manifest + spotter alone is NOT a working runtime: the launch path
    // (main.mjs.wakeSidecarPaths) also consumes the wake model, keyword file, the whisper
    // STT executable + model, the Silero VAD model, and the Kokoro TTS executable + models.
    // Parse the manifest SUCCESSFULLY (a malformed manifest is a corrupt build, not a pass)
    // and verify the complete asset set, so a partial/corrupted staged build is reported
    // (WARN by default, FAIL under --require-voice) instead of passing and silently degrading.
    let parsed = null;
    try { parsed = JSON.parse(readFileSync(manifest, 'utf8')); } catch { parsed = null; }
    if (!parsed || typeof parsed !== 'object') {
      return {
        id: 'voice-runtime', gate, ok: false, mode: 'staged', manifest, model: null, wiredEnv: {}, remediation, missing: ['voice-runtime manifest'],
        detail: `staged voice-runtime manifest is present but not valid JSON (${manifest}) — rebuild: npm run solomon:build-voice-runtime`,
      };
    }
    const model = parsed.model || WAKE_MODEL_NAME;
    const sttModel = firstExisting([join(base, 'models', 'stt', 'ggml-base.bin'), join(base, 'models', 'stt', 'ggml-tiny.en.bin')]);
    const required = [
      ['wake model', join(base, 'models', model)],
      ['wake keywords', join(base, 'solomon-wake-keywords.txt')],
      ['stt whisper-cli', join(base, 'stt', 'whisper-cli')],
      ['stt model', sttModel || join(base, 'models', 'stt', 'ggml-base.bin')],
      ['vad model', join(base, 'models', 'vad', 'ggml-silero-v5.1.2.bin')],
      ['tts kokoro', join(base, 'tts', 'solomon-kokoro-tts', 'solomon-kokoro-tts')],
      ['tts model', join(base, 'models', 'tts', 'kokoro-v1.0.onnx')],
      ['tts voices', join(base, 'models', 'tts', 'voices-v1.0.bin')],
    ];
    const missing = required.filter(([, assetPath]) => !existsSync(assetPath)).map(([label]) => label);
    const ok = missing.length === 0;
    return {
      id: 'voice-runtime',
      gate,
      ok,
      mode: 'staged',
      manifest,
      model,
      missing,
      wiredEnv: {},
      remediation,
      detail: ok
        ? `staged voice-runtime complete (${manifest}; model ${model})`
        : `staged voice-runtime is INCOMPLETE — missing ${missing.join(', ')} — rebuild: npm run solomon:build-voice-runtime`,
    };
  }

  // Dev fallback: point main.mjs at the git-ignored provisioned runtime.
  const candidates = devVoiceCandidates(root, env, platform, { homebrewPrefixes });
  const wakePy = firstExisting(candidates.wakePy);
  const wakeScript = firstExisting(candidates.wakeScript);
  const wakeModelDir = firstExisting(candidates.wakeModelDir);
  const wakeKeywords = firstExisting(candidates.wakeKeywords);
  const whisperBin = firstExisting(candidates.whisperBin);
  const sttModel = firstExisting(candidates.sttModel);
  const vadModel = firstExisting(candidates.vadModel);
  const speakerPy = firstExisting(candidates.speakerPy);
  const speakerScript = firstExisting(candidates.speakerScript);
  const speakerModel = firstExisting(candidates.speakerModel);

  const wiredEnv = {};
  if (wakePy) wiredEnv.SOLOMON_WAKE_PY = wakePy;
  if (wakeScript) wiredEnv.SOLOMON_WAKE_SCRIPT = wakeScript;
  if (wakeModelDir) wiredEnv.SOLOMON_WAKE_MODEL_DIR = wakeModelDir;
  if (wakeKeywords) wiredEnv.SOLOMON_WAKE_KEYWORDS = wakeKeywords;
  if (whisperBin) wiredEnv.SOLOMON_WHISPERCPP_BIN = whisperBin;
  if (sttModel) wiredEnv.SOLOMON_STT_MODEL = sttModel;
  if (vadModel) wiredEnv.SOLOMON_VAD_MODEL = vadModel;
  if (speakerPy) wiredEnv.SOLOMON_SPEAKER_PY = speakerPy;
  if (speakerScript) wiredEnv.SOLOMON_SPEAKER_SCRIPT = speakerScript;
  if (speakerModel) wiredEnv.SOLOMON_SPEAKER_MODEL = speakerModel;

  // A live voice loop needs a wake runtime (python + script + model) AND STT
  // (whisper.cpp binary + a ggml model). Speaker-id/VAD are personalization
  // niceties, not requirements.
  const wakeReady = Boolean(wakePy && wakeScript && wakeModelDir);
  const sttReady = Boolean(whisperBin && sttModel);
  const ok = wakeReady && sttReady;
  const missing = [
    wakePy ? null : 'wake python (venv-wake)',
    wakeModelDir ? null : 'wake model',
    whisperBin ? null : 'whisper-cli',
    sttModel ? null : 'stt model',
  ].filter(Boolean);
  return {
    id: 'voice-runtime',
    gate,
    ok,
    mode: 'dev-fallback',
    manifest: null,
    model: null,
    wakeReady,
    sttReady,
    missing,
    wiredEnv,
    remediation,
    detail: ok
      ? `dev voice fallback wired (wake python ok, wake model ok, stt ${whisperBin}, model ${sttModel})`
      : `no staged voice-runtime and dev fallback incomplete (wake ${wakeReady ? 'ok' : 'MISSING'}, stt ${sttReady ? 'ok' : 'MISSING'}; missing ${missing.join(', ')})`
        + (whisperBin ? '' : ` — no whisper-cli in the provisioned asset root (${join(devVoiceAssetRoots(root, env).upstream, 'whisper.cpp', 'build', 'bin')})${platform === 'darwin' ? ' or Homebrew' : ''}: install ${WHISPER_FIX}, or set SOLOMON_WHISPERCPP_BIN`),
  };
}

/**
 * Hand the voice preflight's findings to the app (labels only, never paths): main.mjs folds them into
 * the voice readiness report (solomon:voice:get-runtime-report) so the in-app "voice not installed"
 * state names what this launcher found missing. Both keys are always set, so a stale value inherited
 * from the operator's shell can never describe this launch.
 */
export function voicePreflightHandoffEnv(voice) {
  const missing = Array.isArray(voice?.missing) ? voice.missing : [];
  return {
    SOLOMON_VOICE_PREFLIGHT_MODE: voice?.mode === 'staged' || voice?.mode === 'dev-fallback' ? voice.mode : '',
    SOLOMON_VOICE_PREFLIGHT_MISSING: voice?.ok ? '' : missing.map((label) => String(label).replace(/[^A-Za-z0-9 ()._:+-]/g, '')).filter(Boolean).join(','),
  };
}

// ── Launch env (computed once; the preflight checks exactly what gets pinned) ──

/** Is `name` installed, given the /api/tags names? An untagged name means `:latest`. */
export function ollamaModelInstalled(installedModels, name) {
  const wanted = nonEmpty(name);
  if (!wanted || !Array.isArray(installedModels)) return false;
  const normalize = (model) => {
    const text = String(model ?? '').trim();
    return text.includes(':') ? text : `${text}:latest`;
  };
  const target = normalize(wanted);
  return installedModels.some((model) => normalize(model) === target);
}

/**
 * The coding model to pin, or null to leave SOLOMON_LOCAL_CODING_MODEL unset (the honest
 * default: the packaged default then applies and completion-readiness reports what it is).
 * An explicit operator choice always wins; otherwise ONLY an installed coder is pinned.
 */
export function selectCodingModel({ env = {}, ramGb = totalmem() / 1024 ** 3, installedModels = null } = {}) {
  const explicit = nonEmpty(env.SOLOMON_LOCAL_CODING_MODEL);
  if (explicit) return { model: explicit, source: 'operator' };
  if (!Array.isArray(installedModels)) return { model: null, source: 'unknown' };
  const preference = Number(ramGb) >= LARGE_CODER_MIN_RAM_GB ? [LARGE_CODING_MODEL, SMALL_CODING_MODEL] : [SMALL_CODING_MODEL];
  const model = preference.find((candidate) => ollamaModelInstalled(installedModels, candidate)) ?? null;
  return { model, source: model ? 'installed' : 'none-installed' };
}

/**
 * The environment the Electron shell (and through it the backend) is launched with. Computed
 * once and handed to the Ollama check so the preflight verifies the model that is pinned.
 * `installedModels` = the /api/tags names (null when unknown → no coder is pinned).
 */
export function buildLaunchEnv(baseEnv = process.env, { ramGb = totalmem() / 1024 ** 3, installedModels = null, wiredEnv = {} } = {}) {
  const env = {
    ...baseEnv,
    ...wiredEnv,
    OLLAMA_MODELS: resolveSolomonOllamaModelsDir({ env: baseEnv }),
    SOLOMON_MODE: baseEnv.SOLOMON_MODE || 'local',
    SOLOMON_EXECUTION_MODE: baseEnv.SOLOMON_EXECUTION_MODE || 'standard',
    // Match the packaged launcher: reach STANDARD posture when Online Mode is on, and
    // explicitly approve the research/answer channels BY NAME (the network policy no
    // longer blanket-approves any channel). Without this, dev-run grounding would be
    // fail-closed just like a bare runtime.
    SOLOMON_ALLOW_EXTERNAL_NETWORK: baseEnv.SOLOMON_ALLOW_EXTERNAL_NETWORK || '1',
    // Keep the development launcher aligned with the packaged owner launcher. The
    // channel list is still an explicit, auditable grant; omitting CRM here made a
    // development build fail closed even after the operator deliberately selected
    // the CRM engine, while the installed build allowed the same governed read.
    SOLOMON_APPROVED_OUTBOUND_CHANNELS: baseEnv.SOLOMON_APPROVED_OUTBOUND_CHANNELS || 'search,external-llm,rest,crm,github-capability-search,osv-advisories,openssf-scorecard,feature-watch',
    // Pin the general/voice reasoning model to the fast small model at the LAUNCHER
    // level so it is inherited by BOTH the Electron main process (whose model-warm
    // preload otherwise grabs tags.models[0] — the biggest installed model) AND the
    // spawned server. On an 8GB Mac loading the big model thrashed ~3 models against
    // ~12% free RAM, turning an 836ms answer into 20-60s. Per the locked model-selection
    // decision, voice + server reasoning uses qwen3:0.6b. The Ollama preflight verifies
    // THIS value is installed.
    SOLOMON_OLLAMA_MODEL: baseEnv.SOLOMON_OLLAMA_MODEL || DEFAULT_OLLAMA_MODEL,
    SOLOMON_OLLAMA_CLASSIFIER_MODEL: baseEnv.SOLOMON_OLLAMA_CLASSIFIER_MODEL || DEFAULT_OLLAMA_MODEL,
    SOLOMON_LOCAL_CODING_MODEL_URL: baseEnv.SOLOMON_LOCAL_CODING_MODEL_URL || baseEnv.SOLOMON_OLLAMA_ENDPOINT || 'http://127.0.0.1:11434',
    // 8GB REALITY: the default codegen model budget on a <=10GB host is 18s, but a local coder at
    // ~8 tok/s can't finish a whole file that fast, so codegen ALWAYS fell back to the deterministic
    // template. Give the local model a real budget so small tools/modules are genuinely
    // model-written. Operator can lower this for snappier fallback.
    SOLOMON_CODEGEN_MODEL_TIMEOUT_MS: baseEnv.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS || '240000',
    // Do not force the packaged ONNX Kokoro lane from a source checkout. The dev
    // fallback may have wake/STT provisioned without the packaged TTS executable
    // and model paths; forcing Kokoro in that state handed undefined paths to the
    // runner and broke all spoken output. macOS `say` is local, immediate and is
    // the proven default. An operator can still explicitly set this to `1` after
    // staging the complete voice runtime.
    SOLOMON_FORCE_KOKORO: baseEnv.SOLOMON_FORCE_KOKORO || '0',
    // Operator speech-speed knob (1.0 = today's pace); Kokoro's speed changes pace only.
    SOLOMON_VOICE_SPEED: baseEnv.SOLOMON_VOICE_SPEED || '1.15',
  };
  // The coding model: the operator's explicit choice, else ONLY a coder that is installed
  // (>=16 GB: qwen2.5-coder:7b, else qwen2.5-coder:1.5b; <16 GB: qwen2.5-coder:1.5b). Pinning an
  // absent model made the self-report claim COMPETENT for a model the box does not have and
  // disabled codegen's live discovery of what IS installed.
  const coder = selectCodingModel({ env: baseEnv, ramGb, installedModels });
  if (coder.model) env.SOLOMON_LOCAL_CODING_MODEL = coder.model;
  else delete env.SOLOMON_LOCAL_CODING_MODEL;
  return env;
}

// ── Gate 3: Ollama ────────────────────────────────────────────────────────────

export function ollamaEndpoint(env = process.env) {
  return (nonEmpty(env.SOLOMON_OLLAMA_ENDPOINT) || 'http://localhost:11434').replace(/\/$/, '');
}

/** Gate 3: the local reasoning model service must answer AND carry the pinned model. */
export function checkOllama(env = process.env, timeoutMs = 4000) {
  const endpoint = ollamaEndpoint(env);
  const pinnedModel = nonEmpty(env.SOLOMON_OLLAMA_MODEL);
  return new Promise((resolvePromise) => {
    let url;
    try { url = new URL(`${endpoint}/api/tags`); }
    catch {
      resolvePromise({ id: 'ollama', gate: true, ok: false, reachable: false, endpoint, models: [], detail: `invalid SOLOMON_OLLAMA_ENDPOINT: ${endpoint}`, remediation: 'set SOLOMON_OLLAMA_ENDPOINT to a URL such as http://127.0.0.1:11434' });
      return;
    }
    // Honor the endpoint's PROTOCOL. An https:// endpoint must use the TLS client and
    // default to port 443.
    const client = url.protocol === 'https:' ? https : http;
    const port = url.port || (url.protocol === 'https:' ? 443 : 80);
    const req = client.get(
      { protocol: url.protocol, hostname: url.hostname, port, path: url.pathname, timeout: timeoutMs },
      (res) => {
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          // A 200 is NOT sufficient: an Ollama with `{ "models": [] }`, malformed JSON, or
          // one that is missing the pinned model will still 404 at generate time.
          let models = null;
          try {
            const parsed = JSON.parse(body);
            models = Array.isArray(parsed.models) ? parsed.models.map((m) => m && m.name).filter(Boolean) : null;
          } catch { models = null; }
          const httpOk = res.statusCode === 200;
          const hasModels = Array.isArray(models) && models.length > 0;
          const modelInstalled = !pinnedModel || (hasModels && ollamaModelInstalled(models, pinnedModel));
          const ok = httpOk && hasModels && modelInstalled;
          const pull = `ollama pull ${pinnedModel || DEFAULT_OLLAMA_MODEL}`;
          let detail;
          let remediation;
          if (!httpOk) { detail = `Ollama returned HTTP ${res.statusCode} at ${endpoint}`; remediation = `check the service at ${endpoint}`; }
          else if (!hasModels) { detail = `Ollama responded at ${endpoint} but has NO installed models`; remediation = `run: ${pull}`; }
          else if (!modelInstalled) { detail = `Ollama at ${endpoint} is missing the pinned model "${pinnedModel}" (installed: ${models.join(', ')})`; remediation = `run: ${pull}`; }
          else detail = `Ollama responded at ${endpoint} (${models.length} model(s)${pinnedModel ? `, ${pinnedModel} installed` : ''})`;
          resolvePromise({ id: 'ollama', gate: true, ok, reachable: httpOk, endpoint, models: models || [], pinnedModel, detail, remediation });
        });
      },
    );
    req.on('error', (error) => resolvePromise({
      id: 'ollama', gate: true, ok: false, reachable: false, endpoint, models: [], pinnedModel,
      detail: `Ollama not reachable at ${endpoint} (${error.code || error.message})`,
      remediation: `start Ollama (\`ollama serve\`, or open the Ollama app), then: ollama pull ${pinnedModel || DEFAULT_OLLAMA_MODEL}`,
    }));
    req.on('timeout', () => {
      req.destroy();
      resolvePromise({
        id: 'ollama', gate: true, ok: false, reachable: false, endpoint, models: [], pinnedModel,
        detail: `Ollama timed out at ${endpoint}`,
        remediation: 'is `ollama serve` running and responsive?',
      });
    });
  });
}

/** Only an Ollama on this machine may be started by the launcher. */
export function isLoopbackEndpoint(endpoint) {
  try {
    const host = new URL(endpoint).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '::1' || /^127\.\d+\.\d+\.\d+$/.test(host);
  } catch {
    return false;
  }
}

/** Locate an `ollama` binary: PATH first, then the standard install locations. */
export function findOllamaBinary(env = process.env, platform = process.platform) {
  const name = platform === 'win32' ? 'ollama.exe' : 'ollama';
  const pathVar = env.PATH ?? env.Path ?? '';
  const fromPath = String(pathVar).split(platform === 'win32' ? ';' : ':').filter(Boolean).map((dir) => join(dir, name));
  const known = platform === 'win32'
    ? [nonEmpty(env.LOCALAPPDATA) ? join(env.LOCALAPPDATA, 'Programs', 'Ollama', 'ollama.exe') : null]
    : ['/opt/homebrew/bin/ollama', '/usr/local/bin/ollama', '/usr/bin/ollama',
      ...(platform === 'darwin' ? ['/Applications/Ollama.app/Contents/Resources/ollama'] : [])];
  return firstExisting([...fromPath, ...known]);
}

function ollamaHostFor(endpoint) {
  const url = new URL(endpoint);
  const host = url.hostname === 'localhost' ? '127.0.0.1' : url.hostname;
  return `${host}:${url.port || (url.protocol === 'https:' ? '443' : '80')}`;
}

/**
 * Probe Ollama; when a loopback endpoint does not answer and an `ollama` binary exists, start
 * `ollama serve` detached with the 8 GB memory caps (operator values win), wait up to waitMs,
 * and re-probe. Everything is injectable for the hermetic proof.
 */
export async function ensureLocalOllama({
  env = process.env,
  checkOllamaFn = checkOllama,
  findBinaryFn = findOllamaBinary,
  spawnFn = spawn,
  waitMs = 15000,
  pollMs = 500,
  logPath = join(tmpdir(), 'solomon-ollama-serve.log'),
} = {}) {
  const first = await checkOllamaFn(env);
  if (first.ok || first.reachable) return first;
  const endpoint = ollamaEndpoint(env);
  // Only an Ollama on THIS machine is ever started, and the operator can opt out.
  if (!isLoopbackEndpoint(endpoint) || /^(0|false|no|off)$/i.test(nonEmpty(env.SOLOMON_OLLAMA_AUTOSTART))) {
    return first;
  }
  const binary = findBinaryFn(env);
  if (!binary) {
    return {
      ...first,
      remediation: `no \`ollama\` binary found on PATH or in the standard install locations — install Ollama (https://ollama.com/download), then: ollama pull ${first.pinnedModel || DEFAULT_OLLAMA_MODEL}`,
    };
  }
  const caps = {
    OLLAMA_MAX_LOADED_MODELS: nonEmpty(env.OLLAMA_MAX_LOADED_MODELS) || '1',
    OLLAMA_NUM_PARALLEL: nonEmpty(env.OLLAMA_NUM_PARALLEL) || '1',
  };
  const capsText = `OLLAMA_MAX_LOADED_MODELS=${caps.OLLAMA_MAX_LOADED_MODELS}, OLLAMA_NUM_PARALLEL=${caps.OLLAMA_NUM_PARALLEL}`;
  let logFd = null;
  try {
    logFd = openSync(logPath, 'a');
    const child = spawnFn(binary, ['serve'], {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      windowsHide: true,
      env: { ...env, ...caps, OLLAMA_HOST: ollamaHostFor(endpoint) },
    });
    child.on?.('error', () => { /* reported by the re-probe below */ });
    child.unref?.();
  } catch (error) {
    return { ...first, detail: `${first.detail}; starting ${binary} failed (${error.message})` };
  } finally {
    if (logFd !== null) { try { closeSync(logFd); } catch { /* the child keeps its own handle */ } }
  }
  const deadline = Date.now() + waitMs;
  let latest = first;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, pollMs));
    latest = await checkOllamaFn(env);
    if (latest.reachable || latest.ok) break;
  }
  const startedNote = `started a capped local Ollama (${binary} serve; ${capsText}; log ${logPath})`;
  if (latest.reachable || latest.ok) return { ...latest, started: true, detail: `${startedNote} — ${latest.detail}` };
  return { ...latest, started: false, detail: `${latest.detail}; tried to start ${binary} serve (${capsText}) but it did not answer within ${Math.round(waitMs / 1000)}s — see ${logPath}` };
}

// ── Row 4: coding model (informational) ──────────────────────────────────────

function checkCodingModel(launchEnv, baseEnv, installedModels, ollamaOk) {
  const pinned = nonEmpty(launchEnv.SOLOMON_LOCAL_CODING_MODEL);
  const explicit = nonEmpty(baseEnv.SOLOMON_LOCAL_CODING_MODEL);
  const known = Array.isArray(installedModels) && ollamaOk;
  if (pinned && explicit) {
    const installed = known ? ollamaModelInstalled(installedModels, pinned) : null;
    return {
      id: 'coding-model', gate: false, ok: installed !== false,
      detail: installed === false
        ? `SOLOMON_LOCAL_CODING_MODEL=${pinned} is not installed — run: ollama pull ${pinned}`
        : `coding model ${pinned} (set by SOLOMON_LOCAL_CODING_MODEL)`,
    };
  }
  if (pinned) return { id: 'coding-model', gate: false, ok: true, detail: `pinned the installed coding model ${pinned}` };
  return {
    id: 'coding-model', gate: false, ok: false,
    detail: known
      ? `no local coding model installed — software builds use the scaffold/external brain until you run: ollama pull ${SMALL_CODING_MODEL}`
      : `installed models unknown (Ollama not answering) — no coding model pinned; after Ollama is up: ollama pull ${SMALL_CODING_MODEL}`,
  };
}

// ── Preflight ─────────────────────────────────────────────────────────────────

/**
 * Run the preflight. checkOllamaFn / ensureOllamaFn are injectable so tests need no live
 * service. Returns { ok, checks, failed, launchEnv, wiredEnv, ... } — ok is false when any
 * HARD gate fails (runtime bundle, Ollama; voice only when requireVoice).
 * `allowDegradedVoice` is accepted for compatibility and changes nothing.
 */
export async function runPreflight({
  root = ROOT,
  env = process.env,
  checkOllamaFn = checkOllama,
  requireVoice = false,
  allowDegradedVoice = false,
  ramGb = totalmem() / 1024 ** 3,
  platform = process.platform,
  autoStartOllama = false,
  ensureOllamaFn = ensureLocalOllama,
  homebrewPrefixes = DEFAULT_HOMEBREW_PREFIXES,
} = {}) {
  const runtime = checkRuntimeBundle(root);
  const voice = checkVoiceRuntime(root, env, { requireVoice, platform, homebrewPrefixes });
  const wiredEnv = voice.wiredEnv || {};
  // The reasoning-model pin does not depend on the installed list, so the env the Ollama gate
  // checks carries exactly the SOLOMON_OLLAMA_MODEL the shell is launched with.
  const probeEnv = buildLaunchEnv(env, { ramGb, installedModels: null, wiredEnv });
  const ollama = autoStartOllama
    ? await ensureOllamaFn({ env: probeEnv, checkOllamaFn })
    : await checkOllamaFn(probeEnv);
  const installedModels = Array.isArray(ollama.models) && (ollama.ok || ollama.reachable) ? ollama.models : null;
  const launchEnv = { ...buildLaunchEnv(env, { ramGb, installedModels, wiredEnv }), ...voicePreflightHandoffEnv(voice) };
  const coder = checkCodingModel(launchEnv, env, installedModels, Boolean(ollama.ok || ollama.reachable));
  const checks = [runtime, voice, ollama, coder];
  const failed = checks.filter((check) => check.gate && !check.ok);
  return {
    ok: failed.length === 0,
    checks,
    failed,
    runtime,
    voice,
    ollama,
    coder,
    wiredEnv,
    launchEnv,
    requireVoice: Boolean(requireVoice),
    allowDegradedVoice: Boolean(allowDegradedVoice),
  };
}

/** Human-readable preflight lines (PASS / WARN / FAIL + remediation for what actually failed). */
export function formatPreflightReport(report) {
  const lines = ['[desktop:run] Preflight:'];
  for (const check of report.checks) {
    const mark = check.ok ? 'PASS' : (check.gate ? 'FAIL' : 'WARN');
    lines.push(`  [${mark}] ${check.id}: ${check.detail}`);
    if (!check.ok && check.remediation) lines.push(`         -> ${check.remediation}`);
  }
  if (Object.keys(report.wiredEnv ?? {}).length > 0) {
    lines.push(`[desktop:run] dev voice env wired: ${Object.keys(report.wiredEnv).join(', ')}`);
  }
  return lines;
}

// ── Electron ──────────────────────────────────────────────────────────────────

// Electron's binary is fetched by its own install script, which npm skips when install scripts are
// not allowed (npm 12 blocks every script missing from `allowScripts`); run that step directly.
// The electron package itself is missing from node_modules: only the root dependency install fixes it.
export const ELECTRON_MISSING_HINT = 'the root dependencies are not installed. Run: npm ci (in the repo root; or npm install), then retry npm run desktop:run';
export const ELECTRON_REPAIR_HINT = "Electron's binary was never downloaded (its install script did not run — npm 12 skips install scripts not listed in allowScripts). Run: node node_modules/electron/install.js — and if the binary is still incomplete: npm run solomon:electron-repair";

/**
 * The real Electron executable (electron.exe / Electron.app/Contents/MacOS/Electron / electron),
 * as exported by the `electron` package — never the node_modules/.bin shim, which on Windows is
 * a .cmd that Node refuses to spawn without a shell (EINVAL since the CVE-2024-27980 hardening).
 */
export function electronBinary(root = ROOT) {
  const requireFromRoot = createRequire(join(root, 'package.json'));
  // Package absent (root install never ran / was pruned): install.js does not exist either, so the
  // only real fix is the root install — never point at a repair script that is not there.
  try {
    requireFromRoot.resolve('electron');
  } catch (error) {
    throw new Error(`the electron package is not installed (${String(error.message).split('\n')[0]}) — ${ELECTRON_MISSING_HINT}`);
  }
  let resolved;
  try {
    resolved = requireFromRoot('electron');
  } catch (error) {
    throw new Error(`Electron is not installed correctly (${error.message}) — ${ELECTRON_REPAIR_HINT}`);
  }
  if (typeof resolved !== 'string' || !resolved) {
    throw new Error(`the electron package did not export an executable path — ${ELECTRON_REPAIR_HINT}`);
  }
  return resolved;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]));
  } catch {
    return false;
  }
}

async function main() {
  const options = parseLaunchOptions();
  if (options.allowDegradedVoice && !options.requireVoice) {
    console.log('[desktop:run] note: --allow-degraded-voice is no longer needed — a missing voice runtime is already a WARN (typed-only launch).');
  }
  if (options.allowDegradedVoice && options.requireVoice) {
    console.log(`[desktop:run] note: --allow-degraded-voice is ignored — live voice is required by ${options.requireVoiceBy.join(' + ')}.`);
  }

  const report = await runPreflight({ requireVoice: options.requireVoice, allowDegradedVoice: options.allowDegradedVoice, autoStartOllama: true });
  for (const line of formatPreflightReport(report)) console.log(line);

  if (!report.ok) {
    console.error(`[desktop:run] preflight FAILED (${report.failed.map((check) => check.id).join(', ')}) — not launching the shell. Fix the FAIL rows above.`);
    process.exit(1);
  }
  if (options.preflightOnly) {
    console.log(`[desktop:run] preflight OK${report.voice.ok ? '' : ' (typed-only: live voice off)'} (--preflight-only, not launching).`);
    process.exit(0);
  }

  let electron;
  try {
    electron = electronBinary();
  } catch (error) {
    console.error(`[desktop:run] ${error.message}`);
    process.exit(1);
  }
  if (!existsSync(electron)) {
    console.error(`[desktop:run] electron binary not found at ${electron} — ${ELECTRON_REPAIR_HINT}`);
    process.exit(1);
  }

  console.log(`[desktop:run] launching the Electron shell${report.voice.ok ? ' (live voice wired)' : ' (typed-only: live voice off)'}...`);
  let child;
  try {
    child = spawn(electron, ['.'], { cwd: ROOT, stdio: 'inherit', env: report.launchEnv, shell: false });
  } catch (error) {
    console.error(`[desktop:run] failed to launch Electron (${electron}): ${error.message}`);
    process.exit(1);
  }
  child.on('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
  child.on('error', (error) => {
    console.error(`[desktop:run] failed to launch Electron (${electron}): ${error.message}`);
    process.exit(1);
  });
}

if (isMainModule()) {
  main().catch((error) => {
    console.error(`[desktop:run] failed: ${error instanceof Error ? error.stack || error.message : error}`);
    process.exit(1);
  });
}
