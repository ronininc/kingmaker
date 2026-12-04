#!/usr/bin/env tsx
/**
 * CLAIM-LEVEL CITE COVERAGE — the sovereign-KB coverage mechanism (knowledge-cite-coverage).
 *
 * The token-level hallucination rail (guardrails/answer-grounding.ts) partitions an answer's specifics
 * into supported/unsupported against a FLATTENED corpus and folds everything into numeric/textual. This
 * module adds the missing claim-level layer WITHOUT touching the rail: CLAIM UNITS, TYPED claims
 * (numeric / temporal / entity / general), PER-SOURCE binding (which source cites which claim), and a
 * per-claim `coverage` field so an answer can report cited-vs-uncited claims.
 *
 *   CC-01  a numeric claim binds on DIGIT-equality (formatting varies: "42%" ↔ "42 percent")
 *   CC-02  a TEMPORAL claim (year + month) is a first-class type and binds on year/month anchors
 *   CC-03  a multi-word ENTITY phrase binds only when a source carries the WHOLE phrase (no partial)
 *   CC-04  an uncited checkable claim is reported uncited, coverage 0, and named in the disclosure
 *   CC-05  general prose is checkable:false and EXCLUDED from the coverage ratio (applicable=false)
 *   CC-06  PER-SOURCE binding — citedBy names the exact source, not a flattened corpus
 *   CC-07  partial coverage — a claim whose anchors are only partly cited gets 0<coverage<1
 *   CC-08  byType tallies numeric/temporal/entity claims separately
 *   CC-09  GATE SENSITIVITY: a bare year classifies TEMPORAL, not numeric — the "more claim types"
 *          extension. Fold temporal back into numeric (delete the temporal branch) and this flips.
 *
 * Run: node ./server/node_modules/tsx/dist/cli.mjs tests/claim-cite-coverage/run.ts
 */
import { createResultsHarness } from '../meta-governance/setup.js';
import {
  buildClaimCiteCoverage,
  claimCoverageDisclosure,
  extractClaimAnchors,
  classifyClaim,
  splitClaims,
  CLAIM_CITE_COVERAGE_VERSION,
  type ClaimCiteSource,
} from '../../server/src/runtime/claim-cite-coverage.js';

const h = createResultsHarness('CLAIM-LEVEL CITE COVERAGE');
h.start();

// ── CC-01 numeric digit-equality binding (formatting-tolerant) ──────────────────────────────────
{
  const sources: ClaimCiteSource[] = [{ id: 'S1', text: 'The company reported revenue growth of 42 percent last quarter.' }];
  const report = buildClaimCiteCoverage('Revenue grew 42% year over year.', sources);
  const claim = report.claims[0];
  h.check('CC-01 "42%" binds to a source that writes "42 percent"',
    claim.type === 'numeric' && claim.cited && claim.citedBy.includes('S1') && claim.coverage === 1,
    `type=${claim.type} cited=${claim.cited} citedBy=${JSON.stringify(claim.citedBy)} coverage=${claim.coverage}`);
}

// ── CC-02 temporal claim binds on year + month ──────────────────────────────────────────────────
{
  const sources: ClaimCiteSource[] = [
    { id: 'S1', text: "The firm's operations began in March 2019 in Ohio." },
    { id: 'S2', text: 'An unrelated note about pricing.' },
  ];
  const report = buildClaimCiteCoverage('Operations began in March 2019.', sources);
  const claim = report.claims[0];
  h.check('CC-02 temporal claim is typed temporal, fully cited by S1 only',
    claim.type === 'temporal' && claim.fullyCited && claim.citedBy.length === 1 && claim.citedBy[0] === 'S1',
    `type=${claim.type} fullyCited=${claim.fullyCited} citedBy=${JSON.stringify(claim.citedBy)} anchors=${claim.anchors.length}`);
}

// ── CC-03 multi-word entity phrase binds only on the whole phrase ────────────────────────────────
{
  const yes: ClaimCiteSource[] = [{ id: 'A', text: 'Lockheed Martin delivered the satellite on schedule.' }];
  const partial: ClaimCiteSource[] = [{ id: 'B', text: 'Martin drove the satellite team hard this year.' }];
  const claimText = 'The satellite was built by Lockheed Martin.';
  const bound = buildClaimCiteCoverage(claimText, yes).claims[0];
  const notBound = buildClaimCiteCoverage(claimText, partial).claims[0];
  h.check('CC-03 "Lockheed Martin" cites only on the full phrase, not on "Martin" alone',
    bound.type === 'entity' && bound.cited && bound.citedBy.includes('A') && !notBound.cited,
    `boundType=${bound.type} bound=${bound.cited} partialCited=${notBound.cited}`);
}

// ── CC-04 uncited checkable claim + disclosure ───────────────────────────────────────────────────
{
  const sources: ClaimCiteSource[] = [{ id: 'S1', text: 'A short note about weather and traffic.' }];
  const report = buildClaimCiteCoverage('Orion generated 1200 megawatts.', sources);
  const claim = report.claims[0];
  const disclosure = claimCoverageDisclosure(report);
  h.check('CC-04 uncited claim: checkable, cited=false, coverage 0, named in disclosure',
    claim.checkable && !claim.cited && claim.coverage === 0
      && report.uncitedClaims === 1 && Boolean(disclosure) && (disclosure ?? '').includes('Orion generated 1200 megawatts'),
    `checkable=${claim.checkable} cited=${claim.cited} coverage=${claim.coverage} uncited=${report.uncitedClaims} disclosure=${disclosure ? 'yes' : 'null'}`);
}

// ── CC-05 general prose is not checkable and does not drag the ratio ─────────────────────────────
{
  const report = buildClaimCiteCoverage('This approach is generally considered reliable.', [{ id: 'S1', text: 'anything' }]);
  const claim = report.claims[0];
  h.check('CC-05 general prose → checkable:false, applicable:false, coverage 1, no disclosure',
    claim.type === 'general' && !claim.checkable && !report.applicable && report.coverage === 1
      && report.checkableClaims === 0 && claimCoverageDisclosure(report) === null,
    `type=${claim.type} checkable=${claim.checkable} applicable=${report.applicable} coverage=${report.coverage}`);
}

// ── CC-06 per-source binding (not a flattened corpus) ────────────────────────────────────────────
{
  const sources: ClaimCiteSource[] = [
    { id: 'CITES', text: 'Revenue grew 42 percent in the period.' },
    { id: 'OTHER', text: 'There were 99 apples in the unrelated basket.' },
  ];
  const claim = buildClaimCiteCoverage('Revenue grew 42%.', sources).claims[0];
  h.check('CC-06 citedBy names only the source that carries the specific',
    JSON.stringify(claim.citedBy) === JSON.stringify(['CITES']),
    `citedBy=${JSON.stringify(claim.citedBy)}`);
}

// ── CC-07 partial coverage across a claim's anchors ──────────────────────────────────────────────
{
  // Claim has 3 anchors: temporal 2020, numeric 500, entity Zeta. Source cites 500 + Zeta, not 2020.
  const sources: ClaimCiteSource[] = [{ id: 'S1', text: 'Zeta shipped 500 units during a strong stretch.' }];
  const claim = buildClaimCiteCoverage('In 2020, Zeta shipped 500 units.', sources).claims[0];
  const coverIsTwoThirds = Math.abs(claim.coverage - 2 / 3) < 1e-9;
  h.check('CC-07 a partly-cited claim reports 0<coverage<1 and fullyCited=false',
    claim.anchors.length === 3 && claim.cited && !claim.fullyCited && coverIsTwoThirds && claim.matchedAnchors.length === 2,
    `anchors=${claim.anchors.length} coverage=${claim.coverage} matched=${JSON.stringify(claim.matchedAnchors)}`);
}

// ── CC-08 byType tally ───────────────────────────────────────────────────────────────────────────
{
  const answer = [
    'Revenue grew 30% this period.',           // numeric
    'The plant opened in 2018.',               // temporal (bare year)
    'The rocket was built by Blue Origin.',    // entity
    'Overall the outlook looks broadly fine.', // general (uncheckable)
  ].join(' ');
  const report = buildClaimCiteCoverage(answer, []);
  h.check('CC-08 byType separates numeric/temporal/entity/general',
    report.byType.numeric.total === 1 && report.byType.temporal.total === 1
      && report.byType.entity.total === 1 && report.byType.general.total === 1
      && report.checkableClaims === 3,
    `numeric=${report.byType.numeric.total} temporal=${report.byType.temporal.total} entity=${report.byType.entity.total} general=${report.byType.general.total} checkable=${report.checkableClaims}`);
}

// ── CC-09 GATE SENSITIVITY: a bare year is TEMPORAL, not numeric ─────────────────────────────────
{
  const anchors = extractClaimAnchors('The report covered 2021.');
  const onlyTemporal = anchors.length === 1 && anchors[0].kind === 'temporal' && anchors[0].digits === '2021';
  h.check('CC-09 a bare in-range year classifies temporal (the more-claim-types extension)',
    onlyTemporal && classifyClaim(anchors) === 'temporal',
    `anchors=${JSON.stringify(anchors.map((a) => `${a.kind}:${a.value}`))} type=${classifyClaim(anchors)}`);
}

// ── CC-10 basic hygiene: split + schema version ──────────────────────────────────────────────────
{
  const claims = splitClaims('- First point.\n- Second point 2000.\nThird runs on? Yes.');
  const report = buildClaimCiteCoverage('nothing checkable here at all', []);
  h.check('CC-10 splitClaims strips bullets/sentences and schemaVersion is stable',
    claims.length === 4 && claims[0] === 'First point.' && report.schemaVersion === CLAIM_CITE_COVERAGE_VERSION,
    `claims=${JSON.stringify(claims)} version=${report.schemaVersion}`);
}

h.finish();
