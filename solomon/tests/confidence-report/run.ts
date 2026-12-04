#!/usr/bin/env tsx
/**
 * CONFIDENCE REPORT SUITE
 * Proves the corroboration/confidence report (the box that replaced "Straight answer."):
 *   (a) an ungrounded answer is a GUESS with refine-the-question suggestions (LOW band)
 *   (b) confidence is CALIBRATED TO EVIDENCE — it scales with the count + depth of independent
 *       corroborating sources (diminishing returns): ONE source is MODERATE, HIGH is EARNED by
 *       corroboration across several; a snippet-only read counts below a page read
 *   (c) SUFFICIENCY + corroboration are the authority, not the model's bare number: a grounded
 *       conclusion is NEVER a guess even at a low model % (the live time-answer bug), and the model's
 *       self-rating can never inflate the number; ungrounded stays a LOW guess
 *   (d) corroboratingSources counts ACCEPTED (online/local proven) sources, never UNVERIFIED
 *   (e) suggestions reflect the actual question and add a timeframe hint when the query has none
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/confidence-report/run.ts
 */
import { buildConfidenceReport } from '../../server/src/intelligence/answer-evidence.js';
import type { AnswerEvidence, EvidenceSource } from '../../contracts/types.js';

let passed = 0;
let failed = 0;
function check(label: string, cond: boolean, detail: string): void {
  console.log(`  ${cond ? 'PASS' : 'FAIL'} ${label}: ${detail}`);
  if (cond) passed += 1; else failed += 1;
}

const src = (state: string): EvidenceSource => ({ state } as unknown as EvidenceSource);
const ev = (sufficiency: AnswerEvidence['sufficiency'], states: string[]): AnswerEvidence =>
  ({ sources: states.map(src), sufficiency, rationale: 'x' } as AnswerEvidence);

function main(): void {
  // Grounded and corroborated across several proven sources → HIGH, not a guess. The model self-rated
  // 92 but the number is now evidence-derived (3 proven sources), NOT the self-rating.
  const grounded = buildConfidenceReport(92, ev('grounded', ['ONLINE_PROVEN', 'ONLINE_PROVEN', 'ONLINE_PROVEN', 'UNVERIFIED']), 'what is the capital of Japan');
  check('CR-01 grounded, multi-source answer is HIGH band, not a guess', grounded.band === 'HIGH' && grounded.isGuess === false && grounded.percent >= 80, JSON.stringify(grounded));
  check('CR-02 corroboratingSources counts only ACCEPTED sources (3, not the UNVERIFIED one)', grounded.corroboratingSources === 3, `count=${grounded.corroboratingSources}`);
  check('CR-03 a grounded, high answer needs no suggestions', grounded.suggestions.length === 0, `suggestions=${grounded.suggestions.length}`);

  const guess = buildConfidenceReport(30, ev('ungrounded', ['UNVERIFIED']), 'what happened in MMA');
  check('CR-04 ungrounded answer is a LOW-band guess with suggestions', guess.isGuess === true && guess.band === 'LOW' && guess.suggestions.length > 0, JSON.stringify({ b: guess.band, g: guess.isGuess, s: guess.suggestions.length }));
  check('CR-05 suggestions reflect the actual question topic', guess.suggestions.some((s) => /mma|happened/i.test(s)), guess.suggestions[0] ?? 'none');
  check('CR-06 a query with no timeframe gets a timeframe suggestion', guess.suggestions.some((s) => /timeframe|as of|week/i.test(s)), guess.suggestions.join(' | ').slice(0, 120));

  const moderate = buildConfidenceReport(55, ev('partial', ['ONLINE_PROVEN']), 'define annealing');
  check('CR-07 partial mid-percent is MODERATE and not a guess', moderate.band === 'MODERATE' && moderate.isGuess === false, `band=${moderate.band} guess=${moderate.isGuess}`);

  // The live bug that must stay fixed: a GROUNDED conclusion is NEVER a guess. But one source no longer
  // floors to HIGH — a single corroborating source is MODERATE; HIGH is earned by corroboration.
  const lowButGrounded = buildConfidenceReport(38, ev('grounded', ['ONLINE_PROVEN']), 'obscure question');
  check('CR-08 a grounded answer is NEVER a guess; ONE source is MODERATE, not floored to HIGH', lowButGrounded.isGuess === false && lowButGrounded.band === 'MODERATE' && lowButGrounded.percent < 70, `percent=${lowButGrounded.percent} band=${lowButGrounded.band} guess=${lowButGrounded.isGuess}`);

  const withTime = buildConfidenceReport(20, ev('ungrounded', []), 'what happened today in tech');
  check('CR-09 a query that already has a timeframe skips the timeframe hint', !withTime.suggestions.some((s) => /add a timeframe/i.test(s)), withTime.suggestions.join(' | ').slice(0, 120));

  // The live time-answer case: a grounded answer the model self-rated 35% must NOT read as a guess. Its
  // certainty when it IS certain (a clock, a computed value) comes from the DETERMINISTIC path (100 in
  // the answer contract), not from this grounded curve — here, one source is MODERATE and not a guess.
  const clock = buildConfidenceReport(35, ev('grounded', ['LOCAL_PROVEN']), 'what time is it right now');
  check('CR-10 a grounded, low-self-rated answer is not a guess (one source → MODERATE)', clock.isGuess === false && clock.band === 'MODERATE' && clock.suggestions.length === 0, JSON.stringify({ p: clock.percent, b: clock.band, g: clock.isGuess }));

  // Partial with a pessimistic model number is MODERATE (real but incomplete support), never a guess.
  const partialLow = buildConfidenceReport(10, ev('partial', ['ONLINE_PROVEN']), 'is annealing better than quenching');
  check('CR-11 partial support is MODERATE, never a guess', partialLow.band === 'MODERATE' && partialLow.isGuess === false && partialLow.percent < 70, JSON.stringify({ p: partialLow.percent, b: partialLow.band, g: partialLow.isGuess }));

  // An UNGROUNDED (model-only) answer cannot be lifted above a LOW guess by an optimistic self-rating.
  const overclaim = buildConfidenceReport(90, ev('ungrounded', ['UNVERIFIED']), 'will my startup succeed');
  check('CR-12 an optimistic self-rating cannot lift an ungrounded answer above a LOW guess', overclaim.percent <= 35 && overclaim.isGuess === true && overclaim.band === 'LOW', JSON.stringify({ p: overclaim.percent, b: overclaim.band, g: overclaim.isGuess }));

  // A grounded answer with NO proven source is thin — MODERATE (not the old 75/HIGH floor), not a guess.
  const groundedNoSrc = buildConfidenceReport(20, ev('grounded', ['UNVERIFIED']), 'grounded but thin');
  check('CR-13 grounded with 0 proven sources is MODERATE (not 75/HIGH), still not a guess', groundedNoSrc.band === 'MODERATE' && groundedNoSrc.percent < 70 && groundedNoSrc.isGuess === false && groundedNoSrc.corroboratingSources === 0, JSON.stringify({ p: groundedNoSrc.percent, c: groundedNoSrc.corroboratingSources, g: groundedNoSrc.isGuess }));

  // SNIPPET-ONLY grounding (search-result summaries, no page body read) is tiered BELOW a full deep read
  // of the SAME sources. Corroborated page reads reach HIGH; the snippet-only version is held in MODERATE.
  const deepRead = buildConfidenceReport(90, ev('grounded', ['ONLINE_PROVEN', 'ONLINE_PROVEN']), 'who leads the standings');
  const summariesOnly = buildConfidenceReport(90, { ...ev('grounded', ['ONLINE_PROVEN', 'ONLINE_PROVEN']), snippetOnly: true }, 'who leads the standings');
  check('CR-14 corroborated page reads reach the HIGH band', deepRead.percent >= 70 && deepRead.band === 'HIGH', JSON.stringify({ p: deepRead.percent, b: deepRead.band }));
  check('CR-15 snippet-only grounding is held in MODERATE, strictly BELOW the deep read, still not a guess',
    summariesOnly.band === 'MODERATE' && summariesOnly.percent <= 69 && summariesOnly.percent < deepRead.percent && summariesOnly.isGuess === false,
    JSON.stringify({ snippet: { p: summariesOnly.percent, b: summariesOnly.band, g: summariesOnly.isGuess }, deep: { p: deepRead.percent, b: deepRead.band } }));

  console.log(`\nconfidence-report ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main();
