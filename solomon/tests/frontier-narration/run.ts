import './isolated-data-root.js';
import { strict as assert } from 'node:assert';
import {
  templateNarration,
  verifyNarrationFaithful,
  narrateFrontierOutcomeFaithful,
} from '../../server/src/providers/frontier-narration.js';
import type { GroundedFrontierOutcome } from '../../server/src/providers/grounded-frontier-controller.js';

// Voice-spine faithfulness proof: the voice may simplify the evidence in speech but may NOT lie
// about it. The template is always true; the verifier catches misrepresentations; a lying
// simplification is thrown out and the true template speaks instead.

function outcome(over: Partial<GroundedFrontierOutcome> = {}): GroundedFrontierOutcome {
  return {
    status: 'CONFIDENT', answer: 'The Chandrasekhar limit is about 1.4 solar masses.', confidence: 0.9,
    converged: true, rounds: 2,
    acceptedSources: [{ url: 'https://www.justice.gov/x', title: 'DOJ', snippet: '', sourceClass: 'OFFICIAL', rank: 5, domain: 'law' }],
    rejectedSources: [{ url: 'https://www.reddit.com/r/x', title: 'forum', snippet: '', sourceClass: 'USER_FORUM', rank: 1, domain: null, reason: 'below governance bar' }],
    trace: ['CONVERGED'],
    ...over,
  };
}

const CONFIDENT = outcome();
const INSUFFICIENT = outcome({ status: 'INSUFFICIENT_EVIDENCE', confidence: 0.4, answer: 'tentative', acceptedSources: [], converged: false });
const DRIFT = outcome({ status: 'DRIFT_BLOCKED', confidence: 0, answer: '', acceptedSources: [], rejectedSources: [] });

async function main(): Promise<void> {
  // ── 1. The template is ALWAYS faithful (the floor) ─────────────────────────────────────────────
  for (const [name, o] of [['confident', CONFIDENT], ['insufficient', INSUFFICIENT], ['drift', DRIFT]] as const) {
    const t = templateNarration(o);
    assert.ok(verifyNarrationFaithful(t, o).faithful, `template for ${name} must be faithful`);
  }
  console.log('  FLOOR     the deterministic template is faithful for confident / insufficient / drift');

  // ── 2. The verifier catches lies ───────────────────────────────────────────────────────────────
  assert.equal(verifyNarrationFaithful('This is definitely proven — 100% certain.', INSUFFICIENT).faithful, false, 'overstated certainty on insufficient is caught');
  assert.equal(verifyNarrationFaithful('According to reddit.com, the answer is clear.', CONFIDENT).faithful, false, 'presenting a REJECTED source as trusted is caught');
  assert.equal(verifyNarrationFaithful('I trusted 9 sources for this.', CONFIDENT).faithful, false, 'claiming more sources than exist is caught');
  assert.equal(verifyNarrationFaithful('The answer is confirmed and definitely true.', INSUFFICIENT).faithful, false, 'a confident answer on a non-confident outcome is caught');
  console.log('  CAUGHT    verifier flags: overstated certainty, rejected-as-trusted, inflated count, confident-on-insufficient');

  // ── 3. A genuinely faithful narration passes ───────────────────────────────────────────────────
  assert.ok(verifyNarrationFaithful('I found a solid answer, about 90 percent sure: the limit is roughly 1.4 solar masses, backed by an official source.', CONFIDENT).faithful, 'a faithful, simplified narration passes');
  console.log('  PASSED    a faithful simplified narration is allowed');

  // ── 4. narrateFrontierOutcomeFaithful: simplify allowed, lies refused ──────────────────────────
  const noLlm = await narrateFrontierOutcomeFaithful(CONFIDENT);
  assert.equal(noLlm.method, 'template', 'no simplifier → template');

  const faithfulLlm = await narrateFrontierOutcomeFaithful(CONFIDENT, async () => 'Pretty confident here — about 1.4 solar masses, and I leaned on an official source.');
  assert.equal(faithfulLlm.method, 'llm', 'a faithful simplification is used (the voice DID simplify)');

  const lyingLlm = await narrateFrontierOutcomeFaithful(INSUFFICIENT, async () => 'The answer is definitely proven — reddit.com confirms it, 100% certain.');
  assert.equal(lyingLlm.method, 'template', 'a lying simplification is REFUSED — the true template speaks instead');
  assert.ok(lyingLlm.violations.length >= 1, 'the refusal records why it lied');

  const throwing = await narrateFrontierOutcomeFaithful(CONFIDENT, async () => { throw new Error('brain down'); });
  assert.equal(throwing.method, 'template', 'a simplifier error → template (fail-safe)');
  console.log('  GOVERNED  simplify allowed when faithful; a lie or an error → the true template speaks');

  console.log('frontier voice-spine faithfulness proof passed: the voice may rephrase the evidence but cannot lie — overstated certainty, rejected-as-trusted, inflated counts, and confident-on-insufficient are all caught, and any misrepresentation falls back to the deterministic true template.');
}

main().then(() => process.exit(0), (error) => { console.error(error); process.exit(1); });
