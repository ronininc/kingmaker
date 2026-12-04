// test/teller.test.mjs — K Office Phase 5: the exchange and the teller (lib/teller.mjs). The
// invariants under test: the teller holds NO balance — money it records is in transit (named,
// timed) until it is swept to one of the two doctrine destinations, and its report reconciles
// received = in-transit + swept with parked exactly zero; every movement is an office-ledger
// event with counterpart and receipt, so the audit-chain fold-in covers the teller whole; the
// exchange converts only at RECORDED rates — a rate with no source is refused at recording, a
// conversion with no rate record refuses, and the math is the recorded rate's, in the open.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { foldLedger, verifyChain } from '../lib/audit-chain.mjs';
import { openOfficeStore } from '../lib/k-office.mjs';
import {
  TELLER_DESTINATIONS, convertMovement, currentRate, quoteConversion, recordRate, recordReceipt,
  sweepMovement, tellerMovements, tellerReport,
} from '../lib/teller.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));

/** A store on a stepping clock: every ledger event lands 1s after the last, deterministically. */
const setup = () => {
  let t = Date.UTC(2026, 9, 29, 12, 0, 0);
  const now = () => (t += 1000);
  const dir = tmp('k-office-teller-');
  return { store: openOfficeStore(dir, { now }), dir, now };
};

const ledgerOf = (dir) => readFileSync(join(dir, 'office-ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

test('teller in → out reconciles: in transit is named and timed, parked is zero throughout', () => {
  const { store } = setup();
  const movement = recordReceipt(store, { amount: 200, currency: 'usd', from: 'seat-sale order #41', receipt: 'pay-ref-1' });

  // Mid-flight: the movement stands in transit — named, with its counterpart, amount, and age.
  let report = tellerReport(store);
  assert.equal(report.parked, 0);
  assert.equal(report.reconciled, true);
  assert.equal(report.inTransit.length, 1);
  assert.equal(report.inTransit[0].movement, movement);
  assert.equal(report.inTransit[0].amount, 200);
  assert.equal(report.inTransit[0].currency, 'usd');
  assert.equal(report.inTransit[0].from, 'seat-sale order #41');
  assert.ok(report.inTransit[0].ageMs > 0, 'in transit is timed — the report ages it against the clock');
  assert.equal(report.totals.received.usd, 200);
  assert.equal(report.totals.inTransit.usd, 200);

  // Swept to a doctrine destination: the books close, nothing stands anywhere.
  const swept = sweepMovement(store, { movement, destination: 'owner-personal', receipt: 'bank-ref-9' });
  assert.equal(swept.amount, 200);
  report = tellerReport(store);
  assert.equal(report.inTransit.length, 0);
  assert.equal(report.swept.length, 1);
  assert.equal(report.swept[0].swept.destination, 'owner-personal');
  assert.equal(report.totals.swept.usd, 200);
  assert.equal(report.parked, 0);
  assert.equal(report.reconciled, true);

  // The sweep is a 'payout' event — the class the daily money call's roll-up counts.
  const payouts = ledgerOf(store.dir).filter((e) => e.type === 'payout');
  assert.equal(payouts.length, 1);
  assert.equal(payouts[0].movement, movement);
  assert.equal(payouts[0].destination, 'owner-personal');
});

test('the teller refuses what the doctrine refuses: third destinations, double sweeps, rumors', () => {
  const { store } = setup();
  const movement = recordReceipt(store, { amount: 50, currency: 'usd', from: 'buyer', receipt: 'r-1' });

  assert.throws(() => sweepMovement(store, { movement, destination: 'some-platform', receipt: 'x' }), /doctrine destinations/);
  assert.throws(() => sweepMovement(store, { movement: 'mov-nope', destination: 'owner-personal', receipt: 'x' }), /unknown movement/);
  sweepMovement(store, { movement, destination: 'kingmaker-exchange', receipt: 'xch-1' });
  assert.throws(() => sweepMovement(store, { movement, destination: 'owner-personal', receipt: 'x' }), /already swept/);
  assert.throws(() => recordReceipt(store, { amount: 10, currency: 'usd', from: 'buyer' }), /receipt/);
  assert.throws(() => recordReceipt(store, { amount: -5, currency: 'usd', from: 'buyer', receipt: 'r' }), /positive amount/);
  assert.deepEqual([...TELLER_DESTINATIONS], ['owner-personal', 'kingmaker-exchange']);
});

test('the exchange converts at recorded rates only — source required, hand math exact', () => {
  const { store } = setup();

  // No rate record: the conversion and the quote both refuse — no price is invented.
  const movement = recordReceipt(store, { amount: 100, currency: 'kbucks', from: 'exchange buyer', receipt: 'kb-1' });
  assert.throws(() => convertMovement(store, { movement, to: 'usd' }), /no recorded rate/);
  assert.throws(() => quoteConversion(store, { amount: 100, from: 'kbucks', to: 'usd' }), /no recorded rate/);
  // The inverse is not derived either: a usd→kbucks record would not source kbucks→usd.
  assert.equal(currentRate(store, 'kbucks', 'usd'), null);

  // A rate with no source refuses to be recorded at all.
  assert.throws(() => recordRate(store, { from: 'kbucks', to: 'usd', rate: 0.5 }), /source/);

  recordRate(store, { from: 'kbucks', to: 'usd', rate: 0.5, source: 'owner ruling 2026-10-28 (fixture rate)' });
  const quote = quoteConversion(store, { amount: 100, from: 'kbucks', to: 'usd' });
  assert.equal(quote.rate, 0.5);
  assert.equal(quote.amountOut, 50); // hand math: 100 × 0.5
  assert.match(quote.source, /owner ruling/);

  const converted = convertMovement(store, { movement, to: 'usd', receipt: 'xch-2' });
  assert.equal(converted.amountIn, 100);
  assert.equal(converted.amountOut, 50);
  const after = tellerMovements(store).find((m) => m.movement === movement);
  assert.equal(after.currency, 'usd');
  assert.equal(after.amount, 50);
  assert.equal(after.conversions.length, 1);
  assert.equal(after.conversions[0].source, 'owner ruling 2026-10-28 (fixture rate)');

  // The converted movement sweeps in its new form, and the thread still reconciles.
  sweepMovement(store, { movement, destination: 'kingmaker-exchange', receipt: 'xch-3' });
  const report = tellerReport(store);
  assert.equal(report.parked, 0);
  assert.equal(report.totals.received.kbucks, 100);
  assert.equal(report.totals.swept.usd, 50);
});

test('every teller movement folds into the audit chain — verify passes over the whole ledger', () => {
  const { store } = setup();
  const a = recordReceipt(store, { amount: 75, currency: 'usd', from: 'seat-sale', receipt: 'a-1' });
  recordRate(store, { from: 'kbucks', to: 'usd', rate: 2, source: 'fixture desk record' });
  const b = recordReceipt(store, { amount: 10, currency: 'kbucks', from: 'exchange buyer', receipt: 'b-1' });
  convertMovement(store, { movement: b, to: 'usd', receipt: 'b-2' });
  sweepMovement(store, { movement: a, destination: 'owner-personal', receipt: 'a-2' });
  sweepMovement(store, { movement: b, destination: 'kingmaker-exchange', receipt: 'b-3' });

  const folded = foldLedger(store);
  assert.equal(folded.folded, folded.ledgerEvents);
  assert.ok(folded.ledgerEvents >= 6, 'receipts, the rate, the conversion, and both sweeps are all on the one ledger');
  const verdict = verifyChain(store);
  assert.equal(verdict.ok, true);
  assert.equal(verdict.complete, true);
});
