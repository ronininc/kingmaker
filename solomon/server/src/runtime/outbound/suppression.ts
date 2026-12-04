// SUPPRESSION + SEND ELIGIBILITY — who may be contacted at all.
//
// Ronin's list bounced at 48% because guessed role addresses (info@, sales@) with an MX record were
// treated as reachable. Here an address is eligible ONLY when an injected verifier said 'deliverable';
// MX-only ('unknown') never is. The checks run in a fixed order and the first failure is the reason:
//
//   NO_ADDRESS → INVALID_SYNTAX → SUPPRESSED_<reason> (address) → SUPPRESSED_DOMAIN → RECENTLY_CONTACTED
//   → ALREADY_QUEUED → verifier (PATTERN_UNVERIFIED for a guessed address, VERIFIER_NOT_DELIVERABLE for
//   an observed one)
//
// The cheap rules come first so the verifier is never paid for an address they already exclude
// (needsVerification). Suppression is permanent: this module has no un-suppress or removal path, and a
// re-recorded suppression is a no-op.
import { getDb } from '../../storage/db.js';
import { ensureOutboundTables, outboundLedger, outboundNow, outboundTransaction, requireTenant, type Row } from './store.js';

export type SuppressionReason = 'BOUNCE_HARD' | 'COMPLAINT' | 'UNSUBSCRIBE' | 'MANUAL';
export type IneligibleReason = 'NO_ADDRESS' | 'INVALID_SYNTAX' | `SUPPRESSED_${SuppressionReason}` | 'SUPPRESSED_DOMAIN'
  | 'RECENTLY_CONTACTED' | 'ALREADY_QUEUED' | 'PATTERN_UNVERIFIED' | 'VERIFIER_NOT_DELIVERABLE';

export interface Candidate {
  contactKey: string;
  address: string | null;
  /** True when a real source saw the address; false for a pattern guess (info@domain). */
  observed: boolean;
  verifier: 'deliverable' | 'risky' | 'undeliverable' | 'unknown';
}

export interface EligibilityContext {
  /** normalized address → suppression reason (address scope). */
  suppressed: ReadonlyMap<string, SuppressionReason>;
  suppressedDomains: ReadonlySet<string>;
  /** normalized addresses sent to within the recency window (any campaign), plus every `declined` one. */
  recentlyContacted: ReadonlySet<string>;
  /** normalized addresses already in a live STAGED or APPROVED batch. */
  queued: ReadonlySet<string>;
  /**
   * Addresses under a reply hold: the most recent decisive reply was NOT_INTERESTED (within 365 days) or
   * NOT_NOW (within 30 days); a later INTERESTED / QUESTION / REFERRAL lifts it. Already folded into
   * recentlyContacted; kept apart so a booking reply (which answers a recent send) can still be held.
   */
  declined?: ReadonlySet<string>;
}

export const SUPPRESSION_REASONS: readonly SuppressionReason[] = ['BOUNCE_HARD', 'COMPLAINT', 'UNSUBSCRIBE', 'MANUAL'];
/** When one address carries several reasons, the strongest is reported. */
const REASON_RANK: Record<SuppressionReason, number> = { COMPLAINT: 4, UNSUBSCRIBE: 3, BOUNCE_HARD: 2, MANUAL: 1 };
export const RECENT_CONTACT_DAYS = 90;
/** D5: a "not interested" reply closes the contact for a year (the 90-day recency rule is shorter). */
export const NOT_INTERESTED_HOLD_DAYS = 365;
/** D5: a "not right now" reply holds the contact for 30 days (the reply router's SNOOZED). */
export const NOT_NOW_HOLD_DAYS = 30;
/** Replies that set a hold, and the later replies that lift it (the person changed their mind). */
const HOLD_SETTING = new Set(['NOT_INTERESTED', 'NOT_NOW']);
const HOLD_LIFTING = new Set(['INTERESTED', 'QUESTION', 'REFERRAL']);

const LOCAL_RE = /^[a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
const LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** trim + lowercase + syntax. Returns null for anything that is not a plausible single mailbox. */
export function normalizeAddress(raw: string | null | undefined): string | null {
  const addr = String(raw ?? '').trim().toLowerCase();
  if (!addr || addr.length > 254) return null;
  const at = addr.lastIndexOf('@');
  if (at <= 0 || at !== addr.indexOf('@')) return null;
  const local = addr.slice(0, at);
  const domain = addr.slice(at + 1);
  if (local.length > 64 || !LOCAL_RE.test(local)) return null;
  const labels = domain.split('.');
  if (labels.length < 2 || !labels.every((l) => LABEL_RE.test(l))) return null;
  if (!/^[a-z]{2,}$/.test(labels[labels.length - 1])) return null;
  return addr;
}

export function addressDomain(address: string): string { return address.slice(address.lastIndexOf('@') + 1); }

type CheapResult = { ok: true; address: string } | { ok: false; reason: IneligibleReason };

/** Every rule that costs nothing, in the fixed order. */
function cheapScreen(c: Candidate, ctx: EligibilityContext): CheapResult {
  if (c.address == null || !String(c.address).trim()) return { ok: false, reason: 'NO_ADDRESS' };
  const address = normalizeAddress(c.address);
  if (!address) return { ok: false, reason: 'INVALID_SYNTAX' };
  const suppressed = ctx.suppressed.get(address);
  if (suppressed) return { ok: false, reason: `SUPPRESSED_${suppressed}` };
  if (ctx.suppressedDomains.has(addressDomain(address))) return { ok: false, reason: 'SUPPRESSED_DOMAIN' };
  if (ctx.recentlyContacted.has(address)) return { ok: false, reason: 'RECENTLY_CONTACTED' };
  if (ctx.queued.has(address)) return { ok: false, reason: 'ALREADY_QUEUED' };
  return { ok: true, address };
}

export function screenSendEligibility(c: Candidate, ctx: EligibilityContext): { eligible: true; address: string } | { eligible: false; reason: IneligibleReason } {
  const cheap = cheapScreen(c, ctx);
  if (!cheap.ok) return { eligible: false, reason: cheap.reason };
  // Only an explicit 'deliverable' passes. Anything else, including a verdict string we do not know, fails.
  if (c.verifier === 'deliverable') return { eligible: true, address: cheap.address };
  return { eligible: false, reason: c.observed === true ? 'VERIFIER_NOT_DELIVERABLE' : 'PATTERN_UNVERIFIED' };
}

/** False when a cheaper rule already excludes the candidate, so the verifier is never paid for it. */
export function needsVerification(c: Candidate, ctx: EligibilityContext): boolean {
  return cheapScreen(c, ctx).ok;
}

/** The source a suppression pulled FROM the CRM carries. Only these are not pushed back (the CRM already has them). */
export const CRM_SUPPRESSION_SOURCE = 'crm';

/**
 * Idempotent on (tenant, scope, key, reason). A key that is not a valid address is still recorded (lowercased).
 * Slice 3 (D5, add-only both ways): a NEW suppression from any source but the CRM itself is also queued in
 * ob_suppression_outbox in the same transaction, so the dispatch tick pushes it to the CRM; dispatch holds while
 * the outbox is not empty (gate G7). A re-recorded suppression queues nothing.
 */
export function recordSuppression(i: { tenantId: string; scope?: 'address' | 'domain'; key: string; reason: SuppressionReason; source: string; evidenceRef: string }): { created: boolean } {
  requireTenant(i.tenantId);
  const scope = i.scope ?? 'address';
  if (scope !== 'address' && scope !== 'domain') throw new Error('INVALID_SUPPRESSION_SCOPE');
  if (!SUPPRESSION_REASONS.includes(i.reason)) throw new Error('INVALID_SUPPRESSION_REASON');
  const rawKey = String(i.key ?? '').trim().toLowerCase();
  const key = scope === 'domain' ? rawKey.replace(/^@+/, '') : (normalizeAddress(rawKey) ?? rawKey);
  if (!key) throw new Error('SUPPRESSION_KEY_REQUIRED');
  const source = String(i.source ?? '').trim() || 'unknown';
  const created = outboundTransaction('outbound.suppress', () => {
    const now = outboundNow();
    const changes = Number(getDb().prepare(`INSERT INTO ob_suppressions (tenant_id, scope, key, reason, source, evidence_ref, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenant_id, scope, key, reason) DO NOTHING`)
      .run(i.tenantId, scope, key, i.reason, source, String(i.evidenceRef ?? '').trim() || 'none', now).changes ?? 0);
    if (changes === 1) {
      if (source !== CRM_SUPPRESSION_SOURCE) {
        getDb().prepare(`INSERT INTO ob_suppression_outbox (tenant_id, scope, key, reason, source, created_at) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(tenant_id, scope, key, reason) DO NOTHING`).run(i.tenantId, scope, key, i.reason, source, now);
      }
      outboundLedger({ tenantId: i.tenantId, userId: 'outbound-runtime', recordType: 'ACTION', kind: 'outbound.suppressed', detail: { scope, reason: i.reason, source: i.source, evidenceRef: i.evidenceRef, keyDomain: scope === 'domain' ? key : key.slice(key.lastIndexOf('@') + 1) } });
    }
    return changes === 1;
  });
  return { created };
}

/**
 * Everything the screen needs, read once per run. `excludeBatchId` leaves one batch out of `queued` (the
 * batch being approved must not count as queuing its own recipients).
 */
export function loadEligibilityContext(tenantId: string, now: string, recentDays: number = RECENT_CONTACT_DAYS, opts: { excludeBatchId?: string } = {}): EligibilityContext {
  requireTenant(tenantId);
  ensureOutboundTables();
  const nowMs = Date.parse(now);
  if (!Number.isFinite(nowMs)) throw new Error('INVALID_NOW');
  const days = Number.isFinite(recentDays) && Number(recentDays) > 0 ? Number(recentDays) : RECENT_CONTACT_DAYS;
  const db = getDb();

  const suppressed = new Map<string, SuppressionReason>();
  const suppressedDomains = new Set<string>();
  for (const row of db.prepare('SELECT scope, key, reason FROM ob_suppressions WHERE tenant_id = ?').all(tenantId) as Row[]) {
    const key = String(row.key);
    if (String(row.scope) === 'domain') { suppressedDomains.add(key); continue; }
    // An unreadable reason still suppresses (as MANUAL): a row that exists always wins.
    const reason = SUPPRESSION_REASONS.includes(String(row.reason) as SuppressionReason) ? String(row.reason) as SuppressionReason : 'MANUAL';
    const prior = suppressed.get(key);
    if (!prior || REASON_RANK[reason] > REASON_RANK[prior]) suppressed.set(key, reason);
  }

  const recentlyContacted = new Set<string>();
  const sinceSent = new Date(nowMs - days * 86_400_000).toISOString();
  for (const row of db.prepare("SELECT DISTINCT address FROM ob_events WHERE tenant_id = ? AND kind = 'SENT' AND address IS NOT NULL AND occurred_at >= ?").all(tenantId, sinceSent) as Row[]) {
    recentlyContacted.add(String(row.address));
  }
  // The hold comes from the address's MOST RECENT decisive reply: a lead who said "not now" and later
  // "let's talk" is not held. A later out-of-office or an unreadable reply changes nothing. Suppression is
  // separate and is never lifted by anything.
  const declined = new Set<string>();
  const latest = new Map<string, { disposition: string; at: number }>();
  for (const row of db.prepare("SELECT address, reply_disposition, occurred_at FROM ob_events WHERE tenant_id = ? AND kind = 'REPLIED' AND address IS NOT NULL ORDER BY occurred_at ASC, rowid ASC").all(tenantId) as Row[]) {
    const disposition = String(row.reply_disposition ?? '');
    if (!HOLD_SETTING.has(disposition) && !HOLD_LIFTING.has(disposition)) continue;
    latest.set(String(row.address), { disposition, at: Date.parse(String(row.occurred_at)) });
  }
  for (const [address, reply] of latest) {
    const holdDays = reply.disposition === 'NOT_INTERESTED' ? NOT_INTERESTED_HOLD_DAYS : reply.disposition === 'NOT_NOW' ? NOT_NOW_HOLD_DAYS : 0;
    if (holdDays > 0 && reply.at >= nowMs - holdDays * 86_400_000) {
      declined.add(address);
      recentlyContacted.add(address);
    }
  }

  const queued = new Set<string>();
  for (const row of db.prepare("SELECT batch_json FROM ob_batches WHERE tenant_id = ? AND status IN ('STAGED', 'APPROVED') AND expires_at > ? AND batch_id != ?").all(tenantId, now, opts.excludeBatchId ?? '') as Row[]) {
    let items: Array<{ to?: unknown }> = [];
    try { items = (JSON.parse(String(row.batch_json)) as { items?: Array<{ to?: unknown }> }).items ?? []; } catch { items = []; }
    for (const item of items) { const a = normalizeAddress(String(item.to ?? '')); if (a) queued.add(a); }
  }

  return { suppressed, suppressedDomains, recentlyContacted, queued, declined };
}
