#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-outbound-gating-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND GATING VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { evaluateMetaPolicy } = await import('../../server/src/runtime/control-plane/meta-policy.js');
  const { recordBoundaryAction } = await import('../../server/src/runtime/control-plane/boundary-layer.js');

  const missingDedupe = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'notification',
    subjectId: 'notify-1',
    policyDomain: 'outbound_action',
    input: {
      confirmed: true,
    },
  });
  const needsConfirmation = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'notification',
    subjectId: 'notify-2',
    policyDomain: 'outbound_action',
    input: {
      idempotencyKey: 'notify-2',
      confirmed: false,
    },
  });
  const blankDedupe = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'notification',
    subjectId: 'notify-blank',
    policyDomain: 'outbound_action',
    input: {
      idempotencyKey: '   ',
      confirmed: true,
    },
  });
  const recorded = recordBoundaryAction({
    tenantId: 'primary',
    userId: 'tester',
    boundaryType: 'customer_notification',
    boundaryClass: 'OUTBOUND_SIDE_EFFECT',
    direction: 'EGRESS',
    targetLabel: 'sms:customer-1',
    request: { idempotencyKey: 'notify-3', confirmed: true },
    result: { queued: true },
    outcome: 'QUEUED',
  });

  harness.check(
    'OUT-01 duplicate-protection and idempotency are mandatory for outbound actions',
    missingDedupe.outcome === 'BLOCKED',
    `${missingDedupe.outcome}/${missingDedupe.reasonCode}`,
  );
  harness.check(
    'OUT-02 outbound actions require explicit confirmation before side effects',
    needsConfirmation.outcome === 'ESCALATE',
    `${needsConfirmation.outcome}/${needsConfirmation.reasonCode}`,
  );
  harness.check(
    'OUT-02B whitespace is not accepted as outbound idempotency protection',
    blankDedupe.outcome === 'BLOCKED' && blankDedupe.reasonCode === 'OUTBOUND_DEDUPE_REQUIRED',
    `${blankDedupe.outcome}/${blankDedupe.reasonCode}`,
  );
  harness.check(
    'OUT-03 governed outbound actions remain auditable after approval',
    recorded.boundaryClass === 'OUTBOUND_SIDE_EFFECT' && recorded.outcome === 'QUEUED',
    `${recorded.boundaryClass}/${recorded.outcome}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
