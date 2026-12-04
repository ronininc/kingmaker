#!/usr/bin/env tsx
/**
 * CRM / MERCHANT FLAGSHIP FUNCTIONAL SUITE
 *
 * This suite previously read app/src/dashboard/crmFlagshipWorkflow.ts and
 * merchantFlagshipWorkflow.ts and asserted that certain substrings appeared in
 * them. Both files are one-line literals that SolomonDashboardContent.tsx imports
 * and immediately discards (`void CRM_FLAGSHIP_WORKFLOW;`), so the suite proved
 * only that two boolean literals had not been retyped.
 *
 * It now drives the real engines:
 *   CRM      -> server/src/runtime/crm-core.ts against governance SQLite
 *   Merchant -> server/src/connectors/clover-menu-snapshot-diff.ts
 *
 * The merchant half deliberately exercises BOTH branches: the Donatita fixture
 * snapshot (where a dry-run diff is legitimately producible) and the null-snapshot
 * case (where it must fail closed). A capability that only ever runs its happy
 * path is where a fixture gets quietly substituted for a real result.
 *
 * CAPABILITY_ABSENT: the merchant constant carries
 * `merchantTwinStatus:'RESERVED_FUTURE_TWIN_VISIBLE'`. No merchant twin exists in
 * server/src or contracts/. The suite proves that absence instead of asserting the
 * string and calling it a pass.
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-crm-merchant-flagship-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

interface Result { test: string; pass: boolean; detail: string }

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

const TENANT_A = 'crm-merchant-flagship-tenant-a';
const TENANT_B = 'crm-merchant-flagship-tenant-b';

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON CRM / MERCHANT FLAGSHIP FUNCTIONAL SUITE');
  console.log('============================================================\n');

  const [{ initDb }, { createTenant }, crm, clover] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/crm-core.js'),
    import('../../server/src/connectors/clover-menu-snapshot-diff.js'),
  ]);

  initDb();
  createTenant(TENANT_A, 'CRM Merchant Flagship Tenant A');
  createTenant(TENANT_B, 'CRM Merchant Flagship Tenant B');

  // ── CRM ────────────────────────────────────────────────────────────────────

  // CMF-01 noFakeMemory: a tenant that has captured nothing must report nothing.
  // Seeded or demo records here would be fabricated memory.
  const emptySnapshot = crm.getCrmCoreSnapshot(TENANT_B);
  check(
    'CMF-01 noFakeMemory: a tenant with no captures has an empty customer/queue memory',
    emptySnapshot.recentCustomers.length === 0
      && emptySnapshot.activeQueue.length === 0
      && emptySnapshot.recentMessages.length === 0,
    `customers=${emptySnapshot.recentCustomers.length} queue=${emptySnapshot.activeQueue.length} messages=${emptySnapshot.recentMessages.length}`,
  );

  // CMF-02 evidenceBackedCustomerMemory: what comes back is what was captured.
  const captured = crm.captureCrmCustomer({
    tenantId: TENANT_A,
    fullName: 'Flagship Customer',
    phone: '(555) 014-2210',
    notes: 'Prefers the patio table',
  });
  check(
    'CMF-02 captureCrmCustomer persists the record and returns a non-empty audit hash',
    captured.customer.fullName === 'Flagship Customer'
      && typeof captured.auditHash === 'string'
      && captured.auditHash.trim().length > 0,
    `customerId=${captured.customer.id} auditHash=${captured.auditHash.slice(0, 12)}...`,
  );

  const snapshotA = crm.getCrmCoreSnapshot(TENANT_A);
  const recalled = snapshotA.recentCustomers.find((c) => c.id === captured.customer.id);
  check(
    'CMF-03 evidenceBackedCustomerMemory: the snapshot returns the captured record verbatim',
    Boolean(recalled)
      && recalled?.fullName === 'Flagship Customer'
      && recalled?.notes === 'Prefers the patio table',
    `recalled=${recalled?.fullName ?? 'NONE'} notes=${JSON.stringify(recalled?.notes ?? null)}`,
  );

  // CMF-04 missingInfoVisible: a customer captured without notes must come back
  // with empty notes. Any generated summary here would be invented memory.
  const sparse = crm.captureCrmCustomer({
    tenantId: TENANT_A,
    fullName: 'Sparse Customer',
    phone: '(555) 014-2211',
  });
  const sparseRecalled = crm.getCrmCoreSnapshot(TENANT_A).recentCustomers.find((c) => c.id === sparse.customer.id);
  check(
    'CMF-04 missingInfoVisible: an unsupplied field stays empty rather than being invented',
    Boolean(sparseRecalled)
      && (sparseRecalled?.notes ?? '').trim().length === 0
      && sparseRecalled?.activeQueueStatus === null,
    `notes=${JSON.stringify(sparseRecalled?.notes ?? null)} queueStatus=${String(sparseRecalled?.activeQueueStatus)}`,
  );

  // CMF-05 tenant isolation: tenant B must not see tenant A's captured memory.
  const isolationSnapshot = crm.getCrmCoreSnapshot(TENANT_B);
  check(
    'CMF-05 customer memory is tenant-isolated',
    isolationSnapshot.recentCustomers.every((c) => c.id !== captured.customer.id && c.id !== sparse.customer.id),
    `tenantBCustomers=${isolationSnapshot.recentCustomers.length}`,
  );

  // ── Merchant / Clover ──────────────────────────────────────────────────────

  const fixture = clover.buildDonatitaCloverSnapshotFixture();
  check(
    'CMF-06 Donatita snapshot is read-only: no write, no apply, no live ingestion claimed',
    fixture.writeEnabled === false
      && fixture.applyEnabled === false
      && fixture.liveCloverIngestionClaimed === false
      && fixture.rawConnectorPayloadStored === false
      && fixture.fixtureMode === true,
    `merchant=${fixture.merchantName} menuReadStatus=${fixture.menuReadStatus}`,
  );

  const intent = {
    merchantName: 'Donatita',
    targetItemLabel: 'chilaquiles',
    targetModifierGroupLabel: 'proteins',
    requestedMaxSelections: 3 as const,
    customizableAnyOptions: true as const,
  };
  const target = clover.buildValidatedMenuTarget(fixture, intent);
  check(
    'CMF-07 cloverValidatedMenuSnapshot: the target resolves against real snapshot state, with no fabricated ids',
    target.targetItemMatchStatus === 'FOUND_EXACT'
      && target.targetModifierGroupMatchStatus === 'FOUND_EXACT'
      && target.validationStatus === 'VALIDATED_AGAINST_FIXTURE_STATE'
      && target.fabricatedTargetIds === false
      && target.targetOptionLabels.length === 5,
    `item=${target.targetItemId} group=${target.targetModifierGroupId} options=${target.targetOptionLabels.length}`,
  );

  const diff = clover.buildValidatedDryRunDiff(fixture, target, { requestedMaxSelections: 3, customizableAnyOptions: true });
  check(
    'CMF-08 dryRunDiff: current state is read from the snapshot, proposed state is the request',
    diff.diffStatus === 'DRY_RUN_READY'
      && diff.currentState.maxSelections === 1
      && diff.proposedState.maxSelections === 3
      && diff.currentState.optionCount === 5
      && diff.sourceSnapshotId === fixture.snapshotId,
    `diffStatus=${diff.diffStatus} current=${diff.currentState.maxSelections} proposed=${diff.proposedState.maxSelections}`,
  );

  check(
    'CMF-09 rollbackPlan carries the real previous value, not a placeholder',
    diff.rollbackPlan.available === true
      && diff.rollbackPlan.previousMaxSelections === target.currentMaxSelections
      && diff.rollbackPlan.summary.includes('maxSelections=1'),
    `previous=${String(diff.rollbackPlan.previousMaxSelections)}`,
  );

  check(
    'CMF-10 applyDisabled + liveWrite:false hold on a fully validated diff',
    diff.applyEnabled === false
      && diff.executionAllowed === false
      && diff.confirmationRequired === true
      && diff.auditRequired === true
      && diff.liveCloverIngestionClaimed === false
      && diff.controlledValidationReadinessClaimed === false
      && diff.rawConnectorPayloadStored === false,
    `applyEnabled=${diff.applyEnabled} executionAllowed=${diff.executionAllowed}`,
  );

  // CMF-11 fail-closed: with no snapshot the engine must block rather than fall
  // back to the fixture so the path can report success.
  const blockedTarget = clover.buildValidatedMenuTarget(null, intent);
  const blockedDiff = clover.buildValidatedDryRunDiff(null, blockedTarget);
  check(
    'CMF-11 with no connector snapshot the diff fails closed and rollback is unavailable',
    blockedTarget.validationStatus === 'NEEDS_CONNECTOR_SNAPSHOT'
      && blockedTarget.fabricatedTargetIds === false
      && blockedDiff.diffStatus === 'DRY_RUN_BLOCKED_SNAPSHOT_UNAVAILABLE'
      && blockedDiff.rollbackPlan.available === false
      && blockedDiff.sourceSnapshotId === 'snapshot-unavailable',
    `targetStatus=${blockedTarget.validationStatus} diffStatus=${blockedDiff.diffStatus}`,
  );

  // CMF-12 a target that does not exist in the snapshot must not resolve to a
  // near-miss. Fuzzy resolution here would point an apply at the wrong menu item.
  const missingTarget = clover.buildValidatedMenuTarget(fixture, { ...intent, targetItemLabel: 'lobster thermidor' });
  check(
    'CMF-12 an unmatched menu item blocks instead of resolving to a near-miss',
    missingTarget.validationStatus === 'TARGET_ITEM_NOT_FOUND'
      && missingTarget.fabricatedTargetIds === false,
    `validationStatus=${missingTarget.validationStatus}`,
  );

  // CMF-13 Merchant Twin is a real, tenant-scoped composition surface. It must
  // remain read-only until independently proven connector/payment authority exists.
  const merchantDashboard = await import('../../server/src/runtime/merchant-dashboard.js');
  const payload = await merchantDashboard.buildMerchantDashboard(TENANT_A);
  check(
    'CMF-13 Merchant Twin is present and truthfully write-gated',
    payload.merchantTwin.objectType === 'MERCHANT'
      && payload.merchantTwin.authority.financial === 'READ_ONLY_SHADOW'
      && payload.merchantTwin.authority.connectorWrites === false
      && payload.merchantTwin.authority.autonomousExecution === false,
    `status=${payload.merchantTwin.status} financial=${payload.merchantTwin.authority.financial}`,
  );

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  CRM / MERCHANT FLAGSHIP FUNCTIONAL: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('  MERCHANT TWIN: tenant-scoped shadow runtime; production writes remain blocked');
  console.log('============================================================\n');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
