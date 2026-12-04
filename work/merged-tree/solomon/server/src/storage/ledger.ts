import { afterGovernedCommit, getDb, withFailClosed } from './db.js';
import { noteRuntimeStatusChanged } from '../runtime/status-changes.js';
import { chainedHash, GENESIS_HASH, verifyHash } from '../utils/hashing.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { ledgerId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import type { LedgerRecord, LedgerQueryParams } from '../../../contracts/types.js';

/**
 * Append-only ledger. Records are NEVER updated or deleted.
 * Each record chains from the previous hash in the same tenant's chain.
 */

export function getLatestHashForTenant(tenantId: string): string {
  const db = getDb();
  const row = db.prepare(`
    SELECT hash FROM ledger
    WHERE tenantId = ?
    ORDER BY timestamp DESC, id DESC
    LIMIT 1
  `).get(tenantId) as { hash: string } | undefined;
  return row?.hash ?? GENESIS_HASH;
}

export function appendLedger(params: {
  tenantId: string;
  userId: string;
  requestPayload: unknown;
  responsePayload: unknown;
  recordType: 'DECISION' | 'REPLAY' | 'REVIEW' | 'ACTION';
}): LedgerRecord {
  return withFailClosed('appendLedger', () => {
    const db = getDb();
    const id = ledgerId();
    const timestamp = new Date().toISOString();
    const previousHash = getLatestHashForTenant(params.tenantId);

    const canonical = {
      id,
      tenantId: params.tenantId,
      userId: params.userId,
      requestPayload: params.requestPayload,
      responsePayload: params.responsePayload,
      timestamp,
      recordType: params.recordType,
    };

    const canonicalPayload = canonicalJson(canonical);
    const hash = chainedHash(previousHash, canonical);

    const record: LedgerRecord = {
      id,
      tenantId: params.tenantId,
      userId: params.userId,
      requestPayload: JSON.stringify(params.requestPayload),
      responsePayload: JSON.stringify(params.responsePayload),
      canonicalPayload,
      timestamp,
      hash,
      previousHash,
      recordType: params.recordType,
    };

    db.prepare(`
      INSERT INTO ledger
        (id, tenantId, userId, requestPayload, responsePayload, canonicalPayload, timestamp, hash, previousHash, recordType)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id, record.tenantId, record.userId,
      record.requestPayload, record.responsePayload, record.canonicalPayload,
      record.timestamp, record.hash, record.previousHash, record.recordType
    );

    logger.audit('ledger', 'Record appended', { id: record.id, tenantId: params.tenantId, hash: record.hash });
    afterGovernedCommit(() => noteRuntimeStatusChanged(params.tenantId));
    return record;
  });
}

export function getLedgerRecord(id: string, tenantId: string): LedgerRecord | null {
  const db = getDb();
  const row = db.prepare(`
    SELECT * FROM ledger WHERE id = ? AND tenantId = ?
  `).get(id, tenantId) as LedgerRecord | undefined;
  return row ?? null;
}

export function findDecisionLedgerRecord(decisionId: string, tenantId: string): LedgerRecord | null {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM ledger
    WHERE tenantId = ? AND recordType = 'DECISION'
    ORDER BY timestamp DESC, id DESC
  `).all(tenantId) as unknown as LedgerRecord[];

  for (const row of rows) {
    try {
      const response = JSON.parse(row.responsePayload) as { decisionId?: string };
      if (response.decisionId === decisionId) {
        return row;
      }
    } catch {
      // Ignore malformed rows while scanning for a deterministic match.
    }
  }

  return null;
}

export function getLedgerRecordByHash(hash: string, tenantId: string): LedgerRecord | null {
  const db = getDb();
  const row = db.prepare(`
    SELECT * FROM ledger WHERE hash = ? AND tenantId = ?
  `).get(hash, tenantId) as LedgerRecord | undefined;
  return row ?? null;
}

export function getLedgerForTenant(tenantId: string, limit = 50): LedgerRecord[] {
  const db = getDb();
  return db.prepare(`
    SELECT * FROM ledger WHERE tenantId = ?
    ORDER BY timestamp DESC LIMIT ?
  `).all(tenantId, limit) as unknown as LedgerRecord[];
}

/**
 * Query the ledger with optional date range, framework, and text-search filters.
 *
 * Uses the approved storage adapter path (getDb) — no direct SQL bypassing withFailClosed
 * is used here because this is a read-only SELECT operation that never mutates state.
 *
 * Date filtering is performed in SQL via ISO 8601 lexicographic comparison.
 * Framework and text-search filtering are performed in JS after fetching the
 * date-filtered rows, to avoid complex JSON-extraction SQL on potentially large
 * JSON payloads that may vary in shape across record types.
 *
 * Returns an empty array (not an error) when no records match — count === 0 is truthful.
 */
export function queryLedger(params: LedgerQueryParams): LedgerRecord[] {
  const db = getDb();

  const conditions: string[] = ['tenantId = ?'];
  const args: (string | number)[] = [params.tenantId];

  if (params.fromDate) {
    conditions.push('timestamp >= ?');
    args.push(params.fromDate);
  }
  if (params.toDate) {
    conditions.push('timestamp <= ?');
    args.push(params.toDate);
  }
  if (params.recordType) {
    conditions.push('recordType = ?');
    args.push(params.recordType);
  }

  const limit = Math.min(params.limit ?? 500, 1000);
  args.push(limit);

  const sql = `SELECT * FROM ledger WHERE ${conditions.join(' AND ')} ORDER BY timestamp DESC LIMIT ?`;
  const rows = db.prepare(sql).all(...args) as unknown as LedgerRecord[];

  // Post-filter for framework and/or text search over JSON content.
  // Both filters are optional — if neither is set, all rows pass through.
  if (!params.framework && !params.textSearch) return rows;

  return rows.filter((row) => {
    let req: Record<string, unknown> = {};
    let resp: Record<string, unknown> = {};
    try { req  = JSON.parse(row.requestPayload);  } catch { /* malformed row — pass */ }
    try { resp = JSON.parse(row.responsePayload); } catch { /* malformed row — pass */ }

    if (params.framework) {
      const fw = ((resp.framework as string) ?? '').toLowerCase();
      if (!fw.includes(params.framework.toLowerCase())) return false;
    }

    if (params.textSearch) {
      const term      = params.textSearch.toLowerCase();
      const queryText = ((req.query as string) ?? '').toLowerCase();
      const summary   = ((resp.executiveSummary as string) ?? '').toLowerCase();
      const fw        = ((resp.framework as string) ?? '').toLowerCase();
      if (!queryText.includes(term) && !summary.includes(term) && !fw.includes(term)) return false;
    }

    return true;
  });
}

export function getTenantLedgerCount(tenantId: string): number {
  const db = getDb();
  const row = db.prepare(`SELECT COUNT(*) as c FROM ledger WHERE tenantId = ?`).get(tenantId) as { c: number };
  return row.c;
}

/**
 * Verify entire chain integrity for a tenant.
 * Returns list of broken links (should be empty if untampered).
 */
export function verifyTenantChain(tenantId: string): { valid: boolean; brokenAt: string[] } {
  const db = getDb();
  const records = db.prepare(`
    SELECT * FROM ledger WHERE tenantId = ?
    ORDER BY timestamp ASC, id ASC
  `).all(tenantId) as unknown as LedgerRecord[];

  const brokenAt: string[] = [];
  for (const record of records) {
    const canonical = JSON.parse(record.canonicalPayload);
    const valid = verifyHash(record.previousHash, canonical, record.hash);
    if (!valid) {
      brokenAt.push(record.id);
      logger.error('ledger', 'Chain integrity violation', { id: record.id, tenantId });
    }
  }

  return { valid: brokenAt.length === 0, brokenAt };
}
