#!/usr/bin/env tsx
// Selling software somebody actually owns. The load-bearing tests are SRL-05
// (shipping v2 must not take away v1) and SRL-08 (a hosted product cannot be
// sold as a lifetime licence).

import assert from 'node:assert/strict';
import {
  TIERS, priceCheck, clearForSale, createEntitlement, isEntitlementActive,
  grantDownload, upgradesAvailable, allowedEntitlementKinds,
  type Release, type Entitlement,
} from '../../server/src/runtime/software-release-lane.js';
import type { AssetProvenance } from '../../server/src/runtime/media-asset-lane.js';

const clean = (id: string): AssetProvenance => ({
  assetId: id, sourceUrl: 'https://polyhaven.com/a/x', sourceId: 'polyhaven', kind: 'HDRI',
  licence: 'CC0-1.0', attributionRequired: false, restrictions: [], acquiredAt: '2026-07-25T00:00:00Z', bytes: 100,
});
const art = (platform: 'macos' | 'windows') => ({ platform, path: `/rel/${platform}.zip`, bytes: 5_000_000, sha256: 'a'.repeat(64) });

const v1: Release = { productId: 'greek-rpg', version: '1.0.0', tier: 'AAA', priceCents: 10_000,
  artifacts: [art('macos'), art('windows')], assets: [clean('hdri1')], publishedAt: '2026-01-01T00:00:00Z' };
const v2: Release = { ...v1, version: '2.0.0', publishedAt: '2026-06-01T00:00:00Z' };

async function main(): Promise<void> {
  let passed = 0;
  let skipReason: string | null = null;

  // SRL-01: the operator's own price bands, and a price outside one is REFUSED
  // rather than clamped — a silently adjusted price is one they did not choose.
  assert.equal(TIERS.AAA.defaultPriceCents, 10_000);
  assert.equal(TIERS.AA.defaultPriceCents, 5_000);
  assert.equal(TIERS.TOOL.defaultPriceCents, 1_500);
  assert.equal(priceCheck('AAA', 10_000).ok, true);
  assert.equal(priceCheck('TOOL', 10_000).ok, false);
  assert.match(priceCheck('TOOL', 10_000).reason, /outside the TOOL band/);
  assert.equal(priceCheck('AAA', 99.5).ok, false, 'fractional cents are an accounting bug');
  console.log('PASS SRL-01 AAA $100 / AA $50 / TOOL $15, with out-of-band prices refused rather than clamped');
  passed += 1;

  // SRL-02: THE GATE AT THE MOMENT MONEY MOVES. One restricted asset stops the
  // whole release — a build is not divisible when somebody objects to it.
  assert.equal(clearForSale(v1).sellable, true);
  const tainted: Release = { ...v1, assets: [clean('ok'), { ...clean('logo'),
    restrictions: [{ code: 'TRADEMARK', text: 'This depicts a trademark.' }] }] };
  const blocked = clearForSale(tainted);
  assert.equal(blocked.sellable, false);
  if (!blocked.sellable) {
    assert.equal(blocked.blockers.length, 1);
    assert.match(blocked.reason, /not divisible/);
  }
  console.log('PASS SRL-02 one restricted asset blocks the sale before a customer pays, not after a complaint');
  passed += 1;

  // SRL-03: attribution-required assets are blocked too — the build has no
  // credit surface, so the obligation could not be discharged.
  const credited: Release = { ...v1, assets: [{ ...clean('cc-by'), attributionRequired: true }] };
  assert.equal(clearForSale(credited).sellable, false);
  assert.match(clearForSale(credited).reason, /credit surface/);
  console.log('PASS SRL-03 an attribution-required asset blocks a release with nowhere to put the credit');
  passed += 1;

  // SRL-04: perpetual is the default and does not lapse.
  const bought = createEntitlement({ productId: 'greek-rpg', ownerId: 'cust-1', version: '1.0.0',
    pricePaidCents: 10_000, now: () => new Date('2026-02-01T00:00:00Z') });
  assert.ok(!('refused' in bought));
  const owned = bought as Entitlement;
  assert.equal(owned.kind, 'PERPETUAL');
  assert.equal(owned.delivery, 'DOWNLOAD');
  assert.equal(isEntitlementActive(owned, new Date('2099-01-01T00:00:00Z')).active, true);
  console.log('PASS SRL-04 a download purchase is perpetual by default and is still active in 2099');
  passed += 1;

  // SRL-05: THE ONE THAT MATTERS. Shipping v2 must not take v1 away.
  const catalogue = [v1, v2];
  const grant = grantDownload({ entitlement: owned, catalogue, platform: 'macos' });
  assert.equal(grant.granted, true);
  if (grant.granted) {
    assert.equal(grant.version, '1.0.0', 'the customer must get the version they bought, not the newest');
    assert.match(grant.reason, /not the newest/);
  }
  // And upgrades are OFFERED, never applied on their behalf.
  const offers = upgradesAvailable(owned, catalogue);
  assert.equal(offers.length, 1);
  assert.equal(offers[0]!.version, '2.0.0');
  console.log('PASS SRL-05 after v2 ships, a v1 owner still downloads v1 — the upgrade is an offer, not a replacement');
  passed += 1;

  // SRL-06: a withdrawal stops NEW sales; it does not repossess what was bought.
  const pulled: Release = { ...v1, withdrawn: { at: '2026-07-01T00:00:00Z', reason: 'A licensing question was raised about one asset.' } };
  assert.equal(clearForSale(pulled).sellable, false, 'a withdrawn release must not be sold again');
  const stillOwned = grantDownload({ entitlement: owned, catalogue: [pulled, v2], platform: 'macos' });
  assert.equal(stillOwned.granted, true, 'a withdrawal must not repossess an existing purchase');
  if (stillOwned.granted) assert.match(stillOwned.reason, /does not take back what someone already owns/);
  console.log('PASS SRL-06 withdrawing a release stops new sales without repossessing existing purchases');
  passed += 1;

  // SRL-07: a missing bought version is named as a BROKEN PROMISE, loudly —
  // never a quiet 404 the customer reads as their own mistake.
  const gone = grantDownload({ entitlement: owned, catalogue: [v2], platform: 'macos' });
  assert.equal(gone.granted, false);
  if (!gone.granted) {
    assert.equal(gone.code, 'VERSION_GONE');
    assert.match(gone.reason, /broken ownership promise/);
  }
  console.log('PASS SRL-07 a missing purchased version is reported as a broken ownership promise, not a 404');
  passed += 1;

  // SRL-08: THE SECOND ONE THAT MATTERS. The hosted Decision Console cannot be
  // sold as a lifetime licence — that is service owed forever on a monthly cost.
  assert.deepEqual(allowedEntitlementKinds('DOWNLOAD'), ['PERPETUAL', 'TERM']);
  assert.deepEqual(allowedEntitlementKinds('HOSTED'), ['TERM']);
  const lifetimeHosted = createEntitlement({ productId: 'decision-console', ownerId: 'c2',
    version: 'hosted', pricePaidCents: 20_000, delivery: 'HOSTED', kind: 'PERPETUAL' });
  assert.ok('refused' in lifetimeHosted);
  if ('refused' in lifetimeHosted) assert.match(lifetimeHosted.reason, /costs you money for every request/);
  console.log('PASS SRL-08 a lifetime licence to hosted compute is refused — it can only be kept by shutting the service down');
  passed += 1;

  // SRL-09: hosted defaults to TERM, expires, and has nothing to download.
  const sub = createEntitlement({ productId: 'decision-console', ownerId: 'c2', version: 'hosted',
    pricePaidCents: 4_900, delivery: 'HOSTED', expiresAt: '2026-08-25T00:00:00Z',
    now: () => new Date('2026-07-25T00:00:00Z') }) as Entitlement;
  assert.equal(sub.kind, 'TERM');
  assert.equal(isEntitlementActive(sub, new Date('2026-08-01T00:00:00Z')).active, true);
  assert.equal(isEntitlementActive(sub, new Date('2026-09-01T00:00:00Z')).active, false);
  const noFile = grantDownload({ entitlement: sub, catalogue, platform: 'macos' });
  assert.equal(noFile.granted, false);
  if (!noFile.granted) assert.match(noFile.reason, /no artifact to download/);
  console.log('PASS SRL-09 hosted access is a term with no artifact — the two revenue models stay separate');
  passed += 1;

  // SRL-10: contradictory entitlements are refused, and corrupt ones fail CLOSED.
  assert.ok('refused' in createEntitlement({ productId: 'p', ownerId: 'o', version: '1', pricePaidCents: 1,
    kind: 'PERPETUAL', expiresAt: '2027-01-01T00:00:00Z' }), 'perpetual-with-expiry is a contradiction');
  assert.ok('refused' in createEntitlement({ productId: 'p', ownerId: 'o', version: '1', pricePaidCents: 1, kind: 'TERM' }),
    'a term with no expiry is perpetual by accident');
  const corrupt = { ...sub, expiresAt: undefined } as Entitlement;
  assert.equal(isEntitlementActive(corrupt).active, false, 'a term entitlement with no expiry must fail closed');
  console.log('PASS SRL-10 contradictory entitlements are refused and corrupt ones fail closed');
  passed += 1;

  // SRL-11: the export prerequisite is reported as a PREREQUISITE. "Export
  // failed" would send someone debugging their project instead of installing a
  // dependency.
  const { checkExportTemplates, writeExportPresets } = await import('../../server/src/runtime/godot-export-lane.js');
  const { resolveGodot } = await import('../../server/src/runtime/godot-render-lane.js');
  const t = await checkExportTemplates();
  assert.ok(typeof t.installed === 'boolean');
  if (resolveGodot() === null) {
    // No Godot at all: the missing prerequisite is Godot itself, not its templates, so the
    // template-detection half of this check cannot run here. It is SKIPPED below, not passed.
    assert.equal(t.installed, false, 'without Godot nothing can be reported as exportable');
    assert.match(t.reason, /Godot itself was not found/, 'a host without Godot is told Godot is missing, not that an export failed');
    skipReason = 'Godot is not installed (set SOLOMON_GODOT_BIN) — export-template detection against a real Godot was not exercised';
    console.log('PASS SRL-11 no Godot on this host is reported as the missing prerequisite, never as an export failure');
  } else if (!t.installed) {
    assert.match(t.reason, /template/i);
    assert.ok(/Manage Export Templates|godotengine\.org/.test(t.reason),
      'a missing prerequisite must say how to satisfy it');
    console.log(`PASS SRL-11 export templates absent, reported as a prerequisite with the fix: ${t.godotVersion}`);
  } else {
    console.log(`PASS SRL-11 export templates present for ${t.godotVersion}`);
  }
  passed += 1;

  // SRL-12: presets are generated so selling a build never requires opening the
  // Godot editor by hand.
  const { mkdtempSync, readFileSync: rf, rmSync: rm } = await import('node:fs');
  const { tmpdir: td } = await import('node:os');
  const { join: j } = await import('node:path');
  const dir = mkdtempSync(j(td(), 'exp-'));
  try {
    writeExportPresets(dir, 'Greek RPG', ['macos', 'windows']);
    const cfg = rf(j(dir, 'export_presets.cfg'), 'utf8');
    assert.match(cfg, /name="macOS"/);
    assert.match(cfg, /name="Windows Desktop"/);
    assert.match(cfg, /Greek-RPG/, 'the product name must be filesystem-safe in the export path');
    assert.ok(!/Greek RPG\./.test(cfg), 'an unescaped space in an export path breaks the export');
  } finally { rm(dir, { recursive: true, force: true }); }
  console.log('PASS SRL-12 export presets are generated with filesystem-safe paths, no editor needed');
  passed += 1;

  if (skipReason) {
    console.log(`software release lane SKIP (${passed}/12 ran and passed, NOT counted as a full PASS): ${skipReason}`);
    process.exit(2);
  }
  console.log(`software release lane PASS (${passed}/12)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
