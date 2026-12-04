#!/usr/bin/env tsx
// SOLOMON MUST NOT ENROL ITS OWN VOICE AS THE PERSON IT IS TALKING TO.
//
// ── WHY THIS EXISTS ──────────────────────────────────────────────────────────
//
// Kokoro plays through `afplay`, a separate macOS process. Chromium's echo
// canceller only cancels what Chromium itself renders, so it holds no reference
// signal for Solomon's own speech and cannot remove it: the microphone hears the
// assistant through the speakers. `echoCancellation: true` is genuinely applied
// and genuinely useless against this particular echo.
//
// Something was nevertheless protecting the runtime — the speaker-consistency
// gate rejects voices unlike the addressed speaker, and Kokoro sounds nothing
// like the operator. But that was a SIDE EFFECT, not a decision, and it only
// covered sessions where the human happened to enrol first.
//
// The hole it did not cover: the pre-roll deliberately keeps buffering during
// SPEAKING so a barge-in's opening words are in hand, and the first voiceprint
// to reach an UNENROLLED session becomes the addressed speaker unconditionally.
// If that voiceprint is the echo, Solomon enrols itself and rejects the actual
// human as 'unrelated_voice' for the remainder of the session.
//
// These tests pin the behaviour that was already load-bearing, and the new rule
// that closes the hole.

import assert from 'node:assert/strict';
import { createSpeakerConsistencyGate } from '../../desktop/speaker-consistency.mjs';

/** A deterministic unit-length voiceprint. Distinct seeds ⇒ distinct speakers. */
function voiceprint(seed: number, dim = 32): number[] {
  const v: number[] = [];
  for (let i = 0; i < dim; i += 1) v.push(Math.sin((i + 1) * seed * 0.7331) + Math.cos((i + 1) * seed * 0.191));
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

const OPERATOR = voiceprint(1);
/** Same person, slightly different utterance — must still match. */
const OPERATOR_AGAIN = voiceprint(1).map((x, i) => x + (i % 5 === 0 ? 0.06 : -0.02));
const KOKORO = voiceprint(9);
const STRANGER = voiceprint(17);

function main(): void {
  let passed = 0;

  // ── THE BEHAVIOUR THAT WAS ALREADY LOAD-BEARING ────────────────────────────

  // SE-01: The first voice enrols, and the same voice continues.
  const g1 = createSpeakerConsistencyGate();
  const first = g1.evaluate(OPERATOR);
  assert.equal(first.accepted, true);
  assert.equal(first.enrolled, true);
  assert.equal(first.reason, 'enrolled_addressed_speaker');
  const again = g1.evaluate(OPERATOR_AGAIN);
  assert.equal(again.accepted, true, `same speaker must continue (sim ${again.similarity})`);
  console.log('PASS SE-01 the first voice enrols and the same voice continues');
  passed += 1;

  // SE-02: An unrelated voice is rejected. THIS is what has been incidentally
  // catching Solomon's own speech, and it is now pinned so a threshold change
  // cannot quietly remove the protection.
  const stranger = g1.evaluate(STRANGER);
  assert.equal(stranger.accepted, false, `a stranger must be rejected (sim ${stranger.similarity})`);
  assert.equal(stranger.reason, 'unrelated_voice');
  console.log('PASS SE-02 an unrelated voice is rejected — the incidental protection, pinned');
  passed += 1;

  // SE-03: And specifically, Kokoro's voice against an operator-enrolled session.
  const kokoroAfter = g1.evaluate(KOKORO);
  assert.equal(kokoroAfter.accepted, false, `Solomon's own voice must not pass (sim ${kokoroAfter.similarity})`);
  console.log('PASS SE-03 Solomon\'s own voice is rejected once the operator is enrolled');
  passed += 1;

  // ── THE HOLE THAT WAS OPEN ─────────────────────────────────────────────────

  // SE-04: THE DEFECT. Without the narration flag, the echo enrols — and this is
  // exactly what the old code did on every path.
  const unguarded = createSpeakerConsistencyGate();
  const poisoned = unguarded.evaluate(KOKORO);
  assert.equal(poisoned.enrolled, true, 'demonstrates the failure the flag prevents');
  const humanLockedOut = unguarded.evaluate(OPERATOR);
  assert.equal(humanLockedOut.accepted, false, 'and the actual human is then locked out');
  assert.equal(humanLockedOut.reason, 'unrelated_voice');
  console.log('PASS SE-04 demonstrates the poisoning: echo enrols first, human locked out');
  passed += 1;

  // SE-05: THE FIX. Audio captured while I was audible may NEVER enrol.
  const guarded = createSpeakerConsistencyGate();
  const blocked = guarded.evaluate(KOKORO, { capturedDuringNarration: true });
  assert.equal(blocked.accepted, false);
  assert.equal(blocked.enrolled, false);
  assert.equal(blocked.reason, 'enrollment_blocked_during_narration');
  assert.equal(guarded.enrolled, false, 'the session must remain unenrolled');
  console.log('PASS SE-05 narration-overlapped audio cannot enrol the addressed speaker');
  passed += 1;

  // SE-06: And the human can still enrol afterwards — the session is not bricked,
  // it is merely still waiting for a clean first utterance.
  const recovered = guarded.evaluate(OPERATOR);
  assert.equal(recovered.accepted, true);
  assert.equal(recovered.enrolled, true);
  console.log('PASS SE-06 the operator still enrols cleanly on the next utterance');
  passed += 1;

  // ── BARGE-IN MUST SURVIVE THE FIX ──────────────────────────────────────────

  // SE-07: THE ONE THAT MATTERS MOST. Once enrolled, narration-overlapped audio
  // is evaluated NORMALLY — otherwise this fix would silently kill barge-in,
  // which is the entire feature the pre-roll exists to serve.
  const live = createSpeakerConsistencyGate();
  live.evaluate(OPERATOR);
  const bargeIn = live.evaluate(OPERATOR_AGAIN, { capturedDuringNarration: true });
  assert.equal(bargeIn.accepted, true, `the operator interrupting must be heard (sim ${bargeIn.similarity})`);
  console.log('PASS SE-07 an enrolled operator can still barge in while Solomon speaks');
  passed += 1;

  // SE-08: While Solomon's own echo during that same window still does not pass.
  const echoDuring = live.evaluate(KOKORO, { capturedDuringNarration: true });
  assert.equal(echoDuring.accepted, false);
  console.log('PASS SE-08 the echo is still rejected in that same window');
  passed += 1;

  // ── THE DEGRADED PATH THAT CREATED THE HOLE ────────────────────────────────

  // SE-09: A failed speaker probe under the 'accept' policy leaves the session
  // UNENROLLED while still accepting the turn. That is the state in which the
  // next voiceprint — possibly the echo — would have enrolled.
  const degraded = createSpeakerConsistencyGate({ missingEmbeddingPolicy: 'accept' });
  const noProbe = degraded.evaluate(null);
  assert.equal(noProbe.accepted, true, 'degrades open by design');
  assert.equal(noProbe.enrolled, false);
  assert.equal(degraded.enrolled, false, 'THE SESSION IS STILL UNENROLLED — the hole');
  // And the guard covers it.
  assert.equal(degraded.evaluate(KOKORO, { capturedDuringNarration: true }).reason, 'enrollment_blocked_during_narration');
  console.log('PASS SE-09 a degraded-open first turn leaves the session unenrolled, and the guard still holds');
  passed += 1;

  // SE-10: The strict policy rejects a missing probe outright and never enrols.
  const strict = createSpeakerConsistencyGate({ missingEmbeddingPolicy: 'reject' });
  const rejected = strict.evaluate(null);
  assert.equal(rejected.accepted, false);
  assert.equal(rejected.reason, 'embedding_unavailable');
  assert.equal(strict.enrolled, false);
  console.log('PASS SE-10 the strict policy refuses a missing voiceprint and enrols nothing');
  passed += 1;

  // SE-11: reset() clears the session, and a fresh session is guarded again —
  // the flag is not a one-shot that lapses after the first use.
  live.reset();
  assert.equal(live.enrolled, false);
  assert.equal(live.evaluate(KOKORO, { capturedDuringNarration: true }).reason, 'enrollment_blocked_during_narration');
  console.log('PASS SE-11 the guard still applies after a session reset');
  passed += 1;

  // SE-12: Clean audio is unaffected — the default is the old behaviour exactly,
  // so nothing that worked before now needs a flag to keep working.
  const untouched = createSpeakerConsistencyGate();
  assert.equal(untouched.evaluate(OPERATOR).enrolled, true, 'no flag ⇒ unchanged behaviour');
  console.log('PASS SE-12 callers passing no context behave exactly as before');
  passed += 1;

  console.log(`\nself-echo-enrollment ${passed}/12`);
  if (passed !== 12) { console.error('INCOMPLETE'); process.exit(1); }
}

main();
