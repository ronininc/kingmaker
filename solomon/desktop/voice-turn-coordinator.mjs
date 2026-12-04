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
 */
export function createVoiceTurnCoordinator(deps = {}) {
  const getOrchestrator = typeof deps.getOrchestrator === 'function' ? deps.getOrchestrator : () => null;
  const capture = deps.capture;
  const now = typeof deps.now === 'function' ? deps.now : () => Date.now();
  const sleep = typeof deps.sleep === 'function' ? deps.sleep : (ms) => new Promise((r) => setTimeout(r, ms));
  const log = (tag, data) => { try { deps.log?.(tag, data); } catch { /* diagnostics only */ } };
  const bargeWaitMs = Number.isFinite(deps.bargeWaitMs) ? deps.bargeWaitMs : 1500;
  const standDownCooldownMs = Number.isFinite(deps.standDownCooldownMs) ? deps.standDownCooldownMs : 2000;
  let standDownInFlight = null;
  let lastStandDownAtMs = -Infinity;

  const sessionIds = (o) => ({ voiceSessionId: o.voiceSessionId, audioSessionId: o.audioSessionId });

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
      log('[session]', { event: 'wake_rejected_warming', phraseId: ev.phraseId });
      return { handled: 'ignored', reason: 'warming' };
    }
    // A wake word always restores speech output ("Hey Solomon, mute" mutes after its
    // transcript resolves; the next wake makes the assistant audible again).
    try { deps.setSpeechMuted?.(false, 'wake_word'); } catch { /* */ }
    if (deps.isSessionActive && !deps.isSessionActive()) {
      try { deps.beginSession?.({ via: 'wake_word', phraseId: ev.phraseId }); } catch { /* */ }
    }
    if (deps.addressWake && deps.addressWake() === false) return { handled: 'ignored', reason: 'not_addressed' };
    const barge = BARGE_IN_STATES.has(o.current);
    const detectedAtMs = now();
    const accepted = o.onWakeEvent({ phraseId: ev.phraseId, audioSource: ev.audioSource, sequence: ev.seq, ...sessionIds(o) });
    if (!accepted) return { handled: 'wake', accepted: false };
    if (barge) {
      // The orchestrator already interrupted playback (wake.barge_in → requestInterrupt).
      const pending = startBargeTurn(detectedAtMs);
      return { handled: 'wake', accepted: true, barge: true, pending };
    }
    const drive = capture.driveCommandTurn('wake');
    return { handled: 'wake', accepted: true, barge: false, drive };
  }

  return { handleWakeEvent, standDown, startBargeTurn };
}
