// test/merch.test.mjs — the merch catalog writer, its gates, and the supplier seams
// (lib/merch.mjs + lib/merch-catalog.mjs; marketplace-engines spec §3; program items 32 + 33).
// The invariants under test: no product record exists without a locked-art source; the Solomon
// line is its own representation and never rides a Kingmaker-free surface; a crafted listing
// cannot print an unverified functional claim, a ballistic word, or an unlicensed trademark;
// POD orders flow paid record → intent → supplier receipt → door updates off the one record,
// through an injected supplier only (production is a named seam, no account); crafted orders
// are made-to-order — production intent, then fulfillment on completion, never stock.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { getItem, loadRegistry, marketplaceDirs } from '../lib/marketplace.mjs';
import {
  completeMerchOrder, createMerchProduct, emitMerchListing, getMerchOrder, getMerchProduct,
  listMerchCatalog, placeMerchOrder, seedMerchCatalog, syndicateMerch,
} from '../lib/merch.mjs';
import { LAUNCH_PRODUCTS, LOCKED_ART } from '../lib/merch-catalog.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const setup = () => join(tmp('k-office-merch-'), 'marketplace');
const CLEARED = { cleared: true, ref: 'pay-1' };

const fixturePodSupplier = {
  name: 'fixture-pod',
  submitOrder: () => ({ id: 'pod-rcpt-1', supplier: 'fixture-pod', etaDays: 5 }),
};
const fixtureCraftedSupplier = {
  name: 'fixture-crafted',
  submitProduction: () => ({ id: 'prod-rcpt-1', supplier: 'fixture-crafted', leadTimeDays: 21 }),
  confirmCompletion: () => ({ id: 'ful-rcpt-1', supplier: 'fixture-crafted', tracking: 'TRK-1' }),
};

const tee = (over = {}) => ({
  id: 'test-tee', title: 'Test Logo Tee', line: 'kingmaker', tier: 'pod',
  art: { files: [LOCKED_ART.roninCrest] }, variants: [{ id: 'size-m', name: 'M' }], claims: [],
  ...over,
});

test('item 32 seed: the launch set lands as DRAFT records, one per product, art on every record', () => {
  const root = setup();
  const { created, skipped } = seedMerchCatalog(root);
  assert.deepEqual(skipped, []);
  assert.deepEqual(created, LAUNCH_PRODUCTS.map((p) => p.id));
  assert.equal(loadRegistry(root).items.filter((r) => r.kind === 'merch').length, LAUNCH_PRODUCTS.length);
  for (const p of LAUNCH_PRODUCTS) {
    const record = getMerchProduct(root, p.id);
    assert.equal(record.line, p.line, `${p.id} carries its line`);
    assert.equal(record.tier, p.tier);
    assert.ok(record.art.files.length >= 1, `${p.id} names a locked-art source`);
    assert.equal(getItem(root, p.id).status, 'sourced', `${p.id} is a draft, nothing published`);
  }
  // Robbie's anchors, verbatim where he gave them verbatim.
  assert.equal(getMerchProduct(root, 'slogan-tee-sudo').design.slogan, '~sudo deez nuts');
  assert.match(getMerchProduct(root, 'kingmaker-logo-tee').art.note, /RONIN INC/);
  assert.match(getMerchProduct(root, 'kingmaker-crested-leather-jacket').embroidery.back, /RONIN INC/);
  // Idempotent by refusal: a second seed skips, never duplicates (one representation).
  const again = seedMerchCatalog(root);
  assert.deepEqual(again.created, []);
  assert.deepEqual(again.skipped, LAUNCH_PRODUCTS.map((p) => p.id));
});

test('locked-art-only, enforced in code: a record with no art source is refused by the catalog writer', () => {
  const root = setup();
  assert.throws(() => createMerchProduct(root, tee({ art: { files: [] } })), /no locked-art source/);
  assert.throws(() => createMerchProduct(root, tee({ art: undefined })), /no locked-art source/);
  assert.equal(loadRegistry(root).items.length, 0, 'a refused record never enters the registry');
});

test('item 32 POD flow end-to-end: paid order → POD order intent → supplier receipt → doors update from the one record', () => {
  const root = setup();
  const dirs = marketplaceDirs(root);
  createMerchProduct(root, tee());
  const doors = syndicateMerch(root, 'test-tee', { doors: ['own-store'] });
  assert.equal(doors[0].status, 'draft');

  const order = placeMerchOrder(root,
    { productId: 'test-tee', variant: 'size-m', buyer: { name: 'Buyer' }, payment: CLEARED },
    { supplier: fixturePodSupplier });
  assert.equal(order.class, 'print-on-demand');
  assert.equal(order.status, 'submitted');
  assert.equal(order.supplierReceipt.id, 'pod-rcpt-1', 'the supplier receipt is recorded on the one order record');
  assert.equal(getMerchOrder(root, order.id).supplierReceipt.supplier, 'fixture-pod');

  const intents = readdirSync(join(root, 'order-intents'));
  assert.deepEqual(intents, [`${order.id}.submitted.json`], 'the intent moved to its submitted state, never copied');
  const intent = readJson(join(root, 'order-intents', intents[0]));
  assert.equal(intent.class, 'print-on-demand');
  assert.equal(intent.supplierReceipt, 'pod-rcpt-1');

  const door = readJson(join(dirs.itemsDir, 'test-tee', '02-listing', 'doors', 'own-store.json'));
  assert.equal(door.status, 'open');
  assert.equal(door.lastOrder, order.id);
  assert.equal(door.lastSupplierReceipt, 'pod-rcpt-1');
});

test('the POD production supplier is a named seam: no injected supplier, no order', () => {
  const root = setup();
  createMerchProduct(root, tee());
  assert.throws(
    () => placeMerchOrder(root, { productId: 'test-tee', variant: 'size-m', buyer: {}, payment: CLEARED }),
    /POD supplier seam: no supplier configured/,
  );
  assert.throws(
    () => placeMerchOrder(root, { productId: 'test-tee', variant: 'size-m', buyer: {}, payment: { cleared: false } }, { supplier: fixturePodSupplier }),
    /payment must clear/,
  );
});

test('the Solomon line: the record carries its line field and is excluded from every Kingmaker-free surface', () => {
  const root = setup();
  seedMerchCatalog(root);
  const hat = getMerchProduct(root, 'solomon-orb-hat');
  assert.equal(hat.line, 'solomon');
  assert.equal(hat.tier, 'pod');

  const freeCatalog = listMerchCatalog(root, { surface: 'kingmaker-free' });
  assert.ok(freeCatalog.length > 0);
  assert.ok(!freeCatalog.some((p) => p.line === 'solomon'), 'no Solomon product in a Kingmaker-free catalog');
  assert.ok(listMerchCatalog(root).some((p) => p.id === 'solomon-orb-hat'), 'the full catalog still holds its own record');

  assert.throws(
    () => syndicateMerch(root, 'solomon-orb-hat', { doors: ['kingmaker-free-store'] }),
    /K\/S separation: Solomon-line product .* never lists on a Kingmaker-free door/,
  );
  const doors = syndicateMerch(root, 'solomon-orb-hat', { doors: ['solomon-channel'] });
  assert.equal(doors[0].door, 'solomon-channel', 'its own paid channel carries it');
});

test('item 33 honesty gate: a crafted claim without a verification reference refuses the listing, naming the claim', () => {
  const root = setup();
  seedMerchCatalog(root);
  assert.throws(
    () => emitMerchListing(root, 'kingmaker-faraday-hoodie'),
    /honesty gate: claim "Faraday-fabric pocket lining.*\(faraday-attenuation\) .* carries no verification reference/,
  );
  assert.throws(() => emitMerchListing(root, 'silent-step-shoes'), /honesty gate: claim .*\(silence\)/);
  assert.ok(!existsSync(join(root, 'items', 'kingmaker-faraday-hoodie', '02-listing', 'listing.json')),
    'a refused listing is never written');
});

test('a verified claim prints: the emitted listing carries the claim and its reference', () => {
  const root = setup();
  createMerchProduct(root, {
    id: 'verified-heated', title: 'Verified Heated Garment', line: 'kingmaker', tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest] }, variants: [],
    claims: [{ id: 'heating', kind: 'heating', text: 'Heated lining, 20W, 6h runtime', verificationRef: 'supplier-lab/heating-2026-10' }],
  });
  const listing = emitMerchListing(root, 'verified-heated');
  assert.deepEqual(listing.claims, [{ kind: 'heating', text: 'Heated lining, 20W, 6h runtime', verificationRef: 'supplier-lab/heating-2026-10' }]);
});

test('item 33 lawyer-first gate: ballistic wording is refused outright, even with a verification reference', () => {
  const root = setup();
  createMerchProduct(root, {
    id: 'ballistic-copy', title: 'Aramid Lined Jacket', line: 'kingmaker', tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest] }, variants: [],
    claims: [{ id: 'c', kind: 'cut-resistance', text: 'Bulletproof aramid lining', verificationRef: 'some-ref' }],
  });
  assert.throws(() => emitMerchListing(root, 'ballistic-copy'), /lawyer-first gate: ballistic\/body-armor wording refused outright — "Bulletproof"/);
  assert.throws(
    () => emitMerchListing(root, 'ballistic-copy', { copy: ['body armor class protection'] }),
    /lawyer-first gate/,
  );
});

test('item 33 trademark gate: "Kevlar" unlicensed is refused; the licensed flag passes and is recorded', () => {
  const root = setup();
  const base = {
    title: 'Aramid Lined Jacket', line: 'kingmaker', tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest] }, variants: [],
    claims: [{ id: 'c', kind: 'cut-resistance', text: 'Kevlar-brand aramid lining, cut/slash-resistant', verificationRef: 'lab/cut-1' }],
  };
  createMerchProduct(root, { ...base, id: 'kevlar-unlicensed' });
  assert.throws(() => emitMerchListing(root, 'kevlar-unlicensed'), /trademark gate: "Kevlar" is a DuPont trademark/);

  createMerchProduct(root, { ...base, id: 'kevlar-licensed', trademarkLicensed: true });
  const listing = emitMerchListing(root, 'kevlar-licensed');
  assert.equal(listing.flags.trademark.kevlar, 'licensed', 'the licensed flag is recorded on the emitted listing');
});

test('item 33 pre-listing gate: the anti-Flock naming/trademark check refuses the listing until it passes', () => {
  const root = setup();
  seedMerchCatalog(root);
  assert.throws(
    () => emitMerchListing(root, 'anti-flock-overshirt'),
    /pre-listing gate: .* naming\/trademark check still required-pending/,
  );
});

test('item 33 made-to-order flow: order → production intent → fulfillment on completion; crafted is never stocked', () => {
  const root = setup();
  assert.throws(
    () => createMerchProduct(root, {
      id: 'stocked-jacket', title: 'Stocked Jacket', line: 'kingmaker', tier: 'crafted',
      art: { files: [LOCKED_ART.roninCrest] }, variants: [], claims: [], stock: 12,
    }),
    /made-to-order and never stocked/,
  );

  createMerchProduct(root, {
    id: 'mto-jacket', title: 'Made Jacket', line: 'kingmaker', tier: 'crafted',
    art: { files: [LOCKED_ART.roninCrest, LOCKED_ART.hoidCharacterSheet] },
    variants: [{ id: 'size-l', name: 'L' }], claims: [],
    embroidery: { chest: 'Embroidered Ronin crest on the chest', back: 'RONIN INC lettering with the crest across the back' },
  });
  syndicateMerch(root, 'mto-jacket', { doors: ['own-store'] });

  const order = placeMerchOrder(root,
    { productId: 'mto-jacket', variant: 'size-l', buyer: { name: 'Buyer' }, payment: CLEARED },
    { supplier: fixtureCraftedSupplier });
  assert.equal(order.class, 'made-to-order');
  assert.equal(order.status, 'in-production');
  assert.equal(order.supplierReceipt.id, 'prod-rcpt-1');
  assert.deepEqual(readdirSync(join(root, 'order-intents')), [`${order.id}.in-production.json`]);

  const done = completeMerchOrder(root, order.id, { supplier: fixtureCraftedSupplier });
  assert.equal(done.status, 'fulfilled');
  assert.equal(done.fulfillmentReceipt.id, 'ful-rcpt-1');
  assert.throws(() => completeMerchOrder(root, order.id, { supplier: fixtureCraftedSupplier }), /not in-production/);
});
