// lib/money-call.mjs — K Office: the daily money call (docs/AUTONOMY-LOOP-SPEC.md Addendum 1 + 2;
// program item 20). What item 19's bridge left as named stubs, assembled into the office's daily
// rhythm:
//
//   • THE DAILY BATCH — one call record per day (the bridge's money-batch kind), carrying everything
//     the money call must say: the day's money-offer proposals (assembled through the bridge's own
//     money-batch, denial fingerprints and all), funnel-return applicant proposals still waiting
//     (ingested from the office pipeline inbox's funnel-return job files, and/or already ledgered
//     under the funnel-applicant case), marketplace buy-batch proposals (over-envelope buys filed
//     as money-out proposals marked evidence.kind 'buy-batch'), and a RECEIPT ROLL-UP of the day so
//     far — proposals approved/denied, sales closed, payouts — read from the office ledger, the
//     market ledger, and the audit chain's coverage, all read-only.
//   • THE RE-CALL POLLER — item 19's missing timer: due records (bridge dueCallRecords) are
//     re-presented through the call client; an unanswered presentation re-queues +3h by the
//     bridge/client's own machinery; a record answered through ANY door leaves the due set, so the
//     re-calls stop on their own. Ships as a poll function, a runner-shaped poller (tick/start/stop),
//     and a runner job handler, so whichever floor the office runs, the timer has a home.
//   • THE BUY-CALL FAST PATH — a marketplace sale does not wait for the daily batch: a sale event
//     creates its buy call record the same minute (bridge createBuyCall, phase-gated by config —
//     Phase B presents, Phase C creates it suppressed). The marketplace sale flow invokes it
//     through recordSale's onSale hook point, wired from the marketplace root's office-config.json
//     when that file is present. The daily batch never double-carries a buy: any proposal/order a
//     buy record already speaks for is excluded from assembly.
//
// One record per day is a hard rule here: re-running the day's assembly returns the day's record —
// extending it in place while it is still open, never duplicating an item, never minting a second
// record for the same day. (Known edge, stated plainly: items that arrive after the day's call has
// been ANSWERED stay pending on the ledger; they are not forced into a closed record, and this
// module does not open a second daily call to chase them.)
//
// Approvals on the daily record flow through the bridge's applyAnswers like any other call —
// money-offer 'approve' and buy-batch 'consent' land as 'consented' outcomes (standing authority
// executes downstream; the office carries the consent, never the spend), funnel applicants answer
// through the instruction relay, and denials are recorded so the bridge's fingerprints keep a denied
// offer out of every future batch. No money moves in this module; no *:execute exists here.

import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import {
  assembleMoneyBatch, createBuyCall, dueCallRecords, loadCallRecords, renderCallScript, saveCallRecord,
} from './call-bridge.mjs';
import { openOfficeStore } from './k-office.mjs';
import { defaultMarketRoot, marketplaceDirs } from './marketplace.mjs';
import { recordProposal } from './runner.mjs';
import { verifyChain } from './audit-chain.mjs';

/** The funnel case scope return-intake files applicant proposals under (littlebrother return wiring). */
export const FUNNEL_APPLICANT_SCOPE = 'funnel-applicant';

/** The evidence marker a marketplace over-envelope buy proposal carries. */
export const BUY_BATCH_KIND = 'buy-batch';

/** The runner job kind the re-call poll can ride as (see makeRecallHandlers). */
export const RECALL_JOB_KIND = 'call-recall-poll';

const RESOLVING_OUTCOMES = Object.freeze(['consented', 'denied', 'instructed']);
const OPTIONS_BY_CLASS = Object.freeze({
  'instruction': ['instruct', 'defer'],
  'money-out': ['consent', 'deny', 'defer'],
});

const checkStore = (store) => {
  if (!store || typeof store.ledger !== 'function' || !store.dir) throw new Error('the money call needs an office store');
};

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

/** The office ledger as events, oldest first (read-only — the ledger is the one record). */
const readLedger = (store) => {
  try {
    return readFileSync(join(store.dir, 'office-ledger.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};

/** The market ledger as events, oldest first (read-only). */
const readMarketLedger = (root) => {
  try {
    return readFileSync(marketplaceDirs(root).ledgerFile, 'utf8')
      .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};

/**
 * Pending proposals matching `pick`: ledgered, unresolved, and not already an item of an open call
 * or of any buy record (a buy speaks for its order itself — the daily batch never double-carries).
 */
const pendingWhere = (store, pick) => {
  const events = readLedger(store);
  const proposals = new Map();
  const outcomes = new Map();
  for (const e of events) {
    if (e.type === 'proposal') proposals.set(e.proposal, e);
    if (e.type === 'proposal-outcome') outcomes.set(e.proposal, e);
  }
  const records = loadCallRecords(store.dir).records;
  const taken = new Set();
  for (const r of records) {
    if (r.state === 'queued' || r.state === 'presented') for (const i of r.items) taken.add(i.proposal);
    if (r.kind === 'buy') for (const i of r.items) taken.add(i.proposal);
  }
  const out = [];
  for (const p of proposals.values()) {
    if (taken.has(p.proposal)) continue;
    const outcome = outcomes.get(p.proposal);
    if (outcome && RESOLVING_OUTCOMES.includes(outcome.outcome)) continue;
    if (pick(p)) out.push(p);
  }
  return out;
};

const itemFromProposal = (p) => ({
  proposal: p.proposal,
  class: p.class,
  summary: p.summary,
  options: [...(OPTIONS_BY_CLASS[p.class] ?? ['consent', 'deny', 'defer'])],
  answer: null,
  deferred: null,
});

/**
 * Ingest funnel-return proposals waiting in the office pipeline inbox: job files of kind
 * 'funnel-return' carry a complete proposal record in the office's own field shape (the funnel's
 * return wiring writes them; the host pickup is that stage's move). Each one not yet on the ledger
 * is ledgered under its OWN proposal id — the file's record is the proposal, this is its arrival.
 * Returns the proposal ids ingested by this pass. Read-only toward the inbox: files are not moved.
 */
export function ingestFunnelInbox(store, { pipelineRoot = null } = {}) {
  checkStore(store);
  const inbox = join(pipelineRoot ?? join(store.dir, 'pipeline'), 'inbox');
  let names = [];
  try { names = readdirSync(inbox).filter((n) => n.endsWith('.json')).sort(); } catch { return []; }
  const known = new Set(readLedger(store).filter((e) => e.type === 'proposal').map((e) => e.proposal));
  const ingested = [];
  for (const name of names) {
    let job;
    try { job = JSON.parse(readFileSync(join(inbox, name), 'utf8')); } catch { continue; }
    const p = job?.kind === 'funnel-return' ? job?.params?.proposal : null;
    if (!p || p.class !== 'instruction' || typeof p.proposal !== 'string' || known.has(p.proposal)) continue;
    store.ledger({
      type: 'proposal', proposal: p.proposal, job: p.job ?? null, seat: p.seat ?? null,
      class: p.class, summary: p.summary, evidence: p.evidence ?? null, stage: p.stage ?? 'funnel-return', case: p.case ?? null,
    });
    known.add(p.proposal);
    ingested.push(p.proposal);
  }
  return ingested;
}

/**
 * File a marketplace buy-batch proposal: an over-envelope buy (or a day's buys batched) that needs
 * the owner's word on the daily call. A thin, named door over recordProposal — class money-out,
 * evidence marked kind 'buy-batch' so the daily assembly can tell it from a one-off spend, which
 * rides the reserved call instead. Returns the proposal id.
 */
export function recordBuyBatchProposal(store, { seat = null, summary, evidence = {} } = {}) {
  return recordProposal(store, {
    seat, reservedClass: 'money-out', summary, stage: 'marketplace-buy',
    evidence: { ...evidence, kind: BUY_BATCH_KIND },
  });
}

/**
 * The day's receipt roll-up, read-only: what the office can prove about the day from its own
 * records. Counts come from the office ledger's proposal outcomes stamped that UTC day, sales from
 * the market ledger's item-sold events, payouts from any payout events on the office ledger (the
 * office records none of its own today — the count is whatever the ledger actually holds), and the
 * audit chain's coverage is reported as folded-or-not, never folded from here (folding writes;
 * this function doesn't).
 */
export function dailyRollup(store, { day, marketRoot = null } = {}) {
  checkStore(store);
  if (typeof day !== 'string' || !day) throw new Error('a roll-up names its day (YYYY-MM-DD)');
  const events = readLedger(store).filter((e) => typeof e.at === 'number' && dayOf(e.at) === day);
  const outcomes = events.filter((e) => e.type === 'proposal-outcome');
  const sales = readMarketLedger(marketRoot ?? defaultMarketRoot(store))
    .filter((e) => e.type === 'item-sold' && typeof e.at === 'number' && dayOf(e.at) === day);
  const chain = verifyChain(store.dir);
  return {
    day,
    proposalsApproved: outcomes.filter((e) => e.outcome === 'consented').length,
    proposalsDenied: outcomes.filter((e) => e.outcome === 'denied').length,
    proposalsDeferred: outcomes.filter((e) => e.outcome === 'deferred').length,
    instructionsGiven: outcomes.filter((e) => e.outcome === 'instructed').length,
    jobsCompleted: events.filter((e) => e.type === 'job-completed').length,
    salesClosed: sales.length,
    payouts: events.filter((e) => e.type === 'payout').length,
    auditChain: { entries: chain.entries, ledgerEvents: chain.ledgerEvents, complete: chain.complete },
  };
}

const receiptsLine = (r) => `Receipts so far today: ${r.proposalsApproved} approved, ${r.proposalsDenied} denied, `
  + `${r.salesClosed} sale${r.salesClosed === 1 ? '' : 's'} closed, ${r.payouts} payout${r.payouts === 1 ? '' : 's'}.`;

const withRollupScript = (record) => {
  record.script = renderCallScript(record) + (record.rollup ? `\n${receiptsLine(record.rollup)}` : '');
  return record;
};

/**
 * Assemble the daily money call for `day` (default: today, UTC) — Phase A only, like the bridge's
 * batch it builds on. Sources, in order: the bridge's money-batch for the day (money-offers, denial
 * fingerprints applied), funnel-return applicants still waiting, and marketplace buy-batch
 * proposals still pending. The record gains the day's receipt roll-up. Idempotent per day: an
 * existing open record for the day is extended in place with only the items it lacks; an answered
 * one is returned untouched; with nothing to carry and no record yet, returns null — the office
 * does not place empty calls.
 */
export function assembleDailyMoneyCall(store, { day = null, phase = 'A', now = Date.now, marketRoot = null, pipelineRoot = null } = {}) {
  checkStore(store);
  if (phase !== 'A') return null;
  const batchDay = day ?? dayOf(now());
  const records = loadCallRecords(store.dir).records;
  let record = records.find((r) => r.kind === 'money-batch' && r.day === batchDay) ?? null;

  if (!record) {
    ingestFunnelInbox(store, { pipelineRoot });
    record = assembleMoneyBatch(store, { day: batchDay, phase, now });
  }
  if (record && record.state === 'answered') return record;

  const extras = [
    ...pendingWhere(store, (p) => p.class === 'instruction' && p.case?.scope === FUNNEL_APPLICANT_SCOPE),
    ...pendingWhere(store, (p) => p.class === 'money-out' && p.evidence?.kind === BUY_BATCH_KIND),
  ];

  if (!record) {
    if (!extras.length) return null;
    record = {
      id: `call-${randomBytes(9).toString('base64url')}`,
      kind: 'money-batch',
      items: [],
      createdAt: now(),
      state: 'queued',
      script: null,
      presentedAt: null,
      answeredAt: null,
      recallAt: null,
      receipt: null,
      day: batchDay,
      phase: null,
      suppressed: null,
      rollup: null,
    };
    record.items = extras.map(itemFromProposal);
    record.rollup = dailyRollup(store, { day: batchDay, marketRoot });
    withRollupScript(record);
    saveCallRecord(store, record);
    store.ledger({ type: 'call-assembled', call: record.id, kind: 'money-batch', items: record.items.length, day: batchDay });
    return record;
  }

  // Extend the day's open record in place — only items it does not already carry.
  const carried = new Set(record.items.map((i) => i.proposal));
  const fresh = extras.filter((p) => !carried.has(p.proposal));
  const rollup = dailyRollup(store, { day: batchDay, marketRoot });
  const rollupChanged = JSON.stringify(record.rollup ?? null) !== JSON.stringify(rollup);
  if (!fresh.length && !rollupChanged && record.rollup) return record;
  record.items.push(...fresh.map(itemFromProposal));
  record.rollup = rollup;
  withRollupScript(record);
  saveCallRecord(store, record);
  if (fresh.length) {
    store.ledger({ type: 'call-items-added', call: record.id, kind: 'money-batch', day: batchDay, added: fresh.length, items: record.items.length });
  }
  return record;
}

/**
 * The buy-call fast path (Addendum 2): a marketplace sale event becomes a buy call record NOW, not
 * at the next daily batch. Idempotent per sale — an item sells once, so `sale-<itemId>` is the
 * order's one name, and a re-fired event returns the record it already made. Phase is config,
 * carried onto the record by the bridge (Phase C creates it suppressed — receipts, not calls).
 */
export function createBuyCallForSale(store, { item, sale } = {}, { phase = 'B', now = Date.now } = {}) {
  checkStore(store);
  if (!item?.id) throw new Error('a sale event names its item');
  const soldAt = sale?.soldAt ?? now();
  const existing = loadCallRecords(store.dir).records.find((r) => r.kind === 'buy'
    && r.items.some((i) => i.evidence?.saleOf === item.id && i.evidence?.soldAt === soldAt));
  if (existing) return existing;
  const title = item.title ?? item.id;
  const summary = `Purchase landed: ${title} sold on ${sale?.door ?? 'a door'}`
    + `${typeof sale?.price === 'number' ? ` for $${sale.price}` : ''}. The order is yours to fulfill.`;
  return createBuyCall(store, {
    order: `sale-${item.id}`,
    summary,
    evidence: { saleOf: item.id, door: sale?.door ?? null, price: sale?.price ?? null, soldAt, buyer: sale?.buyer ?? null },
  }, { phase, now });
}

/**
 * The marketplace sale flow's office hook, from config: when the marketplace root carries an
 * office-config.json — { officeDir, phase } — this returns the onSale function recordSale invokes;
 * absent the file, it returns null and sales simply record (no office wired, nothing faked). The
 * hook opens the office store at officeDir per sale (local file state; the store is the door).
 */
export function saleHookFromOfficeConfig(marketRoot, { now } = {}) {
  const configPath = join(marketRoot, 'office-config.json');
  if (!existsSync(configPath)) return null;
  let config;
  try { config = JSON.parse(readFileSync(configPath, 'utf8')); } catch { return null; }
  if (typeof config?.officeDir !== 'string' || !config.officeDir) return null;
  const phase = typeof config.phase === 'string' ? config.phase : 'B';
  return ({ item, sale }) => createBuyCallForSale(openOfficeStore(config.officeDir, now ? { now } : {}), { item, sale }, { phase, now });
}

/**
 * One re-call poll pass: every record the bridge says is due is re-presented through the call
 * client, and every presented record holding a receipt is polled for late answers. Presentation
 * outcomes are the client's own (answers applied through the bridge; unanswered re-queues +3h by
 * the client's requeue path). A record answered through any door — this poll, a callback, another
 * surface — is no longer queued, so dueCallRecords never returns it again: answering is what stops
 * the re-calls, from whichever door the answer came. Returns one result per record touched.
 */
export async function pollDueCalls(store, client, { now = Date.now } = {}) {
  checkStore(store);
  if (!client || typeof client.present !== 'function' || typeof client.poll !== 'function') {
    throw new Error('the re-call poller needs a call client (present + poll)');
  }
  const results = [];
  for (const record of dueCallRecords(store, { now })) {
    results.push({ call: record.id, kind: record.kind, action: 'present', ...(await client.present(record.id)) });
  }
  for (const record of loadCallRecords(store.dir).records) {
    if (record.state === 'presented' && record.receipt && !record.suppressed) {
      results.push({ call: record.id, kind: record.kind, action: 'poll', ...(await client.poll(record.id)) });
    }
  }
  return results;
}

/**
 * The re-call poller as a periodic entry, shaped like the runner (tick / start / stop) so the
 * office's floors drive it the same way they drive a daemon. tick() is one pollDueCalls pass.
 */
export function createRecallPoller({ store, client, now = Date.now } = {}) {
  checkStore(store);
  let timer = null;
  const tick = () => pollDueCalls(store, client, { now });
  return Object.freeze({
    tick,
    start({ intervalMs = 60_000 } = {}) {
      if (timer) return;
      void tick();
      timer = setInterval(() => { void tick(); }, intervalMs);
      timer.unref?.();
    },
    stop() { if (timer) { clearInterval(timer); timer = null; } },
    get running() { return timer !== null; },
  });
}

/**
 * The re-call poll as a runner job handler: enqueue a job of kind RECALL_JOB_KIND under a
 * call:present token and the runner's own tick drives the poll — the timer rides the floor that
 * already exists. The handler runs the poll against the job's store and reports what it touched.
 */
export function makeRecallHandlers({ client, now = Date.now } = {}) {
  if (!client) throw new Error('makeRecallHandlers needs a call client');
  return Object.freeze({
    [RECALL_JOB_KIND]: async (job, { store }) => {
      const results = await pollDueCalls(store, client, { now });
      return {
        result: { touched: results.length, results },
        summary: { recalled: results.filter((r) => r.action === 'present').length, polled: results.filter((r) => r.action === 'poll').length },
      };
    },
  });
}
