// test/market.test.mjs — K Office Phase 6: the market (lib/market.mjs, over lib/marketplace.mjs's
// registry and lib/teller.mjs's desk). The invariants under test: an offer POINTS at the one
// registry record — it holds no title, no price copy, and a reprice of the record is what the
// floor shows; a buyer's order is a proposal to the owning desk on the office ledger, never an
// auto-sale; settlement requires the owner's consented outcome on that proposal and then moves
// value through the teller only (events on both ledgers, chain verifies); and a reserved-class
// record — an application-gated Scripture Armor product — routes to the reserved gate as a
// proposal and never stands on the floor at all.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { foldLedger, verifyChain } from '../lib/audit-chain.mjs';
import { openOfficeStore } from '../lib/k-office.mjs';
import {
  getOffer, listOffer, listPackageOffer, loadOffers, offerView, placeOrder, settleOrder,
} from '../lib/market.mjs';
import { defaultMarketRoot, getItem, marketplaceDirs, registerItem } from '../lib/marketplace.mjs';
import { recordProposalOutcome } from '../lib/runner.mjs';
import { tellerMovements, tellerReport } from '../lib/teller.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));

const setup = () => {
  let t = Date.UTC(2026, 9, 29, 12, 0, 0);
  const now = () => (t += 1000);
  const store = openOfficeStore(tmp('k-office-market-'), { now });
  return { store, root: defaultMarketRoot(store), now };
};

const ledgerOf = (store) => readFileSync(join(store.dir, 'office-ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const marketLedgerOf = (root) => readFileSync(marketplaceDirs(root).ledgerFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));

const shoe = (over = {}) => ({
  title: 'Jordan 1 Mid — US 10', condition: 'used, good', photos: ['own-photo-1.jpg'], price: 140,
  source: { url: 'https://market.example/listing/abc123', askingPrice: 95, seller: 'motivated-seller' },
  ...over,
});

test('an offer is listed from the registry record — it points, it never copies', () => {
  const { store, root } = setup();
  registerItem(root, shoe({ id: 'shoe-1' }), { now: store.now });

  const { routed, offer } = listOffer(store, { item: 'shoe-1', desk: 'merchant-desk' });
  assert.equal(routed, 'floor');
  assert.equal(offer.source, 'registry');
  assert.equal(offer.item, 'shoe-1');
  // The offer record itself carries no title and no price — those live on the one registry row.
  assert.equal(offer.title, undefined);
  assert.equal(offer.price, null);

  const view = offerView(root, offer);
  assert.equal(view.title, 'Jordan 1 Mid — US 10');
  assert.equal(view.price, 140);

  // Reprice the RECORD (never the offer) and the floor shows the new price — proof of pointing.
  const dirs = marketplaceDirs(root);
  const registry = JSON.parse(readFileSync(dirs.registryFile, 'utf8'));
  registry.items[0].price = 155;
  writeFileSync(dirs.registryFile, `${JSON.stringify(registry, null, 2)}\n`);
  assert.equal(offerView(root, getOffer(root, offer.id)).price, 155);
  assert.equal(getItem(root, 'shoe-1').price, 155);

  // One floor presence per record.
  assert.throws(() => listOffer(store, { item: 'shoe-1', desk: 'merchant-desk' }), /already stands on the floor/);
});

test("a buyer's order lands as a proposal to the owning desk — never an auto-sale", () => {
  const { store, root } = setup();
  registerItem(root, shoe({ id: 'shoe-1' }), { now: store.now });
  const { offer } = listOffer(store, { item: 'shoe-1', desk: 'merchant-desk' });

  const { proposal } = placeOrder(store, { offer: offer.id, buyer: 'buyer-7' });
  const event = ledgerOf(store).find((e) => e.type === 'proposal' && e.proposal === proposal);
  assert.ok(event, 'the order is a proposal on the office ledger');
  assert.equal(event.class, 'money-offer');
  assert.equal(event.seat, 'merchant-desk');
  assert.equal(event.evidence.kind, 'market-order');
  assert.equal(event.evidence.offer, offer.id);
  assert.equal(event.evidence.item, 'shoe-1');
  assert.equal(event.evidence.price, 140);
  assert.equal(event.evidence.buyer, 'buyer-7');

  // Nothing settled, nothing sold, no value moved: the item still stands, the teller is silent.
  assert.equal(getItem(root, 'shoe-1').status, 'sourced');
  assert.equal(getOffer(root, offer.id).status, 'order-open');
  assert.equal(tellerMovements(store).length, 0);
});

test('settlement moves value teller-side only, closes the record, and the chain verifies', () => {
  const { store, root } = setup();
  registerItem(root, shoe({ id: 'shoe-1' }), { now: store.now });
  const { offer } = listOffer(store, { item: 'shoe-1', desk: 'merchant-desk' });
  const { proposal } = placeOrder(store, { offer: offer.id, buyer: 'buyer-7' });

  // No consent on record: settlement refuses, and the refusal moves nothing.
  assert.throws(() => settleOrder(store, { offer: offer.id, receipt: 'pay-1' }), /no outcome on record/);
  assert.equal(tellerMovements(store).length, 0);

  recordProposalOutcome(store, { proposal, outcome: 'consented', note: 'owner word on the daily call (fixture)' });
  const settled = settleOrder(store, { offer: offer.id, receipt: 'pay-1', destination: 'owner-personal' });

  // The registry closed from its one record.
  assert.equal(getItem(root, 'shoe-1').status, 'sold');
  assert.equal(getItem(root, 'shoe-1').sold.door, 'market');
  assert.ok(existsSync(join(root, 'items', 'shoe-1', '03-sale', 'sale.json')));
  assert.ok(marketLedgerOf(root).some((e) => e.type === 'item-sold' && e.item === 'shoe-1'));

  // The value moved through the teller and ONLY the teller: received from the buyer, swept out.
  const movements = tellerMovements(store);
  assert.equal(movements.length, 1);
  assert.equal(movements[0].from, 'buyer-7');
  assert.equal(movements[0].amount, 140);
  assert.equal(movements[0].state, 'swept');
  assert.equal(movements[0].swept.destination, 'owner-personal');
  assert.equal(tellerReport(store).parked, 0);
  assert.equal(settled.movement, movements[0].movement);
  assert.equal(getOffer(root, offer.id).status, 'settled');

  // Events on both sides fold into the one chain.
  foldLedger(store);
  assert.equal(verifyChain(store).ok, true);

  // A second settlement is refused — the offer is settled and the item is sold.
  assert.throws(() => settleOrder(store, { offer: offer.id, receipt: 'pay-2' }), /not order-open/);
});

test('a reserved-class record routes to the reserved gate instead of the market floor', () => {
  const { store, root } = setup();
  // Scripture Armor is application-gated by the owner's standing ruling: no price, no checkout,
  // no floor — the merch line never implies Armor is purchasable without the application.
  registerItem(root, {
    kind: 'merch', title: 'Scripture Armor — membership', price: 1500, project: 'scripture-armor',
  }, { now: store.now });
  // A record may also declare its own reserved class outright.
  registerItem(root, shoe({
    id: 'press-1', title: 'Unreleased press kit', reservedClass: 'public-publishing',
    source: { url: 'https://market.example/listing/press1' },
  }), { now: store.now });

  const armor = listOffer(store, { item: getItemByProject(root, 'scripture-armor'), desk: 'merchant-desk' });
  assert.equal(armor.routed, 'reserved-gate');
  const armorProposal = ledgerOf(store).find((e) => e.type === 'proposal' && e.proposal === armor.proposal);
  assert.equal(armorProposal.class, 'money-offer');
  assert.equal(armorProposal.evidence.kind, 'reserved-item');
  assert.match(armorProposal.evidence.gate, /application-gated/);

  const press = listOffer(store, { item: 'press-1', desk: 'merchant-desk' });
  assert.equal(press.routed, 'reserved-gate');
  const pressProposal = ledgerOf(store).find((e) => e.type === 'proposal' && e.proposal === press.proposal);
  assert.equal(pressProposal.class, 'public-publishing');

  // Neither record ever stood on the floor.
  assert.equal(loadOffers(root).offers.length, 0);
});

const getItemByProject = (root, project) => JSON.parse(readFileSync(marketplaceDirs(root).registryFile, 'utf8')).items.find((i) => i.project === project).id;

test('a scout package lists by reference and settles through the same teller path', () => {
  const { store, root } = setup();
  const { routed, offer } = listPackageOffer(store, {
    ref: 'scout-listing:fixture-tool', desk: 'research-desk', price: 49,
  });
  assert.equal(routed, 'floor');
  assert.equal(offer.source, 'scout-package');
  assert.equal(offer.item, null);

  const { proposal } = placeOrder(store, { offer: offer.id, buyer: 'member-3' });
  recordProposalOutcome(store, { proposal, outcome: 'consented' });
  settleOrder(store, { offer: offer.id, receipt: 'pkg-pay-1', destination: 'kingmaker-exchange' });

  const movements = tellerMovements(store);
  assert.equal(movements.length, 1);
  assert.equal(movements[0].amount, 49);
  assert.equal(movements[0].swept.destination, 'kingmaker-exchange');
  assert.equal(getOffer(root, offer.id).status, 'settled');
});
