// OUTBOUND DISPATCH — the CRM sends the batch the owner approved; Solomon never sends (slice3-plan §3, §4, §7, §8).
//
// OFF unless SOLOMON_OUTBOUND_DISPATCH=1 (gate G1): anything else starts no timer, subscribes no listener and makes
// no CRM call. When on, every tick (first 2.5 min after launch, then every minute; unref'd timers) runs, per
// configured tenant the CRM serves:
//   1. PULL     the CRM's outcome feed (outbound_events) from the cursor, applied in seq order (crm-events.ts);
//   2. SYNC     the CRM's suppressions in (suppression_list, add-only) and Solomon's out (suppression_add, add-only);
//   3. STOP     not ARMED → make sure the CRM halted every accepted batch (outbound_halt), and nothing else;
//   4. EXPIRE   what never went out by the batch's end becomes NOT_SENT_EXPIRED (a call without an answer, UNKNOWN);
//   5. DISPATCH each APPROVED batch: re-hash it against the hash the approval bound, hand the sealed batch to the CRM
//               once (outbound_batch_submit), then, strictly in batch order and one call at a time, every item whose
//               slot has come and that passes gates G1–G11 (dispatch-store.ts evaluateDispatchGates) is sent by the CRM
//               (outbound_dispatch, key batchId:itemId). REQUESTED is committed before each call.
// So every send sees the previous tick's replies, bounces and opt-outs.
//
// STOP LATENCY (DISPATCH_STOP_LATENCY, proven in tests/outbound-dispatch D06/D07):
//   • local, ~0 s: the control is read immediately before every outbound_dispatch call, so a Stop committed before
//     that read means no further call; at most the one call already on the wire completes (bounded by the timeout);
//   • push: every stop path (pill, voice, stand-down, revenue stop, trip) goes through stopOutbound / tripOutbound,
//     whose ledger write notifies onOutboundChanged after the commit (setImmediate); the listener calls outbound_halt
//     on that next turn of the event loop, and the tick retries it every interval until the CRM acknowledges
//     (ledger outbound.dispatch.halt-sent / halt-acked);
//   • structural: the CRM lane has no sender of its own: it sends a Solomon item only inside an outbound_dispatch
//     call, so an unacknowledged halt still cannot lead to a send.
//
// Two-key arming (D6): nothing here can switch the CRM lane on; that is done only in a CRM admin session.
// Deploy order: deploy CRM main (3940c32 or later) first; against an older CRM (no unsubscribe_url_prefix in
// outbound_lane_status) the readout is unreadable and dispatch holds.
// Lives OUTSIDE runtime/outbound/ on purpose: it imports ronin-crm-mcp, which nothing under runtime/outbound/ may.
import { getDb } from '../storage/db.js';
import { logger } from '../utils/logging.js';
import { getOutboundConfig, listConfiguredTenants } from './outbound/config.js';
import { getOutboundControl, tripOutbound } from './outbound/control.js';
import { applyCrmSuppressionPage, crmReasonFor, ingestCrmEvents, type IngestResult } from './outbound/crm-events.js';
import {
  DISPATCH_TERMINAL, ackOutbox, approvedBatchRecord, batchNotDispatchableReason, batchesAwaitingHalt, crmReplyIngested, dispatchHoldReason, ensureCrmSync, ensureDispatchBatch,
  ensureDispatchRows, evaluateDispatchGates, expireDispatch, itemNotDispatchableReason, itemSubmitBlocker, mailboxUsage, markDispatchRequested, markEventsOk, markSuppressionOk,
  outboxPendingCount, parseLaneStatus, pendingOutbox, readCrmSync, readDispatchBatch, readDispatchRows, recordDispatchHold, recordDispatchOutcome, recordHaltAcked,
  recordHaltFailed, recordHaltSent, recordInFlightAnswer, recordLaneReadout, recordReadoutHealth, recordSentReceipt, recordSubmitResult, retryAfterInstant,
  setOutboundDispatchRunning, setSuppressionCursor, unsubscribeLinkFor,
  type DispatchHold, type DispatchRow, type LaneStatus,
} from './outbound/dispatch-store.js';
import { onOutboundChanged } from './outbound/events.js';
import { checkAndTripOutbound } from './outbound/kill-rules.js';
import { itemIneligibleReason, outreachBatchManifestHash, sealedBatch, type OutreachBatch, type OutreachItem } from './outbound/outreach-batch.js';
import { ensureOutboundTables, outboundLedger, outboundNow, parseJson, type Row } from './outbound/store.js';
import { loadEligibilityContext, normalizeAddress } from './outbound/suppression.js';
import type { RevenueReadiness } from './revenue-operator.js';
import { resolveRoninCrm, type RoninCrm } from './ronin-crm-mcp.js';

export const OUTBOUND_DISPATCH_DEFAULTS = {
  intervalMs: 60_000, firstDelayMs: 150_000, minIntervalMs: 15_000,
  /** Longer than the MCP transport's own 20 s, so the transport answers first. */
  crmCallTimeoutMs: 25_000,
  maxEventPages: 10, maxSuppressionPages: 10, eventPageLimit: 200, suppressionPageLimit: 500, outboxBatch: 200, maxOutboxBatches: 10,
} as const;

/** How fast a Stop reaches the CRM and halts Solomon's side. See the header. */
export const DISPATCH_STOP_LATENCY = {
  /** outbound_dispatch calls made after a Stop has committed: none (the control is read immediately before each call). */
  callsAfterStop: 0,
  /** Calls that may still complete after a Stop: the one already on the wire, bounded by the call timeout. */
  inFlightAtMost: 1,
  inFlightBoundMs: OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs,
  /** outbound_halt is called on the next event-loop turn after the stop commits (onOutboundChanged → setImmediate). */
  haltPushTurns: 1,
  /** An unacknowledged halt is retried every tick until the CRM acknowledges it. */
  haltRetryEveryMs: OUTBOUND_DISPATCH_DEFAULTS.intervalMs,
} as const;

/**
 * The CRM's answers (worker/solomon-outbound.ts): sent | deferred (stays queued there: SPACING, DAILY_CAP, SENDER_PAUSED,
 * SENDER_RATE_LIMITED, GOOGLE_NOT_READY, IN_FLIGHT, and a read error there such as LANE_UNREADABLE, each with an optional
 * retry_after_sec that Solomon honours: no call for that item before it has passed) | refused, failed, unknown, halted
 * (all terminal there: LANE_DISABLED, WORKFLOW_STOPPED and BATCH_HALTED come back as halted). A refusal for one of these
 * codes also means sending is not safe: outbound TRIPS (the owner reads the reason back) and the CRM is halted. A
 * sender pause is not one of them: it only defers, and dispatch carries on when it ends.
 */
const TRIP_CODES = new Set(['BOUNCE_RATE', 'SENDER_BLOCKED']);
/** Submit refusals the owner can fix (the CRM stored nothing): dispatch holds and the same batch is offered again. */
const SUBMIT_RETRY_CODES = new Set(['MAILBOX_MISMATCH', 'SENDER_NOT_CONFIGURED', 'NO_OWNER_ACCOUNT']);

export interface OutboundDispatchDeps {
  /** The tenant's CRM client (default resolveRoninCrm: the owner tenant only). null = not connected: nothing to do. */
  resolveCrm?: (tenantId: string) => RoninCrm | null;
  /** The tenants to serve (default: every tenant that saved an outbound config). */
  tenants?: () => string[];
}

export interface TenantTickResult {
  tenantId: string;
  events: IngestResult | null;
  suppressions: { in: number; out: number; pulled: boolean };
  submitted: string[];
  calls: number;
  sent: number;
  hold: string | null;
  halted: boolean;
  error: string | null;
}

export interface DispatchTickResult { skipped: 'OFF' | 'TICK_RUNNING' | null; tenants: TenantTickResult[] }

export interface OutboundDispatch {
  started: boolean;
  reason: string | null;
  tick(): Promise<DispatchTickResult>;
  /** Make sure the CRM halted this tenant's accepted batches now (the listener's path; tests call it too). */
  haltNow(tenantId: string): Promise<boolean>;
  stop(): void;
}

const OFF_REASON = 'SOLOMON_OUTBOUND_DISPATCH is not 1';
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

function withTimeout<T>(work: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error(`CRM_TIMEOUT: ${what} after ${ms} ms`)), ms); timer.unref?.(); });
  return Promise.race([work, timeout]).finally(() => { if (timer) clearTimeout(timer); });
}

// ── module state (one dispatch per process) ──────────────────────────────────────────────────────────────────
let resolveCrmFn: (tenantId: string) => RoninCrm | null = (t) => resolveRoninCrm(t);
let tickRunning = false;
const inFlight = new Set<string>();
const haltInFlight = new Map<string, Promise<boolean>>();
const haltAttempts = new Map<string, number>();
const listeners = new Map<string, () => void>();
const seenControl = new Map<string, string>();
let active: { stop(): void } | null = null;

// ── HALT: a stop reaches the CRM ─────────────────────────────────────────────────────────────────────────────
/**
 * Not ARMED and the CRM holds an accepted batch with something unsent → outbound_halt (every accepted batch), audited
 * before the call; acknowledged → the batches are stamped and their unsent items HALTED. One halt in flight per
 * tenant. Never throws; false = nothing to halt, or not acknowledged yet (the next tick retries).
 */
async function haltIfNeeded(tenantId: string, crm?: RoninCrm | null): Promise<boolean> {
  try {
    if (getOutboundControl(tenantId).state === 'ARMED') return false;
    const running = haltInFlight.get(tenantId);
    if (running) return running;
    const pending = batchesAwaitingHalt(tenantId);
    if (!pending.length) return false;
    const work = (async (): Promise<boolean> => {
      const control = getOutboundControl(tenantId);
      const reason = `outbound ${control.state.toLowerCase()}: ${control.reason}`.slice(0, 300);
      const attempt = (haltAttempts.get(tenantId) ?? 0) + 1;
      haltAttempts.set(tenantId, attempt);
      recordHaltSent(tenantId, pending, reason, attempt);
      const client = crm ?? resolveCrmFn(tenantId);
      if (!client) { recordHaltFailed(tenantId, pending, 'no CRM connection'); return false; }
      try {
        const answer = await withTimeout(client.outboundHalt(null, reason), OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs, 'outbound_halt');
        const halted = isObj(answer) && Array.isArray(answer.halted) ? answer.halted.map(String) : null;
        if (!halted) throw new Error('HALT_UNACKNOWLEDGED: the CRM did not list what it halted');
        recordHaltAcked(tenantId, pending, halted);
        haltAttempts.delete(tenantId);
        return true;
      } catch (error) {
        recordHaltFailed(tenantId, pending, msg(error));
        logger.warn('outbound-dispatch', 'outbound_halt not acknowledged; retried next tick (the lane sends only inside a dispatch call)', { tenantId, error: msg(error) });
        return false;
      }
    })().finally(() => { haltInFlight.delete(tenantId); });
    haltInFlight.set(tenantId, work);
    return await work;
  } catch (error) {
    logger.warn('outbound-dispatch', 'halt check failed', { tenantId, error: msg(error) });
    return false;
  }
}

/** One listener per tenant: a change of the control to anything but ARMED pushes the halt now, not at the next tick. */
function subscribe(tenantId: string): void {
  if (listeners.has(tenantId)) return;
  const c = getOutboundControl(tenantId);
  seenControl.set(tenantId, `${c.state}|${c.changedAt}`);
  const off = onOutboundChanged(tenantId, () => {
    let key: string;
    let state: string;
    try { const now = getOutboundControl(tenantId); key = `${now.state}|${now.changedAt}`; state = now.state; } catch { return; }
    // Only a control change acts (the halt's own ledger rows notify too, and must not loop).
    if (seenControl.get(tenantId) === key) return;
    seenControl.set(tenantId, key);
    if (state !== 'ARMED') void haltIfNeeded(tenantId);
  });
  listeners.set(tenantId, off);
}

// ── 1. PULL the outcome feed ─────────────────────────────────────────────────────────────────────────────────
async function pullEvents(tenantId: string, crm: RoninCrm): Promise<IngestResult | null> {
  const cfg = getOutboundConfig(tenantId).config;
  const ctx = { bookingLink: cfg?.bookingLink ?? null, senderIdentity: cfg?.senderIdentity ?? { fromName: '', postalAddress: '', unsubscribeLine: '' } };
  let last: IngestResult | null = null;
  for (let page = 0; page < OUTBOUND_DISPATCH_DEFAULTS.maxEventPages; page += 1) {
    const sync = readCrmSync(tenantId);
    let answer: unknown;
    try {
      answer = await withTimeout(crm.outboundEvents(sync.eventsSeq, OUTBOUND_DISPATCH_DEFAULTS.eventPageLimit), OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs, 'outbound_events');
    } catch (error) {
      logger.warn('outbound-dispatch', 'CRM event pull failed; dispatch holds once it is 15 min old', { tenantId, error: msg(error) });
      return last;
    }
    const events = isObj(answer) && Array.isArray(answer.events) ? answer.events : null;
    if (!events) { logger.warn('outbound-dispatch', 'CRM event page unreadable', { tenantId }); return last; }
    last = ingestCrmEvents(tenantId, events, ctx);
    if (last.held) return last;
    if (!(isObj(answer) && answer.has_more === true) || events.length === 0) { markEventsOk(tenantId); return last; }
  }
  return last;
}

// ── 2. SYNC suppressions, both ways, add-only ────────────────────────────────────────────────────────────────
const DOMAIN_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

async function syncSuppressions(tenantId: string, crm: RoninCrm): Promise<TenantTickResult['suppressions']> {
  const out = { in: 0, out: 0, pulled: false };
  try {
    for (let page = 0; page < OUTBOUND_DISPATCH_DEFAULTS.maxSuppressionPages; page += 1) {
      const after = readCrmSync(tenantId).suppAfter as { created_at: unknown; email: unknown } | null;
      const answer = await withTimeout(crm.suppressionList(after ?? null, OUTBOUND_DISPATCH_DEFAULTS.suppressionPageLimit), OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs, 'suppression_list');
      const rows = isObj(answer) ? [answer.entries, answer.rows, answer.suppressions, answer.items].find(Array.isArray) as unknown[] | undefined : undefined;
      if (!rows) throw new Error('SUPPRESSION_PAGE_UNREADABLE');
      const applied = applyCrmSuppressionPage(tenantId, rows);
      out.in += applied.added;
      const next = isObj(answer) && isObj(answer.next) ? answer.next : applied.last;
      if (rows.length && next) setSuppressionCursor(tenantId, next);
      if (!(isObj(answer) && answer.has_more === true) || rows.length === 0) { out.pulled = true; break; }
    }
    if (out.pulled) markSuppressionOk(tenantId);
  } catch (error) {
    logger.warn('outbound-dispatch', 'CRM suppression pull failed; dispatch holds once it is 15 min old', { tenantId, error: msg(error) });
  }
  try {
    for (let round = 0; round < OUTBOUND_DISPATCH_DEFAULTS.maxOutboxBatches; round += 1) {
      const rows = pendingOutbox(tenantId, OUTBOUND_DISPATCH_DEFAULTS.outboxBatch);
      if (!rows.length) break;
      // A key that can never be a recipient (not an address, not a domain) cannot be mailed either: acked locally.
      const pushable = rows.filter((r) => (r.scope === 'domain' ? DOMAIN_RE.test(r.key) : normalizeAddress(r.key) !== null));
      const unpushable = rows.filter((r) => !pushable.includes(r));
      if (pushable.length) {
        const entries = pushable.map((r) => ({ ...(r.scope === 'domain' ? { domain: r.key } : { email: r.key }), reason: crmReasonFor(r.reason), source_ref: `solomon:${r.outboxId}:${r.source}`.slice(0, 120) }));
        const answer = await withTimeout(crm.suppressionAdd(entries), OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs, 'suppression_add');
        const added = isObj(answer) ? Number(answer.added) : NaN;
        const existing = isObj(answer) ? Number(answer.existing) : NaN;
        const rejected = isObj(answer) && Array.isArray(answer.rejected) ? answer.rejected : [];
        // Acked only when the CRM accounts for every entry: added, already there, or refused as not an address/domain
        // (one the CRM can never hold can never be mailed by it either; the ledger names it).
        if (!Number.isInteger(added) || !Number.isInteger(existing) || added + existing + rejected.length !== entries.length) throw new Error('SUPPRESSION_ADD_UNACKNOWLEDGED');
        if (rejected.length) outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.suppression.push-rejected', detail: { rejected: rejected.slice(0, 20) } });
        out.out += ackOutbox(tenantId, pushable.map((r) => r.outboxId));
      }
      if (unpushable.length) ackOutbox(tenantId, unpushable.map((r) => r.outboxId));
      if (rows.length < OUTBOUND_DISPATCH_DEFAULTS.outboxBatch) break;
    }
  } catch (error) {
    logger.warn('outbound-dispatch', 'Suppression push to the CRM failed; dispatch holds while the outbox is not empty', { tenantId, error: msg(error) });
  }
  if (out.in || out.out) outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.suppression.synced', detail: { in: out.in, out: out.out } });
  return out;
}

// ── 5. DISPATCH ──────────────────────────────────────────────────────────────────────────────────────────────
/**
 * `deliverability` undefined = unreadable: the read failed, the client fell back, or the CRM answered null (its
 * revenue_readiness turns its own read error into deliverability: null). Never null here.
 */
interface Readiness { at: string; lane: LaneStatus | null; deliverability: NonNullable<RevenueReadiness['deliverability']> | undefined; hold: DispatchHold | null; unreadableStreak: number }

async function readReadiness(tenantId: string, crm: RoninCrm): Promise<Readiness> {
  let lane: LaneStatus | null = null;
  let deliverability: NonNullable<RevenueReadiness['deliverability']> | undefined;
  try { lane = parseLaneStatus(await withTimeout(crm.outboundLaneStatus(), OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs, 'outbound_lane_status')); }
  catch (error) { logger.warn('outbound-dispatch', 'CRM lane status unreadable', { tenantId, error: msg(error) }); }
  try {
    const r = await withTimeout(crm.revenueReadiness(), OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs, 'revenue_readiness');
    // The client's fallback view means revenue_readiness itself could not be read: unreadable, not "no deliverability".
    if (r?.source === 'fallback') logger.warn('outbound-dispatch', 'CRM deliverability unreadable (revenue_readiness failed)', { tenantId, note: String(r.note ?? '').slice(0, 160) });
    // A null is the CRM's own read error (deliverabilityGate(env).catch(() => null)): unreadable, held, never a trip.
    else if (!r?.deliverability) logger.warn('outbound-dispatch', 'CRM deliverability unreadable (revenue_readiness answered null)', { tenantId });
    else deliverability = r.deliverability;
  } catch (error) { logger.warn('outbound-dispatch', 'CRM deliverability unreadable', { tenantId, error: msg(error) }); }
  recordLaneReadout(tenantId, lane ? lane.enabled : null);
  // A transient read error only HOLDS; outbound TRIPS only after DISPATCH_LIMITS.unreadableTripAfterMs of unbroken
  // unreadable readouts, at least unreadableReadoutsToTrip of them (durable count and start).
  const at = outboundNow();
  const health = recordReadoutHealth(tenantId, lane !== null && deliverability !== undefined, at);
  const since = health.since ? Date.parse(health.since) : null;
  return { at, lane, deliverability, unreadableStreak: health.streak, hold: dispatchHoldReason(lane, deliverability, { unreadableStreak: health.streak, unreadableSinceMs: since, nowMs: Date.parse(at) }) };
}

/** A G5 hold met outside the gates (before a submit): trip and halt, or hold, like the gate would. */
async function applyReadinessHold(tenantId: string, crm: RoninCrm, hold: DispatchHold, res: TenantTickResult): Promise<Step> {
  res.hold = hold.code;
  if (hold.trip) {
    tripOutbound(tenantId, `the CRM says sending is not safe: ${hold.text}`);
    res.halted = await haltIfNeeded(tenantId, crm);
  } else {
    recordDispatchHold(tenantId, hold.code, hold.text);
  }
  return 'stop';
}

/** Every APPROVED batch that has not expired, oldest first, as stored. */
function approvedBatches(tenantId: string, now: string): Array<{ batch: OutreachBatch; row: Row }> {
  ensureOutboundTables();
  const rows = getDb().prepare("SELECT * FROM ob_batches WHERE tenant_id = ? AND status = 'APPROVED' AND expires_at > ? ORDER BY created_at ASC, rowid ASC").all(tenantId, now) as Row[];
  const out: Array<{ batch: OutreachBatch; row: Row }> = [];
  for (const row of rows) {
    const batch = parseJson<OutreachBatch | null>(row.batch_json, null);
    if (batch && Array.isArray(batch.items)) out.push({ batch, row });
  }
  return out;
}

type Step = 'continue' | 'wait' | 'stop';

/** The batch's status column now (it is authoritative; the JSON is the frozen content). */
function batchStatus(tenantId: string, batchId: string): string {
  const row = getDb().prepare('SELECT status FROM ob_batches WHERE tenant_id = ? AND batch_id = ?').get(tenantId, batchId) as Row | undefined;
  return String(row?.status ?? '');
}

/** Waits that are just pacing (the next slot, the spacing, our own call in flight) are not shown as a hold. */
const PACING = new Set(['NOT_YET_PLANNED', 'SPACING', 'IN_FLIGHT']);

/** The CRM's answer for one key → the item's state. SENT only from a receipt with the message id. */
function applyAnswer(tenantId: string, batchId: string, itemId: string, answer: unknown, res: TenantTickResult): Step {
  const a = isObj(answer) ? answer : {};
  const status = String(a.status ?? '');
  const code = typeof a.code === 'string' && a.code.trim() ? a.code.trim() : null;
  switch (status) {
    case 'sent': {
      const receipt = isObj(a.receipt) ? a.receipt : {};
      const id = typeof receipt.provider_message_id === 'string' ? receipt.provider_message_id.trim() : '';
      if (receipt.provider !== undefined && receipt.provider !== 'gmail') {
        recordDispatchOutcome(tenantId, batchId, itemId, 'UNKNOWN', 'RECEIPT_NOT_FROM_THE_LANE', `the CRM named provider ${String(receipt.provider).slice(0, 40)}`);
        return 'continue';
      }
      if (!id) {
        // A "sent" nobody can prove: never SENT, never retried, and the owner is told (ledger DECISION, ALERT).
        recordDispatchOutcome(tenantId, batchId, itemId, 'UNKNOWN', 'RECEIPT_WITHOUT_MESSAGE_ID', 'the CRM said sent but gave no provider message id');
        return 'continue';
      }
      recordSentReceipt(tenantId, { batchId, itemId, providerMessageId: id, threadId: typeof receipt.thread_id === 'string' ? receipt.thread_id : null, sentAt: typeof receipt.sent_at === 'string' ? receipt.sent_at : typeof receipt.sent_at === 'number' ? new Date(receipt.sent_at < 1e12 ? receipt.sent_at * 1000 : receipt.sent_at).toISOString() : null });
      res.sent += 1;
      return 'continue';
    }
    case 'deferred': {
      // A definite answer: the unanswered-replay count resets, and the item is not asked again before retry_after_sec.
      const notBefore = retryAfterInstant(a.retry_after_sec);
      // IN_FLIGHT: another call holds the CRM's claim and its send may complete. The row stays REQUESTED (the same key
      // is asked again for its outcome; at expiry it becomes UNKNOWN, never "not sent").
      if (code === 'IN_FLIGHT') { recordInFlightAnswer(tenantId, batchId, itemId, notBefore); recordDispatchHold(tenantId, null); return 'wait'; }
      recordDispatchOutcome(tenantId, batchId, itemId, 'DEFERRED', code ?? 'DEFERRED', null, { notBefore });
      recordDispatchHold(tenantId, code === 'SPACING' ? null : code ?? 'DEFERRED');
      return 'wait';
    }
    case 'refused':
      // Terminal on the CRM side: never asked again.
      if (code === 'BATCH_EXPIRED') { recordDispatchOutcome(tenantId, batchId, itemId, 'NOT_SENT_EXPIRED', code); return 'continue'; }
      recordDispatchOutcome(tenantId, batchId, itemId, 'REFUSED', code ?? 'REFUSED');
      if (code && TRIP_CODES.has(code)) {
        tripOutbound(tenantId, `the CRM refused a send: ${code}`);
        return 'stop';
      }
      return 'continue';
    case 'failed':
      recordDispatchOutcome(tenantId, batchId, itemId, 'FAILED', code ?? 'FAILED');
      return 'continue';
    case 'unknown':
      recordDispatchOutcome(tenantId, batchId, itemId, 'UNKNOWN', code ?? 'CRM_UNKNOWN');
      return 'continue';
    case 'halted':
      // Terminal on the CRM side. LANE_DISABLED / WORKFLOW_STOPPED: the lane went off between our readout and the call.
      recordDispatchOutcome(tenantId, batchId, itemId, 'HALTED', code ?? 'BATCH_HALTED');
      if (code === 'LANE_DISABLED' || code === 'WORKFLOW_STOPPED') recordDispatchHold(tenantId, code);
      return 'stop';
    default:
      // An answer nobody can read: the row stays REQUESTED and the same key is replayed next tick.
      outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.dispatch.no-answer', detail: { batchId, itemId, why: 'unreadable answer', status: status.slice(0, 40) }, status: 'RETRY' });
      return 'stop';
  }
}

/** A BOOKING_REPLY whose threadRef is not a reply the CRM itself reported (an ingested CRM reply event) → its reason. */
function threadNotFromCrm(tenantId: string, item: OutreachItem): string | null {
  return item.kind === 'BOOKING_REPLY' && !crmReplyIngested(tenantId, item.threadRef) ? 'THREAD_NOT_FROM_CRM' : null;
}

/** One approved batch. Returns 'stop' when nothing more may be dispatched for this tenant this tick. */
async function dispatchBatch(tenantId: string, crm: RoninCrm, found: { batch: OutreachBatch; row: Row }, env: NodeJS.ProcessEnv, readiness: { get(): Promise<Readiness> }, res: TenantTickResult): Promise<Step> {
  const { batch, row } = found;
  const batchId = batch.batchId;
  ensureDispatchRows(tenantId, batchId, batch.items);
  const record = ensureDispatchBatch(tenantId, batchId, String(row.manifest_hash));
  const recomputed = outreachBatchManifestHash(batch);
  const approved = approvedBatchRecord(tenantId, batchId);
  if (recomputed !== String(row.manifest_hash) || !approved || approved.manifestHash !== recomputed) {
    recordDispatchHold(tenantId, 'BATCH_MANIFEST_MISMATCH', `batch ${batchId} no longer hashes to the hash its approval bound`);
    return 'continue';
  }
  // Every item must be able to go through the lane; the CRM validates the whole batch, so one that cannot refuses it
  // there. Solomon checks the same rules first and never hands such a batch over (the CRM is not called).
  if (record.submitState === 'PENDING') {
    const why = batch.items.map((it) => ({ it, why: itemSubmitBlocker(it, batch.senderIdentity) ?? threadNotFromCrm(tenantId, it) })).find((x) => x.why);
    const batchWhy = batchNotDispatchableReason(batch.items, batch.senderIdentity);
    if (why || batchWhy) {
      recordSubmitResult(tenantId, batchId, 'REFUSED', 'ITEM_NOT_DISPATCHABLE', { itemId: why?.it.itemId ?? null, why: why?.why ?? batchWhy, crmCalled: false }, 'REFUSED',
        why ? { [why.it.itemId]: { code: why.why!, detail: why.why === 'THREAD_NOT_FROM_CRM' ? `threadRef ${String(why.it.threadRef ?? '').slice(0, 128)} is not a reply the CRM reported` : null } } : {});
      return 'continue';
    }
    if (getOutboundControl(tenantId).state !== 'ARMED') return 'stop';
    // The exact unsubscribe link, against the CRM's own endpoint from its readout (the CRM refuses the whole batch for
    // one body without it). An unreadable readout knows no endpoint: G5 holds (and trips on the third in a row).
    const ready = await readiness.get();
    // The readout itself may have tripped outbound (the trailing stop, the CRM's breaker): then nothing is handed over.
    if (getOutboundControl(tenantId).state !== 'ARMED') { res.halted = await haltIfNeeded(tenantId, crm); return 'stop'; }
    if (!ready.lane || ready.hold?.trip) return applyReadinessHold(tenantId, crm, ready.hold ?? { code: 'LANE_UNREADABLE', trip: false, text: 'the CRM readout is unreadable' }, res);
    const prefix = ready.lane.unsubscribeUrlPrefix;
    const linkCodes: Record<string, { code: string; detail: string | null }> = {};
    for (const it of batch.items) {
      const r = itemNotDispatchableReason(it, batch.senderIdentity, prefix);
      if (r) linkCodes[it.itemId] = { code: r, detail: r === 'UNSUB_LINK_MISMATCH' ? `the body must carry ${unsubscribeLinkFor(prefix, String(it.unsubscribeToken))} as its own link` : null };
    }
    if (Object.keys(linkCodes).length) {
      // Each such item shows its own reason; the batch cannot be handed over without it (its hash binds every item).
      recordSubmitResult(tenantId, batchId, 'REFUSED', 'BATCH_HAS_UNDISPATCHABLE_ITEM', { items: Object.fromEntries(Object.entries(linkCodes).map(([k, v]) => [k, v.code])), unsubscribeUrlPrefix: prefix, crmCalled: false }, 'REFUSED', linkCodes);
      return 'continue';
    }
    try {
      const answer = await withTimeout(crm.outboundBatchSubmit({
        batchId, manifestHash: recomputed, sealed: sealedBatch(batch) as unknown as Record<string, unknown>,
        approval: { approvalId: approved.approvalId, approvedBy: String(row.approved_by ?? approved.approvedBy), approvedAt: String(row.approved_at ?? '') },
      }), OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs, 'outbound_batch_submit');
      const status = isObj(answer) ? String(answer.status ?? '') : '';
      const code = isObj(answer) && typeof answer.code === 'string' ? answer.code : null;
      if (status === 'ACCEPTED' && isObj(answer) && Number(answer.items) === batch.items.length) recordSubmitResult(tenantId, batchId, 'ACCEPTED', null, { manifestHash: recomputed, items: batch.items.length });
      else if (status === 'HALTED') recordSubmitResult(tenantId, batchId, 'REFUSED', 'BATCH_HALTED', { manifestHash: recomputed }, 'HALTED');
      else if (status === 'REFUSED' && code && SUBMIT_RETRY_CODES.has(code)) {
        // The CRM stored nothing and the owner can fix this (the sender, the account): hold, offer it again next tick.
        recordDispatchHold(tenantId, code, isObj(answer) ? String(answer.reason ?? '').slice(0, 200) : null);
        return 'stop';
      } else if (status) {
        const refusedCode = code ?? (status === 'ACCEPTED' ? 'ITEM_COUNT_MISMATCH' : status);
        const reason = isObj(answer) ? String(answer.reason ?? '').slice(0, 300) : '';
        // The CRM's checkSealed names the item it refused the batch for: that tile shows the CRM's code and reason;
        // the rest keep the batch's code (nothing of this batch was stored by the CRM).
        const named = isObj(answer) && typeof answer.item_id === 'string' && batch.items.some((it) => it.itemId === answer.item_id) ? String(answer.item_id) : null;
        recordSubmitResult(tenantId, batchId, 'REFUSED', refusedCode, { manifestHash: recomputed, reason: reason || null, itemId: named }, 'REFUSED', named ? { [named]: { code: refusedCode, detail: reason || null } } : {});
      }
      else throw new Error('SUBMIT_UNREADABLE');
      res.submitted.push(batchId);
    } catch (error) {
      // Not answered: nothing is sent; the same (batch, hash) is offered again next tick (idempotent CRM-side).
      recordDispatchHold(tenantId, 'SUBMIT_FAILED', msg(error).slice(0, 200));
      return 'stop';
    }
  }
  if (readDispatchBatch(tenantId, batchId)?.submitState !== 'ACCEPTED') return 'continue';

  const cfgRead = getOutboundConfig(tenantId);
  const mailboxes = cfgRead.config?.mailboxes ?? [];
  const items = new Map<string, OutreachItem>(batch.items.map((it) => [it.itemId, it]));
  for (const drow of readDispatchRows(tenantId, batchId)) {
    if (DISPATCH_TERMINAL.has(drow.state)) continue;
    const item = items.get(drow.itemId);
    if (!item) { recordDispatchOutcome(tenantId, batchId, drow.itemId, 'REFUSED', 'ITEM_NOT_IN_BATCH'); continue; }
    const now = outboundNow();
    // Strictly in batch order: an item whose slot has not come yet holds every later one (no CRM read for it either).
    const planned = Date.parse(String(item.plannedAt ?? ''));
    if (Number.isFinite(planned) && Date.parse(now) < planned && Date.parse(now) < Date.parse(batch.expiresAt)) {
      if (drow.state !== 'REQUESTED') { recordDispatchHold(tenantId, null); return 'wait'; }
    }
    // The CRM's retry_after for this item: no call (and no readout) before it has passed. The hold it set stays shown.
    const notBefore = Date.parse(String(drow.notBefore ?? ''));
    if (Number.isFinite(notBefore) && Date.parse(now) < notBefore && Date.parse(now) < Date.parse(batch.expiresAt)) return 'wait';
    const ready = await readiness.get();
    const control = getOutboundControl(tenantId);
    const sync = readCrmSync(tenantId);
    const mailbox = mailboxes.find((m) => m.mailboxId === item.mailboxId) ?? null;
    const usage = mailbox ? mailboxUsage(tenantId, mailbox.mailboxId, mailbox.timezone ?? cfgRead.timezone, now, item.itemId) : { sentToday: Number.POSITIVE_INFINITY, lastSendAt: null };
    const ineligible = itemIneligibleReason(item, loadEligibilityContext(tenantId, now, undefined, { excludeBatchId: batchId }));
    const verdict = evaluateDispatchGates({
      now,
      flagOn: env.SOLOMON_OUTBOUND_DISPATCH === '1',
      control: control.state,
      batch: { status: batchStatus(tenantId, batchId), storedHash: String(row.manifest_hash), recomputedHash: recomputed, approvedHash: approved.manifestHash, submitState: readDispatchBatch(tenantId, batchId)?.submitState ?? null, expiresAt: batch.expiresAt },
      item: { plannedAt: item.plannedAt, fromAddress: item.fromAddress ?? null, mailboxAddress: mailbox?.address ?? null, notDispatchable: itemNotDispatchableReason(item, batch.senderIdentity, ready.lane?.unsubscribeUrlPrefix ?? null) ?? threadNotFromCrm(tenantId, item) },
      laneSender: ready.lane?.sender ?? null,
      readiness: { at: ready.at, hold: ready.hold },
      ineligible,
      sync: { suppOkAt: sync.suppOkAt, outboxPending: outboxPendingCount(tenantId), eventsOkAt: sync.eventsOkAt, eventsHeld: sync.eventsHeldId },
      mailbox: { sentToday: usage.sentToday, cap: mailbox?.dailyCap ?? 0, lastSendAt: usage.lastSendAt, spacingSec: mailbox?.minSpacingSec ?? 0 },
      state: drow.state,
      replays: drow.replays,
      notBefore: drow.notBefore,
      inFlight: inFlight.has(tenantId),
    });
    if (!verdict.ok) {
      res.hold = verdict.code;
      switch (verdict.effect) {
        case 'STOP':
          if (verdict.gate === 'G2') res.halted = await haltIfNeeded(tenantId, crm);
          return 'stop';
        case 'TRIP':
          tripOutbound(tenantId, `the CRM says sending is not safe: ${verdict.text ?? verdict.code}`);
          res.halted = await haltIfNeeded(tenantId, crm);
          return 'stop';
        case 'HOLD':
          recordDispatchHold(tenantId, verdict.code, verdict.text ?? null);
          return 'stop';
        case 'WAIT':
          recordDispatchHold(tenantId, PACING.has(verdict.code) ? null : verdict.code);
          return 'wait';
        case 'REFUSE_ITEM':
          // A REQUESTED row's earlier call may have gone out: it is never called again, and never called "refused".
          recordDispatchOutcome(tenantId, batchId, drow.itemId, drow.state === 'REQUESTED' ? 'UNKNOWN' : 'REFUSED', verdict.code, verdict.text ?? null);
          continue;
        case 'EXPIRE_ITEM':
          recordDispatchOutcome(tenantId, batchId, drow.itemId, drow.state === 'REQUESTED' ? 'UNKNOWN' : 'NOT_SENT_EXPIRED', drow.state === 'REQUESTED' ? 'EXPIRED_IN_FLIGHT' : 'BATCH_EXPIRED');
          continue;
        case 'UNKNOWN_ITEM':
          recordDispatchOutcome(tenantId, batchId, drow.itemId, 'UNKNOWN', verdict.code);
          continue;
        default:
          continue;
      }
    }
    res.hold = null;
    recordDispatchHold(tenantId, null);
    const step = await callDispatch(tenantId, crm, batchId, drow, res);
    if (step !== 'continue') return step;
  }
  return 'continue';
}

/** G11 + REQUESTED-before-call + the call. A throw or timeout leaves REQUESTED: the same key is replayed next tick. */
async function callDispatch(tenantId: string, crm: RoninCrm, batchId: string, drow: DispatchRow, res: TenantTickResult): Promise<Step> {
  if (inFlight.has(tenantId)) return 'wait';
  // The local half of the stop latency: the gates read the control synchronously just before this (no event-loop
  // turn in between, so no stop can commit in between); read once more before REQUESTED is committed.
  if (getOutboundControl(tenantId).state !== 'ARMED') { res.halted = await haltIfNeeded(tenantId, crm); return 'stop'; }
  inFlight.add(tenantId);
  try {
    if (!markDispatchRequested(tenantId, batchId, drow.itemId)) return 'stop';
    res.calls += 1;
    let answer: unknown;
    try {
      answer = await withTimeout(crm.outboundDispatch(batchId, drow.itemId), OUTBOUND_DISPATCH_DEFAULTS.crmCallTimeoutMs, 'outbound_dispatch');
    } catch (error) {
      outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.dispatch.no-answer', detail: { batchId, itemId: drow.itemId, error: msg(error).slice(0, 200), next: 'the same key is replayed next tick; the CRM answer decides' }, status: 'RETRY' });
      return 'stop';
    }
    const step = applyAnswer(tenantId, batchId, drow.itemId, answer, res);
    // An answer that tripped outbound (a BOUNCE_RATE / SENDER_BLOCKED refusal) halts the CRM in the same tick.
    if (getOutboundControl(tenantId).state !== 'ARMED') { inFlight.delete(tenantId); res.halted = await haltIfNeeded(tenantId, crm); return 'stop'; }
    return step;
  } finally {
    inFlight.delete(tenantId);
  }
}

async function runTenant(tenantId: string, crm: RoninCrm, env: NodeJS.ProcessEnv): Promise<TenantTickResult> {
  const res: TenantTickResult = { tenantId, events: null, suppressions: { in: 0, out: 0, pulled: false }, submitted: [], calls: 0, sent: 0, hold: null, halted: false, error: null };
  try {
    subscribe(tenantId);
    ensureCrmSync(tenantId);
    res.events = await pullEvents(tenantId, crm);
    res.suppressions = await syncSuppressions(tenantId, crm);
    // Expiry is final whatever the control says: what never went out is NOT_SENT_EXPIRED, a call without its answer UNKNOWN.
    expireDispatch(tenantId);
    if (getOutboundControl(tenantId).state !== 'ARMED') {
      res.halted = await haltIfNeeded(tenantId, crm);
      return res;
    }
    const now = outboundNow();
    const batches = approvedBatches(tenantId, now);
    if (!batches.length) { recordDispatchHold(tenantId, null); return res; }
    // G5: read once per tick, and only when an item is actually due.
    let cached: Readiness | null = null;
    const readiness = {
      get: async (): Promise<Readiness> => {
        if (cached) return cached;
        cached = await readReadiness(tenantId, crm);
        // Through checkAndTripOutbound first: the local trailing stop, and the CRM's own breaker / verifier (a sender
        // pause never trips, it only holds in G5). An unreadable readout (a null deliverability included) is G5's: held,
        // tripped only after 15 min unbroken; the trailing stop sees no CRM readout at all then, never a null.
        const d = cached.deliverability;
        if (d === undefined) checkAndTripOutbound(tenantId);
        else checkAndTripOutbound(tenantId, d);
        return cached;
      },
    };
    for (const found of batches) {
      const step = await dispatchBatch(tenantId, crm, found, env, readiness, res);
      if (step === 'stop' || step === 'wait') break;
    }
  } catch (error) {
    res.error = msg(error);
    logger.warn('outbound-dispatch', 'Dispatch tick failed for a tenant; nothing more is sent this tick', { tenantId, error: res.error });
  }
  return res;
}

async function runTick(env: NodeJS.ProcessEnv, tenants: () => string[]): Promise<DispatchTickResult> {
  if (env.SOLOMON_OUTBOUND_DISPATCH !== '1') return { skipped: 'OFF', tenants: [] };
  if (tickRunning) return { skipped: 'TICK_RUNNING', tenants: [] };
  tickRunning = true;
  try {
    const out: TenantTickResult[] = [];
    let list: string[] = [];
    try { list = tenants(); } catch (error) { logger.warn('outbound-dispatch', 'Could not list tenants', { error: msg(error) }); }
    for (const tenantId of list) {
      const crm = resolveCrmFn(tenantId);
      if (!crm) continue;
      out.push(await runTenant(tenantId, crm, env));
    }
    return { skipped: null, tenants: out };
  } finally {
    tickRunning = false;
  }
}

/**
 * Start the dispatch lane. Gated on env.SOLOMON_OUTBOUND_DISPATCH === '1' (G1). autoStart:false starts no timer (tests
 * drive tick() directly). A second start replaces the first.
 */
export function startOutboundDispatch(options: { env?: NodeJS.ProcessEnv; deps?: OutboundDispatchDeps; intervalMs?: number; firstDelayMs?: number; autoStart?: boolean } = {}): OutboundDispatch {
  const env = options.env ?? process.env;
  if (env.SOLOMON_OUTBOUND_DISPATCH !== '1') {
    return { started: false, reason: OFF_REASON, tick: async () => ({ skipped: 'OFF', tenants: [] }), haltNow: async () => false, stop: () => {} };
  }
  active?.stop();
  const deps = options.deps ?? {};
  resolveCrmFn = deps.resolveCrm ?? ((t) => resolveRoninCrm(t));
  const tenants = deps.tenants ?? listConfiguredTenants;
  setOutboundDispatchRunning(true);
  try { for (const t of tenants()) subscribe(t); } catch { /* the first tick subscribes */ }
  const envInterval = Number(env.SOLOMON_OUTBOUND_DISPATCH_TICK_MS);
  const every = Math.max(OUTBOUND_DISPATCH_DEFAULTS.minIntervalMs, Number.isFinite(envInterval) && envInterval > 0 ? envInterval : options.intervalMs ?? OUTBOUND_DISPATCH_DEFAULTS.intervalMs);
  const firstDelay = Math.max(0, options.firstDelayMs ?? OUTBOUND_DISPATCH_DEFAULTS.firstDelayMs);
  let first: ReturnType<typeof setTimeout> | null = null;
  let interval: ReturnType<typeof setInterval> | null = null;
  const loop = (): void => { void runTick(env, tenants).catch((error) => logger.warn('outbound-dispatch', 'Dispatch tick failed', { error: msg(error) })); };
  if (options.autoStart !== false) {
    first = setTimeout(() => { first = null; loop(); interval = setInterval(loop, every); interval.unref?.(); }, firstDelay);
    first.unref?.();
  }
  const stopTimers = (): void => {
    if (first) clearTimeout(first);
    if (interval) clearInterval(interval);
    first = null;
    interval = null;
  };
  const handle = {
    stop: (): void => {
      stopTimers();
      for (const off of listeners.values()) off();
      listeners.clear();
      seenControl.clear();
      setOutboundDispatchRunning(false);
    },
  };
  active = handle;
  logger.info('outbound-dispatch', 'Outbound dispatch lane is on (the CRM sends; every item passes gates G1–G11)', { everyMs: every, firstDelayMs: firstDelay, autoStart: options.autoStart !== false });
  return {
    started: true,
    reason: null,
    tick: () => runTick(env, tenants),
    haltNow: (tenantId: string) => haltIfNeeded(tenantId),
    stop: () => { handle.stop(); if (active === handle) active = null; },
  };
}

/** Test seam: forget timers, listeners and in-flight state. */
export function __resetOutboundDispatchForTests(): void {
  active?.stop();
  active = null;
  tickRunning = false;
  inFlight.clear();
  haltInFlight.clear();
  haltAttempts.clear();
  for (const off of listeners.values()) off();
  listeners.clear();
  seenControl.clear();
  resolveCrmFn = (t) => resolveRoninCrm(t);
  setOutboundDispatchRunning(false);
}
