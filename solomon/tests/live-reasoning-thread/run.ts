#!/usr/bin/env tsx
// Proves the LIVE conversation turn surfaces Solomon's OWN reasoning on its result as
// `reasonedAnalysis` (workstream: live-reasoning-thread). conversation.ts already forward-threads
// result.reasonedAnalysis into buildAnswerEvidence; that only lights the reasoning box if the turn
// result actually carries reasoning. This test drives the real result-shaping helper
// resolveTurnReasonedAnalysis and asserts it is populated when the delivered answer is genuinely
// Solomon's inference, and null on a grounded / from-state answer.
//
// End-to-end proof of the light-up path: resolveTurnReasonedAnalysis (here) → result.reasonedAnalysis
// → buildAnswerEvidence (a "Solomon's reasoning" UNVERIFIED source). The second half is verified with
// the real answer-evidence builder to close the loop.
import { strict as assert } from 'node:assert';
import { resolveTurnReasonedAnalysis } from '../../server/src/runtime/governed-conversation-service.js';
import { buildAnswerEvidence } from '../../server/src/intelligence/answer-evidence.js';

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

// LRT-01: the decision reasoner (route-reasoned, SpokenKind 'reasoned') surfaces its reasoned answer.
check('LRT-01 a decision-reasoner turn surfaces its reasoned analysis', () => {
  const reasoned = resolveTurnReasonedAnalysis({
    answerSource: 'route-reasoned',
    dispatchSpoken: "Proceed. Here's my read on it: the upside outweighs the switching cost.",
    dispatchSpokenKind: 'reasoned',
    questionAnswer: null,
    answerFramework: null,
  });
  assert.ok(reasoned, 'a reasoned dispatch must carry reasoning onto the result');
  assert.match(reasoned!, /upside outweighs/, 'the model-reasoned analysis is the reasoning text');
});

// LRT-02: a self-repair / self-assessment narration is Solomon's inference over its OWN state.
check('LRT-02 a self-repair narration surfaces as reasoning', () => {
  const reasoned = resolveTurnReasonedAnalysis({
    answerSource: 'answer-lane',
    dispatchSpoken: null,
    dispatchSpokenKind: 'engine-report',
    questionAnswer: 'Posture healthy. I re-verified 2 issues and cleared them; one desktop-only fix remains.',
    answerFramework: 'self-repair',
  });
  assert.ok(reasoned, 'self-repair narration is Solomon reasoning about its own systems');
  assert.match(reasoned!, /re-verified 2 issues/, 'the narration is the reasoning text');
});

// LRT-03: a GROUNDED research answer is NOT reasoning — it is the sources' own words. Null.
check('LRT-03 a grounded research summary is NOT surfaced as reasoning', () => {
  const reasoned = resolveTurnReasonedAnalysis({
    answerSource: 'answer-lane',
    dispatchSpoken: null,
    dispatchSpokenKind: 'engine-report',
    questionAnswer: 'Reuters reports the index closed up 1.2% on Tuesday.',
    answerFramework: 'informational',
  });
  assert.equal(reasoned, null, 'a grounded/source-derived answer must not be relabelled as reasoning');
});

// LRT-04: a grounded synthesis of external passages is NOT surfaced (never duplicate source words).
check('LRT-04 a grounded synthesis of external sources is not reasoning', () => {
  assert.equal(resolveTurnReasonedAnalysis({
    answerSource: 'answer-lane', dispatchSpoken: null, dispatchSpokenKind: 'engine-report',
    questionAnswer: 'The two sources agree the launch is set for March.', answerFramework: 'nim-grounded-synthesis',
  }), null, 'synthesis of external passages is not Solomon inference for the box');
  assert.equal(resolveTurnReasonedAnalysis({
    answerSource: 'answer-lane', dispatchSpoken: null, dispatchSpokenKind: 'engine-report',
    questionAnswer: 'Buenos días.', answerFramework: 'local-model-stable',
  }), null, 'a direct model-stable answer is the content, not distinct reasoning');
});

// LRT-05: a from-state ENGINE report (SpokenKind 'engine-report') is not reasoning. Null.
check('LRT-05 an engine report is not surfaced as reasoning', () => {
  const reasoned = resolveTurnReasonedAnalysis({
    answerSource: 'route-engine',
    dispatchSpoken: "Vito's is in the CRM.",
    dispatchSpokenKind: 'engine-report',
    questionAnswer: null,
    answerFramework: null,
  });
  assert.equal(reasoned, null, 'engine reports are built from state, not reasoning');
});

// LRT-06: empty / whitespace reasoned text collapses to null (the box must not light on nothing).
check('LRT-06 blank reasoned text collapses to null', () => {
  assert.equal(resolveTurnReasonedAnalysis({
    answerSource: 'route-reasoned', dispatchSpoken: '   ', dispatchSpokenKind: 'reasoned',
    questionAnswer: null, answerFramework: null,
  }), null, 'whitespace-only reasoning is not reasoning');
  assert.equal(resolveTurnReasonedAnalysis({
    answerSource: 'answer-lane', dispatchSpoken: null, dispatchSpokenKind: 'engine-report',
    questionAnswer: '', answerFramework: 'self-repair',
  }), null, 'an empty self-repair narration does not light the box');
});

// LRT-07: THE LOOP CLOSES — a populated result.reasonedAnalysis forward-threads into a lit box, and an
// absent one leaves no box. This mirrors conversation.ts passing result.reasonedAnalysis to buildAnswerEvidence.
check('LRT-07 populated reasonedAnalysis lights the reasoning box; absent leaves it dark', () => {
  const reasoned = resolveTurnReasonedAnalysis({
    answerSource: 'route-reasoned',
    dispatchSpoken: 'Proceed. My read: the cheaper vendor clears the bar on both criteria.',
    dispatchSpokenKind: 'reasoned',
    questionAnswer: null,
    answerFramework: null,
  });
  const lit = buildAnswerEvidence({ query: 'which vendor', reasonedAnalysis: reasoned });
  assert.ok(lit.sources.some((s) => s.provenance === 'reasoning' && s.label === "Solomon's reasoning"),
    'a reasoned turn lights the reasoning box');

  const noneReasoned = resolveTurnReasonedAnalysis({
    answerSource: 'answer-lane', dispatchSpoken: null, dispatchSpokenKind: 'engine-report',
    questionAnswer: 'Reuters reports the index closed up 1.2%.', answerFramework: 'informational',
  });
  const dark = buildAnswerEvidence({
    query: 'markets',
    packetNodes: [{ kind: 'source', label: 'Reuters', accessibleText: 'Report', sourceRef: 'https://reuters.com/x' }],
    internetUsed: true,
    reasonedAnalysis: noneReasoned,
  });
  assert.ok(!dark.sources.some((s) => s.label === "Solomon's reasoning"),
    'a grounded turn adds no reasoning box');
});

console.log(`\nlive-reasoning-thread: ${passed} checks passed`);
