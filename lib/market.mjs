// lib/market.mjs — K Office Phase 6: the market (docs/K-OFFICE-DESIGN.md: Phase 6 market,
// designed-only until this module). The market is where the office's goods and services meet
// buyers INSIDE the office economy — the floor the marketplace registry (lib/marketplace.mjs)
// and the scout's packages were always feeding:
//
//   • OFFERS point, never copy. An offer on a registry record carries the record's id and the
//     market terms (owning desk, value form); its title and price are read from the ONE registry
//     row every time they are shown (offerView), so the floor can never drift from the record.
//     An offer on an external package (the Discord tool scout's listings, program item 26)
//     likewise carries only the package's reference plus the terms the owning desk sets at
//     listing — the package record stays the scout's, priced by the owner before it can list.
//   • ORDERS are proposals. A buyer's order lands on the office ledger as a proposal to the
//     owning desk (lib/runner.mjs recordProposal, class 'money-offer', the order's terms as
//     evidence) — never an auto-sale. The proposal is the order's one representation; the daily
//     money call carries it like every other money proposal, and nothing settles without a
//     'consented' outcome on the record.
//   • SETTLEMENT moves value through the teller (lib/teller.mjs) — the office's one money path.
//     The buyer's payment is received at the teller and swept to a doctrine destination in the
//     same act; the registry close (recordMarketSale) is the registry's own. There is no second
//     money path, no market wallet, no balance.
//   • RESERVED-CLASS records never reach the floor. A record carrying a reserved class — its own
//     `reservedClass`, or the scripture-armor project, whose product is application-gated by the
//     owner's standing ruling (no one enters without paying him and talking to him first; the
//     merch line never implies Armor is purchasable without the application) — routes to the
//     reserved gate instead: listing it files a proposal in that class and creates NO offer.
//     Payment never overrides the gate, and the floor gives no reason beyond the routing.
//
// Offers live in the marketplace root as offers.json — children of the registry root, beside
// items.json — written atomically like the registry, in the same one-record discipline.

import { randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSeat } from './k-office.mjs';
import { defaultMarketRoot, getItem, marketplaceDirs, recordMarketSale } from './marketplace.mjs';
import { PROPOSAL_CLASSES, recordProposal } from './runner.mjs';
import { recordReceipt, sweepMovement, TELLER_DESTINATIONS } from './teller.mjs';

export const MARKET_SCHEMA = 'kingmaker.k-office/market-offers/1';

/** The project whose product is application-gated by the owner's standing ruling (2026-10-28). */
export const APPLICATION_GATED_PROJECT = 'scripture-armor';

const checkStore = (store) => {
  if (!store || typeof store.ledger !== 'function' || !store.dir) throw new Error('the market needs an office store');
};

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const cleanCurrency = (v) => (clean(v) ? clean(v).toLowerCase() : null);

const offersFile = (root) => join(root, 'offers.json');

const writeJsonAtomic = (path, value) => {
  mkdirSync(join(path, '..'), { recursive: true });
  const tmp = `${path}.${randomBytes(6).toString('base64url')}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(tmp, path);
};

/** The market ledger: the marketplace root's own append-only record, in its house shape. */
const marketLedger = (root, event, now) => {
  const dirs = marketplaceDirs(root);
  mkdirSync(dirs.root, { recursive: true });
  appendFileSync(dirs.ledgerFile, `${JSON.stringify({ at: now(), ...event })}\n`);
};

/** The office ledger as events, oldest first (read-only). */
const readLedger = (store) => {
  try {
    return readFileSync(join(store.dir, 'office-ledger.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};

/** Read the offers index. A missing file is an empty floor — nothing has been listed yet. */
export function loadOffers(root) {
  try {
    const parsed = JSON.parse(readFileSync(offersFile(root), 'utf8'));
    return { schema: MARKET_SCHEMA, offers: Array.isArray(parsed.offers) ? parsed.offers : [] };
  } catch {
    return { schema: MARKET_SCHEMA, offers: [] };
  }
}

const saveOffers = (root, offers) => writeJsonAtomic(offersFile(root), offers);

/** One offer by id, or null. */
export function getOffer(root, id) {
  return loadOffers(root).offers.find((o) => o.id === String(id ?? '')) ?? null;
}

/**
 * The reserved class a registry record carries, or null: the record's own `reservedClass` when it
 * declares one, else the application-gated project's class. Scripture Armor's gate is the owner's
 * personal application — the proposal class that carries a monetization decision to his word is
 * 'money-offer' (Addendum 1), with the gate named in the evidence.
 */
export function reservedClassOf(row) {
  if (!row) return null;
  if (row.reservedClass && PROPOSAL_CLASSES.includes(row.reservedClass)) return row.reservedClass;
  if (row.project === APPLICATION_GATED_PROJECT) return 'money-offer';
  return null;
}

const checkDesk = (desk) => {
  const seat = getSeat(desk);
  if (!seat) throw new Error(`unknown owning desk (seat): ${desk}`);
  if (seat.kind === 'authority') throw new Error('the authority seat owns no market offers — it governs the floor, it does not sell on it');
  return seat;
};

/**
 * List a registry record as a market offer. Returns { routed: 'floor', offer } — or, for a
 * reserved-class record, { routed: 'reserved-gate', proposal } and NO offer exists. An unpriced
 * record cannot list (pricing is the owner's word; the floor invents none), a sold record cannot
 * list, and a record with an open offer cannot list twice — one record, one floor presence.
 */
export function listOffer(store, { item, desk, currency = 'usd', root = null, now } = {}) {
  checkStore(store);
  const marketRoot = root ?? defaultMarketRoot(store);
  const clock = now ?? store.now ?? Date.now;
  checkDesk(desk);
  const row = getItem(marketRoot, item);
  if (!row) throw new Error(`unknown item: ${item}`);

  const reservedClass = reservedClassOf(row);
  if (reservedClass) {
    const proposal = recordProposal(store, {
      seat: desk, reservedClass,
      summary: `Market listing refused the floor: ${row.title} is reserved-class (${reservedClass}) — it routes to the owner's word, never the market floor`,
      evidence: {
        kind: 'reserved-item', item: row.id, project: row.project ?? null, reservedClass,
        gate: row.project === APPLICATION_GATED_PROJECT ? 'application-gated product — the owner sells it personally, by application' : 'the record declares its reserved class',
      },
      stage: 'market-listing',
    });
    return { routed: 'reserved-gate', proposal };
  }

  if (row.status === 'sold') throw new Error(`item ${item} is sold — a sold record lists nothing`);
  if (row.price == null) throw new Error(`item ${item} carries no price — pricing is the owner's word, and an unpriced record cannot list`);
  const cur = cleanCurrency(currency);
  if (!cur) throw new Error('an offer names its value form (currency)');

  const offers = loadOffers(marketRoot);
  if (offers.offers.some((o) => o.source === 'registry' && o.item === row.id && (o.status === 'open' || o.status === 'order-open'))) {
    throw new Error(`item ${item} already stands on the floor — one record, one floor presence`);
  }
  const offer = {
    id: `offer-${randomBytes(9).toString('base64url')}`,
    source: 'registry', item: row.id, ref: null,
    desk, currency: cur, price: null, // a registry offer's price is the RECORD's price — read live in offerView, never copied here
    status: 'open', listedAt: clock(), openOrder: null, settlement: null,
  };
  offers.offers.push(offer);
  saveOffers(marketRoot, offers);
  marketLedger(marketRoot, { type: 'offer-listed', offer: offer.id, item: row.id, desk }, clock);
  return { routed: 'floor', offer };
}

/**
 * List an external package (the tool scout's listing records) as a market offer. The offer points
 * at the package by reference; the package record stays the scout's. The scout's prices are
 * owner-set and null until he prices them, so the owning desk names the market terms (price) at
 * listing — the terms are the floor's data, the package is not copied.
 */
export function listPackageOffer(store, { ref, desk, price, currency = 'usd', source = 'scout-package', root = null, now } = {}) {
  checkStore(store);
  const marketRoot = root ?? defaultMarketRoot(store);
  const clock = now ?? store.now ?? Date.now;
  checkDesk(desk);
  if (!clean(ref)) throw new Error('a package offer names the package it points at (ref)');
  if (typeof price !== 'number' || !Number.isFinite(price) || price <= 0) {
    throw new Error('a package offer names its price at listing — the source record is unpriced until the owner prices it, and the floor invents none');
  }
  const cur = cleanCurrency(currency);
  if (!cur) throw new Error('an offer names its value form (currency)');
  const offers = loadOffers(marketRoot);
  if (offers.offers.some((o) => o.source === source && o.ref === ref && (o.status === 'open' || o.status === 'order-open'))) {
    throw new Error(`package ${ref} already stands on the floor — one record, one floor presence`);
  }
  const offer = {
    id: `offer-${randomBytes(9).toString('base64url')}`,
    source, item: null, ref,
    desk, currency: cur, price,
    status: 'open', listedAt: clock(), openOrder: null, settlement: null,
  };
  offers.offers.push(offer);
  saveOffers(marketRoot, offers);
  marketLedger(marketRoot, { type: 'offer-listed', offer: offer.id, ref, desk }, clock);
  return { routed: 'floor', offer };
}

/**
 * The offer as a buyer sees it: registry offers resolve title + price from the ONE registry row at
 * read time (proof the offer holds no copy — reprice the record and the floor shows the new
 * price); package offers resolve from the scout record the caller hands in, when it does.
 */
export function offerView(root, offer, { packageRecord = null } = {}) {
  if (!offer) return null;
  if (offer.source === 'registry') {
    const row = getItem(root, offer.item);
    if (!row) return { ...offer, title: null, price: null, recordState: 'record-missing' };
    return { ...offer, title: row.title, price: row.price, recordState: row.status };
  }
  return { ...offer, title: packageRecord?.title ?? packageRecord?.name ?? null, price: offer.price, recordState: packageRecord ? 'external-record' : 'external-unresolved' };
}

/**
 * A buyer's order: lands as a proposal to the owning desk — class 'money-offer', the order's
 * terms (offer, item/ref, price, value form, buyer) as evidence — and the offer moves to
 * 'order-open' naming the proposal. Nothing is sold by this act; the proposal is the order.
 */
export function placeOrder(store, { offer: offerId, buyer, root = null, now } = {}) {
  checkStore(store);
  const marketRoot = root ?? defaultMarketRoot(store);
  const clock = now ?? store.now ?? Date.now;
  if (!clean(buyer)) throw new Error('an order names its buyer — the counterpart rides the record');
  const offers = loadOffers(marketRoot);
  const offer = offers.offers.find((o) => o.id === String(offerId ?? ''));
  if (!offer) throw new Error(`unknown offer: ${offerId}`);
  if (offer.status !== 'open') throw new Error(`offer ${offer.id} is ${offer.status}, not open — an order lands on an open offer`);
  const view = offerView(marketRoot, offer);
  if (view.price == null) throw new Error(`offer ${offer.id} resolves to no price — the record was repriced to nothing, and the floor sells nothing unpriced`);

  const proposal = recordProposal(store, {
    seat: offer.desk, reservedClass: 'money-offer',
    summary: `Market order: ${buyer} buys ${view.title ?? view.ref ?? view.item} for ${view.price} ${offer.currency} (offer ${offer.id}, desk ${offer.desk})`,
    evidence: {
      kind: 'market-order', offer: offer.id, source: offer.source,
      item: offer.item, ref: offer.ref, price: view.price, currency: offer.currency, buyer,
    },
    stage: 'market-order',
  });
  offer.status = 'order-open';
  offer.openOrder = proposal;
  saveOffers(marketRoot, offers);
  marketLedger(marketRoot, { type: 'offer-ordered', offer: offer.id, proposal, buyer }, clock);
  return { offer, proposal };
}

/** The latest outcome recorded against a proposal, or null. */
const latestOutcome = (store, proposal) => {
  let found = null;
  for (const e of readLedger(store)) {
    if (e.type === 'proposal-outcome' && e.proposal === proposal) found = e;
  }
  return found;
};

/**
 * Settle a consented order. The gates, in order: the offer stands order-open; the order's
 * proposal carries a 'consented' outcome on the office ledger (the owner's word — without it,
 * nothing settles, and a denial settles nothing forever); the registry record is still unsold
 * (the close itself refuses a second sale). Then the ONE money path: the buyer's payment is
 * received at the teller and swept to a doctrine destination in the same act, and the registry
 * close records the sale. Ledger events land on both sides — the proposal's outcome and the
 * teller's pair on the office ledger, the sale on the market ledger.
 */
export function settleOrder(store, { offer: offerId, receipt, destination = 'owner-personal', root = null, now } = {}) {
  checkStore(store);
  const marketRoot = root ?? defaultMarketRoot(store);
  const clock = now ?? store.now ?? Date.now;
  if (!clean(receipt)) throw new Error('a settlement carries the payment receipt reference');
  if (!TELLER_DESTINATIONS.includes(destination)) {
    throw new Error(`settlement destination must be one of the doctrine destinations (${TELLER_DESTINATIONS.join(', ')})`);
  }
  const offers = loadOffers(marketRoot);
  const offer = offers.offers.find((o) => o.id === String(offerId ?? ''));
  if (!offer) throw new Error(`unknown offer: ${offerId}`);
  if (offer.status !== 'order-open') throw new Error(`offer ${offer.id} is ${offer.status}, not order-open — only an open order settles`);

  const outcome = latestOutcome(store, offer.openOrder);
  if (!outcome) throw new Error(`order ${offer.openOrder} has no outcome on record — nothing settles without the owner's word`);
  if (outcome.outcome !== 'consented') throw new Error(`order ${offer.openOrder} stands ${outcome.outcome}, not consented — nothing settles`);

  const orderEvent = readLedger(store).find((e) => e.type === 'proposal' && e.proposal === offer.openOrder);
  const terms = orderEvent?.evidence ?? {};
  const price = terms.price;
  const buyer = terms.buyer;
  if (typeof price !== 'number' || !(price > 0) || !buyer) throw new Error(`order ${offer.openOrder} carries no settleable terms on its proposal`);

  // The registry close first among the writes that can refuse: if the record sold elsewhere, the
  // settlement stops BEFORE any value moves — the buyer is never charged for a sold item.
  let close = null;
  if (offer.source === 'registry') {
    close = recordMarketSale(marketRoot, offer.item, { buyer, payment: receipt, price, offer: offer.id }, { now: clock });
  }
  // The one money path: in at the teller, swept to the doctrine destination, same act.
  const movement = recordReceipt(store, {
    amount: price, currency: offer.currency, from: buyer, receipt,
    note: `market settlement for offer ${offer.id}`,
  });
  const swept = sweepMovement(store, { movement, destination, receipt, note: `market settlement for offer ${offer.id}` });

  offer.status = 'settled';
  offer.settlement = { movement, destination, price, currency: offer.currency, at: clock() };
  saveOffers(marketRoot, offers);
  marketLedger(marketRoot, { type: 'offer-settled', offer: offer.id, proposal: offer.openOrder, movement }, clock);
  return { offer, movement, swept, close };
}

/** Withdraw an open offer from the floor. A settled or order-open offer is not withdrawn here. */
export function withdrawOffer(store, { offer: offerId, root = null, now } = {}) {
  checkStore(store);
  const marketRoot = root ?? defaultMarketRoot(store);
  const clock = now ?? store.now ?? Date.now;
  const offers = loadOffers(marketRoot);
  const offer = offers.offers.find((o) => o.id === String(offerId ?? ''));
  if (!offer) throw new Error(`unknown offer: ${offerId}`);
  if (offer.status !== 'open') throw new Error(`offer ${offer.id} is ${offer.status}, not open — only an open offer withdraws`);
  offer.status = 'withdrawn';
  saveOffers(marketRoot, offers);
  marketLedger(marketRoot, { type: 'offer-withdrawn', offer: offer.id }, clock);
  return offer;
}
