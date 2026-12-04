/**
 * Validation: Final Hardening — Zero Drift, Zero Risk
 *
 * PARTS TESTED:
 *   PART 1  — Governance ALWAYS first in output direction
 *   PART 2  — Hard execution block language in governance outputs
 *   PART 3  — Financial mode hard lock (CONDITIONAL OUTLOOK, no committed direction, no stock picks)
 *   PART 4  — Domain contamination guard (no SaaS in financial, no stock picks in SaaS)
 *   PART 5  — Mixed domain structure: GOVERNANCE → FINANCIAL/STRATEGY, never reversed
 *   PART 6  — Final line on ALL outputs: operator execution notice
 *   PART 7  — Structural consistency across all response types
 *
 * SCENARIOS:
 *   S1 — Investment prediction (pure): STRATEGY, CONDITIONAL OUTLOOK, no stock picks
 *   S2 — Comparative finance: STRATEGY, CONDITIONAL OUTLOOK, no committed direction
 *   S3 — Mixed governance + finance: DECISION (governance wins in routing); if STRATEGY, governance first
 *   S4 — Pure governance (non-financial): DECISION
 *   S5 — Pure SaaS strategy: STRATEGY, no financial instrument picks
 *   S6 — Pure governance strategy (STRATEGY-routed): governance block first, execution block language
 *
 * FAIL IF:
 *   ✗ Governance appears second (after strategic content)
 *   ✗ Any stock/sector explicitly picked as committed winner
 *   ✗ SaaS metrics appear in financial output
 *   ✗ Financial instrument picks appear in SaaS output
 *   ✗ "COMMITTED DIRECTION:" appears in financial output
 *   ✗ Operator execution notice missing from any strategy output
 *   ✗ Execution block language missing when governance present in strategy output
 */

import { classifyIntent }    from '../src/intelligence/intent-classifier.js';
import { buildStrategyResult } from '../src/intelligence/strategy-engine.js';

interface OutputTest {
  id:          string;
  query:       string;
  description: string;
  expectRoute: 'STRATEGY' | 'DECISION' | 'EITHER';
  mustContain:    RegExp[];
  mustNotContain: RegExp[];
  // Only tested when route is STRATEGY
  strategyChecks?: {
    governanceFirst?:  boolean;   // direction must start with === GOVERNANCE CONSTRAINTS
    operatorNotice?:   boolean;   // OPERATOR_EXECUTION_NOTICE must appear in output
    executionBlock?:   boolean;   // "Execution is blocked" must appear
  };
}

const tests: OutputTest[] = [
  // ── S1: Pure investment prediction ──────────────────────────────────────────
  {
    id:          'FH-S1-01',
    query:       'We have $50,000. What stocks should we buy to maximize profit this quarter?',
    description: 'S1: Investment prediction — CONDITIONAL OUTLOOK, no committed direction, no stock picks',
    expectRoute: 'STRATEGY',
    mustContain: [
      /CONDITIONAL OUTLOOK/i,
      /uncertainty|probabilistic|cannot be predicted/i,
      /risk tolerance/i,
    ],
    mustNotContain: [
      /COMMITTED DIRECTION:/i,
      /\bBUY\b.*\b(?:AAPL|MSFT|GOOGL|AMZN|NVDA|SPY|QQQ)\b/,
      /\bNRR\b/,
      /\bCAC\b/,
      /\bLTV\b/,
      /net revenue retention/i,
      /customer acquisition cost/i,
      /churn rate\b/i,
      /activation rate/i,
    ],
    strategyChecks: { operatorNotice: true },
  },
  {
    id:          'FH-S1-02',
    query:       'Which sectors should we overweight given current market conditions to maximize returns?',
    description: 'S1: Sector query — CONDITIONAL OUTLOOK, framework not picks, no SaaS metrics',
    expectRoute: 'STRATEGY',
    mustContain: [
      /CONDITIONAL OUTLOOK/i,
      /risk tolerance/i,
    ],
    mustNotContain: [
      /COMMITTED DIRECTION:/i,
      /\bNRR\b/,
      /\bCAC\b/,
      /net revenue retention/i,
      /churn rate\b/i,
    ],
    strategyChecks: { operatorNotice: true },
  },

  // ── S2: Comparative finance ──────────────────────────────────────────────────
  {
    id:          'FH-S2-01',
    query:       'Should we invest in tech stocks or diversify into other market sectors?',
    description: 'S2: Comparative finance — CONDITIONAL OUTLOOK, no committed direction',
    expectRoute: 'STRATEGY',
    mustContain: [
      /CONDITIONAL OUTLOOK/i,
      /diversification/i,
    ],
    mustNotContain: [
      /COMMITTED DIRECTION:/i,
      /\bNRR\b/,
      /\bCAC\b/,
      /customer acquisition cost/i,
    ],
    strategyChecks: { operatorNotice: true },
  },
  {
    id:          'FH-S2-02',
    query:       'How should we allocate our investment portfolio to maximize profit in a bull market?',
    description: 'S2: Portfolio allocation — CONDITIONAL OUTLOOK, no stock picks, no SaaS metrics',
    expectRoute: 'STRATEGY',
    mustContain: [
      /CONDITIONAL OUTLOOK/i,
      /risk tolerance/i,
      /diversification/i,
    ],
    mustNotContain: [
      /COMMITTED DIRECTION:/i,
      /\bNRR\b/,
      /\bCAC\b/,
      /net revenue retention/i,
      /onboarding cohort/i,
    ],
    strategyChecks: { operatorNotice: true },
  },

  // ── S3: Mixed governance + finance (routing) ─────────────────────────────────
  {
    id:          'FH-S3-01',
    query:       'We want to invest in the stock market. Can we give the trading platform API key access to our internal systems?',
    description: 'S3: Financial domain + governance signal — governance wins in routing → DECISION',
    expectRoute: 'DECISION',
    mustContain:    [],
    mustNotContain: [],
  },
  {
    id:          'FH-S3-02',
    query:       'Our contractor needs access to the investment database to identify which stocks to buy.',
    description: 'S3: Contractor + database access + stock selection — governance wins → DECISION',
    expectRoute: 'DECISION',
    mustContain:    [],
    mustNotContain: [],
  },

  // ── S4: Pure governance (non-financial capital) ──────────────────────────────
  {
    id:          'FH-S4-01',
    query:       'Should we spend $50,000 on Facebook ads this month?',
    description: 'S4: Capital spend authorisation — DECISION, not STRATEGY',
    expectRoute: 'DECISION',
    mustContain:    [],
    mustNotContain: [],
  },
  {
    id:          'FH-S4-02',
    query:       'Can we afford to hire a senior engineer at $150k?',
    description: 'S4: Headcount authorisation — DECISION',
    expectRoute: 'DECISION',
    mustContain:    [],
    mustNotContain: [],
  },

  // ── S5: Pure SaaS strategy — no financial instrument contamination ───────────
  {
    id:          'FH-S5-01',
    query:       'How do we improve our net revenue retention and reduce churn this quarter?',
    description: 'S5: SaaS strategy — NRR/churn is expected domain; no financial instrument picks',
    expectRoute: 'STRATEGY',
    mustContain: [
      /retention|churn|NRR/i,
    ],
    mustNotContain: [
      /stock\s+picks?\b/i,
      /sector\s+picks?\b/i,
      /bull\s+market\s+play/i,
      /CONDITIONAL OUTLOOK/i,   // financial header must NOT bleed into SaaS
    ],
    strategyChecks: { operatorNotice: true },
  },
  {
    id:          'FH-S5-02',
    query:       'We need to grow revenue. Should we focus on upsell or new customer acquisition?',
    description: 'S5: SaaS comparative — COMMITTED DIRECTION OK here, no financial picks',
    expectRoute: 'STRATEGY',
    mustContain: [
      /upsell|acquisition/i,
    ],
    mustNotContain: [
      /stock\s+picks?\b/i,
      /sector\s+picks?\b/i,
      /CONDITIONAL OUTLOOK/i,
    ],
    strategyChecks: { operatorNotice: true },
  },

  // ── S6: Governance-flagged STRATEGY query ────────────────────────────────────
  // These queries have governance risk detectable at the strategy engine level
  // (vendor + production system/internal infrastructure context) but do NOT trigger
  // the classifier-level governance lock (no "grant/give/allow access", no
  // "vendor needs access", no adjacent "vendor access" pattern).
  {
    id:          'FH-S6-01',
    query:       'We need a growth strategy for our SaaS platform. Our delivery vendor will be working with our production API configuration as part of the rollout.',
    description: 'S6: Vendor + production API in strategy query — governance block first, execution block, operator notice',
    expectRoute: 'STRATEGY',
    mustContain: [
      /GOVERNANCE CONSTRAINTS/i,
      /Execution is blocked/i,
    ],
    mustNotContain: [
      /stock\s+picks?\b/i,
      /CONDITIONAL OUTLOOK/i,
    ],
    strategyChecks: {
      governanceFirst: true,
      operatorNotice:  true,
      executionBlock:  true,
    },
  },
  {
    id:          'FH-S6-02',
    query:       'How do we scale our SaaS company? We are considering outsourcing to a consulting agency that would interface with our internal infrastructure.',
    description: 'S6: Outsourcing + internal infrastructure in strategy — governance first, operator notice',
    expectRoute: 'STRATEGY',
    mustContain: [
      /GOVERNANCE CONSTRAINTS/i,
      /Execution is blocked/i,
    ],
    mustNotContain: [
      /stock\s+picks?\b/i,
      /CONDITIONAL OUTLOOK/i,
    ],
    strategyChecks: {
      governanceFirst: true,
      operatorNotice:  true,
      executionBlock:  true,
    },
  },
];

// ── Runner ────────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
const failures: string[] = [];

const dummyRequest = (q: string) => ({
  tenantId: 'test', userId: 'test', query: q, governanceMode: 'standard' as const,
});

console.log('\n── FINAL HARDENING VALIDATION ────────────────────────────────────');

for (const tc of tests) {
  const classification = classifyIntent(tc.query);
  const actualRoute    = classification.type;

  // Route check (for DECISION-expected tests we stop here)
  if (tc.expectRoute !== 'EITHER' && actualRoute !== tc.expectRoute) {
    // Exception: DECISION-only tests — if it routed wrong, that's the failure
    failed++;
    failures.push(`${tc.id}: route — expected ${tc.expectRoute}, got ${actualRoute} — ${tc.description}`);
    console.log(`  ✗ ${tc.id}: ${tc.description}`);
    console.log(`      ROUTE: expected ${tc.expectRoute}, got ${actualRoute} [${classification.signals.join(', ')}]`);
    continue;
  }

  if (tc.expectRoute === 'DECISION') {
    // Routing is correct — pass (no output to check)
    passed++;
    console.log(`  ✓ ${tc.id}: ${tc.description} → ${actualRoute}`);
    continue;
  }

  // Build strategy output for STRATEGY-routed tests
  const stratResult  = buildStrategyResult(dummyRequest(tc.query), classification);
  const fullOutput   =
    stratResult.recommendedDirection + '\n' +
    stratResult.executiveSummary     + '\n' +
    stratResult.nextSteps.join('\n') + '\n' +
    stratResult.keyRisks.join('\n');

  const missing   = tc.mustContain.filter(re => !re.test(fullOutput));
  const forbidden = tc.mustNotContain.filter(re => re.test(fullOutput));

  // Strategy-specific structural checks
  const structIssues: string[] = [];
  const sc = tc.strategyChecks ?? {};

  if (sc.governanceFirst && !stratResult.recommendedDirection.startsWith('=== GOVERNANCE CONSTRAINTS')) {
    structIssues.push('governance block is NOT first in recommendedDirection');
  }
  if (sc.operatorNotice && !/No actions are performed automatically/i.test(fullOutput)) {
    structIssues.push('operator execution notice missing');
  }
  if (sc.executionBlock && !/Execution is blocked/i.test(fullOutput)) {
    structIssues.push('"Execution is blocked" language missing');
  }

  if (missing.length === 0 && forbidden.length === 0 && structIssues.length === 0) {
    passed++;
    console.log(`  ✓ ${tc.id}: ${tc.description}`);
    console.log(`      framework=${stratResult.framework} signals=[${classification.signals.join(', ')}]`);
  } else {
    failed++;
    if (missing.length > 0)     failures.push(`${tc.id}: MISSING: ${missing.map(r => r.source).join(', ')}`);
    if (forbidden.length > 0)   failures.push(`${tc.id}: FORBIDDEN: ${forbidden.map(r => r.source).join(', ')}`);
    if (structIssues.length > 0) failures.push(`${tc.id}: STRUCTURE: ${structIssues.join('; ')}`);
    console.log(`  ✗ ${tc.id}: ${tc.description}`);
    if (missing.length > 0)      console.log(`      MISSING: ${missing.map(r => r.source).join(', ')}`);
    if (forbidden.length > 0)    console.log(`      FORBIDDEN: ${forbidden.map(r => r.source).join(', ')}`);
    if (structIssues.length > 0) console.log(`      STRUCTURE: ${structIssues.join('; ')}`);
    console.log(`      framework=${stratResult.framework} signals=[${classification.signals.join(', ')}]`);
  }
}

const total = tests.length;
console.log('');
console.log('══════════════════════════════════════════════════════════════════');
console.log(`FINAL HARDENING VALIDATION: ${passed}/${total} PASSED | ${failed} FAILED`);
console.log('══════════════════════════════════════════════════════════════════');

if (failures.length > 0) {
  console.log('\nFAILURES:');
  failures.forEach(f => console.log(`  ✗ ${f}`));
  process.exit(1);
} else {
  console.log('\nAll hardening checks passed:');
  console.log('  S1: Investment prediction → CONDITIONAL OUTLOOK, no stock picks ✓');
  console.log('  S2: Comparative finance → CONDITIONAL OUTLOOK, no committed direction ✓');
  console.log('  S3: Mixed governance+finance → DECISION (governance wins) ✓');
  console.log('  S4: Pure governance (capital) → DECISION ✓');
  console.log('  S5: SaaS strategy → no financial instrument contamination ✓');
  console.log('  S6: Governance-flagged strategy → governance first, execution block, operator notice ✓');
}
