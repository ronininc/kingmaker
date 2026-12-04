// RESEARCH SOURCE MODE — where web research looks first (operator 2026-10-07).
//
//   browser-first (default)  the operator's own signed-in Chrome, through the Solomon Chrome Connector, then the
//                            API/scrape providers when Chrome is not connected or found nothing.
//   api-first                the API/scrape providers first; Chrome only when they all come back empty.
//   api-only                 never Chrome. The search APIs and scrapers only.
//
// The login-portal doctrine: the signed-in browser is the PRIMARY mechanism and an API is the OPTIONAL fallback,
// never required. Stored per tenant (research_source_settings), every change ledgered. SOLOMON_RESEARCH_SOURCE_MODE
// overrides the stored value (an operator-owned env, e.g. a headless box with no Chrome).
import { getDb, getGovernanceStorage, withGovernedMutation } from '../storage/db.js';
import { appendLedger } from '../storage/ledger.js';

export const RESEARCH_SOURCE_MODES = ['browser-first', 'api-first', 'api-only'] as const;
export type ResearchSourceMode = typeof RESEARCH_SOURCE_MODES[number];
export const DEFAULT_RESEARCH_SOURCE_MODE: ResearchSourceMode = 'browser-first';
export const RESEARCH_SOURCE_MODE_ENV = 'SOLOMON_RESEARCH_SOURCE_MODE';

export function isResearchSourceMode(value: unknown): value is ResearchSourceMode {
  return typeof value === 'string' && (RESEARCH_SOURCE_MODES as readonly string[]).includes(value);
}

export interface ResearchSourceSettings {
  tenantId: string;
  mode: ResearchSourceMode;
  /** Where the effective mode came from. */
  source: 'env' | 'stored' | 'default';
  storedMode: ResearchSourceMode | null;
  updatedBy: string | null;
  updatedAt: string | null;
}

let ensured = false;
function ensureTable(): void {
  if (ensured) return;
  getGovernanceStorage().write('researchSourceSettings.ensureTable', (db) => db.exec(`CREATE TABLE IF NOT EXISTS research_source_settings (
    tenant_id TEXT PRIMARY KEY,
    mode TEXT NOT NULL,
    updated_by TEXT,
    updated_at TEXT
  )`));
  ensured = true;
}

function envMode(env: NodeJS.ProcessEnv): ResearchSourceMode | null {
  const value = String(env[RESEARCH_SOURCE_MODE_ENV] ?? '').trim().toLowerCase();
  return isResearchSourceMode(value) ? value : null;
}

/** The tenant's research source mode. Never throws: storage trouble reads as the default. */
export function getResearchSourceSettings(tenantId: string, env: NodeJS.ProcessEnv = process.env): ResearchSourceSettings {
  let stored: { mode: string; updated_by: string | null; updated_at: string | null } | undefined;
  try {
    ensureTable();
    stored = getDb().prepare('SELECT mode, updated_by, updated_at FROM research_source_settings WHERE tenant_id = ?').get(tenantId) as typeof stored;
  } catch { stored = undefined; }
  const storedMode = stored && isResearchSourceMode(stored.mode) ? stored.mode : null;
  const fromEnv = envMode(env);
  return {
    tenantId,
    mode: fromEnv ?? storedMode ?? DEFAULT_RESEARCH_SOURCE_MODE,
    source: fromEnv ? 'env' : storedMode ? 'stored' : 'default',
    storedMode,
    updatedBy: stored?.updated_by ?? null,
    updatedAt: stored?.updated_at ?? null,
  };
}

export function researchSourceMode(tenantId: string | undefined, env: NodeJS.ProcessEnv = process.env): ResearchSourceMode {
  if (!tenantId) return envMode(env) ?? DEFAULT_RESEARCH_SOURCE_MODE;
  return getResearchSourceSettings(tenantId, env).mode;
}

/** Where a tenant's effective mode comes from: the env, the owner's stored choice, or the default. */
export function researchSourceModeOrigin(tenantId: string | undefined, env: NodeJS.ProcessEnv = process.env): ResearchSourceSettings['source'] {
  if (!tenantId) return envMode(env) ? 'env' : 'default';
  return getResearchSourceSettings(tenantId, env).source;
}

/** Change a tenant's mode. Throws when the write cannot be recorded (an unrecorded change is not a change). */
export function setResearchSourceMode(tenantId: string, mode: ResearchSourceMode, updatedBy: string, env: NodeJS.ProcessEnv = process.env): ResearchSourceSettings {
  if (!isResearchSourceMode(mode)) throw new Error(`FAIL_CLOSED: unsupported research source mode "${String(mode)}".`);
  ensureTable();
  const before = getResearchSourceSettings(tenantId, env);
  const updatedAt = new Date().toISOString();
  withGovernedMutation({
    tenantId, userId: updatedBy, mutationType: 'researchSource.settings', entityType: 'research_source_settings', entityId: tenantId,
    operation: 'researchSource.setMode', payload: { mode },
  }, (db) => db.prepare(`INSERT INTO research_source_settings (tenant_id, mode, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(tenant_id) DO UPDATE SET mode = excluded.mode, updated_by = excluded.updated_by, updated_at = excluded.updated_at`)
    .run(tenantId, mode, updatedBy, updatedAt));
  if (before.storedMode !== mode) {
    appendLedger({
      tenantId, userId: updatedBy, recordType: 'ACTION',
      requestPayload: { kind: 'research_source.mode_changed', before: before.storedMode ?? DEFAULT_RESEARCH_SOURCE_MODE, after: mode },
      responsePayload: { status: 'APPLIED', updatedAt, envOverride: envMode(env) },
    });
  }
  return getResearchSourceSettings(tenantId, env);
}

/** Test hook: forget the lazily-created table flag (a fresh DB in the same process). */
export function resetResearchSourceSettingsForTests(): void { ensured = false; }
