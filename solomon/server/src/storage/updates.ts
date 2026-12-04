/**
 * Update Events Storage — Append-only update audit chain.
 * Mirrors the ledger.ts / reviews.ts pattern.
 */
import type { UpdateClass, UpdatePolicy, UpdateEventRecord } from '../../../contracts/types.js';
import { getGovernanceStorage } from './db.js';
import { generateId } from '../utils/ids.js';
import { chainedHash, GENESIS_HASH, verifyHash } from '../utils/hashing.js';

interface AppendParams {
  updateId:          string;
  bundleVersion:     string;
  updateClass:       UpdateClass;
  updatePolicy:      UpdatePolicy;
  eventType:         string;
  operatorId?:       string;
  rationale?:        string;
  bundleHash:        string;
  previousStateHash: string;
  meta?:             Record<string, unknown>;
}

export function appendUpdateEvent(params: AppendParams): UpdateEventRecord {
  const storage = getGovernanceStorage();
  const id        = generateId('upd');
  const timestamp = new Date().toISOString();
  const metaJson  = JSON.stringify(params.meta ?? {});
  storage.transaction('appendUpdateEvent', (db) => {
    const previousEventHash = (db.prepare(`
      SELECT eventHash FROM update_events
      ORDER BY timestamp DESC, id DESC
      LIMIT 1
    `).get() as { eventHash?: string } | undefined)?.eventHash ?? GENESIS_HASH;
    const canonical = {
      id,
      updateId: params.updateId,
      bundleVersion: params.bundleVersion,
      updateClass: params.updateClass,
      updatePolicy: params.updatePolicy,
      eventType: params.eventType,
      operatorId: params.operatorId ?? null,
      rationale: params.rationale ?? null,
      bundleHash: params.bundleHash,
      previousStateHash: params.previousStateHash,
      timestamp,
      meta: params.meta ?? {},
    };
    const eventHash = chainedHash(previousEventHash, canonical);

    db.prepare(`
      INSERT INTO update_events
        (id, updateId, bundleVersion, updateClass, updatePolicy, eventType, operatorId, rationale, bundleHash, previousStateHash, timestamp, meta, eventHash, previousEventHash)
      VALUES
        (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      params.updateId,
      params.bundleVersion,
      params.updateClass,
      params.updatePolicy,
      params.eventType,
      params.operatorId ?? null,
      params.rationale  ?? null,
      params.bundleHash,
      params.previousStateHash,
      timestamp,
      metaJson,
      eventHash,
      previousEventHash,
    );
  });

  return {
    id,
    updateId:          params.updateId,
    bundleVersion:     params.bundleVersion,
    updateClass:       params.updateClass,
    updatePolicy:      params.updatePolicy,
    eventType:         params.eventType,
    operatorId:        params.operatorId,
    rationale:         params.rationale,
    bundleHash:        params.bundleHash,
    previousStateHash: params.previousStateHash,
    timestamp,
    meta:              metaJson,
  };
}

export function verifyUpdateEventChain(): { valid: boolean; brokenAt: string[] } {
  return getGovernanceStorage().read('verifyUpdateEventChain', (db) => {
    const rows = db.prepare(`
      SELECT * FROM update_events
      ORDER BY timestamp ASC, id ASC
    `).all() as Array<Record<string, unknown>>;

    const brokenAt: string[] = [];
    for (const row of rows) {
      const payload = {
        id: String(row.id),
        updateId: String(row.updateId),
        bundleVersion: String(row.bundleVersion),
        updateClass: String(row.updateClass),
        updatePolicy: String(row.updatePolicy),
        eventType: String(row.eventType),
        operatorId: row.operatorId ? String(row.operatorId) : null,
        rationale: row.rationale ? String(row.rationale) : null,
        bundleHash: String(row.bundleHash),
        previousStateHash: String(row.previousStateHash),
        timestamp: String(row.timestamp),
        meta: JSON.parse(String(row.meta ?? '{}')),
      };
      if (!verifyHash(String(row.previousEventHash ?? GENESIS_HASH), payload, String(row.eventHash ?? ''))) {
        brokenAt.push(String(row.id));
      }
    }
    return { valid: brokenAt.length === 0, brokenAt };
  });
}

export function getUpdateEvents(updateId: string): UpdateEventRecord[] {
  return getGovernanceStorage().read('getUpdateEvents', (db) => (
    db.prepare('SELECT * FROM update_events WHERE updateId = ? ORDER BY timestamp ASC').all(updateId) as any[]
  ).map(deserialize));
}

export function getLatestEventForUpdate(updateId: string): UpdateEventRecord | null {
  return getGovernanceStorage().read('getLatestEventForUpdate', (db) => {
    const row = db.prepare('SELECT * FROM update_events WHERE updateId = ? ORDER BY timestamp DESC LIMIT 1').get(updateId) as any;
    return row ? deserialize(row) : null;
  });
}

export function getLatestAppliedUpdate(): UpdateEventRecord | null {
  return getGovernanceStorage().read('getLatestAppliedUpdate', (db) => {
    const row = db.prepare("SELECT * FROM update_events WHERE eventType = 'APPLIED' ORDER BY timestamp DESC LIMIT 1").get() as any;
    return row ? deserialize(row) : null;
  });
}

export function listUpdateHistory(limit = 50): UpdateEventRecord[] {
  return getGovernanceStorage().read('listUpdateHistory', (db) => (
    db.prepare('SELECT * FROM update_events ORDER BY timestamp DESC LIMIT ?').all(limit) as any[]
  ).map(deserialize));
}

function deserialize(row: any): UpdateEventRecord {
  return {
    id:               row.id,
    updateId:         row.updateId,
    bundleVersion:    row.bundleVersion,
    updateClass:      row.updateClass,
    updatePolicy:     row.updatePolicy,
    eventType:        row.eventType,
    operatorId:       row.operatorId ?? undefined,
    rationale:        row.rationale  ?? undefined,
    bundleHash:       row.bundleHash,
    previousStateHash: row.previousStateHash,
    timestamp:        row.timestamp,
    meta:             row.meta,
  };
}

