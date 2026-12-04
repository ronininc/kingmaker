#!/usr/bin/env tsx
/**
 * DECISION reasonedAnalysis GROUNDING (Codex 3827306701)
 *
 * reasonedAnalysis is a local model's ADVISORY prose that DecisionCard displays and planDecision
 * SPEAKS. rebuildEvidenceAfterSourceAttribution used to ground only executiveSummary + answer, never
 * reasonedAnalysis — so the model could invent a price/date/figure inside it (while keeping the
 * governed verdict, so the verdict-keyword check passed) and it reached the operator uncontrolled.
 *
 * The fix grounds reasonedAnalysis against the SAME corpus, treating the already-certified answer as
 * supporting context, and DISCARDS it when it asserts a checkable specific that nothing supports.
 * Advisory text is additive, so dropping it never touches the certified decision.
 *
 *   DRG-01  reasonedAnalysis inventing an unsupported figure is DROPPED (sources present)
 *   DRG-02  reasonedAnalysis restating only supported/answer specifics is KEPT
 *   DRG-03  vague reasoning with no checkable specifics is KEPT (nothing to refute)
 *   DRG-04  with NO sources, reasonedAnalysis inventing a specific is DROPPED; restating the answer is KEPT
 *   DRG-05  the certified executiveSummary/answer are never altered by the drop
 *
 * GATE SENSITIVITY: revert withGroundedReasonedAnalysis (return response unchanged) and DRG-01/DRG-04
 * flip — the invented figure survives on the response and reaches DecisionCard/planDecision.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/decision-reasoned-analysis-grounding/run.ts
 */
import assert from 'node:assert/strict';
import { rebuildEvidenceAfterSourceAttribution } from '../../server/src/runtime/evaluation-response.js';

const request = { query: 'what was revenue last year' };

// A verified source whose extracted text supports "42 million" and "2021" — nothing else.
const groundedSources = [{ title: 'Annual Report', url: 'https://example.com/ar', extractedTextSample: 'Company revenue grew to 42 million dollars in 2021, up from prior years.' }];

function responseWith(reasonedAnalysis: string, opts: { withSources?: boolean } = {}): any {
  return {
    query: request.query,
    verdict: 'APPROVED',
    executiveSummary: 'Revenue grew to 42 million in 2021.',
    answer: 'Revenue grew to 42 million in 2021.',
    confidence: 0.8,
    requestPath: 'decision',
    internetUsed: opts.withSources ?? true,
    ...(opts.withSources === false ? {} : { sourcesUsed: groundedSources }),
    reasonedAnalysis,
  };
}

function rebuilt(reasonedAnalysis: string, opts?: { withSources?: boolean }): any {
  return rebuildEvidenceAfterSourceAttribution(request as never, responseWith(reasonedAnalysis, opts) as never);
}

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

// DRG-01: an invented, unsupported figure (999) inside reasonedAnalysis is dropped.
const invented = rebuilt('Based on the trend, the fair price to set is 999 dollars per unit.');
check('DRG-01 reasonedAnalysis with an unsupported figure is dropped', invented.reasonedAnalysis === undefined);

// DRG-02: reasonedAnalysis restating only the supported specifics is kept.
const restated = rebuilt('Because revenue reached 42 million in 2021, the outlook supports approval.');
check('DRG-02 reasonedAnalysis restating supported specifics is kept', typeof restated.reasonedAnalysis === 'string' && restated.reasonedAnalysis.includes('42 million'));

// DRG-03: vague prose with no checkable specifics is kept (NOT_APPLICABLE — nothing to refute).
const vague = rebuilt('The available information broadly supports proceeding with reasonable caution.');
check('DRG-03 vague reasoning with no checkable specifics is kept', typeof vague.reasonedAnalysis === 'string');

// DRG-04: no-source path — an invented specific is still dropped; restating the answer is kept.
const inventedNoSrc = rebuilt('The price should be 999 dollars.', { withSources: false });
check('DRG-04a no-source: invented specific is dropped', inventedNoSrc.reasonedAnalysis === undefined);
const restatedNoSrc = rebuilt('The 42 million figure from the answer is the basis here.', { withSources: false });
check('DRG-04b no-source: restating the answer specific is kept', typeof restatedNoSrc.reasonedAnalysis === 'string');

// DRG-05: the certified answer is never altered by the drop.
check('DRG-05 executiveSummary/answer unchanged by the drop', invented.executiveSummary === 'Revenue grew to 42 million in 2021.' && invented.answer === 'Revenue grew to 42 million in 2021.');

console.log(`\nDECISION_REASONED_ANALYSIS_GROUNDING PASS (${passed}/6)`);
if (passed !== 6) process.exit(1);
