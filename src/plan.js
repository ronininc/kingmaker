// W4 execution-contract harness (DRY-RUN ONLY).
// Given a selected method, produce the ordered execution plan from the
// method's declared contract: steps in order, required inputs, and a
// missing-input report in plain language.
// SEAM: actual execution belongs to W1 (the box / runner). This harness
// hands W1 a plan object; it never executes a method itself.
'use strict';

const PLAIN_INPUT = {
  task: 'what the job is, in your own words',
  artefact: 'the thing to work on (the file, code, document, or material)',
  artifact: 'the thing to work on (the file, code, document, or material)',
  context: 'anything else around the job that matters',
};

function plan(mapResult, providedInputs = {}) {
  if (!mapResult || mapResult.kind !== 'selected') {
    return { kind: 'no-plan', reason: `mapper result was "${mapResult && mapResult.kind}", not a confident selection`,
      seam: 'W1 box/runner receives no plan; clarification or W2 intake proceeds first.' };
  }
  const c = mapResult.contract || { steps: [], requiredInputs: [] };
  const required = c.requiredInputs || [];
  const missing = required.filter(r => !(r in providedInputs) && !(r.toLowerCase() in providedInputs));
  const steps = (c.steps && c.steps.length ? c.steps : c.headings || [])
    .map((s, i) => ({ n: i + 1, step: s, status: 'planned (dry-run)' }));
  return {
    kind: 'plan', dryRun: true,
    method: mapResult.selected.method, title: mapResult.selected.title,
    steps, stepSource: c.steps && c.steps.length ? 'declared numbered steps' : 'section headings (method declares no numbered steps)',
    requiredInputs: required,
    providedInputs: Object.keys(providedInputs),
    missingInputs: missing.map(m => ({ input: m, inPlainWords: `I still need: ${PLAIN_INPUT[m] || PLAIN_INPUT[m.toLowerCase()] || m}` })),
    readyToExecute: missing.length === 0,
    seam: 'W1 box/runner: this plan is the hand-off. W1 wakes the owning daemon (chat summon is one of its conditions) and executes the steps in order; W4 never executes.',
  };
}

module.exports = { plan };
