// VOICE-TURN-RECORDER — proves the per-turn voice trace makes a stall legible.
//
// The operator's complaint is "the voice is so broken I can't even figure out what's
// going on." The firehose log can't answer "why did THAT turn not answer?". This
// recorder collapses a turn into one record stamped with the furthest state reached
// and the terminal reason. These assertions prove: a completed turn reads 'completed';
// a turn that dies mid-flight reads 'failed' AND names the exact state it stalled at;
// idle events outside a turn produce nothing; and no transcript/answer TEXT is ever
// recorded (only lengths) — the privacy invariant.

import assert from 'node:assert/strict';
// @ts-expect-error — plain .mjs module, no types
import { createVoiceTurnRecorder, parseRecentVoiceTurns, diagnoseVoiceTurn } from '../../desktop/voice-turn-recorder.mjs';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

// A monotonic injected clock so durationMs is deterministic.
function fixedClock(): () => number {
  let t = 1_000;
  return () => (t += 10);
}

function main(): void {
  // ── VTR-01: a turn that reaches SPEAKING and returns to ARMED_LOCAL is 'completed'. ──
  {
    const records: any[] = [];
    const r = createVoiceTurnRecorder({ sink: (rec) => records.push(rec), now: fixedClock() });
    for (const to of ['WAKE_ACCEPTED', 'CAPTURING_COMMAND', 'VAD_ACTIVE', 'TRANSCRIBING',
      'SUBMITTING_GOVERNED_TURN', 'WAITING_FOR_EVIDENCE', 'WAITING_FOR_RENDER_COMMIT', 'SYNTHESIZING', 'SPEAKING']) {
      r.record({ type: 'transition', to });
    }
    r.record({ type: 'transition', to: 'ARMED_LOCAL', reason: 'turn_complete' });
    check('VTR-01 a full turn ending back at ARMED_LOCAL records exactly one completed record',
      records.length === 1 && records[0].outcome === 'completed');
    check('VTR-01b a completed turn has no stall point and reached SPEAKING',
      records[0].stalledAt === null && records[0].reachedState === 'SPEAKING');
  }

  // ── VTR-02: a turn that dies mid-render reads 'failed' and names WHERE it stalled. ──
  {
    const records: any[] = [];
    const r = createVoiceTurnRecorder({ sink: (rec) => records.push(rec), now: fixedClock() });
    r.record({ type: 'transition', to: 'WAKE_ACCEPTED' });
    r.record({ type: 'transition', to: 'SUBMITTING_GOVERNED_TURN' });
    r.record({ type: 'transition', to: 'WAITING_FOR_RENDER_COMMIT' });
    // The render never commits → the orchestrator falls to DEGRADED.
    r.record({ type: 'transition', to: 'DEGRADED', reason: 'display_commit_timeout' });
    check('VTR-02 a stalled turn records one failed record', records.length === 1 && records[0].outcome === 'failed');
    check('VTR-02b the failed record names the exact stall state + reason',
      records[0].stalledAt === 'WAITING_FOR_RENDER_COMMIT' && records[0].reason === 'display_commit_timeout');
  }

  // ── VTR-03: events with no active turn (idle ARMED_LOCAL heartbeats) record nothing. ──
  {
    const records: any[] = [];
    const r = createVoiceTurnRecorder({ sink: (rec) => records.push(rec), now: fixedClock() });
    r.record({ type: 'transition', to: 'ARMED_LOCAL', reason: 'idle' });
    r.record({ type: 'wake.ready', state: 'ARMING' });
    check('VTR-03 idle events outside a turn produce no record', records.length === 0);
  }

  // ── VTR-04: PRIVACY — transcript/answer TEXT is never captured, only lengths. ──
  {
    const records: any[] = [];
    const r = createVoiceTurnRecorder({ sink: (rec) => records.push(rec), now: fixedClock() });
    r.record({ type: 'transition', to: 'WAKE_ACCEPTED' });
    r.record({ type: 'input_audio_transcription.delta', to: 'TRANSCRIBING', segmentedTextLength: 42, text: 'THE ACTUAL SECRET WORDS' });
    r.record({ type: 'answer.ready', to: 'SYNTHESIZING', textLength: 128, text: 'THE ACTUAL ANSWER PROSE', route: 'question', internetUsed: true });
    r.record({ type: 'transition', to: 'SPEAKING' });
    r.record({ type: 'transition', to: 'ARMED_LOCAL' });
    const rec = records[0];
    const serialized = JSON.stringify(rec);
    check('VTR-04 the record carries transcript/answer LENGTHS', rec.transcriptChars === 42 && rec.answerChars === 128);
    check('VTR-04b the record carries route + internetUsed for debugging', rec.route === 'question' && rec.internetUsed === true);
    check('VTR-04c NO raw transcript or answer TEXT is ever serialized (privacy invariant)',
      !serialized.includes('SECRET WORDS') && !serialized.includes('ANSWER PROSE'));
  }

  // ── VTR-05: a new wake mid-turn finalizes the prior turn as aborted (no lost turns). ──
  {
    const records: any[] = [];
    const r = createVoiceTurnRecorder({ sink: (rec) => records.push(rec), now: fixedClock() });
    r.record({ type: 'transition', to: 'WAKE_ACCEPTED' });
    r.record({ type: 'transition', to: 'CAPTURING_COMMAND' });
    r.record({ type: 'wake.barge_in', to: 'WAKE_ACCEPTED' }); // a second wake before the first finished
    r.record({ type: 'transition', to: 'SPEAKING' });
    r.record({ type: 'transition', to: 'ARMED_LOCAL' });
    check('VTR-05 two turns are recorded (the interrupted one is not lost)', records.length === 2);
    check('VTR-05b the interrupted turn reads aborted, the second completed',
      records[0].outcome === 'aborted' && records[1].outcome === 'completed');
  }

  // ── VTR-08: a spoken turn entering the HOT_WINDOW is completed; a follow-up spoken
  // inside/after that window is a FRESH turn, never an aborted/superseded one. ──
  {
    const records: any[] = [];
    const r = createVoiceTurnRecorder({ sink: (rec) => records.push(rec), now: fixedClock() });
    r.record({ type: 'transition', to: 'WAKE_ACCEPTED' });
    r.record({ type: 'transition', to: 'SPEAKING' });
    r.record({ type: 'transition', to: 'HOT_WINDOW' }); // narration finished; follow-up window opens
    check('VTR-08 a spoken turn that enters the hot window records as completed',
      records.length === 1 && records[0].outcome === 'completed' && records[0].reachedState === 'SPEAKING');
    // A normal follow-up wake now starts a NEW turn instead of aborting the completed one.
    r.record({ type: 'transition', to: 'WAKE_ACCEPTED' });
    r.record({ type: 'transition', to: 'SPEAKING' });
    r.record({ type: 'transition', to: 'ARMED_LOCAL' });
    check('VTR-08b a follow-up after the hot window is a fresh completed turn, not superseded',
      records.length === 2 && records[1].outcome === 'completed' && records[0].reason !== 'superseded_by_new_wake');
  }

  // ── VTR-06: the reader (what the operator-facing surface consumes). ──
  {
    const jsonl = [
      JSON.stringify({ turn: 1, outcome: 'failed', reachedState: 'WAITING_FOR_RENDER_COMMIT' }),
      JSON.stringify({ turn: 2, outcome: 'completed', reachedState: 'SPEAKING' }),
      '{ this line is torn by a crash mid-write', // must be skipped, not throw
      JSON.stringify({ turn: 3, outcome: 'aborted', reachedState: 'VAD_ACTIVE' }),
    ].join('\n') + '\n';
    const all = parseRecentVoiceTurns(jsonl, 20);
    check('VTR-06 the reader parses every intact line and skips a torn one', all.length === 3 && all[0].turn === 1 && all[2].turn === 3);
    const lastTwo = parseRecentVoiceTurns(jsonl, 2);
    check('VTR-06b the reader returns the last N turns, newest last', lastTwo.length === 2 && lastTwo[0].turn === 2 && lastTwo[1].turn === 3);
    check('VTR-06c an empty/absent log reads as no turns, not an error', parseRecentVoiceTurns('', 20).length === 0);
  }

  // ── VTR-07: diagnosis translates a stall into a plain-English cause + fix. ──
  {
    const render = diagnoseVoiceTurn({ outcome: 'failed', stalledAt: 'WAITING_FOR_RENDER_COMMIT', reason: 'display_commit_timeout' });
    check('VTR-07 a render stall is diagnosed as a render/evidence problem', render.category === 'render' && /render/i.test(render.explanation) && render.suggestion.length > 0);
    const backend = diagnoseVoiceTurn({ outcome: 'failed', stalledAt: 'SUBMITTING_GOVERNED_TURN', reason: 'governed_turn_failed' });
    check('VTR-07b a governed-turn stall is diagnosed as a backend problem', backend.category === 'backend');
    const capture = diagnoseVoiceTurn({ outcome: 'failed', stalledAt: 'VAD_ACTIVE', reason: 'vad_no_speech' });
    check('VTR-07c a no-speech stall is diagnosed as a capture problem', capture.category === 'capture');
    const ok = diagnoseVoiceTurn({ outcome: 'completed', reachedState: 'SPEAKING' });
    check('VTR-07d a completed turn diagnoses as ok with no suggestion', ok.category === 'ok' && ok.suggestion === '');
  }

  // ── VTR-09: provider identity and audible proof require a successful cue end. ──
  {
    const records: any[] = [];
    const r = createVoiceTurnRecorder({ sink: (rec) => records.push(rec), now: fixedClock() });
    r.record({ type: 'transition', to: 'WAKE_ACCEPTED' });
    r.record({ type: 'transition', to: 'SPEAKING' });
    r.record({ type: 'playback.cue_end', state: 'SPEAKING', runtimeVersion: 'voice-tts-nim', audible: true });
    r.record({ type: 'transition', to: 'HOT_WINDOW', reason: 'narration_complete' });
    check('VTR-09 audible NIM cue completion records its provider and playback receipt',
      records.length === 1 && records[0].audiblePlaybackConfirmed === true
      && JSON.stringify(records[0].speechRuntimes) === JSON.stringify(['voice-tts-nim']));
  }

  const unprovenEvents = [
    { label: 'state-only SPEAKING', events: [
      { type: 'transition', to: 'SPEAKING', runtimeVersion: 'voice-tts-nim', audible: true },
    ] },
    { label: 'acknowledgement-only', events: [
      { type: 'transition', to: 'ACKNOWLEDGING', runtimeVersion: 'voice-tts-nim', audible: true },
      { type: 'transition', to: 'SUBMITTING_GOVERNED_TURN' },
    ] },
    { label: 'inaudible cue completion', events: [
      { type: 'transition', to: 'SPEAKING' },
      { type: 'playback.cue_end', state: 'SPEAKING', runtimeVersion: 'voice-tts-nim', audible: false },
    ] },
  ];
  for (const scenario of unprovenEvents) {
    const records: any[] = [];
    const r = createVoiceTurnRecorder({ sink: (rec) => records.push(rec), now: fixedClock() });
    r.record({ type: 'transition', to: 'WAKE_ACCEPTED' });
    for (const event of scenario.events) r.record(event);
    r.record({ type: 'transition', to: 'ARMED_LOCAL' });
    check(`VTR-10 ${scenario.label} cannot manufacture provider or playback proof`,
      records.length === 1 && records[0].audiblePlaybackConfirmed === false
      && records[0].speechRuntimes.length === 0);
  }

  console.log(`\nvoice-turn-recorder ${passed}/23`);
  if (passed !== 23) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== VOICE-TURN-RECORDER: PASS ===');
}

main();
