// LIVE ROUTE for the Capability Vault — the governed store where graduated capabilities are promoted + kept
// (North Star Lock "Vault Registry", now real). Mounted ROOT-gated (see index.ts): promotion is a governed act.
import { Router, type Request } from 'express';
import { LOCAL_PRIMARY_TENANT } from '../runtime/tenant-constants.js';
import { promoteToVault, canCanonize, getSharedVault, type VaultStore } from '../runtime/capability-vault.js';
import { createFileLedger, type AcquisitionLedger } from '../runtime/capability-acquisition-loop.js';
import { evaluateGraduation } from '../runtime/capability-acquisition.js';
import { resolveApprovalIdentity, resolveApprovalTenant } from '../runtime/approval-identity.js';
import { createFileOpenDev } from '../runtime/open-dev-hall-of-fame.js';
import { promoteLifecycleToVault, transitionLifecycleVaultEntry, type VaultAction } from '../runtime/kingmaker-lifecycle-join.js';

// The ONE process-wide Vault handle, shared with /api/capability-acquisition and the build worker, so an entry
// promoted anywhere in this process is visible here without a restart.
function vault(): VaultStore { return getSharedVault(); }

// Authoritative graduation state lives in the durable acquisition ledger, NOT in the request body. A fresh
// read each promote reflects the latest clean-run streak (and any post-restart durable history).
function ledger(): AcquisitionLedger { return createFileLedger(); }

export const capabilityVaultRouter = Router();

/** The Vault contents + counts by status. */
capabilityVaultRouter.get('/', (_req, res) => {
  const v = vault();
  const entries = v.list();
  res.json({ total: entries.length, countByStatus: v.countByStatus(), entries });
});

/** Promote a GRADUATED capability into the Vault. 409 if the ledger says it has not graduated. */
capabilityVaultRouter.post('/promote', (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const capabilityId = typeof b.capabilityId === 'string' ? b.capabilityId.trim() : '';
  const displayName = typeof b.displayName === 'string' ? b.displayName.trim() : '';
  if (!capabilityId || !displayName) { res.status(400).json({ error: 'capabilityId and displayName are required' }); return; }
  // Normalize the version once so the idempotency check and the stored entry agree (promoteToVault defaults
  // an absent version to '1.0.0').
  const version = typeof b.version === 'string' && b.version.trim() ? b.version.trim() : '1.0.0';
  // IDEMPOTENT: a retry after a lost response, or a double-submit, must NOT append a second entry — every
  // promoteToVault() mints a fresh random vaultId, so without this the durable vault accumulates independent
  // STAGED duplicates for one capability and inflates its counts, with no reconcile path. Return the existing
  // entry (same capabilityId + version) unchanged instead. Checked before the graduation re-eval: an already
  // vaulted capability graduated when it was first promoted, so a retry is honored regardless of later state.
  const existing = vault().list().find((e) => e.capabilityId === capabilityId && e.version === version);
  if (existing) { res.json({ entry: existing, canon: canCanonize(existing), idempotent: true }); return; }
  // AUTHORITATIVE graduation check — the request body's `graduated` boolean is NOT trusted. Resolve the
  // capabilityId against the durable acquisition ledger's clean-run graduation verdict (or an already-core
  // promotion). An untested / not-graduated capability is refused (409) even if the body claims graduated:true.
  const led = ledger();
  const verdict = evaluateGraduation(led.history(capabilityId));
  const graduated = led.isCore(capabilityId) || verdict.graduate;
  if (!graduated) {
    res.status(409).json({ error: 'capability has not graduated in the acquisition ledger — promotion refused', capabilityId, cleanStreak: verdict.cleanStreak, window: verdict.window });
    return;
  }
  try {
    const entry = promoteToVault({
      capabilityId, displayName,
      descriptionPlain: typeof b.descriptionPlain === 'string' ? b.descriptionPlain : undefined,
      version,
      origin: typeof b.origin === 'string' ? (b.origin as any) : undefined,
      graduated: true,
      contributorWatermark: typeof b.contributorWatermark === 'string' ? b.contributorWatermark : undefined,
      // The promoter is the session identity (never a body field): it is the requester side of the
      // distinct-approver rule on approve/release, so whoever promotes cannot also approve or release.
      promotedBy: resolveApprovalIdentity(req)?.approverId,
    });
    vault().add(entry);
    res.json({ entry, canon: canCanonize(entry) });
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'promotion failed' }); }
});

// ── Kingmaker lifecycle: Validation → Vault → Release ──────────────────────────
// Identity is ALWAYS resolved from the authenticated session (resolveApprovalIdentity) — never a body field —
// so the distinct-approver rule on approve/release cannot be defeated by typing a different name.

// The Vault is global (a Company asset), but a lifecycle is tenant-scoped. The tenant a lifecycle step acts in is
// the authenticated identity's OWN tenant (resolveApprovalTenant — the same session that stamps the approver),
// never an x-tenant-id header or body field, so an identity cannot promote or transition another tenant's
// lifecycle by naming it. No session → the local single-operator tenant (the step itself still demands identity).
function tenantOf(req: Request): string {
  const bound = resolveApprovalTenant(req)?.tenantId?.trim();
  return bound || LOCAL_PRIMARY_TENANT;
}

/** Promote a VALIDATED lifecycle (build COMPLETE + passing validation receipt) into the Vault, STAGED. */
capabilityVaultRouter.post('/lifecycle/:lifecycleId/promote', (req, res) => {
  const identity = resolveApprovalIdentity(req);
  if (!identity) { res.status(401).json({ error: 'an authenticated identity is required to promote' }); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  try {
    const result = promoteLifecycleToVault({
      tenantId: tenantOf(req),
      lifecycleId: req.params.lifecycleId,
      vault: vault(),
      promotedBy: identity.approverId,
      displayName: typeof b.displayName === 'string' ? b.displayName : undefined,
      descriptionPlain: typeof b.descriptionPlain === 'string' ? b.descriptionPlain : undefined,
    });
    if (!result.ok) { res.status(409).json({ error: result.reason, auditEventId: result.auditEventId }); return; }
    res.json({ entry: result.entry, canon: canCanonize(result.entry), idempotent: result.idempotent, auditEventId: result.auditEventId });
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'promotion failed' }); }
});

/** One vault entry (latest version). */
capabilityVaultRouter.get('/:vaultId', (req, res) => {
  const entry = vault().get(req.params.vaultId);
  if (!entry) { res.status(404).json({ error: 'vault entry not found' }); return; }
  res.json({ entry, canon: canCanonize(entry) });
});

/**
 * Governed Vault transitions: approve (STAGED→APPROVED, distinct approver), reconcile (JV ownership),
 * canonize (APPROVED→CANON behind canCanonize), release (CANON→RELEASED, distinct approver). A release of a
 * lifecycle-linked entry continues to the software Release + Hall of Fame RELEASED with contributor credit.
 */
capabilityVaultRouter.post('/:vaultId/:action', (req, res) => {
  const action = req.params.action as VaultAction;
  if (!['approve', 'reconcile', 'canonize', 'release'].includes(action)) { res.status(400).json({ error: 'action must be approve, reconcile, canonize, or release' }); return; }
  const b = (req.body ?? {}) as Record<string, unknown>;
  try {
    const outcome = transitionLifecycleVaultEntry({
      vault: vault(),
      vaultId: req.params.vaultId,
      action,
      identity: resolveApprovalIdentity(req),
      // keepWithCompany must be an explicit boolean: a missing field must never default ownership to Ronin-sole.
      reconcile: action === 'reconcile' ? { keepWithCompany: b.keepWithCompany as boolean, notePlain: typeof b.notePlain === 'string' ? b.notePlain : '' } : undefined,
      openDev: createFileOpenDev(),
      fallbackTenantId: tenantOf(req),
      actingTenantId: tenantOf(req),
    });
    if (!outcome.result.ok) {
      const code = outcome.result.code;
      const status = code === 'GRAPH_NOT_FOUND' ? 404 : code === 'APPROVER_NOT_AUTHENTICATED' ? 401 : code === 'SELF_APPROVAL' || code === 'TENANT_MISMATCH' ? 403 : 409;
      res.status(status).json({ error: code, message: outcome.result.reason, blockers: outcome.result.blockers ?? [], auditEventId: outcome.auditEventId });
      return;
    }
    res.json({ entry: outcome.result.entry, canon: canCanonize(outcome.result.entry), auditEventId: outcome.auditEventId, release: outcome.release ?? null, idea: outcome.idea ?? null, announcementPlain: outcome.announcementPlain ?? null });
  } catch (error) { res.status(400).json({ error: error instanceof Error ? error.message : 'vault transition failed' }); }
});
