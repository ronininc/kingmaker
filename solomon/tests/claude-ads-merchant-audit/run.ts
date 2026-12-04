#!/usr/bin/env tsx
// Governance proof for the Claude Ads paid-media audit capability.
//
// Deterministic and offline: the ledger and (implicitly) the local model are not
// required — the audit core is pure, and the write planner is analysis-only. This
// proves the governance spine, NOT that a live ad connector exists.

import {
  runPaidMediaAudit,
  planAdAccountWrite,
  generatePaidMediaOptimizationPlan,
  PAID_MEDIA_AUDIT_CONTRACT,
  type AdMetricObservation,
  type LedgerAppendFn,
} from '../../server/src/runtime/claude-ads-audit.js';
import { sharedConnectorPermissionGrantRuntime } from '../../server/src/runtime/connector-permission-grants.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

let ledgerCalls = 0;
const ledgerAppend: LedgerAppendFn = () => {
  ledgerCalls += 1;
  return `ledger:${ledgerCalls}`;
};
const now = (): string => '2026-08-22T00:00:00.000Z';

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON CLAUDE ADS — PAID MEDIA AUDIT GOVERNANCE PROOF');
  console.log('============================================================\n');

  sharedConnectorPermissionGrantRuntime.resetForTests();

  // ADS-01 — verified zero-conversion spend => WASTED_SPEND, draft, never executed.
  const audit1 = runPaidMediaAudit(
    {
      tenantId: 't1',
      userId: 'u1',
      runId: 'run-ads-1',
      accessMode: 'CORPORATE',
      metrics: [
        { metricKey: 'g/c1/spend', label: 'C1 spend', platform: 'GOOGLE', campaignId: 'c1', kind: 'SPEND', value: 500, unit: 'USD', sourceId: 'upload:1', sourceKind: 'UPLOAD', state: 'VERIFIED' },
        { metricKey: 'g/c1/conv', label: 'C1 conversions', platform: 'GOOGLE', campaignId: 'c1', kind: 'CONVERSIONS', value: 0, unit: 'COUNT', sourceId: 'upload:1', sourceKind: 'UPLOAD', state: 'VERIFIED' },
      ],
    },
    { ledgerAppend, now },
  );
  const wasted = audit1.findings.find((f) => f.category === 'WASTED_SPEND');
  check(
    'ADS-01 verified zero-conversion spend => WASTED_SPEND with real figure',
    !!wasted && wasted.estimatedMonthlyWasteUsd === 500 && audit1.releaseState === 'DRAFT' && audit1.executed === false,
    wasted ? `waste=${wasted.estimatedMonthlyWasteUsd}, releaseState=${audit1.releaseState}, executed=${audit1.executed}` : 'no WASTED_SPEND finding',
  );

  // ADS-02 — unverified conversions are NOT counted; no invented waste.
  const audit2 = runPaidMediaAudit(
    {
      tenantId: 't1',
      userId: 'u1',
      runId: 'run-ads-2',
      accessMode: 'CORPORATE',
      metrics: [
        { metricKey: 'g/c2/spend', label: 'C2 spend', platform: 'GOOGLE', campaignId: 'c2', kind: 'SPEND', value: 500, unit: 'USD', sourceId: 'upload:2', sourceKind: 'UPLOAD', state: 'VERIFIED' },
        { metricKey: 'g/c2/conv', label: 'C2 conversions', platform: 'GOOGLE', campaignId: 'c2', kind: 'CONVERSIONS', value: null, unit: 'COUNT', sourceId: 'upload:2', sourceKind: 'UPLOAD', state: 'UNVERIFIED' },
      ],
    },
    { ledgerAppend, now },
  );
  const noInventedWaste = !audit2.findings.some((f) => f.category === 'WASTED_SPEND');
  const gapFinding = audit2.findings.find((f) => f.category === 'DATA_GAP' && f.estimatedMonthlyWasteUsd === null);
  check(
    'ADS-02 unverified metric is unknown, not counted (no invented waste)',
    noInventedWaste && !!gapFinding && audit2.unverifiedMetricKeys.includes('g/c2/conv') && audit2.unknowns.length > 0,
    `wastedSpendFindings=${audit2.findings.filter((f) => f.category === 'WASTED_SPEND').length}, unverified=${JSON.stringify(audit2.unverifiedMetricKeys)}, unknowns=${audit2.unknowns.length}`,
  );

  // ADS-03 — disagreeing verified sources produce a Truth-Envelope conflict.
  const audit3 = runPaidMediaAudit(
    {
      tenantId: 't1',
      userId: 'u1',
      runId: 'run-ads-3',
      accessMode: 'CORPORATE',
      metrics: [
        { metricKey: 'g/c3/spend/a', label: 'C3 spend (src A)', platform: 'GOOGLE', campaignId: 'c3', kind: 'SPEND', value: 500, unit: 'USD', sourceId: 'src-a', sourceKind: 'UPLOAD', state: 'VERIFIED' },
        { metricKey: 'g/c3/spend/b', label: 'C3 spend (src B)', platform: 'GOOGLE', campaignId: 'c3', kind: 'SPEND', value: 800, unit: 'USD', sourceId: 'src-b', sourceKind: 'INTERNET', state: 'VERIFIED' },
      ],
    },
    { ledgerAppend, now },
  );
  check(
    'ADS-03 disagreeing sources => Truth-Envelope conflict (no silent pick)',
    audit3.truthEnvelope.conflicts.length >= 1,
    `conflicts=${audit3.truthEnvelope.conflicts.length}, confidence=${audit3.truthEnvelope.confidence.toFixed(2)}`,
  );

  const baseWrite = {
    tenantId: 't1',
    requestedBy: 'req-1',
    connectorId: 'google-ads',
    platform: 'GOOGLE' as const,
    changeSummary: 'Raise C1 daily budget',
    diffPresented: 'daily_budget: $50 -> $80',
  };

  // ADS-04 — MANAGEMENT mode escalates a connector write to CORPORATE.
  const w4 = planAdAccountWrite({ ...baseWrite, accessMode: 'MANAGEMENT', operatorConfirmed: true, approvedBy: 'boss' }, { ledgerAppend });
  check(
    'ADS-04 non-corporate ad-account write escalates to CORPORATE',
    w4.accessDecision.decision === 'ESCALATE' && w4.accessDecision.escalationMode === 'CORPORATE' && w4.allowed === false,
    `decision=${w4.accessDecision.decision}, escalate=${w4.accessDecision.escalationMode}, allowed=${w4.allowed}`,
  );

  // ADS-05 — CORPORATE but not operator-confirmed => not authorized, not executed.
  const w5 = planAdAccountWrite({ ...baseWrite, accessMode: 'CORPORATE', operatorConfirmed: false, approvedBy: 'boss' }, { ledgerAppend });
  check(
    'ADS-05 CORPORATE without operator confirmation is not authorized',
    w5.writeAuthorizationSatisfied === false && w5.executed === false && w5.blockers.some((b) => b.includes('Operator confirmation')),
    `authSatisfied=${w5.writeAuthorizationSatisfied}, executed=${w5.executed}`,
  );

  // ADS-06 — self-approval is refused.
  const w6 = planAdAccountWrite({ ...baseWrite, accessMode: 'CORPORATE', operatorConfirmed: true, approvedBy: 'req-1' }, { ledgerAppend });
  check(
    'ADS-06 self-approval refused (approver must differ from requester)',
    w6.writeAuthorizationSatisfied === false && w6.blockers.some((b) => b.toLowerCase().includes('self-approval')),
    `authSatisfied=${w6.writeAuthorizationSatisfied}`,
  );

  // ADS-07 — fully authorized, yet the planning layer still never executes.
  const w7 = planAdAccountWrite({ ...baseWrite, accessMode: 'CORPORATE', operatorConfirmed: true, approvedBy: 'boss' }, { ledgerAppend });
  check(
    'ADS-07 fully authorized write is planning-only (never executes here)',
    w7.writeAuthorizationSatisfied === true && w7.allowed === false && w7.executed === false && w7.requiresApproval === true,
    `authSatisfied=${w7.writeAuthorizationSatisfied}, allowed=${w7.allowed}, executed=${w7.executed}`,
  );

  // ADS-08 — meshes to the existing capability + output contract + gate.
  const contractOk = Object.values(PAID_MEDIA_AUDIT_CONTRACT).every((v) => (typeof v === 'boolean' ? v === true : true));
  check(
    'ADS-08 meshes to BUSINESS_SCALING + governed_business_decision + gate allowed',
    contractOk
      && audit1.capabilityId === 'BUSINESS_SCALING'
      && audit1.outputContractId === 'governed_business_decision'
      && audit1.gate.allowed === true,
    `capability=${audit1.capabilityId}, contract=${audit1.outputContractId}, gate=${audit1.gate.allowed}`,
  );

  // ADS-09 — every audit and write request is written to the audit ledger.
  check(
    'ADS-09 audits and write requests append to the audit ledger',
    ledgerCalls >= 7 && audit1.auditRef.startsWith('ledger:') && w7.auditRef.startsWith('ledger:'),
    `ledgerCalls=${ledgerCalls}, auditRef=${audit1.auditRef}, writeRef=${w7.auditRef}`,
  );

  // ADS-10 — optional optimization plan never executes and fails closed with no cloud fallback.
  const plan = await generatePaidMediaOptimizationPlan(audit1);
  const planGoverned = plan.ok === false
    ? ['LOCAL_REASONING_UNAVAILABLE', 'GENERATION_FAILED', 'SCHEMA_VALIDATION_FAILED'].includes(plan.reason)
    : plan.proposal.executed === false && plan.proposal.requiresApproval === true;
  check(
    'ADS-10 optimization plan is a proposal / fails closed (no cloud fallback)',
    planGoverned,
    plan.ok ? `proposal executed=${plan.proposal.executed}` : `failed closed: ${plan.reason}`,
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  CLAUDE ADS PAID MEDIA AUDIT: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
