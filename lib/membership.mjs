// lib/membership.mjs — the membership gate: what counts as "an active CRM membership" for issuance.
//
// The distribution ruling (2026-11-05, A8 answered): K Office unlocks off the ONE CRM membership —
// entitlement = the CRM membership. This module is the bridge's only judge of that fact. It reads a
// CRM membership record in the CRM's own shape (as the dock/entitlement records carry it) and
// normalizes it to the three facts issuance is allowed to depend on:
//
//   { ref, status, periodEnd }   ref — the membership's opaque id (becomes the envelope's order ref,
//                                which is what revocation is keyed by); status — the CRM's status
//                                string; periodEnd — when the paid-through period ends (ISO string).
//
// Field aliases are accepted because the CRM record has grown by accretion (armor funnel records,
// dock entitlement records); the NORMALIZED shape is the contract, and anything that does not
// normalize is a refusal, never a guess. This module never touches keys and never signs.
import { createHash } from 'node:crypto';

const ACTIVE_STATUSES = new Set(['active']);

/** Normalize a CRM membership record to { ref, status, periodEnd } or return null when it cannot be read as one. */
export function normalizeMembership(record) {
  if (!record || typeof record !== 'object') return null;
  const ref = firstString(record, ['id', 'membershipId', 'membership_id', 'order', 'ref']);
  const status = firstString(record, ['status', 'state']);
  const periodEnd = firstString(record, ['currentPeriodEnd', 'current_period_end', 'periodEnd', 'period_end', 'expiresAt', 'paidThrough', 'first_payment_due']);
  if (!ref || !status) return null;
  return { ref, status: status.toLowerCase(), periodEnd: periodEnd ?? null };
}

function firstString(obj, keys) {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return null;
}

/**
 * Judge a membership for issuance at `now`.
 * Returns { ok: true, ref, expiresAt } — expiresAt is the membership's own period end: the grant the
 * bridge mints NEVER outlives the membership that funds it — or { ok: false, reason }.
 * Every non-active state refuses: lapsed, cancelled, pending, trialing-without-a-period, and any
 * record whose period has already ended, whatever its status string claims.
 */
export function judgeMembership(record, { now = Date.now } = {}) {
  const m = normalizeMembership(record);
  if (!m) return { ok: false, reason: 'membership record could not be read (no id/status)' };
  if (!ACTIVE_STATUSES.has(m.status)) return { ok: false, reason: `membership is not active (status: ${m.status})` };
  if (!m.periodEnd) return { ok: false, reason: 'membership carries no period end — the Phase 4 pattern is expiring grants, and a grant must not outlive its membership' };
  const end = Date.parse(m.periodEnd);
  if (!Number.isFinite(end)) return { ok: false, reason: `membership period end is not a date (${m.periodEnd})` };
  if (end <= now()) return { ok: false, reason: 'membership period has ended — nothing to issue against' };
  return { ok: true, ref: m.ref, expiresAt: new Date(end).toISOString() };
}

/** The envelope's order ref for a membership: what revocation at the update host is keyed by. */
export const orderRefFor = (membershipRef) => `crm-membership:${membershipRef}`;

/** A stable short fingerprint of a membership record for receipts/logs (never the record itself). */
export const membershipDigest = (record) =>
  createHash('sha256').update(JSON.stringify(record ?? null)).digest('hex').slice(0, 12);
