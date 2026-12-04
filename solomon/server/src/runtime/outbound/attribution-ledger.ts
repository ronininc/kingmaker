// ATTRIBUTION LEDGER — one row per outbound fact, from STAGED to PAID, so a segment is ranked by the
// money it made and not by its reply rate.
//
// Invariants:
//   • SENT needs a transport receipt (providerMessageId) from a transport source. Solomon never infers a
//     send: a 'local' SENT is refused, so a logged-but-untransmitted message can never count as sent.
//   • PAID needs integer cents > 0 and a currency.
//   • (source, providerEventId) is idempotent: ingesting the same provider event twice is a no-op.
//   • BOUNCED needs a disposition (BOUNCE_HARD or BOUNCE_TEMPORARY): a bounce nobody classified would
//     otherwise be invisible to the funnel and to the trailing stop.
//   • An event with a touchId takes segment/campaign ONLY from that touch's STAGED row (null when the row
//     has none or does not exist); a caller-supplied segment never overrides it. An event without a touch
//     is unattributed: it never lands on a segment (unattributedRevenueCents reports it instead).
//   • Funnel counts are distinct touches per kind. `bounced` counts only hard bounces. Every rate carries
//     its numerator and denominator: bounce = bounced/sent, everything else /delivered.
//
// Append-only: no row is ever changed or removed.
import { getDb } from '../../storage/db.js';
import { ensureOutboundTables, outboundId, outboundNow, outboundTransaction, requireTenant, str, type Row } from './store.js';
import { normalizeAddress } from './suppression.js';

export type OutboundEventKind = 'STAGED' | 'APPROVED' | 'SENT' | 'DELIVERED' | 'BOUNCED' | 'COMPLAINED' | 'UNSUBSCRIBED' | 'REPLIED'
  | 'MEETING_BOOKED' | 'MEETING_HELD' | 'DEAL_CREATED' | 'DEAL_WON' | 'DEAL_LOST' | 'PAID';
export const OUTBOUND_EVENT_KINDS: readonly OutboundEventKind[] = ['STAGED', 'APPROVED', 'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'UNSUBSCRIBED', 'REPLIED',
  'MEETING_BOOKED', 'MEETING_HELD', 'DEAL_CREATED', 'DEAL_WON', 'DEAL_LOST', 'PAID'];

/**
 * The reply router's classification (re-exported there). Kept here so the ledger can validate it.
 * NOT_NOW is an 11th disposition beyond the architecture's ten: a "not right now" is a timing answer with
 * its own 30-day hold, where NOT_INTERESTED closes the contact for a year (behavior-spec D5).
 */
export type ReplyDisposition = 'BOUNCE_HARD' | 'BOUNCE_TEMPORARY' | 'COMPLAINT' | 'UNSUBSCRIBE' | 'OUT_OF_OFFICE' | 'NOT_NOW' | 'NOT_INTERESTED'
  | 'INTERESTED' | 'REFERRAL' | 'QUESTION' | 'NEEDS_OWNER';
export const REPLY_DISPOSITIONS: readonly ReplyDisposition[] = ['BOUNCE_HARD', 'BOUNCE_TEMPORARY', 'COMPLAINT', 'UNSUBSCRIBE', 'OUT_OF_OFFICE', 'NOT_NOW', 'NOT_INTERESTED',
  'INTERESTED', 'REFERRAL', 'QUESTION', 'NEEDS_OWNER'];

export type OutboundEventSource = 'local' | 'crm' | 'gmail';
const SOURCES: readonly OutboundEventSource[] = ['local', 'crm', 'gmail'];

export interface OutboundEventInput {
  tenantId: string;
  kind: OutboundEventKind;
  touchId: string | null;
  source: OutboundEventSource;
  occurredAt: string;
  providerEventId?: string;
  providerMessageId?: string;
  segmentId?: string;
  campaignId?: string;
  mailboxId?: string;
  batchId?: string;
  contactKey?: string;
  address?: string;
  replyDisposition?: ReplyDisposition;
  revenueCents?: number;
  currency?: string;
  approvalId?: string;
}

const clean = (v: unknown): string | null => { const s = String(v ?? '').trim(); return s ? s : null; };

export function appendOutboundEvent(e: OutboundEventInput): { eventId: string; duplicate: boolean } {
  requireTenant(e.tenantId);
  if (!OUTBOUND_EVENT_KINDS.includes(e.kind)) throw new Error('INVALID_EVENT_KIND');
  if (!SOURCES.includes(e.source)) throw new Error('INVALID_EVENT_SOURCE');
  const occurredMs = Date.parse(String(e.occurredAt ?? ''));
  if (!Number.isFinite(occurredMs)) throw new Error('INVALID_OCCURRED_AT');
  const occurredAt = new Date(occurredMs).toISOString();
  const providerEventId = clean(e.providerEventId);
  const providerMessageId = clean(e.providerMessageId);
  if (e.kind === 'SENT' && (!providerMessageId || e.source === 'local')) throw new Error('SENT_REQUIRES_TRANSPORT_RECEIPT');
  if (e.revenueCents !== undefined && e.revenueCents !== null && (!Number.isInteger(e.revenueCents) || e.revenueCents < 0)) throw new Error('INVALID_REVENUE_CENTS');
  if (e.kind === 'PAID' && (!Number.isInteger(e.revenueCents) || Number(e.revenueCents) <= 0 || !clean(e.currency))) throw new Error('PAID_REQUIRES_INTEGER_CENTS_AND_CURRENCY');
  if (e.source !== 'local' && !providerEventId) throw new Error('PROVIDER_EVENT_ID_REQUIRED');
  if (e.replyDisposition !== undefined && !REPLY_DISPOSITIONS.includes(e.replyDisposition)) throw new Error('INVALID_REPLY_DISPOSITION');
  if (e.kind === 'BOUNCED' && e.replyDisposition !== 'BOUNCE_HARD' && e.replyDisposition !== 'BOUNCE_TEMPORARY') throw new Error('BOUNCED_REQUIRES_DISPOSITION');
  const touchId = clean(e.touchId);

  const result = outboundTransaction('outbound.event', () => {
    const db = getDb();
    if (providerEventId) {
      const existing = db.prepare('SELECT event_id FROM ob_events WHERE tenant_id = ? AND source = ? AND provider_event_id = ?').get(e.tenantId, e.source, providerEventId) as Row | undefined;
      if (existing) return { eventId: String(existing.event_id), duplicate: true };
    }
    // Attribution: the touch's first STAGED row is the only source of segment and campaign. The STAGED
    // row itself is the one place a segment enters the ledger; every later event inherits it or stays null.
    let segmentId: string | null = null;
    let campaignId: string | null = null;
    let contactKey = clean(e.contactKey);
    let address = e.address ? (normalizeAddress(e.address) ?? clean(e.address)?.toLowerCase() ?? null) : null;
    if (touchId) {
      const staged = db.prepare("SELECT segment_id, campaign_id, contact_key, address FROM ob_events WHERE tenant_id = ? AND touch_id = ? AND kind = 'STAGED' ORDER BY created_at ASC, rowid ASC LIMIT 1")
        .get(e.tenantId, touchId) as Row | undefined;
      if (staged) {
        segmentId = str(staged.segment_id);
        campaignId = str(staged.campaign_id);
      } else if (e.kind === 'STAGED') {
        segmentId = clean(e.segmentId);
        campaignId = clean(e.campaignId);
      }
      contactKey = contactKey ?? str(staged?.contact_key);
      address = address ?? str(staged?.address);
    }
    const eventId = outboundId('obe');
    db.prepare(`INSERT INTO ob_events (event_id, tenant_id, kind, touch_id, contact_key, address, segment_id, campaign_id, mailbox_id, batch_id, source,
        provider_event_id, provider_message_id, reply_disposition, revenue_cents, currency, approval_id, occurred_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      eventId, e.tenantId, e.kind, touchId, contactKey, address, segmentId, campaignId, clean(e.mailboxId), clean(e.batchId), e.source,
      providerEventId, providerMessageId, e.replyDisposition ?? null, e.revenueCents ?? null, clean(e.currency)?.toUpperCase() ?? null, clean(e.approvalId),
      occurredAt, outboundNow());
    return { eventId, duplicate: false };
  });
  return result;
}

// ── funnel + ranking ──────────────────────────────────────────────────────────────────────────────
export interface FunnelCounts {
  sent: number; delivered: number; bounced: number; complained: number; unsubscribed: number; replied: number;
  positiveReplies: number; meetingsBooked: number; meetingsHeld: number; dealsWon: number; revenueCents: number;
}
export interface Rate { numerator: number; denominator: number; value: number | null }

export function rate(numerator: number, denominator: number): Rate {
  return { numerator, denominator, value: denominator > 0 ? numerator / denominator : null };
}

export function emptyFunnel(): FunnelCounts {
  return { sent: 0, delivered: 0, bounced: 0, complained: 0, unsubscribed: 0, replied: 0, positiveReplies: 0, meetingsBooked: 0, meetingsHeld: 0, dealsWon: 0, revenueCents: 0 };
}

type TouchSets = { [K in Exclude<keyof FunnelCounts, 'revenueCents'>]: Set<string> };

/**
 * Distinct touches per kind, per segment. `replied` leaves out out-of-office auto-replies (not a human
 * reply); `complained` and `unsubscribed` include replies the router classified that way.
 */
export function funnelBySegment(tenantId: string, opts: { since?: string; campaignId?: string } = {}): Map<string, FunnelCounts> {
  requireTenant(tenantId);
  ensureOutboundTables();
  const where = ['tenant_id = ?', 'segment_id IS NOT NULL'];
  const args: string[] = [tenantId];
  if (opts.since) { where.push('occurred_at >= ?'); args.push(opts.since); }
  if (opts.campaignId) { where.push('campaign_id = ?'); args.push(opts.campaignId); }
  const rows = getDb().prepare(`SELECT kind, touch_id, segment_id, reply_disposition, revenue_cents FROM ob_events WHERE ${where.join(' AND ')}`).all(...args) as Row[];

  const sets = new Map<string, TouchSets>();
  const revenue = new Map<string, number>();
  for (const row of rows) {
    const seg = String(row.segment_id);
    if (!sets.has(seg)) {
      sets.set(seg, { sent: new Set(), delivered: new Set(), bounced: new Set(), complained: new Set(), unsubscribed: new Set(), replied: new Set(),
        positiveReplies: new Set(), meetingsBooked: new Set(), meetingsHeld: new Set(), dealsWon: new Set() });
      revenue.set(seg, 0);
    }
    const s = sets.get(seg)!;
    const touch = str(row.touch_id);
    const disposition = str(row.reply_disposition);
    const kind = String(row.kind);
    if (kind === 'PAID') revenue.set(seg, (revenue.get(seg) ?? 0) + Number(row.revenue_cents ?? 0));
    if (!touch) continue;
    switch (kind) {
      case 'SENT': s.sent.add(touch); break;
      case 'DELIVERED': s.delivered.add(touch); break;
      case 'BOUNCED': if (disposition === 'BOUNCE_HARD') s.bounced.add(touch); break;
      case 'COMPLAINED': s.complained.add(touch); break;
      case 'UNSUBSCRIBED': s.unsubscribed.add(touch); break;
      case 'REPLIED':
        if (disposition !== 'OUT_OF_OFFICE') s.replied.add(touch);
        if (disposition === 'INTERESTED' || disposition === 'REFERRAL') s.positiveReplies.add(touch);
        if (disposition === 'COMPLAINT') s.complained.add(touch);
        if (disposition === 'UNSUBSCRIBE') s.unsubscribed.add(touch);
        break;
      case 'MEETING_BOOKED': s.meetingsBooked.add(touch); break;
      case 'MEETING_HELD': s.meetingsHeld.add(touch); break;
      case 'DEAL_WON': s.dealsWon.add(touch); break;
      default: break;
    }
  }
  const out = new Map<string, FunnelCounts>();
  for (const [seg, s] of sets) {
    out.set(seg, {
      sent: s.sent.size, delivered: s.delivered.size, bounced: s.bounced.size, complained: s.complained.size, unsubscribed: s.unsubscribed.size,
      replied: s.replied.size, positiveReplies: s.positiveReplies.size, meetingsBooked: s.meetingsBooked.size, meetingsHeld: s.meetingsHeld.size,
      dealsWon: s.dealsWon.size, revenueCents: revenue.get(seg) ?? 0,
    });
  }
  return out;
}

/** Revenue, then meetings, then positive replies (all descending), then segmentId ascending. */
export function rankSegmentsByRevenue(f: Map<string, FunnelCounts>): Array<{ segmentId: string; revenueCents: number; meetingsBooked: number; positiveReplies: number; replyRate: Rate; revenuePerSend: Rate }> {
  return [...f.entries()]
    .map(([segmentId, c]) => ({
      segmentId,
      revenueCents: c.revenueCents,
      meetingsBooked: c.meetingsBooked,
      positiveReplies: c.positiveReplies,
      replyRate: rate(c.replied, c.delivered),
      revenuePerSend: rate(c.revenueCents, c.sent),
    }))
    .sort((a, b) => b.revenueCents - a.revenueCents
      || b.meetingsBooked - a.meetingsBooked
      || b.positiveReplies - a.positiveReplies
      || (a.segmentId < b.segmentId ? -1 : a.segmentId > b.segmentId ? 1 : 0));
}

/** PAID money that no touch explains. Shown, never spread across segments. */
export function unattributedRevenueCents(tenantId: string): number {
  requireTenant(tenantId);
  ensureOutboundTables();
  const row = getDb().prepare("SELECT COALESCE(SUM(revenue_cents), 0) AS cents FROM ob_events WHERE tenant_id = ? AND kind = 'PAID' AND segment_id IS NULL").get(tenantId) as Row;
  return Number(row.cents ?? 0);
}

/** True when any SENT exists for (segment, campaign). A test declared after this point is refused. */
export function hasSentFor(tenantId: string, segmentId: string, campaignId: string): boolean {
  ensureOutboundTables();
  return Boolean(getDb().prepare("SELECT 1 FROM ob_events WHERE tenant_id = ? AND kind = 'SENT' AND segment_id = ? AND campaign_id = ? LIMIT 1").get(tenantId, segmentId, campaignId));
}
