#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-policy-engine-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON META POLICY VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { evaluateMetaPolicy } = await import('../../server/src/runtime/control-plane/meta-policy.js');

  const allowed = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'codegen_request',
    subjectId: 'codegen-1',
    policyDomain: 'code_generation',
    input: {
      promptLength: 80,
      requestedOnline: false,
      internetMode: 'OFFLINE_LOCAL_ONLY',
    },
  });
  const allowedAgain = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'codegen_request',
    subjectId: 'codegen-1',
    policyDomain: 'code_generation',
    input: {
      promptLength: 80,
      requestedOnline: false,
      internetMode: 'OFFLINE_LOCAL_ONLY',
    },
  });

  harness.check(
    'POL-01 deterministic policy inputs produce the same outcome and reason code',
    allowed.outcome === allowedAgain.outcome && allowed.reasonCode === allowedAgain.reasonCode,
    `${allowed.outcome}/${allowed.reasonCode}`,
  );

  const ambiguous = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'workspace',
    subjectId: 'advanced_workspace',
    policyDomain: 'workspace_navigation',
    input: {
      requiredFieldsMissing: true,
    },
  });
  harness.check(
    'POL-02 ambiguous policy input fails closed',
    ambiguous.outcome === 'BLOCKED' && ambiguous.reasonCode === 'AMBIGUOUS_POLICY_INPUT',
    `${ambiguous.outcome}/${ambiguous.reasonCode}`,
  );

  const retry = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'workflow',
    subjectId: 'wf-1',
    policyDomain: 'recovery',
    input: {
      retryable: true,
    },
  });
  harness.check(
    'POL-03 retry and resume policy is governed centrally',
    retry.outcome === 'RETRY',
    `${retry.outcome}/${retry.reasonCode}`,
  );

  const outbound = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'notification',
    subjectId: 'notify-1',
    policyDomain: 'outbound_action',
    input: {
      confirmed: false,
      idempotencyKey: 'notify-1',
    },
  });
  harness.check(
    'POL-04 high-impact outbound actions require confirmation',
    outbound.outcome === 'ESCALATE',
    `${outbound.outcome}/${outbound.reasonCode}`,
  );

  const invalidLearningConfidence = evaluateMetaPolicy({
    tenantId: 'primary',
    userId: 'tester',
    subjectType: 'learning_candidate',
    subjectId: 'candidate-invalid',
    policyDomain: 'learning_boundary',
    input: {
      confidence: Number.NaN,
    },
  });
  harness.check(
    'POL-05 invalid learning confidence cannot bypass policy review',
    invalidLearningConfidence.outcome === 'ESCALATE'
      && invalidLearningConfidence.reasonCode === 'LEARNING_CONFIDENCE_INVALID',
    `${invalidLearningConfidence.outcome}/${invalidLearningConfidence.reasonCode}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
