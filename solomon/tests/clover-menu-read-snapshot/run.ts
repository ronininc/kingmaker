#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  initMetaGovernanceTestRuntime('solomon-clover-snapshot-');
  await bootstrapMetaGovernanceStorage();
  const { parseCloverItemsToSnapshot, storeCloverSnapshot, getStoredCloverSnapshot, storeCloverSnapshotFromReadOutput } = await import('../../server/src/connectors/clover-snapshot-runtime.js');
  const { planCloverMenuWrite, authorizeVoiceMerchantWrite } = await import('../../server/src/runtime/merchant-write-voice-command.js');
  let passed = 0;
  const ok = (label: string) => { console.log(`PASS ${label}`); passed += 1; };

  const body = { elements: [
    { id: 'CL1', name: 'Cold Brew', price: 500, hidden: false },
    { id: 'CL2', name: 'Avocado Toast', price: 950 },
    { id: 'CL3', name: '   ' }, // unusable name — must be dropped
  ] };

  // CMR-01 — a live /items response becomes a real, non-fixture snapshot.
  const snap = parseCloverItemsToSnapshot(body, { merchantId: 'M123', merchantName: 'Test Cafe' });
  assert.equal(snap.menuReadStatus, 'READ_SUCCEEDED');
  assert.equal(snap.fixtureMode, false);
  assert.equal(snap.items.length, 2); // the blank-name element is dropped
  assert.equal(snap.items[0].itemId, 'CL1');
  assert.equal(snap.items[0].label, 'Cold Brew');
  assert.equal(parseCloverItemsToSnapshot(JSON.stringify(body), { merchantId: 'M123' }).items.length, 2); // also parses a JSON string
  ok('CMR-01 live /items response parses to a real snapshot (blank names dropped, id->itemId)');

  // CMR-02 — governed per-tenant store + retrieve; unread tenant is null (fail-closed).
  storeCloverSnapshot('tenant-a', snap);
  const got = getStoredCloverSnapshot('tenant-a');
  assert.ok(got);
  assert.equal(got!.items.length, 2);
  assert.equal(getStoredCloverSnapshot('tenant-never-read'), null);
  ok('CMR-02 snapshot stored and retrieved per tenant; an unread tenant has no menu');

  // CMR-03 — store-from-read-output helper (the read path uses this).
  storeCloverSnapshotFromReadOutput('tenant-b', body, 'M123', 'Test Cafe');
  assert.equal(getStoredCloverSnapshot('tenant-b')!.items[1].itemId, 'CL2');
  ok('CMR-03 a successful read persists the tenant snapshot');

  // CMR-04 — the voice write lane resolves against the REAL read menu, not the fixture.
  const plan = planCloverMenuWrite('change the price of cold brew from five dollars to six dollars', getStoredCloverSnapshot('tenant-a'));
  assert.equal(plan.status, 'READY');
  if (plan.status === 'READY') {
    assert.equal(plan.operations[0].itemId, 'CL1'); // the real Clover item id
    assert.equal(plan.operations[0].expectedCurrent, 500);
    assert.equal(plan.operations[0].next, 600);
    const authed = authorizeVoiceMerchantWrite(plan.operations, getStoredCloverSnapshot('tenant-a')!, { approverId: 'robbie', authMethod: 'ROOT_LOCAL' }, 'robbie');
    assert.equal(authed.authorized, true);
    if (authed.authorized) assert.equal(authed.plan.proposals[0].endpoint, 'items/CL1');
  }
  // An item not on the merchant's real menu is refused (the fixture's chilaquiles isn't here).
  assert.equal(planCloverMenuWrite('rename chilaquiles to chilaquiles verdes', getStoredCloverSnapshot('tenant-a')).status, 'REFUSED');
  ok('CMR-04 voice write resolves the real item id from the read menu; off-menu item refused');

  console.log(`CLOVER MENU READ SNAPSHOT: ${passed}/4 PASSED`);
}

main().catch((error) => { console.error(error); process.exit(1); });
