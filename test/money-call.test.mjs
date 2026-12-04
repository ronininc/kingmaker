// test/money-call.test.mjs — the daily money call (lib/money-call.mjs): autonomy spec Addenda 1–2,
// program item 20. The invariants under test: a fixture day with one item of each kind (money offer,
// funnel-return applicant waiting in the office inbox shape, marketplace buy-batch) assembles ONE
// record carrying all of them plus a receipt roll-up whose numbers match the fixture ledger;
// re-running the assembly returns the same record with no duplicated items; the re-call poller
// re-presents a deferred record when its +3h re-call comes due (injected clock) and stops once the
// item is answered through any door; and a marketplace sale event creates its buy record the same
// minute through the sale flow's office hook, which the daily batch then does not double-carry.
// The transport is a local fake in every test — no real call is placed, ever.
import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import test from 'node:test';
import { openOfficeStore } from '../lib/k-office.mjs';
import { createRunner, enqueueJob, recordProposal, recordProposalOutcome } from '../lib/runner.mjs';
import { CALL_RECALL_MS, getCallRecord, loadCallRecords, recordMoneyProposal } from '../lib/call-bridge.mjs';
import { CALL_PRESENT_CAPABILITY, createCallClient } from '../lib/call-client.mjs';
import { registerItem, recordSale, syndicateItem } from '../lib/marketplace.mjs';
import {
  assembleDailyMoneyCall, createRecallPoller, dailyRollup, ingestFunnelInbox, makeRecallHandlers,
  pollDueCalls, recordBuyBatchProposal, saleHookFromOfficeConfig, RECALL_JOB_KIND,
} from '../lib/money-call.mjs';

const tmp = (prefix) => mkdtempSync(join(tmpdir(), prefix));
const ledgerOf = (dir) => readFileSync(join(dir, 'office-ledger.jsonl'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));

const T0 = Date.UTC(2026, 9, 28, 15, 0, 0); // 2026-10-28 15:00 UTC
const DAY = '2026-10-28';
const ENDPOINT = 'https://crm.invalid/api/seeker/call-transport';

const setup = () => {
  const dir = tmp('k-office-money-call-');
  let t = T0;
  const now = () => t;
  const store = openOfficeStore(dir, { now });
  const marketRoot = join(dir, 'marketplace');
  const callToken = store.mint({ seatId: 'crm-desk', capabilities: [CALL_PRESENT_CAPABILITY], mintedBy: 'kingmaker' });
  return { dir, store, marketRoot, callToken, now, advance: (ms) => { t += ms; }, at: () => t };
};

const clientWith = ({ store, callToken, now }, respond) => {
  const requests = [];
  const transport = async (req) => { requests.push(req); return respond(req); };
  const client = createCallClient({ store, token: callToken, endpoint: ENDPOINT, transport, now });
  return { client, requests };
};

/** A funnel-return job file in the office pipeline inbox, in return-intake's exact shape. */
const funnelJobInInbox = ({ dir }, { proposalId = 'prop-funnel-acme', subject = 'acme.example' } = {}) => {
  const inbox = join(dir, 'pipeline', 'inbox');
  mkdirSync(inbox, { recursive: true });
  const job = {
    schema: 'kingmaker.k-office/job/1',
    id: 'job-funnel-acme',
    seat: 'outreach-desk',
    capability: 'proposals:write',
    kind: 'funnel-return',
    params: {
      proposal: {
        type: 'proposal', proposal: proposalId, job: null, seat: 'outreach-desk', class: 'instruction',
        summary: `Funnel application — Acme Corp (${subject}) applied after receiving the consultation report. Robbie's call: take them on, or not.`,
        evidence: { dossier: '05-return/dossier.json' },
        stage: 'funnel-return',
        case: { scope: 'funnel-applicant', subject },
      },
    },
    state: 'queued',
    queuedAt: T0,
  };
  writeFileSync(join(inbox, 'job-funnel-acme.json'), `${JSON.stringify(job, null, 2)}\n`);
  return proposalId;
};

/** One sold item on the fixture day, through the registry's own sale path. */
const sellOne = ({ marketRoot, now }, { onSale = null } = {}) => {
  const item = registerItem(marketRoot, { id: 'item-hoodie', title: 'Kingmaker logo hoodie', price: 120 }, { now });
  syndicateItem(marketRoot, item.id, { doors: ['ebay', 'mercari'], now });
  return recordSale(marketRoot, item.id, { door: 'ebay', buyer: 'buyer-1', price: 120 }, { now, onSale });
};

test('daily assembly: one of each kind + the receipt roll-up, in one record; re-run returns it unchanged', async () => {
  const ctx = setup();
  const { dir, store, marketRoot } = ctx;

  // The day's earlier business, already resolved — the roll-up's raw material.
  const won = recordMoneyProposal(store, { seat: 'merchant-desk', summary: 'sell the embroidered cap run', evidence: {} });
  recordProposalOutcome(store, { proposal: won, outcome: 'consented' });
  const lost = recordMoneyProposal(store, { seat: 'build-desk', summary: 'list the resume template pack', evidence: {} });
  recordProposalOutcome(store, { proposal: lost, outcome: 'denied' });
  sellOne(ctx);

  // The day's open items: one of each kind the money call carries.
  const offer = recordMoneyProposal(store, { seat: 'merchant-desk', summary: 'package the leather jacket as a paid crafted listing', evidence: { sku: 'jacket' } });
  const funnelId = funnelJobInInbox(ctx);
  const buyBatch = recordBuyBatchProposal(store, {
    seat: 'merchant-desk', summary: 'buy 4 verified resale units for $900 — over the per-order envelope',
    evidence: { units: 4, total: 900 },
  });

  const record = assembleDailyMoneyCall(store, { now: ctx.now, marketRoot });
  assert.equal(record.kind, 'money-batch');
  assert.equal(record.day, DAY);
  assert.deepEqual(record.items.map((i) => i.proposal).sort(), [offer, funnelId, buyBatch].sort());
  assert.deepEqual(
    Object.fromEntries(record.items.map((i) => [i.proposal, i.class])),
    { [offer]: 'money-offer', [funnelId]: 'instruction', [buyBatch]: 'money-out' },
  );
  assert.deepEqual(
    (({ proposalsApproved, proposalsDenied, salesClosed, payouts }) => ({ proposalsApproved, proposalsDenied, salesClosed, payouts }))(record.rollup),
    { proposalsApproved: 1, proposalsDenied: 1, salesClosed: 1, payouts: 0 },
    'roll-up numbers match the fixture ledger',
  );
  assert.match(record.script, /today's money proposals: 3 items/);
  assert.match(record.script, /Receipts so far today: 1 approved, 1 denied, 1 sale closed, 0 payouts\./);

  // Idempotent: the same day assembles the same record, items never duplicated.
  const again = assembleDailyMoneyCall(store, { now: ctx.now, marketRoot });
  assert.equal(again.id, record.id);
  assert.equal(again.items.length, 3);
  assert.equal(loadCallRecords(dir).records.filter((r) => r.kind === 'money-batch' && r.day === DAY).length, 1);

  // The assembled record answers through the bridge's own relays, like any call.
  const { client } = clientWith(ctx, () => ({
    status: 200,
    json: {
      answers: [
        { proposal: offer, verdict: 'approve' },
        { proposal: funnelId, verdict: 'instruct', decision: 'take them on', note: 'his word' },
        { proposal: buyBatch, verdict: 'consent' },
      ],
    },
  }));
  const result = await client.present(record.id);
  assert.equal(result.state, 'answered');
  const outcomes = Object.fromEntries(ledgerOf(dir).filter((e) => e.type === 'proposal-outcome').map((e) => [e.proposal, e.outcome]));
  assert.equal(outcomes[offer], 'consented');
  assert.equal(outcomes[funnelId], 'instructed');
  assert.equal(outcomes[buyBatch], 'consented');
  assert.equal(getCallRecord(store, record.id).state, 'answered');
  assert.equal(assembleDailyMoneyCall(store, { now: ctx.now, marketRoot }).id, record.id, 'an answered day record is returned, never rebuilt');
});

test('daily assembly: an empty day places no call; phase B places no proposal call; funnel ingest is idempotent', () => {
  const ctx = setup();
  const { store } = ctx;
  assert.equal(assembleDailyMoneyCall(store, { now: ctx.now }), null);
  assert.equal(assembleDailyMoneyCall(store, { now: ctx.now, phase: 'B' }), null);

  const funnelId = funnelJobInInbox(ctx);
  assert.deepEqual(ingestFunnelInbox(store), [funnelId]);
  assert.deepEqual(ingestFunnelInbox(store), [], 'the same inbox file never ledgers twice');
  const record = assembleDailyMoneyCall(store, { now: ctx.now });
  assert.deepEqual(record.items.map((i) => i.proposal), [funnelId], 'a day with only an applicant still gets its call');
  assert.deepEqual(dailyRollup(store, { day: DAY }).auditChain.ledgerEvents > 0, true);
});

test('re-call poller: a deferred record re-presents at +3h and stops after an answer through any door', async () => {
  const ctx = setup();
  const { store, root } = { ...ctx, root: join(ctx.dir, 'pipeline') };
  // A reserved item parks and assembles (bridge machinery, reused as-is).
  const token = store.mint({ seatId: 'kronos-desk', mintedBy: 'kingmaker' });
  const runner = createRunner({
    store, token, root, now: ctx.now,
    handlers: { 'open-position': async () => ({ proposal: { reservedClass: 'money-out', summary: 'open the position Kronos flagged', evidence: {} } }) },
  });
  enqueueJob(root, { seat: 'kronos-desk', capability: 'proposals:write', kind: 'open-position', params: {} });
  const [parked] = await runner.tick();
  assert.equal(parked.outcome, 'parked');

  const { assembleReservedCall } = await import('../lib/call-bridge.mjs');
  const record = assembleReservedCall(store, { now: ctx.now });
  const proposal = record.items[0].proposal;

  let verdict = 'defer';
  let presents = 0;
  const { client } = clientWith(ctx, () => { presents += 1; return { status: 200, json: { answers: [{ proposal, verdict }] } }; });
  const first = await client.present(record.id);
  assert.equal(first.state, 'queued');
  assert.equal(getCallRecord(store, record.id).recallAt, T0 + CALL_RECALL_MS);

  const poller = createRecallPoller({ store, client, now: ctx.now });
  assert.deepEqual(await poller.tick(), [], 'not due yet — the poller leaves it alone');
  assert.equal(presents, 1);

  ctx.advance(CALL_RECALL_MS);
  const due = await poller.tick();
  assert.equal(due.length, 1);
  assert.equal(due[0].action, 'present');
  assert.equal(due[0].state, 'queued', 'deferred again on the call — re-queued for another +3h');
  assert.equal(getCallRecord(store, record.id).recallAt, T0 + 2 * CALL_RECALL_MS);
  assert.equal(presents, 2);

  // The answer arrives through another door (a callback), and the re-calls stop on their own.
  ctx.advance(CALL_RECALL_MS);
  client.deliverAnswers(record.id, [{ proposal, verdict: 'consent' }]);
  assert.equal(getCallRecord(store, record.id).state, 'answered');
  assert.deepEqual(await poller.tick(), [], 'answered records are never re-presented');
  assert.equal(presents, 2, 'no further presentation happened');
});

test('re-call poll as a runner job: the floor drives the timer under a call:present token', async () => {
  const ctx = setup();
  const { store } = ctx;
  const root = join(ctx.dir, 'pipeline');
  const offer = recordMoneyProposal(store, { seat: 'merchant-desk', summary: 'sell the signals digest', evidence: {} });
  const record = assembleDailyMoneyCall(store, { now: ctx.now });
  assert.ok(record, 'the daily record is queued and due immediately');

  const { client } = clientWith(ctx, () => ({ status: 200, json: { answers: [] } })); // nobody picks up
  const runner = createRunner({ store, token: ctx.callToken, root, now: ctx.now, handlers: makeRecallHandlers({ client, now: ctx.now }) });
  enqueueJob(root, { seat: 'crm-desk', capability: CALL_PRESENT_CAPABILITY, kind: RECALL_JOB_KIND, params: {} });
  const [outcome] = await runner.tick();
  assert.equal(outcome.outcome, 'done');
  const settled = getCallRecord(store, record.id);
  assert.equal(settled.state, 'queued');
  assert.equal(settled.recallAt, T0 + CALL_RECALL_MS, 'unanswered on the poll — re-queued +3h by the client path');
  void offer;
});

test('buy fast path: a sale event creates its buy record the same minute; the daily batch does not double-carry it', () => {
  const ctx = setup();
  const { dir, store, marketRoot } = ctx;
  mkdirSync(marketRoot, { recursive: true });
  writeFileSync(join(marketRoot, 'office-config.json'), `${JSON.stringify({ officeDir: dir, phase: 'B' }, null, 2)}\n`);
  const onSale = saleHookFromOfficeConfig(marketRoot, { now: ctx.now });
  assert.equal(typeof onSale, 'function');

  const { sale } = sellOne(ctx, { onSale });
  const buys = loadCallRecords(dir).records.filter((r) => r.kind === 'buy');
  assert.equal(buys.length, 1, 'one buy record, created by the sale itself');
  assert.equal(buys[0].createdAt, sale.soldAt, 'same minute as the sale — no waiting for the daily batch');
  assert.equal(buys[0].items[0].proposal, 'sale-item-hoodie');
  assert.equal(buys[0].suppressed, null, 'Phase B presents');
  assert.match(buys[0].items[0].summary, /Kingmaker logo hoodie sold on ebay for \$120/);

  // A re-fired event for the same sale returns the same record — no second call.
  onSale({ item: { id: 'item-hoodie', title: 'Kingmaker logo hoodie' }, sale });
  assert.equal(loadCallRecords(dir).records.filter((r) => r.kind === 'buy').length, 1);

  // The daily batch carries the day's offers — and not the buy, which its own record speaks for.
  const offer = recordMoneyProposal(store, { seat: 'merchant-desk', summary: 'package the leather jacket as a paid crafted listing', evidence: {} });
  const daily = assembleDailyMoneyCall(store, { now: ctx.now, marketRoot });
  assert.deepEqual(daily.items.map((i) => i.proposal), [offer], 'the sale is not double-carried');
  assert.equal(daily.rollup.salesClosed, 1, 'but the sale IS in the receipts');

  // No office config, no hook — sales record plain, nothing faked.
  const bare = tmp('k-office-market-bare-');
  assert.equal(saleHookFromOfficeConfig(join(bare, 'marketplace')), null);
});

test('buy fast path, Phase C: the record exists but is suppressed — receipts, not calls', () => {
  const ctx = setup();
  const { dir, marketRoot } = ctx;
  mkdirSync(marketRoot, { recursive: true });
  writeFileSync(join(marketRoot, 'office-config.json'), `${JSON.stringify({ officeDir: dir, phase: 'C' }, null, 2)}\n`);
  const onSale = saleHookFromOfficeConfig(marketRoot, { now: ctx.now });
  sellOne(ctx, { onSale });
  const [buy] = loadCallRecords(dir).records.filter((r) => r.kind === 'buy');
  assert.ok(buy, 'the sale still leaves its record');
  assert.match(buy.suppressed, /retire in phase C/);
});

test('pollDueCalls refuses a non-client, and the daily call refuses a non-store', async () => {
  const ctx = setup();
  const { store } = ctx;
  await assert.rejects(() => pollDueCalls(store, null), /needs a call client/);
  assert.throws(() => assembleDailyMoneyCall(null), /needs an office store/);
});
