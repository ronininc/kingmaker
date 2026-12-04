import { getCrmCoreSnapshot } from './crm-core.js';
import { logger } from '../utils/logging.js';
import type { KnownContact } from './comms-triage.js';

// ── CRM CONTACTS → TRIAGE ────────────────────────────────────────────────────────
// Feeds the morning triage the operator's own CRM so mail from people who matter to the
// business surfaces first. It READS the CRM (getCrmCoreSnapshot) and maps each customer
// to a triage KnownContact with a weight derived from real CRM signals — it never writes,
// never sends, and never fabricates a contact. Fail-soft: any CRM hiccup yields [] so the
// briefing still runs (unweighted) rather than breaking.
//
// The primary server CRM is name/phone based (no email), so these contacts match inbound
// mail by the sender's display name — the triage engine already does email-first, then a
// real-name overlap. A future email-bearing source (e.g. a merchant CRM or address book)
// can be unioned in behind the same KnownContactProvider seam with no change downstream.

/** Resolves the operator's known contacts for a tenant. Injectable so tests never hit the DB. */
export type KnownContactProvider = (tenantId: string) => KnownContact[] | Promise<KnownContact[]>;

/** The CRM fields this mapper needs — structural, so it does not couple to the exact record type. */
interface CrmContactSource {
  fullName?: string | null;
  lastMessageAt?: string | null;
  activeQueueStatus?: unknown; // non-null ⇒ the customer is in a live queue right now
}

const KNOWN_CUSTOMER_BASE = 40;      // being a known customer at all
const ACTIVELY_ENGAGED_BONUS = 40;   // has a live (non-closed) queue entry right now
const RECENT_CONTACT_BONUS = 20;     // we exchanged a message within the window
const RECENT_MS = 7 * 24 * 60 * 60 * 1000;
const WEIGHT_MAX = 100;              // matches triage's CRM_MAX

/**
 * Map CRM customer records to triage KnownContacts. Pure and deterministic (given nowMs).
 * A customer with no usable name is skipped — there is nothing to match an inbound sender
 * against, and an empty contact would only add noise.
 */
export function crmCustomersToKnownContacts(customers: readonly CrmContactSource[] | undefined, nowMs: number): KnownContact[] {
  const out: KnownContact[] = [];
  for (const c of customers ?? []) {
    const name = String(c?.fullName ?? '').trim();
    if (!name || name.toLowerCase() === 'unknown customer') continue;
    let weight = KNOWN_CUSTOMER_BASE;
    if (c.activeQueueStatus != null && String(c.activeQueueStatus).trim() !== '') weight += ACTIVELY_ENGAGED_BONUS;
    const last = c.lastMessageAt ? Date.parse(c.lastMessageAt) : NaN;
    if (Number.isFinite(last) && nowMs - last >= 0 && nowMs - last <= RECENT_MS) weight += RECENT_CONTACT_BONUS;
    out.push({ email: '', name, weight: Math.min(WEIGHT_MAX, weight) });
  }
  return out;
}

/**
 * Read the operator's CRM and produce triage KnownContacts. Fail-soft: returns [] on any
 * error (DB not ready, read failure) so a CRM problem degrades to an unweighted briefing
 * rather than blocking the morning loop. Usable directly as a KnownContactProvider.
 */
export function buildCrmKnownContacts(tenantId: string, nowMs: number = Date.now()): KnownContact[] {
  try {
    const snapshot = getCrmCoreSnapshot(tenantId);
    return crmCustomersToKnownContacts(snapshot.recentCustomers as CrmContactSource[], nowMs);
  } catch (error) {
    logger.warn('comms-crm-contacts', 'CRM contact load failed; triaging without CRM weighting', { tenantId, error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}
