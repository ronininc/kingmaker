// test/marketplace.test.mjs — the marketplace item registry + syndication writer
// (lib/marketplace.mjs; marketplace-engines spec §1, §5 step 2). The invariants under test: an item
// exists as ONE record — a registry row plus one run folder — with marketplace doors as children of
// that record and never copies of it; a duplicate cannot enter the registry; syndication writes one
// door file per door from the one listing record; and a sale on any door marks the record sold and
// emits a delist intent for every remaining door, so the office never sells one item twice.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  DEFAULT_DIALS, getItem, loadRegistry, marketplaceDirs, readDials, recordSale, registerItem, syndicateItem,
} from '../lib/marketplace.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const marketLedgerOf = (root) => readFileSync(marketplaceDirs(root).ledgerFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const setup = () => {
  const root = join(tmp('k-office-market-'), 'marketplace');
  return { root, dirs: marketplaceDirs(root) };
};

const shoe = (over = {}) => ({
  title: 'Jordan 1 Mid — US 10', condition: 'used, good', photos: ['own-photo-1.jpg'], price: 140,
  source: { url: 'https://market.example/listing/abc123', askingPrice: 95, seller: 'motivated-seller' },
  verification: { verifiedValue: 165, verifiedSpread: 41 },
  ...over,
});

test('an item registers as ONE record: registry row, run folder, stage files, conservative dials', () => {
  const { root, dirs } = setup();
  const row = registerItem(root, shoe({ id: 'shoe-1' }));
  assert.equal(row.status, 'verified', 'a verified item enters above sourced');
  assert.deepEqual(row.doors, []);
  assert.equal(getItem(root, 'shoe-1').title, 'Jordan 1 Mid — US 10');
  assert.equal(loadRegistry(root).items.length, 1);

  const folder = join(dirs.itemsDir, 'shoe-1');
  for (const stage of ['00-source', '01-verify', '02-listing', '03-sale', '04-close']) {
    assert.ok(existsSync(join(folder, stage)), `stage folder ${stage} exists from birth`);
  }
  assert.equal(readJson(join(folder, '00-source', 'source.json')).askingPrice, 95);
  assert.equal(readJson(join(folder, '01-verify', 'verification.json')).verifiedValue, 165);

  const dials = readDials(root);
  assert.deepEqual(
    [dials.buyEnvelopePerOrder, dials.buyEnvelopePerDay, dials.physicalVolumeCap, dials.killSwitch, dials.listCapPerDay],
    [null, null, 0, false, 0],
    'the dials start conservative: no envelope, no volume, no cap headroom',
  );
  assert.deepEqual(dials, { ...DEFAULT_DIALS });
  assert.ok(marketLedgerOf(root).some((e) => e.type === 'item-registered' && e.item === 'shoe-1'));
});

test('a duplicate cannot enter: same id, or the same source listing under a second id', () => {
  const { root } = setup();
  registerItem(root, shoe({ id: 'shoe-1' }));
  assert.throws(() => registerItem(root, shoe({ id: 'shoe-1', title: 'Same id again' })), /duplicate item: shoe-1/);
  assert.throws(
    () => registerItem(root, shoe({ id: 'shoe-2', title: 'Same listing, new folder' })),
    /duplicate item: source already registered as shoe-1/,
    'the flipper dedupe rule: one physical listing, one record',
  );
  assert.throws(() => registerItem(root, { kind: 'resale' }), /names its title/);
  assert.throws(() => registerItem(root, { kind: 'mystery', title: 'x' }), /unknown item kind/);
  assert.equal(loadRegistry(root).items.length, 1, 'the registry still holds exactly the one item');
});

test('syndication: one listing record fans out to N door files — children, never copies', () => {
  const { root, dirs } = setup();
  registerItem(root, shoe({ id: 'shoe-1' }));
  const written = syndicateItem(root, 'shoe-1', { doors: ['ebay', 'facebook-marketplace', 'own-store'] });
  assert.equal(written.length, 3);

  const folder = join(dirs.itemsDir, 'shoe-1');
  const listing = readJson(join(folder, '02-listing', 'listing.json'));
  assert.equal(listing.title, 'Jordan 1 Mid — US 10', 'the one listing record exists on disk');
  assert.equal(listing.price, 140);
  const doorFiles = readdirSync(join(folder, '02-listing', 'doors')).sort();
  assert.deepEqual(doorFiles, ['ebay.json', 'facebook-marketplace.json', 'own-store.json']);
  for (const door of ['ebay', 'facebook-marketplace', 'own-store']) {
    const record = readJson(join(folder, '02-listing', 'doors', `${door}.json`));
    assert.deepEqual(
      [record.item, record.door, record.listingId, record.status],
      ['shoe-1', door, null, 'draft'],
      'a door record holds only its parent, its name, the (unassigned) platform id, and its status',
    );
    assert.equal(record.price, undefined, 'no private price copy lives in a door');
    assert.equal(record.title, undefined, 'no private listing copy lives in a door');
  }
  const row = getItem(root, 'shoe-1');
  assert.equal(row.status, 'listed');
  assert.deepEqual(row.doors, ['ebay', 'facebook-marketplace', 'own-store']);
  assert.ok(marketLedgerOf(root).some((e) => e.type === 'item-syndicated' && e.doors.length === 3));

  // Doors from dials: enable two platforms and syndicate a second item without naming doors.
  registerItem(root, { id: 'shoe-2', title: 'Plain tee', price: 25 });
  readDials(root); // ensures dials.json exists at its defaults
  const dials = readJson(dirs.dialsFile);
  dials.platformEnablement = { ebay: { model: 'buy-first', verified: false }, mercari: { model: 'neither', verified: false }, 'own-store': { model: 'both', verified: true } };
  writeFileSync(dirs.dialsFile, JSON.stringify(dials));
  const fromDials = syndicateItem(root, 'shoe-2');
  assert.deepEqual(fromDials.map((d) => d.door), ['ebay', 'own-store'], "'neither' is not a door");
});

test('a sale on any door closes the record: sold once, delist intents for every other door', () => {
  const { root, dirs } = setup();
  registerItem(root, shoe({ id: 'shoe-1' }));
  syndicateItem(root, 'shoe-1', { doors: ['ebay', 'facebook-marketplace', 'own-store'] });

  const { item, sale, intents } = recordSale(root, 'shoe-1', { door: 'ebay', buyer: 'buyer-7', payment: { cleared: true, ref: 'pay-1' } });
  assert.equal(item.status, 'sold');
  assert.equal(item.sold.door, 'ebay');
  assert.equal(typeof item.sold.at, 'number');
  assert.equal(sale.door, 'ebay');
  assert.equal(sale.price, 140, 'the sale records at the record price');
  assert.equal(readJson(join(dirs.itemsDir, 'shoe-1', '03-sale', 'sale.json')).payment.ref, 'pay-1');

  const folder = join(dirs.itemsDir, 'shoe-1');
  assert.equal(readJson(join(folder, '02-listing', 'doors', 'ebay.json')).status, 'sold');
  assert.equal(readJson(join(folder, '02-listing', 'doors', 'facebook-marketplace.json')).status, 'delist-queued');
  assert.equal(readJson(join(folder, '02-listing', 'doors', 'own-store.json')).status, 'delist-queued');

  assert.equal(intents.length, 2, 'one intent per orphaned door');
  const intentFiles = readdirSync(dirs.delistDir).sort();
  assert.deepEqual(intentFiles, ['shoe-1--facebook-marketplace.json', 'shoe-1--own-store.json']);
  const intent = readJson(join(dirs.delistDir, 'shoe-1--own-store.json'));
  assert.deepEqual([intent.item, intent.door, intent.reason, intent.state], ['shoe-1', 'own-store', 'sold on ebay', 'queued']);
  const types = marketLedgerOf(root).map((e) => e.type);
  assert.deepEqual(types.filter((t) => t === 'delist-intent').length, 2);
  assert.ok(types.includes('item-sold'));

  // One item, one sale: a second buyer on another door is refused outright.
  assert.throws(() => recordSale(root, 'shoe-1', { door: 'own-store' }), /already sold/);
  assert.throws(() => syndicateItem(root, 'shoe-1', { doors: ['ebay'] }), /is sold/);
});

test('sale bookkeeping refuses nonsense: unknown item, unlisted item, a door the item never had', () => {
  const { root } = setup();
  assert.throws(() => recordSale(root, 'ghost', { door: 'ebay' }), /unknown item/);
  registerItem(root, shoe({ id: 'shoe-1' }));
  assert.throws(() => recordSale(root, 'shoe-1', { door: 'ebay' }), /not listed/);
  syndicateItem(root, 'shoe-1', { doors: ['ebay'] });
  assert.throws(() => recordSale(root, 'shoe-1', { door: 'mercari' }), /has no door named mercari/);
  assert.throws(() => syndicateItem(root, 'ghost', { doors: ['ebay'] }), /unknown item/);
});

test('a merch product is the same shape: one product record, doors as children (spec §3)', () => {
  const { root, dirs } = setup();
  const row = registerItem(root, {
    id: 'km-hoodie', kind: 'merch', project: 'kingmaker', title: 'Kingmaker hoodie — Ronin Inc', price: 85,
    source: { art: 'locked-art/kingmaker-crest', supplier: 'pod-unverified' },
    listing: { description: 'Crest front, RONIN INC back. Locked original art only.' },
  });
  assert.deepEqual([row.kind, row.project, row.status], ['merch', 'kingmaker', 'sourced']);
  const listing = readJson(join(dirs.itemsDir, 'km-hoodie', '02-listing', 'listing.json'));
  assert.equal(listing.description, 'Crest front, RONIN INC back. Locked original art only.');
  assert.equal(listing.title, 'Kingmaker hoodie — Ronin Inc', 'the listing record carries the record fields under its own text');
  const doors = syndicateItem(root, 'km-hoodie', { doors: ['own-store'] });
  assert.equal(doors.length, 1);
  const { intents } = recordSale(root, 'km-hoodie', { door: 'own-store', payment: { cleared: true } });
  assert.deepEqual(intents, [], 'a single-door sale orphans nothing');
  assert.equal(getItem(root, 'km-hoodie').status, 'sold');
});
