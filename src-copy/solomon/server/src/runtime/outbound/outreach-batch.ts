// FROZEN OUTREACH BATCH — what the owner approves with one "Send All", byte for byte.
//
// Same boundary as the supplier-negotiation morning queue (copied as a pattern, not imported): the batch
// is frozen and hashed (sha256 of canonicalJson over tenant, day, items, sender identity and expiry); the
// approval binds that exact hash, needs a named human, and authorizes dispatch of those items ONLY. It
// never purchases, spends, raises caps, un-suppresses or re-arms. Approval transmits nothing: it writes
// APPROVED events, never SENT (a SENT needs the transport's receipt, see attribution-ledger.ts).
//
// CAN-SPAM: the freeze appends the footer (sender name, postal address, unsubscribe line); the composer
// never does. A batch whose sender identity is incomplete is BLOCKED_COMPLIANCE and cannot be approved.
//
// Approval checks, in order, each one throwing: BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN, BATCH_NOT_FOUND,
// OUTBOUND_STOPPED, STOP_CONDITION_TRIPPED, COMPLIANCE_INCOMPLETE, BATCH_NOT_STAGED, BATCH_EXPIRED,
// BATCH_MANIFEST_MISMATCH (recomputed from the stored JSON and compared to what the owner saw), BATCH_EMPTY,
// BATCH_CONTAINS_INELIGIBLE (the full cheap screen re-run at approval time), DRAFT_ALREADY_BATCHED.
// Time is the outbound clock only: no caller can backdate an approval past the batch's expiry.
// Every refusal is written to the ledger with its code (an audit failure never masks the refusal).
//
// The freeze also refuses two items with one id (DUPLICATE_ITEM_ID) or one recipient twice
// (DUPLICATE_RECIPIENT), and strips CR/LF and other control characters from every header-bound field, so
// a business name like "Evil Co\r\nBcc: …" can never become an extra header.
//
// Slice 3 (slice3-plan §3.2): three more HASHED item fields put "who sends, and the working opt-out" inside the
// owner's hash: fromAddress (the planner's mailbox address), unsubscribeToken (24 random bytes as hex, minted when
// the item enters a batch) and threadRef (BOOKING_REPLY only: the CRM reply the answer threads under). With an
// https unsubscribeBaseUrl the footer's last line becomes "<unsubscribeLine> <unsubscribeBaseUrl><token>", the
// CRM stores the token for its existing one-click endpoint, and sealedBatch() is exactly what the CRM re-hashes.
// A batch frozen without these fields is still approvable, but the dispatch lane refuses it (ITEM_NOT_DISPATCHABLE).
import { getDb } from '../../storage/db.js';
import { sha256 } from '../../utils/hashing.js';
import { appendOutboundEvent } from './attribution-ledger.js';
import { getOutboundControl } from './control.js';
import { checkAndTripOutbound } from './kill-rules.js';
import { endOfLocalDay, requireTimeZone } from './local-time.js';
import { ensureOutboundTables, headerSafe, outboundId, outboundLedger, outboundNow, outboundTransaction, parseJson, requireTenant, type Row } from './store.js';
import { addressDomain, loadEligibilityContext, normalizeAddress, screenSendEligibility, type EligibilityContext } from './suppression.js';

export interface SenderIdentity { fromName: string; postalAddress: string; unsubscribeLine: string }

export interface ActionReceipt {
  leadEngineRunId: string | null;
  verifierChecks: number;
  verifierCostMicros: number;
  modelCalls: number;
  expected: { basis: string; numerator: number; denominator: number } | null;
}

export interface OutreachItem {
  itemId: string;
  kind: 'FIRST_TOUCH' | 'BOOKING_REPLY';
  segmentId: string;
  campaignId: string;
  contactKey: string;
  to: string;
  mailboxId: string | null;
  plannedAt: string | null;
  subject: string;
  body: string;
  inReplyToTouchId: string | null;
  evidence: string[];
  receipt: ActionReceipt;
  /** Slice 3, hashed: the address of the mailbox the planner picked. The CRM lane sends only from its own sender. */
  fromAddress?: string | null;
  /** Slice 3, hashed: 48 hex characters, minted when the item enters a batch (the body's link and RFC 8058 one-click). */
  unsubscribeToken?: string | null;
  /** Slice 3, hashed, BOOKING_REPLY only: the CRM campaign_replies id whose Gmail thread the answer joins. */
  threadRef?: string | null;
}

/** The token format the CRM stores as campaign_recipients.unsubscribe_token. */
export const UNSUBSCRIBE_TOKEN_RE = /^[0-9a-f]{48}$/;

export type OutreachBatchStatus = 'STAGED' | 'BLOCKED_COMPLIANCE' | 'APPROVED' | 'SUPERSEDED' | 'EXPIRED';

export interface OutreachBatch {
  batchId: string;
  tenantId: string;
  preparedFor: string;
  /** The IANA zone whose local day preparedFor is (the tenant's business zone). expiresAt is that day's end. */
  timezone: string;
  status: OutreachBatchStatus;
  items: OutreachItem[];
  screenedOut: Array<{ contactKey: string; address: string | null; reason: string }>;
  senderIdentity: SenderIdentity;
  manifestHash: string;
  totals: ActionReceipt & { leadEngineRuns: number };
  createdAt: string;
  expiresAt: string;
  /** Slice 3, NOT hashed (like timezone): the https base the footer link was built from, kept so a drop re-freezes identically. */
  unsubscribeBaseUrl?: string | null;
}

export interface OutreachBatchApproval {
  batchId: string;
  approvedBy: string;
  approvedAt: string;
  manifestHash: string;
  itemCount: number;
  authority: 'DISPATCH_EXACT_OUTREACH_BATCH';
  excludedAuthority: readonly ['PURCHASE', 'SPEND_MONEY', 'SIGN_CONTRACT', 'PUBLISH', 'RAISE_CAPS', 'UNSUPPRESS', 'REARM'];
  /** Structurally false. Approval is not a send. */
  transmitted: false;
}

const EXCLUDED_AUTHORITY = ['PURCHASE', 'SPEND_MONEY', 'SIGN_CONTRACT', 'PUBLISH', 'RAISE_CAPS', 'UNSUPPRESS', 'REARM'] as const;

export type SealedOutreachBatch = Pick<OutreachBatch, 'tenantId' | 'preparedFor' | 'items' | 'senderIdentity' | 'expiresAt'>;

/** Every field that could change who gets what, from whom, until when: exactly what the hash covers and what the CRM re-hashes. */
export function sealedBatch(b: SealedOutreachBatch): SealedOutreachBatch {
  return { tenantId: b.tenantId, preparedFor: b.preparedFor, items: b.items, senderIdentity: b.senderIdentity, expiresAt: b.expiresAt };
}

/** sha256(canonicalJson(sealedBatch(b))). The CRM's port must reproduce it byte for byte (tests/outbound-dispatch D03). */
export function outreachBatchManifestHash(b: SealedOutreachBatch): string {
  return sha256(sealedBatch(b));
}

/** The footer; with an unsubscribe URL the last line carries it after the configured unsubscribe line. */
export function complianceFooter(s: SenderIdentity, unsubscribeUrl: string | null = null): string {
  return `\n\n--\n${s.fromName.trim()}\n${s.postalAddress.trim()}\n${s.unsubscribeLine.trim()}${unsubscribeUrl ? ` ${unsubscribeUrl}` : ''}`;
}

/** An https base the token is appended to, or null (no link is built). */
export function safeUnsubscribeBaseUrl(raw: unknown): string | null {
  const v = String(raw ?? '').trim();
  if (!v || /[\s\u0000-\u001f\u007f]/.test(v) || !/^https:\/\/[^/?#\s]+/i.test(v)) return null;
  return v;
}

function identityComplete(s: SenderIdentity | null | undefined): boolean {
  return Boolean(s && String(s.postalAddress ?? '').trim() && String(s.unsubscribeLine ?? '').trim() && String(s.fromName ?? '').trim());
}

function bodiesCarryUnsubscribe(items: OutreachItem[], s: SenderIdentity): boolean {
  const line = String(s.unsubscribeLine ?? '').trim();
  return Boolean(line) && items.every((item) => String(item.body ?? '').includes(line));
}

/** One header-safe line (defined in store.ts so the reply router normalises footers the same way). */
export { headerSafe };

/** A body keeps its line breaks (normalized to LF) and tabs; every other control character is removed. */
function bodySafe(value: unknown): string {
  return String(value ?? '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
}

/**
 * Pure (no storage). Appends the compliance footer to every body that does not already end with it, sets
 * expiresAt to the end of preparedFor in the batch's zone, and hashes. Incomplete identity → BLOCKED_COMPLIANCE.
 * A caller-supplied expiresAt is ignored: the expiry is always derived from preparedFor and the zone.
 * Throws DUPLICATE_ITEM_ID / DUPLICATE_RECIPIENT: one batch never carries the same touch or address twice.
 */
export function freezeOutreachBatch(i: Omit<OutreachBatch, 'status' | 'manifestHash' | 'batchId' | 'createdAt' | 'expiresAt'> & { expiresAt?: string }): OutreachBatch {
  requireTenant(i.tenantId);
  const timezone = requireTimeZone(i.timezone);
  const expiresAt = endOfLocalDay(i.preparedFor, timezone);
  const senderIdentity: SenderIdentity = {
    fromName: headerSafe(i.senderIdentity?.fromName),
    postalAddress: headerSafe(i.senderIdentity?.postalAddress),
    unsubscribeLine: headerSafe(i.senderIdentity?.unsubscribeLine),
  };
  const complete = identityComplete(senderIdentity);
  const baseUrl = safeUnsubscribeBaseUrl(i.unsubscribeBaseUrl);
  const items: OutreachItem[] = (i.items ?? []).map((item) => {
    const body = bodySafe(item.body);
    // Slice 3 fields are carried only when the caller set them, so a batch frozen without them hashes as before.
    const extra: Partial<Pick<OutreachItem, 'fromAddress' | 'unsubscribeToken' | 'threadRef'>> = {};
    if (item.fromAddress !== undefined) extra.fromAddress = item.fromAddress == null ? null : normalizeAddress(headerSafe(item.fromAddress)) ?? null;
    if (item.unsubscribeToken !== undefined) extra.unsubscribeToken = item.unsubscribeToken == null ? null : headerSafe(item.unsubscribeToken).toLowerCase();
    if (item.threadRef !== undefined) extra.threadRef = item.threadRef == null ? null : headerSafe(item.threadRef) || null;
    const token = extra.unsubscribeToken && UNSUBSCRIBE_TOKEN_RE.test(extra.unsubscribeToken) ? extra.unsubscribeToken : null;
    const footer = complete ? complianceFooter(senderIdentity, baseUrl && token ? `${baseUrl}${token}` : null) : '';
    return {
      ...item,
      ...extra,
      to: String(item.to ?? '').replace(/[\u0000-\u0020\u007f\u2028\u2029]+/g, '').toLowerCase(),
      subject: headerSafe(item.subject),
      body: complete && !body.endsWith(footer) ? `${body.trimEnd()}${footer}` : body,
      evidence: [...(item.evidence ?? [])],
      receipt: { ...item.receipt },
    };
  });
  const ids = new Set<string>();
  const recipients = new Set<string>();
  for (const item of items) {
    if (ids.has(item.itemId)) throw new Error('DUPLICATE_ITEM_ID');
    ids.add(item.itemId);
    const recipient = normalizeAddress(item.to) ?? item.to;
    if (recipients.has(recipient)) throw new Error('DUPLICATE_RECIPIENT');
    recipients.add(recipient);
  }
  const status: OutreachBatchStatus = complete && bodiesCarryUnsubscribe(items, senderIdentity) ? 'STAGED' : 'BLOCKED_COMPLIANCE';
  const sealed = { tenantId: i.tenantId, preparedFor: i.preparedFor, items, senderIdentity, expiresAt };
  return {
    batchId: outboundId('obb'),
    ...sealed,
    timezone,
    ...(baseUrl ? { unsubscribeBaseUrl: baseUrl } : {}),
    status,
    screenedOut: [...(i.screenedOut ?? [])],
    totals: { ...i.totals },
    manifestHash: outreachBatchManifestHash(sealed),
    createdAt: outboundNow(),
  };
}

function toBatch(row: Row): OutreachBatch {
  const stored = parseJson<OutreachBatch | null>(row.batch_json, null);
  if (!stored) throw new Error('BATCH_UNREADABLE');
  // The status column is authoritative; the JSON is the frozen content.
  return { ...stored, status: String(row.status) as OutreachBatchStatus, manifestHash: String(row.manifest_hash) };
}

function getBatch(tenantId: string, batchId: string): { batch: OutreachBatch; row: Row } | null {
  ensureOutboundTables();
  const row = getDb().prepare('SELECT * FROM ob_batches WHERE tenant_id = ? AND batch_id = ?').get(tenantId, batchId) as Row | undefined;
  return row ? { batch: toBatch(row), row } : null;
}

function insertBatch(b: OutreachBatch): void {
  getDb().prepare(`INSERT INTO ob_batches (tenant_id, batch_id, prepared_for, status, manifest_hash, batch_json, approved_by, approved_at, expires_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`).run(b.tenantId, b.batchId, b.preparedFor, b.status, b.manifestHash, JSON.stringify(b), b.expiresAt, b.createdAt);
}

/** The one live (STAGED, BLOCKED_COMPLIANCE or APPROVED) batch for the day, or null. */
export function getLiveBatch(tenantId: string, preparedFor: string): OutreachBatch | null {
  requireTenant(tenantId);
  ensureOutboundTables();
  const row = getDb().prepare("SELECT * FROM ob_batches WHERE tenant_id = ? AND prepared_for = ? AND status IN ('STAGED', 'BLOCKED_COMPLIANCE', 'APPROVED') ORDER BY created_at DESC LIMIT 1")
    .get(tenantId, preparedFor) as Row | undefined;
  return row ? toBatch(row) : null;
}

/** Item ids carried by any STAGED or APPROVED batch that has not expired yet (any day). */
export function liveBatchItemIds(tenantId: string, now: string): Set<string> {
  ensureOutboundTables();
  const ids = new Set<string>();
  for (const row of getDb().prepare("SELECT batch_json FROM ob_batches WHERE tenant_id = ? AND status IN ('STAGED', 'APPROVED') AND expires_at > ?").all(tenantId, now) as Row[]) {
    for (const item of parseJson<{ items?: Array<{ itemId?: unknown }> }>(row.batch_json, {}).items ?? []) ids.add(String(item.itemId));
  }
  return ids;
}

/** Persist a frozen batch, append a STAGED event per item (STAGED batches only) and a ledger DECISION. */
export function stageOutreachBatch(b: OutreachBatch): OutreachBatch {
  requireTenant(b.tenantId);
  if (b.status !== 'STAGED' && b.status !== 'BLOCKED_COMPLIANCE') throw new Error('BATCH_NOT_STAGEABLE');
  if (outreachBatchManifestHash(b) !== b.manifestHash) throw new Error('BATCH_MANIFEST_MISMATCH');
  if (getLiveBatch(b.tenantId, b.preparedFor)) throw new Error('LIVE_BATCH_EXISTS');
  outboundTransaction('outbound.batch.stage', () => {
    insertBatch(b);
    if (b.status === 'STAGED') {
      for (const item of b.items) {
        // Only a cold first touch belongs to a segment test. A booking reply answers an existing touch, so it
        // must never count toward a segment's sends, test volume or kill-rule denominators.
        const attribution = item.kind === 'FIRST_TOUCH' ? { segmentId: item.segmentId, campaignId: item.campaignId } : {};
        appendOutboundEvent({
          tenantId: b.tenantId, kind: 'STAGED', touchId: item.itemId, source: 'local', occurredAt: b.createdAt,
          providerEventId: `${b.batchId}:${item.itemId}:STAGED`, ...attribution,
          contactKey: item.contactKey, address: item.to, batchId: b.batchId, ...(item.mailboxId ? { mailboxId: item.mailboxId } : {}),
        });
      }
    }
    outboundLedger({ tenantId: b.tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.batch.staged',
      detail: { batchId: b.batchId, preparedFor: b.preparedFor, status: b.status, manifestHash: b.manifestHash, itemCount: b.items.length, screenedOut: b.screenedOut.length, totals: b.totals } });
  });
  return b;
}

/** Owner drops one item: the old batch becomes SUPERSEDED and a re-frozen batch (new hash) replaces it. */
export function dropBatchItem(tenantId: string, batchId: string, itemId: string, by: string): OutreachBatch {
  const who = String(by ?? '').trim();
  if (!who) throw new Error('DROP_REQUIRES_A_NAMED_HUMAN');
  requireTenant(tenantId);
  const found = getBatch(tenantId, batchId);
  if (!found) throw new Error('BATCH_NOT_FOUND');
  const old = found.batch;
  if (old.status !== 'STAGED' && old.status !== 'BLOCKED_COMPLIANCE') throw new Error('BATCH_NOT_STAGED');
  // Re-freezing tampered content would launder it under a fresh, valid-looking hash: verify first.
  if (outreachBatchManifestHash(old) !== String(found.row.manifest_hash)) throw new Error('BATCH_MANIFEST_MISMATCH');
  const dropped = old.items.find((item) => item.itemId === itemId);
  if (!dropped) throw new Error('ITEM_NOT_FOUND');
  const next = freezeOutreachBatch({
    tenantId, preparedFor: old.preparedFor, timezone: old.timezone, senderIdentity: old.senderIdentity, totals: old.totals, unsubscribeBaseUrl: old.unsubscribeBaseUrl ?? null,
    items: old.items.filter((item) => item.itemId !== itemId),
    screenedOut: [...old.screenedOut, { contactKey: dropped.contactKey, address: dropped.to, reason: 'DROPPED_BY_OWNER' }],
  });
  // The zone is not hashed, the expiry it gives is: a re-freeze must land on the same day's end.
  if (next.expiresAt !== old.expiresAt) throw new Error('BATCH_MANIFEST_MISMATCH');
  const replaced = outboundTransaction('outbound.batch.drop', () => {
    const changes = Number(getDb().prepare("UPDATE ob_batches SET status = 'SUPERSEDED' WHERE tenant_id = ? AND batch_id = ? AND status = ? AND manifest_hash = ?")
      .run(tenantId, batchId, old.status, old.manifestHash).changes ?? 0);
    if (changes !== 1) return false;
    insertBatch(next);
    outboundLedger({ tenantId, userId: who, recordType: 'ACTION', kind: 'outbound.batch.item-dropped',
      detail: { supersededBatchId: batchId, supersededHash: old.manifestHash, batchId: next.batchId, manifestHash: next.manifestHash, itemId, itemCount: next.items.length } });
    return true;
  });
  if (!replaced) throw new Error('BATCH_NOT_STAGED');
  return next;
}

/** Approve the exact batch the owner saw. Every refusal is audited with its code, then rethrown unchanged. */
export function approveOutreachBatch(i: { tenantId: string; batchId: string; expectedManifestHash: string; approvedBy: string }): OutreachBatchApproval {
  try {
    return approveExactBatch(i);
  } catch (error) {
    const code = error instanceof Error ? error.message : String(error);
    try {
      if (String(i?.tenantId ?? '').trim()) {
        outboundLedger({ tenantId: i.tenantId, userId: String(i.approvedBy ?? '').trim() || 'unnamed', recordType: 'DECISION', kind: 'outbound.batch.approval-refused',
          detail: { batchId: i.batchId ?? null, expectedManifestHash: i.expectedManifestHash ?? null, code }, status: 'REFUSED' });
      }
    } catch { /* the refusal stands even when its audit row cannot be written */ }
    throw error;
  }
}

/**
 * The approval-time re-screen of one item, or null when it may still go: the full cheap screen for a first touch
 * (suppression, domain, recency, holds, queued elsewhere); for a booking reply everything but recency (it answers a
 * recent send by design). Slice 3 gate G6 runs this again immediately before every dispatch call. `ctx` must
 * leave the item's own batch out of `queued` (loadEligibilityContext's excludeBatchId).
 */
export function itemIneligibleReason(item: Pick<OutreachItem, 'kind' | 'contactKey' | 'to'>, ctx: EligibilityContext): string | null {
  if (item.kind === 'FIRST_TOUCH') {
    const screen = screenSendEligibility({ contactKey: item.contactKey, address: item.to, observed: true, verifier: 'deliverable' }, ctx);
    return screen.eligible ? null : screen.reason;
  }
  const address = normalizeAddress(item.to);
  if (!address) return 'INVALID_SYNTAX';
  const suppressed = ctx.suppressed.get(address);
  if (suppressed) return `SUPPRESSED_${suppressed}`;
  if (ctx.suppressedDomains.has(addressDomain(address))) return 'SUPPRESSED_DOMAIN';
  if ((ctx.declined ?? new Set<string>()).has(address)) return 'RECENTLY_CONTACTED';
  if (ctx.queued.has(address)) return 'ALREADY_QUEUED';
  return null;
}

function draftStatus(tenantId: string, draftId: string): string | null {
  const row = getDb().prepare('SELECT status FROM ob_drafts WHERE tenant_id = ? AND draft_id = ?').get(tenantId, draftId) as Row | undefined;
  return row ? String(row.status) : null;
}

function approveExactBatch(i: { tenantId: string; batchId: string; expectedManifestHash: string; approvedBy: string }): OutreachBatchApproval {
  const approvedBy = String(i.approvedBy ?? '').trim();
  if (!approvedBy) throw new Error('BATCH_APPROVAL_REQUIRES_A_NAMED_HUMAN');
  requireTenant(i.tenantId);
  const found = getBatch(i.tenantId, i.batchId);
  if (!found) throw new Error('BATCH_NOT_FOUND');
  const { batch, row } = found;

  const control = getOutboundControl(i.tenantId);
  if (control.state === 'STOPPED') throw new Error('OUTBOUND_STOPPED');
  if (control.state === 'TRIPPED') throw new Error('STOP_CONDITION_TRIPPED');
  if (checkAndTripOutbound(i.tenantId).tripped) throw new Error('STOP_CONDITION_TRIPPED');

  if (batch.status === 'BLOCKED_COMPLIANCE' || !identityComplete(batch.senderIdentity) || !bodiesCarryUnsubscribe(batch.items, batch.senderIdentity)) throw new Error('COMPLIANCE_INCOMPLETE');
  if (batch.status !== 'STAGED') throw new Error('BATCH_NOT_STAGED');

  // The outbound clock is the only time an approval knows. A caller-supplied time could backdate a
  // Send All past the batch's expiry.
  const now = outboundNow();
  if (Date.parse(now) > Date.parse(String(row.expires_at))) {
    outboundTransaction('outbound.batch.expire', () => {
      const changes = Number(getDb().prepare("UPDATE ob_batches SET status = 'EXPIRED' WHERE tenant_id = ? AND batch_id = ? AND status = 'STAGED'").run(i.tenantId, i.batchId).changes ?? 0);
      if (changes === 1) {
        outboundLedger({ tenantId: i.tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.batch.expired',
          detail: { batchId: i.batchId, preparedFor: batch.preparedFor, expiresAt: String(row.expires_at), itemCount: batch.items.length } });
      }
    });
    throw new Error('BATCH_EXPIRED');
  }

  const recomputed = outreachBatchManifestHash(batch);
  if (recomputed !== String(row.manifest_hash) || String(i.expectedManifestHash ?? '') !== recomputed) throw new Error('BATCH_MANIFEST_MISMATCH');
  if (batch.items.length === 0) throw new Error('BATCH_EMPTY');

  // Re-screen at approval with the FULL cheap screen, not only suppression (deliberately beyond the
  // architecture text, which names suppression only): address and domain suppression, a send to the same
  // address since staging, the reply holds (NOT_INTERESTED 365 d, NOT_NOW 30 d), and the address queued in
  // another live batch. This batch's own items are excluded from "queued", since they are what is approved.
  // A booking reply answers a recent send by design, so it skips the send-recency rule but not the holds.
  const ctx = loadEligibilityContext(i.tenantId, now, undefined, { excludeBatchId: batch.batchId });
  const ineligible = batch.items.find((item) => itemIneligibleReason(item, ctx) !== null);
  if (ineligible) throw new Error('BATCH_CONTAINS_INELIGIBLE');

  // A booking reply leaves the pending pool exactly once: a draft another approved batch already carries
  // refuses this approval.
  const draftIds = batch.items.filter((item) => item.kind === 'BOOKING_REPLY').map((item) => item.itemId);
  if (draftIds.some((id) => draftStatus(i.tenantId, id) !== 'PENDING')) throw new Error('DRAFT_ALREADY_BATCHED');

  const approvalId = outboundId('oba');
  let approved: boolean;
  try {
    approved = outboundTransaction('outbound.batch.approve', () => {
      const changes = Number(getDb().prepare("UPDATE ob_batches SET status = 'APPROVED', approved_by = ?, approved_at = ? WHERE tenant_id = ? AND batch_id = ? AND status = 'STAGED' AND manifest_hash = ?")
        .run(approvedBy, now, i.tenantId, i.batchId, recomputed).changes ?? 0);
      if (changes !== 1) return false;
      for (const item of batch.items) {
        appendOutboundEvent({
          tenantId: i.tenantId, kind: 'APPROVED', touchId: item.itemId, source: 'local', occurredAt: now,
          providerEventId: `${batch.batchId}:${item.itemId}:APPROVED`, batchId: batch.batchId, approvalId,
          contactKey: item.contactKey, address: item.to, ...(item.mailboxId ? { mailboxId: item.mailboxId } : {}),
        });
      }
      for (const draftId of draftIds) {
        const moved = Number(getDb().prepare("UPDATE ob_drafts SET status = 'BATCHED' WHERE tenant_id = ? AND draft_id = ? AND status = 'PENDING'").run(i.tenantId, draftId).changes ?? 0);
        // Throwing here rolls the whole approval back (batch status, APPROVED events, other drafts).
        if (moved !== 1) throw new Error('DRAFT_ALREADY_BATCHED');
      }
      outboundLedger({ tenantId: i.tenantId, userId: approvedBy, recordType: 'ACTION', kind: 'outbound.batch.approved',
        detail: { batchId: batch.batchId, approvalId, manifestHash: recomputed, itemCount: batch.items.length, authority: 'DISPATCH_EXACT_OUTREACH_BATCH', transmitted: false } });
      return true;
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('DRAFT_ALREADY_BATCHED')) throw new Error('DRAFT_ALREADY_BATCHED');
    throw error;
  }
  if (!approved) throw new Error('BATCH_NOT_STAGED');

  return {
    batchId: batch.batchId,
    approvedBy,
    approvedAt: now,
    manifestHash: recomputed,
    itemCount: batch.items.length,
    authority: 'DISPATCH_EXACT_OUTREACH_BATCH',
    excludedAuthority: EXCLUDED_AUTHORITY,
    transmitted: false,
  };
}
