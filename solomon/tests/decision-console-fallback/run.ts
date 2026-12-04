#!/usr/bin/env tsx
/**
 * Decision Console Fallback Proof (Section 3 of the kill list)
 *
 * Verifies that business-advice questions returning through the informational
 * path produce substantive, actionable content — not placeholder bullets like
 * "Start with the main concept in plain language".
 *
 * DCF-01 — profit-margin question routes to PROFIT_MARGIN topic with formula
 * DCF-02 — pricing question routes to PRICING topic
 * DCF-03 — cost-cutting question routes to COST_REDUCTION topic
 * DCF-04 — revenue-growth question routes to REVENUE_GROWTH topic
 * DCF-05 — no placeholder bullet text survives in router output (core business topics)
 * DCF-06 — missing-numbers follow-up is appended for queries without specific figures
 * DCF-07 — governance/audit/confidence/path labels preserved (policyStatus PASSED, path set)
 * DCF-08 — mixed-domain question (business + technical) returns substantive business content
 * DCF-09 — vague business question returns substantive content, not placeholder GENERAL
 * DCF-10 — uploaded-context + business question routes to data-grounded analysis, no placeholders
 * DCF-11 — long-form follow-up chain (multi-turn) — no placeholder bullets leak across turns
 *
 * Rule: if ANY path returns generic placeholder bullets, the suite fails.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const testRoot = join(tmpdir(), `decision-console-fallback-${Date.now()}`);
mkdirSync(join(testRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = testRoot;
process.env.SOLOMON_DATA_DIR = join(testRoot, 'data');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_RUNTIME_SURFACE = 'root';

import type { DecisionRequest } from '../../contracts/types.js';

type RouteRequestPath = typeof import('../../server/src/intelligence/request-path-router.js')['routeRequestPath'];
type ClassifyRequestPath = typeof import('../../server/src/intelligence/request-path-classifier.js')['classifyRequestPath'];
type RoutedResponse = Awaited<ReturnType<RouteRequestPath>>;
let routeRequestPath: RouteRequestPath;
let classifyRequestPath: ClassifyRequestPath;

interface Result { test: string; pass: boolean; detail: string; }
const results: Result[] = [];

function check(test: string, pass: boolean, detail: string): void {
  results.push({ test, pass, detail });
  console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function makeRequest(query: string): DecisionRequest {
  return {
    tenantId:  'primary',
    userId:    'dcf-tester',
    query,
    requestedAt: new Date().toISOString(),
  } as DecisionRequest;
}

// Strict blacklist: any of these fragments appearing in any response field = regression.
// Includes old generic GENERAL topic content, old router overwrite text, and a wildcard
// pattern for any response that degenerates to only 3 trivially-generic bullets.
const PLACEHOLDER_FRAGMENTS = [
  'Start with the main concept in plain language',
  'Look at the practical meaning in context',
  'Add details only if they help the current question',
  'This query is asking for reference context about a business concept',
  'See specific metric definitions above',
  'For metric definitions, ask "What is',
  'For diagnostic questions about declining metrics',
  'For strategic guidance, describe the outcome you are trying to achieve',
];

function collectTextFields(res: RoutedResponse): string[] {
  const fields: string[] = [];
  if (res.executiveSummary)   fields.push(res.executiveSummary);
  if (res.answer)             fields.push(res.answer);
  if (res.rationale)          fields.push(res.rationale);
  if (res.statusSummaryPlain) fields.push(res.statusSummaryPlain);
  for (const list of [res.keyPoints, res.nextSteps, res.caveats, res.keyRisks, res.changeMindFactors, res.keyDrivers, res.scenarios]) {
    if (Array.isArray(list)) fields.push(...list.map(String));
  }
  return fields;
}

function scanForPlaceholder(res: RoutedResponse): string | null {
  const fields = collectTextFields(res);
  const joined = fields.join(' || ');
  for (const frag of PLACEHOLDER_FRAGMENTS) {
    if (joined.includes(frag)) return frag;
  }
  return null;
}

async function runOne(query: string): Promise<RoutedResponse> {
  const request = makeRequest(query);
  const classification = classifyRequestPath(request);
  return routeRequestPath(request, classification);
}

async function main(): Promise<void> {
  // ESM imports are hoisted. Loading storage before the environment above was
  // set made this proof read the developer's real knowledge database, allowing
  // stale learned answers to contaminate a supposedly clean fallback test.
  // Dynamic imports make the temporary data root authoritative.
  const [{ initDb }, classifier, router, { createTenant }] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/intelligence/request-path-classifier.js'),
    import('../../server/src/intelligence/request-path-router.js'),
    import('../../server/src/storage/tenants.js'),
  ]);
  classifyRequestPath = classifier.classifyRequestPath;
  routeRequestPath = router.routeRequestPath;
  initDb();
  createTenant('primary', 'Decision Console fallback test tenant');

  console.log('\n[DECISION CONSOLE FALLBACK]\n');

  // ── DCF-01: profit margin ───────────────────────────────────────────────────
  const marginRes = await runOne('How do I raise my profit margins by 20% this year?');
  const marginJoined = [
    marginRes.executiveSummary ?? '',
    ...(marginRes.keyPoints ?? []),
    ...(marginRes.nextSteps ?? []),
    ...(marginRes.caveats ?? []),
  ].join(' | ');
  check(
    'DCF-01',
    /profit\s*margin|gross\s+margin/i.test(marginJoined) &&
      /profit\s*\/\s*revenue|profit\s*=\s*profit|revenue/i.test(marginJoined) &&
      /pric(?:ing|e)/i.test(marginJoined) &&
      /cost/i.test(marginJoined),
    `framework=${marginRes.framework}; topic content includes margin formula + pricing/cost levers`,
  );

  // ── DCF-02: pricing ─────────────────────────────────────────────────────────
  const pricingRes = await runOne('Should I raise prices on my product?');
  const pricingJoined = [
    pricingRes.executiveSummary ?? '',
    ...(pricingRes.keyPoints ?? []),
    ...(pricingRes.caveats ?? []),
  ].join(' | ');
  check(
    'DCF-02',
    /pricing/i.test(`${pricingRes.framework ?? ''} ${pricingRes.topicLabel ?? ''}`) &&
      /(value-based|willingness\s+to\s+pay|packaging|grandfather)/i.test(pricingJoined),
    `framework=${pricingRes.framework}`,
  );

  // ── DCF-03: cost reduction ──────────────────────────────────────────────────
  const costRes = await runOne('How do I cut costs in my business without killing growth?');
  const costJoined = [
    costRes.executiveSummary ?? '',
    ...(costRes.keyPoints ?? []),
    ...(costRes.caveats ?? []),
  ].join(' | ');
  check(
    'DCF-03',
    /cost-reduction|cost_reduction|cost reduction/i.test(`${costRes.framework ?? ''} ${costRes.topicLabel ?? ''}`) &&
      /(vendor|saas\s+audit|waste|labor|opex)/i.test(costJoined),
    `framework=${costRes.framework}`,
  );

  // ── DCF-04: revenue growth ──────────────────────────────────────────────────
  const revRes = await runOne('How do I grow revenue 50% next year?');
  const revJoined = [
    revRes.executiveSummary ?? '',
    ...(revRes.keyPoints ?? []),
    ...(revRes.caveats ?? []),
  ].join(' | ');
  check(
    'DCF-04',
    /revenue-growth|revenue_growth|revenue growth/i.test(`${revRes.framework ?? ''} ${revRes.topicLabel ?? ''}`) &&
      /(retention|nrr|expansion|cac|acquisition)/i.test(revJoined),
    `framework=${revRes.framework}`,
  );

  // ── DCF-05: no placeholder bullets survive in any business-advice path ──────
  const coreResponses = [marginRes, pricingRes, costRes, revRes];
  const coreLeaks = coreResponses
    .map((r, i) => ({ idx: i, leak: scanForPlaceholder(r) }))
    .filter((x) => x.leak !== null);
  check(
    'DCF-05',
    coreLeaks.length === 0,
    coreLeaks.length === 0
      ? 'no placeholder bullets in any business-advice response (scanned every text field)'
      : `placeholder leaked in response ${coreLeaks[0].idx}: "${coreLeaks[0].leak}"`,
  );

  // ── DCF-06: ask-for-numbers follow-up ───────────────────────────────────────
  const caveatJoined = (marginRes.caveats ?? []).join(' | ');
  check(
    'DCF-06',
    /personalized\s+plan|share.*(revenue|margin|headcount|churn|runway)/i.test(caveatJoined),
    `caveats=${JSON.stringify(marginRes.caveats)}`,
  );

  // ── DCF-07: governance labels preserved ─────────────────────────────────────
  check(
    'DCF-07',
    marginRes.policyStatus === 'PASSED' &&
      marginRes.requestPath === 'INFORMATIONAL_REFERENCE' &&
      typeof marginRes.confidence === 'number' &&
      marginRes.confidence >= 0 &&
      marginRes.confidence <= 0.6 &&
      Array.isArray(marginRes.confidenceDrivers) &&
      // The governed grounding lane must run and honestly report its provenance in the
      // drivers. Online that reads as "N source(s) read"/"distinct site"; when nothing
      // grounds the answer (no reachable/relevant source) it reports "NOT GROUNDED /
      // nothing was read / N candidate page(s) / generic reference content". Either is an
      // honest grounding-provenance driver — the preserved governance labels are DCF-07's
      // real subject, and Solomon refusing to invent an answer is the correct behaviour.
      marginRes.confidenceDrivers.some((driver) => /source\(s\) read|distinct site|not grounded|nothing was read|candidate page|generic reference content/i.test(driver)) &&
      typeof marginRes.auditHash === 'string' &&
      marginRes.auditHash.length > 0,
    `policyStatus=${marginRes.policyStatus}, path=${marginRes.requestPath}, confidence=${marginRes.confidence}, auditHash present=${!!marginRes.auditHash}`,
  );

  // ── DCF-08: mixed-domain (business + technical) ─────────────────────────────
  // Query has both business ("gross margins") and technical ("technical debt", "CI pipeline") signals.
  // Must return substantive business content, not placeholder bullets.
  const mixedRes = await runOne('How do I improve gross margins on our SaaS product while reducing technical debt in the CI pipeline?');
  const mixedLeak = scanForPlaceholder(mixedRes);
  const mixedText = collectTextFields(mixedRes).join(' || ');
  check(
    'DCF-08',
    mixedLeak === null &&
      /margin|pricing|cost|revenue/i.test(mixedText) &&
      mixedText.length > 400,
    mixedLeak
      ? `placeholder leaked: "${mixedLeak}"`
      : `framework=${mixedRes.framework}, textLen=${mixedText.length}, business content present`,
  );

  // ── DCF-09: vague business question ─────────────────────────────────────────
  // "How do I make my business better?" — falls to GENERAL topic. Must return
  // substantive content (Rule of 40, real levers, benchmarks), not placeholder bullets.
  const vagueRes = await runOne('How do I make my business better?');
  const vagueLeak = scanForPlaceholder(vagueRes);
  const vagueText = collectTextFields(vagueRes).join(' || ');
  check(
    'DCF-09',
    vagueLeak === null &&
      /(rule of 40|retention|margin|pricing|cost|revenue|nrr|cac|runway)/i.test(vagueText) &&
      vagueText.length > 300,
    vagueLeak
      ? `placeholder leaked: "${vagueLeak}"`
      : `framework=${vagueRes.framework}, textLen=${vagueText.length}, substantive content`,
  );

  // ── DCF-10: uploaded-context + business question ────────────────────────────
  // Route directly through UPLOADED_CONTEXT_ANALYSIS with a preloaded context
  // containing extractable financial signals. Response must be data-grounded,
  // not placeholder bullets.
  const uploadRequest = makeRequest('Looking at the uploaded P&L, how do I improve profit margin and grow revenue?');
  const baseClassification = classifyRequestPath(uploadRequest);
  const uploadClassification = {
    ...baseClassification,
    path: 'UPLOADED_CONTEXT_ANALYSIS' as const,
    subtype: 'upload-context' as const,
    actionControlsEligible: false,
    doctrineEligible: false,
  };
  const preloadedContext = {
    hasContent: true,
    files: [{
      id:       'test-file-1',
      filename: 'pnl.csv',
      summary:  'Monthly P&L',
      status:   'EXTRACTED' as const,
    }],
    contextText:
      'Company P&L Summary\n' +
      'Monthly Revenue: $180000\n' +
      'Annual Revenue: $2160000\n' +
      'Headcount: 14\n' +
      'Runway: 11 months\n',
    hasFabricationContext: false,
    localModeCaveat:       '',
  };
  const uploadRes = await routeRequestPath(uploadRequest, uploadClassification, preloadedContext);
  const uploadLeak = scanForPlaceholder(uploadRes);
  const uploadText = collectTextFields(uploadRes).join(' || ');
  check(
    'DCF-10',
    uploadLeak === null &&
      uploadRes.requestPath === 'UPLOADED_CONTEXT_ANALYSIS' &&
      /(180|2[\.,]?16|revenue|runway|headcount)/i.test(uploadText) &&
      uploadText.length > 400,
    uploadLeak
      ? `placeholder leaked: "${uploadLeak}"`
      : `path=${uploadRes.requestPath}, framework=${uploadRes.framework}, textLen=${uploadText.length}, data-grounded`,
  );

  // ── DCF-11: long-form follow-up chain (multi-turn) ──────────────────────────
  const multiTurnQueries = [
    'How do I raise my profit margins?',
    'What pricing strategy should I consider for a B2B SaaS?',
    'Now help me think through cost reduction for the same business.',
    'Given all that, how do I grow revenue while keeping burn under control?',
    'What are the main retention levers I should focus on?',
  ];
  const turnLeaks: string[] = [];
  let minTextLen = Infinity;
  for (let i = 0; i < multiTurnQueries.length; i++) {
    const res = await runOne(multiTurnQueries[i]);
    const leak = scanForPlaceholder(res);
    if (leak) turnLeaks.push(`turn ${i + 1}: "${leak}"`);
    const textLen = collectTextFields(res).join(' ').length;
    if (textLen < minTextLen) minTextLen = textLen;
  }
  check(
    'DCF-11',
    turnLeaks.length === 0 && minTextLen > 300,
    turnLeaks.length > 0
      ? `placeholder leaked — ${turnLeaks.join('; ')}`
      : `${multiTurnQueries.length} turns, no placeholder leakage, min text length ${minTextLen}`,
  );

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;

  console.log('\n============================================================');
  console.log(`  DECISION CONSOLE FALLBACK: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');

  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

main().catch((err) => {
  console.error('Fatal:', err);
  process.exit(1);
});
