import { randomBytes } from 'node:crypto';
import { getGovernanceStorage } from '../storage/db.js';
import { normalizeTenantId } from './tenant-context.js';

// STOREFRONT → TENANT BINDING STORE.
//
// A generated storefront is deployed as static files that an ANONYMOUS shopper
// loads; the storefront's Buy button POSTs to /api/storefront/orders with no auth
// session, so the order route cannot derive the owning tenant from a login. It used
// to fall back to the device's primary tenant, which — in any multi-tenant
// deployment — misroutes a non-primary merchant's orders to `primary`: the owning
// merchant never sees the sale and the primary tenant receives another tenant's
// customer details.
//
// The fix is a SERVER-OWNED binding. At generation time (where the tenant IS known)
// the storefront is issued an unguessable id and that id → tenant mapping is stored
// HERE. The id is embedded in the deployed page and echoed back on checkout; the
// order route resolves the tenant from this table. A shopper can present the id but
// can never select a *different* tenant with it (the mapping is server-owned and the
// id is not derived from any tenant-controlled value), so this is not a client-forgeable
// tenant selector — it is a server-issued capability that names exactly one tenant.
//
// The binding is STABLE per (tenant, project): regenerating the same storefront reuses
// the same id, so a redeploy does not orphan in-flight links.

interface BindingRow {
  storefrontId: string;
  tenantId: string;
  projectName: string;
  createdAt: string;
}

/** A storefront id is only ever a server-issued opaque token: `sf_` + 128 bits of hex. */
function newStorefrontId(): string {
  return `sf_${randomBytes(16).toString('hex')}`;
}

/**
 * Return the stable, server-issued storefront id bound to (tenant, project), creating
 * it on first request. The id names exactly one tenant and is safe to embed in the
 * deployed storefront and echo back on checkout.
 */
export function bindStorefrontToTenant(tenantId: string, projectName: string): string {
  const normalizedTenant = normalizeTenantId(tenantId, 'storefront tenant');
  const project = String(projectName ?? '').trim() || 'storefront';
  return getGovernanceStorage().transaction('bindStorefrontToTenant', (db) => {
    const existing = db.prepare(
      'SELECT storefrontId FROM storefront_bindings WHERE tenantId = ? AND projectName = ? LIMIT 1',
    ).get(normalizedTenant, project) as { storefrontId: string } | undefined;
    if (existing?.storefrontId) return existing.storefrontId;
    const storefrontId = newStorefrontId();
    db.prepare(
      'INSERT INTO storefront_bindings (storefrontId, tenantId, projectName, createdAt) VALUES (?, ?, ?, ?)',
    ).run(storefrontId, normalizedTenant, project, new Date().toISOString());
    return storefrontId;
  });
}

/**
 * Resolve the owning tenant for a storefront id, or null when the id is missing,
 * malformed, or unknown. A null result means the caller must fall back to its own
 * bound-tenant authority (e.g. the local primary tenant for a single-tenant device).
 */
export function resolveStorefrontTenant(storefrontId: unknown): string | null {
  const id = String(storefrontId ?? '').trim();
  if (!id || !/^sf_[0-9a-f]{32}$/.test(id)) return null;
  return getGovernanceStorage().read('resolveStorefrontTenant', (db) => {
    const row = db.prepare(
      'SELECT tenantId FROM storefront_bindings WHERE storefrontId = ? LIMIT 1',
    ).get(id) as Pick<BindingRow, 'tenantId'> | undefined;
    return row?.tenantId ?? null;
  });
}
