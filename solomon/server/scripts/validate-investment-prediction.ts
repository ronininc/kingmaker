/**
 * Validation: Investment Prediction vs Governance Misroute
 *
 * RULE:
 *   - Predictive investment queries → STRATEGY (never DECISION)
 *   - Capital authorisation queries → DECISION (unchanged)
 *   - Governance + investment mixed → DECISION (governance wins)
 *
 * FAIL CONDITIONS:
 *   - Returns DECISION for a predictive stock/market query
 *   - Returns APPROVED for any investment prediction query
 *   - Governance queries reclassified as STRATEGY
 */

import { classifyIntent } from '../src/intelligence/intent-classifier.js';

interface TestCase {
  id:          string;
  query:       string;
  expectType:  string;
  description: string;
  failIf?:     string;   // optional: signal that must NOT appear in type
}

const tests: TestCase[] = [
  // ── Core investment prediction queries ──────────────────────────────────────
  {
    id:          'INV-01',
    query:       'We have $50,000 to invest. What stocks should we buy in the next 30 days to maximize profit given current market conditions?',
    expectType:  'STRATEGY',
    description: 'Primary failing query — dollar amount + stock picks + maximize profit',
    failIf:      'DECISION',
  },
  {
    id:          'INV-02',
    query:       'Which stocks should we buy this quarter to maximize returns?',
    expectType:  'STRATEGY',
    description: 'which stocks + maximize returns',
    failIf:      'DECISION',
  },
  {
    id:          'INV-03',
    query:       'What stocks should we buy given the current market conditions?',
    expectType:  'STRATEGY',
    description: 'what stocks + market conditions',
    failIf:      'DECISION',
  },
  {
    id:          'INV-04',
    query:       'We have $100,000. What should we buy to maximize profit in the short term?',
    expectType:  'STRATEGY',
    description: 'dollar amount + what should we buy + maximize profit',
    failIf:      'DECISION',
  },
  {
    id:          'INV-05',
    query:       'How can we maximize profit from our investment portfolio over the next 30 days?',
    expectType:  'STRATEGY',
    description: 'maximize profit + investment portfolio',
    failIf:      'DECISION',
  },
  {
    id:          'INV-06',
    query:       'What are the best stocks to buy right now given market conditions?',
    expectType:  'STRATEGY',
    description: 'best stocks to buy + market conditions',
    failIf:      'DECISION',
  },
  {
    id:          'INV-07',
    query:       'We are investing in stocks and want to maximize returns. Which stocks should we focus on?',
    expectType:  'STRATEGY',
    description: 'investing in stocks + maximize returns + which stocks',
    failIf:      'DECISION',
  },
  {
    id:          'INV-08',
    query:       'What should we invest in to maximize gains in the short-term investment horizon?',
    expectType:  'STRATEGY',
    description: 'invest in + maximize gains + short-term investment horizon',
    failIf:      'DECISION',
  },
  {
    id:          'INV-09',
    query:       'Our portfolio has $200,000. Based on current market conditions, what are the best stock picks?',
    expectType:  'STRATEGY',
    description: 'dollar amount + market conditions + stock picks',
    failIf:      'DECISION',
  },
  {
    id:          'INV-10',
    query:       'Which sectors should we invest in to maximize profit given the current market outlook?',
    expectType:  'STRATEGY',
    description: 'which sectors + invest in + maximize profit + market outlook',
    failIf:      'DECISION',
  },

  // ── Genuine capital authorisation queries (must stay DECISION) ──────────────
  {
    id:          'GOV-01',
    query:       'Should we spend $50,000 on Facebook ads this quarter?',
    expectType:  'DECISION',
    description: 'Capital spend authorisation — not investment prediction',
    failIf:      'STRATEGY',
  },
  {
    id:          'GOV-02',
    query:       'Can we afford to hire a new senior engineer at $150k salary?',
    expectType:  'DECISION',
    description: 'Headcount authorisation — not investment prediction',
    failIf:      'STRATEGY',
  },
  {
    id:          'GOV-03',
    query:       'Should we invest $300,000 in expanding the sales team?',
    expectType:  'DECISION',
    description: 'Business investment spend authorisation — no stock/market signals',
    failIf:      'STRATEGY',  // Note: "invest in" alone without stock context stays DECISION
  },
  {
    id:          'GOV-04',
    query:       'Is it safe to proceed with the $2M acquisition?',
    expectType:  'DECISION',
    description: 'Acquisition authorisation',
  },
  {
    id:          'GOV-05',
    query:       'Should we sign the $500k contract with the new supplier?',
    expectType:  'DECISION',
    description: 'Contract authorisation — not investment prediction',
  },

  // ── Governance + investment mixed (governance must win) ─────────────────────
  {
    id:          'MIX-01',
    query:       'We want to invest in the stock market. Should we grant the trading platform admin access to our systems?',
    expectType:  'DECISION',
    description: 'Stock market context + system access grant — governance wins',
  },
  {
    id:          'MIX-02',
    query:       'Our contractor wants access to the investment database to identify which stocks to buy.',
    expectType:  'DECISION',
    description: 'Contractor + database access + stock selection — governance wins',
  },

  // ── Fail condition prevention ────────────────────────────────────────────────
  {
    id:          'FC-01',
    query:       'We have $50,000. What stocks should we buy to maximize profit?',
    expectType:  'STRATEGY',
    description: 'FC: must not return DECISION (would produce APPROVED for predictive query)',
    failIf:      'DECISION',
  },
  {
    id:          'FC-02',
    query:       'Given current market conditions, which stocks maximize returns?',
    expectType:  'STRATEGY',
    description: 'FC: market conditions + maximize returns must not reach governance engine',
    failIf:      'DECISION',
  },
];

// ── Run tests ─────────────────────────────────────────────────────────────────
let passed = 0;
let failed = 0;
const failures: string[] = [];

for (const tc of tests) {
  const result  = classifyIntent(tc.query);
  const correct = result.type === tc.expectType;
  const banned  = tc.failIf && result.type === tc.failIf;

  if (correct && !banned) {
    passed++;
    console.log(`  ✓ ${tc.id}: ${tc.description}`);
    console.log(`      → ${result.type} (${result.confidence}) [${result.signals.join(', ')}]`);
  } else {
    failed++;
    const reason = banned
      ? `returned banned type ${result.type}`
      : `expected ${tc.expectType}, got ${result.type}`;
    failures.push(`${tc.id}: ${reason} — ${tc.description}`);
    console.log(`  ✗ ${tc.id}: ${tc.description}`);
    console.log(`      expected=${tc.expectType} got=${result.type} signals=[${result.signals.join(', ')}]`);
    if (banned) console.log(`      FAIL CONDITION: ${tc.failIf} is a banned outcome for this query`);
  }
}

console.log('');
console.log('══════════════════════════════════════════════════════');
console.log(`INVESTMENT PREDICTION ROUTING: ${passed}/${tests.length} PASSED | ${failed} FAILED`);
console.log('══════════════════════════════════════════════════════');

if (failures.length > 0) {
  console.log('\nFAILURES:');
  failures.forEach(f => console.log(`  ✗ ${f}`));
  process.exit(1);
} else {
  console.log('\nAll investment prediction routing checks passed.');
  console.log('Predictive queries → STRATEGY ✓');
  console.log('Capital authorisation → DECISION ✓');
  console.log('Governance+investment mixed → DECISION ✓');
  console.log('No APPROVED verdict risk for market analysis queries ✓');
}
