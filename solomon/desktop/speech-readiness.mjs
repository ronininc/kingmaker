// Four-axis packaged-speech readiness model (mission item 1). PACKAGED_SPEECH_READY
// proved packaged COMPONENT closure, not that the components are CONNECTED into one
// live runtime pipeline. These axes keep those claims separate and truthful, and
// derive one honest `overall` label. Pure (all inputs injected) so it is unit-tested.
//
// Axes:
//   packagedComponentClosure: UNVERIFIED | PROVEN | FAILED
//     — do wake/VAD/STT/Kokoro exist packaged & relocation-proven (the prior pass).
//   packagedRuntimePipeline:  UNWIRED | STARTING | PROVEN_DETERMINISTIC | PROVEN_PHYSICAL | DEGRADED | FAILED
//     — is the ONE orchestrator wired end-to-end and proven (deterministic, then physical).
//   physicalConversation:     NOT_TESTED | AWAITING_OPERATOR | PROVEN | FAILED
//     — has the live operator-spoken sequence passed.
//   deploymentMode:           PACKAGED_VOICE_EXTERNAL_REASONER (fixed until a reasoner is packaged+relocation-proven).

export const COMPONENT_CLOSURE = /** @type {const} */ (['UNVERIFIED', 'PROVEN', 'FAILED']);
export const RUNTIME_PIPELINE = /** @type {const} */ (['UNWIRED', 'STARTING', 'PROVEN_DETERMINISTIC', 'PROVEN_PHYSICAL', 'DEGRADED', 'FAILED']);
export const PHYSICAL_CONVERSATION = /** @type {const} */ (['NOT_TESTED', 'AWAITING_OPERATOR', 'PROVEN', 'FAILED']);
export const OVERALL = /** @type {const} */ ([
  'CONFIGURED_UNVERIFIED', 'PACKAGED_COMPONENTS_PROVEN', 'PIPELINE_PROVEN',
  'AWAITING_PHYSICAL_ACCEPTANCE', 'PROVEN_LOCAL', 'DEGRADED', 'BLOCKED', 'ERROR',
]);
export const DEPLOYMENT_MODE = 'PACKAGED_VOICE_EXTERNAL_REASONER';

/**
 * Derive the single honest `overall` classification from the three axes.
 * Precedence is strict: a failure anywhere dominates; PROVEN_LOCAL is granted ONLY
 * when the pipeline is physically proven AND the operator conversation passed.
 *
 * @param {object} axes
 * @param {'UNVERIFIED'|'PROVEN'|'FAILED'} axes.packagedComponentClosure
 * @param {'UNWIRED'|'STARTING'|'PROVEN_DETERMINISTIC'|'PROVEN_PHYSICAL'|'DEGRADED'|'FAILED'} axes.packagedRuntimePipeline
 * @param {'NOT_TESTED'|'AWAITING_OPERATOR'|'PROVEN'|'FAILED'} axes.physicalConversation
 * @returns {string} one of OVERALL
 */
export function computeOverall({ packagedComponentClosure, packagedRuntimePipeline, physicalConversation }) {
  // Hard failures dominate.
  if (packagedComponentClosure === 'FAILED' || packagedRuntimePipeline === 'FAILED' || physicalConversation === 'FAILED') return 'ERROR';
  // Components must be proven before anything downstream can be claimed.
  if (packagedComponentClosure !== 'PROVEN') return 'CONFIGURED_UNVERIFIED';
  // Components proven, pipeline not yet wired/started.
  if (packagedRuntimePipeline === 'UNWIRED' || packagedRuntimePipeline === 'STARTING') return 'PACKAGED_COMPONENTS_PROVEN';
  if (packagedRuntimePipeline === 'DEGRADED') return 'DEGRADED';
  // Pipeline proven physically + operator conversation passed → the top claim.
  if (packagedRuntimePipeline === 'PROVEN_PHYSICAL' && physicalConversation === 'PROVEN') return 'PROVEN_LOCAL';
  // Physical PCM reached the real pipeline, waiting on the operator sequence.
  if (physicalConversation === 'AWAITING_OPERATOR') return 'AWAITING_PHYSICAL_ACCEPTANCE';
  // Deterministic pipeline proof done, physical not started.
  if (packagedRuntimePipeline === 'PROVEN_DETERMINISTIC') return 'PIPELINE_PROVEN';
  // PROVEN_PHYSICAL but conversation not yet PROVEN → still awaiting.
  return 'AWAITING_PHYSICAL_ACCEPTANCE';
}

/**
 * Build the full readiness snapshot. Never claims FULLY_SELF_CONTAINED.
 * `legacyComponentLabel` is kept for compatibility with existing closure copy, but
 * UI must gate PACKAGED_SPEECH_READY on the pipeline being wired (see uiSpeechLabel).
 * @param {object} axes see computeOverall
 * @returns {{ packagedComponentClosure:string, packagedRuntimePipeline:string, physicalConversation:string, deploymentMode:string, overall:string, provenLocal:boolean, fullySelfContained:false }}
 */
export function readinessSnapshot(axes) {
  const overall = computeOverall(axes);
  return {
    packagedComponentClosure: axes.packagedComponentClosure,
    packagedRuntimePipeline: axes.packagedRuntimePipeline,
    physicalConversation: axes.physicalConversation,
    deploymentMode: DEPLOYMENT_MODE,
    overall,
    provenLocal: overall === 'PROVEN_LOCAL',
    fullySelfContained: false,
  };
}

/**
 * The user-facing speech-readiness label. PACKAGED_SPEECH_READY is only honest once
 * the runtime pipeline is at least deterministically proven; while UNWIRED/STARTING
 * the UI must NOT say the speech path is "ready" (item 1).
 * @param {object} axes see computeOverall
 * @returns {string}
 */
export function uiSpeechLabel(axes) {
  if (axes.packagedComponentClosure !== 'PROVEN') return 'Speech components unverified';
  switch (axes.packagedRuntimePipeline) {
    case 'UNWIRED': return 'Speech components packaged · runtime not yet connected';
    case 'STARTING': return 'Connecting packaged speech runtime…';
    case 'DEGRADED': return 'Packaged speech runtime degraded';
    case 'FAILED': return 'Packaged speech runtime failed';
    case 'PROVEN_DETERMINISTIC':
      return axes.physicalConversation === 'AWAITING_OPERATOR'
        ? 'Packaged speech pipeline proven · awaiting physical acceptance'
        : 'Packaged speech pipeline proven (deterministic)';
    case 'PROVEN_PHYSICAL':
      return axes.physicalConversation === 'PROVEN' ? 'Proven local' : 'Packaged speech pipeline proven (physical)';
    default: return 'Speech runtime status unknown';
  }
}

// ── Voice RUNTIME report (fresh-install UX) ─────────────────────────────────────────────────────
// The four axes above describe proof state. The operator on a fresh Mac needs a plainer answer:
// "is each piece of the local voice runtime actually on disk, and if not, what exact command
// installs it?" buildVoiceRuntimeReport answers that from the SAME paths main.mjs launches
// (wakeSidecarPaths), with every probe injected so it is unit-tested without a filesystem.
// explainVoiceFailure maps the terse arm/warm reason codes main returns (SIDECAR_UNAVAILABLE,
// RUNTIME_UNVERIFIED:*, NOT_READY, wake_runtime_*, stt_* …) to one operator-readable sentence,
// a kind the UI renders a distinct state for, and the fix command. Neither function ever claims
// voice is ready or listening; they only describe what is missing.

/** Installs the voice runtime assets (wake venv + model, whisper.cpp, models). Exists today. */
export const VOICE_INSTALL_COMMAND = 'npm run provision';
/** Stages the self-contained voice runtime the desktop app prefers (desktop/build/voice-runtime). */
export const VOICE_STAGE_COMMAND = 'npm run solomon:build-voice-runtime';
/** macOS alternative source of whisper-cli. */
export const WHISPER_BREW_COMMAND = 'brew install whisper-cpp';
/** Rebuilds the packaged Mac app (which bundles a staged voice runtime). */
export const PACKAGE_MAC_COMMAND = 'npm run package:mac';
/** The env vars scripts/solomon-desktop-run.mjs sets with what its voice preflight found. */
export const LAUNCHER_MISSING_ENV = 'SOLOMON_VOICE_PREFLIGHT_MISSING';
export const LAUNCHER_MODE_ENV = 'SOLOMON_VOICE_PREFLIGHT_MODE';

const LABEL_RE = /^[A-Za-z0-9 ()._:+-]{1,60}$/;

/** Parse the launcher's missing-asset list (comma-separated labels). Labels only; never paths. */
export function parseLauncherVoiceEnv(env) {
  const rawMissing = String(env?.[LAUNCHER_MISSING_ENV] ?? '').trim();
  const rawMode = String(env?.[LAUNCHER_MODE_ENV] ?? '').trim();
  const missing = rawMissing
    ? rawMissing.split(',').map((s) => s.trim()).filter((s) => LABEL_RE.test(s)).slice(0, 12)
    : [];
  const mode = rawMode === 'staged' || rawMode === 'dev-fallback' ? rawMode : null;
  return mode || missing.length ? { mode, missing } : null;
}

/**
 * Per-piece voice runtime readiness.
 * @param {object} input
 * @param {boolean} input.packaged        app.isPackaged
 * @param {string}  input.platform        process.platform
 * @param {object}  input.paths           main.mjs wakeSidecarPaths() result
 * @param {(p: string) => boolean} input.exists
 * @param {{ok:boolean, reason?:string}|null} [input.verified]  cached packaged checksum result, if any
 * @param {Record<string,string|undefined>} [input.env]         the launcher hand-off + SOLOMON_FORCE_KOKORO
 */
export function buildVoiceRuntimeReport({ packaged, platform, paths, exists, verified = null, env = {} }) {
  const p = paths ?? {};
  const has = (x) => typeof x === 'string' && x.length > 0 && exists(x) === true;
  const bundled = p.packaged === true || p.standalone === true;
  const installFix = packaged ? [PACKAGE_MAC_COMMAND] : platform === 'darwin' ? [VOICE_INSTALL_COMMAND, VOICE_STAGE_COMMAND] : [VOICE_INSTALL_COMMAND];
  const installHint = packaged
    ? 'This Solomon app was built without its voice runtime. Install a Solomon build that includes voice, or rebuild it from the source checkout.'
    : 'Install the voice runtime from your Solomon folder in Terminal, then restart Solomon.';
  const pieces = [];
  const piece = (id, label, required, ready, reason, fix = installFix) => {
    pieces.push({ id, label, required, ready: Boolean(ready), reason: ready ? null : reason, fix: ready ? [] : fix });
  };

  if (packaged) {
    const present = has(p.executable) && has(p.checksums);
    const damaged = present && verified && verified.ok === false;
    piece('packaged-runtime', 'Packaged voice runtime', true, present && !damaged,
      !present ? 'This build does not contain the voice runtime (MISSING_RUNTIME).'
        : `The voice runtime files did not pass their integrity check (${String(verified?.reason ?? 'unverified').slice(0, 60)}).`);
  }
  const wakeReady = bundled
    ? has(p.executable) && has(p.modelDir) && has(p.keywords)
    : has(p.python) && has(p.script) && has(p.modelDir);
  piece('wake', 'Wake word listener (“Hey Solomon”)', true, wakeReady,
    bundled ? 'The wake-word listener or its model is missing.' : 'The wake-word listener (its Python environment or model) is not installed.');
  const sttFix = !packaged && platform === 'darwin' ? [VOICE_INSTALL_COMMAND, VOICE_STAGE_COMMAND, WHISPER_BREW_COMMAND] : installFix;
  piece('stt-binary', 'Speech-to-text program (whisper-cli)', true, has(p.sttExecutable),
    'The speech-to-text program (whisper-cli) is missing, so Solomon cannot turn your words into text.', sttFix);
  piece('stt-model', 'Speech-to-text model', true, has(p.sttModel),
    'The speech-to-text model file is missing.');
  piece('vad', 'Voice-activity model', false, has(p.vadModel),
    'The voice-activity model is missing — Solomon falls back to a simpler loudness check to tell when you stopped talking.');
  const nativeSay = platform === 'darwin' && env?.SOLOMON_FORCE_KOKORO !== '1';
  piece('tts', 'Solomon’s speaking voice', false, nativeSay || (has(p.ttsExecutable) && has(p.ttsModel) && has(p.ttsVoices)),
    'The neural speaking voice (Kokoro) is missing — answers still appear on screen.');
  const speakerReady = bundled
    ? has(p.speakerExecutable) && has(p.speakerModel)
    : has(p.speakerPython) && has(p.speakerScript) && has(p.speakerModel);
  piece('speaker', 'Owner-voice model', false, speakerReady,
    'The owner-voice model is missing — Solomon can talk with you, but cannot recognise your voice, so spoken approvals stay off.');

  const requiredMissing = pieces.filter((x) => x.required && !x.ready);
  const installed = requiredMissing.length === 0;
  const nothing = pieces.filter((x) => x.required).every((x) => !x.ready);
  return {
    installed,
    state: installed ? 'ready' : nothing ? 'not-installed' : 'incomplete',
    packaged: Boolean(packaged),
    summary: installed
      ? (pieces.every((x) => x.ready) ? 'Voice runtime installed.' : 'Voice runtime installed (some optional pieces are missing).')
      : nothing
        ? `Voice is not installed on this Mac yet, so Solomon cannot listen. ${installHint}`
        : `Voice is only partly installed (missing: ${requiredMissing.map((x) => x.label).join(', ')}). ${installHint}`,
    fixCommands: installed ? [] : [...new Set(requiredMissing.flatMap((x) => x.fix))],
    pieces,
    launcher: parseLauncherVoiceEnv(env),
  };
}

const WARMING_NOTE = 'On an 8 GB Mac the first load can take up to ~2 minutes.';

/**
 * Map an arm/warm reason code to an operator-readable explanation.
 * @param {string|undefined|null} code
 * @param {{ permission?: string, optedIn?: boolean, packaged?: boolean, runtimeInstalled?: boolean|null,
 *           fixCommands?: string[], guidance?: { text?: string }|null }} [ctx]
 * @returns {{ code: string, kind: 'not-installed'|'permission-denied'|'permission-needed'|'warming'|'warm-failed'|'error', message: string, fixCommands: string[], retryable: boolean }}
 */
export function explainVoiceFailure(code, ctx = {}) {
  const c = String(code ?? '').trim().slice(0, 120);
  const installCmds = Array.isArray(ctx.fixCommands) && ctx.fixCommands.length
    ? ctx.fixCommands.slice(0, 4)
    : ctx.packaged ? [PACKAGE_MAC_COMMAND] : [VOICE_INSTALL_COMMAND, VOICE_STAGE_COMMAND];
  const out = (kind, message, fixCommands = [], retryable = false) => ({ code: c || 'unknown', kind, message, fixCommands, retryable });
  const notInstalled = (what) => out('not-installed', `Voice is not installed: ${what} ${ctx.packaged ? 'Install a Solomon build that includes voice.' : 'Install it, then restart Solomon.'}`, installCmds);

  if (c === 'NOT_READY' || c === 'not_granted' || c === 'permission_gesture_required') {
    const perm = String(ctx.permission ?? '').toUpperCase();
    if (perm === 'DENIED' || perm === 'RESTRICTED') {
      return out('permission-denied', ctx.guidance?.text || 'Microphone access is blocked. Turn it on in System Settings → Privacy & Security → Microphone, then reopen Solomon.');
    }
    if (c === 'NOT_READY' && perm === 'GRANTED' && ctx.optedIn === false) return out('error', 'Voice was not switched on for this session — tap the mic to start it.', [], true);
    return out('permission-needed', 'Solomon needs the microphone — tap the mic and choose Allow when macOS asks.', [], true);
  }
  if (c === 'RUNTIME_UNVERIFIED:MISSING_RUNTIME' || c === 'MISSING_RUNTIME' || c === 'SIDECAR_UNAVAILABLE:MISSING_RUNTIME') {
    return notInstalled('this build does not include the voice runtime.');
  }
  if (/^(RUNTIME_UNVERIFIED|SIDECAR_UNAVAILABLE):(MISSING|CHECKSUM_MISMATCH):/.test(c)) {
    const file = c.split(':').slice(2).join(':').slice(0, 60);
    return out('error', `The voice runtime is damaged or incomplete (${file}). ${ctx.packaged ? 'Reinstall Solomon.' : 'Rebuild it, then restart Solomon.'}`, installCmds);
  }
  if (/^(RUNTIME_UNVERIFIED|SIDECAR_UNAVAILABLE):VERIFY_ERROR/.test(c)) {
    return out('error', 'Solomon could not check the voice runtime files. Tap the mic to try again; if it keeps failing, reinstall voice.', installCmds, true);
  }
  if (c === 'SIDECAR_UNAVAILABLE:model') return notInstalled('the wake-word model is missing.');
  if (c === 'SIDECAR_UNAVAILABLE' || (c === 'wake_runtime_unavailable' && ctx.runtimeInstalled === false)) {
    return notInstalled('the wake-word listener (“Hey Solomon”) is missing.');
  }
  if (c === 'wake_runtime_unavailable') return out('error', 'The wake-word listener did not start. Tap the mic to try again.', [], true);
  if (c === 'wake_runtime_warming' || c === 'speech_runtime_warming') return out('warming', `Loading the voice model… ${WARMING_NOTE}`);
  if (c === 'wake_runtime_error') return out('error', 'The wake-word listener stopped while starting. Tap the mic to try again.', [], true);
  if (/^stt_|resident_stt|whisper/i.test(c)) {
    return out('warm-failed', `Speech-to-text did not finish loading (${c}). ${WARMING_NOTE} Tap the mic to try again.`, [], true);
  }
  if (/^tts_|kokoro|load_timeout|synth/i.test(c)) {
    return out('warm-failed', `Solomon’s speaking voice did not finish loading (${c}). ${WARMING_NOTE} Tap the mic to try again.`, [], true);
  }
  if (c === 'UNAUTHORIZED_WINDOW') return out('error', 'Voice can only be started from the main Solomon window.');
  return out('error', `Voice could not start${c ? ` (${c})` : ''}. Tap the mic to try again.`, [], true);
}
