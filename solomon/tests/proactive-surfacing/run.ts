#!/usr/bin/env tsx
// WHEN SOLOMON MAY SPEAK FIRST.
//
// An assistant that volunteers something RIGHT is invaluable. One that volunteers
// something WRONG is unbearable — and here the operator runs a business on it, so
// there is no charming-wrong. Every test below is a case where it must stay quiet.

import assert from 'node:assert/strict';
import {
  decideSurfacing, recordSurfaced, createSurfacingState, setMuted,
  MATERIAL_THRESHOLD, MAX_PER_WINDOW, RATE_WINDOW_MS, REPEAT_SUPPRESSION_MS,
  type Observation,
} from '../../server/src/intelligence/proactive-surfacing.js';

const T0 = 1_800_000_000_000;
const obs = (over: Partial<Observation> = {}): Observation => ({
  text: 'That supplier quote is 12% above what I am seeing for the same case volume.',
  subject: 'supplier pricing',
  sources: [{ url: 'https://example.com/wholesale', extract: 'case price averaged $41 across three distributors this month' }],
  magnitude: 0.12,
  observedAt: new Date(T0).toISOString(),
  ...over,
});
const code = (d: unknown) => (d as { code: string }).code;

async function main(): Promise<void> {
  let passed = 0;

  // PS-01: THE ONE IT SHOULD SAY. Grounded, material, theirs, fresh, in budget.
  const go = decideSurfacing(obs(), createSurfacingState(), T0);
  assert.equal(go.speak, true, JSON.stringify(go));
  if (go.speak) {
    assert.match(go.utterance, /12% above/);
    assert.match(go.reason, /Grounded in 1 source/);
  }
  console.log('PASS PS-01 a grounded, material observation about the operator\'s own business is spoken');
  passed += 1;

  // PS-02: NO HUNCHES. Stricter than the answer path — volunteering an ungrounded
  // claim is Solomon deciding on its own to assert a guess.
  assert.equal(code(decideSurfacing(obs({ sources: [] }), createSurfacingState(), T0)), 'UNGROUNDED');
  assert.equal(code(decideSurfacing(obs({ sources: [{ url: 'https://x.com', extract: '   ' }] }), createSurfacingState(), T0)), 'UNGROUNDED',
    'a source with no extract is not evidence');
  console.log('PASS PS-02 an ungrounded observation is never volunteered, even when it would be interesting');
  passed += 1;

  // PS-03: SMALL THINGS STAY QUIET. Interrupting about a 4% variance is how an
  // assistant becomes one you stop hearing.
  assert.equal(code(decideSurfacing(obs({ magnitude: 0.04 }), createSurfacingState(), T0)), 'NOT_MATERIAL');
  assert.equal(code(decideSurfacing(obs({ magnitude: undefined }), createSurfacingState(), T0)), 'NOT_MATERIAL',
    'an unquantified discrepancy cannot clear a materiality bar');
  // A LARGE DROP is as material as a large rise — the sign must not matter.
  assert.equal(decideSurfacing(obs({ magnitude: -0.19 }), createSurfacingState(), T0).speak, true,
    'a 19% fall is as worth raising as a 19% rise');
  console.log(`PASS PS-03 below ${MATERIAL_THRESHOLD * 100}% stays quiet; a large move in EITHER direction speaks`);
  passed += 1;

  // PS-04: NOT ABOUT THE WORLD. I do not editorialise unprompted.
  const world = decideSurfacing(
    obs({ text: 'Interest rates moved 15% this quarter.', subject: 'global markets', magnitude: 0.15 }),
    createSurfacingState(), T0);
  assert.equal(code(world), 'NOT_THEIR_BUSINESS');
  console.log('PASS PS-04 a material world fact unrelated to their business is not volunteered');
  passed += 1;

  // PS-05: SAYING IT TWICE IS HOW IT BECOMES NOISE.
  const s = createSurfacingState();
  assert.equal(decideSurfacing(obs(), s, T0).speak, true);
  recordSurfaced(obs(), s, T0);
  const again = decideSurfacing(obs(), s, T0 + 60_000);
  assert.equal(code(again), 'ALREADY_SAID');
  assert.match((again as { reason: string }).reason, /background noise/);
  // But it may be raised again once the suppression window has passed.
  assert.equal(decideSurfacing(obs(), s, T0 + REPEAT_SUPPRESSION_MS + 1000).speak, true,
    'the same subject becomes raisable again after the window');
  console.log('PASS PS-05 the same subject is not repeated within the suppression window, and is raisable after');
  passed += 1;

  // PS-06: EVEN CORRECT INTERRUPTIONS HAVE A BUDGET.
  const r = createSurfacingState();
  // Real business subjects — 'topic-0' is not a business noun and would be
  // refused by the ownership gate before ever reaching the rate limit, which is
  // the gate under test here.
  const subjects = ['supplier pricing', 'payroll hours', 'inventory levels', 'rent'];
  for (let i = 0; i < MAX_PER_WINDOW; i += 1) {
    const o = obs({ subject: subjects[i] });
    assert.equal(decideSurfacing(o, r, T0).speak, true, `remark ${i} ("${subjects[i]}") should be allowed`);
    recordSurfaced(o, r, T0);
  }
  const overBudget = obs({ subject: subjects[MAX_PER_WINDOW] });
  assert.equal(code(decideSurfacing(overBudget, r, T0)), 'RATE_LIMITED');
  // The budget refills once the window rolls.
  assert.equal(decideSurfacing(overBudget, r, T0 + RATE_WINDOW_MS + 1000).speak, true);
  console.log(`PASS PS-06 no more than ${MAX_PER_WINDOW} unprompted remarks per ${RATE_WINDOW_MS / 60_000} minutes, and the budget refills`);
  passed += 1;

  // PS-07: THE OFF SWITCH IS IMMEDIATE AND TOTAL. An assistant that keeps talking
  // after being told to stop is not one anybody leaves running.
  const m = createSurfacingState();
  setMuted(m, true);
  assert.equal(code(decideSurfacing(obs(), m, T0)), 'MUTED');
  setMuted(m, false);
  assert.equal(decideSurfacing(obs(), m, T0).speak, true, 'unmuting restores it');
  console.log('PASS PS-07 muting silences everything immediately, and unmuting restores it');
  passed += 1;

  // PS-08: THE GATES ARE CONJUNCTIVE. A very material, very fresh observation must
  // NOT be able to talk its way past being ungrounded — a weighted score would let
  // it, which is why these are not weighted.
  const loud = decideSurfacing(obs({ magnitude: 0.95, sources: [] }), createSurfacingState(), T0);
  assert.equal(code(loud), 'UNGROUNDED', 'a 95% discrepancy still may not be volunteered without evidence');
  console.log('PASS PS-08 a 95% discrepancy with no sources is still silence — the gates do not trade off');
  passed += 1;

  // PS-09: every refusal explains itself, so silence is inspectable rather than
  // the assistant just being quiet for unknown reasons.
  for (const d of [
    decideSurfacing(obs({ sources: [] }), createSurfacingState(), T0),
    decideSurfacing(obs({ magnitude: 0.01 }), createSurfacingState(), T0),
    decideSurfacing(null, createSurfacingState(), T0),
  ]) {
    assert.equal(d.speak, false);
    assert.ok((d as { reason: string }).reason.length > 20, 'a refusal must say why');
  }
  console.log('PASS PS-09 every refusal carries a readable reason — silence is inspectable');
  passed += 1;

  // PS-10: the carried ownership flag is a FACT, not a bypass. An observation
  // that does not set it still faces the ownership gate, so a candidate from an
  // untrusted source cannot assert its way past.
  const spoofed = decideSurfacing(
    obs({ subject: 'global markets', text: 'Rates moved 15%.', magnitude: 0.15 }),
    createSurfacingState(), T0);
  assert.equal(code(spoofed), 'NOT_THEIR_BUSINESS', 'without the flag, the ownership gate still applies');
  const carried = decideSurfacing(
    { ...obs({ subject: 'tomatoes case' }), concernsOperatorBusiness: true } as never,
    createSurfacingState(), T0);
  assert.equal(carried.speak, true, 'a sanitised subject with ownership established upstream is speakable');
  console.log('PASS PS-10 ownership carried from extraction is honoured; without it the gate still applies');
  passed += 1;

  console.log(`proactive surfacing PASS (${passed}/10)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
