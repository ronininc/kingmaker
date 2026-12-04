// lib/call-bridge.mjs — K Office: the proposal→call bridge. The escalation half of the autonomy loop
// (docs/AUTONOMY-LOOP-SPEC.md §3–§4, §5 gap 4, and Addenda 1–2): what connects a ledgered proposal to
// a call. The route Robbie named (2026-10-28): bot → K Office → Kingmaker → call → Robbie's PWA, over
// the Headscale mesh. This module is the middle of that route — it assembles the call; the client
// (lib/call-client.mjs) delivers it; the transport on the far end speaks it.
//
// What a call record is: ONE representation of one call, in the office store (call-records.json,
// beside the seat tokens, ledger, and standing rules). A runner job parks on a proposal; the bridge
// reads the office ledger for proposals nobody has resolved, assembles them into a call record —
// kind, items, and a rendered vocal script — and when the owner's answers come back, writes them
// through the office's own relays: instruction answers through recordInstruction (runner.mjs →
// standing-rules.mjs, so the answer becomes a rule and the question is never asked twice), every
// other proposal answer through recordProposalOutcome. The bridge invents no second outcome path.
//
// The rules baked in here, none of them optional:
//   • A proposal is pending until a resolving outcome lands on it (consented / denied / instructed).
//     A deferred proposal is pending again — but it stays inside its own call record, which re-queues
//     with a re-call timestamp 3 hours out (spec §3 step 6), instead of leaking into a new call.
//   • A proposal joins exactly one open call. Assembly skips anything already an item of a queued or
//     presented record, so the owner never hears the same item twice on two calls.
//   • Denied money is never re-proposed (Addendum 1). A money-batch denial writes the outcome, and the
//     bridge remembers the offer by its summary: a daemon that re-files the same offer tomorrow finds
//     it filtered out of tomorrow's batch before the batch is ever assembled.
//   • Phase gating is config (Addendum 2). The daily money batch is a Phase A instrument (in Phase B
//     "no proposals… the ONLY call is a buy"); buy records are creatable in any phase, and in Phase C
//     they are created suppressed — receipts accumulate silently, the call has retired.
//   • The script is data. renderCallScript produces the speakable lines the call transport reads
//     aloud (the Seeker vocal-consent pattern: items plainly, one decision each). No TTS lives here.
//
// Record shape:
//   { id, kind: 'reserved'|'instruction'|'money-batch'|'buy', items, createdAt, state, script,
//     presentedAt, answeredAt, recallAt, receipt, day (money-batch), phase (buy), suppressed }
// Item shape:
//   { proposal, class, summary, options: [verdict…], answer: null | { verdict, decision, note, at },
//     deferred: null | { at, count } }

import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { recordInstruction, recordProposal, recordProposalOutcome } from './runner.mjs';

export const K_OFFICE_CALLS_SCHEMA = 'kingmaker.k-office/call-records/1';

/** The call record kinds. */
export const CALL_KINDS = Object.freeze(['reserved', 'instruction', 'money-batch', 'buy']);

/** Deferred items re-call every 3 hours (spec §3, step 6 — his existing pattern). */
export const CALL_RECALL_MS = 3 * 60 * 60 * 1000;

/** The reserved classes (§2) — the ones a 'reserved' call carries. money-offer and instruction are
 *  NOT here: each has its own call kind. */
const RESERVED_CLASSES = Object.freeze(['money-out', 'key-lifecycle', 'public-publishing', 'denylist', 'irreversible']);

/** Outcomes that close a proposal for good. 'deferred' is conspicuously absent: it re-queues. */
const RESOLVING_OUTCOMES = Object.freeze(['consented', 'denied', 'instructed']);

/** The decisions each item class asks for. One item, one decision, spoken. */
const OPTIONS_BY_CLASS = Object.freeze({
  'money-out': ['consent', 'deny', 'defer'],
  'key-lifecycle': ['consent', 'deny', 'defer'],
  'public-publishing': ['consent', 'deny', 'defer'],
  'denylist': ['consent', 'deny', 'defer'],
  'irreversible': ['consent', 'deny', 'defer'],
  'instruction': ['instruct', 'defer'],
  'money-offer': ['approve', 'deny', 'defer'],
  'buy': ['fulfill', 'defer'],
});

const ASK_BY_CLASS = Object.freeze({
  'instruction': 'Give me the instruction, or say defer.',
  'money-offer': 'Say approve, deny, or defer.',
  'buy': 'Say fulfill, or defer.',
});
const askLine = (cls) => ASK_BY_CLASS[cls] ?? 'Say consent, deny, or defer.';

const HEADER_BY_KIND = Object.freeze({
  'reserved': (n) => `Seeker calling. ${n} item${n === 1 ? ' needs' : 's need'} your word.`,
  'instruction': (n) => `Seeker calling. The office has ${n} question${n === 1 ? '' : 's'}.`,
  'money-batch': (n) => `Seeker calling with today's money proposals: ${n} item${n === 1 ? '' : 's'}.`,
  'buy': () => 'Seeker calling. A purchase just landed.',
});

/** The call records' file inside the office store's dir. */
export const callRecordsFile = (dir) => join(dir, 'call-records.json');

const checkStore = (store) => {
  if (!store || typeof store.ledger !== 'function' || !store.dir) throw new Error('the call bridge needs an office store');
};

/** Read the record set. A missing file is an empty set — no call has ever been assembled. */
export function loadCallRecords(dir) {
  try {
    const parsed = JSON.parse(readFileSync(callRecordsFile(dir), 'utf8'));
    return { schema: K_OFFICE_CALLS_SCHEMA, records: Array.isArray(parsed.records) ? parsed.records : [] };
  } catch {
    return { schema: K_OFFICE_CALLS_SCHEMA, records: [] };
  }
}

const saveCallRecords = (dir, recordSet) => {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.call-records.${randomBytes(6).toString('base64url')}.tmp`);
  writeFileSync(tmp, `${JSON.stringify(recordSet, null, 2)}\n`, { mode: 0o600 });
  renameSync(tmp, callRecordsFile(dir)); // atomic: a reader never sees a half-written call
};

/** One call record by id, fresh from the file, or null. */
export function getCallRecord(store, id) {
  checkStore(store);
  return loadCallRecords(store.dir).records.find((r) => r.id === id) ?? null;
}

/** Insert or replace a call record and persist the set. Returns the record as saved. */
export function saveCallRecord(store, record) {
  checkStore(store);
  const set = loadCallRecords(store.dir);
  const at = set.records.findIndex((r) => r.id === record.id);
  if (at >= 0) set.records[at] = record; else set.records.push(record);
  saveCallRecords(store.dir, set);
  return record;
}

/** The office ledger as events, oldest first. The bridge reads proposals and outcomes from here —
 *  the ledger is the one record of both (the runner writes them; the bridge never re-keeps them). */
const readLedger = (store) => {
  try {
    return readFileSync(join(store.dir, 'office-ledger.jsonl'), 'utf8')
      .trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  } catch { return []; }
};

const proposalsById = (events) => {
  const map = new Map();
  for (const e of events) if (e.type === 'proposal') map.set(e.proposal, e);
  return map;
};

const latestOutcomes = (events) => {
  const map = new Map();
  for (const e of events) if (e.type === 'proposal-outcome') map.set(e.proposal, e);
  return map;
};

/** Proposal ids already spoken for by an open (queued or presented) call record. */
const openItemRefs = (dir) => {
  const refs = new Set();
  for (const r of loadCallRecords(dir).records) {
    if (r.state === 'queued' || r.state === 'presented') for (const item of r.items) refs.add(item.proposal);
  }
  return refs;
};

/**
 * Pending proposals of the given classes: ledgered, unresolved, and not already on an open call.
 * `sinceDay` (money-batch) restricts to proposals ledgered on that UTC day ('YYYY-MM-DD').
 */
const pendingProposals = (store, { classes, sinceDay = null } = {}) => {
  const events = readLedger(store);
  const proposals = proposalsById(events);
  const outcomes = latestOutcomes(events);
  const taken = openItemRefs(store.dir);
  const out = [];
  for (const p of proposals.values()) {
    if (!classes.includes(p.class)) continue;
    if (taken.has(p.proposal)) continue;
    const outcome = outcomes.get(p.proposal);
    if (outcome && RESOLVING_OUTCOMES.includes(outcome.outcome)) continue;
    if (sinceDay !== null && new Date(p.at ?? 0).toISOString().slice(0, 10) !== sinceDay) continue;
    out.push(p);
  }
  return out;
};

/** An offer's fingerprint: its summary, normalized. Two filings of the same offer share it. */
const offerKey = (summary) => String(summary ?? '').trim().toLowerCase().replace(/\s+/g, ' ');

/** Fingerprints of money offers the owner has already denied — never to be proposed again. */
const deniedMoneyKeys = (store) => {
  const events = readLedger(store);
  const proposals = proposalsById(events);
  const outcomes = latestOutcomes(events);
  const keys = new Set();
  for (const [id, outcome] of outcomes) {
    if (outcome.outcome !== 'denied') continue;
    const p = proposals.get(id);
    if (p && p.class === 'money-offer') keys.add(offerKey(p.summary));
  }
  return keys;
};

const itemFromProposal = (p) => ({
  proposal: p.proposal,
  class: p.class,
  summary: p.summary,
  options: [...(OPTIONS_BY_CLASS[p.class] ?? ['consent', 'deny', 'defer'])],
  answer: null,
  deferred: null,
});

const newCallRecord = (store, { kind, items, day = null, phase = null, suppressed = null }, now) => {
  const record = {
    id: `call-${randomBytes(9).toString('base64url')}`,
    kind,
    items,
    createdAt: now(),
    state: 'queued',
    script: null,
    presentedAt: null,
    answeredAt: null,
    recallAt: null,
    receipt: null,
    day,
    phase,
    suppressed,
  };
  record.script = renderCallScript(record);
  saveCallRecord(store, record);
  store.ledger({ type: 'call-assembled', call: record.id, kind, items: items.length, ...(day ? { day } : {}), ...(suppressed ? { suppressed } : {}) });
  return record;
};

/**
 * Render the speakable script for a call: the header, then each UNANSWERED item in order — what it
 * is, and the one decision it needs. Answered items are not re-read; a re-presented call speaks only
 * what is still open. The script is data for the transport to speak — no TTS lives in the office.
 */
export function renderCallScript(record) {
  if (!record || !Array.isArray(record.items)) throw new Error('a call script renders a call record');
  const pending = record.items.filter((i) => !i.answer);
  const lines = [HEADER_BY_KIND[record.kind]?.(pending.length) ?? `Seeker calling. ${pending.length} items.`];
  pending.forEach((item, n) => {
    lines.push(`Item ${n + 1}: ${item.summary}`);
    lines.push(askLine(item.class));
  });
  return lines.join('\n');
}

/**
 * Assemble a call of the given kind from the given proposal events. The shared core under the three
 * proposal-fed assemblers. Returns the record, or null when there is nothing to say — the office
 * does not place empty calls.
 */
const assembleFromProposals = (store, { kind, proposals, day = null }, now) => {
  if (!proposals.length) return null;
  return newCallRecord(store, { kind, items: proposals.map(itemFromProposal), day }, now);
};

/** The reserved call: every pending §2 proposal, batched line-item style into one call (spec §3). */
export function assembleReservedCall(store, { now = Date.now } = {}) {
  checkStore(store);
  return assembleFromProposals(store, { kind: 'reserved', proposals: pendingProposals(store, { classes: RESERVED_CLASSES }) }, now);
}

/** The instruction call: every pending §4 question — cases no standing rule covers yet. */
export function assembleInstructionCall(store, { now = Date.now } = {}) {
  checkStore(store);
  return assembleFromProposals(store, { kind: 'instruction', proposals: pendingProposals(store, { classes: ['instruction'] }) }, now);
}

/**
 * The daily money call (Addendum 1): the day's monetization proposals, line-item style, one call.
 * A Phase A instrument — in any other phase the office places no proposal call at all (Addendum 2),
 * so this returns null. Offers the owner already denied are filtered by fingerprint before assembly:
 * a denied offer never re-appears, even re-filed under a fresh proposal id.
 */
export function assembleMoneyBatch(store, { day = null, phase = 'A', now = Date.now } = {}) {
  checkStore(store);
  if (phase !== 'A') return null;
  const batchDay = day ?? new Date(now()).toISOString().slice(0, 10);
  const denied = deniedMoneyKeys(store);
  const fresh = pendingProposals(store, { classes: ['money-offer'], sinceDay: batchDay })
    .filter((p) => !denied.has(offerKey(p.summary)));
  return assembleFromProposals(store, { kind: 'money-batch', proposals: fresh, day: batchDay }, now);
}

/**
 * A buy event's own immediate call record (Addendum 2, Phase B semantics): someone purchased, Seeker
 * calls, the owner fulfills. Creatable in any phase — phase is config, carried on the record; in
 * Phase C the record is created suppressed (the call has retired; receipts accumulate silently) and
 * the client will not present it.
 */
export function createBuyCall(store, { order, summary, evidence = null } = {}, { phase = 'B', now = Date.now } = {}) {
  checkStore(store);
  if (typeof order !== 'string' || !order) throw new Error('a buy call names its order');
  if (typeof summary !== 'string' || !summary) throw new Error('a buy call says what was bought');
  const item = {
    proposal: order,
    class: 'buy',
    summary,
    options: [...OPTIONS_BY_CLASS.buy],
    answer: null,
    deferred: null,
    ...(evidence !== null ? { evidence } : {}),
  };
  return newCallRecord(store, {
    kind: 'buy',
    items: [item],
    phase,
    suppressed: phase === 'C' ? 'buy calls retire in phase C — receipts accumulate silently' : null,
  }, now);
}

/**
 * Record a monetization offer as a proposal (Addendum 1's raw material): a daemon found something to
 * turn into money and files it under the money-offer class, so the daily batch can pick it up. A
 * thin, named door over the runner's recordProposal — the proposal lives in the one ledger.
 */
export function recordMoneyProposal(store, { seat = null, summary, evidence = null, stage = null } = {}) {
  return recordProposal(store, { seat, reservedClass: 'money-offer', summary, evidence, stage });
}

/** Mark a record presented (the client does this as the call goes out). Ledgered; returns it. */
export function markCallPresented(store, id, { now = Date.now } = {}) {
  const record = getCallRecord(store, id);
  if (!record) throw new Error(`unknown call record: ${id}`);
  record.state = 'presented';
  record.presentedAt = now();
  saveCallRecord(store, record);
  store.ledger({ type: 'call-presented', call: id, kind: record.kind });
  return record;
}

/**
 * The call went unanswered (or every item deferred at the transport level): the record re-queues
 * with a re-call timestamp 3 hours out. Nothing is lost and nobody is re-asked sooner than that.
 */
export function markCallUnanswered(store, id, { now = Date.now } = {}) {
  const record = getCallRecord(store, id);
  if (!record) throw new Error(`unknown call record: ${id}`);
  record.state = 'queued';
  record.recallAt = now() + CALL_RECALL_MS;
  saveCallRecord(store, record);
  store.ledger({ type: 'call-unanswered', call: id, kind: record.kind, recallAt: record.recallAt });
  return record;
}

/**
 * Apply the owner's answers to a call record — the write-back (spec §3 step 4, §4). Answers arrive
 * per item: { proposal, verdict, decision?, note? }. Each answer flows through the office's own
 * relays, never a bridge-private path:
 *   instruction + 'instruct' → recordInstruction: outcome 'instructed' AND the answer lands as a
 *     standing rule (an instruction proposal with no case on file resolves by outcome alone — its
 *     answer cannot become a rule, per the relay's own rule).
 *   reserved 'consent' / money 'approve' → outcome 'consented'; 'deny' → outcome 'denied' (a denied
 *     money offer is fingerprinted by deniedMoneyKeys from this very outcome — never re-proposed).
 *   'defer' (any class) → outcome 'deferred'; the item stays open on THIS record.
 *   buy 'fulfill' → the answer is the fulfillment order itself; recorded on the record and ledger.
 *     (Fulfillment is the owner's hand, or his engines in Phase C — never the office plumbing.)
 * Items left open (deferred, or simply not answered) re-queue the record with recallAt 3 hours out;
 * a fully answered record closes as 'answered'. Returns the saved record.
 */
export function applyAnswers(store, id, answers, { now = Date.now } = {}) {
  checkStore(store);
  if (!Array.isArray(answers)) throw new Error('answers arrive as a list, one per answered item');
  const record = getCallRecord(store, id);
  if (!record) throw new Error(`unknown call record: ${id}`);
  if (record.state === 'answered') throw new Error(`call ${id} is already answered`);
  const proposals = proposalsById(readLedger(store));
  let answeredCount = 0;
  let deferredCount = 0;

  for (const answer of answers) {
    const item = record.items.find((i) => i.proposal === answer?.proposal);
    if (!item) throw new Error(`call ${id} has no item for ${answer?.proposal}`);
    if (item.answer) throw new Error(`item ${item.proposal} on call ${id} is already answered`);
    if (!item.options.includes(answer.verdict)) {
      throw new Error(`verdict ${answer.verdict} is not one of ${item.options.join('/')} for item ${item.proposal}`);
    }
    const note = answer.note ?? null;

    if (answer.verdict === 'defer') {
      item.deferred = { at: now(), count: (item.deferred?.count ?? 0) + 1 };
      if (item.class !== 'buy') recordProposalOutcome(store, { proposal: item.proposal, outcome: 'deferred', note });
      deferredCount += 1;
      continue;
    }

    if (item.class === 'instruction') {
      if (answer.decision === undefined) throw new Error(`an instruction answer for ${item.proposal} carries the decision — the owner's words, as data`);
      const asked = proposals.get(item.proposal);
      if (asked?.case) {
        recordInstruction(store, { proposal: item.proposal, decision: answer.decision, call: id, note });
      } else {
        recordProposalOutcome(store, { proposal: item.proposal, outcome: 'instructed', note: typeof answer.decision === 'string' ? answer.decision : JSON.stringify(answer.decision) });
      }
    } else if (item.class === 'buy') {
      // The owner's word IS the outcome here; there is no proposal ledger entry behind a buy.
    } else if (answer.verdict === 'consent' || answer.verdict === 'approve') {
      recordProposalOutcome(store, { proposal: item.proposal, outcome: 'consented', note });
    } else if (answer.verdict === 'deny') {
      recordProposalOutcome(store, { proposal: item.proposal, outcome: 'denied', note });
    }
    item.answer = { verdict: answer.verdict, decision: answer.decision ?? null, note, at: now() };
    answeredCount += 1;
  }

  const open = record.items.filter((i) => !i.answer).length;
  if (open === 0) {
    record.state = 'answered';
    record.answeredAt = now();
    record.recallAt = null;
  } else {
    record.state = 'queued';
    record.recallAt = now() + CALL_RECALL_MS;
  }
  record.script = renderCallScript(record);
  saveCallRecord(store, record);
  store.ledger({ type: 'call-answered', call: id, kind: record.kind, answered: answeredCount, deferred: deferredCount, open });
  return record;
}

/**
 * Call records due to be placed (again): queued, and either never attempted or past their re-call
 * timestamp. The office's re-call timer is a caller polling this — the record carries the schedule,
 * no daemon has to remember it.
 */
export function dueCallRecords(store, { now = Date.now } = {}) {
  checkStore(store);
  const at = now();
  return loadCallRecords(store.dir).records
    .filter((r) => r.state === 'queued' && !r.suppressed && (r.recallAt === null || r.recallAt <= at));
}
