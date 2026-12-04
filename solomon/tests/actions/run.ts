#!/usr/bin/env tsx
import { createServer } from 'node:http';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';
import { standardizeEvaluationResponse } from '../../server/src/runtime/evaluation-response.js';
import { resolveRuntimeSystemState } from '../../server/src/runtime/system-state.js';
import {
  enrichEvaluationWithActionAuthority,
  approveGovernedAction,
  executeGovernedAction,
  resolveExecutionMode,
} from '../../server/src/runtime/action-authority.js';
import { replayDecision } from '../../server/src/runtime/replay-engine.js';
import { createReviewQueueItem } from '../../server/src/storage/reviews.js';
import { processReviewAction } from '../../server/src/runtime/review-engine.js';
import { saveConnectorCollection } from '../../server/src/providers/config-store.js';
import { resetProvider } from '../../server/src/providers/index.js';
import { activateProductLicenseToken, resetProductLicenseToken, resolveProductLicenseStatus } from '../../server/src/runtime/product-license.js';
import { issueSolomonToken } from '../../server/src/runtime/license-issuer.js';
import { findDecisionLedgerRecord } from '../../server/src/storage/ledger.js';
import { REVIEW_CONFIDENCE_THRESHOLD } from '../../server/src/config/constants.js';

interface Result { test: string; pass: boolean; detail: string; }
const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function onceListening(server: ReturnType<typeof createServer>): Promise<number> {
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve(typeof address === 'object' && address ? address.port : 0);
    });
  });
}

// Tokens must carry governed key metadata and a signature from the merchant_license key path,
// so the only way to mint a usable one is the real issuer bound to this deployment's request code.
function buildLicenseToken(): string {
  const status = resolveProductLicenseStatus();
  return issueSolomonToken({
    customerId: 'action-authority-suite',
    licensee: 'Action Test Operator',
    requestCode: status.request.requestCode,
    licenseType: 'STANDARD',
    expiryOverride: null,
  }).token;
}

async function main(): Promise<void> {
  const tenantId = `act-tenant-${Date.now()}`;
  const operatorId = 'action-operator';
  const envPath = join(process.cwd(), '.env');
  const originalEnv = existsSync(envPath) ? readFileSync(envPath, 'utf8') : '';
  let webhookPosts = 0;

  // The runtime defaults to SAFE_LOCAL, which blocks every non-local connector before health is
  // even probed. Execution over a webhook connector is only reachable in STANDARD policy with the
  // channel explicitly approved, so this suite has to declare that runtime to reach ACT-07+.
  const originalNetworkMode = process.env.SOLOMON_MODE;
  const originalApprovedChannels = process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS;
  process.env.SOLOMON_MODE = 'standard';
  process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = 'external-llm,webhook,rest';

  console.log('\n============================================================');
  console.log('  SOLOMON ACTION AUTHORITY VALIDATION SUITE');
  console.log('============================================================\n');

  const webhookServer = createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
      return;
    }

    if (req.method === 'POST' && req.url === '/hooks/events') {
      webhookPosts += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ delivered: true, count: webhookPosts }));
      return;
    }

    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false }));
  });

  const port = await onceListening(webhookServer);

  initDb();
  createTenant(tenantId, 'Action Test Tenant', 'standard');

  try {
    saveConnectorCollection([
      {
        id: 'local-core',
        type: 'local',
        label: 'Solomon Core',
        enabled: true,
        order: 0,
        model: 'solomon-core-v1',
        auth: {},
        config: {},
      },
      {
        id: 'webhook-primary',
        type: 'generic-webhook',
        label: 'Execution Webhook',
        enabled: true,
        order: 1,
        authType: 'none',
        baseUrl: `http://127.0.0.1:${port}`,
        capabilities: ['custom_action'],
        endpointTemplates: {
          deliveryPath: '/hooks/events',
          healthPath: '/health',
        },
        auth: {},
        config: { httpMethod: 'POST' },
        metadata: {},
        timeoutMs: 5000,
        retryPolicy: { maxAttempts: 1, backoffMs: 0 },
        model: 'n/a',
      },
    ] as any);
    resetProvider();

    process.env.SOLOMON_EXECUTION_MODE = 'standard';

    const request = {
      tenantId,
      userId: operatorId,
      query: 'Should we renew the $10,000 annual analytics platform contract for the operations team?',
      framework: 'procurement',
      declaredValue: 10000,
      governanceMode: 'standard' as const,
    };

    const raw = await evaluateDecision(request);
    const runtimeState = await resolveRuntimeSystemState();
    const standardized = standardizeEvaluationResponse(request, raw, 'trace-action-standard', runtimeState);
    const governed = await enrichEvaluationWithActionAuthority(request, standardized, runtimeState);
    const action = governed.actionPlan?.[0];

    check('ACT-01 action plan is always generated', Boolean(action), `actions=${governed.actionPlan?.length ?? 0}`);
    check('ACT-02 invalid execution mode fails closed to standard', resolveExecutionMode('bogus') === 'standard', `mode=${resolveExecutionMode('bogus')}`);
    check('ACT-03 STANDARD_MODE disables execution', governed.executionAllowed === false && governed.executionMode === 'standard', `allowed=${governed.executionAllowed} mode=${governed.executionMode}`);

    if (!action) {
      throw new Error('Action plan missing');
    }

    const standardAttempt = await executeGovernedAction({
      actionId: action.actionId,
      tenantId,
      operatorId,
      traceId: 'trace-standard-attempt',
    });
    check(
      'ACT-04 STANDARD_MODE never executes actions',
      standardAttempt.execution.executionState === 'REJECTED' && webhookPosts === 0,
      `state=${standardAttempt.execution.executionState} posts=${webhookPosts}`,
    );

    process.env.SOLOMON_EXECUTION_MODE = 'high-risk';
    activateProductLicenseToken(buildLicenseToken());

    const highRiskRequest = {
      tenantId,
      userId: operatorId,
      query: 'Should we proceed with the routine $4,000 procurement renewal for our internal reporting software?',
      framework: 'procurement',
      declaredValue: 4000,
      governanceMode: 'standard' as const,
    };
    const highRaw = await evaluateDecision(highRiskRequest);
    const highState = await resolveRuntimeSystemState();
    const highStandardized = standardizeEvaluationResponse(highRiskRequest, highRaw, 'trace-action-high-risk', highState);
    const highGoverned = await enrichEvaluationWithActionAuthority(highRiskRequest, highStandardized, highState);
    const highAction = highGoverned.actionPlan?.[0];

    if (!highAction) {
      throw new Error('High-risk action plan missing');
    }

    const noApprovalAttempt = await executeGovernedAction({
      actionId: highAction.actionId,
      tenantId,
      operatorId,
      traceId: 'trace-high-risk-unapproved',
    });
    check(
      'ACT-05 HIGH_RISK_MODE still requires approval',
      noApprovalAttempt.execution.executionState === 'REJECTED' && webhookPosts === 0,
      `state=${noApprovalAttempt.execution.executionState} posts=${webhookPosts}`,
    );

    const approval = await approveGovernedAction({
      actionId: highAction.actionId,
      tenantId,
      operatorId,
      approvalState: 'APPROVED',
      rationale: 'Operator reviewed the action, validated scope, and explicitly authorizes controlled execution.',
      traceId: 'trace-high-risk-approval',
    });
    check(
      'ACT-06 approval is required and logged',
      approval.plan.approvalState === 'APPROVED' && approval.approval.operatorId === operatorId,
      `approval=${approval.plan.approvalState} operator=${approval.approval.operatorId}`,
    );

    const executed = await executeGovernedAction({
      actionId: highAction.actionId,
      tenantId,
      operatorId,
      traceId: 'trace-high-risk-execution',
    });
    // executionAllowed is asserted alongside the outcome because it is the precondition the rest of
    // this case rests on. Without it a governance block upstream reads as a bare REJECTED here and
    // the suite says only "it did not run" — which is how a product-wide execution block sat in
    // this suite as four opaque failures instead of one named cause.
    check(
      'ACT-07 HIGH_RISK_MODE executes only after approval',
      executed.execution.executionState === 'SUCCEEDED' && webhookPosts === 1 && highGoverned.executionAllowed === true,
      `state=${executed.execution.executionState} posts=${webhookPosts} executionAllowed=${highGoverned.executionAllowed} posture=${highGoverned.escalation?.posture}`,
    );

    const replay = await replayDecision(highGoverned.decisionId, tenantId);
    check(
      'ACT-08 replay is safe and does not re-trigger execution',
      webhookPosts === 1 && (replay.actionPlan?.[0]?.executionState === 'SUCCEEDED'),
      `posts=${webhookPosts} replayState=${replay.actionPlan?.[0]?.executionState ?? 'missing'}`,
    );

    // ACT-09/ACT-10 reuse the action ACT-07 already executed: everything else about it stays
    // permitting, so the ONLY thing that can change the outcome is the review queue gate.
    const reviewItem = createReviewQueueItem({
      decisionId: highGoverned.decisionId,
      tenantId,
      userId: operatorId,
      verdict: highGoverned.verdict,
      query: highRiskRequest.query,
      framework: highGoverned.framework,
      confidence: highGoverned.confidence,
      escalationReasons: ['Human review required before this decision may act.'],
    });

    const pendingReviewAttempt = await executeGovernedAction({
      actionId: highAction.actionId,
      tenantId,
      operatorId,
      traceId: 'trace-review-pending',
    });
    // The message is asserted, not just the REJECTED state: every other gate in executeGovernedAction
    // also rejects, so a state-only assertion passes when something entirely unrelated refused and
    // the review gate was never consulted. Naming the gate is the only way this case proves the
    // thing it claims to prove.
    check(
      'ACT-09 pending human review blocks execution',
      pendingReviewAttempt.execution.executionState === 'REJECTED'
        && webhookPosts === 1
        && /human review of this decision is PENDING/i.test(pendingReviewAttempt.execution.message ?? ''),
      `state=${pendingReviewAttempt.execution.executionState} posts=${webhookPosts} message=${pendingReviewAttempt.execution.message}`,
    );

    await processReviewAction({
      reviewItemId: reviewItem.id,
      tenantId,
      reviewerId: 'review-operator',
      action: 'APPROVE',
      rationale: 'Reviewer confirmed the procurement renewal scope and approves the governed action.',
    });

    const approvedReviewAttempt = await executeGovernedAction({
      actionId: highAction.actionId,
      tenantId,
      operatorId,
      traceId: 'trace-review-approved',
    });
    check(
      'ACT-10 approved human review permits execution',
      approvedReviewAttempt.execution.executionState === 'SUCCEEDED' && webhookPosts === 2,
      `state=${approvedReviewAttempt.execution.executionState} posts=${webhookPosts}`,
    );

    // ACT-11 pins the ORDER of the evidence confidence ceiling relative to the governance gates.
    //
    // Evidence is not attached until source attribution runs later in the route, so the ceiling
    // computed inside the decision engine sees nothing and reads `ungrounded` for every
    // non-deterministic query. That is fine for a REPORTING correction and fatal for a gate input:
    // when the ceiling ran before computeEscalation, every such decision got a constant 0.35
    // against a 0.55 HOLD threshold, so escalation returned HOLD, governanceAllowsExecution refused,
    // and high-risk execution was unreachable across the whole product — ACT-07 through ACT-10.
    //
    // Both halves are asserted together because either one alone can be satisfied by breaking the
    // other: deleting the ceiling would free execution while making the AUDITED number dishonest,
    // and moving it back above the gates would keep the audited number honest while permanently
    // blocking execution. The claimed value is read back from the cap driver and checked against the
    // review threshold so the posture expectation is justified by data, not by assumption.
    const capDriver = (highRaw.confidenceDrivers ?? []).find((driver) => driver.startsWith('Capped from '));
    const claimedConfidence = Number(/^Capped from ([0-9.]+)/.exec(capDriver ?? '')?.[1] ?? NaN);
    const ledgerRecord = findDecisionLedgerRecord(highGoverned.decisionId, tenantId);
    const auditedConfidence = ledgerRecord
      ? (JSON.parse(ledgerRecord.responsePayload) as { confidence?: number }).confidence
      : undefined;
    // Asserted as the INVARIANT rather than a literal 0.35. There is more than one ceiling — evidence
    // sufficiency and the anti-hallucination rail — and which one binds depends on the answer text,
    // so pinning the number pinned an implementation detail while leaving the actual property
    // ("the audited number IS the returned number") unstated. It held at 0.35 only because the rail
    // ran downstream of the ledger write and could not lower what was already persisted.
    check(
      'ACT-11 evidence ceiling corrects the audited number without deciding the posture',
      auditedConfidence === highRaw.confidence
        && highRaw.confidence < claimedConfidence
        && claimedConfidence >= REVIEW_CONFIDENCE_THRESHOLD
        && highRaw.escalation?.posture !== 'HOLD',
      `audited=${auditedConfidence} returned=${highRaw.confidence} claimed=${claimedConfidence} posture=${highRaw.escalation?.posture}`,
    );
  } finally {
    webhookServer.close();
    writeFileSync(envPath, originalEnv, 'utf8');
    process.env.SOLOMON_EXECUTION_MODE = 'standard';
    if (originalNetworkMode === undefined) delete process.env.SOLOMON_MODE;
    else process.env.SOLOMON_MODE = originalNetworkMode;
    if (originalApprovedChannels === undefined) delete process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS;
    else process.env.SOLOMON_APPROVED_OUTBOUND_CHANNELS = originalApprovedChannels;
    resetProductLicenseToken();
    resetProvider();
  }

  const passed = results.filter((result) => result.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  ACTIONS: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');

  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
