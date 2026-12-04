import { getDb, withFailClosed } from './db.js';
import { logger } from '../utils/logging.js';
import type { GovernanceMode, CrmDataSourceConfig } from '../../../contracts/types.js';

export interface Tenant {
  id: string;
  name: string;
  governanceMode: GovernanceMode;
  policyConfig: Record<string, unknown>;
  createdAt: string;
  active: boolean;
}

export interface TenantPolicyConfig {
  maxDeclaredValue?: number;
  requireApprovalThreshold?: number;      // confidence below this triggers ESCALATED
  blockAboveValue?: number;               // hard block if declaredValue exceeds
  restrictedDomains?: string[];           // domains that always BLOCK in restricted mode
  requireStructuredInputs?: boolean;
  dataSources?: CrmDataSourceConfig[];    // CRM / REST data sources for enrichment
}

export function createTenant(id: string, name: string, governanceMode: GovernanceMode = 'standard'): Tenant {
  return withFailClosed('createTenant', () => {
    const db = getDb();
    const createdAt = new Date().toISOString();
    const policyConfig = JSON.stringify({});
    db.prepare(`
      INSERT OR IGNORE INTO tenants (id, name, governanceMode, policyConfig, createdAt, active)
      VALUES (?, ?, ?, ?, ?, 1)
    `).run(id, name, governanceMode, policyConfig, createdAt);
    logger.debug('tenants', 'Tenant created/verified', { id, name });
    return getTenant(id)!;
  });
}

export function getTenant(id: string): Tenant | null {
  const db = getDb();
  const row = db.prepare(`SELECT * FROM tenants WHERE id = ? AND active = 1`).get(id) as any;
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    governanceMode: row.governanceMode as GovernanceMode,
    policyConfig: JSON.parse(row.policyConfig || '{}'),
    createdAt: row.createdAt,
    active: Boolean(row.active),
  };
}

export function listTenants(): Tenant[] {
  const db = getDb();
  const rows = db.prepare(`SELECT * FROM tenants WHERE active = 1`).all() as any[];
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    governanceMode: row.governanceMode as GovernanceMode,
    policyConfig: JSON.parse(row.policyConfig || '{}'),
    createdAt: row.createdAt,
    active: Boolean(row.active),
  }));
}

export function updateTenantPolicy(tenantId: string, policyConfig: TenantPolicyConfig): void {
  withFailClosed('updateTenantPolicy', () => {
    const db = getDb();
    const existing = getTenant(tenantId);
    if (!existing) throw new Error(`Tenant not found: ${tenantId}`);
    db.prepare(`UPDATE tenants SET policyConfig = ? WHERE id = ?`)
      .run(JSON.stringify(policyConfig), tenantId);
    logger.info('tenants', 'Policy config updated', { tenantId });
  });
}

/**
 * Enforce tenant scope. Throws if tenantId is missing or tenant doesn't exist.
 */
export function assertTenantExists(tenantId: string): Tenant {
  const tenant = getTenant(tenantId);
  if (!tenant) {
    throw new Error(`FAIL_CLOSED: Unknown or inactive tenant: ${tenantId}`);
  }
  return tenant;
}

