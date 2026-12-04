#!/usr/bin/env tsx
/**
 * CLAIM-LEVEL CITE COVERAGE — WIRED INTO THE LIVE EVALUATION FUNNEL (debloat wave: OSIRIS research cluster)
 *
 * claim-cite-coverage.ts had a green unit suite and ZERO production callers. It is now attached to every
 * governed evaluation beside answerGrounding, at BOTH writers of that field (the funnel and the
 * post-source-attribution rebuild), under the rail's admissibility rule: only PROVEN sources may cite.
 *
 *   CCW-01  funnel: a response carries claimCoverage alongside answerGrounding
 *   CCW-02  rebuild: a claim whose specifics a proven source carries is cited BY that source
 *   CCW-03  rebuild: a claim with a specific no source carries is uncited and named in the disclosure
 *   CCW-04  an UNVERIFIED source never cites (a model's own assertion cannot cite itself)
 *
 * GATE SENSITIVITY: drop the proven-only filter in claimCoverageFor and CCW-04 flips; remove either
 * attach point and CCW-01 or CCW-02 flips.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/claim-coverage-wired/run.ts
 */
import assert from 'node:assert/strict';
import { rebuildEvidenceAfterSourceAttribution, claimCoverageFor, standardizeEvaluationResponse } from '../../server/src/runtime/evaluation-response.js';
import { buildClaimCiteCoverage } from '../../server/src/runtime/claim-cite-coverage.js';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

const request = { query: 'what was revenue last year' };
const source = { title: 'Annual Report', url: 'https://example.com/ar', extractedTextSample: 'Company revenue grew to 42 million dollars in 2021, up from prior years.' };

function rebuilt(answer: string): any {
  return rebuildEvidenceAfterSourceAttribution(request as never, {
    query: request.query, verdict: 'APPROVED', executiveSummary: '', answer,
    confidence: 0.8, requestPath: 'decision', internetUsed: true, sourcesUsed: [source],
  } as never);
}

async function main(): Promise<void> {
// CCW-01 — the funnel writer. A minimal systemState; if the funnel needs more than this it throws and
// the check fails loudly rather than silently falling back.
const funnelOut = standardizeEvaluationResponse(
  { query: request.query } as never,
  { query: request.query, verdict: 'APPROVED', executiveSummary: 'Revenue grew to 42 million in 2021.', answer: 'Revenue grew to 42 million in 2021.', confidence: 0.8 } as never,
  'trace-ccw-01',
  // Only the fields the funnel reads — no DB, no connector probes, so the proof stays hermetic.
  {
    totalConfigured: 0, totalEnabled: 0, enabledConnectors: [], systemMode: 'NORMAL', warningFlags: [],
    operatorAuth: {}, licenseActivation: { activationState: 'ACTIVE' },
    diagnosticStatus: { diagnosticMode: false, diagnosticExpiresAt: null },
  } as never,
) as any;
check('CCW-01 funnel: claimCoverage travels with answerGrounding',
  funnelOut.claimCoverage?.schemaVersion === 'claim-cite-coverage-v1' && !!funnelOut.answerGrounding);

// CCW-02 — cited by the named proven source.
const cited = rebuilt('Revenue grew to 42 million in 2021.').claimCoverage;
check('CCW-02 supported claim is cited by the proven source',
  cited.applicable && cited.citedClaims === 1 && cited.claims.some((c: any) => c.cited && c.citedBy.includes('Annual Report')));

// CCW-03 — an invented figure is uncited and disclosed by name.
const mixed = rebuilt('Revenue grew to 42 million in 2021. Margins reached 87 percent.').claimCoverage;
check('CCW-03 unsupported claim is uncited and named in the disclosure',
  mixed.uncitedClaims === 1 && typeof mixed.disclosure === 'string' && mixed.disclosure.includes('87 percent'));

// CCW-04 — the admissibility rule. The raw module (no filter) DOES bind an unverified source; the wired
// helper must not. Asserting both halves proves the filter is what does the work.
const unverified = [{ label: 'model-claim', value: 'Margins reached 87 percent.', state: 'UNVERIFIED' }];
const rawBinds = buildClaimCiteCoverage('Margins reached 87 percent.', unverified).citedClaims === 1;
const wired = claimCoverageFor('Margins reached 87 percent.', unverified as never);
check('CCW-04 an UNVERIFIED source never cites on the wired path', rawBinds && wired.applicable && wired.citedClaims === 0);

console.log(`\nclaim-coverage-wired: ${passed}/4 PASS`);
}

main().catch((err) => { console.error(err); process.exit(1); });
