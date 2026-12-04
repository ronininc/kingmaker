#!/usr/bin/env tsx
// ANYONE CAN INTERRUPT SOLOMON BY NAME.
//
// ── WHAT WAS WRONG ───────────────────────────────────────────────────────────
//
// Only the literal phrase "Solomon stop" could interrupt. Saying "Hey Solomon"
// while I was talking did NOTHING — every wake in SPEAKING/SYNTHESIZING
// was suppressed wholesale, because Kokoro plays through afplay past an echo
// canceller that has no reference for it, so Solomon hears itself and would
// re-trigger on its own voice.
//
// That bought self-trigger immunity at the price of nobody being able to barge
// in by name. The operator's merchant, mid-service, could not cut Solomon off.
//
// ── THE RULE NOW ─────────────────────────────────────────────────────────────
//
// I am an OPEN surface — a registered person and a complete stranger
// interrupt on the same terms. The voice-locked gate belongs to Kingmaker and is
// not built here.
//
// Suppression is now targeted rather than blanket: Solomon knows the exact words
// it is speaking, so it suppresses only when the phrase it heard is IN them.
// Deterministic, no model, no added latency — and barge-in latency is the whole
// feature.
//
// And solomon_go_quiet was in the shipped keyword list but routed nowhere: a
// wake word trained, packaged, and silently inert.

import assert from 'node:assert/strict';
import { PackagedSpeechOrchestrator } from '../../desktop/packaged-speech-orchestrator.mjs';

/** emit() builds { type, ...envelope, state } — the field is `type`, not `event`. */
type Ev = { type: string; state: string; [k: string]: unknown };

/** An orchestrator parked in a given state, with its event trace captured. */
function orchestrator(state: string, spokenText = '') {
  const events: Ev[] = [];
  const o = new PackagedSpeechOrchestrator({
    runners: {
      wake: {}, vad: { pushPcm() {}, start() {} }, stt: {}, governedTurn: {},
      render: {}, kokoro: {}, playback: { stop() {} },
    },
    clock: () => 1000,
    onEvent: (e: Ev) => events.push(e),
  });
  o.state = state;
  o.speakingCueText = spokenText;
  // Inbound validation needs a session; mirror what arming establishes.
  o.voiceSessionId = 'vs-1';
  o.audioSessionId = 'as-1';
  return { o, events };
}

const wake = (phraseId: string) => ({ phraseId, audioSource: 'microphone', voiceSessionId: 'vs-1', audioSessionId: 'as-1' });
const saw = (events: Ev[], name: string) => events.some((e) => e.type === name);

function main(): void {
  let passed = 0;

  // ── THE FIX ────────────────────────────────────────────────────────────────

  // WB-01: THE ONE THE OPERATOR ASKED FOR. "Hey Solomon" while I am
  // speaking now interrupts, instead of being swallowed.
  const a = orchestrator('SPEAKING', 'Your tomato supplier quoted forty one dollars a case.');
  const interrupted = a.o.onWakeEvent(wake('hey_solomon'));
  assert.equal(interrupted, true, 'the wake must be honoured, not suppressed');
  assert.ok(saw(a.events, 'wake.barge_in'), `expected wake.barge_in, got ${a.events.map((e) => e.type).join(', ')}`);
  assert.ok(!saw(a.events, 'wake.self_trigger_suppressed'), 'must not be suppressed');
  console.log('PASS WB-01 "Hey Solomon" during narration now interrupts instead of being swallowed');
  passed += 1;

  // WB-02: And during SYNTHESIZING too — I am committed to speaking but
  // has not started, and a person cutting in there should still land.
  const b = orchestrator('SYNTHESIZING', '');
  assert.equal(b.o.onWakeEvent(wake('hey_solomon')), true);
  assert.ok(saw(b.events, 'wake.barge_in'));
  console.log('PASS WB-02 a barge-in lands during SYNTHESIZING as well as SPEAKING');
  passed += 1;

  // WB-03: SOLOMON'S OWN VOICE IS STILL SUPPRESSED — but only when it is
  // demonstrably saying the phrase, not because it might be.
  const c = orchestrator('SPEAKING', 'Just say hey Solomon whenever you want me.');
  assert.equal(c.o.onWakeEvent(wake('hey_solomon')), false, 'Solomon said the phrase itself');
  assert.ok(saw(c.events, 'wake.self_trigger_suppressed'));
  const suppressed = c.events.find((e) => e.type === 'wake.self_trigger_suppressed')!;
  assert.equal(suppressed.matchedOwnSpeech, true, 'and it says WHY it was suppressed');
  console.log('PASS WB-03 a phrase I am actually saying is still suppressed, and says why');
  passed += 1;

  // WB-04: THE PRECISION THAT MAKES IT USABLE. Kokoro says "Solomon" constantly.
  // Keying on the bare name would re-suppress nearly every interrupt, so the
  // WHOLE phrase must match.
  const d = orchestrator('SPEAKING', 'I am ready. I have finished the render.');
  assert.equal(d.o.onWakeEvent(wake('hey_solomon')), true, 'saying "Solomon" is not saying "hey Solomon"');
  assert.ok(saw(d.events, 'wake.barge_in'));
  console.log('PASS WB-04 Solomon saying its own name does not block a barge-in');
  passed += 1;

  // ── THE INERT WAKE WORD ────────────────────────────────────────────────────

  // WB-05: solomon_go_quiet is in the shipped keyword list and previously routed
  // NOWHERE — trained, packaged, and doing nothing.
  for (const phrase of ['solomon_stop', 'solomon_go_quiet']) {
    const e = orchestrator('SPEAKING', '');
    assert.equal(e.o.onWakeEvent(wake(phrase)), true, `${phrase} must interrupt`);
    assert.ok(!saw(e.events, 'wake.self_trigger_suppressed'), `${phrase} must never be suppressed`);
  }
  console.log('PASS WB-05 both stop phrases interrupt — solomon_go_quiet was previously inert');
  passed += 1;

  // WB-06: A stop phrase is honoured even while I am saying it. "Stop"
  // must never be conditional; if the operator says it, everything stops.
  const f = orchestrator('SPEAKING', 'You can always say solomon stop to cut me off.');
  assert.equal(f.o.onWakeEvent(wake('solomon_stop')), true, 'stop is unconditional');
  assert.ok(!saw(f.events, 'wake.self_trigger_suppressed'));
  console.log('PASS WB-06 a stop phrase is honoured even while I am saying it');
  passed += 1;

  // ── OPEN SURFACE ───────────────────────────────────────────────────────────

  // WB-07: NO IDENTITY IS CONSULTED on the interrupt path. I am open —
  // a merchant, a colleague and a stranger interrupt on identical terms. The
  // voice-locked gate belongs to Kingmaker, and there is nothing here to lock.
  const g = orchestrator('SPEAKING', 'Reading four sources now.');
  const unknownSpeaker = g.o.onWakeEvent({ ...wake('hey_solomon'), audioSource: 'unrecognised-person' });
  assert.equal(unknownSpeaker, true, 'an unregistered voice interrupts on the same terms');
  const bargeEvent = g.events.find((e) => e.type === 'wake.barge_in')!;
  const forbidden = /"(allowed|permitted|authori[sz]ed|denied|registered|trusted)"/i;
  assert.ok(!forbidden.test(JSON.stringify(bargeEvent)), `the interrupt path consults no identity: ${JSON.stringify(bargeEvent)}`);
  console.log('PASS WB-07 an unregistered voice interrupts on identical terms — no identity is consulted');
  passed += 1;

  // ── NOTHING ELSE MOVED ─────────────────────────────────────────────────────

  // WB-08: A wake while ARMED still starts a capture rather than interrupting —
  // the ordinary path is untouched.
  const h = orchestrator('ARMED_LOCAL', '');
  assert.equal(h.o.onWakeEvent(wake('hey_solomon')), true);
  assert.equal(h.o.state, 'WAKE_ACCEPTED', 'a normal wake still opens a capture');
  assert.ok(!saw(h.events, 'wake.barge_in'), 'and is not reported as a barge-in');
  console.log('PASS WB-08 an ordinary wake while armed still starts a capture');
  passed += 1;

  // WB-09: A stale cue text must not keep suppressing after I stop saying
  // it — that would be the old blanket behaviour returning through the back door.
  const i = orchestrator('SPEAKING', 'Just say hey Solomon whenever you want me.');
  assert.equal(i.o.onWakeEvent(wake('hey_solomon')), false, 'suppressed while saying it');
  i.o.speakingCueText = '';
  const after = orchestrator('SPEAKING', '');
  assert.equal(after.o.onWakeEvent(wake('hey_solomon')), true, 'and honoured once the cue has passed');
  console.log('PASS WB-09 suppression ends with the cue, it does not linger');
  passed += 1;

  // WB-10: The counters distinguish the two outcomes, so a room where barge-in
  // is not working can be diagnosed from the trace rather than guessed at.
  const j = orchestrator('SPEAKING', 'Reading four sources.');
  j.o.onWakeEvent(wake('hey_solomon'));
  const k = orchestrator('SPEAKING', 'Say hey Solomon to wake me.');
  k.o.onWakeEvent(wake('hey_solomon'));
  assert.equal(j.o.counters.bargeInByName, 1);
  assert.equal(k.o.counters.selfTriggerSuppressed, 1);
  console.log('PASS WB-10 barge-ins and self-triggers are counted separately');
  passed += 1;

  console.log(`\nwake-barge-in ${passed}/10`);
  if (passed !== 10) { console.error('INCOMPLETE'); process.exit(1); }
}

main();
