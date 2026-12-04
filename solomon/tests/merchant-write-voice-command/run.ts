#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { parseMoneyToCents, parseMerchantWriteIntent, planCloverMenuWrite, authorizeVoiceMerchantWrite } from '../../server/src/runtime/merchant-write-voice-command.js';
import { buildDonatitaCloverSnapshotFixture } from '../../server/src/connectors/clover-menu-snapshot-diff.js';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

let passed = 0;
const ok = (label: string) => { console.log(`PASS ${label}`); passed += 1; };

async function main() {
  initMetaGovernanceTestRuntime('solomon-merchant-write-voice-');
  await bootstrapMetaGovernanceStorage();
  const snap = buildDonatitaCloverSnapshotFixture();

  // MWV-01 — money parses digit, dollar, decimal and word forms; refuses nonsense.
  assert.equal(parseMoneyToCents('$12'), 1200);
  assert.equal(parseMoneyToCents('12 dollars'), 1200);
  assert.equal(parseMoneyToCents('twelve dollars'), 1200);
  assert.equal(parseMoneyToCents('$12.50'), 1250);
  assert.equal(parseMoneyToCents('fourteen dollars'), 1400);
  assert.equal(parseMoneyToCents('12 dollars and 50 cents'), 1250);
  assert.equal(parseMoneyToCents('a latte please'), null);
  ok('MWV-01 money parses $/dollar/decimal/word forms and refuses nonsense');

  // MWV-02 — intent parse distinguishes writes from reads.
  assert.equal(parseMerchantWriteIntent('change the price of chilaquiles from twelve dollars to fourteen dollars')?.kind, 'price');
  assert.equal(parseMerchantWriteIntent('rename chilaquiles to chilaquiles verdes')?.kind, 'name');
  assert.equal(parseMerchantWriteIntent('hide chilaquiles from the menu')?.kind, 'availability');
  assert.equal(parseMerchantWriteIntent('read my clover inventory'), null);
  ok('MWV-02 intent parse separates price/name/availability from reads');

  // MWV-03 — a spoken price change becomes a typed, snapshot-resolved operation.
  const pricePlan = planCloverMenuWrite('change the price of chilaquiles from twelve dollars to fourteen dollars', snap);
  assert.equal(pricePlan.status, 'READY');
  if (pricePlan.status === 'READY') {
    assert.equal(pricePlan.operations[0].kind, 'SET_ITEM_PRICE');
    assert.equal(pricePlan.operations[0].itemId, 'fixture-clover-item-chilaquiles');
    assert.equal(pricePlan.operations[0].expectedCurrent, 1200);
    assert.equal(pricePlan.operations[0].next, 1400);
    assert.match(pricePlan.diff, /\$12\.00 -> \$14\.00/);
  }
  ok('MWV-03 spoken price change -> typed SET_ITEM_PRICE with a diff');

  // MWV-04 — refusals: unknown item, missing snapshot, and non-writes.
  assert.equal(planCloverMenuWrite('hide the flat white from the menu', snap).status, 'REFUSED');
  assert.equal(planCloverMenuWrite('change the price of chilaquiles from twelve dollars to fourteen dollars', null).status, 'NEEDS');
  assert.equal(planCloverMenuWrite('read my clover inventory', snap).status, 'NOT_A_WRITE');
  ok('MWV-04 unknown item refused, missing snapshot needs a read, non-write falls through');

  // MWV-05 — the governed authorization: solomon-voice proposal + authenticated
  // operator approval authorizes; an unauthenticated approver is refused.
  const rename = planCloverMenuWrite('rename chilaquiles to chilaquiles verdes', snap);
  assert.equal(rename.status, 'READY');
  if (rename.status === 'READY') {
    const authed = authorizeVoiceMerchantWrite(rename.operations, snap, { approverId: 'robbie', authMethod: 'ROOT_LOCAL' }, 'robbie');
    assert.equal(authed.authorized, true);
    if (authed.authorized) {
      assert.equal(authed.plan.proposals[0].endpoint, 'items/fixture-clover-item-chilaquiles');
      assert.deepEqual(authed.plan.proposals[0].body, { name: 'chilaquiles verdes' });
      assert.equal(authed.plan.rollback[0].body.name, 'chilaquiles'); // reversible
    }
    const refused = authorizeVoiceMerchantWrite(rename.operations, snap, { approverId: '', authMethod: 'ROOT_LOCAL' }, 'robbie');
    assert.equal(refused.authorized, false);
    if (!refused.authorized) assert.equal(refused.code, 'APPROVER_NOT_AUTHENTICATED');
  }
  ok('MWV-05 confirmed write authorizes (proposal+approval), unauthenticated approver refused');

  // MWV-06 — no fixture fallback; a real per-tenant read snapshot then carries
  // the confirmed voice command through proposal -> approval -> provider transport.
  const [
    { planRoute },
    { storeCloverSnapshot, getStoredCloverSnapshot, parseCloverItemsToSnapshot },
    { sharedConnectorOrchestrationRuntime },
  ] = await Promise.all([
    import('../../server/src/runtime/route-dispatch.js'),
    import('../../server/src/connectors/clover-snapshot-runtime.js'),
    import('../../server/src/runtime/connector-orchestration-runtime.js'),
  ]);
  const ctx = (transcript: string) => ({ tenantId: 'primary', userId: 'local-owner', conversationId: 'c1', transcript });
  const beforeRead = await planRoute('connector', ctx('change the price of cold brew from five dollars to six dollars'));
  assert.equal(beforeRead.kind, 'NEEDS');
  storeCloverSnapshot('primary', parseCloverItemsToSnapshot({elements:[{id:'CL1',name:'Cold Brew',price:500,hidden:false}]},{merchantId:'M1',merchantName:'Test Cafe'}));
  assert.equal(getStoredCloverSnapshot('primary')?.items[0]?.itemId, 'CL1');
  sharedConnectorOrchestrationRuntime.resetForTests();
  process.env.PROOF_VOICE_CLOVER = JSON.stringify({token:'clover-token',merchantId:'M1',baseUrl:'https://sandbox.dev.clover.com/v3'});
  sharedConnectorOrchestrationRuntime.registerCredential({tenantId:'primary',adapterId:'clover',scopes:['merchant.write'],secretReference:'env:PROOF_VOICE_CLOVER',tokenRefreshReady:true});
  const originalFetch=globalThis.fetch;
  let providerCalls=0;
  globalThis.fetch=async(_input,init)=>{providerCalls+=1;return new Response(init?.method==='GET'?JSON.stringify({elements:[{id:'CL1',name:'Cold Brew',price:500,hidden:false}]}):'{"id":"receipt"}',{status:200,headers:{'content-type':'application/json'}});};
  const routed = await planRoute('connector', ctx('change the price of cold brew from five dollars to six dollars'));
  assert.equal(routed.kind, 'READY');
  if (routed.kind === 'READY') {
    assert.match(routed.spoken, /go ahead/i);
    const done = await routed.execute();
    // GOVERNED-BOUNDARY (SOLOMON_HERMES_PERMISSION_ARCHITECTURE.md §3.2 [MITIGATION — verdict 2]):
    // the in-closure create→approve→execute Clover shortcut is REMOVED. The voice lane now only
    // PROPOSES; it must NOT approve+execute inline, so executed:false, no provider transport fires,
    // and a proposal id is handed off for the governed /api/execution approve+execute path.
    assert.equal(done.executed, false, 'voice Clover write must not commit inline — it proposes only');
    assert.match(done.spoken, /held for governed approval|governed execution path/i);
    assert.ok(done.artifactId && /connector_proposal_/.test(String(done.artifactId)), 'a proposal id must be returned for /api/execution');
  }
  globalThis.fetch=originalFetch;
  assert.equal(providerCalls,0); // no inline provider transport: the commit is deferred to /api/execution
  const read = await planRoute('connector', ctx('read my clover inventory'));
  assert.equal(read.kind, 'READY'); // falls through to the read path
  const unknown = await planRoute('connector', ctx('change the price of espresso from five dollars to six dollars'));
  assert.equal(unknown.kind, 'ANSWER'); // espresso not on the read menu -> refused, nothing changed
  ok('MWV-06 no fixture fallback; live snapshot voice write PROPOSES only — inline commit shortcut removed, deferred to /api/execution');

  console.log(`MERCHANT WRITE VOICE COMMAND: ${passed}/6 PASSED`);
}

main().catch((error) => { console.error(error); process.exit(1); });
