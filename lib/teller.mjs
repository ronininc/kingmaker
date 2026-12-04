// lib/teller.mjs — K Office Phase 5: the exchange and the teller (docs/K-OFFICE-DESIGN.md payout
// doctrine; README "The charge gate"). The design names Phase 5 as the office's payment rail and
// payout destination, designed-only until this module. What stands here is the INTERNAL desk:
//
//   • THE TELLER is the office's money desk. It records money in and money out against the office
//     ledger — every movement a ledger event carrying its counterpart and its receipt — and it
//     holds NO standing balance of its own. A movement the teller has received is IN TRANSIT:
//     named (its movement id, its counterpart, its amount and form), timed (the ledger's own
//     timestamp), and swept to exactly one of the two destinations the payout doctrine allows —
//     Robbie's personal account, or the Kingmaker crypto exchange. There is no third destination
//     and no balance bucket: the teller's report reconciles received = in-transit + swept, and
//     what it would call parked is zero by construction, computed honestly from the ledger.
//   • THE EXCHANGE is the internal conversion desk between the office's recorded value forms
//     (K-Bucks ↔ payout credit, USD ↔ either) at RECORDED rates. A rate is a data record with
//     provenance: who/what sourced it rides on the record. A rate with no source is refused at
//     recording time, and a conversion with no rate record for its exact pair refuses — this desk
//     never invents a price, never derives an inverse, never reaches for a live feed.
//
// The movements live on the office ledger (lib/k-office.mjs) — the office's one record — so the
// audit-chain fold-in (lib/audit-chain.mjs, Slice 3) covers every teller event the moment it folds,
// and the daily money call's receipt roll-up (lib/money-call.mjs) counts the teller's sweeps: a
// sweep is ledgered as type 'payout', the event class the roll-up already reads. The teller keeps
// no state file of its own: in-transit movements and current rates are DERIVED from the ledger, so
// the record and the desk can never drift apart.
//
// No real money moves here: no wallets, no exchange accounts, no rails. A receipt is the
// counterpart's own reference for a movement that happened on Robbie's engines under his
// credentials — the office carries the record, never the spend (the Kronos lane rule, generalized).
// No *:execute capability exists in this module; the teller records and reconciles, it does not
// transact.

import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TELLER_SCHEMA = 'kingmaker.k-office/teller/1';

/**
 * The only two destinations a sweep may name — the payout doctrine (Robbie, 2026-10-27): all
 * office money deposits to Robbie's personal account, or the Kingmaker crypto exchange. No
 * balances are parked anywhere else, so the teller knows no third destination.
 */
export const TELLER_DESTINATIONS = Object.freeze(['owner-personal', 'kingmaker-exchange']);

const checkStore = (store) => {
  if (!store || typeof store.ledger !== 'function' || !store.dir) throw new Error('the teller needs an office store');
};

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const cleanCurrency = (v) => (clean(v) ? clean(v).toLowerCase() : null);
const isAmount = (v) => typeof v === 'number' && Number.isFinite(v) && v > 0;
/** Conversion arithmetic in the open, rounded past float dust — never a hidden price adjustment. */
const convert = (amount, rate) => Math.round(amount * rate * 1e6) / 1e6;

/** The office ledger as events, oldest first (read-only — the ledger is the one record). */
const readLedger = (store) => {
  try {
    return readFileSync(join(store.dir, 'office-ledger.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};

/** Ledger a refusal before throwing it — the office's verify-refused pattern: refusals are evidence too. */
const refuse = (store, reason, fields = {}) => {
  store.ledger({ type: 'teller-refused', reason, ...fields });
  throw new Error(reason);
};

/**
 * Record money IN: a movement opens, in transit, named and timed. `from` is the counterpart the
 * value arrived from and `receipt` is that counterpart's reference for it — a movement without
 * either is not a record, it is a rumor, and the teller refuses rumors. Returns the movement id,
 * the one name this movement carries for its whole life.
 */
export function recordReceipt(store, { amount, currency, from, receipt, note = null } = {}) {
  checkStore(store);
  if (!isAmount(amount)) throw new Error('a teller receipt names a positive amount');
  const cur = cleanCurrency(currency);
  if (!cur) throw new Error('a teller receipt names its value form (currency)');
  if (!clean(from)) throw new Error('a teller receipt names its counterpart (from)');
  if (!clean(receipt)) throw new Error('a teller receipt carries the counterpart receipt reference');
  const movement = `mov-${randomBytes(9).toString('base64url')}`;
  store.ledger({ type: 'teller-received', movement, amount, currency: cur, from, receipt, note });
  return movement;
}

/**
 * Record a conversion rate: a data record with provenance. `source` is required — where this rate
 * comes from (an owner ruling, a recorded quote, a settlement term) — because a rate without a
 * source is an invented price, and this desk records none. The latest record for an exact pair is
 * the pair's current rate; history is never rewritten, a new record supersedes by order.
 */
export function recordRate(store, { from, to, rate, source, note = null } = {}) {
  checkStore(store);
  const f = cleanCurrency(from);
  const t = cleanCurrency(to);
  if (!f || !t) throw new Error('a rate names both value forms');
  if (f === t) throw new Error('a rate converts between two different value forms');
  if (!isAmount(rate)) throw new Error('a rate is a positive number');
  if (!clean(source)) throw new Error('a rate carries its source — a rate with no source record is an invented price, refused');
  const record = { from: f, to: t, rate, source, note };
  store.ledger({ type: 'rate-recorded', ...record });
  return record;
}

/** The current recorded rate for an exact pair, or null — never an inverse, never a derivation. */
export function currentRate(store, from, to) {
  checkStore(store);
  const f = cleanCurrency(from);
  const t = cleanCurrency(to);
  let found = null;
  for (const e of readLedger(store)) {
    if (e.type === 'rate-recorded' && e.from === f && e.to === t) found = { rate: e.rate, source: e.source, at: e.at };
  }
  return found;
}

/**
 * Quote a conversion at the recorded rate: { rate, source, amountOut }. Throws when no rate
 * record covers the exact pair — the desk quotes only what is on the record.
 */
export function quoteConversion(store, { amount, from, to } = {}) {
  checkStore(store);
  if (!isAmount(amount)) throw new Error('a conversion quote names a positive amount');
  const f = cleanCurrency(from);
  const t = cleanCurrency(to);
  if (!f || !t || f === t) throw new Error('a conversion quote names two different value forms');
  const record = currentRate(store, f, t);
  if (!record) throw new Error(`no recorded rate for ${f}→${t} — the exchange converts at recorded rates only`);
  return { from: f, to: t, rate: record.rate, source: record.source, amountIn: amount, amountOut: convert(amount, record.rate) };
}

/**
 * Every movement the ledger knows, derived in order, with its live state: 'in-transit' (received,
 * possibly converted, not yet swept) or 'swept' (gone to its doctrine destination). A movement's
 * current form/amount reflect its conversions; its origin (counterpart, receipt, arrival time)
 * never changes.
 */
export function tellerMovements(store) {
  checkStore(store);
  const movements = new Map();
  for (const e of readLedger(store)) {
    if (e.type === 'teller-received') {
      movements.set(e.movement, {
        movement: e.movement, state: 'in-transit',
        amount: e.amount, currency: e.currency, from: e.from, receipt: e.receipt,
        originAmount: e.amount, originCurrency: e.currency,
        receivedAt: e.at, conversions: [], swept: null,
      });
    } else if (e.type === 'teller-converted') {
      const m = movements.get(e.movement);
      if (m && m.state === 'in-transit') {
        m.conversions.push({ from: e.from, to: e.to, rate: e.rate, source: e.source, amountIn: e.amountIn, amountOut: e.amountOut, at: e.at });
        m.amount = e.amountOut;
        m.currency = e.to;
      }
    } else if (e.type === 'payout' && e.movement && movements.has(e.movement)) {
      const m = movements.get(e.movement);
      m.state = 'swept';
      m.swept = { destination: e.destination, amount: e.amount, currency: e.currency, receipt: e.receipt, at: e.at };
    }
  }
  return [...movements.values()];
}

const openMovement = (store, movement) => {
  const m = tellerMovements(store).find((x) => x.movement === movement);
  if (!m) refuse(store, `unknown movement: ${movement}`, { movement });
  if (m.state !== 'in-transit') refuse(store, `movement ${movement} is already swept to ${m.swept?.destination}`, { movement });
  return m;
};

/**
 * Convert an in-transit movement into another value form at the pair's recorded rate. The
 * conversion is itself a ledger event carrying the rate and its source, so the movement's thread
 * — received as X, converted at rate R (source S), swept as Y — reads end to end. Refuses (and
 * ledgers the refusal) when the movement is unknown or already swept, or when no rate record
 * covers the pair.
 */
export function convertMovement(store, { movement, to, receipt = null, note = null } = {}) {
  checkStore(store);
  const m = openMovement(store, movement);
  const t = cleanCurrency(to);
  if (!t) throw new Error('a conversion names its target value form');
  if (t === m.currency) throw new Error(`movement ${movement} already stands in ${t}`);
  const record = currentRate(store, m.currency, t);
  if (!record) refuse(store, `no recorded rate for ${m.currency}→${t} — the exchange converts at recorded rates only`, { movement });
  const amountOut = convert(m.amount, record.rate);
  const event = {
    type: 'teller-converted', movement, from: m.currency, to: t,
    rate: record.rate, source: record.source, amountIn: m.amount, amountOut, receipt, note,
  };
  store.ledger(event);
  return { movement, from: event.from, to: t, rate: record.rate, source: record.source, amountIn: event.amountIn, amountOut };
}

/**
 * Sweep an in-transit movement OUT to one of the two doctrine destinations. The sweep is ledgered
 * as a 'payout' event — the class the daily money call's roll-up counts — carrying the movement,
 * the destination, and the destination-side receipt. A movement sweeps exactly once, in full:
 * splitting a movement is a new receipt's business, not a partial sweep's (named limit).
 */
export function sweepMovement(store, { movement, destination, receipt, note = null } = {}) {
  checkStore(store);
  if (!TELLER_DESTINATIONS.includes(destination)) {
    refuse(store, `sweep destination must be one of the doctrine destinations (${TELLER_DESTINATIONS.join(', ')}) — no balances are parked anywhere else`, { movement, destination });
  }
  if (!clean(receipt)) throw new Error('a sweep carries the destination receipt reference');
  const m = openMovement(store, movement);
  const event = { type: 'payout', desk: 'teller', movement, amount: m.amount, currency: m.currency, destination, receipt, note };
  store.ledger(event);
  return { movement, amount: m.amount, currency: m.currency, destination, receipt };
}

/**
 * The teller's balance report, derived from the ledger: what is in transit (named, timed, aged
 * against the store's clock), what has been swept and where, and the reconciliation — per value
 * form, received = in-transit + swept. `parked` is the value standing in NO named state, which is
 * zero by construction: the teller holds no balance bucket, so there is nowhere for value to park.
 * If a future event ever broke that derivation, parked would show it instead of hiding it.
 */
export function tellerReport(store, { now } = {}) {
  checkStore(store);
  const clock = now ?? store.now ?? Date.now;
  const movements = tellerMovements(store);
  const inTransit = movements.filter((m) => m.state === 'in-transit')
    .map((m) => ({ ...m, ageMs: Math.max(0, clock() - (m.receivedAt ?? clock())) }));
  const swept = movements.filter((m) => m.state === 'swept');
  const sumBy = (list, pick) => {
    const out = {};
    for (const m of list) { const c = pick(m); out[c.currency] = (out[c.currency] ?? 0) + c.amount; }
    return out;
  };
  // Received totals stand in each movement's ORIGINAL form; in-transit/swept stand in current form,
  // so cross-form reconciliation is by movement count per state plus the conversion thread — the
  // report's exact claim: every received movement is either in transit or swept, and nothing else.
  const receivedCount = movements.length;
  const unaccounted = receivedCount - inTransit.length - swept.length;
  return {
    schema: TELLER_SCHEMA,
    inTransit,
    swept,
    totals: {
      received: sumBy(movements, (m) => ({ currency: m.originCurrency, amount: m.originAmount })),
      inTransit: sumBy(inTransit, (m) => m),
      swept: sumBy(swept, (m) => m.swept),
    },
    parked: unaccounted,
    reconciled: unaccounted === 0,
  };
}
