#!/usr/bin/env tsx
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  bootstrapMetaGovernanceStorage,
  createResultsHarness,
  initMetaGovernanceTestRuntime,
} from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-operational-resilience-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OPERATIONAL RESILIENCE VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const [
    { createTenant },
    { generateRuntimeUpdateManifest },
    distribution,
    storage,
    { runBoundedOperationalLoad },
  ] = await Promise.all([
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/runtime-update-payload.js'),
    import('../../server/src/runtime/distribution-layer.js'),
    import('../../server/src/storage/distribution.js'),
    import('../../server/src/runtime/operational-resilience.js'),
  ]);

  for (const [tenantId, name] of [['merchant-a', 'Merchant A'], ['merchant-b', 'Merchant B']] as const) {
    try { createTenant(tenantId, name); } catch { /* isolated retry */ }
  }

  const payloadRoot = process.env.SOLOMON_UPDATE_PAYLOAD_ROOT as string;
  generateRuntimeUpdateManifest(payloadRoot, join(payloadRoot, 'solomon-update-manifest.json'));

  function verifyPersistedReceipt(result: { auditId: string; tenantId: string; operationId: string }) {
    const record = storage.listDistributionUsageEvents(500).find((entry) => entry.id === result.auditId);
    const verified = Boolean(
      record
      && record.tenantId === result.tenantId
      && record.clientId === result.tenantId
      && record.eventType === result.operationId,
    );
    return {
      verified,
      receiptId: result.auditId,
      tenantId: record?.tenantId ?? '',
      operationId: record?.eventType ?? '',
      authority: 'governance-sqlite.distribution_usage_events',
      detail: verified ? 'Receipt was re-read with exact tenant, client, and operation bindings.' : 'No exact authoritative receipt match.',
    };
  }

  const operations = Array.from({ length: 240 }, (_, index) => ({
    operationId: `payment-validation-${index}`,
    tenantId: index % 2 === 0 ? 'merchant-a' : 'merchant-b',
    expectFailure: index % 41 === 0,
    expectedFailureCode: index % 41 === 0 ? 'INJECTED_VALIDATION_FAILURE' : undefined,
  }));
  const expectedFailures = operations.filter((operation) => operation.expectFailure).length;

  const report = await runBoundedOperationalLoad({
    operations,
    concurrency: 12,
    operationTimeoutMs: 2_000,
    execute: async (operation, signal) => {
      await delay((Number(operation.operationId.split('-').at(-1)) % 4) + 1, undefined, { signal });
      if (operation.expectFailure) throw new Error('INJECTED_VALIDATION_FAILURE');
      const { eventId } = distribution.recordLocalUsage({
        tenantId: operation.tenantId,
        clientId: operation.tenantId,
        featureKey: 'payment.validation.canary',
        eventType: operation.operationId,
        outcome: 'SUCCESS',
        payload: { executedFinancialWrite: false },
      });
      return { operationId: operation.operationId, tenantId: operation.tenantId, auditId: eventId };
    },
    verifyResultReceipt: async (_operation, result) => verifyPersistedReceipt(result),
    recoveryProbe: async (signal) => {
      await delay(1, undefined, { signal });
      const operationId = 'recovery-probe';
      const tenantId = 'merchant-a';
      const { eventId } = distribution.recordLocalUsage({
        tenantId,
        clientId: tenantId,
        featureKey: 'payment.validation.recovery',
        eventType: operationId,
        outcome: 'SUCCESS',
        payload: { executedFinancialWrite: false },
      });
      return { operationId, tenantId, auditId: eventId };
    },
    verifyRecoveryReceipt: async (result) => verifyPersistedReceipt(result),
  });

  harness.check(
    'OPR-01 bounded worker pool completes all scheduled operations without exceeding concurrency',
    report.status === 'BOUNDED_CANARY_PROVEN'
      && report.metrics.completed === operations.length
      && report.metrics.peakConcurrency > 1
      && report.metrics.peakConcurrency <= 12,
    `status=${report.status} completed=${report.metrics.completed}/${operations.length} peak=${report.metrics.peakConcurrency}`,
  );
  harness.check(
    'OPR-02 injected failures are exact, contained, and followed by verified recovery',
    report.metrics.expectedFailures === expectedFailures
      && report.metrics.observedExactExpectedFailures === expectedFailures
      && report.metrics.unexpectedExecutorFailures === 0
      && report.metrics.unexpectedExecutorSuccesses === 0
      && report.recovery.succeeded,
    `expected=${report.metrics.observedExactExpectedFailures}/${expectedFailures} recovery=${report.recovery.succeeded}`,
  );
  harness.check(
    'OPR-03 returned fields remain consistency checks rather than persistence claims',
    report.returnedFieldConsistency.tenantEchoMismatches === 0
      && report.returnedFieldConsistency.operationIdEchoMismatches === 0
      && report.returnedFieldConsistency.missingReturnedReceiptIds === 0
      && report.returnedFieldConsistency.duplicateReturnedReceiptIds === 0
      && report.returnedFieldConsistency.disclosure.includes('do not prove persistence'),
    JSON.stringify(report.returnedFieldConsistency),
  );
  harness.check(
    'OPR-04 every fulfilled operation and recovery receipt is independently re-read from governed storage',
    report.authoritativeReceiptVerification.expectedSuccessfulOperationReceipts === operations.length - expectedFailures
      && report.authoritativeReceiptVerification.verifiedSuccessfulOperationReceipts === operations.length - expectedFailures
      && report.authoritativeReceiptVerification.failedSuccessfulOperationReceipts === 0
      && report.authoritativeReceiptVerification.authorities.includes('governance-sqlite.distribution_usage_events')
      && report.readiness.authoritativeReceiptPersistenceProven,
    JSON.stringify(report.authoritativeReceiptVerification),
  );

  const usageRecords = storage.listDistributionUsageEvents(500);
  const persistedCanaryRecords = usageRecords.filter((entry) => entry.featureKey === 'payment.validation.canary');
  const wrongTenantRecords = persistedCanaryRecords.filter((entry) => {
    const operationIndex = Number(entry.eventType.split('-').at(-1));
    const expectedTenant = operationIndex % 2 === 0 ? 'merchant-a' : 'merchant-b';
    return entry.tenantId !== expectedTenant || entry.clientId !== expectedTenant;
  });
  harness.check(
    'OPR-05 concurrent authoritative records have no cross-tenant attribution or receipt gaps',
    persistedCanaryRecords.length === operations.length - expectedFailures
      && wrongTenantRecords.length === 0
      && usageRecords.some((entry) => entry.featureKey === 'payment.validation.recovery'),
    `persisted=${persistedCanaryRecords.length}/${operations.length - expectedFailures} crossTenant=${wrongTenantRecords.length}`,
  );
  harness.check(
    'OPR-06 readiness truth stops at the measured canary and never claims financial production',
    report.readiness.boundedConcurrentLoadProven
      && report.readiness.settledInjectedFailureRecoveryProven
      && report.readiness.timeoutFreeExecutionProven
      && report.readiness.financialProductionLoadReady === false
      && report.readiness.disclosure.includes('sustained representative load'),
    `bounded=${report.readiness.boundedConcurrentLoadProven} production=${report.readiness.financialProductionLoadReady}`,
  );

  const tenantMismatch = await runBoundedOperationalLoad({
    operations: [{ operationId: 'tenant-mismatch-proof', tenantId: 'merchant-a' }],
    concurrency: 1,
    operationTimeoutMs: 2_000,
    execute: async (operation) => ({ operationId: operation.operationId, tenantId: 'merchant-b', auditId: 'mismatched-tenant-audit' }),
    verifyResultReceipt: async (operation, result) => ({ verified:true, receiptId:result.auditId, tenantId:operation.tenantId, operationId:operation.operationId, authority:'test-authority', detail:'test mismatch' }),
    recoveryProbe: async () => ({ operationId:'recovery', tenantId:'merchant-a', auditId:'recovery-audit' }),
    verifyRecoveryReceipt: async (result) => ({ verified:true, receiptId:result.auditId, tenantId:result.tenantId, operationId:result.operationId, authority:'test-authority', detail:'test recovery' }),
  });
  harness.check(
    'OPR-07 returned tenant mismatch blocks bounded readiness even with a positive verifier',
    tenantMismatch.status === 'BOUNDED_CANARY_BLOCKED'
      && tenantMismatch.returnedFieldConsistency.tenantEchoMismatches === 1
      && tenantMismatch.readiness.financialProductionLoadReady === false,
    `status=${tenantMismatch.status} blockers=${tenantMismatch.blockers.join('; ')}`,
  );

  const verifierMismatch = await runBoundedOperationalLoad({
    operations: [{ operationId:'verifier-binding-proof', tenantId:'merchant-a' }],
    concurrency:1,
    operationTimeoutMs:2_000,
    execute: async (operation) => ({ operationId:operation.operationId, tenantId:operation.tenantId, auditId:'receipt-verifier-binding' }),
    verifyResultReceipt: async (operation, result) => ({ verified:true, receiptId:result.auditId, tenantId:'merchant-b', operationId:operation.operationId, authority:'test-authority', detail:'wrong persisted tenant' }),
    recoveryProbe: async () => ({ operationId:'recovery', tenantId:'merchant-a', auditId:'recovery-verifier-binding' }),
    verifyRecoveryReceipt: async (result) => ({ verified:true, receiptId:result.auditId, tenantId:result.tenantId, operationId:result.operationId, authority:'test-authority', detail:'test recovery' }),
  });
  harness.check(
    'OPR-08 authoritative verifier must bind exact receipt, tenant, and operation identifiers',
    verifierMismatch.status === 'BOUNDED_CANARY_BLOCKED'
      && verifierMismatch.authoritativeReceiptVerification.failedSuccessfulOperationReceipts === 1
      && !verifierMismatch.readiness.authoritativeReceiptPersistenceProven,
    `status=${verifierMismatch.status} blockers=${verifierMismatch.blockers.join('; ')}`,
  );

  const timeoutBlocked = await runBoundedOperationalLoad({
    operations: [{ operationId:'timeout-proof', tenantId:'merchant-a' }],
    concurrency:1,
    operationTimeoutMs:5,
    execute: async () => new Promise(() => undefined),
    verifyResultReceipt: async (operation, result) => ({ verified:true, receiptId:result.auditId, tenantId:operation.tenantId, operationId:operation.operationId, authority:'unreachable', detail:'unreachable' }),
    recoveryProbe: async () => ({ operationId:'timeout-recovery', tenantId:'merchant-a', auditId:'timeout-recovery-receipt' }),
    verifyRecoveryReceipt: async (result) => ({ verified:true, receiptId:result.auditId, tenantId:result.tenantId, operationId:result.operationId, authority:'test-authority', detail:'test recovery' }),
  });
  harness.check(
    'OPR-09 timed-out work blocks readiness and makes no containment or late-side-effect claim',
    timeoutBlocked.status === 'BOUNDED_CANARY_BLOCKED'
      && timeoutBlocked.metrics.executorTimeouts === 1
      && timeoutBlocked.timeoutSafety.unsettledAfterAbortGrace === 1
      && timeoutBlocked.timeoutSafety.lateSideEffectsExcluded === false
      && timeoutBlocked.timeoutSafety.timeoutContainmentClaimed === false,
    JSON.stringify(timeoutBlocked.timeoutSafety),
  );

  const sourceMarkerPath = join(process.env.SOLOMON_DATA_DIR as string, 'operational-resilience-marker.txt');
  writeFileSync(sourceMarkerPath, 'verified-before-backup', 'utf8');
  const backup = distribution.createClientSafeBackup({ clientId:'merchant-a' });
  const restored = distribution.restoreClientSafeBackup({ backupId:backup.backupId, restoreTargetName:'clean-restore' });
  const cleanRestoreRoot = restored.restoreTargetPath as string;
  harness.check(
    'OPR-10 verified backup restores atomically into the dedicated isolated restore root',
    restored.restoredAt !== null
      && cleanRestoreRoot.startsWith(distribution.getDistributionRestoreRoot())
      && readFileSync(join(cleanRestoreRoot, 'data', 'operational-resilience-marker.txt'), 'utf8') === 'verified-before-backup'
      && readFileSync(join(cleanRestoreRoot, 'runtime-payload', 'solomon-update-manifest.json'), 'utf8').includes('"runtimeHash"'),
    `backup=${backup.backupId} target=${cleanRestoreRoot}`,
  );

  const pathValidationBackup = distribution.createClientSafeBackup({ clientId:'merchant-a-path-validation' });
  const tamperPath = join(backup.backupPath, 'data', 'operational-resilience-marker.txt');
  writeFileSync(tamperPath, 'tampered-after-backup', 'utf8');
  const protectedRestoreRoot = distribution.resolveDistributionRestoreTarget('protected-restore');
  mkdirSync(join(protectedRestoreRoot, 'data'), { recursive:true });
  const protectedSentinelPath = join(protectedRestoreRoot, 'data', 'must-survive.txt');
  writeFileSync(protectedSentinelPath, 'unchanged', 'utf8');
  let corruptedBackupRejected = false;
  try { distribution.restoreClientSafeBackup({ backupId:backup.backupId, restoreTargetName:'protected-restore' }); }
  catch (error) { corruptedBackupRejected = error instanceof Error && error.message.includes('FAIL_CLOSED: Backup integrity mismatch for data'); }
  harness.check(
    'OPR-11 corrupted backup fails closed before replacing an existing restore target',
    corruptedBackupRejected && readFileSync(protectedSentinelPath, 'utf8') === 'unchanged',
    `rejected=${corruptedBackupRejected} target=${readFileSync(protectedSentinelPath, 'utf8')}`,
  );

  let traversalRejected = false;
  try { distribution.restoreClientSafeBackup({ backupId:pathValidationBackup.backupId, restoreTargetName:'../../workspace' }); }
  catch (error) { traversalRejected = error instanceof Error && error.message.includes('restoreTargetName must be'); }
  harness.check(
    'OPR-12 restore API cannot select arbitrary, traversal, workspace, or live runtime paths',
    traversalRejected,
    `traversalRejected=${traversalRejected}`,
  );

  console.log(`  METRICS ${JSON.stringify(report.metrics)}`);
  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
