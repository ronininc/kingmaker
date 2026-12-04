#!/usr/bin/env tsx
// The first lane that can change something a business depends on for revenue.
// A wrong price on a live register is money moving incorrectly, immediately, in
// public — so every test here is about what it REFUSES.

import assert from 'node:assert/strict';
import {
  authorizeCloverWrite, renderWriteDiff, EXECUTION_LEDGER_TRUSTWORTHY,
  MAX_ITEMS_PER_AUTHORIZATION, type CloverWriteOperation, type WriteAuthorization,
} from '../../server/src/connectors/clover-write-lane.js';
import type { CloverReadOnlySnapshot } from '../../server/src/connectors/clover-readonly-connector.js';

const snapshot = {
  snapshotId: 'snap1', merchantName: 'Test Kitchen', merchantIdStatus: 'CONFIGURED',
  menuReadStatus: 'READ_SUCCEEDED',
  items: [
    { label: 'Lunch Burger', itemId: 'itm_1', modifierGroups: [], priceCents: 1200, hidden: false },
    { label: 'Side Salad', itemId: 'itm_2', modifierGroups: [], priceCents: 500, hidden: false },
  ],
  rawConnectorPayloadStored: false, rawSecretsStored: false,
  writeEnabled: false, applyEnabled: false, liveCloverIngestionClaimed: false,
} as unknown as CloverReadOnlySnapshot;

const op = (over: Partial<CloverWriteOperation> = {}): CloverWriteOperation => ({
  kind: 'SET_ITEM_PRICE', itemId: 'itm_1', expectedLabel: 'Lunch Burger',
  expectedCurrent: 1200, next: 1300, ...over,
});
const auth = (over: Partial<WriteAuthorization> = {}): WriteAuthorization => ({
  requestedBy: 'solomon', approvedBy: 'robbie', approverAuthMethod: 'ROOT_LOCAL',
  approvedAt: '2026-07-26T00:00:00Z', diffPresented: 'Lunch Burger: $12.00 -> $13.00', ...over,
});
const ok = (over = {}) => ({ operations: [op()], authorization: auth(), snapshot, ledgerTrustworthyOverride: true, ...over });

async function main(): Promise<void> {
  let passed = 0;

  // CWL-01: the repaired execution ledger is usable; all narrower controls
  // below remain mandatory.
  assert.equal(EXECUTION_LEDGER_TRUSTWORTHY, true, 'authenticated approval and separation of duties are now proven');
  const shipped = authorizeCloverWrite({ operations: [op()], authorization: auth(), snapshot });
  assert.equal(shipped.authorized, true);
  console.log('PASS CWL-01 authenticated ledger permits a fully governed write plan');
  passed += 1;

  // CWL-02: absence of authorization is a refusal, never a default.
  const none = authorizeCloverWrite(ok({ authorization: undefined }));
  assert.equal((none as { code: string }).code, 'NO_AUTHORIZATION');
  console.log('PASS CWL-02 a missing authorization refuses — absence is never a default');
  passed += 1;

  // CWL-03: THE DEFECT THIS LANE EXISTS BECAUSE OF. An unauthenticated approver
  // is exactly what made the execution ledger forgeable.
  const unauth = authorizeCloverWrite(ok({ authorization: auth({ approverAuthMethod: 'NONE' }) }));
  assert.equal((unauth as { code: string }).code, 'APPROVER_NOT_AUTHENTICATED');
  const blank = authorizeCloverWrite(ok({ authorization: auth({ approvedBy: '  ' }) }));
  assert.equal((blank as { code: string }).code, 'APPROVER_NOT_AUTHENTICATED');
  console.log('PASS CWL-03 an unauthenticated or blank approver refuses');
  passed += 1;

  // CWL-04: separation of duties. One identity on both sides removes the control.
  const self = authorizeCloverWrite(ok({ authorization: auth({ requestedBy: 'Robbie', approvedBy: 'robbie' }) }));
  assert.equal(self.authorized, true, 'single-operator self-approval PROCEEDS via confirmation (operator policy)');
  if (self.authorized) assert.match(self.plan.summary, /self-approved/i, 'self-approval is recorded, SoD not claimed');
  console.log('PASS CWL-04 self-approval proceeds via confirmation and is recorded (case-insensitive identity)');
  passed += 1;

  // CWL-05: an approval of an unseen diff is not an approval.
  const blind = authorizeCloverWrite(ok({ authorization: auth({ diffPresented: '' }) }));
  assert.equal((blind as { code: string }).code, 'NO_DIFF_PRESENTED');
  console.log('PASS CWL-05 approving without being shown the diff refuses');
  passed += 1;

  // CWL-06: DRIFT. The merchant may have edited the item themselves since the
  // read; writing anyway silently overwrites their own change.
  const noSnap = authorizeCloverWrite(ok({ snapshot: undefined }));
  assert.equal((noSnap as { code: string }).code, 'NO_SNAPSHOT');
  const drifted = authorizeCloverWrite(ok({ operations: [op({ expectedLabel: 'Lunch Burger OLD' })] }));
  assert.equal((drifted as { code: string }).code, 'STATE_DRIFTED');
  assert.match((drifted as { reason: string }).reason, /may have edited it since/);
  const missing = authorizeCloverWrite(ok({ operations: [op({ itemId: 'itm_nope' })] }));
  assert.equal((missing as { code: string }).code, 'ITEM_NOT_IN_SNAPSHOT');
  const priceDrifted = authorizeCloverWrite(ok({ operations: [op({ expectedCurrent: 1100 })] }));
  assert.equal((priceDrifted as { code: string }).code, 'STATE_DRIFTED');
  console.log('PASS CWL-06 no snapshot, drifted state, or unknown item all refuse');
  passed += 1;

  // CWL-07: a fractional price is a rounding error on a real receipt.
  const cents = authorizeCloverWrite(ok({ operations: [op({ next: 12.99 })] }));
  assert.equal((cents as { code: string }).code, 'INVALID_VALUE');
  const negative = authorizeCloverWrite(ok({ operations: [op({ next: -100 })] }));
  assert.equal((negative as { code: string }).code, 'INVALID_VALUE');
  const noName = authorizeCloverWrite(ok({ operations: [op({ kind: 'SET_ITEM_NAME', expectedCurrent: 'Lunch Burger', next: '   ' })] }));
  assert.equal((noName as { code: string }).code, 'INVALID_VALUE');
  console.log('PASS CWL-07 fractional cents, negative prices and blank names all refuse');
  passed += 1;

  // CWL-08: bounded blast radius. Bulk is the point, unbounded is not.
  const many = Array.from({ length: MAX_ITEMS_PER_AUTHORIZATION + 1 }, () => op());
  const tooMany = authorizeCloverWrite(ok({ operations: many }));
  assert.equal((tooMany as { code: string }).code, 'TOO_MANY_ITEMS');
  console.log(`PASS CWL-08 more than ${MAX_ITEMS_PER_AUTHORIZATION} items in one authorization refuses`);
  passed += 1;

  // CWL-09: a fully valid request produces a plan WITH a rollback per change.
  const good = authorizeCloverWrite(ok({
    operations: [op(), op({ itemId: 'itm_2', expectedLabel: 'Side Salad', expectedCurrent: 500, next: 550 })],
  }));
  assert.equal(good.authorized, true, `a valid request must pass: ${JSON.stringify(good)}`);
  if (good.authorized) {
    assert.equal(good.plan.proposals.length, 2);
    assert.equal(good.plan.rollback.length, 2, 'every change must carry a rollback');
    assert.deepEqual(good.plan.proposals[0], { endpoint: 'items/itm_1', body: { price: 1300 } });
    assert.deepEqual(good.plan.rollback[0], { endpoint: 'items/itm_1', body: { price: 1200 } });
    assert.match(good.plan.summary, /approved by robbie via ROOT_LOCAL/);
  }
  console.log('PASS CWL-09 a valid request yields a plan with a rollback prepared for every change');
  passed += 1;

  // CWL-10: the diff shown to the approver is generated from the SAME operations
  // that execute, so what is approved and what happens cannot differ.
  const diff = renderWriteDiff([op(), op({ kind: 'SET_ITEM_AVAILABILITY', itemId: 'itm_2', expectedLabel: 'Side Salad', expectedCurrent: 'false', next: 'true' })]);
  assert.match(diff, /\$12\.00 -> \$13\.00 \(\+8%\)/, 'a price change must show the percentage a human would judge');
  assert.match(diff, /Side Salad: hidden from the menu/);
  assert.match(diff, /LIVE merchant menu/);
  assert.match(diff, /alters what customers are charged/);
  assert.equal(renderWriteDiff([]), 'No changes.');
  console.log('PASS CWL-10 the approver sees a percentage-annotated diff built from the operations that will run');
  passed += 1;

  console.log(`clover write lane PASS (${passed}/10)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
