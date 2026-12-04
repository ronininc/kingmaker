// CRM EVENT INGESTION — what happened to the mail the CRM lane sent (slice3-plan §4 and §7). Pure validation plus
// idempotent storage writes; the pull itself (the MCP call) lives in runtime/outbound-dispatch.ts, outside this
// folder, so nothing here can reach the CRM.
//
// Events are applied one at a time in seq order and the cursor (ob_crm_sync.events_seq) moves after each one. A
// crash between the writes and the cursor re-applies that event, which changes nothing: every write is idempotent
// — the (source, providerEventId) dedup of the attribution ledger, recordSuppression, the reply draft id derived
// from the provider event id, and guarded dispatch-state moves. An already-applied event is detected up front and
// skipped whole, so not even a ledger row repeats.
//
//   sent         SENT only with provider_message_id (SENT_REQUIRES_TRANSPORT_RECEIPT): without one the event is
//                REJECTED and the cursor holds
//   failed / unknown / refused   the item's dispatch state (FAILED / UNKNOWN / REFUSED), from a non-final state only
//   bounce       recipient: Solomon's own classifier reads {from, subject, text} through routeReply(source 'crm'); when
//                it cannot read a status, the CRM's "recipient" decides: BOUNCED/BOUNCE_HARD plus a suppression (it
//                counts toward the stop). sender: BOUNCED/BOUNCE_TEMPORARY and outbound TRIPS ("the CRM reports the
//                sending account was blocked")
//   reply        routeReply(source 'crm', touch = the item, threadRef = the CRM reply id): opt-outs, holds and the
//                BOOKING_REPLY draft that threads under it. It classifies the snippet the CRM keeps (C6)
//   unsubscribe  UNSUBSCRIBED plus an UNSUBSCRIBE suppression
//   delivered    DELIVERED (the CRM's "accepted, no bounce in 72 h": Gmail gives no delivery receipt)
//   meeting_* / deal_* / paid   MEETING_*, DEAL_*, PAID, attributed through the touch's STAGED row; PAID needs
//                integer cents and a currency
// Anything else (an unknown kind, a missing field) is REJECTED: the ledger says so once (outbound.crm-ingest.
// rejected), the cursor holds, and dispatch holds on EVENTS_STALE until the event can be applied (fail closed: nothing
// is skipped on its own). The snapshot shows the held event (id, kind, why); only the owner can skip it, by its exact
// id (POST /api/outbound/events/skip → dispatch-store skipHeldCrmEvent: a DECISION names the event and who skipped
// it, and the cursor moves past exactly that one event).
//
// CRM suppressions are pulled into ob_suppressions with source 'crm' (so they are never pushed back): unsubscribe and
// opt-out → UNSUBSCRIBE, bounce → BOUNCE_HARD, complaint → COMPLAINT, anything else → MANUAL. Add-only, both ways.
import { getDb } from '../../storage/db.js';
import { appendOutboundEvent, type OutboundEventKind } from './attribution-ledger.js';
import { tripOutbound } from './control.js';
import { advanceEventsCursor, holdEventsCursor, readCrmSync, readDispatchRow, recordDispatchOutcome, recordSentReceipt } from './dispatch-store.js';
import type { SenderIdentity } from './outreach-batch.js';
import { routeReply } from './reply-router.js';
import { ensureOutboundTables, outboundLedger, outboundNow, requireTenant, str, type Row } from './store.js';
import { CRM_SUPPRESSION_SOURCE, normalizeAddress, recordSuppression, type SuppressionReason } from './suppression.js';

export const CRM_EVENT_KINDS = ['sent', 'failed', 'unknown', 'refused', 'bounce', 'delivered', 'reply', 'unsubscribe',
  'meeting_booked', 'meeting_held', 'deal_created', 'deal_won', 'deal_lost', 'paid'] as const;
export type CrmEventKind = (typeof CRM_EVENT_KINDS)[number];

export interface CrmEvent {
  seq: number;
  eventId: string;
  kind: CrmEventKind;
  batchId: string | null;
  itemId: string | null;
  email: string | null;
  occurredAt: string;
  providerMessageId: string | null;
  detail: Record<string, unknown>;
  revenueCents: number | null;
  currency: string | null;
}

export interface IngestContext { bookingLink: string | null; senderIdentity: SenderIdentity }

const LEDGER_KIND: Partial<Record<CrmEventKind, OutboundEventKind>> = {
  delivered: 'DELIVERED', meeting_booked: 'MEETING_BOOKED', meeting_held: 'MEETING_HELD',
  deal_created: 'DEAL_CREATED', deal_won: 'DEAL_WON', deal_lost: 'DEAL_LOST', paid: 'PAID',
};
const DISPATCH_KIND: Partial<Record<CrmEventKind, 'FAILED' | 'UNKNOWN' | 'REFUSED'>> = { failed: 'FAILED', unknown: 'UNKNOWN', refused: 'REFUSED' };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string | null => { const s = typeof v === 'string' ? v.trim() : typeof v === 'number' && Number.isFinite(v) ? String(v) : ''; return s ? s : null; };

/** A CRM time: unix seconds, unix milliseconds or an ISO string → ISO, or null. */
export function crmTime(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return new Date(v < 1e12 ? v * 1000 : v).toISOString();
  if (typeof v === 'string' && v.trim()) {
    if (/^\d+(?:\.\d+)?$/.test(v.trim())) return crmTime(Number(v.trim()));
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  return null;
}

/** Pure. A raw feed row → a CrmEvent, or why it cannot be applied. */
export function validateCrmEvent(raw: unknown): { ok: true; event: CrmEvent } | { ok: false; eventId: string | null; seq: number | null; reason: string } {
  const r = isObj(raw) ? raw : {};
  const eventId = text(r.event_id);
  const seq = typeof r.seq === 'number' && Number.isInteger(r.seq) && r.seq > 0 ? r.seq : null;
  const fail = (reason: string) => ({ ok: false as const, eventId, seq, reason });
  if (!isObj(raw)) return fail('NOT_AN_OBJECT');
  if (seq === null) return fail('NO_SEQ');
  if (!eventId) return fail('NO_EVENT_ID');
  const kind = String(r.kind ?? '');
  if (!(CRM_EVENT_KINDS as readonly string[]).includes(kind)) return fail(`UNKNOWN_KIND: ${kind.slice(0, 40) || '(none)'}`);
  // A missing time is not a danger: the fact still lands, stamped with the outbound clock (never poison for the cursor).
  const occurredAt = crmTime(r.occurred_at) ?? outboundNow();
  let detail: Record<string, unknown> = {};
  if (isObj(r.detail)) detail = r.detail;
  else if (typeof r.detail_json === 'string' && r.detail_json.trim()) {
    try { const parsed = JSON.parse(r.detail_json) as unknown; if (isObj(parsed)) detail = parsed; else return fail('DETAIL_UNREADABLE'); } catch { return fail('DETAIL_UNREADABLE'); }
  }
  const cents = r.revenue_cents ?? detail.cents;
  const event: CrmEvent = {
    seq, eventId, kind: kind as CrmEventKind,
    batchId: text(r.batch_id), itemId: text(r.item_id), email: text(r.email)?.toLowerCase() ?? null,
    occurredAt, providerMessageId: text(r.provider_message_id), detail,
    revenueCents: typeof cents === 'number' && Number.isFinite(cents) ? cents : null,
    currency: text(r.currency ?? detail.currency)?.toUpperCase() ?? null,
  };
  switch (event.kind) {
    case 'sent':
      if (!event.batchId || !event.itemId) return fail('SENT_WITHOUT_KEY');
      if (!event.providerMessageId) return fail('SENT_REQUIRES_TRANSPORT_RECEIPT');
      break;
    case 'failed': case 'unknown': case 'refused':
      if (!event.batchId || !event.itemId) return fail('DISPATCH_EVENT_WITHOUT_KEY');
      break;
    case 'bounce':
      if (detail.kind !== 'recipient' && detail.kind !== 'sender') return fail('BOUNCE_WITHOUT_KIND');
      if (!event.itemId && !event.email) return fail('BOUNCE_WITHOUT_RECIPIENT');
      break;
    case 'reply':
      if (!text(detail.from) && !event.email) return fail('REPLY_WITHOUT_SENDER');
      if (!event.itemId && !event.email) return fail('REPLY_WITHOUT_TOUCH');
      break;
    case 'unsubscribe':
      if (!normalizeAddress(event.email)) return fail('UNSUBSCRIBE_WITHOUT_ADDRESS');
      break;
    case 'delivered':
      if (!event.itemId) return fail('DELIVERED_WITHOUT_ITEM');
      break;
    case 'paid':
      if (!Number.isInteger(event.revenueCents) || Number(event.revenueCents) <= 0) return fail('PAID_REQUIRES_INTEGER_CENTS');
      if (!event.currency) return fail('PAID_REQUIRES_CURRENCY');
      break;
    default:
      break;
  }
  return { ok: true, event };
}

function alreadyApplied(tenantId: string, providerEventId: string): boolean {
  return Boolean(getDb().prepare("SELECT 1 FROM ob_events WHERE tenant_id = ? AND source = 'crm' AND provider_event_id = ? LIMIT 1").get(tenantId, providerEventId));
}

/** The touch an event without an item id is about: the latest send to that address, else the latest staged touch. */
function touchForAddress(tenantId: string, address: string | null): string | null {
  if (!address) return null;
  for (const kind of ['SENT', 'STAGED']) {
    const row = getDb().prepare('SELECT touch_id FROM ob_events WHERE tenant_id = ? AND kind = ? AND address = ? AND touch_id IS NOT NULL ORDER BY occurred_at DESC, rowid DESC LIMIT 1').get(tenantId, kind, address) as Row | undefined;
    if (row?.touch_id) return String(row.touch_id);
  }
  return null;
}

function stagedAddress(tenantId: string, touchId: string | null): string | null {
  if (!touchId) return null;
  const row = getDb().prepare("SELECT address FROM ob_events WHERE tenant_id = ? AND touch_id = ? AND kind = 'STAGED' ORDER BY rowid ASC LIMIT 1").get(tenantId, touchId) as Row | undefined;
  return str(row?.address);
}

/** A delivery notice must read as one to the classifier, whatever display name the CRM kept. */
function dsnFrom(from: unknown): string {
  const f = String(from ?? '');
  return /mailer-daemon|postmaster/i.test(f) ? f : 'Mail Delivery Subsystem <mailer-daemon@crm-lane.invalid>';
}

/**
 * Apply ONE validated event. Returns duplicate:true when it was already applied (nothing written). Throws when a write
 * refuses it (the caller holds the cursor).
 */
export function applyCrmEvent(tenantId: string, e: CrmEvent, ctx: IngestContext): { duplicate: boolean; effect: string } {
  requireTenant(tenantId);
  ensureOutboundTables();
  const touchId = e.itemId ?? touchForAddress(tenantId, normalizeAddress(e.email));
  switch (e.kind) {
    case 'sent': {
      const r = recordSentReceipt(tenantId, { batchId: e.batchId!, itemId: e.itemId!, providerMessageId: e.providerMessageId, threadId: text(e.detail.thread_id), sentAt: e.occurredAt });
      return { duplicate: r.duplicate, effect: 'SENT' };
    }
    case 'failed': case 'unknown': case 'refused': {
      const to = DISPATCH_KIND[e.kind]!;
      const row = readDispatchRow(tenantId, e.batchId!, e.itemId!);
      if (!row) return { duplicate: true, effect: 'no change (no dispatch row)' };
      // Only a move the state machine allows (never out of SENT; a "not sent" row may become UNKNOWN on the CRM's word).
      const moved = recordDispatchOutcome(tenantId, e.batchId!, e.itemId!, to, text(e.detail.code) ?? `CRM_${to}`, 'the CRM event feed');
      return { duplicate: !moved, effect: moved ? to : `no change (${row.state})` };
    }
    case 'bounce': {
      if (alreadyApplied(tenantId, e.eventId)) return { duplicate: true, effect: 'BOUNCED' };
      const address = normalizeAddress(e.email) ?? stagedAddress(tenantId, touchId);
      if (e.detail.kind === 'sender') {
        // The sending account itself was refused: not the recipient's fault, but nothing may go out until the owner looks.
        appendOutboundEvent({ tenantId, kind: 'BOUNCED', touchId, source: 'crm', occurredAt: e.occurredAt, providerEventId: e.eventId, replyDisposition: 'BOUNCE_TEMPORARY', ...(address ? { address } : {}) });
        tripOutbound(tenantId, 'the CRM reports the sending account was blocked');
        return { duplicate: false, effect: 'BOUNCE_TEMPORARY + TRIPPED' };
      }
      const routed = routeReply(tenantId, {
        replyId: e.eventId, providerEventId: e.eventId, touchId, receivedAt: e.occurredAt,
        from: dsnFrom(e.detail.from), subject: String(e.detail.subject ?? 'Delivery Status Notification'), body: String(e.detail.text ?? e.detail.snippet ?? ''),
      }, { bookingLink: ctx.bookingLink, senderIdentity: ctx.senderIdentity, source: 'crm' });
      if (routed.disposition === 'NEEDS_OWNER') {
        // Solomon could not read a status; the CRM says the recipient refused it. Conservative: a hard bounce that
        // counts toward the trailing stop, and the address is suppressed.
        appendOutboundEvent({ tenantId, kind: 'BOUNCED', touchId, source: 'crm', occurredAt: e.occurredAt, providerEventId: e.eventId, replyDisposition: 'BOUNCE_HARD', ...(address ? { address } : {}) });
        if (address) recordSuppression({ tenantId, scope: 'address', key: address, reason: 'BOUNCE_HARD', source: CRM_SUPPRESSION_SOURCE, evidenceRef: `crm-bounce:${e.eventId}` });
        return { duplicate: false, effect: 'BOUNCE_HARD (the CRM said recipient)' };
      }
      return { duplicate: false, effect: routed.disposition };
    }
    case 'reply': {
      if (alreadyApplied(tenantId, e.eventId)) return { duplicate: true, effect: 'REPLIED' };
      const threadRef = text(e.detail.reply_id) ?? e.eventId.replace(/^reply:/, '');
      const routed = routeReply(tenantId, {
        replyId: e.eventId, providerEventId: e.eventId, touchId, receivedAt: e.occurredAt, threadRef,
        from: text(e.detail.from) ?? String(e.email), subject: String(e.detail.subject ?? ''), body: String(e.detail.snippet ?? e.detail.text ?? ''),
      }, { bookingLink: ctx.bookingLink, senderIdentity: ctx.senderIdentity, source: 'crm' });
      return { duplicate: false, effect: `${routed.disposition} → ${routed.action.kind}` };
    }
    case 'unsubscribe': {
      if (alreadyApplied(tenantId, e.eventId)) return { duplicate: true, effect: 'UNSUBSCRIBED' };
      const address = normalizeAddress(e.email)!;
      appendOutboundEvent({ tenantId, kind: 'UNSUBSCRIBED', touchId, source: 'crm', occurredAt: e.occurredAt, providerEventId: e.eventId, address });
      // The CRM already holds this one (it recorded the click), so it is not queued back to it.
      recordSuppression({ tenantId, scope: 'address', key: address, reason: 'UNSUBSCRIBE', source: CRM_SUPPRESSION_SOURCE, evidenceRef: `crm-unsub:${e.eventId}` });
      return { duplicate: false, effect: 'UNSUBSCRIBED + suppressed' };
    }
    default: {
      const kind = LEDGER_KIND[e.kind];
      if (!kind) throw new Error(`UNKNOWN_KIND: ${e.kind}`);
      const r = appendOutboundEvent({
        tenantId, kind, touchId, source: 'crm', occurredAt: e.occurredAt, providerEventId: e.eventId,
        ...(e.email && normalizeAddress(e.email) ? { address: e.email } : {}),
        ...(kind === 'PAID' ? { revenueCents: e.revenueCents!, currency: e.currency! } : {}),
      });
      return { duplicate: r.duplicate, effect: kind };
    }
  }
}

let crashAt: ((e: CrmEvent, phase: 'before-apply' | 'after-apply') => boolean) | null = null;
/**
 * Test seam (I09): simulate the process dying just before an event is applied, or after its writes and before its
 * cursor moves. Either way the next pull re-reads it from the cursor; nothing is lost and nothing doubles.
 */
export function __setIngestCrashForTests(fn: ((e: CrmEvent, phase: 'before-apply' | 'after-apply') => boolean) | null): void { crashAt = fn; }

export interface IngestResult { applied: number; duplicates: number; lastSeq: number; held: { eventId: string; reason: string } | null }

/**
 * Apply one page of the feed in seq order, moving the cursor after each event. Stops at the first event that cannot
 * be applied: the cursor holds just before it and the ledger says so once.
 */
export function ingestCrmEvents(tenantId: string, raw: unknown[], ctx: IngestContext): IngestResult {
  requireTenant(tenantId);
  let cursor = readCrmSync(tenantId).eventsSeq;
  const from = cursor;
  const rows = (Array.isArray(raw) ? raw : []).map((r) => ({ r, v: validateCrmEvent(r) }));
  // Order by seq; an unreadable row sorts where its seq says, or first when it has none (it holds the cursor).
  rows.sort((a, b) => (a.v.ok ? a.v.event.seq : a.v.seq ?? 0) - (b.v.ok ? b.v.event.seq : b.v.seq ?? 0));
  const out: IngestResult = { applied: 0, duplicates: 0, lastSeq: cursor, held: null };
  for (const { r, v } of rows) {
    if (!v.ok) {
      if (v.seq !== null && v.seq <= cursor) continue;
      const id = v.eventId ?? `seq:${v.seq ?? '?'}`;
      holdEventsCursor(tenantId, id, v.reason, v.seq, isObj(r) ? text(r.kind) : null);
      out.held = { eventId: id, reason: v.reason };
      break;
    }
    const e = v.event;
    if (e.seq <= cursor) continue;
    let result: { duplicate: boolean; effect: string };
    if (crashAt?.(e, 'before-apply')) throw new Error(`SIMULATED_CRASH before applying ${e.eventId}`);
    try {
      result = applyCrmEvent(tenantId, e, ctx);
    } catch (error) {
      const reason = (error instanceof Error ? error.message : String(error)).replace(/^FAIL_CLOSED: Governed mutation "[^"]*" failed: /, '');
      holdEventsCursor(tenantId, e.eventId, reason, e.seq, e.kind);
      out.held = { eventId: e.eventId, reason };
      break;
    }
    if (crashAt?.(e, 'after-apply')) throw new Error(`SIMULATED_CRASH after applying ${e.eventId}`);
    advanceEventsCursor(tenantId, e.seq);
    cursor = e.seq;
    out.lastSeq = e.seq;
    if (result.duplicate) out.duplicates += 1; else out.applied += 1;
  }
  if (out.applied > 0) {
    outboundLedger({ tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.crm-ingest.applied', detail: { fromSeq: from, toSeq: out.lastSeq, applied: out.applied, duplicates: out.duplicates } });
  }
  return out;
}

// ── suppressions from the CRM ─────────────────────────────────────────────────────────────────────────────
/**
 * Pure. The CRM's reason → Solomon's. Unknown reasons still suppress (MANUAL): a row that exists always wins. The CRM
 * stores what Solomon pushed as "solomon:<reason>", so those map back to the reason Solomon recorded (a no-op re-pull).
 */
export function mapCrmSuppressionReason(reason: unknown): SuppressionReason {
  const r = String(reason ?? '').trim().toLowerCase().replace(/^solomon:/, '');
  if (['unsubscribe', 'unsubscribed', 'opt-out', 'optout', 'opt_out', 'reply-optout', 'newsletter-unsubscribe'].includes(r)) return 'UNSUBSCRIBE';
  if (['bounce', 'bounced', 'hard-bounce', 'hard_bounce', 'bounce_hard'].includes(r)) return 'BOUNCE_HARD';
  if (r === 'complaint' || r === 'spam') return 'COMPLAINT';
  return 'MANUAL';
}

/** Solomon's reason → the CRM's (suppression_add). */
export function crmReasonFor(reason: string): string {
  switch (reason) {
    case 'UNSUBSCRIBE': return 'unsubscribe';
    case 'BOUNCE_HARD': return 'bounce';
    case 'COMPLAINT': return 'complaint';
    default: return 'manual';
  }
}

/** One page of suppression_list → ob_suppressions (source 'crm', never queued back). Returns the keyset position after it. */
export function applyCrmSuppressionPage(tenantId: string, rows: unknown[]): { added: number; existing: number; skipped: number; last: { created_at: unknown; email: unknown } | null } {
  requireTenant(tenantId);
  const out = { added: 0, existing: 0, skipped: 0, last: null as { created_at: unknown; email: unknown } | null };
  for (const raw of Array.isArray(rows) ? rows : []) {
    const r = isObj(raw) ? raw : {};
    const email = text(r.email)?.toLowerCase() ?? null;
    const domain = text(r.domain)?.toLowerCase().replace(/^@+/, '') ?? null;
    const key = email ?? domain;
    out.last = { created_at: r.created_at ?? null, email: key };
    if (!key) { out.skipped += 1; continue; }
    const reason = String(r.reason ?? 'manual');
    const { created } = recordSuppression({ tenantId, scope: email ? 'address' : 'domain', key, reason: mapCrmSuppressionReason(reason), source: CRM_SUPPRESSION_SOURCE, evidenceRef: `crm-supp:${reason.slice(0, 40)}:${key}` });
    if (created) out.added += 1; else out.existing += 1;
  }
  return out;
}
