#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  initMetaGovernanceTestRuntime('solomon-menu-site-');
  await bootstrapMetaGovernanceStorage();
  const site = await import('../../server/src/runtime/menu-site-runtime.js');
  const { parseCloverItemsToSnapshot } = await import('../../server/src/connectors/clover-snapshot-runtime.js');
  const { planRoute } = await import('../../server/src/runtime/route-dispatch.js');
  let passed = 0;
  const ok = (label: string) => { console.log(`PASS ${label}`); passed += 1; };

  const body = { elements: [
    { id: 'CL1', name: 'Cold Brew', price: 500, hidden: false },
    { id: 'CL2', name: 'Avocado Toast', price: 950 },
    { id: 'CL3', name: 'Secret Item', price: 1200, hidden: true },
  ] };
  const snap = parseCloverItemsToSnapshot(body, { merchantId: 'M1', merchantName: 'Test Cafe' });

  // MS-01 — the snapshot now carries price/hidden; hidden items are not shown.
  assert.equal(snap.items[0].priceCents, 500);
  assert.equal(snap.items[2].hidden, true);
  assert.equal(site.visibleMenuItems(snap).length, 2);
  ok('MS-01 snapshot carries price/hidden; hidden items are not customer-visible');

  // MS-02 — a deterministic, self-contained menu site is built FROM the POS.
  const files = site.buildMenuSiteFiles(snap);
  const html = files['public/index.html'];
  assert.ok(html.includes('Test Cafe'));
  assert.ok(html.includes('Cold Brew') && html.includes('$5.00'));
  assert.ok(html.includes('Avocado Toast') && html.includes('$9.50'));
  assert.ok(!html.includes('Secret Item'));
  assert.ok(!/<script/i.test(html) && !/https?:\/\//.test(html)); // self-contained
  const menuJson = JSON.parse(files['public/menu.json']);
  assert.equal(menuJson.items.length, 2);
  assert.equal(menuJson.revision, site.menuSiteRevision(snap));
  ok('MS-02 deterministic self-contained menu site (names + prices, hidden excluded)');

  // MS-03 — the revision is a stable POS fingerprint that moves with the menu.
  const rev1 = site.menuSiteRevision(snap);
  assert.equal(site.menuSiteRevision(parseCloverItemsToSnapshot(body, { merchantId: 'M1', merchantName: 'Test Cafe' })), rev1);
  const changed = parseCloverItemsToSnapshot({ elements: [{ id: 'CL1', name: 'Cold Brew', price: 600 }, { id: 'CL2', name: 'Avocado Toast', price: 950 }] }, { merchantId: 'M1', merchantName: 'Test Cafe' });
  assert.notEqual(site.menuSiteRevision(changed), rev1);
  ok('MS-03 revision stable for an unchanged menu, changes when the menu changes');

  // MS-04 — governed publish record + POS sync detection.
  const s0 = site.menuSiteSyncStatus('t1', snap);
  assert.equal(s0.published, false);
  assert.equal(s0.inSync, false);
  site.recordMenuSitePublish('t1', { projectId: 'menu-site-t1', revision: rev1, deploymentUrl: 'https://menu-site-t1.pages.dev' });
  const s1 = site.menuSiteSyncStatus('t1', snap);
  assert.equal(s1.published, true);
  assert.equal(s1.inSync, true);
  assert.equal(s1.publishedUrl, 'https://menu-site-t1.pages.dev');
  const s2 = site.menuSiteSyncStatus('t1', changed);
  assert.equal(s2.inSync, false);
  assert.equal(s2.publishedRevision, rev1);
  ok('MS-04 publish record persists; sync status detects the site drifting from the POS');

  // MS-05 — building holds at the operator Cloudflare gate; nothing is faked live.
  const heldBuild = site.prepareMenuSitePublish('t2', snap, { cloudflareReady: false });
  assert.equal(heldBuild.visibleItemCount, 2);
  assert.equal(heldBuild.revision, rev1);
  assert.match(heldBuild.spoken, /still has to build and validate/i);
  assert.ok(heldBuild.files['public/index.html'].includes('Cold Brew'));
  const readyBuild = site.prepareMenuSitePublish('t2', snap, { cloudflareReady: true });
  assert.match(readyBuild.spoken, /build and validate/i);
  ok('MS-05 build holds at the Cloudflare gate when not connected; offers publish when it is');

  // MS-06 — intent detection + routed dispatch (sync path, no wrangler spawn).
  assert.equal(site.isMenuSiteRequest('update my menu site'), 'publish');
  assert.equal(site.isMenuSiteRequest('publish my online menu'), 'publish');
  assert.equal(site.isMenuSiteRequest('is my menu site up to date'), 'sync');
  assert.equal(site.isMenuSiteRequest('change the price of cold brew from five to six dollars'), null);
  const { storeCloverSnapshot } = await import('../../server/src/connectors/clover-snapshot-runtime.js');
  storeCloverSnapshot('t-route', snap);
  const ctx = (transcript: string) => ({ tenantId: 't-route', userId: 'local-owner', conversationId: 'c1', transcript });
  const syncRoute = await planRoute('connector', ctx('is my menu site up to date'));
  assert.equal(syncRoute.kind, 'ANSWER');
  if (syncRoute.kind === 'ANSWER') assert.match(syncRoute.spoken, /menu site/i);
  ok('MS-06 menu-site intent detected; planRoute(connector) answers a sync check without publishing');

  console.log(`MENU SITE RUNTIME: ${passed}/6 PASSED`);
}

main().catch((error) => { console.error(error); process.exit(1); });
