#!/usr/bin/env tsx
/**
 * CRM CORE RUNTIME SUITE
 *
 * Behavioral runtime proof for the crm-core engine. Boots the governance SQLite
 * storage and drives the full CRM lifecycle end to end:
 *   captureCrmCustomer -> addCustomerToQueue -> updateQueueStatus (READY)
 *   -> updateQueueStatus (COMPLETED) -> sendCrmMessage
 * asserting at each step that:
 *   - The expected rows land in the governance tables (crm_customers,
 *     crm_waitlist_entries, crm_message_events, crm_history_events).
 *   - getCrmCoreSnapshot returns the documented CrmCoreSnapshot shape.
 *   - Queue elapsedMinutes is a non-negative integer.
 *   - Every mutation returns a non-empty audit hash.
 */
import { initDb, getGovernanceStorage } from '../../server/src/storage/db.js';
import { resetMerchantProfile } from '../../server/src/storage/merchant-profile.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import {
  addCustomerToQueue,
  captureCrmCustomer,
  getCrmCoreSnapshot,
  sendCrmMessage,
  updateQueueStatus,
} from '../../server/src/runtime/crm-core.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];
const TEST_TENANT_ID = 'crm-core-runtime-tenant';

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function wipeCrmTables(): void {
  getGovernanceStorage().write('wipeCrmTables', (db) => {
    db.prepare('DELETE FROM crm_waitlist_entries').run();
    db.prepare('DELETE FROM crm_message_events').run();
    db.prepare('DELETE FROM crm_history_events').run();
    db.prepare('DELETE FROM crm_customers').run();
  });
}

function countRows(table: string, id: string): number {
  return getGovernanceStorage().read('countCrmRows', (db) => {
    const row = db.prepare(
      `SELECT COUNT(*) AS n FROM ${table} WHERE id = ? AND tenantId = ?`,
    ).get(id, TEST_TENANT_ID) as { n: number } | undefined;
    return row?.n ?? 0;
  });
}

function isNonEmptyHash(value: unknown): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON CRM CORE RUNTIME SUITE');
  console.log('============================================================\n');

  initDb();
  createTenant(TEST_TENANT_ID, 'CRM Core Runtime Tenant');
  resetMerchantProfile();
  wipeCrmTables();

  try {
    // CCR-01: captureCrmCustomer writes a customer row and returns a non-empty audit hash.
    const captured = captureCrmCustomer({
      tenantId: TEST_TENANT_ID,
      fullName: 'Runtime Customer',
      phone: '(555) 013-7777',
      notes: 'Captured by crm-core runtime suite',
    });
    check(
      'CCR-01 captureCrmCustomer persists a customer row and returns a non-empty audit hash',
      isNonEmptyHash(captured.auditHash)
        && typeof captured.customer.id === 'string'
        && captured.customer.id.length > 0
        && captured.customer.activeQueueStatus === null
        && countRows('crm_customers', captured.customer.id) === 1,
      `customerId=${captured.customer.id} hash=${String(captured.auditHash).slice(0, 12)} rows=${countRows('crm_customers', captured.customer.id)}`,
    );

    // CCR-02: addCustomerToQueue writes a WAITING queue row and returns a non-empty audit hash.
    const queued = addCustomerToQueue({
      tenantId: TEST_TENANT_ID,
      customerId: captured.customer.id,
      groupSize: 4,
    });
    check(
      'CCR-02 addCustomerToQueue persists a WAITING queue row and returns a non-empty audit hash',
      isNonEmptyHash(queued.auditHash)
        && queued.entry.status === 'WAITING'
        && queued.entry.groupSize === 4
        && queued.entry.customerId === captured.customer.id
        && countRows('crm_waitlist_entries', queued.entry.id) === 1,
      `entryId=${queued.entry.id} status=${queued.entry.status} hash=${String(queued.auditHash).slice(0, 12)} rows=${countRows('crm_waitlist_entries', queued.entry.id)}`,
    );

    // CCR-03: elapsedMinutes on a freshly-joined queue entry is a non-negative integer.
    check(
      'CCR-03 queue entry elapsedMinutes is a non-negative integer',
      Number.isInteger(queued.entry.elapsedMinutes) && queued.entry.elapsedMinutes >= 0,
      `elapsedMinutes=${queued.entry.elapsedMinutes}`,
    );

    // CCR-04: updateQueueStatus -> READY stamps readyAt and returns a non-empty audit hash.
    const ready = updateQueueStatus(queued.entry.id, 'READY', TEST_TENANT_ID);
    check(
      'CCR-04 updateQueueStatus READY stamps readyAt and returns a non-empty audit hash',
      isNonEmptyHash(ready.auditHash)
        && ready.entry.status === 'READY'
        && ready.entry.readyAt !== null
        && ready.entry.completedAt === null,
      `status=${ready.entry.status} readyAt=${ready.entry.readyAt} hash=${String(ready.auditHash).slice(0, 12)}`,
    );

    // CCR-05: READY entry remains in the active queue in the snapshot.
    const readySnap = getCrmCoreSnapshot(TEST_TENANT_ID);
    check(
      'CCR-05 READY queue entry stays in the snapshot active queue',
      readySnap.activeQueue.length === 1
        && readySnap.activeQueue[0].id === queued.entry.id
        && readySnap.activeQueue[0].status === 'READY',
      `active=${readySnap.activeQueue.length} status=${readySnap.activeQueue[0]?.status}`,
    );

    // CCR-06: updateQueueStatus -> COMPLETED stamps completedAt and returns a non-empty audit hash.
    const completed = updateQueueStatus(queued.entry.id, 'COMPLETED', TEST_TENANT_ID);
    check(
      'CCR-06 updateQueueStatus COMPLETED stamps completedAt and returns a non-empty audit hash',
      isNonEmptyHash(completed.auditHash)
        && completed.entry.status === 'COMPLETED'
        && completed.entry.completedAt !== null
        && completed.entry.readyAt !== null,
      `status=${completed.entry.status} completedAt=${completed.entry.completedAt} hash=${String(completed.auditHash).slice(0, 12)}`,
    );

    // CCR-07: COMPLETED entry leaves the active queue.
    const completedSnap = getCrmCoreSnapshot(TEST_TENANT_ID);
    check(
      'CCR-07 COMPLETED queue entry is removed from the snapshot active queue',
      completedSnap.activeQueue.every((entry) => entry.id !== queued.entry.id),
      `activeIds=${completedSnap.activeQueue.map((e) => e.id).join(',') || '(none)'}`,
    );

    // CCR-08: sendCrmMessage writes a message row, stamps lastMessageAt, and returns a non-empty audit hash.
    const sent = sendCrmMessage({
      tenantId: TEST_TENANT_ID,
      customerId: captured.customer.id,
      templateType: 'FOLLOW_UP',
    });
    check(
      'CCR-08 sendCrmMessage persists a sent message row and returns a non-empty audit hash',
      isNonEmptyHash(sent.auditHash)
        && sent.message.status === 'sent'
        && sent.message.channel === 'sms'
        && sent.message.templateType === 'FOLLOW_UP'
        && sent.message.body.trim().length > 0
        && countRows('crm_message_events', sent.message.id) === 1,
      `messageId=${sent.message.id} status=${sent.message.status} hash=${String(sent.auditHash).slice(0, 12)} rows=${countRows('crm_message_events', sent.message.id)}`,
    );

    // CCR-09: history events were written for each lifecycle step.
    const historyCount = getGovernanceStorage().read('countCrmHistory', (db) => {
      const row = db.prepare(
        'SELECT COUNT(*) AS n FROM crm_history_events WHERE tenantId = ? AND customerId = ?',
      ).get(TEST_TENANT_ID, captured.customer.id) as { n: number } | undefined;
      return row?.n ?? 0;
    });
    check(
      'CCR-09 lifecycle wrote history rows (capture, queue, ready, completed, message)',
      historyCount >= 5,
      `historyRows=${historyCount}`,
    );

    // CCR-10: getCrmCoreSnapshot returns the documented CrmCoreSnapshot shape.
    const finalSnap = getCrmCoreSnapshot(TEST_TENANT_ID);
    const shapeOk =
      finalSnap.alwaysPresent === true
      && typeof finalSnap.industryProfile === 'string'
      && typeof finalSnap.labels === 'object' && finalSnap.labels !== null
      && Array.isArray(finalSnap.locations)
      && Array.isArray(finalSnap.recentCustomers)
      && Array.isArray(finalSnap.activeQueue)
      && Array.isArray(finalSnap.recentMessages)
      && Array.isArray(finalSnap.history)
      && typeof finalSnap.summaryPlain === 'string';
    check(
      'CCR-10 getCrmCoreSnapshot returns the documented CrmCoreSnapshot shape',
      shapeOk
        && finalSnap.recentCustomers.some((c) => c.id === captured.customer.id)
        && finalSnap.recentMessages.some((m) => m.id === sent.message.id),
      `shapeOk=${shapeOk} customers=${finalSnap.recentCustomers.length} messages=${finalSnap.recentMessages.length}`,
    );

    // CCR-11: each mutation returned a distinct, non-empty audit hash.
    const hashes = [captured.auditHash, queued.auditHash, ready.auditHash, completed.auditHash, sent.auditHash];
    const uniqueHashes = new Set(hashes);
    check(
      'CCR-11 every mutation returned a distinct non-empty audit hash',
      hashes.every(isNonEmptyHash) && uniqueHashes.size === hashes.length,
      `count=${hashes.length} unique=${uniqueHashes.size}`,
    );
  } finally {
    resetMerchantProfile();
    wipeCrmTables();
  }

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n============================================================');
  console.log(`  CRM CORE RUNTIME: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================\n');
  if (failed > 0) {
    process.exit(1);
  }
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
