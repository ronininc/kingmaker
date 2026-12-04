import type { FlagshipAuditEvent } from '../../../contracts/flagship.js';
import { getGovernanceStorage } from '../storage/db.js';
import { chainedHash, GENESIS_HASH, verifyHash } from '../utils/hashing.js';
import { canonicalJson } from '../utils/canonical-json.js';
import { generateId } from '../utils/ids.js';

function latestFlagshipHash(flowId: string): string {
  return getGovernanceStorage().read('latestFlagshipHash', (db) => {
    const row = db.prepare(`
      SELECT hash FROM flagship_audit_events
      WHERE flowId = ?
      ORDER BY timestamp DESC, id DESC
      LIMIT 1
    `).get(flowId) as { hash: string } | undefined;
    return row?.hash ?? GENESIS_HASH;
  });
}

export function appendFlagshipAuditEvent(params: {
  flowId: string;
  tenantId: string;
  eventType: string;
  payload: Record<string, unknown>;
}): FlagshipAuditEvent {
  return getGovernanceStorage().transaction('appendFlagshipAuditEvent', (db) => {
    const id = generateId('fg_evt');
    const timestamp = new Date().toISOString();
    const previousHash = latestFlagshipHash(params.flowId);
    const canonical = {
      id,
      flowId: params.flowId,
      tenantId: params.tenantId,
      eventType: params.eventType,
      payload: params.payload,
      timestamp,
    };
    const hash = chainedHash(previousHash, canonical);

    db.prepare(`
      INSERT INTO flagship_audit_events (id, flowId, tenantId, eventType, payloadJson, timestamp, hash, previousHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      params.flowId,
      params.tenantId,
      params.eventType,
      canonicalJson(params.payload),
      timestamp,
      hash,
      previousHash,
    );

    return {
      id,
      flowId: params.flowId,
      tenantId: params.tenantId,
      eventType: params.eventType,
      payload: params.payload,
      timestamp,
      hash,
      previousHash,
    };
  });
}

export function getFlagshipAuditTrail(flowId: string): FlagshipAuditEvent[] {
  return getGovernanceStorage().read('getFlagshipAuditTrail', (db) => {
    const rows = db.prepare(`
      SELECT * FROM flagship_audit_events
      WHERE flowId = ?
      ORDER BY timestamp ASC, id ASC
    `).all(flowId) as Array<{
      id: string;
      flowId: string;
      tenantId: string;
      eventType: string;
      payloadJson: string;
      timestamp: string;
      hash: string;
      previousHash: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      flowId: row.flowId,
      tenantId: row.tenantId,
      eventType: row.eventType,
      payload: JSON.parse(row.payloadJson) as Record<string, unknown>,
      timestamp: row.timestamp,
      hash: row.hash,
      previousHash: row.previousHash,
    }));
  });
}

export function verifyFlagshipAuditFlow(flowId: string): { valid: boolean; brokenAt: string[] } {
  const trail = getFlagshipAuditTrail(flowId);
  const brokenAt: string[] = [];
  for (const event of trail) {
    const payload = {
      id: event.id,
      flowId: event.flowId,
      tenantId: event.tenantId,
      eventType: event.eventType,
      payload: event.payload,
      timestamp: event.timestamp,
    };
    if (!verifyHash(event.previousHash, payload, event.hash)) {
      brokenAt.push(event.id);
    }
  }
  return { valid: brokenAt.length === 0, brokenAt };
}

