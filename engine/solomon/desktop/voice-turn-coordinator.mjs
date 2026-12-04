// Wake-event → voice-turn coordination, extracted from desktop/main.mjs
// (bridgeWakeToOrchestrator) so tests/voice-hands-free-loop can execute it.
//
// No Electron import. The orchestrator, the capture controller, the session hooks,
// the disarm poster and the speaker are injected.
//
// THE THREE SPOKEN CONTROLS (wake.interrupt_detected {action}, see wake_spotter.py):
//   stop       → interrupt and END the voice session.
//   go_quiet   → interrupt speech, KEEP the session, and NEVER un-mute anything.
//                (Before: go_quiet arrived as wake.accepted, which un-muted speech
//                output and opened a new session — the opposite of "go quiet".)
//   stand_down → interrupt + end the session, POST /api/control/disarm
//                {reason:'voice_keyword'} exactly once, then say "Standing down."
// All three are honoured while the microphone is privacy-muted and while the
// speech runtimes are still warming: a stop must always stop.
//
// BARGE-IN BY NAME. "Hey Solomon <new command>" while Solomon is speaking used to
// stop playback and then drop the command, because the old turn still held
// turnInFlight and driveCommandTurn returned early. Now the interrupt is followed
// by a bounded wait (≤ bargeWaitMs, default 1500 ms) for the superseded turn to
// unwind, then a 'barge_in' turn whose onset is merged from the pre-roll.

import { CONTROL_ACTION_BY_PHRASE } from './wake-keywords.mjs';

const CONTROL_ACTIONS = new Set(['stop', 'go_quiet', 'stand_down']);
/** States in which a wake by name is a barge-in (mirrors the orchestrator's self-trigger set). */
export const BARGE_IN_STATES = Object.freeze(new Set(['ACKNOWLEDGING', 'SYNTHESIZING', 'SPEAKING']));
export const STAND_DOWN_SPOKEN = 'Standing down.';
export const STAND_DOWN_SPOKEN_UNCONFIRMED = 'Standing down. I could not confirm the control switch is off, so check the screen.';
// A WAKE WHILE SPEECH IS STILL WARMING (live 2026-10-05: an 8 GB cold start took ~5 min to warm
// Kokoro; "Hey Solomon, use research and find out…" said at 21:25 was rejected as
// wake_rejected_warming with no trace, while the raw wake event told the screen "Listening to you —
// I am taking your command now"). The call is QUEUED instead: the screen says so honestly, and the
// moment speech is ready Solomon says it is ready and opens the capture — no second wake word.
export const QUEUED_WAKE_NOTICE = 'Still warming up — I heard you, and I will say when I am ready for your command.';
export const QUEUED_WAKE_READY_LINE = "I'm ready now. Go ahead and say your command again.";
export const QUEUED_WAKE_MAX_AGE_MS = 180000;

/**
 * The control action carried by a wake-sidecar event, or null for an ordinary wake.
 * Older packaged sidecars emitted go_quiet as wake.accepted and had no action field,
 * so the phrase id is honoured on either event type.
 */
export function controlActionFor(ev) {
  if (!ev || typeof ev !== 'object') return null;
  const byPhrase = CONTROL_ACTION_BY_PHRASE[ev.phraseId] || null;
  if (ev.event === 'wake.interrupt_detected') {
    if (CONTROL_ACTIONS.has(ev.action)) return ev.action;
    return byPhrase || 'stop';
  }
  if (ev.event === 'wake.accepted' && byPhrase) return byPhrase;
  return null;
}

/**
 * Load the WP6 owner-voice module, tolerating its absence. Returns the installed
 * owner-voice object, or null — in which case no attestation is ever minted and
 * every voice turn is unverified (fail closed on the server).
 */
export async function loadOwnerVoice(importModule, installArgs, log) {
  try {
    const mod = await importModule();
    if (!mod || typeof mod.installOwnerVoice !== 'function') throw new Error('installOwnerVoice_missing');
    const installed = await mod.installOwnerVoice(installArgs);
    return installed && typeof installed === 'object' ? installed : null;
  } catch (error) {
    try { log?.('[owner-voice]', { event: 'unavailable', reason: String(error?.code || error?.message || error).slice(0, 80) }); } catch { /* */ }
    return null;
  }
}

/**
 * Per-turn stage latency from orchestrator trace events:
 * wake→commit, commit→transcript, transcript→answer, answer→first audio.
 * Timing only — never transcript text.
 */
export function createStageLatencyTracker({ now = () => Date.now() } = {}) {
  let marks = null;
  const ms = (a, b) => (typeof a === 'number' && typeof b === 'number' && b >= a ? b - a : null);
  function observe(e) {
    if (!e || typeof e !== 'object') return;
    const t = now();
    const type = String(e.type || '');
    if (e.to === 'WAKE_ACCEPTED' || type === 'wake.barge_in') { marks = { wake: t }; return; }
    if (!marks) return;
    if (marks.commit == null && (type === 'input_audio_buffer.committed' || type === 'vad.speech_ended')) marks.commit = t;
    else if (marks.transcript == null && (type === 'stt.transcribed' || type === 'stt.rolling_reused' || type === 'stt.partial_promoted')) marks.transcript = t;
    else if (marks.answer == null && type === 'governed.packet') marks.answer = t;
    else if (marks.firstAudio == null && type === 'playback.cue_start') marks.firstAudio = t;
  }
  function snapshot() {
    if (!marks) return null;
    return {
      wakeToCommitMs: ms(marks.wake, marks.commit),
      commitToTranscriptMs: ms(marks.commit, marks.transcript),
      transcriptToAnswerMs: ms(marks.transcript, marks.answer),
      answerToFirstAudioMs: ms(marks.answer, marks.firstAudio),
    };
  }
  return { observe, snapshot, reset() { marks = null; } };
}

/**
 * @param {object} deps
 * @param {() => any} deps.getOrchestrator
 * @param {object} deps.capture                   the voice-capture-controller instance
 * @param {() => number} [deps.now]
 * @param {(ms:number) => Promise<void>} [deps.sleep]
 * @param {(tag:string, data:object) => void} [deps.log]
 * @param {() => boolean} [deps.isWarmReady]
 * @param {(muted:boolean, reason:string) => void} [deps.setSpeechMuted]
 * @param {() => boolean} [deps.isSessionActive]
 * @param {(info:object) => void} [deps.beginSession]
 * @param {(why:string) => void} [deps.endSession]
 * @param {() => boolean} [deps.addressWake]       addressing fusion; the wake word alone always addresses
 * @param {() => string} [deps.wakePhraseId]
 * @param {(reason:string) => Promise<{ok:boolean,status?:number}>} [deps.postDisarm]
 * @param {(text:string) => Promise<any>} [deps.speak]
 * @param {(channel:string, payload:object) => void} [deps.notifyRenderer]
 * @param {number} [deps.bargeWaitMs]
 * @param {number} [deps.standDownCooldownMs]
 * @param {number} [deps.queuedWakeMaxAgeMs]     how long a call made while warming stays runnable
 */
export function createVoiceTurnCoordinator(deps = {}) {
  const getOrchestrator = typeof deps.getOrchestrator === 'function' ? deps.getOrchestrator : () => null;
  const capture = deps.capture;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const sleep = typeof deps.sleep === 'function' ? deps.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (tag, data) => { try { deps.log?.(tag, data); } catch { /* diagnostics only */ } };
  const bargeWaitMs = Number.isFinite(deps.bargeWaitMs) ? deps.bargeWaitMs : 1500;
  const standDownCooldownMs = Number.isFinite(deps.standDownCooldownMs) ? deps.standDownCooldownMs : 2000;
  const queuedWakeMaxAgeMs = Number.isFinite(deps.queuedWakeMaxAgeMs) ? deps.queuedWakeMaxAgeMs : QUEUED_WAKE_MAX_AGE_MS;
  let standDownInFlight = null;
  let lastStandDownAtMs = -Infinity;
  let queuedWake = null; // { phraseId, origin, atMs } — the newest call made while speech was warming

  const sessionIds = (o) => ({ voiceSessionId: o.voiceSessionId, audioSessionId: o.audioSessionId });
  const notifyWake = (payload) => { try { deps.notifyRenderer?.('solomon:mic:wake-event', payload); } catch { /* renderer hint only */ } };
  const beginSessionIfIdle = (via, phraseId) => {
    if (deps.isSessionActive && !deps.isSessionActive()) {
      try { deps.beginSession?.({ via, phraseId }); } catch { /* */ }
    }
  };

  /** Hold a call made before speech is ready (latest wins) and tell the screen the truth about it. */
  function queueWarmingWake(phraseId, origin) {
    queuedWake = { phraseId, origin, atMs: now() };
    log('[session]', { event: 'wake_queued_warming', phraseId, origin });
    notifyWake({ event: 'wake.queued', reason: 'warming', phraseId, message: QUEUED_WAKE_NOTICE });
  }

  /**
   * Speech just became ready: run the queued call. Says it is ready FIRST (the prompt is not
   * command audio, so the pre-roll is cleared after it), then opens a wake capture whose words
   * count as called by name. A stale call is dropped, never run.
   */
  async function resumeQueuedWake({ readyLine = QUEUED_WAKE_READY_LINE } = {}) {
    const q = queuedWake;
    queuedWake = null;
    if (!q) return { resumed: false, reason: 'none' };
    const ageMs = now() - q.atMs;
    const drop = (reason) => {
      log('[session]', { event: 'queued_wake_dropped', reason, ageMs });
      notifyWake({ event: 'wake.queue_dropped', reason });
      return { resumed: false, reason, ageMs };
    };
    if (ageMs > queuedWakeMaxAgeMs) return drop('stale');
    const listening = (o) => !!o && (o.current === 'ARMED_LOCAL' || o.current === 'HOT_WINDOW') && !capture.turnInFlight && !capture.inputMuted;
    if (!listening(getOrchestrator())) return drop('busy');
    try { deps.setSpeechMuted?.(false, 'wake_word'); } catch { /* */ }
    beginSessionIfIdle('queued_wake', q.phraseId);
    try { await deps.speak?.(readyLine); } catch { /* speech is best-effort; the capture still opens */ }
    const o = getOrchestrator();
    // The operator may have woken it themselves while the prompt played: that turn wins.
    if (!listening(o)) return drop('superseded');
    try { o.clearPreRoll?.(); } catch { /* */ }
    const accepted = o.onWakeEvent({ phraseId: q.phraseId, audioSource: 'deferred_wake', ...sessionIds(o) });
    if (!accepted) return drop(`not_listening:${o.current}`);
    log('[session]', { event: 'queued_wake_resumed', ageMs, origin: q.origin });
    notifyWake({ event: 'wake.accepted', phraseId: q.phraseId, audioSource: 'deferred_wake' });
    const drive = capture.driveCommandTurn('wake');
    return { resumed: true, ageMs, drive };
  }

  /**
   * A name called while the last utterance was still being decided (the orchestrator deferred it).
   * Called when a turn settles: if that turn did not go ahead, open the capture for the NEWEST words
   * now — they followed the name, so they are already in the pre-roll and this capture merges them.
   */
  function resumeDeferredWake() {
    const o = getOrchestrator();
    const d = typeof o?.pendingDeferredWake === 'function' ? o.pendingDeferredWake() : null;
    if (!d) return { resumed: false, reason: 'none' };
    if (capture.turnInFlight || capture.inputMuted) return { resumed: false, reason: 'busy' };
    let opened = false;
    if (o.current === 'HOT_WINDOW') opened = o.hotWindowSpeech();
    else if (o.current === 'ARMED_LOCAL') opened = o.onWakeEvent({ phraseId: d.phraseId, audioSource: 'deferred_wake', ...sessionIds(o) });
    if (!opened) return { resumed: false, reason: `not_listening:${o.current}` };
    log('[session]', { event: 'deferred_wake_capture_opened', ageMs: now() - d.atMs, state: o.current });
    notifyWake({ event: 'wake.accepted', phraseId: d.phraseId, audioSource: 'deferred_wake' });
    const drive = capture.driveCommandTurn('session');
    return { resumed: true, drive };
  }

  async function startBargeTurn(detectedAtMs = now()) {
    // The superseded turn unwinds asynchronously (kill → exit → superseded return).
    // Wait for it — bounded — so the single-turn invariant holds.
    while (capture.turnInFlight) {
      if (now() - detectedAtMs >= bargeWaitMs) {
        log('[session]', { event: 'barge_turn_dropped', reason: 'prev_turn_stuck', waitedMs: now() - detectedAtMs });
        return { started: false, reason: 'prev_turn_stuck' };
      }
      await sleep(10);
    }
    const o = getOrchestrator();
    if (!o) return { started: false, reason: 'not_armed' };
    let opened = false;
    if (o.current === 'HOT_WINDOW') opened = o.hotWindowSpeech();
    else if (o.current === 'ARMED_LOCAL') {
      opened = o.onWakeEvent({ phraseId: deps.wakePhraseId?.() || 'hey_solomon', audioSource: 'barge_in', ...sessionIds(o) });
    }
    log('[session]', { event: 'barge_listen', latencyMs: now() - detectedAtMs, opened, state: o.current });
    if (!opened) return { started: false, reason: `not_listening:${o.current}` };
    const drive = capture.driveCommandTurn('barge_in');
    return { started: true, latencyMs: now() - detectedAtMs, drive };
  }

  async function standDown(reason = 'voice_keyword') {
    if (standDownInFlight) return standDownInFlight;
    if (now() - lastStandDownAtMs < standDownCooldownMs) {
      log('[control]', { event: 'stand_down_duplicate_ignored', reason });
      return { ok: true, duplicate: true };
    }
    lastStandDownAtMs = now();
    standDownInFlight = (async () => {
      try { deps.endSession?.('stand_down'); } catch { /* the disarm must still be posted */ }
      try { capture?.abortTurn?.('stand_down'); } catch { /* */ }
      let disarm = { ok: false, status: 0 };
      try { disarm = (await deps.postDisarm?.(reason)) || disarm; } catch (e) { disarm = { ok: false, status: 0, error: String(e?.message ?? e).slice(0, 80) }; }
      log('[control]', { event: 'stand_down', reason, disarmPosted: disarm.ok === true, status: disarm.status ?? null });
      try { await deps.speak?.(disarm.ok === true ? STAND_DOWN_SPOKEN : STAND_DOWN_SPOKEN_UNCONFIRMED); } catch { /* speech is best-effort */ }
      try { deps.notifyRenderer?.('solomon:control:stood-down', { reason, disarmed: disarm.ok === true }); } catch { /* */ }
      return { ok: true, disarm };
    })();
    try { return await standDownInFlight; } finally { standDownInFlight = null; }
  }

  function handleControl(action, ev) {
    const o = getOrchestrator();
    if (action === 'stop') {
      // "Solomon stop" is a global session control: interrupt everything and end the session.
      try { deps.endSession?.('voice_stop'); } catch { /* */ }
      return { handled: 'control', action };
    }
    if (action === 'go_quiet') {
      // Interrupt speech only. The session stays open and NOTHING is un-muted.
      let interrupted = false;
      if (o) {
        try { interrupted = o.onWakeEvent({ phraseId: 'solomon_go_quiet', action: 'stop_narration', detectedAtMs: now(), ...sessionIds(o) }) === true; } catch { /* */ }
      }
      log('[session]', { event: 'go_quiet', interrupted });
      return { handled: 'control', action, interrupted };
    }
    if (action === 'stand_down') {
      const done = standDown('voice_keyword');
      return { handled: 'control', action, done };
    }
    return { handled: 'ignored', reason: 'unknown_control' };
  }

  function handleWakeEvent(ev) {
    const o = getOrchestrator();
    if (!ev || !ev.event) return { handled: 'ignored', reason: 'no_event' };
    const action = controlActionFor(ev);
    if (action) {
      if (!o && action !== 'stand_down') return { handled: 'ignored', reason: 'not_armed' };
      return handleControl(action, ev);
    }
    if (ev.event !== 'wake.accepted') return { handled: 'ignored', reason: 'not_a_wake' };
    if (!o) return { handled: 'ignored', reason: 'not_armed' };
    // PRIVACY MUTE: the mic acts on nothing but the control keywords above.
    if (capture.inputMuted) {
      log('[session]', { event: 'wake_ignored_input_muted', phraseId: ev.phraseId });
      return { handled: 'ignored', reason: 'input_muted' };
    }
    if (deps.isWarmReady && !deps.isWarmReady()) {
      queueWarmingWake(ev.phraseId, 'wake');
      return { handled: 'queued', reason: 'warming' };
    }
    // A wake word always restores speech output ("Hey Solomon, mute" mutes after its
    // transcript resolves; the next wake makes the assistant audible again).
    try { deps.setSpeechMuted?.(false, 'wake_word'); } catch { /* */ }
    beginSessionIfIdle('wake_word', ev.phraseId);
    if (deps.addressWake && deps.addressWake() === false) return { handled: 'ignored', reason: 'not_addressed' };
    const barge = BARGE_IN_STATES.has(o.current);
    const detectedAtMs = now();
    const accepted = o.onWakeEvent({ phraseId: ev.phraseId, audioSource: ev.audioSource, sequence: ev.seq, ...sessionIds(o) });
    if (!accepted) {
      // Mid-decision the orchestrator keeps the call for the operator's next words (resumeDeferredWake).
      const deferred = typeof o.pendingDeferredWake === 'function' && !!o.pendingDeferredWake();
      if (deferred) log('[session]', { event: 'wake_deferred', state: o.current, phraseId: ev.phraseId });
      return { handled: 'wake', accepted: false, deferred };
    }
    // Only an ACCEPTED wake may tell the screen "taking your command" (main no longer forwards the
    // detector's raw wake.accepted, which also fired for rejected and warming wakes).
    notifyWake({ event: 'wake.accepted', phraseId: ev.phraseId, audioSource: ev.audioSource || 'microphone' });
    if (barge) {
      // The orchestrator already interrupted playback (wake.barge_in → requestInterrupt).
      const pending = startBargeTurn(detectedAtMs);
      return { handled: 'wake', accepted: true, barge: true, pending };
    }
    const drive = capture.driveCommandTurn('wake');
    return { handled: 'wake', accepted: true, barge: false, drive };
  }

  /**
   * Push-to-talk (the dock button / IPC): capture a command NOW without the wake word.
   * @param {{ origin?: string, recoverableDegraded?: boolean }} [opts] recoverableDegraded — main's
   *   "DEGRADED but the wake sidecar is ARMED" verdict: the tap is then an equal summon gesture.
   */
  function pushToTalk({ origin = 'ipc', recoverableDegraded = false } = {}) {
    const o = getOrchestrator();
    if (!o) { log('[ptt]', { event: 'ptt_reject', reason: 'NOT_ARMED' }); return { ok: false, reason: 'NOT_ARMED' }; }
    // Pressed WHILE a command is being captured: that is "take it now" — the same gesture as the
    // commit shortcut. It used to be rejected as BUSY:WAKE_ACCEPTED and the capture ran on (17.7 s,
    // live 2026-10-05) while the operator pressed to send.
    if (capture.captureActive) {
      const r = capture.requestCommit();
      log('[ptt]', { event: 'ptt_commit_capture', origin, ok: r?.ok === true });
      return { ok: r?.ok === true, committing: true };
    }
    if (deps.isWarmReady && !deps.isWarmReady()) {
      queueWarmingWake(deps.wakePhraseId?.() || 'hey_solomon', 'push_to_talk');
      log('[ptt]', { event: 'ptt_reject', reason: 'WARMING', queued: true });
      return { ok: false, reason: 'WARMING', queued: true, message: QUEUED_WAKE_NOTICE };
    }
    const s = o.current;
    if (s !== 'ARMED_LOCAL' && s !== 'HOT_WINDOW' && !recoverableDegraded) { log('[ptt]', { event: 'ptt_reject', reason: `BUSY:${s}` }); return { ok: false, reason: `BUSY:${s}` }; }
    // Tell the renderer capture is beginning (orb → listening) and mirror a wake event.
    notifyWake({ event: 'wake.accepted', phraseId: 'push_to_talk', audioSource: 'push_to_talk' });
    const accepted = o.onWakeEvent({ phraseId: deps.wakePhraseId?.() || 'hey_solomon', audioSource: 'push_to_talk', ...sessionIds(o) });
    if (!accepted) return { ok: false, reason: `trigger_rejected:${o.current}` };
    void capture.driveCommandTurn('push_to_talk');
    log('[ptt]', { event: 'ptt_started', origin });
    return { ok: true };
  }

  return { handleWakeEvent, standDown, startBargeTurn, pushToTalk, resumeQueuedWake, resumeDeferredWake, queuedWake: () => (queuedWake ? { ...queuedWake } : null) };
}
