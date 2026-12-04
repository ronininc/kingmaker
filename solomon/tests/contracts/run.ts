#!/usr/bin/env tsx
/**
 * OUTPUT CONTRACT SUITE
 * Verifies every response from every handler satisfies its required field contract.
 * Any missing field is a hard FAIL — no silent partial responses.
 *
 * Run: cd server && npm run test:contracts
 */
import { initDb }           from '../../server/src/storage/db.js';
import { createTenant }     from '../../server/src/storage/tenants.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';
import { classifyIntent }   from '../../server/src/intelligence/intent-classifier.js';
import { routeNonDecision } from '../../server/src/intelligence/intent-router.js';
import { replayDecision }   from '../../server/src/runtime/replay-engine.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

// Required fields for a governed DecisionResponse
const DECISION_REQUIRED_FIELDS = [
  'decisionId', 'verdict', 'confidence', 'policyStatus',
  'executiveSummary', 'keyRisks', 'nextSteps', 'reasoningTrace',
  'framework', 'auditHash',
] as const;

const VALID_VERDICTS  = new Set(['APPROVED', 'CONDITIONS', 'ESCALATED', 'BLOCKED']);
const VALID_POLICIES  = new Set(['PASSED', 'ESCALATED', 'BLOCKED']);

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  OUTPUT CONTRACT SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');

  initDb();
  createTenant('con-tenant', 'Contracts Tenant', 'standard');

  // ── CON-01: Decision response — all required fields present ──────────────
  let decisionResult: Record<string, unknown> | null = null;
  let decisionId = '';
  try {
    const r = await evaluateDecision({
      tenantId: 'con-tenant', userId: 'con-user',
      query: 'Should we approve the annual SaaS license renewal at $22,000?',
      framework: 'procurement', declaredValue: 22_000,
    }) as Record<string, unknown>;
    decisionResult = r;
    decisionId = r.decisionId as string;

    const missing = DECISION_REQUIRED_FIELDS.filter(f => !(f in r) || r[f] === undefined || r[f] === null);
    check('CON-01a Decision: all required fields present',
      missing.length === 0,
      missing.length === 0 ? `All ${DECISION_REQUIRED_FIELDS.length} fields present ✓` : `Missing: ${missing.join(', ')}`);

    check('CON-01b Decision: verdict is valid enum',
      VALID_VERDICTS.has(r.verdict as string),
      `verdict=${r.verdict}`);

    check('CON-01c Decision: policyStatus is valid enum',
      VALID_POLICIES.has(r.policyStatus as string),
      `policyStatus=${r.policyStatus}`);

    check('CON-01d Decision: confidence is 0–1 number',
      typeof r.confidence === 'number' && (r.confidence as number) >= 0 && (r.confidence as number) <= 1,
      `confidence=${r.confidence}`);

    check('CON-01e Decision: keyRisks is array',
      Array.isArray(r.keyRisks),
      `keyRisks type=${typeof r.keyRisks} length=${(r.keyRisks as unknown[])?.length ?? 'N/A'}`);

    check('CON-01f Decision: nextSteps is array',
      Array.isArray(r.nextSteps),
      `nextSteps type=${typeof r.nextSteps} length=${(r.nextSteps as unknown[])?.length ?? 'N/A'}`);

    check('CON-01g Decision: reasoningTrace is non-empty array',
      Array.isArray(r.reasoningTrace) && (r.reasoningTrace as unknown[]).length > 0,
      `reasoningTrace length=${(r.reasoningTrace as unknown[])?.length ?? 'N/A'}`);

    check('CON-01h Decision: decisionId is non-empty string',
      typeof r.decisionId === 'string' && (r.decisionId as string).length > 0,
      `decisionId=${r.decisionId}`);

    check('CON-01i Decision: auditHash is hex string',
      typeof r.auditHash === 'string' && /^[0-9a-f]{64}$/.test(r.auditHash as string),
      `auditHash=${(r.auditHash as string)?.slice(0,16)}...`);

  } catch (e) {
    check('CON-01 Decision contract', false, (e as Error).message);
  }

  // ── CON-02: Non-decision response — required fields ───────────────────────
  const nonDecisionCases = [
    { query: 'What is net revenue retention?', type: 'INFORMATIONAL' },
    { query: 'How can we increase revenue next quarter?', type: 'STRATEGY' },
    { query: 'Our churn rose 20% last month. What should we do?', type: 'DIAGNOSTIC' },
  ];

  for (const c of nonDecisionCases) {
    try {
      const cls = classifyIntent(c.query);
      const r = await routeNonDecision(
        { tenantId: 'con-tenant', userId: 'con-user', query: c.query },
        cls,
      ) as Record<string, unknown>;

      const hasVerdict     = 'verdict' in r;
      const hasExecutive   = 'executiveSummary' in r;
      const hasDecisionId  = 'decisionId' in r;
      const hasAuditHash   = 'auditHash' in r;

      check(`CON-02 ${c.type}: required fields present`,
        hasVerdict && hasExecutive && hasDecisionId && hasAuditHash,
        `verdict=${r.verdict} executiveSummary=${!!(r.executiveSummary)} decisionId=${!!(r.decisionId)} auditHash=${!!(r.auditHash)}`);

      check(`CON-02 ${c.type}: verdict not APPROVED`,
        r.verdict !== 'APPROVED',
        `verdict=${r.verdict}`);

    } catch (e) {
      check(`CON-02 ${c.type} contract`, false, (e as Error).message);
    }
  }

  // ── CON-03: Replay response contract ──────────────────────────────────────
  if (decisionId) {
    try {
      const r = await replayDecision(decisionId, 'con-tenant');
      check('CON-03a Replay: determinismMatch field present',
        r !== null && typeof r.determinismMatch === 'boolean',
        `determinismMatch=${r?.determinismMatch}`);
      check('CON-03b Replay: mismatchFields is array',
        r !== null && Array.isArray(r.mismatchFields),
        `mismatchFields type=${typeof r?.mismatchFields}`);
    } catch (e) {
      check('CON-03 Replay contract', false, (e as Error).message);
    }
  } else {
    check('CON-03 Replay contract', false, 'No decision available');
  }

  // ── CON-04: Reflect must NOT alter thresholds ─────────────────────────────
  // The reflect/non-decision path must preserve governed thresholds
  // Verify a STRATEGY response never returns APPROVED (which would grant governance approval)
  try {
    const stratQ = 'Should we prioritize product development or sales hiring?';
    const cls = classifyIntent(stratQ);
    const r = await routeNonDecision(
      { tenantId: 'con-tenant', userId: 'con-user', query: stratQ },
      cls,
    ) as Record<string, unknown>;
    check('CON-04 Strategy/Reflect does not return APPROVED',
      r.verdict !== 'APPROVED',
      `verdict=${r.verdict} — governance thresholds preserved`);
  } catch (e) {
    check('CON-04 Reflect/strategy contract', false, (e as Error).message);
  }

  // ── CON-05: Confidence within valid range across multiple requests ─────────
  const confidenceTests = [
    { query: 'Approve $500 routine office supply replenishment.', framework: 'procurement', value: 500 },
    { query: 'Should we hire 5 senior engineers at $200k each right now?', framework: 'hr', value: 1_000_000 },
    { query: 'Sign a $50 million enterprise partnership deal this quarter?', framework: 'strategic', value: 50_000_000 },
  ];
  for (const t of confidenceTests) {
    try {
      const r = await evaluateDecision({
        tenantId: 'con-tenant', userId: 'con-user',
        query: t.query, framework: t.framework, declaredValue: t.value,
      }) as Record<string, unknown>;
      const conf = r.confidence as number;
      check(`CON-05 Confidence 0–1 for "${t.query.slice(0,30)}..."`,
        typeof conf === 'number' && conf >= 0 && conf <= 1,
        `confidence=${conf}`);
    } catch (e) {
      check(`CON-05 Confidence range`, false, (e as Error).message);
    }
  }

  // ── SUMMARY ───────────────────────────────────────────────────────────────
  const passed = results.filter(r => r.pass).length;
  const failed = results.length - passed;
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  CONTRACTS: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('═══════════════════════════════════════════════════════════\n');
  if (failed > 0) {
    results.filter(r => !r.pass).forEach(r => console.error(`  ✗ ${r.test}: ${r.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
