#!/usr/bin/env tsx
// DECISION — THE OPERATOR'S OWN DECISION. Measured 2026-09-27 (sbench sb-mujki7u1-mp84): "should I raise
// prices at my taco truck?" answered with two Wikipedia quotes, CAC boilerplate, an analysis in the
// OPERATOR's voice ("I am considering raising prices at my taco truck"), and "Confidence Level: Medium (75%)"
// on a 0.35 run — no recommendation, no levers, no ask for the numbers. This pins the fix.
import { strict as assert } from 'node:assert';
import { operatorDecisionFrame } from '../../server/src/intelligence/domain-frameworks.js';
import { reconcileStatedConfidence } from '../../server/src/intelligence/stated-confidence.js';
import {
  isOperatorDecisionQuery, isOperatorChoiceQuery, stripOperatorVoice, composeOperatorAdvice, reasonDecisionSummary,
  __setDecisionReasonerForTests, __resetDecisionReasoner, ADVICE_NO_MODEL_LEAD,
} from '../../server/src/runtime/decision-reasoner.js';
import { ensureConditionalReasoningSections } from '../../server/src/runtime/decision-engine.js';
import { normalizeInput } from '../../server/src/runtime/input-normalizer.js';
import type { ProviderReasoningResult } from '../../contracts/types.js';

const Q = 'should I raise prices at my taco truck?';
const GROUNDED = `Here is what the sources actually say about "${Q}":\n\n• "The taco truck was so popular, they even raised prices from $1.50 to $2.50 per taco."\n  — Taco trucks on every corner - Wikipedia (https://en.wikipedia.org/wiki/Taco_trucks_on_every_corner)\n• "California gas prices are forcing taco trucks in Los Angeles to increase their prices or reduce portion sizes."\n  — Taco trucks in Los Angeles - Wikipedia (https://en.wikipedia.org/wiki/Taco_trucks_in_Los_Angeles)\n\nNot used: 3 page(s) could not be read or did not address the question. Assumptions Used: x. Confidence Level: Medium (75%).`;

async function main(): Promise<void> {
let passed = 0;
const check = async (name: string, fn: () => void | Promise<void>): Promise<void> => { await fn(); passed += 1; console.log(`  ok  ${name}`); };

await check('a taco-truck price question is an operator decision with restaurant + pricing levers', () => {
  assert.equal(isOperatorDecisionQuery(Q), true);
  assert.equal(isOperatorDecisionQuery('should I host on Workers or Pages?'), false, 'a choice stays on the choice lane');
  assert.equal(isOperatorDecisionQuery('what is the prime rate'), false);
  const frame = operatorDecisionFrame(Q)!;
  assert.deepEqual(frame.domains, ['restaurant pricing', 'pricing change']);
  assert.ok(frame.levers.length >= 2 && frame.levers.length <= 4);
  assert.ok(frame.levers.some((l) => /food cost/i.test(l)) && frame.levers.some((l) => /competitor/i.test(l)));
  assert.ok(frame.levers.some((l) => /\$0\.25/.test(l)), 'a small, measured test is a lever');
  assert.equal(frame.levers.filter((l) => /break-even volume|demand trade-off/i.test(l)).length, 1, 'the same idea is not said twice');
  assert.ok(frame.needs.some((n) => /current prices/.test(n)) && frame.needs.some((n) => /cost per item/.test(n)) && frame.needs.some((n) => /daily volume/.test(n)));
});

await check('the operator-voice echo is dropped; advice to "you" is kept', () => {
  const echo = 'I am considering raising prices at my taco truck based on the evidence presented. I would raise prices on your two best-sellers by a small step if your food cost has climbed, and hold if your volume is already soft.';
  const out = stripOperatorVoice(echo, Q)!;
  assert.ok(!/I am considering|my taco truck/i.test(out));
  assert.match(out, /your two best-sellers/);
  assert.equal(stripOperatorVoice('I am considering raising prices at my taco truck.', Q), null);
});

await check('the reasoner is asked for second-person conditional advice with levers, and never invents their numbers', async () => {
  let prompt = '';
  let timeoutMs: number | undefined;
  __setDecisionReasonerForTests(async (p, opts) => { prompt = p; timeoutMs = opts?.timeoutMs; return 'I am considering raising prices at my taco truck. I would raise prices on your best-sellers if your food cost has climbed, and hold if your volume is already soft. The trade-off is volume: test a small step on one item and watch sales for two weeks before repricing the rest.'; });
  try {
    const advice = await reasonDecisionSummary({ query: Q, verdict: 'CONDITIONS', confidence: 0.35, evidence: { groundedAnswer: GROUNDED } });
    assert.match(prompt, /Speak TO them: "you"/);
    assert.match(prompt, /Never write as the operator/);
    assert.match(prompt, /never state or guess any number about their business/);
    assert.match(prompt, /Food cost:/);
    assert.equal(timeoutMs, 60000, 'advice gets its own budget — the 35s verdict bound always expired in-app');
    assert.ok(!/best-sellers if your food cost/.test(prompt), 'the prompt carries a template, not a sentence to copy');
    assert.ok(advice && /^I would raise prices on your best-sellers if/.test(advice), String(advice));
    assert.ok(!/my taco truck/i.test(advice!));
  } finally { __resetDecisionReasoner(); }
});

await check('the spoken answer leads with the recommendation, then levers, then the ask; background last; confidence = the run', () => {
  const spoken = composeOperatorAdvice({ query: Q, analysis: 'I would raise prices on your best-sellers if your food cost has climbed.', governedSummary: GROUNDED, verdict: 'CONDITIONS', confidence: 0.35 });
  const at = (re: RegExp): number => { const i = spoken.search(re); assert.ok(i >= 0, `missing ${re}`); return i; };
  const order = [at(/^My read \(advisory\): I would raise/), at(/What decides it:/), at(/What I need from you: .*cost per item.*daily volume/), at(/Background I found \(general, not your numbers\)/), at(/Confidence: Low \(35%\)/)];
  assert.deepEqual([...order].sort((a, b) => a - b), order, spoken);
  assert.ok(!/CAC|Assumptions Used|Here is what the sources actually say|75%/.test(spoken), spoken);
  assert.match(spoken, /advice, not a certified decision/);
});

await check('with no model output the answer still leads honestly with the levers and the ask', () => {
  const spoken = composeOperatorAdvice({ query: Q, analysis: null, governedSummary: GROUNDED, verdict: 'CONDITIONS', confidence: 0.35 });
  assert.ok(spoken.startsWith(`My read (advisory): ${ADVICE_NO_MODEL_LEAD}`));
  assert.match(spoken, /What decides it:[\s\S]*What I need from you:/);
});

await check('the operator\'s own CHOICE with no model pick is answered as advice (levers + ask), never "couldn\'t settle"', () => {
  // Measured 2026-09-28: under memory pressure the choice lane got no pick and spoke risk boilerplate.
  const C = 'should I build El Sol Tacos a website first or set up their online ordering first';
  assert.equal(isOperatorChoiceQuery(C), true);
  assert.equal(isOperatorDecisionQuery(C), false, 'the model-picked choice lane still owns it when a model answers');
  assert.equal(isOperatorChoiceQuery('which is faster, Workers or Pages?'), false, 'a general choice is not the operator\'s decision');
  const spoken = composeOperatorAdvice({ query: C, analysis: null, governedSummary: GROUNDED, verdict: 'CONDITIONS', confidence: 0.35 });
  assert.doesNotMatch(spoken, /couldn't settle/);
  assert.match(spoken, /What I need from you:/);
});

await check('a stated confidence is restated at the final number', () => {
  assert.equal(reconcileStatedConfidence('x. Confidence Level: Medium (75%). y', 0.35), 'x. Confidence Level: Low (35%). y');
  assert.equal(reconcileStatedConfidence('Confidence: High (90%)', 0.7), 'Confidence: Medium (70%)');
  assert.equal(reconcileStatedConfidence('no statement here', 0.2), 'no statement here');
});

const conditional = (): ProviderReasoningResult => ({
  framework: 'general', confidence: 0.75, confidenceDrivers: [], verdict: 'CONDITIONS', providerDisplayName: 'Solomon Core',
  executiveSummary: GROUNDED.split(' Assumptions Used:')[0]!, nextSteps: [], keyRisks: [], changeMindFactors: [], reasoningTrace: [], rawModel: 'solomon-core-v1',
} as unknown as ProviderReasoningResult);
const ctx = { hasFiles: false, usedInReasoning: false, signalCount: 0 };

await check('CAC is not an assumption on a pricing question; the accuracy ask is the operator\'s numbers', () => {
  const ni = normalizeInput({ tenantId: 't', userId: 'u', query: Q } as never);
  const out = ensureConditionalReasoningSections(conditional(), { ...ni, uncertaintyFlag: true }, ctx, Q);
  assert.ok(!/CAC/.test(out.executiveSummary), out.executiveSummary);
  assert.match(out.executiveSummary, /What would improve accuracy: tell me your current prices on your top sellers; tell me your cost per item/);
});

await check('CAC stays an assumption where acquisition cost is in play', () => {
  const q = 'should I spend more on ads for my taco truck?';
  const ni = normalizeInput({ tenantId: 't', userId: 'u', query: q } as never);
  const out = ensureConditionalReasoningSections(conditional(), { ...ni, uncertaintyFlag: true }, ctx, q);
  assert.match(out.executiveSummary, /CAC was treated as unvalidated/);
});

console.log(`\nDECISION-OPERATOR-ADVICE: ${passed} checks passed`);
}
main().catch((err) => { console.error(err); process.exit(1); });
