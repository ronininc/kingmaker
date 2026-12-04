// ── CRM CONTACT-CAPTURE ADAPTER SEAM ──────────────────────────────────────────
//
// Makes the "add this contact to the CRM" write (planCrm / route-dispatch) AGNOSTIC: the call site
// no longer hardcodes crm-core. It resolves the active adapter for the tenant and dispatches to it.
//
// DEFAULT = the local crm-core adapter, so behaviour is UNCHANGED for the operator's own CRM (the
// merchant dashboard still reads these captures from crm-core). A remote CRM the operator attaches
// (e.g. the generic-MCP binding) registers its OWN adapter per tenant, and the same governed
// planCrm write then lands in THAT CRM instead — no change at the call site.
//
// This is a CONTACT-capture seam, deliberately separate from the lead/note fulfilment spine
// (crm-connector.ts): a captured contact is the merchant's operational customer, not a map lead.

import { captureCrmCustomer } from './crm-core.js';
import { resolveRoninCrm, RONIN_CRM_LABEL, type RoninCrm } from './ronin-crm-mcp.js';

export interface CrmCaptureInput {
  tenantId: string;
  name: string;
  phone: string;
}

export interface CrmCaptureResult {
  /** The CRM's id for the written contact (for the ledger artifactId), if the adapter returns one. */
  contactId: string | null;
  /** The underlying store's audit hash, when it has one (crm-core does). */
  auditHash?: string;
  /** Which adapter handled the write — recorded on the ledger receipt so the CRM is identified. */
  adapterId: string;
}

/** One attached CRM's contact-write. `capture` THROWS on failure (like crm-core), so the caller's
 *  governed try/catch records a FAILED ledger receipt — never a fake success. */
export interface CrmCaptureAdapter {
  readonly id: string;
  readonly label: string;
  capture(input: CrmCaptureInput): CrmCaptureResult | Promise<CrmCaptureResult>;
}

/** The default: the operator's own local CRM over crm-core (what the merchant dashboard shows). */
export const localCrmCoreCaptureAdapter: CrmCaptureAdapter = {
  id: 'local-crm-core',
  label: 'Local CRM (crm-core)',
  capture({ tenantId, name, phone }) {
    // crm-core FAIL_CLOSEDs on an unreachable phone by design; that throw propagates to the caller.
    const result = captureCrmCustomer({ tenantId, fullName: name, phone } as never);
    return { contactId: result?.customer?.id ?? null, auditHash: result?.auditHash, adapterId: 'local-crm-core' };
  },
};

// Per-tenant adapter registry. Absent an override, every tenant uses the local crm-core adapter, so
// the default path is exactly today's behaviour; a remote binding overrides only its own tenant.
const byTenant = new Map<string, CrmCaptureAdapter>();

export function registerCrmCaptureAdapter(tenantId: string, adapter: CrmCaptureAdapter): void {
  const t = String(tenantId ?? '').trim();
  if (!t) throw new Error('registerCrmCaptureAdapter requires a tenantId.');
  byTenant.set(t, adapter);
}

/** The operator's attached Ronin CRM over its MCP. capture_contact creates the contact or returns the
 *  existing one (matched on email/phone) — a repeat "add X" never duplicates or overwrites. */
export function roninCrmCaptureAdapter(crm: RoninCrm): CrmCaptureAdapter {
  return {
    id: 'ronin-crm-mcp',
    label: RONIN_CRM_LABEL,
    async capture({ name, phone }) {
      const r = await crm.captureContact({ name, phone, source: 'solomon' });
      return { contactId: r.contact_id ?? null, adapterId: r.created ? 'ronin-crm-mcp' : 'ronin-crm-mcp:existing' };
    },
  };
}

/**
 * Resolution order: an explicitly registered adapter → the operator's ATTACHED Ronin CRM (when its MCP
 * token is configured for this tenant — the same lazy resolution the CRM READ path uses, so reads and
 * writes can never land in different CRMs) → the local crm-core store.
 */
export function resolveCrmCaptureAdapter(tenantId: string): CrmCaptureAdapter {
  const t = String(tenantId ?? '').trim();
  const registered = byTenant.get(t);
  if (registered) return registered;
  const ronin = resolveRoninCrm(t);
  return ronin ? roninCrmCaptureAdapter(ronin) : localCrmCoreCaptureAdapter;
}

/** Test hook — clears per-tenant overrides (the default local adapter always remains the fallback). */
export function __resetCrmCaptureAdapters(): void { byTenant.clear(); }

/** Route a contact capture to the tenant's active CRM adapter. Failure propagates (no swallow), so
 *  the governed caller records a FAILED receipt rather than a fake OK. */
export async function dispatchCrmCapture(input: CrmCaptureInput): Promise<CrmCaptureResult> {
  return resolveCrmCaptureAdapter(input.tenantId).capture(input);
}
