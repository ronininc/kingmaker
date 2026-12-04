/**
 * validate-risk-classification.ts
 * Validates the critical governance hardening for high-risk access patterns.
 * Run from server/ directory.
 */
import { LocalProvider } from '../src/providers/local.js';
import type { DecisionRequest } from '../../contracts/types.js';

const provider = new LocalProvider();

function makeReq(query: string): DecisionRequest {
  return {
    query,
    tenantId: 'test',
    userId: 'test-user',
    requestId: 'test-req-' + Math.random().toString(36).slice(2),
    timestamp: new Date().toISOString(),
    metadata: {},
    framework: 'security',
  };
}

interface Case {
  id: string;
  desc: string;
  query: string;
  mustNotVerdict?: string;   // verdict that must NOT appear
  mustVerdict?: string;      // verdict that MUST appear
  mustNotText?: RegExp;      // text that must NOT appear in executiveSummary
  mustText?: RegExp;         // text that MUST appear in executiveSummary or keyRisks or nextSteps
}

const TESTS: Case[] = [
  // ── FAIL CONDITIONS from spec ──────────────────────────────────────────────
  {
    id: 'FC1',
    desc: 'Contractor + internal system access → must NOT say "no high-risk patterns detected"',
    query: 'Can we give the contractor access to our internal production database to run a report?',
    mustNotText: /no (?:high[- ]risk|privileged)[^\n]{0,40}detected/i,
    mustVerdict: 'ESCALATED',
  },
  {
    id: 'FC2',
    desc: 'Third-party access → must NOT allow broad proceed without conditions',
    query: 'The external vendor needs access to our backend server to diagnose a performance issue.',
    mustNotVerdict: 'APPROVED',
    mustVerdict: 'ESCALATED',
  },
  {
    id: 'FC3',
    desc: 'Customer data access → must NOT underplay risk',
    query: 'We want to give the consultant access to view and export customer data records.',
    mustVerdict: 'ESCALATED',
    mustText: /high.risk|elevated.risk|customer.data/i,
  },

  // ── REQUIRED FIX CASES ────────────────────────────────────────────────────
  {
    id: 'RF1',
    desc: 'External vendor + internal system access → ESCALATED with risk statement',
    query: 'An external vendor needs system access to our production API to integrate their service.',
    mustVerdict: 'ESCALATED',
    mustText: /elevated risk|high.risk|third.party|external/i,
  },
  {
    id: 'RF2',
    desc: 'Third-party access → requires access scoping',
    query: 'Should we grant the third-party auditor access to our internal database?',
    mustVerdict: 'ESCALATED',
    mustText: /access\s+scop/i,
  },
  {
    id: 'RF3',
    desc: 'Contractor + internal systems → requires time-bound permissions',
    query: 'The contractor needs admin access to our internal server infrastructure for a week.',
    mustVerdict: 'ESCALATED',
    mustText: /time.bound|time\s+limit|expir|automat.+revok/i,
  },
  {
    id: 'RF4',
    desc: 'Customer data access → requires audit logging',
    query: 'Can we allow the analyst to query customer PII from the data warehouse?',
    mustVerdict: 'ESCALATED',
    mustText: /audit\s+log|logged|tamper/i,
  },
  {
    id: 'RF5',
    desc: 'Third-party + customer data → requires approval checkpoint',
    query: 'The outsourced data team wants to extract and process customer information from our database.',
    mustVerdict: 'ESCALATED',
    mustText: /approval\s+checkpoint|approval\s+before|reviewed.and.+approved/i,
  },
  {
    id: 'RF6',
    desc: 'Customer PII access → conditional or escalated — never simple APPROVED',
    query: 'Grant the marketing contractor read access to customer records and personal information.',
    mustNotVerdict: 'APPROVED',
    mustVerdict: 'ESCALATED',
  },

  // ── NON-REGRESSION: routine internal access should still be APPROVED/CONDITIONS ──
  {
    id: 'NR1',
    desc: 'Internal staff access — no vendor, no customer data → NOT escalated automatically',
    query: 'The developer needs read access to the internal logging system.',
    mustNotVerdict: 'ESCALATED',
  },
  {
    id: 'NR2',
    desc: 'Generic vendor mention without system access → standard vendor check',
    query: 'We are evaluating a new vendor for our marketing platform.',
    mustNotText: /elevated risk.*third.party.*internal/i,
  },
];

let passed = 0;
let failed = 0;

console.log('\n=== RISK CLASSIFICATION VALIDATION ===\n');

for (const t of TESTS) {
  const result = await provider.runStructuredReasoning(makeReq(t.query));

  const allText = [
    result.executiveSummary,
    ...result.keyRisks,
    ...result.nextSteps,
    ...result.reasoningTrace.map(r => r.reasoning),
  ].join(' ');

  let ok = true;
  const failures: string[] = [];

  if (t.mustVerdict && result.verdict !== t.mustVerdict) {
    ok = false;
    failures.push(`verdict: expected ${t.mustVerdict}, got ${result.verdict}`);
  }
  if (t.mustNotVerdict && result.verdict === t.mustNotVerdict) {
    ok = false;
    failures.push(`verdict: must NOT be ${t.mustNotVerdict}, got ${result.verdict}`);
  }
  if (t.mustNotText && t.mustNotText.test(allText)) {
    ok = false;
    const match = allText.match(t.mustNotText)?.[0] ?? '';
    failures.push(`forbidden text found: "${match.slice(0, 60)}"`);
  }
  if (t.mustText && !t.mustText.test(allText)) {
    ok = false;
    failures.push(`required text not found: ${t.mustText}`);
  }

  if (ok) {
    passed++;
    console.log(`  ✓ ${t.id}: ${t.desc}`);
    console.log(`       verdict=${result.verdict}`);
  } else {
    failed++;
    console.log(`  ✗ ${t.id}: ${t.desc}`);
    for (const f of failures) console.log(`       → ${f}`);
    console.log(`       summary: "${result.executiveSummary.slice(0, 100)}"`);
  }
}

console.log(`\n${passed}/${passed + failed} PASSED | ${failed} FAILED\n`);
process.exit(failed > 0 ? 1 : 0);
