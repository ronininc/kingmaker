#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-boundary-layer-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON BOUNDARY LAYER VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { recordBoundaryAction } = await import('../../server/src/runtime/control-plane/boundary-layer.js');

  const ingress = recordBoundaryAction({
    tenantId: 'primary',
    userId: 'tester',
    boundaryType: 'node_download',
    boundaryClass: 'READ_ONLY',
    direction: 'INGRESS',
    targetLabel: 'https://example.test/node',
    request: { manifest: true },
    result: { accepted: true },
    outcome: 'VALIDATED',
  });
  const outbound = recordBoundaryAction({
    tenantId: 'primary',
    userId: 'tester',
    boundaryType: 'customer_notification',
    boundaryClass: 'OUTBOUND_SIDE_EFFECT',
    direction: 'EGRESS',
    targetLabel: 'sms:customer-1',
    request: { idempotencyKey: 'notify-1' },
    result: { delivered: false },
    outcome: 'QUEUED',
  });

  harness.check(
    'BND-01 ingress and egress actions are explicitly classified',
    ingress.direction === 'INGRESS' && outbound.direction === 'EGRESS',
    `${ingress.boundaryClass}/${outbound.boundaryClass}`,
  );

  harness.check(
    'BND-02 outbound significant actions remain auditable',
    typeof outbound.ledgerHash === 'string' && outbound.ledgerHash.length > 0,
    outbound.ledgerHash,
  );

  let invalidRuntimeValuesRejected = 0;
  for (const invalid of [
    { tenantId: '   ' },
    { userId: '' },
    { boundaryType: '\t' },
    { targetLabel: ' ' },
    { outcome: '' },
    { boundaryClass: 'UNCLASSIFIED' },
    { direction: 'SIDEWAYS' },
  ]) {
    try {
      recordBoundaryAction({
        tenantId: 'primary',
        userId: 'tester',
        boundaryType: 'node_download',
        boundaryClass: 'READ_ONLY',
        direction: 'INGRESS',
        targetLabel: 'https://example.test/node',
        request: {},
        result: {},
        outcome: 'VALIDATED',
        ...invalid,
      } as Parameters<typeof recordBoundaryAction>[0]);
    } catch (error) {
      if (`${error}`.includes('FAIL_CLOSED')) invalidRuntimeValuesRejected += 1;
    }
  }
  harness.check(
    'BND-03 malformed or unattributable boundary records fail closed',
    invalidRuntimeValuesRejected === 7,
    `rejected=${invalidRuntimeValuesRejected}/7`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
