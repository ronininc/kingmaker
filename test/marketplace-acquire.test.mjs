// test/marketplace-acquire.test.mjs — envelope-checked buy execution (lib/marketplace.mjs
// acquireItem; marketplace-engines spec §2.1 Stage 3 + §2.3 dials). The invariants under test:
// the buy executes ONLY inside a set envelope (per-order AND per-day, day total read from the
// market ledger itself), through an INJECTED rail — the production marketplace-checkout rail is a
// named seam, not built, and every rail here is a fixture; outside the envelope (or with no
// envelope set — the conservative default) the buy files as a buy-batch proposal through the
// money-call door and nothing is purchased; a rail failure leaves the item verified and untouched
// apart from the ledgered reason. All fixtures are hand-computed.
//
// The item: asking 95, comps 150/170/160 → verified value 160, fees 13% + 3% → platform 20.80,
// payment 4.80, total 25.60 (see marketplace-verify.test.mjs). Acquire shipping is passed as 10,
// so the total acquisition cost is 95 + 25.60 + 10 = 130.60 throughout.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openOfficeStore } from '../lib/k-office.mjs';
import {
  acquireItem, acquisitionDayTotal, getItem, marketplaceDirs, readDials, registerItem, verifyItem,
} from '../lib/marketplace.mjs';

const NOW = Date.parse('2026-10-28T12:00:00Z');
const DAY = 86_400_000;
const daysAgo = (n) => new Date(NOW - n * DAY).toISOString();
const now = () => NOW;
const COST = 130.60;

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));
const ledgerOf = (path) => readFileSync(path, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
const marketLedgerOf = (root) => ledgerOf(marketplaceDirs(root).ledgerFile);
const officeLedgerOf = (store) => ledgerOf(join(store.dir, 'office-ledger.jsonl'));

const comps = () => [
  { platform: 'ebay', soldPrice: 150, soldAt: daysAgo(10), fees: { platform: 19.50, payment: 4.50 } },
  { platform: 'ebay', soldPrice: 170, soldAt: daysAgo(20), fees: { platform: 22.10, payment: 5.10 } },
  { platform: 'ebay', soldPrice: 160, soldAt: daysAgo(30), fees: { platform: 20.80, payment: 4.80 } },
];

/** Register + verify one fit resale item under `id` (hand-computed above) and return the world. */
const setup = () => {
  const root = join(tmp('k-office-acquire-'), 'marketplace');
  const store = openOfficeStore(join(tmp('k-office-acquire-office-'), 'office'));
  const dirs = marketplaceDirs(root);
  const verified = (id, url) => {
    registerItem(root, {
      id, title: 'Jordan 1 Mid — US 10', condition: 'used, good',
      source: { url, askingPrice: 95, seller: 'motivated-seller' },
    }, { now });
    writeFileSync(join(dirs.itemsDir, id, '01-verify', 'comps.json'), `${JSON.stringify(comps(), null, 2)}\n`);
    const v = verifyItem(root, id, { shipping: 8, packaging: 2, now });
    assert.equal(v.verdict, 'fit', 'the fixture item verifies fit');
  };
  verified('shoe-1', 'https://market.example/listing/abc123');
  return { root, store, dirs, verified };
};

const setEnvelope = (root, perOrder, perDay) => {
  const dirs = marketplaceDirs(root);
  const dials = readDials(root);
  writeFileSync(dirs.dialsFile, `${JSON.stringify({ ...dials, buyEnvelopePerOrder: perOrder, buyEnvelopePerDay: perDay }, null, 2)}\n`);
};

/** A fixture rail: records every call; succeeds, refuses, or throws as configured. No network, ever. */
const fixtureRail = ({ refuse = null, throws = null } = {}) => {
  const calls = [];
  return {
    calls,
    async purchase(item, cost) {
      calls.push({ item: item.id, cost });
      if (throws) throw new Error(throws);
      if (refuse) return { ok: false, reason: refuse };
      return { ok: true, receiptId: `rcpt-${calls.length}`, rail: 'fixture' };
    },
  };
};

test('inside the envelope the buy executes through the rail and the envelope math is ledgered', async () => {
  const { root, store, dirs } = setup();
  setEnvelope(root, 200, 500);
  const rail = fixtureRail();

  const out = await acquireItem(root, 'shoe-1', { rail, officeStore: store, shipping: 10, now });
  assert.equal(out.outcome, 'acquired');
  assert.equal(out.cost, COST, '95 asking + 25.60 fees + 10 shipping');
  assert.deepEqual(rail.calls, [{ item: 'shoe-1', cost: COST }], 'the rail was called once, with the item and the total cost');
  assert.equal(out.receipt.receiptId, 'rcpt-1');

  const row = getItem(root, 'shoe-1');
  assert.equal(row.status, 'acquired');
  assert.deepEqual([row.acquisition.totalCost, row.acquisition.receipt], [COST, 'rcpt-1']);

  const source = readJson(join(dirs.itemsDir, 'shoe-1', '00-source', 'source.json'));
  assert.equal(source.acquisition.totalCost, COST, 'the acquisition fields land in 00-source');
  assert.deepEqual(
    [source.acquisition.envelope.perOrder, source.acquisition.envelope.perDay,
     source.acquisition.envelope.daySpentBefore, source.acquisition.envelope.daySpentAfter],
    [200, 500, 0, COST], 'the envelope check numbers are in the record');

  const bought = marketLedgerOf(root).find((e) => e.type === 'item-acquired' && e.item === 'shoe-1');
  assert.ok(bought, 'the buy is on the market ledger');
  assert.deepEqual(
    [bought.cost, bought.envelopePerOrder, bought.envelopePerDay, bought.daySpentBefore, bought.daySpentAfter],
    [COST, 200, 500, 0, COST]);
  assert.equal(acquisitionDayTotal(root, { now }), COST, 'the day total reads back from the ledger');
});

test('a second buy that would cross the per-day cap files a proposal instead — the rail is not called again', async () => {
  const { root, store, verified } = setup();
  setEnvelope(root, 200, 200); // per-order fits 130.60; per-day fits ONE buy, not two
  const rail = fixtureRail();

  const first = await acquireItem(root, 'shoe-1', { rail, officeStore: store, shipping: 10, now });
  assert.equal(first.outcome, 'acquired');

  verified('shoe-2', 'https://market.example/listing/def456');
  const second = await acquireItem(root, 'shoe-2', { rail, officeStore: store, shipping: 10, now });
  assert.equal(second.outcome, 'proposed');
  assert.match(second.reason, /per-day envelope \(200\)/);
  assert.equal(rail.calls.length, 1, 'no second purchase was attempted');
  assert.equal(getItem(root, 'shoe-2').status, 'buy-proposed');
  assert.equal(getItem(root, 'shoe-2').buyProposal.proposal, second.proposal);

  const proposal = officeLedgerOf(store).find((e) => e.type === 'proposal' && e.proposal === second.proposal);
  assert.ok(proposal, 'the proposal is on the office ledger');
  assert.equal(proposal.class, 'money-out');
  assert.equal(proposal.evidence.kind, 'buy-batch');
  assert.deepEqual([proposal.evidence.item, proposal.evidence.cost], ['shoe-2', COST]);
  assert.equal(proposal.evidence.envelope.daySpentBefore, COST, 'the day total the decision rode on is in the evidence');
  assert.ok(marketLedgerOf(root).some((e) => e.type === 'item-buy-proposed' && e.item === 'shoe-2' && e.proposal === second.proposal));
});

test('over the per-order cap: proposal filed, no rail call, item marked buy-proposed', async () => {
  const { root, store } = setup();
  setEnvelope(root, 100, 5000); // the day could afford it; the single order may not
  const rail = fixtureRail();

  const out = await acquireItem(root, 'shoe-1', { rail, officeStore: store, shipping: 10, now });
  assert.equal(out.outcome, 'proposed');
  assert.match(out.reason, /breaches the per-order envelope \(100\)/);
  assert.equal(rail.calls.length, 0, 'the rail was never called');
  assert.equal(getItem(root, 'shoe-1').status, 'buy-proposed');
  assert.equal(acquisitionDayTotal(root, { now }), 0, 'nothing was spent');
});

test('no envelope set (the conservative default): every buy is a proposal, rail or no rail', async () => {
  const { root, store } = setup(); // dials untouched: buyEnvelopePerOrder/Day are null
  const rail = fixtureRail();

  const out = await acquireItem(root, 'shoe-1', { rail, officeStore: store, shipping: 10, now });
  assert.equal(out.outcome, 'proposed');
  assert.match(out.reason, /no buy envelope is set/);
  assert.equal(rail.calls.length, 0);
  const proposal = officeLedgerOf(store).find((e) => e.type === 'proposal' && e.proposal === out.proposal);
  assert.equal(proposal.evidence.kind, 'buy-batch');
  assert.equal(proposal.evidence.envelope.perOrder, null, 'the unset dials are shown as unset, not invented');
});

test('an in-envelope buy with no rail wired proposes rather than pretending to purchase', async () => {
  const { root, store } = setup();
  setEnvelope(root, 200, 500);

  const out = await acquireItem(root, 'shoe-1', { officeStore: store, shipping: 10, now }); // no rail
  assert.equal(out.outcome, 'proposed');
  assert.match(out.reason, /no purchase rail is wired/);
  assert.equal(getItem(root, 'shoe-1').status, 'buy-proposed');
});

test('a rail refusal leaves the item verified, writes nothing partial, and ledgers the reason', async () => {
  const { root, store, dirs } = setup();
  setEnvelope(root, 200, 500);
  const rail = fixtureRail({ refuse: 'seller no longer has the item' });

  const out = await acquireItem(root, 'shoe-1', { rail, officeStore: store, shipping: 10, now });
  assert.equal(out.outcome, 'failed');
  assert.equal(out.reason, 'seller no longer has the item');
  assert.equal(rail.calls.length, 1, 'the rail was tried exactly once');

  const row = getItem(root, 'shoe-1');
  assert.equal(row.status, 'verified', 'the item stays verified — no partial state');
  assert.equal(row.acquisition, undefined);
  const source = readJson(join(dirs.itemsDir, 'shoe-1', '00-source', 'source.json'));
  assert.equal(source.acquisition, undefined, 'no acquisition fields were written');
  assert.ok(marketLedgerOf(root).some((e) => e.type === 'buy-failed' && e.item === 'shoe-1' && e.reason === 'seller no longer has the item'));
  assert.equal(acquisitionDayTotal(root, { now }), 0, 'a refused buy spends nothing');
});

test('a rail that throws is a clean failure too — and a later retry can still buy', async () => {
  const { root, store } = setup();
  setEnvelope(root, 200, 500);
  const down = fixtureRail({ throws: 'checkout exploded' });

  const out = await acquireItem(root, 'shoe-1', { rail: down, officeStore: store, shipping: 10, now });
  assert.equal(out.outcome, 'failed');
  assert.equal(out.reason, 'checkout exploded');
  assert.equal(getItem(root, 'shoe-1').status, 'verified');

  const up = fixtureRail();
  const retry = await acquireItem(root, 'shoe-1', { rail: up, officeStore: store, shipping: 10, now });
  assert.equal(retry.outcome, 'acquired', 'a failed buy leaves the item buyable, not stuck');
});

test('acquire refuses what Stage 1 did not prove: unverified, not-fit, merch, and unknown items', async () => {
  const { root, store, dirs } = setup();
  setEnvelope(root, 200, 500);
  const rail = fixtureRail();

  registerItem(root, {
    id: 'raw-1', title: 'Unverified thing', source: { url: 'https://market.example/listing/raw1', askingPrice: 10 },
  }, { now });
  await assert.rejects(() => acquireItem(root, 'raw-1', { rail, officeStore: store, now }), /not verified/);

  // A not-fit verification on record is not a fit, even if a row could be dressed up as verified.
  writeFileSync(join(dirs.itemsDir, 'raw-1', '01-verify', 'verification.json'),
    `${JSON.stringify({ verdict: 'not-fit', asking: 10, fees: { total: 0 } }, null, 2)}\n`);
  await assert.rejects(() => acquireItem(root, 'raw-1', { rail, officeStore: store, now }), /not verified/);

  registerItem(root, { id: 'tee-1', kind: 'merch', title: 'Kingmaker logo tee' }, { now });
  await assert.rejects(() => acquireItem(root, 'tee-1', { rail, officeStore: store, now }), /resale stage/);
  await assert.rejects(() => acquireItem(root, 'nope', { rail, officeStore: store, now }), /unknown item/);
  assert.equal(rail.calls.length, 0, 'no refusal path ever touches the rail');
});
