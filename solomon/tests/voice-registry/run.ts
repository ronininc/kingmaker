#!/usr/bin/env tsx
// A REGISTRY OF WHO IS SPEAKING — for ROUTING, never for permission.
//
// The operator's locked rule: Solomon's speaker identification is
// personalise-only and never gates an action. The fail-closed authorization gate
// belongs to Kingmaker and does not live here. So the first test asserts a
// NEGATIVE — that there is no permission field anywhere in this module's output
// — because the day someone adds `allowed: true` is the day the distinction dies
// quietly, and a comment will not stop it.
//
// The registry exists because first-voice-wins was a bug. The session gate
// enrolled whoever spoke first, and with Kokoro playing through afplay past an
// echo canceller that has no reference for it, the first voice could be Solomon.
// Registering known voices up front — including Solomon's own, as SELF — removes
// the guess entirely.

import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createVoiceRegistry, createCalibration,
  MATCH_THRESHOLD, SELF_MATCH_THRESHOLD, CALIBRATION_SAMPLES,
} from '../../desktop/voice-registry.mjs';
import { createSpeakerConsistencyGate } from '../../desktop/speaker-consistency.mjs';

/** Deterministic unit-length voiceprints. Distinct seeds ⇒ distinct voices. */
function voiceprint(seed: number, dim = 32): number[] {
  const v: number[] = [];
  for (let i = 0; i < dim; i += 1) v.push(Math.sin((i + 1) * seed * 0.7331) + Math.cos((i + 1) * seed * 0.191));
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}
/** Same voice, a different utterance. */
const vary = (v: number[], k = 0.05) => {
  const out = v.map((x, i) => x + (i % 4 === 0 ? k : -k / 2));
  const n = Math.sqrt(out.reduce((s, x) => s + x * x, 0)) || 1;
  return out.map((x) => x / n);
};

const ROBBIE = voiceprint(1);
const PARTNER = voiceprint(5);
const KOKORO = voiceprint(9);
const TELEVISION = voiceprint(23);

function main(): void {
  let passed = 0;
  const tmp = mkdtempSync(join(tmpdir(), 'solomon-registry-'));
  // Each registry gets its OWN file. Sharing one path let entries accumulate
  // across cases, and the duplicate-entry assertion caught it — a shared fixture
  // is a test that measures the tests before it.
  let seq = 0;
  const freshPath = () => join(tmp, `registry-${seq += 1}.json`);
  const reg = (at = freshPath()) => createVoiceRegistry({ path: at, now: () => '2026-07-26T12:00:00.000Z' });
  /** The persistence cases deliberately share one file. */
  const path = join(tmp, 'persistent.json');

  // ── THE DOCTRINE BOUNDARY ──────────────────────────────────────────────────

  // VR-01: THE ONE THAT MATTERS MOST. Nothing this module returns can be used as
  // a permission check, because nothing resembling one exists in it.
  const r0 = reg();
  r0.register({ label: 'Robbie', kind: 'PERSON', embeddings: [ROBBIE, vary(ROBBIE), vary(ROBBIE, 0.03)] });
  const identified = r0.identify(vary(ROBBIE, 0.02));
  const listed = r0.list();
  const forbidden = /"(allowed|permitted|authori[sz]ed|trusted|role|admin|canAct|grant)"/i;
  assert.ok(!forbidden.test(JSON.stringify(identified)), `identify() must expose no permission field: ${JSON.stringify(identified)}`);
  assert.ok(!forbidden.test(JSON.stringify(listed)), `list() must expose no permission field: ${JSON.stringify(listed)}`);
  assert.equal((identified as Record<string, unknown>).accepted, undefined, 'identify must not make the decision for its caller');
  console.log('PASS VR-01 the registry exposes identity only — no permission field exists to misuse');
  passed += 1;

  // VR-02: An unregistered voice is UNKNOWN, not refused. "Unknown" is a routing
  // fact; "forbidden" would be an authorization claim this module may not make.
  const stranger = r0.identify(TELEVISION);
  assert.equal(stranger.kind, 'UNKNOWN');
  assert.match(stranger.reason, /no_registered_voice_matched/);
  assert.ok(!/denied|forbidden|reject/i.test(stranger.reason), stranger.reason);
  console.log('PASS VR-02 an unregistered voice is UNKNOWN, never "denied"');
  passed += 1;

  // ── RECOGNITION ────────────────────────────────────────────────────────────

  // VR-03: A registered person is recognised across utterances.
  assert.equal(identified.kind, 'PERSON');
  assert.equal(identified.label, 'Robbie');
  assert.ok((identified.similarity ?? 0) >= MATCH_THRESHOLD, `sim ${identified.similarity}`);
  console.log(`PASS VR-03 a registered person is recognised (sim ${identified.similarity?.toFixed(3)})`);
  passed += 1;

  // VR-04: SOLOMON'S OWN VOICE IS A REGISTERED IDENTITY. This is the whole point
  // — the echo is now rejected because we know what it is, not because it
  // happens to sound unlike anyone.
  const r1 = reg();
  r1.register({ label: 'Solomon', kind: 'SELF', embeddings: [KOKORO, vary(KOKORO), vary(KOKORO, 0.03)] });
  const echo = r1.identify(vary(KOKORO, 0.02));
  assert.equal(echo.kind, 'SELF');
  assert.equal(echo.reason, 'solomon_own_voice');
  assert.equal(r1.hasSelf, true);
  console.log('PASS VR-04 Solomon\'s own voice is registered and identified as SELF');
  passed += 1;

  // VR-05: SELF is matched at a lower bar than a person, deliberately. Failing to
  // spot the echo means acting on your own words; over-spotting costs one
  // repeated sentence. The cheap failure is the one to prefer.
  assert.ok(SELF_MATCH_THRESHOLD < MATCH_THRESHOLD, 'SELF must be easier to match than a person');
  console.log(`PASS VR-05 SELF matches at ${SELF_MATCH_THRESHOLD} vs ${MATCH_THRESHOLD} for a person`);
  passed += 1;

  // VR-06: Two registered people are told apart.
  const r2 = reg();
  r2.register({ label: 'Robbie', kind: 'PERSON', embeddings: [ROBBIE, vary(ROBBIE)] });
  r2.register({ label: 'Partner', kind: 'PERSON', embeddings: [PARTNER, vary(PARTNER)] });
  assert.equal(r2.identify(vary(ROBBIE, 0.02)).label, 'Robbie');
  assert.equal(r2.identify(vary(PARTNER, 0.02)).label, 'Partner');
  console.log('PASS VR-06 two registered people are told apart');
  passed += 1;

  // ── CALIBRATION ────────────────────────────────────────────────────────────

  // VR-07: Calibration collects several samples — one utterance carries that
  // moment's mood and distance; a centroid is what still matches next week.
  const cal = createCalibration();
  assert.equal(cal.remaining, CALIBRATION_SAMPLES);
  assert.equal(cal.add(ROBBIE).accepted, true);
  assert.equal(cal.add(vary(ROBBIE)).accepted, true);
  const last = cal.add(vary(ROBBIE, 0.03));
  assert.equal(last.accepted, true);
  assert.equal(cal.complete, true);
  console.log(`PASS VR-07 calibration completes after ${CALIBRATION_SAMPLES} coherent samples`);
  passed += 1;

  // VR-08: A DIFFERENT VOICE MID-CALIBRATION IS REFUSED. Otherwise the centroid
  // matches neither person and the operator gets a registered voice that never
  // recognises anyone, with no clue why.
  const cal2 = createCalibration();
  cal2.add(ROBBIE);
  const intruder = cal2.add(TELEVISION);
  assert.equal(intruder.accepted, false);
  assert.match(intruder.reason!, /did not sound like the same voice/i);
  assert.equal(cal2.collected, 1, 'the bad sample is not kept');
  console.log('PASS VR-08 a different voice mid-calibration is refused, not averaged in');
  passed += 1;

  // VR-09: A calibration short of the target still registers, flagged provisional
  // — a failed calibration must not leave the operator with nothing.
  const r3 = reg();
  const thin = r3.register({ label: 'Quick', kind: 'PERSON', embeddings: [ROBBIE] });
  assert.equal(thin.ok, true);
  assert.equal(thin.provisional, true);
  console.log('PASS VR-09 a short calibration registers but is flagged provisional');
  passed += 1;

  // VR-10: Re-calibrating REPLACES rather than blends — you re-run it because the
  // old print was wrong, and folding it in preserves the problem.
  const r4 = reg();
  r4.register({ label: 'Robbie', kind: 'PERSON', embeddings: [TELEVISION, TELEVISION] });
  const redo = r4.register({ label: 'Robbie', kind: 'PERSON', embeddings: [ROBBIE, vary(ROBBIE), vary(ROBBIE, 0.03)] });
  assert.equal(redo.replaced, true);
  assert.equal(r4.identify(vary(ROBBIE, 0.02)).label, 'Robbie', 'the corrected print now matches');
  assert.equal(r4.identify(TELEVISION).kind, 'UNKNOWN', 'and the bad one is gone, not blended');
  assert.equal(r4.size, 1, 'no duplicate entry');
  console.log('PASS VR-10 re-calibration replaces the old print instead of blending it');
  passed += 1;

  // ── BIOMETRIC DATA ─────────────────────────────────────────────────────────

  // VR-11: Voiceprints persist across processes, and RAW PRINTS NEVER LEAVE the
  // module — list() returns labels and counts only.
  const persistent = reg(path);
  persistent.register({ label: 'Robbie', kind: 'PERSON', embeddings: [ROBBIE, vary(ROBBIE), vary(ROBBIE, 0.03)] });
  assert.ok(existsSync(path), 'the registry persisted');
  const reopened = reg(path);
  assert.equal(reopened.identify(vary(ROBBIE, 0.02)).label, 'Robbie', 'survives a reopen');
  assert.ok(!JSON.stringify(reopened.list()).includes('centroid'), 'list() must not emit voiceprints');
  console.log('PASS VR-11 the registry persists, and list() never emits raw voiceprints');
  passed += 1;

  // VR-12: FORGETTING REALLY DELETES. A biometric store that can be added to but
  // not emptied is a liability dressed as a feature.
  const r5 = reg(path);
  const entry = r5.list()[0];
  assert.equal(r5.forget(entry.id), true);
  assert.equal(r5.list().find((e) => e.id === entry.id), undefined);
  r5.forgetAll();
  assert.equal(r5.size, 0);
  assert.equal(existsSync(path), false, 'forgetAll removes the file itself');
  console.log('PASS VR-12 a voice can be forgotten, and forgetAll removes the file');
  passed += 1;

  // VR-13: A corrupt registry yields NOTHING rather than a partial identity — a
  // half-read voiceprint is not a weaker match, it is a wrong one.
  writeFileSync(path, '{ not json', 'utf8');
  const broken = reg(path);
  assert.equal(broken.size, 0);
  assert.equal(broken.identify(ROBBIE).kind, 'UNKNOWN');
  rmSync(path, { force: true });
  console.log('PASS VR-13 a corrupt registry identifies nobody rather than the wrong person');
  passed += 1;

  // VR-14: Mismatched dimensions are refused — two embedding models averaged
  // produce a centroid that matches neither.
  const r6 = reg();
  const mixed = r6.register({ label: 'Mixed', kind: 'PERSON', embeddings: [voiceprint(1, 32), voiceprint(1, 16)] });
  assert.equal(mixed.ok, false);
  assert.match(mixed.reason!, /different dimensions/i);
  console.log('PASS VR-14 samples from different embedding models are refused');
  passed += 1;

  // ── THE SESSION GATE, NOW BACKED BY THE REGISTRY ───────────────────────────

  // VR-15: THE BUG THIS FIXES. With the registry, the echo is rejected by
  // identity even on a session's very first utterance — no guessing.
  const r7 = reg();
  r7.register({ label: 'Robbie', kind: 'PERSON', embeddings: [ROBBIE, vary(ROBBIE)] });
  r7.register({ label: 'Solomon', kind: 'SELF', embeddings: [KOKORO, vary(KOKORO)] });

  const gate = createSpeakerConsistencyGate();
  const firstIsEcho = gate.evaluate(vary(KOKORO, 0.02), { registry: r7 });
  assert.equal(firstIsEcho.accepted, false);
  assert.equal(firstIsEcho.reason, 'solomon_own_voice');
  assert.equal(gate.enrolled, false, 'and the session is NOT poisoned');
  console.log('PASS VR-15 the echo is rejected by identity on the first utterance, session unpoisoned');
  passed += 1;

  // VR-16: And the registered human opens the session cleanly straight after.
  const opened = gate.evaluate(vary(ROBBIE, 0.02), { registry: r7 });
  assert.equal(opened.accepted, true);
  assert.equal(opened.reason, 'registered_speaker');
  assert.equal(opened.speaker, 'Robbie');
  console.log('PASS VR-16 the registered human opens the session and is named');
  passed += 1;

  // VR-17: A KNOWN PERSON MAY OPEN A SESSION MID-NARRATION. They are a match
  // against a print registered beforehand, not a guess that might be the echo —
  // so the narration block does not need to apply to them, and barge-in works
  // from the very first word.
  const gate2 = createSpeakerConsistencyGate();
  const bargeInFirst = gate2.evaluate(vary(ROBBIE, 0.02), { registry: r7, capturedDuringNarration: true });
  assert.equal(bargeInFirst.accepted, true, 'a registered person is not blocked by the narration guard');
  assert.equal(bargeInFirst.reason, 'registered_speaker');
  console.log('PASS VR-17 a registered person can open a session mid-narration — the guess is gone');
  passed += 1;

  // VR-18: But an UNREGISTERED first voice during narration is STILL blocked —
  // the old guard remains for everyone the registry does not know.
  const gate3 = createSpeakerConsistencyGate();
  const unknownDuring = gate3.evaluate(TELEVISION, { registry: r7, capturedDuringNarration: true });
  assert.equal(unknownDuring.accepted, false);
  assert.equal(unknownDuring.reason, 'enrollment_blocked_during_narration');
  console.log('PASS VR-18 an unregistered first voice during narration is still blocked');
  passed += 1;

  // VR-19: A second registered person mid-session is a DIFFERENT conversation,
  // not an intruder — named, and routed away from this session.
  const second = gate.evaluate(PARTNER, { registry: r7 });
  assert.equal(second.accepted, false);
  assert.ok(['unrelated_voice', 'different_registered_speaker'].includes(second.reason), second.reason);
  console.log('PASS VR-19 a second person mid-session is routed away, not merged in');
  passed += 1;

  // VR-20: NO REGISTRY ⇒ EXACTLY THE OLD BEHAVIOUR. The registry is additive, so
  // an operator who never calibrates loses nothing.
  const gate4 = createSpeakerConsistencyGate();
  const noReg = gate4.evaluate(ROBBIE);
  assert.equal(noReg.accepted, true);
  assert.equal(noReg.reason, 'enrolled_addressed_speaker');
  console.log('PASS VR-20 with no registry, behaviour is exactly as before');
  passed += 1;

  // VR-21: A THROWING REGISTRY DEGRADES TO THE OLD PATH. Recognition is a help,
  // never a new way for the voice stack to fail.
  const gate5 = createSpeakerConsistencyGate();
  const hostile = { identify() { throw new Error('registry exploded'); } };
  const survived = gate5.evaluate(ROBBIE, { registry: hostile });
  assert.equal(survived.accepted, true, 'a broken registry must not break the turn');
  assert.equal(survived.reason, 'enrolled_addressed_speaker');
  console.log('PASS VR-21 a broken registry degrades to the old behaviour instead of failing the turn');
  passed += 1;

  rmSync(tmp, { recursive: true, force: true });
  console.log(`\nvoice-registry ${passed}/21`);
  if (passed !== 21) { console.error('INCOMPLETE'); process.exit(1); }
}

main();
