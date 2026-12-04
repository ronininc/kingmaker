// Live utterance capture + command-turn driver, extracted from desktop/main.mjs so it
// can be executed (not regex-scanned) by tests/voice-hands-free-loop.
//
// No Electron import: every OS-facing dependency is injected (the orchestrator,
// the clock, the sleeper, the renderer channel, the log). main.mjs owns wiring;
// this module owns the endpointing and commit decisions.
//
// ── HANDS-FREE IS THE DEFAULT ────────────────────────────────────────────────
// The shipped build parked every wake-sourced utterance at its natural endpoint
// and waited for the operator to tap mute ("mute-to-commit", default ON). Without
// a tap the command was discarded as 'awaiting_mute_commit' — so "Hey Solomon,
// <command>" never ran hands-free. The env override could not reach a
// Finder-launched app and there was no setting.
//
// Now the persisted voiceLoop preference decides:
//   handsFree:true (default) → commit on the semantic endpoint, or on trailing
//     silence ≥ commitSilenceMs (1400 ms, clamped 600-4000; 2500 ms when the
//     partial transcript ends mid-clause: "and", "to", "a", or a comma).
//   handsFree:false, or SOLOMON_REQUIRE_MUTE_COMMIT=1 → the legacy
//     park-until-mute behaviour, unchanged.
// Commit gestures that are NOT a mute also exist: requestCommit() (the
// solomon:voice:commit-utterance IPC) commits the in-flight utterance without
// touching the microphone. Privacy mute (setPrivacyMute) is deaf: it abandons an
// in-flight capture and never commits; only the control keywords (handled by the
// wake sidecar + turn coordinator, not here) still work while it is on.

export const VOICE_LOOP_DEFAULTS = Object.freeze({
  handsFree: true,
  listenOnLaunch: true,
  clapSummon: false,
  commitSilenceMs: 1400,
  openAtLogin: false,
  // "Was that said to me?" (desktop/addressee-context.mjs) — ON unless the operator turns it off.
  addresseeCheck: true,
  // Camera gaze via DimOS for that check — OFF unless the operator turns it on.
  gazeAddressing: false,
});

export const COMMIT_SILENCE_MIN_MS = 600;
export const COMMIT_SILENCE_MAX_MS = 4000;
export const COMMIT_SILENCE_OPEN_CLAUSE_MS = 2500;

/** Sanitize the persisted voiceLoop preference block. Unknown keys are dropped. */
export function sanitizeVoiceLoopPrefs(input) {
  const v = input && typeof input === 'object' ? input : {};
  const rawSilence = Math.round(Number(v.commitSilenceMs));
  const commitSilenceMs = Number.isFinite(rawSilence)
    ? Math.min(COMMIT_SILENCE_MAX_MS, Math.max(COMMIT_SILENCE_MIN_MS, rawSilence))
    : VOICE_LOOP_DEFAULTS.commitSilenceMs;
  return Object.freeze({
    handsFree: v.handsFree === undefined ? VOICE_LOOP_DEFAULTS.handsFree : v.handsFree === true,
    listenOnLaunch: v.listenOnLaunch === undefined ? VOICE_LOOP_DEFAULTS.listenOnLaunch : v.listenOnLaunch === true,
    // Opt-in only: a clap pair is an ambient acoustic event anyone in the room can make.
    clapSummon: v.clapSummon === true,
    commitSilenceMs,
    openAtLogin: v.openAtLogin === true,
    // On by default; only an explicit false turns the context check off.
    addresseeCheck: v.addresseeCheck !== false,
    // Off by default; the camera is used for gaze only on an explicit true.
    gazeAddressing: v.gazeAddressing === true,
  });
}

/**
 * The trailing-silence commit threshold for hands-free mode. A partial that ends
 * mid-clause ("… and", "… to", "… a", "… ,") means the operator is still forming
 * the sentence, so it gets COMMIT_SILENCE_OPEN_CLAUSE_MS instead.
 */
export function commitSilenceFor(prefs, partialText = '') {
  const base = sanitizeVoiceLoopPrefs(prefs).commitSilenceMs;
  const text = String(partialText || '').trim().toLowerCase();
  if (text && (/,$/.test(text) || /\b(?:and|to|a|or|but|the)$/.test(text))) return Math.max(base, COMMIT_SILENCE_OPEN_CLAUSE_MS);
  return base;
}

/** Legacy park-until-mute is used only when explicitly requested. */
export function requireMuteCommitFor({ env = {}, prefs } = {}) {
  if (String(env.SOLOMON_REQUIRE_MUTE_COMMIT ?? '') === '1') return true;
  return sanitizeVoiceLoopPrefs(prefs).handsFree === false;
}

// Energy endpointing (two-bar VAD hysteresis). See the long note in createVoiceCaptureController.
export const VOICE_FLOOR_ALPHA = 0.05;      // how fast the noise floor tracks the room
export const VOICE_SPEECH_MULT = 3.5;       // speech sits well clear of the floor
export const VOICE_CONTINUE_MULT = 1.6;     // a trailing syllable only needs to clear it a little
export const VOICE_SPEECH_MIN = 0.006;      // the previous absolute bar, kept as a lower bound
export const VOICE_CONTINUE_MIN = 0.0022;   // below any speech, above a quiet room's floor
// Wake detection fires at the end of "Solomon". A 450ms discard window clipped the
// first words when the operator naturally continued without pausing ("Hey Solomon,
// what branch…"). Keep only a short acoustic-tail guard; STT separately strips the
// wake phrase, so command audio must win over an overlong defensive delay.
export const WAKE_TAIL_GUARD_MS = 180;
// A frame this loud is someone talking at conversational level (main's follow-up detector uses the same bar).
export const ROOM_VOICE_RMS = 0.035;

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * @param {object} deps
 * @param {() => any} deps.getOrchestrator      the live PackagedSpeechOrchestrator (or null)
 * @param {() => number} [deps.now]
 * @param {(ms:number) => Promise<void>} [deps.sleep]
 * @param {(tag:string, data:object) => void} [deps.log]
 * @param {Record<string,string|undefined>} [deps.env]
 * @param {() => object} [deps.getPrefs]         voiceLoop prefs
 * @param {() => number} [deps.getPcmFramesForwarded]
 * @param {(channel:string, payload:object) => void} [deps.notifyRenderer]
 * @param {() => object} [deps.turnContext]      extra runCommandTurn context (personality, voice asset)
 * @param {(result:any, info:object) => void} [deps.onTurnResult]
 * @param {(info:object) => void} [deps.onTurnSettled]
 */
export function createVoiceCaptureController(deps = {}) {
  const getOrchestrator = typeof deps.getOrchestrator === 'function' ? deps.getOrchestrator : () => null;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const sleep = typeof deps.sleep === 'function' ? deps.sleep : realSleep;
  const log = (tag, data) => { try { deps.log?.(tag, data); } catch { /* diagnostics only */ } };
  const env = deps.env || {};
  const getPrefs = typeof deps.getPrefs === 'function' ? deps.getPrefs : () => VOICE_LOOP_DEFAULTS;
  const framesForwarded = typeof deps.getPcmFramesForwarded === 'function' ? deps.getPcmFramesForwarded : () => 0;
  const notify = (channel, payload) => { try { deps.notifyRenderer?.(channel, payload); } catch { /* renderer hint only */ } };
  // Fired once when a command turn opens, before capture: main.mjs uses it to start loading the small model
  // under the lean runtime profile while the operator is still speaking. Fire-and-forget; never blocks capture.
  const onTurnStart = (source) => { try { const r = deps.onTurnStart?.(source); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch { /* best-effort */ } };

  const intEnv = (name, fallback, min, max) => {
    const parsed = Number.parseInt(String(env[name] ?? ''), 10);
    return Number.isFinite(parsed) && parsed >= min && parsed <= max ? parsed : fallback;
  };

  // ── capture state (was module-level in main.mjs) ─────────────────────────
  let captureActive = false;
  let voiceFrames = 0;
  let lastVoiceMs = 0;
  let captureStartMs = 0;
  let onsetMs = 0; // first FRESH speech after the wake-tail guard — 0 until it happens
  let peakRms = 0; // loudest frame this capture — logged so threshold-vs-mic mismatches are visible
  // The wake-tail guard skips the wake word's own decaying "…lomon" tail so it can't
  // masquerade as the command onset. Barge-in / open-mic follow-ups have NO wake word —
  // their onset lands in the first frames — so the guard applies only to wake / PTT.
  let applyWakeTailGuard = true;
  // TWO BARS, NOT ONE — why the operator used to get cut off mid-sentence.
  //
  // A single threshold decided both "is this speech?" and "is speech still
  // happening?". Live-watch measured this operator at 18-37 voice frames PER FULL
  // SENTENCE (100-165 frames at ~30 ms), so four frames in five never cleared the
  // bar and the silence timer ran DURING the quiet parts of a sentence.
  //   SPEECH bar       — "this is definitely someone talking". Gates onset and the
  //                      minimum-frame count, so ambient still cannot START a turn.
  //   CONTINUATION bar — "someone is still talking". Only ever EXTENDS an utterance
  //                      that already began, so it cannot manufacture one.
  // Both float above the measured noise floor (ordinary VAD hysteresis).
  let noiseFloor = 0.002;
  let lastActivityMs = 0;  // last frame over the CONTINUATION bar — drives end-of-speech
  let speechStartEmitted = false;
  let captureSource = 'unknown';
  // Commit / abandon requests consumed by the capture loop.
  let commitRequest = null;   // null | 'mute' | 'commit_request'
  let abandonRequest = null;  // null | 'privacy_muted'
  // INPUT mute (distinct from speech OUTPUT mute). While true the orchestrator and
  // the endpointer get no frames: the room cannot fire a turn.
  let inputMuted = false;
  // True when the current mute was used as the legacy "I'm finished" gesture during
  // a capture rather than as a privacy mute. In hands-free mode the loop returns to
  // wake-listening after that turn plays.
  let muteWasCommitGesture = false;
  let turnInFlight = false;
  let turnAbort = null;
  // Last frame at conversational level, captured or not. Lets an unprompted line (the startup
  // status, a "ready now" prompt) wait for a pause instead of talking over the operator, who may be
  // speaking with no capture open (e.g. a wake that arrived while voice was warming).
  let lastRoomVoiceMs = 0;

  function noteFrameEnergy(rms) {
    if (!captureActive) return;
    if (rms > peakRms) peakRms = rms;
    const speechBar = Math.max(VOICE_SPEECH_MIN, noiseFloor * VOICE_SPEECH_MULT);
    const continueBar = Math.max(VOICE_CONTINUE_MIN, noiseFloor * VOICE_CONTINUE_MULT);
    // The floor tracks only frames that are NOT speech, so a long utterance cannot
    // drag the bar up behind itself and choke off its own tail.
    if (rms < continueBar) {
      noiseFloor = (noiseFloor * (1 - VOICE_FLOOR_ALPHA)) + (rms * VOICE_FLOOR_ALPHA);
      return;
    }
    const t = now();
    // ONSET GATING — voice only counts once FRESH speech begins after the wake-tail guard.
    if (applyWakeTailGuard && t - captureStartMs < WAKE_TAIL_GUARD_MS) return;
    // Between the two bars: audible, but not proof of speech on its own. It keeps a
    // STARTED utterance alive only while acoustically connected to recent strong
    // speech, so steady fan/room audio cannot hold the window open forever.
    if (rms < speechBar) {
      if (onsetMs !== 0 && lastVoiceMs !== 0 && t - lastVoiceMs <= 450) lastActivityMs = t;
      return;
    }
    if (onsetMs === 0) {
      onsetMs = t;
      if (!speechStartEmitted) {
        speechStartEmitted = true;
        try { getOrchestrator()?.inputSpeechStarted?.({ audioStartMs: t, source: captureSource }); } catch { /* observation never breaks PCM */ }
        log('[voice]', { event: 'input_audio_buffer.speech_started', source: captureSource });
      }
    }
    voiceFrames += 1; lastVoiceMs = t; lastActivityMs = t;
  }

  /**
   * One canonical PCM frame from the authoritative window. Returns the frame RMS,
   * or null when input is muted (deaf) — the caller then feeds no detector either.
   */
  function ingestFrame(frame) {
    if (inputMuted) return null;
    const orchestrator = getOrchestrator();
    if (!orchestrator || !frame) return null;
    try { orchestrator.ingestPcm(frame); } catch { /* never break the audio path */ }
    let sum = 0;
    for (let i = 0; i < frame.length; i += 1) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / (frame.length || 1));
    if (rms >= ROOM_VOICE_RMS) lastRoomVoiceMs = now();
    if (captureActive) noteFrameEnergy(rms);
    return rms;
  }

  async function captureUtterance(source) {
    commitRequest = null; abandonRequest = null; // stale requests can't leak into this capture
    captureActive = true; voiceFrames = 0; lastVoiceMs = 0; onsetMs = 0; peakRms = 0;
    speechStartEmitted = false; captureSource = source;
    // Activity resets per capture; the noise floor deliberately does NOT — it is a
    // property of the room and microphone, so the next utterance is pre-calibrated.
    lastActivityMs = 0;
    applyWakeTailGuard = (source === 'wake' || source === 'push_to_talk');
    captureStartMs = now();
    const prefs = sanitizeVoiceLoopPrefs(getPrefs());
    const requireMuteCommit = requireMuteCommitFor({ env, prefs });
    const ONSET_WAIT_MS = 6000;
    // A considered instruction can run past twenty seconds. The hard cap is only a
    // runaway-capture guard; endpointing remains the normal close.
    const MAX_SPEECH_MS = intEnv('SOLOMON_CAPTURE_MAX_SPEECH_MS', 60000, 4000, 60000);
    // Legacy (park-until-mute) trailing silence, env-tunable as before.
    const LEGACY_SILENCE_MS = intEnv('SOLOMON_CAPTURE_SILENCE_MS', 3500, 400, 6000);
    const MIN_VOICE_FRAMES = intEnv('SOLOMON_CAPTURE_MIN_VOICE_FRAMES', 10, 1, 200);
    // LEGACY HOLD-FOR-MUTE: an endpoint PARKS the utterance; the operator mutes (or
    // requestCommit) to send it, resumes speaking to keep dictating, or walks away
    // (HOLD_MAX_MS) and it is discarded.
    const HOLD_MAX_MS = intEnv('SOLOMON_MUTE_HOLD_MS', 25000, 4000, 120000);
    const RESUME_FRAMES = Math.max(3, Math.floor(MIN_VOICE_FRAMES / 2));
    let heldForMute = false; let heldAtFrames = 0; let heldSinceMs = 0;
    let closedBy = 'timeout';
    let lastFrameCount = framesForwarded(); let lastFrameMoveMs = now();
    let lastInterimAtMs = 0;
    for (;;) {
      await sleep(70);
      const t = now();
      const orchestrator = getOrchestrator();
      if (abandonRequest) {
        const why = abandonRequest; abandonRequest = null;
        captureActive = false;
        log('[voice]', { event: 'capture_abandoned', reason: why, voiceFrames });
        return { ok: false, speechMs: 0, audioStartMs: null, audioEndMs: null, reason: why };
      }
      // EXPLICIT COMMIT (mute gesture or commit-utterance). Commits what has been
      // spoken NOW. Only commits if real speech was captured; a commit with no
      // speech abandons the window cheaply instead of running a phantom turn.
      if (commitRequest) {
        const kind = commitRequest; commitRequest = null;
        if (onsetMs !== 0 && voiceFrames >= 1) {
          closedBy = kind;
          log('[voice]', { event: kind === 'mute' ? 'mute_committed' : 'commit_requested', voiceFrames });
          break;
        }
        captureActive = false;
        log('[voice]', { event: 'capture_abandoned', reason: kind === 'mute' ? 'muted_no_speech' : 'commit_no_speech', voiceFrames });
        return { ok: false, speechMs: 0, audioStartMs: null, audioEndMs: null, reason: kind === 'mute' ? 'muted_no_speech' : 'commit_no_speech' };
      }
      // DEAD-STREAM WATCHDOG: if no frames arrive for 2.5s, abort the capture and tell
      // the renderer so it can restart the mic path visibly.
      const forwarded = framesForwarded();
      if (forwarded !== lastFrameCount) { lastFrameCount = forwarded; lastFrameMoveMs = t; }
      else if (t - lastFrameMoveMs > 2500) {
        log('[pcm]', { event: 'stream_stalled', forwarded, sinceMs: t - lastFrameMoveMs });
        notify('solomon:mic:wake-event', { event: 'wake.detector_error', reason: 'pcm_stalled', fatal: true });
        break;
      }
      if (onsetMs === 0) { if (t - captureStartMs > ONSET_WAIT_MS) break; continue; }
      // Start the bounded rolling pass while a short command is still acoustically fresh.
      if (t - onsetMs >= 650 && t - lastInterimAtMs >= 1500) {
        if (orchestrator?.requestInterimTranscript?.()) lastInterimAtMs = t;
      }
      if (t - onsetMs > MAX_SPEECH_MS) break;
      // END OF SPEECH IS MEASURED FROM THE CONTINUATION BAR; the frame COUNT gate
      // stays on the strict bar, so ambient cannot fake a turn.
      const lastActivity = lastActivityMs || lastVoiceMs;
      const acousticActivityAgeMs = lastVoiceMs ? t - lastVoiceMs : Number.POSITIVE_INFINITY;
      if (heldForMute) {
        if (voiceFrames - heldAtFrames >= RESUME_FRAMES) {
          heldForMute = false; // operator kept talking — reopen and append to the same utterance
          log('[voice]', { event: 'capture_resumed_from_hold', voiceFrames });
        } else if (t - heldSinceMs > HOLD_MAX_MS) {
          closedBy = 'hold_timeout';
          log('[voice]', { event: 'capture_abandoned', reason: 'mute_hold_timeout', heldMs: t - heldSinceMs });
          break;
        }
        continue;
      }
      // Detect a natural endpoint this tick: semantic close first, then trailing silence.
      let endpointKind = null;
      if (voiceFrames >= MIN_VOICE_FRAMES && orchestrator?.semanticEndpointReady?.(t, acousticActivityAgeMs)) {
        endpointKind = 'semantic';
      } else {
        const silenceMs = requireMuteCommit
          ? (orchestrator?.semanticSilenceThreshold?.(LEGACY_SILENCE_MS) ?? LEGACY_SILENCE_MS)
          : commitSilenceFor(prefs, orchestrator?.partialTranscriptText);
        if (voiceFrames >= MIN_VOICE_FRAMES && lastActivity && t - lastActivity > silenceMs) endpointKind = 'silence';
      }
      if (endpointKind) {
        // Legacy: an endpoint PARKS the utterance; only an explicit commit sends it.
        // Push-to-talk always commits on its endpoint.
        if (requireMuteCommit && source !== 'push_to_talk') {
          heldForMute = true; heldAtFrames = voiceFrames; heldSinceMs = t; closedBy = endpointKind;
          log('[voice]', { event: 'held_for_commit', closedBy: endpointKind, voiceFrames });
          notify('solomon:mic:wake-event', { event: 'wake.held_for_commit' });
          continue;
        }
        closedBy = endpointKind;
        if (endpointKind === 'semantic') log('[voice]', { event: 'semantic_endpoint_committed', partialLength: orchestrator?.partialTranscriptText?.length ?? 0, acousticActivityAgeMs: lastActivity ? t - lastActivity : null });
        else log('[voice]', { event: 'silence_endpoint_committed', silenceMs: t - lastActivity });
        break;
      }
    }
    captureActive = false;
    if (onsetMs !== 0) {
      const audioEndMs = lastActivityMs || lastVoiceMs || now();
      const endpoint = { ok: true, speechMs: Math.max(0, audioEndMs - onsetMs), audioStartMs: onsetMs, audioEndMs, committedBy: closedBy, committedAtMs: now() };
      // Legacy gate: an always-on capture that closed WITHOUT an explicit commit is
      // never committed. Push-to-talk is exempt (its release IS the commit).
      if (requireMuteCommit && source !== 'push_to_talk' && closedBy !== 'mute' && closedBy !== 'commit_request') {
        log('[voice]', { event: 'capture_abandoned', reason: 'awaiting_mute_commit', source, closedBy, speechMs: endpoint.speechMs });
        return { ok: false, speechMs: 0, audioStartMs: null, audioEndMs: null, reason: 'awaiting_mute_commit' };
      }
      try { getOrchestrator()?.inputSpeechStopped?.({ ...endpoint, source }); } catch { /* observation never breaks capture */ }
      log('[voice]', { event: 'input_audio_buffer.speech_stopped', source, speechMs: endpoint.speechMs, committedBy: closedBy });
      return endpoint;
    }
    return { ok: false, speechMs: 0, audioStartMs: null, audioEndMs: null };
  }

  // Drive ONE full command turn (capture → VAD → STT → governed → render → speech).
  // Guarded so overlapping triggers never start two turns; the orchestrator itself
  // rejects a drive unless it is in WAKE_ACCEPTED.
  async function driveCommandTurn(source) {
    const orchestrator = getOrchestrator();
    if (!orchestrator || turnInFlight) return { started: false, reason: turnInFlight ? 'turn_in_flight' : 'not_armed' };
    turnInFlight = true;
    turnAbort = new AbortController();
    let result = null;
    onTurnStart(source);
    try {
      log('[voice]', { event: 'drive_start', source, state: orchestrator.current });
      const liveEndpoint = await captureUtterance(source);
      if (liveEndpoint?.reason === 'awaiting_mute_commit' || liveEndpoint?.reason === 'privacy_muted') {
        try { getOrchestrator()?.abandonTurn?.(liveEndpoint.reason); } catch { /* observation only */ }
        return { started: true, abandoned: liveEndpoint.reason };
      }
      log('[voice]', {
        event: 'utterance_captured', voiceFrames, forwarded: framesForwarded(),
        peakRms: Number(peakRms.toFixed(4)), noiseFloor: Number(noiseFloor.toFixed(5)),
        heldMs: lastActivityMs && lastVoiceMs ? Math.max(0, lastActivityMs - lastVoiceMs) : 0,
      });
      // EMPTY-CAPTURE GUARD. Only for sources whose command lands ENTIRELY in the
      // capture window (wake / PTT / clap). Barge-in and open-mic follow-ups carry
      // their onset in the orchestrator pre-roll, which these counters cannot see;
      // the orchestrator's onset merge + VAD gate those instead.
      const onsetInPreRoll = source === 'barge_in' || source === 'session';
      // TOO-SHORT-TO-BE-A-COMMAND GUARD. Room audio is loud but brief (a 4-6 frame
      // cluster no human command occupies). Not an identity gate.
      const minCommandVoiceFrames = Number.parseInt(String(env.SOLOMON_MIN_COMMAND_VOICE_FRAMES ?? '8'), 10);
      const voiceFrameFloor = Number.isFinite(minCommandVoiceFrames) && minCommandVoiceFrames >= 0 ? minCommandVoiceFrames : 8;
      if (!onsetInPreRoll && voiceFrames > 0 && voiceFrames < voiceFrameFloor) {
        log('[voice]', { event: 'capture_abandoned', reason: 'below_command_voice_floor', voiceFrames, floor: voiceFrameFloor, peakRms: Number(peakRms.toFixed(4)), source });
        try { getOrchestrator()?.abandonTurn?.('below_command_voice_floor'); } catch { /* */ }
        return { started: true, abandoned: 'below_command_voice_floor' };
      }
      if (!onsetInPreRoll && voiceFrames === 0 && peakRms < 0.03) {
        log('[voice]', { event: 'capture_abandoned', reason: 'no_speech_captured', peakRms: Number(peakRms.toFixed(4)), source });
        try { getOrchestrator()?.abandonTurn?.('no_speech_captured'); } catch { /* */ }
        return { started: true, abandoned: 'no_speech_captured' };
      }
      const live = getOrchestrator();
      if (!live) return { started: true, abandoned: 'disarmed' };
      const extra = (() => { try { return deps.turnContext?.() || {}; } catch { return {}; } })();
      result = await live.runCommandTurn({ ...extra, source, liveEndpoint });
      log('[voice]', { event: 'turn_result', ok: !!(result && result.ok), reason: result && result.reason, disp: result && result.disposition, transcriptLen: (result && result.transcript && result.transcript.text || '').length });
      try { deps.onTurnResult?.(result, { source, liveEndpoint }); } catch (e) { log('[voice]', { event: 'turn_report_error', detail: String(e?.message ?? e).slice(0, 120) }); }
      return { started: true, result };
    } catch (e) {
      log('[voice]', { event: 'turn_error', detail: String(e?.message ?? e).slice(0, 160) });
      return { started: true, error: String(e?.message ?? e) };
    } finally {
      turnAbort = null;
      turnInFlight = false;
      // A MUTE USED AS THE COMMIT GESTURE STAYS A MUTE. main never releases an operator mute on
      // its own: the renderer (the dock's 'Muted' state) is the operator's only view of it, and
      // nothing there mirrors a main-side un-mute, so an auto-release would silently re-open the
      // mic to any 'Hey Solomon' while the UI still says Muted. Hands-free listening resumes only
      // through an explicit unmute (set-input-muted(false) / set-privacy-mute(false)).
      if (muteWasCommitGesture) {
        muteWasCommitGesture = false;
        if (inputMuted) log('[voice]', { event: 'input_mute_kept', reason: 'mute_commit_gesture_stays_muted' });
      }
      try { deps.onTurnSettled?.({ source, result }); } catch { /* observation only */ }
    }
  }

  /** Commit the in-flight utterance WITHOUT muting (solomon:voice:commit-utterance). */
  function requestCommit() {
    if (!captureActive) return { ok: false, reason: 'no_active_capture' };
    commitRequest = 'commit_request';
    log('[voice]', { event: 'commit_utterance_requested', voiceFrames });
    return { ok: true, pending: true };
  }

  /**
   * Legacy solomon:voice:set-input-muted. Muting while an utterance is being captured is
   * the operator saying "I'm finished — respond now" (commit gesture). Muting with no
   * capture is a plain input mute. Unmute re-opens the mic.
   */
  function setInputMuted(muted) {
    inputMuted = muted === true;
    let committing = false;
    if (inputMuted && captureActive) { commitRequest = 'mute'; muteWasCommitGesture = true; committing = true; }
    if (!inputMuted) muteWasCommitGesture = false;
    log('[voice]', { event: inputMuted ? 'input_muted' : 'input_unmuted', reason: 'operator', captureActive, commitRequested: committing });
    return { ok: true, inputMuted, committing };
  }

  /** Privacy mute: deaf. Never commits; an in-flight capture is abandoned, not sent. */
  function setPrivacyMute(muted) {
    inputMuted = muted === true;
    muteWasCommitGesture = false;
    let abandoned = false;
    if (inputMuted && captureActive) { abandonRequest = 'privacy_muted'; commitRequest = null; abandoned = true; }
    log('[voice]', { event: inputMuted ? 'privacy_muted' : 'privacy_unmuted', captureActive, abandoned });
    return { ok: true, inputMuted, abandoned };
  }

  function abortTurn(reason = 'voice_interrupt') {
    try { turnAbort?.abort(reason); } catch { /* */ }
  }

  function resetSession() { /* reserved: capture state is per-utterance */ }

  return {
    ingestFrame,
    noteFrameEnergy,
    captureUtterance,
    driveCommandTurn,
    requestCommit,
    setInputMuted,
    setPrivacyMute,
    abortTurn,
    resetSession,
    get inputMuted() { return inputMuted; },
    get captureActive() { return captureActive; },
    get turnInFlight() { return turnInFlight; },
    get turnSignal() { return turnAbort?.signal; },
    /** ms since the microphone last carried a conversational-level frame (Infinity if never). */
    msSinceRoomVoice() { return lastRoomVoiceMs ? Math.max(0, now() - lastRoomVoiceMs) : Number.POSITIVE_INFINITY; },
    diagnostics() {
      return { voiceFrames, peakRms, noiseFloor, lastActivityMs, lastVoiceMs, captureActive, turnInFlight, inputMuted };
    },
  };
}
