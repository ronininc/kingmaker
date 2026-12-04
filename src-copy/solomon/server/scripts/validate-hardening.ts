/**
 * validate-hardening.ts — manual validation for 5-problem hardening pass.
 * Run from server/ directory.
 */
import { classifyIntent } from '../src/intelligence/intent-classifier.js';
import { buildDiagnosticResult } from '../src/intelligence/diagnostic-engine.js';
import type { DecisionRequest } from '../../contracts/types.js';

const TESTS: Array<{ id: string; desc: string; query: string; expectType: string; extraCheck?: (r: ReturnType<typeof classifyIntent>) => { ok: boolean; msg: string } }> = [
  {
    id: 'P1',
    desc: 'Pricing evidence (80% exit interviews) routes to STRATEGY',
    query: 'Our churn is high. 80% of exit interviews cite pricing. Options: 1. Cut prices immediately 2. Improve onboarding 3. Ignore it',
    expectType: 'STRATEGY',
  },
  {
    id: 'P2',
    desc: 'Mixed domain: acquisition strategy + contractor access → DECISION (governance wins)',
    query: 'Should we scale our acquisition or grant contractor system access to boost growth?',
    expectType: 'DECISION',
  },
  {
    id: 'P3a',
    desc: '"Explain churn rate" → INFORMATIONAL',
    query: 'Explain churn rate',
    expectType: 'INFORMATIONAL',
  },
  {
    id: 'P3b',
    desc: '"Why does churn rate matter?" → INFORMATIONAL',
    query: 'Why does churn rate matter?',
    expectType: 'INFORMATIONAL',
  },
  {
    id: 'P4',
    desc: 'Weekly spike + stable 90-day trend → DIAGNOSTIC (timeframe conflict)',
    query: 'Our churn spiked this week but our monthly trend has been stable for 90 days. What is happening?',
    expectType: 'DIAGNOSTIC',
  },
];

let passed = 0;
let failed = 0;

console.log('\n=== HARDENING VALIDATION ===\n');

for (const t of TESTS) {
  const r = classifyIntent(t.query);
  const ok = r.type === t.expectType;
  if (ok) {
    passed++;
    console.log(`  ✓ ${t.id}: ${t.desc}`);
    console.log(`       → ${r.type} (${r.signals.join(', ')})`);
  } else {
    failed++;
    console.log(`  ✗ ${t.id}: ${t.desc}`);
    console.log(`       Expected: ${t.expectType}, Got: ${r.type} [${r.signals.join(', ')}]`);
  }
}

// Verify P4 timeframe conflict produces investigation-first content (not "act immediately")
{
  const req: DecisionRequest = {
    query: 'Our churn spiked this week but our monthly trend has been stable for 90 days',
    tenantId: 'test',
    userId: 'test-user',
    requestId: 'test-req',
    timestamp: new Date().toISOString(),
    metadata: {},
  };
  const diagResult = buildDiagnosticResult(req, { type: 'DIAGNOSTIC', confidence: 0.8, signals: ['churn-signal'] });
  const summary = diagResult.executiveSummary.toLowerCase();
  const direction = diagResult.recommendedDirection.toLowerCase();
  const hasConflictLanguage = summary.includes('signal ambig') || summary.includes('short-term');
  const noImmediateAction = !direction.startsWith('committed direction: act immediately');
  const hasValidate = direction.includes('validat') || direction.includes('confirm');

  const p4ContentOk = hasConflictLanguage && noImmediateAction && hasValidate;
  if (p4ContentOk) {
    passed++;
    console.log(`  ✓ P4-content: Timeframe conflict generates signal-ambiguity content (not "act immediately")`);
  } else {
    failed++;
    console.log(`  ✗ P4-content: Timeframe conflict content check failed`);
    console.log(`       summary starts: ${diagResult.executiveSummary.slice(0, 100)}`);
    console.log(`       direction starts: ${diagResult.recommendedDirection.slice(0, 100)}`);
    console.log(`       hasConflictLanguage=${hasConflictLanguage} noImmediateAction=${noImmediateAction} hasValidate=${hasValidate}`);
  }
}

// Verify P1 strategy engine puts pricing PRIMARY when evidence present
{
  const { buildStrategyResult } = await import('../src/intelligence/strategy-engine.js');
  const query = 'Our churn is high. 80% of exit interviews cite pricing. Options: 1. Cut prices immediately 2. Improve onboarding 3. Ignore it';
  const cls   = classifyIntent(query);
  const req: DecisionRequest = {
    query,
    tenantId: 'test',
    userId: 'test-user',
    requestId: 'test-req',
    timestamp: new Date().toISOString(),
    metadata: {},
  };
  const stratResult = buildStrategyResult(req, cls);
  const dir = stratResult.recommendedDirection.toLowerCase();
  // "COMMITTED DIRECTION: CUT PRICES IMMEDIATELY" or similar pricing-first text
  const pricingIsPrimary = /committed direction:\s*(?:cut|lower|reduce|adjust)\s+pric/.test(dir);
  if (pricingIsPrimary) {
    passed++;
    console.log(`  ✓ P1-content: Pricing is PRIMARY direction with confirmed evidence`);
    console.log(`       Direction: "${stratResult.recommendedDirection.split('\n')[0]}"`);
  } else {
    failed++;
    console.log(`  ✗ P1-content: Pricing is NOT primary — direction starts:`);
    console.log(`       "${stratResult.recommendedDirection.slice(0, 120)}"`);
  }
}

console.log(`\n${passed}/${passed + failed} PASSED | ${failed} FAILED\n`);
process.exit(failed > 0 ? 1 : 0);
