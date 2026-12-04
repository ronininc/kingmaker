// OUTBOUND DISPATCH STORE — Solomon's side of the CRM dispatch lane (slice3-plan §3.3, §4, §7, §8): the item state
// machine, the CRM sync cursors, the suppression outbox, and the pure gates every dispatch call must pass.
//
// The CRM is the only sender. Solomon builds no transport: it hands the CRM the sealed batch the owner approved
// and asks it to send one item at a time (runtime/outbound-dispatch.ts, outside this folder, makes those calls).
// This module never calls anything; it stores, and it decides.
//
// Item states, key (tenant, batch, item) — the CRM's idempotency key is batchId:itemId:
//   PENDING → REQUESTED (committed BEFORE the CRM call) → SENT | DEFERRED | REFUSED | FAILED | UNKNOWN | HALTED |
//   NOT_SENT_EXPIRED. A REQUESTED row after a crash or a timeout is replayed with the same key on the next tick: the
//   CRM's answer is authoritative and a replay makes no second send. UNKNOWN ("may have been sent: check Sent")
//   counts toward caps and spacing and is never retried. SENT is written ONLY from a receipt that carries the
//   provider message id (attribution-ledger SENT_REQUIRES_TRANSPORT_RECEIPT); any later receipt for the key turns
//   a non-SENT row into SENT, since a receipt is the ground truth.
//
// Gates (evaluateDispatchGates, pure; every one fails closed and everything defaults OFF):
//   G1 flag on · G2 ARMED · G3 approved, the stored JSON re-hashes to the hash the approval bound, submitted and
//   ACCEPTED by the CRM, item dispatchable · G4 plannedAt ≤ now < expiresAt and fromAddress = the config mailbox =
//   the lane sender · G5 a CRM readout ≤ 5 min old with no hold (dispatchHoldReason) · G6 the approval-time re-screen
//   still passes · G7 suppression pull ≤ 15 min old and the outbox empty · G8 event pull ≤ 15 min old and the cursor
//   not held · G9 per mailbox SENT+UNKNOWN today < min(cap, 50) and the last send ≥ max(spacing, 60 s) ago ·
//   G10 the row's state allows a call · G11 one call in flight per tenant.
import type { OutboundSnapshotWire } from '../../../../contracts/outbound-wire.js';
import { getDb } from '../../storage/db.js';
import type { RevenueReadiness } from '../revenue-operator.js';
import { appendOutboundEvent } from './attribution-ledger.js';
import type { OutboundControlState } from './control.js';
import { isValidTimeZone, localDateOf, localWallTimeMs, startOfLocalDay } from './local-time.js';
import { UNSUBSCRIBE_TOKEN_RE, type OutreachItem, type SenderIdentity } from './outreach-batch.js';
import { ensureOutboundTables, outboundLedger, outboundNow, outboundTransaction, parseJson, requireTenant, str, type Row } from './store.js';
import { CRM_SUPPRESSION_SOURCE, normalizeAddress } from './suppression.js';

export type DispatchState = 'PENDING' | 'REQUESTED' | 'SENT' | 'DEFERRED' | 'REFUSED' | 'FAILED' | 'UNKNOWN' | 'NOT_SENT_EXPIRED' | 'HALTED';
export const DISPATCH_STATES: readonly DispatchState[] = ['PENDING', 'REQUESTED', 'SENT', 'DEFERRED', 'REFUSED', 'FAILED', 'UNKNOWN', 'NOT_SENT_EXPIRED', 'HALTED'];
/** No call is ever made for a row in one of these states again (a receipt may still turn one into SENT). */
export const DISPATCH_TERMINAL: ReadonlySet<DispatchState> = new Set(['SENT', 'REFUSED', 'FAILED', 'UNKNOWN', 'NOT_SENT_EXPIRED', 'HALTED']);

/** The state machine. Every write is a guarded UPDATE from one of these `from` states. */
export const DISPATCH_TRANSITIONS: Readonly<Record<DispatchState, readonly DispatchState[]>> = {
  // FAILED / UNKNOWN from PENDING or DEFERRED only on the CRM's own word (its event feed): conservative, never retried.
  PENDING: ['REQUESTED', 'REFUSED', 'FAILED', 'UNKNOWN', 'HALTED', 'NOT_SENT_EXPIRED', 'SENT'],
  DEFERRED: ['REQUESTED', 'REFUSED', 'FAILED', 'UNKNOWN', 'HALTED', 'NOT_SENT_EXPIRED', 'SENT'],
  REQUESTED: ['REQUESTED', 'SENT', 'DEFERRED', 'REFUSED', 'FAILED', 'UNKNOWN', 'HALTED', 'NOT_SENT_EXPIRED'],
  UNKNOWN: ['SENT'],
  REFUSED: ['SENT'],
  FAILED: ['SENT'],
  // "Not sent" is Solomon's view; the CRM's later word that it may have been (its unknown event) is more truthful.
  HALTED: ['SENT', 'UNKNOWN'],
  NOT_SENT_EXPIRED: ['SENT', 'UNKNOWN'],
  SENT: [],
};

export const DISPATCH_LIMITS = {
  /** G7/G8: a pull older than this holds dispatch (review-gaps #3, #6). */
  pullFreshMs: 15 * 60_000,
  /** G5: the CRM readout must be at most this old. */
  readinessFreshMs: 5 * 60_000,
  /** A REQUESTED row asked this many times in a row WITHOUT any answer becomes UNKNOWN (never retried again). Any
   *  answer from the CRM (deferred, refused, sent …) resets the count: it measures silence, not routine deferrals. */
  maxReplays: 5,
  /**
   * G5: an unreadable CRM readout only HOLDS (fail-closed, and nothing is lost). Outbound TRIPS (which halts the CRM's
   * batches for the day) only when the readouts have been unreadable without a break for at least
   * unreadableTripAfterMs AND at least unreadableReadoutsToTrip times in a row. Any readable readout resets both.
   */
  unreadableReadoutsToTrip: 3,
  unreadableTripAfterMs: 15 * 60_000,
  /** The longest retry_after_sec honoured from a CRM deferral (a longer one waits this long, then asks again). */
  maxRetryAfterSec: 24 * 3600,
  /** G5: the lane's own trailing bounce, judged once its window has 20 sends. */
  laneMaxBounceRate: 0.03,
  laneMinBounceWindow: 20,
  /** G9: the planner's hard limits, re-checked at send time. */
  hardMaxPerMailbox: 50,
  hardMinSpacingSec: 60,
} as const;

/** Codes the board explains and the tick records as the tenant's hold. */
export type DispatchHoldCode = string;

// ── is the process running the dispatch lane? (the snapshot's dispatch.enabled; no env read here) ─────────────
let running = false;
/** Set by startOutboundDispatch when SOLOMON_OUTBOUND_DISPATCH=1 started it; cleared on stop. */
export function setOutboundDispatchRunning(on: boolean): void { running = on === true; }
export function outboundDispatchRunning(): boolean { return running; }

// ── pure: the lane readout, the hold, dispatchability, the gates ───────────────────────────────────────────
export interface LaneStatus {
  enabled: boolean;
  workflowState: string;
  sender: string | null;
  dailyCap: number;
  minSpacingSec: number;
  maxBounceRate: number;
  laneSentToday: number;
  sharedSentToday: number;
  sharedCap: number;
  bounce: { bounced: number; window: number };
  /** The CRM's account-wide 8% breaker (lane-v1 breaker_tripped). */
  breakerTripped: boolean;
  senderPausedUntil: string | null;
  senderBlocked: boolean;
  verifier: { configured: boolean; provider: string | null };
  verifyCapLeft: number;
  /** The CRM's business day the lane counts in (informational). */
  day: string | null;
  /** The CRM's own unsubscribe endpoint (lane-v1 unsubscribe_url_prefix): every body's link must be it + the item token. */
  unsubscribeUrlPrefix: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Strict: a missing or mistyped field throws LANE_STATUS_UNREADABLE (a readout that cannot be read is no readout). */
export function parseLaneStatus(raw: unknown): LaneStatus {
  const bad = (field: string): never => { throw new Error(`LANE_STATUS_UNREADABLE: ${field}`); };
  if (!isObj(raw)) return bad('not an object');
  if (raw.schema !== 'lane-v1') bad('schema');
  const bool = (k: string, v: unknown = raw[k]): boolean => (typeof v === 'boolean' ? v : bad(k));
  const num = (k: string, v: unknown = raw[k]): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : bad(k));
  const bounce = isObj(raw.bounce) ? raw.bounce : bad('bounce');
  const verifier = isObj(raw.verifier) ? raw.verifier : bad('verifier');
  const paused = raw.sender_paused_until;
  if (paused !== null && typeof paused !== 'string' && typeof paused !== 'number') bad('sender_paused_until');
  if (raw.sender !== null && typeof raw.sender !== 'string') bad('sender');
  if (typeof raw.workflow_state !== 'string') bad('workflow_state');
  const prefix = raw.unsubscribe_url_prefix;
  if (typeof prefix !== 'string' || !prefix || /[\s\u0000-\u001f\u007f]/.test(prefix)) bad('unsubscribe_url_prefix');
  let prefixUrl: URL | null = null;
  try { prefixUrl = new URL(String(prefix)); } catch { prefixUrl = null; }
  if (!prefixUrl || prefixUrl.protocol !== 'https:' || !prefixUrl.hostname || prefixUrl.username || prefixUrl.password) bad('unsubscribe_url_prefix');
  return {
    enabled: bool('enabled'),
    workflowState: String(raw.workflow_state),
    sender: raw.sender == null ? null : normalizeAddress(String(raw.sender)),
    dailyCap: num('daily_cap'),
    minSpacingSec: num('min_spacing_sec'),
    maxBounceRate: num('max_bounce_rate'),
    laneSentToday: num('lane_sent_today'),
    sharedSentToday: num('shared_sent_today'),
    sharedCap: num('shared_cap'),
    bounce: { bounced: num('bounce.bounced', bounce.bounced), window: num('bounce.window', bounce.window) },
    breakerTripped: bool('breaker_tripped'),
    senderPausedUntil: paused == null || paused === '' || paused === 0 ? null : String(paused),
    senderBlocked: bool('sender_blocked'),
    verifier: { configured: bool('verifier.configured', verifier.configured), provider: verifier.provider == null ? null : String(verifier.provider) },
    verifyCapLeft: num('verify_cap_left'),
    day: typeof raw.day === 'string' ? raw.day : null,
    unsubscribeUrlPrefix: String(prefix),
  };
}

/** The exact unsubscribe link the CRM serves for this token (the same form as its List-Unsubscribe header). */
export function unsubscribeLinkFor(prefix: string, token: string): string { return `${prefix}${encodeURIComponent(token)}`; }

export interface DispatchHold { code: DispatchHoldCode; trip: boolean; text: string }

/**
 * Pure. Why the CRM readout forbids a dispatch right now, or null. Stricter than sendsHoldReason (T10): an unknown
 * breaker (null) refuses and the lane's own bounce window is judged. A deliverability danger TRIPS outbound (the
 * owner reads the reason back to re-arm): the verifier, the breaker, the lane's bounce rate, a blocked sender.
 * These only HOLD, and dispatch carries on by itself once they clear: the lane switched off or the CRM's workflow not
 * running (the lane is off by default: arming it is the owner's second key, in a CRM admin session); a sender pause
 * (a Gmail 429 pauses it for minutes; dispatch waits until sender_paused_until has passed); and an unreadable
 * readout, until it has been unreadable without a break for DISPATCH_LIMITS.unreadableTripAfterMs and at least
 * DISPATCH_LIMITS.unreadableReadoutsToTrip times in a row (`unreadableStreak`, `unreadableSinceMs`).
 *
 * Unreadable = `lane` null, or `d` null or undefined: the CRM's revenue_readiness turns its own read error into
 * `deliverability: null` (deliverabilityGate(env).catch(() => null)), so a null is a read error, not a verdict. The
 * lane readout carries the breaker and the verifier strictly, so nothing is lost by holding on it.
 */
export function dispatchHoldReason(lane: LaneStatus | null, d: RevenueReadiness['deliverability'] | undefined, o: { unreadableStreak?: number; unreadableSinceMs?: number | null; nowMs?: number } = {}): DispatchHold | null {
  if (!lane || !d) {
    const streak = Math.max(1, Math.floor(Number(o.unreadableStreak) || 1));
    const since = Number(o.unreadableSinceMs);
    const now = Number(o.nowMs);
    // Without a known start (or a clock) the time rule cannot be met: it holds, never trips.
    const failingMs = Number.isFinite(since) && Number.isFinite(now) ? Math.max(0, now - since) : 0;
    const minutes = Math.floor(failingMs / 60_000);
    const trip = streak >= DISPATCH_LIMITS.unreadableReadoutsToTrip && failingMs >= DISPATCH_LIMITS.unreadableTripAfterMs;
    const limit = `outbound stops after ${DISPATCH_LIMITS.unreadableTripAfterMs / 60_000} min and ${DISPATCH_LIMITS.unreadableReadoutsToTrip} readouts in a row`;
    return { code: 'LANE_UNREADABLE', trip, text: trip
      ? `the CRM readout has been unreadable for ${minutes} min (${streak} readouts in a row)`
      : `the CRM readout is unreadable (${streak} in a row, for ${minutes} min; ${limit})` };
  }
  if (d.verifierConfigured !== true || lane.verifier.configured !== true) return { code: 'VERIFIER_NOT_CONFIGURED', trip: true, text: 'the email verifier is not configured, so addresses cannot be checked before they are mailed' };
  if (d.breakerTripped !== false || lane.breakerTripped !== false) return { code: 'BREAKER_NOT_CLEAR', trip: true, text: d.breakerTripped === true || lane.breakerTripped === true ? 'the bounce breaker is tripped' : 'the CRM cannot say whether its bounce breaker is clear' };
  const { bounced, window } = lane.bounce;
  if (window >= DISPATCH_LIMITS.laneMinBounceWindow && bounced / window > DISPATCH_LIMITS.laneMaxBounceRate) {
    return { code: 'LANE_BOUNCE_RATE', trip: true, text: `the CRM lane's bounce is ${bounced}/${window}, above ${DISPATCH_LIMITS.laneMaxBounceRate * 100}%` };
  }
  if (lane.senderBlocked) return { code: 'SENDER_BLOCKED', trip: true, text: 'the CRM reports the sending account was blocked' };
  const paused = lane.senderPausedUntil ?? d.sendPausedUntil ?? null;
  if (paused) {
    const until = Date.parse(paused);
    // An unreadable pause time holds (never "not paused"); a pause that has ended no longer holds.
    if (!Number.isFinite(until) || o.nowMs === undefined || until > o.nowMs) return { code: 'SENDER_PAUSED', trip: false, text: `the sender is paused until ${paused}` };
  }
  if (lane.enabled !== true) return { code: 'LANE_OFF', trip: false, text: 'the CRM dispatch lane is switched off (it is switched on only in the CRM admin)' };
  if (lane.workflowState !== 'active') return { code: 'WORKFLOW_STOPPED', trip: false, text: 'the CRM revenue workflow is not running' };
  return null;
}

/**
 * Pure. Why this frozen item cannot go through the CRM lane, or null (§3.2: who sends and the working opt-out are
 * hashed). The structural part (itemSubmitBlocker) mirrors the CRM's own submit validation (worker/solomon-outbound.ts
 * checkSealed), so Solomon never hands over a batch the CRM must refuse. On top: the body's unsubscribe link must be
 * exactly the CRM's endpoint for this token (`unsubscribePrefix`, from the lane readout). An unknown prefix fails
 * closed (UNSUB_PREFIX_UNKNOWN); a different link is UNSUB_LINK_MISMATCH, a per-item reason the owner sees.
 */
export function itemNotDispatchableReason(item: OutreachItem, s: SenderIdentity, unsubscribePrefix?: string | null): string | null {
  const structural = itemSubmitBlocker(item, s);
  if (structural) return structural;
  if (!unsubscribePrefix) return 'UNSUB_PREFIX_UNKNOWN';
  if (!bodyCarriesLink(String(item.body ?? ''), unsubscribeLinkFor(unsubscribePrefix, String(item.unsubscribeToken)))) return 'UNSUB_LINK_MISMATCH';
  return null;
}

const escapeRe = (v: string): string => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** The link stands as its own link in the body (the CRM's rule): not merely the token, not inside another URL. */
export function bodyCarriesLink(body: string, link: string): boolean {
  return new RegExp(`(^|[\\s<("'])${escapeRe(link)}($|[\\s>)"'.,;])`).test(body);
}

const VALID_EMAIL_RE = /^[^\s@<>"(),;:]+@[^\s@<>"(),;:]+\.[^\s@<>"(),;:]+$/;
const HEADER_BREAK_RE = /[\r\n\u0000-\u0008\u000b-\u001f\u007f]/;
const ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

/**
 * Pure. The item rules the CRM's submit enforces (worker/solomon-outbound.ts checkSealed, in its order) for the WHOLE
 * batch: one failing item refuses the batch there, so Solomon never hands such a batch over.
 */
export function itemSubmitBlocker(item: OutreachItem, s: SenderIdentity): string | null {
  if (!ITEM_ID_RE.test(String(item.itemId ?? ''))) return 'BAD_ITEM_ID';
  if (item.kind !== 'FIRST_TOUCH' && item.kind !== 'BOOKING_REPLY') return 'UNKNOWN_KIND';
  const to = String(item.to ?? '');
  if (!VALID_EMAIL_RE.test(to) || HEADER_BREAK_RE.test(to)) return 'BAD_TO';
  if (!normalizeAddress(item.fromAddress ?? '')) return 'NO_FROM_ADDRESS';
  if (to.trim().toLowerCase() === String(item.fromAddress ?? '').trim().toLowerCase()) return 'TO_IS_THE_SENDER';
  const token = String(item.unsubscribeToken ?? '');
  if (!UNSUBSCRIBE_TOKEN_RE.test(token)) return 'NO_UNSUBSCRIBE_TOKEN';
  const subject = String(item.subject ?? '');
  if (!subject.trim() || subject.length > 998 || HEADER_BREAK_RE.test(subject)) return 'BAD_SUBJECT';
  const body = String(item.body ?? '');
  if (!body.trim()) return 'BAD_BODY';
  if (body.length > 100_000) return 'BODY_TOO_LONG';
  if (!String(s?.postalAddress ?? '').trim() || !body.includes(String(s.postalAddress).trim())) return 'NO_POSTAL_ADDRESS';
  if (!String(s?.unsubscribeLine ?? '').trim() || !body.includes(String(s.unsubscribeLine).trim())) return 'NO_UNSUBSCRIBE_LINE';
  if (!body.includes(token)) return 'NO_UNSUBSCRIBE_LINK';
  if (item.kind === 'BOOKING_REPLY' && (!String(item.threadRef ?? '').trim() || String(item.threadRef).length > 128)) return 'NO_THREAD_REF';
  // The CRM accepts no plannedAt; Solomon dispatches strictly by slot, so it needs one.
  if (!Number.isFinite(Date.parse(String(item.plannedAt ?? '')))) return 'NO_SLOT';
  return null;
}

export type GateId = 'G1' | 'G2' | 'G3' | 'G4' | 'G5' | 'G6' | 'G7' | 'G8' | 'G9' | 'G10' | 'G11';
/**
 * What a failed gate does: STOP the tenant's loop (flag off, not ARMED); HOLD it and show why; TRIP outbound;
 * WAIT for a later tick (this item, and every later one, since items go strictly in batch order); REFUSE_ITEM or
 * EXPIRE_ITEM (terminal for this item, the loop moves on); UNKNOWN_ITEM (replayed too often); SKIP (already final).
 */
export type GateEffect = 'STOP' | 'HOLD' | 'TRIP' | 'WAIT' | 'REFUSE_ITEM' | 'EXPIRE_ITEM' | 'UNKNOWN_ITEM' | 'SKIP';
export type GateVerdict = { ok: true } | { ok: false; gate: GateId; code: string; effect: GateEffect; text?: string };

export interface DispatchGateInput {
  now: string;
  /** G1: SOLOMON_OUTBOUND_DISPATCH === '1'. */
  flagOn: boolean;
  /** G2: read immediately before the call. */
  control: OutboundControlState;
  /** G3. */
  batch: { status: string; storedHash: string; recomputedHash: string; approvedHash: string | null; submitState: string | null; expiresAt: string };
  /** G3 / G4. `notDispatchable` is itemNotDispatchableReason. `mailboxAddress` is the config mailbox the item's mailboxId names. */
  item: { plannedAt: string | null; fromAddress: string | null; mailboxAddress: string | null; notDispatchable: string | null };
  /** G4: the CRM lane's sender (outbound_lane_status.sender). */
  laneSender: string | null;
  /** G5: when the readout was taken and what it said. */
  readiness: { at: string | null; hold: DispatchHold | null };
  /** G6: itemIneligibleReason. */
  ineligible: string | null;
  /** G7 / G8. */
  sync: { suppOkAt: string | null; outboxPending: number; eventsOkAt: string | null; eventsHeld: string | null };
  /** G9: SENT + UNKNOWN (+ another item in flight) today for this mailbox, and the last of them. */
  mailbox: { sentToday: number; cap: number; lastSendAt: string | null; spacingSec: number };
  /** G10. `replays`: requests in a row that got no answer at all; `notBefore`: the CRM's retry-after for this item. */
  state: DispatchState;
  replays: number;
  notBefore: string | null;
  /** G11. */
  inFlight: boolean;
}

const fresh = (at: string | null, nowMs: number, maxMs: number): boolean => {
  const t = Date.parse(String(at ?? ''));
  return Number.isFinite(t) && nowMs - t <= maxMs && t <= nowMs + 60_000;
};
const lc = (v: unknown): string => String(v ?? '').trim().toLowerCase();

/** Pure. The first gate that refuses, in the order that makes the hold the owner sees the most useful one. */
export function evaluateDispatchGates(g: DispatchGateInput): GateVerdict {
  const nowMs = Date.parse(g.now);
  const no = (gate: GateId, code: string, effect: GateEffect, text?: string): GateVerdict => ({ ok: false, gate, code, effect, ...(text ? { text } : {}) });
  if (!Number.isFinite(nowMs)) return no('G4', 'INVALID_NOW', 'STOP');
  if (g.flagOn !== true) return no('G1', 'DISPATCH_OFF', 'STOP');
  if (g.control !== 'ARMED') return no('G2', g.control === 'TRIPPED' ? 'STOP_CONDITION_TRIPPED' : 'OUTBOUND_STOPPED', 'STOP');
  if (!['PENDING', 'DEFERRED', 'REQUESTED'].includes(g.state)) return no('G10', `ITEM_${g.state}`, 'SKIP');
  if (g.state === 'REQUESTED' && g.replays >= DISPATCH_LIMITS.maxReplays) return no('G10', 'REPLAY_LIMIT', 'UNKNOWN_ITEM');
  const notBefore = Date.parse(String(g.notBefore ?? ''));
  if (Number.isFinite(notBefore) && nowMs < notBefore) return no('G10', 'RETRY_AFTER', 'WAIT');
  if (g.inFlight) return no('G11', 'IN_FLIGHT', 'WAIT');
  // G3: exactly the batch the owner approved, handed to the CRM and accepted there.
  if (g.batch.status !== 'APPROVED') return no('G3', 'BATCH_NOT_APPROVED', 'HOLD');
  if (!g.batch.recomputedHash || g.batch.recomputedHash !== g.batch.storedHash || g.batch.approvedHash !== g.batch.recomputedHash) return no('G3', 'BATCH_MANIFEST_MISMATCH', 'HOLD');
  if (g.batch.submitState !== 'ACCEPTED') return no('G3', 'BATCH_NOT_SUBMITTED', 'HOLD');
  // G4 (expiry first: an expired item is final whatever else holds).
  const expires = Date.parse(g.batch.expiresAt);
  if (!Number.isFinite(expires) || nowMs >= expires) return no('G4', 'BATCH_EXPIRED', 'EXPIRE_ITEM');
  // G5: a fresh readout that says sending is safe. First among the CRM-dependent gates: an unreadable readout knows
  // neither the lane sender nor the unsubscribe prefix, so nothing below may be judged on it.
  if (!fresh(g.readiness.at, nowMs, DISPATCH_LIMITS.readinessFreshMs)) return no('G5', 'READINESS_STALE', 'HOLD');
  if (g.readiness.hold) return no('G5', g.readiness.hold.code, g.readiness.hold.trip ? 'TRIP' : 'HOLD', g.readiness.hold.text);
  // The item's own reason is its code (UNSUB_LINK_MISMATCH, NO_THREAD_REF …): the owner sees which and why.
  if (g.item.notDispatchable) return no('G3', g.item.notDispatchable, 'REFUSE_ITEM', g.item.notDispatchable);
  const from = lc(g.item.fromAddress);
  if (!from || from !== lc(g.item.mailboxAddress) || from !== lc(g.laneSender)) return no('G4', 'MAILBOX_MISMATCH', 'HOLD');
  // G7 / G8: every send sees the previous tick's opt-outs and replies.
  if (!fresh(g.sync.suppOkAt, nowMs, DISPATCH_LIMITS.pullFreshMs) || g.sync.outboxPending > 0) return no('G7', 'SUPPRESSION_SYNC_STALE', 'HOLD');
  if (!fresh(g.sync.eventsOkAt, nowMs, DISPATCH_LIMITS.pullFreshMs) || g.sync.eventsHeld) return no('G8', 'EVENTS_STALE', 'HOLD');
  // G6: the approval-time re-screen, again, now.
  if (g.ineligible) return no('G6', `SCREEN_${g.ineligible}`, 'REFUSE_ITEM');
  // G4 (time) and G9: wait for the slot, the cap and the spacing.
  if (nowMs < Date.parse(String(g.item.plannedAt ?? ''))) return no('G4', 'NOT_YET_PLANNED', 'WAIT');
  const cap = Number.isFinite(g.mailbox.cap) ? Math.max(0, Math.min(Math.floor(g.mailbox.cap), DISPATCH_LIMITS.hardMaxPerMailbox)) : 0;
  if (g.mailbox.sentToday >= cap) return no('G9', 'CAP_REACHED', 'WAIT');
  const spacingMs = Math.max(Number.isFinite(g.mailbox.spacingSec) ? g.mailbox.spacingSec : 0, DISPATCH_LIMITS.hardMinSpacingSec) * 1000;
  const last = Date.parse(String(g.mailbox.lastSendAt ?? ''));
  if (Number.isFinite(last) && nowMs - last < spacingMs) return no('G9', 'SPACING', 'WAIT');
  return { ok: true };
}

/**
 * Pure. The batch-level rules the CRM's submit also checks: 1..200 items, every item id and token used once, one
 * first touch per recipient, a sender identity with no header breaks. null = fine.
 */
export function batchNotDispatchableReason(items: OutreachItem[], s?: SenderIdentity): string | null {
  if (!items.length || items.length > 200) return 'BATCH_SIZE';
  if (s !== undefined && (['fromName', 'postalAddress', 'unsubscribeLine'] as const).some((k) => typeof s?.[k] !== 'string' || !String(s[k]).trim() || HEADER_BREAK_RE.test(String(s[k])))) return 'BAD_SENDER_IDENTITY';
  if (new Set(items.map((i) => String(i.itemId))).size !== items.length) return 'ITEM_ID_REPEATED';
  const tokens = new Set(items.map((i) => String(i.unsubscribeToken ?? '')));
  if (tokens.size !== items.length) return 'TOKEN_REPEATED';
  const firstTouch = items.filter((i) => i.kind === 'FIRST_TOUCH').map((i) => String(i.to ?? '').trim().toLowerCase());
  if (new Set(firstTouch).size !== firstTouch.length) return 'RECIPIENT_REPEATED';
  return null;
}

// ── storage: dispatch rows ─────────────────────────────────────────────────────────────────────────────────
export interface DispatchRow {
  batchId: string;
  itemId: string;
  position: number;
  state: DispatchState;
  /** Every request ever made for this key. */
  attempts: number;
  /** Requests in a row that got no answer at all (reset by any CRM answer): G10 counts these. */
  replays: number;
  /** The CRM's retry_after for this item: no call before this instant. */
  notBefore: string | null;
  code: string | null;
  /** Why, in words, when the code alone does not say it (the CRM's refusal reason, the link the body must carry). */
  detail: string | null;
  providerMessageId: string | null;
  threadId: string | null;
  mailboxId: string | null;
  requestedAt: string | null;
  updatedAt: string;
}

function toDispatchRow(r: Row): DispatchRow {
  const state = DISPATCH_STATES.includes(String(r.state) as DispatchState) ? String(r.state) as DispatchState : 'UNKNOWN';
  return {
    batchId: String(r.batch_id), itemId: String(r.item_id), position: Number(r.position) || 0, state, attempts: Number(r.attempts) || 0,
    replays: Number(r.replays) || 0, notBefore: str(r.not_before), code: str(r.code), detail: str(r.detail), providerMessageId: str(r.provider_message_id), threadId: str(r.thread_id), mailboxId: str(r.mailbox_id),
    requestedAt: str(r.requested_at), updatedAt: String(r.updated_at),
  };
}

/** One PENDING row per item of an approved batch, in batch order. Idempotent. */
export function ensureDispatchRows(tenantId: string, batchId: string, items: Array<Pick<OutreachItem, 'itemId' | 'mailboxId'>>): void {
  requireTenant(tenantId);
  ensureOutboundTables();
  const missing = items.filter((it) => !getDb().prepare('SELECT 1 FROM ob_dispatch WHERE tenant_id = ? AND batch_id = ? AND item_id = ?').get(tenantId, batchId, it.itemId));
  if (!missing.length) return;
  outboundTransaction('outbound.dispatch.rows', () => {
    const now = outboundNow();
    items.forEach((it, position) => {
      // A receipt the CRM feed already delivered for this key (sent:<batch>:<item>) makes the row SENT from the start.
      const receipt = getDb().prepare("SELECT provider_message_id FROM ob_events WHERE tenant_id = ? AND kind = 'SENT' AND source = 'crm' AND provider_event_id = ? LIMIT 1")
        .get(tenantId, sentEventId(batchId, it.itemId)) as Row | undefined;
      getDb().prepare(`INSERT INTO ob_dispatch (tenant_id, batch_id, item_id, position, state, attempts, provider_message_id, mailbox_id, updated_at, created_at)
        VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?, ?) ON CONFLICT(tenant_id, batch_id, item_id) DO NOTHING`)
        .run(tenantId, batchId, it.itemId, position, receipt ? 'SENT' : 'PENDING', str(receipt?.provider_message_id), it.mailboxId ?? null, now, now);
    });
  });
}

export function readDispatchRows(tenantId: string, batchId: string): DispatchRow[] {
  requireTenant(tenantId);
  ensureOutboundTables();
  return (getDb().prepare('SELECT * FROM ob_dispatch WHERE tenant_id = ? AND batch_id = ? ORDER BY position ASC, rowid ASC').all(tenantId, batchId) as Row[]).map(toDispatchRow);
}

export function readDispatchRow(tenantId: string, batchId: string, itemId: string): DispatchRow | null {
  ensureOutboundTables();
  const row = getDb().prepare('SELECT * FROM ob_dispatch WHERE tenant_id = ? AND batch_id = ? AND item_id = ?').get(tenantId, batchId, itemId) as Row | undefined;
  return row ? toDispatchRow(row) : null;
}

/** A reason in words for the board: one line, no control characters, at most 300 characters. */
function cleanDetail(v: unknown): string | null {
  const t = typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 300) : '';
  return t || null;
}

/** Guarded move. Returns false when the row is not in a state the machine allows the move from (a lost race). */
function moveRow(tenantId: string, batchId: string, itemId: string, to: DispatchState, patch: { code?: string | null; detail?: string | null; providerMessageId?: string | null; threadId?: string | null; request?: boolean; answered?: boolean; notBefore?: string | null } = {}): boolean {
  const from = DISPATCH_STATES.filter((s) => DISPATCH_TRANSITIONS[s].includes(to));
  if (!from.length) return false;
  const now = outboundNow();
  const sets = ['state = ?', 'updated_at = ?', 'code = ?', 'detail = ?'];
  const args: Array<string | number | null> = [to, now, patch.code ?? null, cleanDetail(patch.detail)];
  if (patch.providerMessageId !== undefined) { sets.push('provider_message_id = ?'); args.push(patch.providerMessageId); }
  if (patch.threadId !== undefined) { sets.push('thread_id = ?'); args.push(patch.threadId); }
  // A request counts as one more unanswered replay until an answer resets it; the old retry-after is spent.
  if (patch.request) { sets.push('attempts = attempts + 1', 'replays = replays + 1', 'not_before = NULL', 'requested_at = ?'); args.push(now); }
  if (patch.answered) sets.push('replays = 0');
  if (patch.notBefore !== undefined) { sets.push('not_before = ?'); args.push(patch.notBefore); }
  const changes = Number(getDb().prepare(`UPDATE ob_dispatch SET ${sets.join(', ')} WHERE tenant_id = ? AND batch_id = ? AND item_id = ? AND state IN (${from.map(() => '?').join(', ')})`)
    .run(...args, tenantId, batchId, itemId, ...from).changes ?? 0);
  return changes === 1;
}

/** Committed BEFORE the CRM call: a crash after this replays the same key, never a new one. */
export function markDispatchRequested(tenantId: string, batchId: string, itemId: string): boolean {
  return outboundTransaction('outbound.dispatch.request', () => {
    const moved = moveRow(tenantId, batchId, itemId, 'REQUESTED', { request: true });
    if (moved) {
      const row = readDispatchRow(tenantId, batchId, itemId);
      outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.dispatch.requested', detail: { batchId, itemId, attempt: row?.attempts ?? null, unansweredInARow: row?.replays ?? null, key: `${batchId}:${itemId}` } });
    }
    return moved;
  });
}

/**
 * Any outcome but SENT (SENT goes through recordSentReceipt only). UNKNOWN also writes a DECISION for the owner. It is
 * a definite answer, so the unanswered-replay count resets; `notBefore` is the CRM's retry_after for a DEFERRED item.
 */
export function recordDispatchOutcome(tenantId: string, batchId: string, itemId: string, to: Exclude<DispatchState, 'SENT' | 'PENDING' | 'REQUESTED'>, code: string | null, why: string | null = null, o: { notBefore?: string | null } = {}): boolean {
  return outboundTransaction('outbound.dispatch.outcome', () => {
    const moved = moveRow(tenantId, batchId, itemId, to, { code, detail: why && why !== code ? why : null, answered: true, notBefore: to === 'DEFERRED' ? o.notBefore ?? null : null });
    if (!moved) return false;
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.dispatch.item', detail: { batchId, itemId, state: to, code, ...(why ? { why } : {}), ...(to === 'DEFERRED' && o.notBefore ? { notBefore: o.notBefore } : {}) }, status: to });
    if (to === 'UNKNOWN') {
      outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.dispatch.unknown',
        detail: { batchId, itemId, code, note: 'may have been sent: check Sent. Counted as sent for caps; never retried.' }, status: 'ALERT' });
    }
    return true;
  });
}

/**
 * The CRM answered IN_FLIGHT (another call holds its claim): a definite answer, so the unanswered-replay count resets,
 * but the row stays REQUESTED (its send may complete) and is asked again for its outcome after `notBefore`.
 */
export function recordInFlightAnswer(tenantId: string, batchId: string, itemId: string, notBefore: string | null): boolean {
  return outboundTransaction('outbound.dispatch.in-flight', () => Number(getDb().prepare("UPDATE ob_dispatch SET replays = 0, not_before = ?, code = 'IN_FLIGHT', updated_at = ? WHERE tenant_id = ? AND batch_id = ? AND item_id = ? AND state = 'REQUESTED'")
    .run(notBefore, outboundNow(), tenantId, batchId, itemId).changes ?? 0) === 1);
}

/** retry_after_sec from a CRM answer → the instant before which the item is not asked again (null: none given). */
export function retryAfterInstant(retryAfterSec: unknown, now: string = outboundNow()): string | null {
  const sec = typeof retryAfterSec === 'number' ? retryAfterSec : typeof retryAfterSec === 'string' && /^\d+(?:\.\d+)?$/.test(retryAfterSec.trim()) ? Number(retryAfterSec) : NaN;
  const at = Date.parse(now);
  if (!Number.isFinite(sec) || sec <= 0 || !Number.isFinite(at)) return null;
  return new Date(at + Math.min(sec, DISPATCH_LIMITS.maxRetryAfterSec) * 1000).toISOString();
}

/** The APPROVED row of this touch in this batch: who approved it under which approval id, and its mailbox. */
function approvedEventOf(tenantId: string, batchId: string, itemId: string): { approvalId: string | null; mailboxId: string | null } {
  const row = getDb().prepare("SELECT approval_id, mailbox_id FROM ob_events WHERE tenant_id = ? AND kind = 'APPROVED' AND batch_id = ? AND touch_id = ? ORDER BY rowid ASC LIMIT 1")
    .get(tenantId, batchId, itemId) as Row | undefined;
  return { approvalId: str(row?.approval_id), mailboxId: str(row?.mailbox_id) };
}

/**
 * A BOOKING_REPLY may thread only under a reply the CRM itself reported: its event (reply:<CRM reply id>) was ingested
 * from the CRM feed. Anything else (a Gmail-read reply, a made-up id) is not a CRM reply, and the CRM would refuse the
 * whole batch for it.
 */
export function crmReplyIngested(tenantId: string, threadRef: string | null | undefined): boolean {
  const ref = String(threadRef ?? '').trim();
  if (!ref || ref.length > 128) return false;
  ensureOutboundTables();
  return Boolean(getDb().prepare("SELECT 1 FROM ob_events WHERE tenant_id = ? AND source = 'crm' AND provider_event_id = ? LIMIT 1").get(tenantId, `reply:${ref}`));
}

/** The provider event id a SENT for one key carries, from the dispatch answer and from the CRM event feed alike. */
export function sentEventId(batchId: string, itemId: string): string { return `sent:${batchId}:${itemId}`; }

/**
 * SENT, from a CRM receipt that carries the provider message id, and only from one (T1). Idempotent on
 * sent:<batch>:<item>: the dispatch answer and the event feed write the same row once. Throws
 * SENT_REQUIRES_TRANSPORT_RECEIPT without a message id.
 */
export function recordSentReceipt(tenantId: string, r: { batchId: string; itemId: string; providerMessageId: string | null | undefined; threadId?: string | null; sentAt?: string | null }): { duplicate: boolean } {
  requireTenant(tenantId);
  const messageId = String(r.providerMessageId ?? '').trim();
  if (!messageId) throw new Error('SENT_REQUIRES_TRANSPORT_RECEIPT');
  const sentMs = Date.parse(String(r.sentAt ?? ''));
  const occurredAt = Number.isFinite(sentMs) ? new Date(sentMs).toISOString() : outboundNow();
  return outboundTransaction('outbound.dispatch.sent', () => {
    ensureOutboundTables();
    const approved = approvedEventOf(tenantId, r.batchId, r.itemId);
    const appended = appendOutboundEvent({
      tenantId, kind: 'SENT', touchId: r.itemId, source: 'crm', occurredAt, providerEventId: sentEventId(r.batchId, r.itemId), providerMessageId: messageId,
      batchId: r.batchId, ...(approved.mailboxId ? { mailboxId: approved.mailboxId } : {}), ...(approved.approvalId ? { approvalId: approved.approvalId } : {}),
    });
    const moved = moveRow(tenantId, r.batchId, r.itemId, 'SENT', { code: null, providerMessageId: messageId, threadId: r.threadId ?? null, answered: true, notBefore: null });
    if (!appended.duplicate || moved) {
      outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.dispatch.item', detail: { batchId: r.batchId, itemId: r.itemId, state: 'SENT', providerMessageId: messageId }, status: 'SENT' });
    }
    return { duplicate: appended.duplicate };
  });
}

/** Expiry: what never went out becomes NOT_SENT_EXPIRED; a call whose answer never came becomes UNKNOWN. */
export function expireDispatch(tenantId: string, now: string = outboundNow()): { expired: number; unknown: number } {
  requireTenant(tenantId);
  ensureOutboundTables();
  const rows = getDb().prepare(`SELECT d.batch_id, d.item_id, d.state FROM ob_dispatch d JOIN ob_batches b ON b.tenant_id = d.tenant_id AND b.batch_id = d.batch_id
    WHERE d.tenant_id = ? AND b.expires_at <= ? AND d.state IN ('PENDING', 'DEFERRED', 'REQUESTED') ORDER BY d.position ASC`).all(tenantId, now) as Row[];
  let expired = 0;
  let unknown = 0;
  for (const r of rows) {
    if (String(r.state) === 'REQUESTED') { if (recordDispatchOutcome(tenantId, String(r.batch_id), String(r.item_id), 'UNKNOWN', 'EXPIRED_IN_FLIGHT')) unknown += 1; }
    else if (recordDispatchOutcome(tenantId, String(r.batch_id), String(r.item_id), 'NOT_SENT_EXPIRED', 'BATCH_EXPIRED')) expired += 1;
  }
  return { expired, unknown };
}

// ── storage: the batch's submission and halt ─────────────────────────────────────────────────────────────────
export interface DispatchBatchRow { batchId: string; manifestHash: string; submitState: 'PENDING' | 'ACCEPTED' | 'REFUSED'; submitCode: string | null; submittedAt: string | null; haltSentAt: string | null; haltAckedAt: string | null }

function toBatchRow(r: Row): DispatchBatchRow {
  const s = String(r.submit_state);
  return {
    batchId: String(r.batch_id), manifestHash: String(r.manifest_hash), submitState: s === 'ACCEPTED' || s === 'REFUSED' ? s : 'PENDING',
    submitCode: str(r.submit_code), submittedAt: str(r.submitted_at), haltSentAt: str(r.halt_sent_at), haltAckedAt: str(r.halt_acked_at),
  };
}

export function ensureDispatchBatch(tenantId: string, batchId: string, manifestHash: string): DispatchBatchRow {
  requireTenant(tenantId);
  ensureOutboundTables();
  const existing = readDispatchBatch(tenantId, batchId);
  if (existing) return existing;
  outboundTransaction('outbound.dispatch.batch', () => {
    getDb().prepare(`INSERT INTO ob_dispatch_batches (tenant_id, batch_id, manifest_hash, submit_state, created_at) VALUES (?, ?, ?, 'PENDING', ?)
      ON CONFLICT(tenant_id, batch_id) DO NOTHING`).run(tenantId, batchId, manifestHash, outboundNow());
  });
  return readDispatchBatch(tenantId, batchId)!;
}

export function readDispatchBatch(tenantId: string, batchId: string): DispatchBatchRow | null {
  ensureOutboundTables();
  const row = getDb().prepare('SELECT * FROM ob_dispatch_batches WHERE tenant_id = ? AND batch_id = ?').get(tenantId, batchId) as Row | undefined;
  return row ? toBatchRow(row) : null;
}

/**
 * PENDING → ACCEPTED | REFUSED, once. A refused submission closes every item (nothing of it can be sent): REFUSED, or
 * HALTED when the CRM answers that the batch was already halted there.
 */
export type ItemReason = string | { code: string; detail?: string | null };

export function recordSubmitResult(tenantId: string, batchId: string, state: 'ACCEPTED' | 'REFUSED', code: string | null, detail: Record<string, unknown> = {}, itemState: 'REFUSED' | 'HALTED' = 'REFUSED', itemCodes: Record<string, ItemReason> = {}): boolean {
  return outboundTransaction('outbound.dispatch.submit', () => {
    const now = outboundNow();
    const changes = Number(getDb().prepare("UPDATE ob_dispatch_batches SET submit_state = ?, submit_code = ?, submitted_at = ? WHERE tenant_id = ? AND batch_id = ? AND submit_state = 'PENDING'")
      .run(state, code, now, tenantId, batchId).changes ?? 0);
    if (changes !== 1) return false;
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.dispatch.submitted', detail: { batchId, state, code, ...detail }, status: state });
    if (state === 'REFUSED') {
      // An item named in itemCodes carries its own reason (the owner sees which item and why); the rest carry the batch's.
      for (const row of readDispatchRows(tenantId, batchId)) {
        if (row.state !== 'PENDING') continue;
        const own = Object.prototype.hasOwnProperty.call(itemCodes, row.itemId) ? itemCodes[row.itemId] : undefined;
        const mine = typeof own === 'string' ? { code: own, detail: null } : own ?? null;
        moveRow(tenantId, batchId, row.itemId, itemState, { code: mine?.code ?? code ?? 'SUBMIT_REFUSED', detail: mine?.detail ?? null });
      }
    }
    return true;
  });
}

/** Batches the CRM accepted whose halt is not acknowledged yet and that still have something unsent. */
export function batchesAwaitingHalt(tenantId: string): string[] {
  requireTenant(tenantId);
  ensureOutboundTables();
  return (getDb().prepare(`SELECT b.batch_id FROM ob_dispatch_batches b WHERE b.tenant_id = ? AND b.submit_state = 'ACCEPTED' AND b.halt_acked_at IS NULL
    AND EXISTS (SELECT 1 FROM ob_dispatch d WHERE d.tenant_id = b.tenant_id AND d.batch_id = b.batch_id AND d.state IN ('PENDING', 'DEFERRED', 'REQUESTED'))
    ORDER BY b.created_at ASC`).all(tenantId) as Row[]).map((r) => String(r.batch_id));
}

/** One halt attempt, audited before the CRM is asked (ledger outbound.dispatch.halt-sent). */
export function recordHaltSent(tenantId: string, batchIds: string[], reason: string, attempt: number): void {
  outboundTransaction('outbound.dispatch.halt-sent', () => {
    const now = outboundNow();
    for (const id of batchIds) getDb().prepare('UPDATE ob_dispatch_batches SET halt_sent_at = ? WHERE tenant_id = ? AND batch_id = ? AND halt_acked_at IS NULL').run(now, tenantId, id);
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.dispatch.halt-sent', detail: { batchIds, reason, attempt } });
  });
}

export function recordHaltFailed(tenantId: string, batchIds: string[], error: string): void {
  outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.dispatch.halt-failed', detail: { batchIds, error: error.slice(0, 300), retry: 'next tick' }, status: 'RETRY' });
}

/** The CRM acknowledged: stamp the batches and close what never went out (HALTED). A REQUESTED row keeps waiting for its answer. */
export function recordHaltAcked(tenantId: string, batchIds: string[], halted: string[]): number {
  return outboundTransaction('outbound.dispatch.halt-acked', () => {
    const now = outboundNow();
    let closed = 0;
    for (const id of batchIds) {
      getDb().prepare('UPDATE ob_dispatch_batches SET halt_acked_at = ? WHERE tenant_id = ? AND batch_id = ? AND halt_acked_at IS NULL').run(now, tenantId, id);
      for (const row of readDispatchRows(tenantId, id)) {
        if ((row.state === 'PENDING' || row.state === 'DEFERRED') && moveRow(tenantId, id, row.itemId, 'HALTED', { code: 'OUTBOUND_HALTED' })) closed += 1;
      }
    }
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.dispatch.halt-acked', detail: { batchIds, crmHalted: halted, itemsHalted: closed } });
    return closed;
  });
}

/** The hash and approval id the owner's Send All bound (ledger outbound.batch.approved), or null. */
export function approvedBatchRecord(tenantId: string, batchId: string): { manifestHash: string; approvalId: string; approvedBy: string } | null {
  requireTenant(tenantId);
  const rows = getDb().prepare("SELECT userId, requestPayload FROM ledger WHERE tenantId = ? AND requestPayload LIKE ? ORDER BY rowid ASC")
    .all(tenantId, '%"kind":"outbound.batch.approved"%') as Row[];
  for (const r of rows) {
    const p = parseJson<Record<string, unknown>>(r.requestPayload, {});
    if (p.kind === 'outbound.batch.approved' && p.batchId === batchId && typeof p.manifestHash === 'string' && typeof p.approvalId === 'string') {
      return { manifestHash: p.manifestHash, approvalId: p.approvalId, approvedBy: String(r.userId ?? '') };
    }
  }
  return null;
}

// ── storage: the CRM sync cursors and the outbox ───────────────────────────────────────────────────────────
export interface CrmSyncState {
  eventsSeq: number;
  eventsOkAt: string | null;
  eventsHeldId: string | null;
  eventsHeldReason: string | null;
  /** The held event's seq (null when the row had none) and kind, as the feed gave it. */
  eventsHeldSeq: number | null;
  eventsHeldKind: string | null;
  /** Unreadable CRM readouts in a row, and when the first of them was taken (durable; any good readout resets both). */
  readoutFailures: number;
  readoutFailingSince: string | null;
  suppAfter: unknown;
  suppOkAt: string | null;
  laneEnabled: boolean | null;
  laneCheckedAt: string | null;
  holdReason: string | null;
  holdAt: string | null;
}

export function readCrmSync(tenantId: string): CrmSyncState {
  requireTenant(tenantId);
  ensureOutboundTables();
  const r = getDb().prepare('SELECT * FROM ob_crm_sync WHERE tenant_id = ?').get(tenantId) as Row | undefined;
  return {
    eventsSeq: Number(r?.events_seq ?? 0) || 0,
    eventsOkAt: str(r?.events_ok_at),
    eventsHeldId: str(r?.events_held_id),
    eventsHeldReason: str(r?.events_held_reason),
    eventsHeldSeq: r?.events_held_seq == null || !Number.isInteger(Number(r.events_held_seq)) ? null : Number(r.events_held_seq),
    eventsHeldKind: str(r?.events_held_kind),
    readoutFailures: Number(r?.readout_failures ?? 0) || 0,
    readoutFailingSince: str(r?.readout_failing_since),
    suppAfter: r?.supp_after == null ? null : parseJson<unknown>(r.supp_after, null),
    suppOkAt: str(r?.supp_ok_at),
    laneEnabled: r?.lane_enabled == null ? null : Number(r.lane_enabled) === 1,
    laneCheckedAt: str(r?.lane_checked_at),
    holdReason: str(r?.hold_reason),
    holdAt: str(r?.hold_at),
  };
}

/**
 * The tenant's sync row. Created once; on creation every local suppression recorded before slice 3 (any source but
 * the CRM) is queued for the CRM too, so nothing suppressed earlier is left off the CRM's list.
 */
export function ensureCrmSync(tenantId: string): { created: boolean } {
  requireTenant(tenantId);
  ensureOutboundTables();
  if (getDb().prepare('SELECT 1 FROM ob_crm_sync WHERE tenant_id = ?').get(tenantId)) return { created: false };
  const created = outboundTransaction('outbound.crm-sync.init', () => {
    const now = outboundNow();
    const changes = Number(getDb().prepare('INSERT INTO ob_crm_sync (tenant_id, events_seq, created_at) VALUES (?, 0, ?) ON CONFLICT(tenant_id) DO NOTHING').run(tenantId, now).changes ?? 0);
    if (changes !== 1) return false;
    const queued = Number(getDb().prepare(`INSERT INTO ob_suppression_outbox (tenant_id, scope, key, reason, source, created_at)
      SELECT tenant_id, scope, key, reason, source, ? FROM ob_suppressions WHERE tenant_id = ? AND source != ?
      ON CONFLICT(tenant_id, scope, key, reason) DO NOTHING`).run(now, tenantId, CRM_SUPPRESSION_SOURCE).changes ?? 0);
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.crm-sync.started', detail: { backfilledToOutbox: queued } });
    return true;
  });
  return { created };
}

/** The cursor only moves forward, and only after the event at `seq` was applied. */
export function advanceEventsCursor(tenantId: string, seq: number): boolean {
  return outboundTransaction('outbound.crm-ingest.cursor', () => Number(getDb().prepare('UPDATE ob_crm_sync SET events_seq = ? WHERE tenant_id = ? AND events_seq < ?').run(seq, tenantId, seq).changes ?? 0) === 1);
}

/** A complete pull (nothing more to read): fresh, and any earlier hold is cleared. */
export function markEventsOk(tenantId: string, at: string = outboundNow()): void {
  const was = readCrmSync(tenantId);
  outboundTransaction('outbound.crm-ingest.ok', () => {
    getDb().prepare('UPDATE ob_crm_sync SET events_ok_at = ?, events_held_id = NULL, events_held_reason = NULL, events_held_seq = NULL, events_held_kind = NULL WHERE tenant_id = ?').run(at, tenantId);
    if (was.eventsHeldId) outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.crm-ingest.released', detail: { eventId: was.eventsHeldId } });
  });
}

/** Poison: the cursor holds at the event before it; the ledger row is written once per event. Returns true when newly held. */
export function holdEventsCursor(tenantId: string, eventId: string, reason: string, seq: number | null, kind: string | null = null): boolean {
  const was = readCrmSync(tenantId);
  if (was.eventsHeldId === eventId && was.eventsHeldSeq === seq) return false;
  const k = kind ? kind.slice(0, 40) : null;
  outboundTransaction('outbound.crm-ingest.hold', () => {
    getDb().prepare('UPDATE ob_crm_sync SET events_held_id = ?, events_held_reason = ?, events_held_seq = ?, events_held_kind = ? WHERE tenant_id = ?').run(eventId, reason.slice(0, 300), seq, k, tenantId);
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.crm-ingest.rejected', detail: { eventId, seq, eventKind: k, reason: reason.slice(0, 300), effect: 'cursor held; dispatch holds (EVENTS_STALE) until it can be applied or the owner skips it' }, status: 'REJECTED' });
  });
  return true;
}

export type SkipHeldEventResult = { ok: true; eventId: string; seq: number; kind: string | null } | { ok: false; code: 'NOTHING_HELD' | 'EVENT_NOT_HELD' | 'EVENT_HAS_NO_SEQ'; heldEventId: string | null };

/**
 * The owner's way past one event the ingester cannot apply (it stays held otherwise: unknown kinds fail closed). Only
 * the exact event that is held now, named by its id: a DECISION names the event and who skipped it, then the cursor
 * moves past exactly that one event (to its seq; everything before it was applied). The next pull reads on from there.
 */
export function skipHeldCrmEvent(tenantId: string, eventId: string, skippedBy: string): SkipHeldEventResult {
  requireTenant(tenantId);
  ensureOutboundTables();
  return outboundTransaction('outbound.crm-ingest.skip', () => {
    const held = readCrmSync(tenantId);
    if (!held.eventsHeldId) return { ok: false as const, code: 'NOTHING_HELD' as const, heldEventId: null };
    if (held.eventsHeldId !== eventId) return { ok: false as const, code: 'EVENT_NOT_HELD' as const, heldEventId: held.eventsHeldId };
    // Without a seq the cursor cannot be moved past exactly this event (it would skip an unknown span): refused.
    if (held.eventsHeldSeq === null || held.eventsHeldSeq <= held.eventsSeq) return { ok: false as const, code: 'EVENT_HAS_NO_SEQ' as const, heldEventId: held.eventsHeldId };
    const seq = held.eventsHeldSeq;
    outboundLedger({ tenantId, userId: skippedBy, recordType: 'DECISION', kind: 'outbound.crm-ingest.skipped',
      detail: { eventId, seq, eventKind: held.eventsHeldKind, reason: held.eventsHeldReason, skippedBy, cursorFrom: held.eventsSeq, cursorTo: seq, note: 'the owner skipped this CRM event; it was never applied' }, status: 'SKIPPED' });
    getDb().prepare('UPDATE ob_crm_sync SET events_seq = ?, events_held_id = NULL, events_held_reason = NULL, events_held_seq = NULL, events_held_kind = NULL WHERE tenant_id = ? AND events_seq < ?').run(seq, tenantId, seq);
    return { ok: true as const, eventId, seq, kind: held.eventsHeldKind };
  });
}

export function setSuppressionCursor(tenantId: string, after: unknown): void {
  outboundTransaction('outbound.crm-supp.cursor', () => {
    getDb().prepare('UPDATE ob_crm_sync SET supp_after = ? WHERE tenant_id = ?').run(after == null ? null : JSON.stringify(after), tenantId);
  });
}

export function markSuppressionOk(tenantId: string, at: string = outboundNow()): void {
  outboundTransaction('outbound.crm-supp.ok', () => { getDb().prepare('UPDATE ob_crm_sync SET supp_ok_at = ? WHERE tenant_id = ?').run(at, tenantId); });
}

export interface OutboxRow { outboxId: number; scope: 'address' | 'domain'; key: string; reason: string; source: string }

export function pendingOutbox(tenantId: string, limit = 200): OutboxRow[] {
  requireTenant(tenantId);
  ensureOutboundTables();
  return (getDb().prepare('SELECT outbox_id, scope, key, reason, source FROM ob_suppression_outbox WHERE tenant_id = ? AND acked_at IS NULL ORDER BY outbox_id ASC LIMIT ?').all(tenantId, limit) as Row[])
    .map((r) => ({ outboxId: Number(r.outbox_id), scope: String(r.scope) === 'domain' ? 'domain' as const : 'address' as const, key: String(r.key), reason: String(r.reason), source: String(r.source) }));
}

export function outboxPendingCount(tenantId: string): number {
  ensureOutboundTables();
  return Number((getDb().prepare('SELECT COUNT(*) AS n FROM ob_suppression_outbox WHERE tenant_id = ? AND acked_at IS NULL').get(tenantId) as Row).n ?? 0);
}

export function ackOutbox(tenantId: string, ids: number[], at: string = outboundNow()): number {
  if (!ids.length) return 0;
  return outboundTransaction('outbound.crm-supp.ack', () => {
    let n = 0;
    for (const id of ids) n += Number(getDb().prepare('UPDATE ob_suppression_outbox SET acked_at = ? WHERE tenant_id = ? AND outbox_id = ? AND acked_at IS NULL').run(at, tenantId, id).changes ?? 0);
    return n;
  });
}

/**
 * G5's unreadable streak: a readout that could not be read adds one (the first also stamps when the failing began),
 * any readable one resets both. Durable (a restart does not forget it). Returns the streak and its start after this one.
 */
export function recordReadoutHealth(tenantId: string, readable: boolean, at: string = outboundNow()): { streak: number; since: string | null } {
  return outboundTransaction('outbound.crm-lane.health', () => {
    if (readable) getDb().prepare('UPDATE ob_crm_sync SET readout_failures = 0, readout_failing_since = NULL WHERE tenant_id = ? AND (readout_failures != 0 OR readout_failing_since IS NOT NULL)').run(tenantId);
    else getDb().prepare('UPDATE ob_crm_sync SET readout_failures = readout_failures + 1, readout_failing_since = COALESCE(readout_failing_since, ?) WHERE tenant_id = ?').run(at, tenantId);
    const sync = readCrmSync(tenantId);
    return { streak: sync.readoutFailures, since: sync.readoutFailingSince };
  });
}

/** The last CRM lane readout (the board's lane ON / OFF). null = could not read. */
export function recordLaneReadout(tenantId: string, enabled: boolean | null, at: string = outboundNow()): void {
  outboundTransaction('outbound.crm-lane.readout', () => {
    getDb().prepare('UPDATE ob_crm_sync SET lane_enabled = ?, lane_checked_at = ? WHERE tenant_id = ?').run(enabled === null ? null : enabled ? 1 : 0, at, tenantId);
  });
}

/** The tenant's current dispatch hold (null = none). A change is written to the ledger, which also refreshes the board. */
export function recordDispatchHold(tenantId: string, code: string | null, text: string | null = null): void {
  const was = readCrmSync(tenantId);
  if (was.holdReason === code) return;
  outboundTransaction('outbound.dispatch.hold', () => {
    getDb().prepare('UPDATE ob_crm_sync SET hold_reason = ?, hold_at = ? WHERE tenant_id = ?').run(code, outboundNow(), tenantId);
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: code ? 'outbound.dispatch.held' : 'outbound.dispatch.unheld', detail: { code, ...(text ? { text } : {}), was: was.holdReason } });
  });
}

// ── G9: what a mailbox has already sent today ──────────────────────────────────────────────────────────────
/** SENT receipts plus UNKNOWN rows (and another item in flight) for this mailbox in its local day, and the latest of them. */
export function mailboxUsage(tenantId: string, mailboxId: string, zone: string | null, now: string, excludeItemId: string | null): { sentToday: number; lastSendAt: string | null } {
  requireTenant(tenantId);
  ensureOutboundTables();
  let dayStart: string;
  let dayEnd: string;
  if (zone && isValidTimeZone(zone)) {
    const day = localDateOf(now, zone);
    dayStart = startOfLocalDay(day, zone);
    dayEnd = new Date(localWallTimeMs(day, 1440, zone)).toISOString();
  } else {
    // No readable zone: the last 24 h (stricter than any local day).
    dayStart = new Date(Date.parse(now) - 86_400_000).toISOString();
    dayEnd = new Date(Date.parse(now) + 1).toISOString();
  }
  const sent = getDb().prepare("SELECT COUNT(DISTINCT touch_id) AS n, MAX(occurred_at) AS last FROM ob_events WHERE tenant_id = ? AND kind = 'SENT' AND mailbox_id = ? AND occurred_at >= ? AND occurred_at < ?")
    .get(tenantId, mailboxId, dayStart, dayEnd) as Row;
  const lastEver = getDb().prepare("SELECT MAX(occurred_at) AS last FROM ob_events WHERE tenant_id = ? AND kind = 'SENT' AND mailbox_id = ?").get(tenantId, mailboxId) as Row;
  const maybe = getDb().prepare(`SELECT COUNT(*) AS n, MAX(requested_at) AS last FROM ob_dispatch d WHERE d.tenant_id = ? AND d.mailbox_id = ? AND d.state IN ('UNKNOWN', 'REQUESTED')
      AND d.requested_at >= ? AND d.requested_at < ? AND d.item_id != ?
      AND NOT EXISTS (SELECT 1 FROM ob_events e WHERE e.tenant_id = d.tenant_id AND e.kind = 'SENT' AND e.touch_id = d.item_id)`)
    .get(tenantId, mailboxId, dayStart, dayEnd, excludeItemId ?? '') as Row;
  const lasts = [str(lastEver.last), str(maybe.last)].filter((x): x is string => Boolean(x)).sort();
  return { sentToday: (Number(sent.n) || 0) + (Number(maybe.n) || 0), lastSendAt: lasts.length ? lasts[lasts.length - 1]! : null };
}

// ── the snapshot's dispatch block (a pure read) ──────────────────────────────────────────────────────────────
type DispatchWire = OutboundSnapshotWire['dispatch'];

export function emptyDispatchWire(): DispatchWire {
  return { enabled: outboundDispatchRunning(), lane: 'UNKNOWN', holdReason: null, heldEvent: null, counts: { pending: 0, sent: 0, deferred: 0, refused: 0, unknown: 0, notSent: 0 }, nextAt: null, lastEventsAt: null, lastSuppressionSyncAt: null, items: {} };
}

/** What the board and the pill show about dispatch for the batch on screen. Reads only; never calls anything. */
export function readDispatchSnapshot(tenantId: string, batch: { batchId: string; status: string; items: Array<{ itemId: string; plannedAt: string | null }> } | null, now: string = outboundNow()): DispatchWire {
  const out = emptyDispatchWire();
  const sync = readCrmSync(tenantId);
  const nowMs = Date.parse(now);
  out.lane = sync.laneEnabled === null || !fresh(sync.laneCheckedAt, nowMs, DISPATCH_LIMITS.pullFreshMs) ? 'UNKNOWN' : sync.laneEnabled ? 'ON' : 'OFF';
  out.lastEventsAt = sync.eventsOkAt;
  out.lastSuppressionSyncAt = sync.suppOkAt;
  out.holdReason = out.enabled ? sync.holdReason : null;
  // The CRM event the ingester cannot apply (the cursor holds on it): what the owner may skip, by this exact id.
  out.heldEvent = sync.eventsHeldId ? { id: sync.eventsHeldId, kind: sync.eventsHeldKind, why: sync.eventsHeldReason ?? 'unreadable', seq: sync.eventsHeldSeq } : null;
  if (!batch || batch.status !== 'APPROVED') return out;
  const rows = new Map(readDispatchRows(tenantId, batch.batchId).map((r) => [r.itemId, r]));
  for (const item of batch.items) {
    const row = rows.get(item.itemId);
    const state: DispatchState = row?.state ?? 'PENDING';
    out.items[item.itemId] = { state, code: row?.code ?? null, detail: row?.detail ?? null };
    if (state === 'SENT') out.counts.sent += 1;
    else if (state === 'DEFERRED') out.counts.deferred += 1;
    else if (state === 'REFUSED' || state === 'FAILED') out.counts.refused += 1;
    else if (state === 'UNKNOWN') out.counts.unknown += 1;
    else if (state === 'NOT_SENT_EXPIRED' || state === 'HALTED') out.counts.notSent += 1;
    else out.counts.pending += 1;
    if (!out.nextAt && (state === 'PENDING' || state === 'DEFERRED' || state === 'REQUESTED') && item.plannedAt) out.nextAt = item.plannedAt;
  }
  return out;
}
