// MAC / BROWSER PROVIDER ENABLES — cs_mac_settings (WP3).
//
// The typed settings route (/api/control-mac/settings, operator_typed only) is the product's enable
// path; it replaces hand-editing SOLOMON_DEVICE_MAC_CONTROL_ENABLED. Both providers are OFF until a
// tenant enables them. Every change is appended to the tamper-evident ledger. The legacy env var is
// still honoured: 'true' pre-enables mac control, 'false' forces it off regardless of the table.
import { getDb, getGovernanceStorage, withGovernedMutation } from '../../../../storage/db.js';
import { appendLedger } from '../../../../storage/ledger.js';
import { ENV } from '../../contracts.js';

export interface MacSettings { tenantId: string; macEnabled: boolean; browserEnabled: boolean; updatedBy: string | null; updatedAt: string | null }

let ensured = false;
function ensureTable(): void {
  if (ensured) return;
  getGovernanceStorage().write('csMacSettings.ensureTable', (db) => db.exec(`CREATE TABLE IF NOT EXISTS cs_mac_settings (
    tenant_id TEXT PRIMARY KEY,
    mac_enabled INTEGER NOT NULL DEFAULT 0,
    browser_enabled INTEGER NOT NULL DEFAULT 0,
    updated_by TEXT,
    updated_at TEXT
  )`));
  ensured = true;
}

/** Stored settings for a tenant (defaults: both off). Never throws: storage trouble reads as OFF. */
export function getMacSettings(tenantId: string): MacSettings {
  try {
    ensureTable();
    const row = getDb().prepare('SELECT mac_enabled, browser_enabled, updated_by, updated_at FROM cs_mac_settings WHERE tenant_id = ?').get(tenantId) as
      | { mac_enabled: number; browser_enabled: number; updated_by: string | null; updated_at: string | null } | undefined;
    if (!row) return { tenantId, macEnabled: false, browserEnabled: false, updatedBy: null, updatedAt: null };
    return { tenantId, macEnabled: row.mac_enabled === 1, browserEnabled: row.browser_enabled === 1, updatedBy: row.updated_by, updatedAt: row.updated_at };
  } catch {
    return { tenantId, macEnabled: false, browserEnabled: false, updatedBy: null, updatedAt: null };
  }
}

/** The legacy env gate: 'true' pre-enables, 'false' forces off, anything else defers to the table. */
export function legacyMacEnv(env: NodeJS.ProcessEnv = process.env): 'on' | 'off' | 'unset' {
  const v = String(env[ENV.macControlLegacy] ?? '').trim().toLowerCase();
  return v === 'true' ? 'on' : v === 'false' ? 'off' : 'unset';
}

export function isMacEnabled(tenantId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const legacy = legacyMacEnv(env);
  if (legacy === 'off') return false;
  if (legacy === 'on') return true;
  return getMacSettings(tenantId).macEnabled;
}

export function isBrowserEnabled(tenantId: string): boolean {
  return getMacSettings(tenantId).browserEnabled;
}

/**
 * Change a tenant's enables (only the fields given). Writes the row and one ledger ACTION row
 * ('control_mac.settings_changed') with before/after, attributed to `updatedBy`. Throws when the
 * storage write fails (the route answers 503 — an unrecorded enable is not an enable).
 */
export function setMacSettings(tenantId: string, patch: { macEnabled?: boolean; browserEnabled?: boolean }, updatedBy: string): MacSettings {
  ensureTable();
  const before = getMacSettings(tenantId);
  const next: MacSettings = {
    tenantId,
    macEnabled: typeof patch.macEnabled === 'boolean' ? patch.macEnabled : before.macEnabled,
    browserEnabled: typeof patch.browserEnabled === 'boolean' ? patch.browserEnabled : before.browserEnabled,
    updatedBy,
    updatedAt: new Date().toISOString(),
  };
  withGovernedMutation({
    tenantId, userId: updatedBy, mutationType: 'controlMac.settings', entityType: 'cs_mac_settings', entityId: tenantId,
    operation: 'controlMac.setSettings', payload: { macEnabled: next.macEnabled, browserEnabled: next.browserEnabled },
  }, (db) => db.prepare(`INSERT INTO cs_mac_settings (tenant_id, mac_enabled, browser_enabled, updated_by, updated_at)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(tenant_id) DO UPDATE SET mac_enabled = excluded.mac_enabled, browser_enabled = excluded.browser_enabled,
      updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(tenantId, next.macEnabled ? 1 : 0, next.browserEnabled ? 1 : 0, updatedBy, next.updatedAt));
  if (before.macEnabled !== next.macEnabled || before.browserEnabled !== next.browserEnabled) {
    appendLedger({
      tenantId, userId: updatedBy, recordType: 'ACTION',
      requestPayload: { kind: 'control_mac.settings_changed', before: { macEnabled: before.macEnabled, browserEnabled: before.browserEnabled }, after: { macEnabled: next.macEnabled, browserEnabled: next.browserEnabled } },
      responsePayload: { status: 'APPLIED', updatedAt: next.updatedAt },
    });
  }
  return next;
}

/** Test hook: forget the lazily-created table flag (a fresh DB in the same process). */
export function resetMacSettingsForTests(): void { ensured = false; }
