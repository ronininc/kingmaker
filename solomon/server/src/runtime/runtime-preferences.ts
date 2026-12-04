import type { InternetModeToggle } from '../../../contracts/types.js';
import { appendLedger } from '../storage/ledger.js';
import { afterGovernedCommit, getGovernanceStorage } from '../storage/db.js';
import { noteRuntimeStatusChanged } from './status-changes.js';
import { logger } from '../utils/logging.js';

const RUNTIME_PREFERENCES_ID = 'runtime';
const RUNTIME_PREFERENCES_TENANT = 'primary';
const RUNTIME_PREFERENCES_USER = 'runtime-preferences';

interface RuntimePreferencesRow {
  id: string;
  internetMode: InternetModeToggle;
  updatedAt: string;
}

export interface RuntimePreferences {
  internetMode: InternetModeToggle;
  updatedAt: string;
}

function nowIso(): string {
  return new Date().toISOString();
}

function ensureRow(): void {
  getGovernanceStorage().write('ensureRuntimePreferencesRow', (db) => {
    db.prepare(`
      INSERT OR IGNORE INTO runtime_preferences (id, internetMode, updatedAt)
      VALUES (?, 'LOCAL_ONLY', ?)
    `).run(RUNTIME_PREFERENCES_ID, nowIso());
  });
}

function mapRow(row: RuntimePreferencesRow): RuntimePreferences {
  const internetMode = row.internetMode === 'OFFLINE_LOCAL_ONLY' || row.internetMode === 'LOCAL_ONLY'
    ? row.internetMode
    : 'LOCAL_ONLY';

  if (internetMode !== row.internetMode) {
    logger.warn('runtime-preferences', 'Unsupported persisted internet mode ignored fail-closed', {
      persistedInternetMode: row.internetMode,
      effectiveInternetMode: internetMode,
    });
  }

  return {
    internetMode,
    updatedAt: row.updatedAt,
  };
}

export function getRuntimePreferences(): RuntimePreferences {
  ensureRow();
  return getGovernanceStorage().read('getRuntimePreferences', (db) => {
    const row = db.prepare(`
      SELECT id, internetMode, updatedAt
      FROM runtime_preferences
      WHERE id = ?
      LIMIT 1
    `).get(RUNTIME_PREFERENCES_ID) as RuntimePreferencesRow | undefined;
    if (!row) {
      throw new Error('FAIL_CLOSED: Runtime preferences state is missing.');
    }
    return mapRow(row);
  });
}

export function setInternetMode(mode: InternetModeToggle, actor = RUNTIME_PREFERENCES_USER): RuntimePreferences {
  if (!['OFFLINE_LOCAL_ONLY', 'LOCAL_ONLY'].includes(mode)) {
    throw new Error(`FAIL_CLOSED: Unsupported internet mode "${String(mode)}".`);
  }

  ensureRow();
  const updatedAt = nowIso();
  return getGovernanceStorage().transaction('setInternetMode', (db) => {
    db.prepare(`
      UPDATE runtime_preferences
      SET internetMode = ?, updatedAt = ?
      WHERE id = ?
    `).run(mode, updatedAt, RUNTIME_PREFERENCES_ID);

    const requestPayload = {
      actor,
      target: 'runtime_preferences.internetMode',
      requestedMode: mode,
    };
    const responsePayload = {
      internetMode: mode,
      updatedAt,
    };
    const ledger = appendLedger({
      tenantId: RUNTIME_PREFERENCES_TENANT,
      userId: actor,
      requestPayload,
      responsePayload,
      recordType: 'ACTION',
    });
    afterGovernedCommit(() => noteRuntimeStatusChanged());

    logger.audit('runtime-preferences', 'Internet mode updated', {
      actor,
      internetMode: mode,
      updatedAt,
      auditHash: ledger.hash,
    });

    return {
      internetMode: mode,
      updatedAt,
    };
  });
}
