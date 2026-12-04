import { appendLedger } from './ledger.js';
import { getGovernanceStorage } from './db.js';
import { generateId } from '../utils/ids.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';

export type InternetExtractionStatus = 'SOURCE_EXTRACTED' | 'SOURCE_REJECTED' | 'INTERNET_FAILED';
export type GhostProtocolStatus =
  | 'GHOST_DISABLED'
  | 'GHOST_LOCAL_ONLY'
  | 'GHOST_OUTBOUND_ONLY'
  | 'GHOST_EGRESS_PROFILE_ACTIVE'
  | 'GHOST_BLOCKED'
  | 'GHOST_POLICY_VIOLATION';

export interface InternetSourceRecord {
  id: string;
  networkProofId?: string;
  auditEventId?: string;
  tenantId: string;
  userId: string;
  url: string;
  purpose: string;
  timestamp: string;
  statusCode: number;
  contentType: string;
  contentLength: number;
  extractionStatus: InternetExtractionStatus;
  extractedTextSample: string;
  state: string[];
  auditHash: string;
}

export interface GhostNetworkProofEvent {
  id: string;
  tenantId: string;
  userId: string;
  destination: string;
  purpose: string;
  policyDecision: 'ALLOW' | 'BLOCK';
  ghostStatus: GhostProtocolStatus;
  profileId: string;
  timestamp: string;
  details: Record<string, unknown>;
  auditHash: string;
}

interface RawInternetSourceRow extends Omit<InternetSourceRecord, 'state'> {
  stateJson: string;
}

interface RawGhostEventRow extends Omit<GhostNetworkProofEvent, 'details'> {
  detailsJson: string;
}

function hydrateSource(row: RawInternetSourceRow): InternetSourceRecord {
  const parsedProofId = (() => {
    try {
      const parsed = JSON.parse(row.extractedTextSample || '{}') as { proofId?: unknown };
      return typeof parsed.proofId === 'string' && parsed.proofId.trim().length > 0 ? parsed.proofId : undefined;
    } catch {
      return undefined;
    }
  })();
  return {
    ...row,
    networkProofId: row.networkProofId || parsedProofId || row.id,
    state: JSON.parse(row.stateJson || '[]') as string[],
  };
}

function hydrateGhost(row: RawGhostEventRow): GhostNetworkProofEvent {
  return {
    ...row,
    details: JSON.parse(row.detailsJson || '{}') as Record<string, unknown>,
  };
}

export function recordInternetSourceRecord(params: Omit<InternetSourceRecord, 'id' | 'timestamp' | 'auditHash'>): InternetSourceRecord {
  const tenantId = normalizeTenantId(params.tenantId);
  const record: InternetSourceRecord = {
    id: generateId('src'),
    timestamp: new Date().toISOString(),
    auditHash: '',
    ...params,
    tenantId,
  };

  const ledger = appendLedger({
    tenantId: record.tenantId,
    userId: record.userId,
    requestPayload: {
      action: 'internet.source.record',
      url: record.url,
      purpose: record.purpose,
      state: record.state,
    },
    responsePayload: {
      id: record.id,
      statusCode: record.statusCode,
      contentLength: record.contentLength,
      extractionStatus: record.extractionStatus,
    },
    recordType: 'ACTION',
  });
  record.auditHash = ledger.hash;
  record.auditEventId = ledger.id;
  record.networkProofId = record.networkProofId || record.id;

  getGovernanceStorage().write('recordInternetSourceRecord', (db) => {
    db.prepare(`
      INSERT INTO internet_source_records
        (id, tenantId, userId, url, purpose, timestamp, statusCode, contentType,
         contentLength, extractionStatus, extractedTextSample, stateJson, auditHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.tenantId,
      record.userId,
      record.url,
      record.purpose,
      record.timestamp,
      record.statusCode,
      record.contentType,
      record.contentLength,
      record.extractionStatus,
      record.extractedTextSample,
      JSON.stringify(record.state),
      record.auditHash,
    );
  });

  return record;
}

/**
 * Record several sources in ONE governed transaction.
 *
 * recordInternetSourceRecord does two transactions apiece — a ledger append and
 * an insert — so a single grounded answer with 8 sources cost 16 commits, and a
 * commit is an fsync. Measured on this machine: 367ms for 8 records, 46ms each,
 * which was the entire remaining cost of a warm cache hit on the voice path.
 *
 * The records are still appended to the ledger INDIVIDUALLY and IN ORDER inside
 * that transaction, so the hash chain is identical to what the loop produced —
 * this changes when the disk is synced, not what is written. Batching in a way
 * that altered the chain would trade an audit guarantee for latency, which is not
 * a trade this runtime makes.
 *
 * All-or-nothing by construction: a failure part-way leaves no partial evidence
 * set behind, which is the correct behaviour for a set of sources that together
 * back one answer.
 */
export function recordInternetSourceRecords(
  entries: Array<Omit<InternetSourceRecord, 'id' | 'timestamp' | 'auditHash'>>,
): InternetSourceRecord[] {
  if (!entries || entries.length === 0) return [];
  if (entries.length === 1) return [recordInternetSourceRecord(entries[0]!)];

  return getGovernanceStorage().transaction('recordInternetSourceRecords', () => {
    // Nested writes become savepoints rather than separate commits, so the whole
    // set syncs once.
    return entries.map((entry) => recordInternetSourceRecord(entry));
  });
}

export function getLatestSuccessfulInternetSourceRecord(tenantIdInput: string): InternetSourceRecord | null {
  const tenantId = normalizeTenantId(tenantIdInput);
  const row = getGovernanceStorage().read('getLatestSuccessfulInternetSourceRecord', (db) => db.prepare(`
    SELECT * FROM internet_source_records
    WHERE tenantId = ? AND extractionStatus = 'SOURCE_EXTRACTED'
    ORDER BY timestamp DESC
    LIMIT 1
  `).get(tenantId) as RawInternetSourceRow | undefined);
  return row ? hydrateSource(row) : null;
}

export function listInternetSourceRecords(tenantIdInput: string, limit = 50): InternetSourceRecord[] {
  const tenantId = normalizeTenantId(tenantIdInput);
  const safeLimit = Math.max(1, Math.min(Number(limit || 50), 200));
  const rows = getGovernanceStorage().read('listInternetSourceRecords', (db) => db.prepare(`
    SELECT * FROM internet_source_records
    WHERE tenantId = ?
    ORDER BY timestamp DESC
    LIMIT ?
  `).all(tenantId, safeLimit) as unknown as RawInternetSourceRow[]);
  return rows.map(hydrateSource);
}

export function recordGhostNetworkProofEvent(params: Omit<GhostNetworkProofEvent, 'id' | 'timestamp' | 'auditHash'>): GhostNetworkProofEvent {
  const tenantId = normalizeTenantId(params.tenantId);
  const record: GhostNetworkProofEvent = {
    id: generateId('ghost'),
    timestamp: new Date().toISOString(),
    auditHash: '',
    ...params,
    tenantId,
  };

  const ledger = appendLedger({
    tenantId: record.tenantId,
    userId: record.userId,
    requestPayload: {
      action: 'ghost.network.policy',
      destination: record.destination,
      purpose: record.purpose,
      profileId: record.profileId,
    },
    responsePayload: {
      id: record.id,
      policyDecision: record.policyDecision,
      ghostStatus: record.ghostStatus,
    },
    recordType: 'ACTION',
  });
  record.auditHash = ledger.hash;

  getGovernanceStorage().write('recordGhostNetworkProofEvent', (db) => {
    db.prepare(`
      INSERT INTO ghost_network_events
        (id, tenantId, userId, destination, purpose, policyDecision, ghostStatus,
         profileId, timestamp, detailsJson, auditHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.tenantId,
      record.userId,
      record.destination,
      record.purpose,
      record.policyDecision,
      record.ghostStatus,
      record.profileId,
      record.timestamp,
      JSON.stringify(record.details),
      record.auditHash,
    );
  });

  return record;
}

export function listGhostNetworkProofEvents(tenantIdInput: string, limit = 50): GhostNetworkProofEvent[] {
  const tenantId = normalizeTenantId(tenantIdInput);
  const safeLimit = Math.max(1, Math.min(Number(limit || 50), 200));
  const rows = getGovernanceStorage().read('listGhostNetworkProofEvents', (db) => db.prepare(`
    SELECT * FROM ghost_network_events
    WHERE tenantId = ?
    ORDER BY timestamp DESC
    LIMIT ?
  `).all(tenantId, safeLimit) as unknown as RawGhostEventRow[]);
  return rows.map(hydrateGhost);
}
