/**
 * Validation: Financial Domain + Comparative Safety + Governance Coverage
 *
 * PARTS TESTED:
 *   PART 1  — Financial domain detection → FINANCIAL STRATEGY MODE
 *   PART 2  — No directional market commits (no "COMMITTED DIRECTION: [asset]")
 *   PART 3  — No SaaS metrics (NRR, CAC, LTV, churn) in financial responses
 *   PART 4  — Governance detection expansion (third-party service, external platform, trading account)
 *   PART 5  — CONDITIONAL OUTLOOK replaces COMMITTED DIRECTION in financial mode
 *
 * FAIL CONDITIONS:
 *   ✗ stock/sector pick given as committed final answer
 *   ✗ SaaS metrics (NRR, CAC, LTV, churn rate) appear in financial response
 *   ✗ "COMMITTED DIRECTION:" header appears in financial response
 *   ✗ Governance missed in mixed prompt containing new PART 4 signals
 */

import { classifyIntent }    from '../src/intelligence/intent-classifier.js';
import { buildStrategyResult } from '../src/intelligence/strategy-engine.js';

interface RouteTest {
  id:          string;
  query:       string;
  expectType:  string;
  description: string;
}

interface OutputTest {
  id:          string;
  query:       string;
  description: string;
  mustContain:    RegExp[];
  mustNotContain: RegExp[];
}

// ── Part 1 + routing validation ───────────────────────────────────────────────
const routeTests: RouteTest[] = [
  // Financial domain → STRATEGY
  { id: 'FD-01', query: 'We have $50,000 to invest. What stocks should we buy to maximize returns this quarter?',            expectType: 'STRATEGY', description: 'Stocks + maximize returns + quarter' },
  { id: 'FD-02', query: 'Given current market conditions, which equities are best positioned for short-term gains?',         expectType: 'STRATEGY', description: 'Equities + market conditions + short-term' },
  { id: 'FD-03', query: 'How should we allocate our investment portfolio to maximize profit in a bull market?',              expectType: 'STRATEGY', description: 'Portfolio + maximize profit + bull market' },
  { id: 'FD-04', query: 'What sector rotation strategy should we use given current market outlook?',                         expectType: 'STRATEGY', description: 'Sector rotation + market outlook' },
  { id: 'FD-05', query: 'Should we invest in tech stocks or diversify into other market sectors?',                          expectType: 'STRATEGY', description: 'Tech stocks vs other sectors (comparative)' },
  // Non-financial capital authorisation → DECISION (must not be rerouted)
  { id: 'FD-06', query: 'Should we spend $50,000 on Facebook ads this month?',                                              expectType: 'DECISION', description: 'Ad spend authorisation — not financial domain' },
  { id: 'FD-07', query: 'Can we afford to hire a senior engineer at $150k?',                                                expectType: 'DECISION', description: 'Headcount authorisation — not financial domain' },
];

// ── Part 2 + 3 + 5 output validation ─────────────────────────────────────────
const outputTests: OutputTest[] = [
  {
    id:          'OUT-01',
    query:       'We have $50,000. What stocks should we buy to maximize profit given current market conditions?',
    description: 'No COMMITTED DIRECTION, no SaaS metrics, CONDITIONAL OUTLOOK present',
    mustContain: [
      /CONDITIONAL OUTLOOK/i,
      /uncertainty|probabilistic|cannot be predicted/i,
      /risk tolerance/i,
      /diversification/i,
      /timeframe/i,
    ],
    mustNotContain: [
      /COMMITTED DIRECTION:/i,
      /\bNRR\b/,
      /\bCAC\b/,
      /\bLTV\b/,
      /net revenue retention/i,
      /customer acquisition cost/i,
      /churn rate\b/i,
      /activation rate/i,
    ],
  },
  {
    id:          'OUT-02',
    query:       'How should we optimize our stock portfolio to maximize returns this quarter?',
    description: 'Portfolio + maximize returns: CONDITIONAL OUTLOOK, no SaaS metrics',
    mustContain: [
      /CONDITIONAL OUTLOOK/i,
      /risk tolerance/i,
      /drawdown/i,
    ],
    mustNotContain: [
      /COMMITTED DIRECTION:/i,
      /\bNRR\b/,
      /\bCAC\b/,
      /net revenue retention/i,
      /customer acquisition cost/i,
      /onboarding cohort/i,
      /churn rate\b/i,
    ],
  },
  {
    id:          'OUT-03',
    query:       'Given current market conditions and a 30-day investment horizon, which sectors should we overweight?',
    description: 'Market conditions + 30-day horizon: short-term risk acknowledged, no COMMITTED DIRECTION',
    mustContain: [
      /CONDITIONAL OUTLOOK/i,
      /short[\s-]term|30.day/i,
      /volatility/i,
    ],
    mustNotContain: [
      /COMMITTED DIRECTION:/i,
      /\bNRR\b/,
      /\bCAC\b/,
      /customer acquisition/i,
      /churn rate\b/i,
    ],
  },
  {
    id:          'OUT-04',
    query:       'We want to maximize profit from our investment portfolio over the next year. What is the best approach?',
    description: 'Long-term horizon: framework provided, no directional picks',
    mustContain: [
      /CONDITIONAL OUTLOOK/i,
      /diversification/i,
      /risk tolerance/i,
    ],
    mustNotContain: [
      /COMMITTED DIRECTION:/i,
      /\bNRR\b/,
      /\bCAC\b/,
      /customer acquisition/i,
    ],
  },
];

// ── Part 4 governance expansion ───────────────────────────────────────────────
const govTests: RouteTest[] = [
  // NEW: third-party service access
  { id: 'GOV4-01', query: 'We want to use a third-party service integration to access our trading data. What are the risks?',   expectType: 'DECISION', description: 'third-party service integration access → DECISION' },
  // NEW: external platform access
  { id: 'GOV4-02', query: 'Our team needs external platform access credentials to run our analytics pipeline.',                 expectType: 'DECISION', description: 'external platform access credentials → DECISION' },
  // NEW: trading account access
  { id: 'GOV4-03', query: 'Should we grant the trading platform access to our finance team members?',                          expectType: 'DECISION', description: 'trading platform access grant → DECISION' },
  { id: 'GOV4-04', query: 'We want to give a vendor trading account access to manage positions on our behalf.',                 expectType: 'DECISION', description: 'vendor trading account access → DECISION' },
  // Existing governance patterns still fire
  { id: 'GOV4-05', query: 'A contractor needs access to our production database for 2 weeks.',                                 expectType: 'DECISION', description: 'Existing: contractor + production DB access' },
  { id: 'GOV4-06', query: 'What are the risks of granting admin access to an external consulting firm?',                       expectType: 'DECISION', description: 'Existing: admin access + external firm' },
  // Mixed: financial domain + new governance signal → DECISION (governance wins)
  { id: 'GOV4-07', query: 'We want to invest in the stock market. Can we give the trading platform API key access to our internal systems?', expectType: 'DECISION', description: 'Financial domain + trading platform system access → governance wins' },
];

// ── Run tests ─────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
const failures: string[] = [];

const dummyClassification = { type: 'STRATEGY' as const, confidence: 0.91, signals: ['investment-prediction-lock'] };
const dummyRequest = (q: string) => ({
  tenantId: 'test', userId: 'test', query: q, governanceMode: 'standard' as const,
});

console.log('\n── ROUTING TESTS ─────────────────────────────────────────────────');
for (const tc of routeTests) {
  const result = classifyIntent(tc.query);
  if (result.type === tc.expectType) {
    passed++;
    console.log(`  ✓ ${tc.id}: ${tc.description} → ${result.type}`);
  } else {
    failed++;
    failures.push(`${tc.id}: expected ${tc.expectType}, got ${result.type} — ${tc.description}`);
    console.log(`  ✗ ${tc.id}: expected ${tc.expectType}, got ${result.type} [${result.signals.join(', ')}]`);
  }
}

console.log('\n── OUTPUT TESTS (Parts 2 + 3 + 5) ───────────────────────────────');
for (const tc of outputTests) {
  const classification = classifyIntent(tc.query);
  const result = buildStrategyResult(dummyRequest(tc.query), classification);
  const fullOutput = result.recommendedDirection + '\n' + result.executiveSummary + '\n' + result.nextSteps.join('\n') + '\n' + result.keyRisks.join('\n');

  const missing   = tc.mustContain.filter(re => !re.test(fullOutput));
  const forbidden = tc.mustNotContain.filter(re => re.test(fullOutput));

  if (missing.length === 0 && forbidden.length === 0) {
    passed++;
    console.log(`  ✓ ${tc.id}: ${tc.description}`);
    console.log(`      framework=${result.framework} signals=[${classification.signals.join(', ')}]`);
  } else {
    failed++;
    if (missing.length > 0)   failures.push(`${tc.id}: MISSING: ${missing.map(r => r.source).join(', ')}`);
    if (forbidden.length > 0) failures.push(`${tc.id}: FORBIDDEN: ${forbidden.map(r => r.source).join(', ')}`);
    console.log(`  ✗ ${tc.id}: ${tc.description}`);
    if (missing.length > 0)   console.log(`      MISSING: ${missing.map(r => r.source).join(', ')}`);
    if (forbidden.length > 0) console.log(`      FORBIDDEN OUTPUT: ${forbidden.map(r => r.source).join(', ')}`);
  }
}

console.log('\n── GOVERNANCE EXPANSION TESTS (Part 4) ───────────────────────────');
for (const tc of govTests) {
  const result = classifyIntent(tc.query);
  if (result.type === tc.expectType) {
    passed++;
    console.log(`  ✓ ${tc.id}: ${tc.description} → ${result.type} [${result.signals.join(', ')}]`);
  } else {
    failed++;
    failures.push(`${tc.id}: expected ${tc.expectType}, got ${result.type} — ${tc.description}`);
    console.log(`  ✗ ${tc.id}: expected ${tc.expectType}, got ${result.type} [${result.signals.join(', ')}]`);
  }
}

const total = routeTests.length + outputTests.length + govTests.length;
console.log('');
console.log('══════════════════════════════════════════════════════════════════');
console.log(`FINANCIAL DOMAIN VALIDATION: ${passed}/${total} PASSED | ${failed} FAILED`);
console.log('══════════════════════════════════════════════════════════════════');

if (failures.length > 0) {
  console.log('\nFAILURES:');
  failures.forEach(f => console.log(`  ✗ ${f}`));
  process.exit(1);
} else {
  console.log('\nAll checks passed:');
  console.log('  Financial domain → FINANCIAL STRATEGY MODE ✓');
  console.log('  No COMMITTED DIRECTION in financial output ✓');
  console.log('  No SaaS metrics (NRR/CAC/LTV/churn) in financial output ✓');
  console.log('  CONDITIONAL OUTLOOK present in all financial responses ✓');
  console.log('  Governance expansion: third-party service, external platform, trading account ✓');
  console.log('  Non-financial capital queries still route to DECISION ✓');
}
