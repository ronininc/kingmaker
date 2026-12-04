// Store-backed coverage beyond the presentation limits. Synthetic records; no connectors.
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';

mkdirSync(join(process.cwd(), '.test-runtime'), { recursive: true });
const root = mkdtempSync(join(process.cwd(), '.test-runtime/crm-wall-roster-'));
Object.assign(process.env, {
  NODE_ENV: 'test', SOLOMON_RUNTIME_ROOT: root, SOLOMON_DATA_DIR: join(root, 'data'),
  SOLOMON_SECURE_ROOT: join(root, 'secure'), SOLOMON_ENV_PATH: join(root, 'no-env'),
  SOLOMON_INTERNET_ACCESS: '0', SOLOMON_OLLAMA_ENDPOINT: 'http://127.0.0.1:9',
});
let network = 0;
globalThis.fetch = async () => { network++; throw new Error('Network forbidden in roster proof'); };
let checks = 0, failures = 0;
function check(label: string, proof: () => void) {
  checks++;
  try { proof(); console.log(`PASS ${label}`); }
  catch (error) { failures++; console.error(`FAIL ${label}: ${String(error)}`); }
}
async function until(proof: () => boolean) {
  const end = Date.now() + 20_000;
  while (!proof() && Date.now() < end) await new Promise(r => setTimeout(r, 10));
  assert.ok(proof(), 'committed source/deadline did not arrive');
}

async function main() {
  const db = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const portfolio = await import('../../server/src/runtime/merchant-portfolio.js');
  const core = await import('../../server/src/runtime/crm-core.js');
  const comms = await import('../../server/src/runtime/comms-ledger.js');
  const { composeCrmWall } = await import('../../server/src/runtime/crm-wall.js');
  const { acquireCrmWall } = await import('../../server/src/runtime/crm-wall-source.js');
  db.initDb(); createTenant('roster', 'Synthetic roster'); createTenant('foreign-roster', 'Synthetic foreign');
  const tenantId = 'roster';
  const make = (key: string, displayName = `Synthetic Merchant ${key}`) => portfolio.createMerchantAccount({
    tenantId, actorId: 'fixture-owner', idempotencyKey: key, displayName, status: 'ACTIVE',
  });
  const queueMerchant = make('queue-match', 'Synthetic Queue Match');
  const workMerchant = make('late-work', 'Synthetic Late Work');
  for (let i = 2; i < 237; i++) make(String(i));
  portfolio.createMerchantAccount({ tenantId: 'foreign-roster', actorId: 'fixture-owner', idempotencyKey: 'foreign', displayName: 'Synthetic foreign sentinel' });
  db.withGovernedMutation({ tenantId, userId: 'fixture-owner', mutationType: 'fixture', entityType: 'merchant',
    entityId: 'fixture', operation: 'merchantPortfolio.fixture', payload: {} }, sql => {
    sql.prepare('UPDATE merchant_accounts SET updatedAt=? WHERE tenantId=? AND id IN (?,?)')
      .run(new Date(Date.now() - 86_400_000).toISOString(), tenantId, queueMerchant.merchantId, workMerchant.merchantId);
  });

  const customers: any[] = [], queues: any[] = [];
  for (let i = 0; i < 70; i++) {
    const c = core.captureCrmCustomer({ tenantId, fullName: i === 25 ? 'Synthetic Queue Match' : `Synthetic Customer ${i}`, phone: '555-010-0000' });
    customers.push(c.customer);
    const q = core.addCustomerToQueue({ tenantId, customerId: c.customer.id, groupSize: 1 });
    queues.push(q.entry);
    if (i < 25) core.updateQueueStatus(q.entry.id, 'COMPLETED', tenantId);
  }
  core.updateQueueStatus(queues[26].id, 'READY', tenantId);
  const foreignCustomer = core.captureCrmCustomer({ tenantId: 'foreign-roster', fullName: 'Synthetic foreign customer', phone: '555-010-0001' });
  db.withGovernedMutation({ tenantId, userId: 'fixture-owner', mutationType: 'fixture', entityType: 'queue',
    entityId: 'fixture', operation: 'updateQueueStatus', payload: {} }, sql => {
    const update = sql.prepare('UPDATE crm_customers SET updatedAt=? WHERE tenantId=? AND id=?');
    customers.forEach((c, i) => update.run(new Date(Date.now() - (70 - i) * 60_000).toISOString(), tenantId, c.id));
    // Legacy aliases and unknown statuses have the same semantics as the public mapper.
    sql.prepare("UPDATE crm_waitlist_entries SET status='sEaTeD' WHERE tenantId=? AND id=?").run(tenantId, queues[0].id);
    sql.prepare("UPDATE crm_waitlist_entries SET status='legacy-waiting' WHERE tenantId=? AND id=?").run(tenantId, queues[27].id);
  });
  const coreSnapshot = core.getCrmCoreSnapshot(tenantId);
  check('closed history never crowds out 45 active entries', () => assert.equal(coreSnapshot.activeQueue.length, 45));
  check('active work resolves a customer outside the recent twelve', () => {
    assert.ok(!coreSnapshot.recentCustomers.some(c => c.id === customers[25].id));
    assert.equal(coreSnapshot.activeQueue.find(q => q.customerId === customers[25].id)?.customerName, 'Synthetic Queue Match');
  });
  check('location totals are exact and legacy queue statuses agree with mapping', () => {
    const location = coreSnapshot.locations.find(l => l.id === customers[25].locationId)!;
    assert.equal(location.activeCustomers, 70); assert.equal(location.queuedCount, 44);
    assert.equal(coreSnapshot.activeQueue.find(q => q.id === queues[27].id)?.status, 'WAITING');
    assert.ok(!coreSnapshot.activeQueue.some(q => q.id === queues[0].id));
  });
  db.withGovernedMutation({ tenantId, userId: 'fixture-owner', mutationType: 'fixture', entityType: 'queue',
    entityId: queues[69].id, operation: 'updateQueueStatus', payload: {} }, sql => {
    sql.prepare('UPDATE crm_waitlist_entries SET customerId=? WHERE tenantId=? AND id=?').run(foreignCustomer.customer.id, tenantId, queues[69].id);
  });
  check('a malformed customer reference cannot join a foreign tenant record', () => {
    assert.equal(core.getCrmCoreSnapshot(tenantId).activeQueue.find(q => q.id === queues[69].id)?.customerName, 'Unknown Customer');
  });
  const entries: any[] = [];
  for (let i = 0; i < 295; i++) entries.push(comms.appendCommsEvent({
    tenantId, channel: 'gmail', direction: 'IN', contactHandle: 'synthetic-handle',
    contactLabel: i >= 274 ? 'Synthetic Late Work' : `Synthetic unrelated ${i}`, threadKey: `fixture-thread-${i}`,
    summary: `Synthetic pending task ${i}`, state: i < 274 ? 'ACK_QUEUED' : 'NEW', ackDraft: 'PRIVATE_DRAFT_NOT_FOR_WALL',
    receivedAt: new Date(Date.now() - (295 - i) * 1000).toISOString(),
  }));
  comms.markCommsEventsReported(tenantId, [entries[1].id]);
  comms.appendCommsEvent({ tenantId: 'foreign-roster', channel: 'gmail', direction: 'IN', contactHandle: 'foreign', threadKey: 'foreign', summary: 'Synthetic foreign sentinel', state: 'ACK_QUEUED' });
  const snapshot = composeCrmWall(tenantId);
  check('every one of 237 merchants appears exactly once, including the oldest two', () => {
    assert.equal(snapshot.merchants.length, 237);
    assert.equal(new Set(snapshot.merchants.map(m => m.merchantId)).size, 237);
    assert.ok(snapshot.merchants.some(m => m.merchantId === queueMerchant.merchantId));
    assert.ok(snapshot.merchants.some(m => m.merchantId === workMerchant.merchantId));
    assert.equal(Object.values(snapshot.counts).reduce((sum, n) => sum + n, 0), 237);
  });
  check('totals exceed every display cap and reported acknowledgements remain queued', () => {
    assert.equal(snapshot.resultants.crmCustomers, 70); assert.equal(snapshot.resultants.queueWaiting, 44);
    assert.equal(snapshot.resultants.commsEventsToday, 295); assert.equal(snapshot.resultants.acksQueued, 274);
  });
  check('merchant tasks beyond the first hundred ledger rows are found and bounded', () => {
    const m = snapshot.merchants.find(m => m.merchantId === workMerchant.merchantId)!;
    assert.equal(m.todos.length, 6); assert.ok(m.todos.every(t => t.includes('unanswered'))); assert.equal(m.activeJob, true);
    assert.ok(snapshot.merchants.find(m => m.merchantId === queueMerchant.merchantId)?.todos.some(t => t.includes('queue:')));
  });
  check('bounded presentation and tenant privacy hold for the full roster', () => {
    assert.equal(coreSnapshot.recentCustomers.length, 12); assert.ok(snapshot.feed.length <= 24);
    assert.ok(snapshot.merchants.every(m => m.todos.length <= 6));
    assert.ok(!JSON.stringify(snapshot).includes('PRIVATE_DRAFT_NOT_FOR_WALL'));
    assert.ok(!JSON.stringify(snapshot).includes('foreign'));
  });
  check('open-work reads stop early, omit acknowledgement drafts and release their iterator', () => {
    let visited = 0;
    comms.visitUnreportedCommsWork(tenantId, event => {
      visited++; assert.ok(!('ackDraft' in event)); return false;
    });
    assert.equal(visited, 1);
    assert.throws(() => comms.visitUnreportedCommsWork(tenantId, () => { throw new Error('synthetic reader failure'); }));
    assert.equal(comms.getCommsActivityCounts(tenantId, new Date(Date.now() - 86_400_000).toISOString()).acksQueued, 274);
  });

  // The first event is older than the rail's sample and is the next 24-hour count expiry.
  const threshold = Date.now() + 2000;
  db.withGovernedMutation({ tenantId, userId: 'fixture-owner', mutationType: 'fixture', entityType: 'comms',
    entityId: entries[0].id, operation: 'commsLedger.updateState', payload: {} }, sql => {
    sql.prepare('UPDATE comms_events SET receivedAt=? WHERE tenantId=? AND id=?')
      .run(new Date(threshold - 86_400_000).toISOString(), tenantId, entries[0].id);
  });
  const acquired = acquireCrmWall(tenantId);
  try {
    await acquired.source.ready;
    check('the oldest recent event outside the rail sets the next recorded deadline', () => {
      assert.ok(Date.now() < threshold); assert.equal(acquired.source.snapshot().nextChangeAt, threshold + 1);
      assert.equal(acquired.source.snapshot().resultants.commsEventsToday, 295);
    });
    if (failures === 0) {
      await until(() => acquired.source.snapshot().resultants.commsEventsToday === 294);
      check('the complete 24-hour count expires through the source without a new write', () => {
        assert.equal(acquired.source.snapshot().resultants.commsEventsToday, 294);
        assert.equal(acquired.source.snapshot().resultants.acksQueued, 274);
      });
      let changes = 0; const off = acquired.source.subscribe(() => { changes++; }, () => assert.fail('source failed'));
      try {
        make('after-commit'); comms.updateCommsEventState(tenantId, entries[1].id, 'ACK_FAILED');
        await until(() => acquired.source.snapshot().merchants.length === 238 && acquired.source.snapshot().resultants.acksQueued === 273);
        check('new committed work updates full roster and exact totals together', () => assert.equal(changes, 1));
        const before = changes;
        comms.appendCommsEvent({ tenantId: 'foreign-roster', channel: 'gmail', direction: 'IN', contactHandle: 'foreign', threadKey: 'foreign-next', summary: 'Synthetic foreign change' });
        await new Promise(r => setTimeout(r, 50));
        check('foreign commits cannot change this tenant snapshot', () => assert.equal(changes, before));
      } finally { off(); }
    }
  } finally { acquired.release(); }
  check('proof made zero network attempts', () => assert.equal(network, 0));
  console.log(`CRM_WALL_ROSTER ${checks - failures}/${checks}; maxRSS=${process.resourceUsage().maxRSS} KiB`);
  if (failures) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
