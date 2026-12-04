#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-learning-boundary-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON LEARNING BOUNDARY VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { recordLearningBoundary } = await import('../../server/src/runtime/control-plane/learning-boundary.js');

  const blocked = recordLearningBoundary({
    tenantId: 'primary',
    sourceType: 'customer_private',
    sourceLabel: 'private transcript',
    recordType: 'pattern',
    confidence: 0.99,
    payload: { pattern: 'do-not-learn' },
  });
  const pending = recordLearningBoundary({
    tenantId: 'primary',
    sourceType: 'approved_template',
    sourceLabel: 'template draft',
    recordType: 'pattern',
    confidence: 0.5,
    payload: { pattern: 'review-me' },
  });
  const accepted = recordLearningBoundary({
    tenantId: 'primary',
    sourceType: 'approved_template',
    sourceLabel: 'template stable',
    recordType: 'pattern',
    confidence: 0.95,
    payload: { pattern: 'allow-me' },
  });
  let invalidConfidenceRejected = 0;
  for (const confidence of [Number.NaN, Number.POSITIVE_INFINITY, -0.1, 1.1]) {
    try {
      recordLearningBoundary({
        tenantId: 'primary',
        sourceType: 'approved_template',
        sourceLabel: 'invalid confidence',
        recordType: 'pattern',
        confidence,
        payload: { pattern: 'must-not-be-accepted' },
      });
    } catch (error) {
      if (error instanceof Error && error.message.includes('finite number between 0 and 1')) invalidConfidenceRejected += 1;
    }
  }

  harness.check(
    'LRN-01 banned learning sources block cleanly',
    blocked.record.status === 'BLOCKED',
    `${blocked.record.status}/${blocked.record.sourceType}`,
  );
  harness.check(
    'LRN-02 lower-confidence learning stays in review',
    pending.record.status === 'PENDING_REVIEW',
    `${pending.record.status}/${pending.record.confidence}`,
  );
  harness.check(
    'LRN-03 accepted learning updates remain auditable and reversible',
    accepted.record.status === 'ACCEPTED' && accepted.reversible === true,
    `${accepted.record.status}/${accepted.record.reversibleToken ?? 'none'}`,
  );
  harness.check(
    'LRN-04 invalid confidence cannot bypass review and become accepted learning',
    invalidConfidenceRejected === 4,
    `rejected=${invalidConfidenceRejected}/4`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
