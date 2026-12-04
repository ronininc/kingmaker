// PER-TURN VOICE TRACE (pure, no Electron) — testable in isolation.
//
// voice-debug.log is a firehose: every FSM event, one flat line, impossible to read
// when the question is "why did THAT turn not answer?". This collapses a turn's event
// stream into ONE compact record stamped with the FURTHEST state the turn reached and
// the terminal reason, so a stall is legible at a glance
// ("ended at WAITING_FOR_RENDER_COMMIT / display_commit_timeout") instead of
// reconstructed from hundreds of lines.
//
// PRIVACY INVARIANT (matches the orchestrator's trace contract): this records the
// LENGTHS of transcript/answer, never their text, and never any PCM.

export const VOICE_TURN_PROGRESSION = [
  'STANDBY', 'ARMING', 'ARMED_LOCAL', 'WAKE_ACCEPTED', 'CAPTURING_COMMAND',
  'VAD_ACTIVE', 'TRANSCRIBING', 'TRANSCRIPT_REVIEW', 'SUBMITTING_GOVERNED_TURN',
  'WAITING_FOR_EVIDENCE', 'WAITING_FOR_RENDER_COMMIT', 'SYNTHESIZING', 'SPEAKING',
];

function rankOf(state) {
  const i = VOICE_TURN_PROGRESSION.indexOf(String(state || ''));
  return i < 0 ? -1 : i;
}

/**
 * @param {object} deps
 * @param {(record: object) => void} [deps.sink] - where a finalized per-turn record is written
 * @param {() => number} [deps.now] - clock (injectable for tests)
 */
export function createVoiceTurnRecorder({ sink = () => {}, now = () => Date.now() } = {}) {
  let currentTurn = null;
  let seq = 0;

  function finalize(outcome, terminalReason) {
    const turn = currentTurn;
    currentTurn = null;
    if (!turn) return null;
    const record = {
      turn: turn.id,
      startedAtMs: turn.startedAtMs,
      durationMs: now() - turn.startedAtMs,
      outcome, // 'completed' | 'stalled' | 'aborted' | 'failed'
      reachedState: turn.furthestState, // the FURTHEST point the turn got to
      endedAt: turn.lastState,
      stalledAt: outcome === 'completed' ? null : turn.furthestState,
      reason: terminalReason || turn.lastReason || null,
      route: turn.route || null,
      internetUsed: turn.internetUsed,
      transcriptChars: turn.transcriptChars, // length only — never the words
      answerChars: turn.answerChars,
      // e.g. 'timed-out' / 'deferred' / 'guardrail-explained': a spoken status line is not an answer,
      // so the readiness stats can tell a real completion from an honest "took too long".
      disposition: turn.disposition || null,
      speechRuntimes: [...turn.speechRuntimes],
      audiblePlaybackConfirmed: turn.audiblePlaybackConfirmed,
      events: turn.stateHits, // ordered states visited, for a quick replay
    };
    try { sink(record); } catch { /* observation must never break the pipeline */ }
    return record;
  }

  function record(e) {
    try {
      if (!e || typeof e !== 'object') return null;
      const to = e.to || e.state;
      // A turn BEGINS only on a GENUINE wake TRANSITION (e.to), never on the ambient state stamp (e.state).
      // The FSM parks in WAKE_ACCEPTED for the whole capture while main.mjs does the endpointing, so every
      // intra-capture event (speech_started / transcription.delta / speech_stopped / committed) carries
      // state:'WAKE_ACCEPTED' with no .to. Keying turn-start on `to` (which falls back to e.state) misread
      // each of those as a fresh wake and split ONE clean capture into 5-6 phantom "superseded_by_new_wake"
      // aborts — making a healthy turn look like the loop was cutting the operator off. onWakeEvent already
      // rejects any real duplicate wake during a capture, so a true supersession only ever arrives as e.to.
      if (e.to === 'WAKE_ACCEPTED' || e.type === 'wake.barge_in' || e.type === 'wake.recovered') {
        if (currentTurn) finalize('aborted', 'superseded_by_new_wake');
        seq += 1;
        currentTurn = {
          id: seq, startedAtMs: now(),
          furthestState: 'WAKE_ACCEPTED', lastState: to || 'WAKE_ACCEPTED', lastReason: null,
          stateHits: [], route: null, internetUsed: false, transcriptChars: 0, transcriptFinal: false, answerChars: 0, disposition: null, spoke: false,
          speechRuntimes: new Set(), audiblePlaybackConfirmed: false,
        };
      }
      const turn = currentTurn;
      if (!turn) return null; // events outside a turn (idle ARMED_LOCAL heartbeats) are ignored

      if (to) {
        turn.lastState = to;
        if (rankOf(to) > rankOf(turn.furthestState)) turn.furthestState = to;
        if (turn.stateHits[turn.stateHits.length - 1] !== to && rankOf(to) >= 0) turn.stateHits.push(to);
      }
      if (e.reason) turn.lastReason = e.reason;
      // LENGTHS. The orchestrator never emitted `segmentedTextLength` nor an 'answer*' event with a
      // textLength, so both counters read 0 on every turn — even completed ones. The final transcript
      // length rides on `stt.transcribed` (partials/deltas are only a floor until it arrives); the
      // spoken answer length rides on `governed.packet` as answerTextLength.
      const et = String(e.type || '');
      if (typeof e.segmentedTextLength === 'number') turn.transcriptChars = Math.max(turn.transcriptChars, e.segmentedTextLength);
      if (typeof e.textLength === 'number') {
        if (et === 'stt.transcribed') { turn.transcriptChars = e.textLength; turn.transcriptFinal = true; }
        else if (!turn.transcriptFinal && (et.startsWith('stt.') || et === 'input_audio_transcription.delta')) turn.transcriptChars = Math.max(turn.transcriptChars, e.textLength);
        else if (et.includes('answer')) turn.answerChars = Math.max(turn.answerChars, e.textLength);
      }
      if (typeof e.answerTextLength === 'number') turn.answerChars = Math.max(turn.answerChars, e.answerTextLength);
      if (typeof e.disposition === 'string' && e.disposition) turn.disposition = e.disposition;
      if (e.route) turn.route = e.route;
      if (e.internetUsed === true) turn.internetUsed = true;

      const t = String(e.type || '');
      if (t === 'playback.cue_end' && e.audible === true) {
        turn.audiblePlaybackConfirmed = true;
        if (typeof e.runtimeVersion === 'string') turn.speechRuntimes.add(e.runtimeVersion);
      }
      if (to === 'SPEAKING') turn.spoke = true;
      // A spoken turn that opens the follow-up HOT_WINDOW is COMPLETE: the narration
      // finished and the runtime is now listening for an OPTIONAL follow-up. The normal
      // success path is SPEAKING → HOT_WINDOW (not straight back to ARMED_LOCAL), so a
      // follow-up spoken inside that window would otherwise arrive at WAKE_ACCEPTED with
      // this turn still open and be recorded as aborted/superseded_by_new_wake — a false
      // failure that also undercounted the completed turns the readiness gate reads.
      // Finalize the spoken turn here so the follow-up starts a fresh turn cleanly.
      if (to === 'HOT_WINDOW' && turn.spoke) {
        return finalize('completed', turn.lastReason);
      }
      // An UNSPOKEN turn that returns to the open window was decided, not superseded: the addressee
      // check dropped it (not_addressed), asked "Did you mean me?" (address_check), or the operator
      // declined. Left open, the next capture recorded it as aborted/superseded_by_new_wake stalled
      // at TRANSCRIBING (live 2026-10-05, turns 2–6) — hiding the real reason.
      if (to === 'HOT_WINDOW') {
        return finalize('aborted', e.reason || turn.lastReason);
      }
      // TERMINAL: the turn spoke (completed), fell back to ARMED_LOCAL/STANDBY (aborted),
      // or failed into DEGRADED/ERROR or a governed/render failure event.
      if (to === 'ARMED_LOCAL' || to === 'STANDBY') {
        return finalize(turn.spoke ? 'completed' : 'aborted', turn.lastReason);
      }
      if (to === 'DEGRADED' || to === 'ERROR' || t.includes('governed_turn_failed') || t.includes('render_commit_failed') || t.startsWith('fail')) {
        return finalize('failed', e.reason || turn.lastReason || t);
      }
      return null;
    } catch {
      return null; // observation must never break the pipeline
    }
  }

  return { record, finalize, current: () => currentTurn };
}

// Translate a per-turn record into PLAIN ENGLISH — the operator asked "I can't even figure out
// what's going on." A state name like WAITING_FOR_RENDER_COMMIT is not an answer; this maps the
// furthest state + terminal reason to a cause and a concrete next step. Pure and deterministic so
// the surface (and its test) can rely on it.
export function diagnoseVoiceTurn(record) {
  const r = record || {};
  const state = String(r.stalledAt || r.reachedState || '');
  const reason = String(r.reason || '');
  if (r.outcome === 'completed') {
    return { category: 'ok', explanation: 'The turn was answered and spoken normally.', suggestion: '' };
  }
  if (r.outcome === 'aborted' && /^(?:not_addressed|address_check|address_declined)$/.test(reason)) {
    return {
      category: 'addressee',
      explanation: reason === 'address_check'
        ? 'Solomon heard the words but was not sure they were meant for it, so it asked "Did you mean me?" instead of acting.'
        : 'Solomon heard the words but decided they were not meant for it, so nothing ran.',
      suggestion: 'Start the command with "Solomon", or tap the mic to talk.',
    };
  }
  if (r.outcome === 'aborted') {
    return {
      category: 'aborted',
      explanation: reason.includes('superseded') ? 'A new wake word interrupted this turn before it finished.' : 'The turn ended before completing — usually no command was spoken after the wake word.',
      suggestion: 'Say the wake word, wait for the tone, then speak the command in one breath.',
    };
  }
  // outcome === 'failed' — locate WHERE it died.
  if (state === 'WAITING_FOR_RENDER_COMMIT' || reason.includes('render') || reason.includes('display_commit')) {
    return {
      category: 'render',
      explanation: 'The answer was ready but its on-screen evidence never confirmed it rendered, so Solomon held the voice (render-before-speak).',
      suggestion: 'The dashboard evidence surface did not acknowledge the render in time — check that the workspace view is open and the evidence panel is mounted.',
    };
  }
  if (state === 'SUBMITTING_GOVERNED_TURN' || state === 'WAITING_FOR_EVIDENCE' || reason.includes('governed_turn')) {
    return {
      category: 'backend',
      explanation: 'The command was transcribed but the backend turn failed or timed out before an answer came back.',
      suggestion: 'The server /api/conversation/turn did not return in time — check the backend is running and the reasoning model is warm.',
    };
  }
  if (state === 'TRANSCRIBING' || state === 'TRANSCRIPT_REVIEW') {
    return {
      category: 'transcription',
      explanation: 'Speech was captured but was not transcribed into a usable command.',
      suggestion: 'Check the STT runtime (whisper) is loaded; try speaking more slowly and closer to the mic.',
    };
  }
  if (state === 'WAKE_ACCEPTED' || state === 'CAPTURING_COMMAND' || state === 'VAD_ACTIVE' || reason.includes('vad') || reason.includes('no_speech')) {
    return {
      category: 'capture',
      explanation: 'Solomon heard the wake word but captured no usable speech afterwards.',
      suggestion: 'Speak the command right after the wake tone; if it never captures, the mic may have dropped — tap to re-arm.',
    };
  }
  if (state === 'DEGRADED' || reason.includes('degraded') || reason.includes('unavailable')) {
    return {
      category: 'degraded',
      explanation: 'The voice pipeline degraded — usually the wake runtime was still warming or a transport briefly failed.',
      suggestion: 'Tap to re-arm; the pipeline recovers from DEGRADED once the wake runtime finishes loading.',
    };
  }
  return { category: 'unknown', explanation: `The turn failed at ${state || 'an unknown stage'}${reason ? ` (${reason})` : ''}.`, suggestion: 'Open voice-turns.jsonl for the full per-turn trace.' };
}

// WHAT TO SAY WHEN A TURN FAILS. Every `{ ok:false }` turn result funnels through main's
// reportVoiceTurnResult; this decides the one short, honest line it speaks and shows. Pure so the
// mapping is tested (tests/voice-turn-recorder). A turn that heard a real request ALWAYS gets a
// spoken reason — a withheld or failed governed turn that ends in silence reads as "still working"
// (operator, 2026-10-01) or as "it ignored me" (2026-10-05). Mishears (no transcript) stay quiet.
export function turnFailureNotice(result) {
  const r = result || {};
  const reason = String(r.detail ?? r.reason ?? 'unknown');
  const explanation =
    r.ttsFailed ? 'My voice did not respond in time, so the answer is on screen instead.'
    : /_ungrounded$/.test(reason) ? 'I had an answer but could not back it up with a source, so I did not say it.'
    : /guardrail_unreachable|guardrail_failed|^no_packet:/.test(reason) ? 'I could not check the answer before speaking, so I held it back.'
    : /timed out|timeout/i.test(reason) ? 'That took too long and I stopped waiting.'
    // A 4xx is the request itself being refused (too short, malformed) — not an outage.
    : /^(?:governed|evaluation)_http:4\d\d/.test(reason) ? 'I could not take that request as it was said. Try saying it another way.'
    : /^governed_http|^evaluation_http/.test(reason) ? 'I could not reach my own reasoning service.'
    : /^no_packet/.test(reason) ? 'I did not get an answer back for that.'
    : /evaluation_no_answer/.test(reason) ? 'I did not produce an answer for that.'
    : /empty_text|no_transcript/.test(reason) ? 'I did not catch that.'
    : 'Something went wrong before I could answer.';
  const transcript = String((r.transcript && r.transcript.text) || '');
  return {
    reason,
    explanation,
    transcript,
    // WITHHELD is a governance decision working correctly; FAILED is a fault.
    kind: /_ungrounded$|guardrail|^no_packet:/.test(reason) ? 'WITHHELD' : 'FAILED',
    speak: transcript.trim().length > 0 && !r.ttsFailed && !/empty_text|no_transcript/.test(reason),
  };
}

// Parse a voice-turns.jsonl body → the last `limit` records (newest last). Tolerates a
// torn trailing line: a crash mid-append must never blind the reader to the turns before it.
// This is what the "why did my voice die?" surface reads — one line per turn, each already
// carrying its outcome, the furthest state reached, and the stall reason.
export function parseRecentVoiceTurns(fileText, limit = 20) {
  const records = [];
  for (const raw of String(fileText || '').split('\n')) {
    const line = raw.trim();
    if (!line) continue;
    try { records.push(JSON.parse(line)); } catch { /* skip a partially-written line */ }
  }
  return limit > 0 ? records.slice(-limit) : records;
}
