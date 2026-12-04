// test/marketplace-verify.test.mjs — the sold-comp verifier (lib/marketplace.mjs verifyItem;
// marketplace-engines spec §2.1 Stage 1 + §2.3 dials). The invariants under test: value is the
// median of recent SOLD comps, never asking prices; the fee math is the comps' own fee rates
// applied to the verified value; the verified spread is the spec's exact formula; too few comps,
// stale comps, or a spread below the dial are recorded tried/not-fit with the numbers shown —
// never padded into a value the evidence doesn't carry. All fixtures are hand-computed.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  getItem, marketplaceDirs, readDials, registerItem, verifyItem,
} from '../lib/marketplace.mjs';

const NOW = Date.parse('2026-10-28T12:00:00Z');
const DAY = 86_400_000;
const daysAgo = (n) => new Date(NOW - n * DAY).toISOString();
const now = () => NOW;

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const marketLedgerOf = (root) => readFileSync(marketplaceDirs(root).ledgerFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const setup = (askingPrice = 95) => {
  const root = join(tmp('k-office-verify-'), 'marketplace');
  const dirs = marketplaceDirs(root);
  registerItem(root, {
    id: 'shoe-1', title: 'Jordan 1 Mid — US 10', condition: 'used, good',
    source: { url: 'https://market.example/listing/abc123', askingPrice, seller: 'motivated-seller' },
  }, { now });
  return { root, dirs };
};

const dropComps = (dirs, comps) => {
  writeFileSync(join(dirs.itemsDir, 'shoe-1', '01-verify', 'comps.json'), `${JSON.stringify(comps, null, 2)}\n`);
};

// Hand-computed: prices 150/170/160 → median 160. Every comp's rates: platform 13%, payment 3%
// (19.50/150, 22.10/170, 20.80/160; 4.50/150, 5.10/170, 4.80/160) → on 160: platform 20.80,
// payment 4.80, total 25.60. Spread = 160 − (95 + 25.60 + 8 + 2) = 29.40 → fit.
const splitFeeComps = () => [
  { platform: 'ebay', soldPrice: 150, soldAt: daysAgo(10), fees: { platform: 19.50, payment: 4.50 } },
  { platform: 'ebay', soldPrice: 170, soldAt: daysAgo(20), fees: { platform: 22.10, payment: 5.10 } },
  { platform: 'ebay', soldPrice: 160, soldAt: daysAgo(30), fees: { platform: 20.80, payment: 4.80 } },
];

test('median of recent sold comps is the verified value; fee math and spread check by hand', () => {
  const { root, dirs } = setup();
  dropComps(dirs, splitFeeComps());

  const v = verifyItem(root, 'shoe-1', { shipping: 8, packaging: 2, now });
  assert.equal(v.verdict, 'fit');
  assert.equal(v.verifiedValue, 160, 'median of 150/170/160');
  assert.deepEqual([v.fees.platform, v.fees.payment, v.fees.total], [20.80, 4.80, 25.60], 'the comps’ own 13% + 3% on the verified value');
  assert.equal(v.verifiedSpread, 29.40, '160 − (95 asking + 25.60 fees + 8 shipping + 2 packaging)');
  assert.equal(v.comps.used, 3);
  assert.deepEqual([v.asking, v.shipping, v.packaging], [95, 8, 2], 'the spread inputs are in the record');

  const onDisk = readJson(join(dirs.itemsDir, 'shoe-1', '01-verify', 'verification.json'));
  assert.deepEqual(onDisk, v, 'the returned record is the written record');
  const row = getItem(root, 'shoe-1');
  assert.deepEqual([row.status, row.verifiedValue, row.verifiedSpread], ['verified', 160, 29.40]);
  assert.ok(marketLedgerOf(root).some((e) => e.type === 'item-verified' && e.item === 'shoe-1' && e.verifiedSpread === 29.40));
});

// Hand-computed: prices 100/120/130/150 → median (120+130)/2 = 125. Flat fee rates
// .10/.125/.10/.125 → median rate (0.10+0.125)/2 = 0.1125 → total fees 125 × 0.1125 = 14.06.
// Spread = 125 − (80 + 14.06) = 30.94 → fit. No split was reported, so the split stays null.
test('an even comp count medians the middle pair, and flat fees price the total without inventing a split', () => {
  const { root, dirs } = setup(80);
  dropComps(dirs, [
    { platform: 'ebay', soldPrice: 100, soldAt: daysAgo(5), fees: 10 },
    { platform: 'ebay', soldPrice: 120, soldAt: daysAgo(15), fees: 15 },
    { platform: 'ebay', soldPrice: 130, soldAt: daysAgo(25), fees: 13 },
    { platform: 'ebay', soldPrice: 150, soldAt: daysAgo(35), fees: 18.75 },
  ]);

  const v = verifyItem(root, 'shoe-1', { now });
  assert.equal(v.verifiedValue, 125);
  assert.deepEqual([v.fees.platform, v.fees.payment], [null, null], 'no split was in evidence, so none is recorded');
  assert.equal(v.fees.total, 14.06);
  assert.equal(v.verifiedSpread, 30.94);
  assert.equal(v.verdict, 'fit');
});

test('too few recent comps records not-fit with honest nulls — the count is never padded', () => {
  const { root, dirs } = setup();
  dropComps(dirs, splitFeeComps().slice(0, 2)); // 2 recent comps; the dial requires 3

  const v = verifyItem(root, 'shoe-1', { now });
  assert.equal(v.verdict, 'not-fit');
  assert.match(v.reason, /only 2 recent sold comp\(s\) — the dial requires 3/);
  assert.equal(v.verifiedValue, null, 'no value is computed from a count the dial forbids');
  assert.equal(v.verifiedSpread, null);
  assert.equal(v.comps.used, 2);
  assert.equal(getItem(root, 'shoe-1').status, 'sourced', 'a not-fit item never becomes verified');
  assert.ok(marketLedgerOf(root).some((e) => e.type === 'item-verify-not-fit' && e.item === 'shoe-1'));
});

test('comps outside the recency window are excluded — a stale price never moves the median', () => {
  const { root, dirs } = setup(50);
  dropComps(dirs, [
    { platform: 'ebay', soldPrice: 100, soldAt: daysAgo(5), fees: { platform: 0, payment: 0 } },
    { platform: 'ebay', soldPrice: 110, soldAt: daysAgo(15), fees: { platform: 0, payment: 0 } },
    { platform: 'ebay', soldPrice: 120, soldAt: daysAgo(25), fees: { platform: 0, payment: 0 } },
    { platform: 'ebay', soldPrice: 999, soldAt: daysAgo(200), fees: 0 }, // stale: would drag the median to 120
    { platform: 'ebay', soldPrice: 888, soldAt: daysAgo(120), fees: 0 }, // stale: outside the 90-day window
  ]);

  const v = verifyItem(root, 'shoe-1', { now });
  assert.equal(v.verdict, 'fit');
  assert.equal(v.verifiedValue, 110, 'median of the three recent comps only');
  assert.deepEqual([v.comps.used, v.comps.stale], [3, 2], 'the stale pair is counted and excluded, in the open');
});

test('a spread below the min-spread dial is not-fit, with the numbers shown', () => {
  const { root, dirs } = setup();
  const dials = readDials(root);
  writeFileSync(dirs.dialsFile, `${JSON.stringify({ ...dials, minSpread: { absolute: 50, pct: 0 } }, null, 2)}\n`);
  dropComps(dirs, splitFeeComps());

  const v = verifyItem(root, 'shoe-1', { shipping: 8, packaging: 2, now });
  assert.equal(v.verdict, 'not-fit');
  assert.equal(v.verifiedValue, 160, 'the value is real — it is the spread that fails');
  assert.equal(v.verifiedSpread, 29.40);
  assert.equal(v.minSpreadRequired, 50);
  assert.match(v.reason, /below the min-spread dial/);
  assert.equal(getItem(root, 'shoe-1').status, 'sourced');
});

test('no comps on record is not-fit, and verification refuses merch and unknown items outright', () => {
  const { root } = setup();
  const v = verifyItem(root, 'shoe-1', { now });
  assert.equal(v.verdict, 'not-fit');
  assert.match(v.reason, /no sold comps inside the 90-day window/);
  assert.equal(v.verifiedValue, null);

  assert.throws(() => verifyItem(root, 'nope', { now }), /unknown item/);
  registerItem(root, { id: 'tee-1', kind: 'merch', title: 'Kingmaker logo tee' }, { now });
  assert.throws(() => verifyItem(root, 'tee-1', { now }), /resale stage/);
});
