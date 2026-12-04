import { appendLedger } from './ledger.js';
import { getGovernanceStorage } from './db.js';
import { generateId } from '../utils/ids.js';
import { normalizeTenantId } from '../runtime/tenant-context.js';

export type GovernedMemoryType =
  | 'user_memory'
  | 'business_memory'
  | 'project_memory'
  | 'session_memory'
  | 'uploaded_context_memory'
  | 'source_memory'
  | 'codegen_memory'
  | 'fabrication_memory'
  | 'decision_memory'
  | 'outcome_memory';

export type GovernedMemoryRelationshipType =
  | 'SUPPORTS'
  | 'CONTRADICTS'
  | 'REFINES'
  | 'CAUSED_BY'
  | 'DERIVED_FROM'
  | 'RELATED_TO';

export interface GovernedMemoryRecord {
  memoryId: string;
  tenantId: string;
  projectId: string;
  type: GovernedMemoryType;
  content: Record<string, unknown>;
  source: string;
  confidence: number;
  provenance: string;
  stale: boolean;
  active: boolean;
  auditEventId: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface GovernedMemoryEntity {
  id: string;
  tenantId: string;
  memoryId: string;
  entityText: string;
  entityType: 'ORG' | 'PERSON' | 'MONEY' | 'DATE' | 'TOPIC' | 'UNKNOWN';
  confidence: number;
  createdAt: string;
  auditEventId: string;
}

export interface GovernedMemoryRelationship {
  id: string;
  tenantId: string;
  sourceMemoryId: string;
  targetMemoryId: string;
  relationshipType: GovernedMemoryRelationshipType;
  confidence: number;
  evidence: Record<string, unknown>;
  createdAt: string;
  auditEventId: string;
}

export interface GovernedMemoryRetrievalResult {
  memory: GovernedMemoryRecord;
  score: number;
  matchedTerms: string[];
  staleWarning: string | null;
  conflictWarning: string | null;
  disclosure: string;
}

interface RawMemoryRow {
  memoryId: string;
  tenantId: string;
  projectId: string;
  type: GovernedMemoryType;
  contentJson: string;
  source: string;
  confidence: number;
  provenance: string;
  stale: number;
  active: number;
  auditEventId: string;
  tagsJson: string;
  createdAt: string;
  updatedAt: string;
}

function clampConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

function hydrate(row: RawMemoryRow): GovernedMemoryRecord {
  return {
    memoryId: row.memoryId,
    tenantId: row.tenantId,
    projectId: row.projectId,
    type: row.type,
    content: JSON.parse(row.contentJson || '{}') as Record<string, unknown>,
    source: row.source,
    confidence: Number(row.confidence ?? 0),
    provenance: row.provenance,
    stale: row.stale === 1,
    active: row.active === 1,
    auditEventId: row.auditEventId,
    tags: JSON.parse(row.tagsJson || '[]') as string[],
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function normalizeText(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value ?? '');
  } catch {
    return String(value ?? '');
  }
}

function tokenize(value: unknown): string[] {
  return [...new Set(
    normalizeText(value)
      .toLowerCase()
      .replace(/[^a-z0-9$.\s-]/g, ' ')
      .split(/\s+/)
      .map((token) => token.trim())
      .filter((token) => token.length >= 3)
      .slice(0, 200)
  )];
}

function boundedLimit(value: unknown, fallback: number, maximum: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(Math.trunc(parsed), maximum)) : fallback;
}

export function extractMemoryEntities(content: Record<string, unknown>): GovernedMemoryEntity[] {
  const text = normalizeText(content);
  const candidates = new Map<string, GovernedMemoryEntity['entityType']>();

  for (const match of text.matchAll(/\$?\b\d+(?:,\d{3})*(?:\.\d+)?\b/g)) {
    candidates.set(match[0], match[0].startsWith('$') ? 'MONEY' : 'UNKNOWN');
  }
  for (const match of text.matchAll(/\b(?:20\d{2}|19\d{2})-\d{2}-\d{2}\b/g)) {
    candidates.set(match[0], 'DATE');
  }
  for (const match of text.matchAll(/\b[A-Z][A-Za-z0-9&.'-]*(?:\s+[A-Z][A-Za-z0-9&.'-]*){0,3}\b/g)) {
    const value = match[0].trim();
    if (value.length >= 3 && !/^(The|This|That|With|When|What|Should)$/i.test(value)) {
      candidates.set(value, /\b(Inc|LLC|Corp|Company|Restaurant|Dashboard)\b/.test(value) ? 'ORG' : 'TOPIC');
    }
  }

  return [...candidates.entries()].slice(0, 25).map(([entityText, entityType]) => ({
    id: '',
    tenantId: '',
    memoryId: '',
    entityText,
    entityType,
    confidence: entityType === 'UNKNOWN' ? 0.45 : 0.7,
    createdAt: '',
    auditEventId: '',
  }));
}

function detectContradictionTerms(a: GovernedMemoryRecord, b: GovernedMemoryRecord): boolean {
  const left = normalizeText(a.content).toLowerCase();
  const right = normalizeText(b.content).toLowerCase();
  return (
    (left.includes('local_only') && right.includes('online_enabled')) ||
    (left.includes('online_enabled') && right.includes('local_only')) ||
    (left.includes('not cad') && right.includes('cad_generated')) ||
    (left.includes('cad_generated') && right.includes('not cad')) ||
    (left.includes('not deployed') && right.includes('deployed')) ||
    (left.includes('deployed') && right.includes('not deployed'))
  );
}

export function recordGovernedMemory(params: {
  tenantId: string;
  userId: string;
  projectId?: string;
  type: GovernedMemoryType;
  content: Record<string, unknown>;
  source: string;
  confidence?: number;
  provenance?: string;
  tags?: string[];
}): GovernedMemoryRecord {
  const tenantId = normalizeTenantId(params.tenantId);
  const now = new Date().toISOString();
  const memoryId = generateId('mem');
  const record: GovernedMemoryRecord = {
    memoryId,
    tenantId,
    projectId: params.projectId || 'default',
    type: params.type,
    content: params.content,
    source: params.source,
    confidence: clampConfidence(params.confidence ?? 0.65),
    provenance: params.provenance || 'LOCAL_GOVERNED_STORAGE',
    stale: false,
    active: true,
    auditEventId: '',
    tags: params.tags || [],
    createdAt: now,
    updatedAt: now,
  };

  const ledger = appendLedger({
    tenantId: record.tenantId,
    userId: params.userId || 'memory-runtime',
    requestPayload: {
      action: 'memory.record',
      memoryId,
      type: record.type,
      source: record.source,
    },
    responsePayload: {
      memoryId,
      provenance: record.provenance,
      confidence: record.confidence,
      tags: record.tags,
    },
    recordType: 'ACTION',
  });
  record.auditEventId = ledger.hash;

  getGovernanceStorage().write('recordGovernedMemory', (db) => {
    db.prepare(`
      INSERT INTO governed_memory
        (memoryId, tenantId, projectId, type, contentJson, source, confidence, provenance,
         stale, active, auditEventId, tagsJson, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.memoryId,
      record.tenantId,
      record.projectId,
      record.type,
      JSON.stringify(record.content),
      record.source,
      record.confidence,
      record.provenance,
      record.stale ? 1 : 0,
      record.active ? 1 : 0,
      record.auditEventId,
      JSON.stringify(record.tags),
      record.createdAt,
      record.updatedAt,
    );

    for (const entity of extractMemoryEntities(record.content)) {
      const id = generateId('ment');
      db.prepare(`
        INSERT INTO governed_memory_entities
          (id, tenantId, memoryId, entityText, entityType, confidence, createdAt, auditEventId)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        record.tenantId,
        record.memoryId,
        entity.entityText,
        entity.entityType,
        entity.confidence,
        now,
        record.auditEventId,
      );
    }
  });

  return record;
}

export function listGovernedMemory(params: {
  tenantId: string;
  type?: GovernedMemoryType;
  projectId?: string;
  limit?: number;
}): GovernedMemoryRecord[] {
  const tenantId = normalizeTenantId(params.tenantId);
  const limit = boundedLimit(params.limit, 50, 200);
  const rows = getGovernanceStorage().read('listGovernedMemory', (db) => {
    if (params.type && params.projectId) {
      return db.prepare(`
        SELECT * FROM governed_memory
        WHERE tenantId = ? AND type = ? AND projectId = ? AND active = 1
        ORDER BY updatedAt DESC LIMIT ?
      `).all(tenantId, params.type, params.projectId, limit) as unknown as RawMemoryRow[];
    }
    if (params.type) {
      return db.prepare(`
        SELECT * FROM governed_memory
        WHERE tenantId = ? AND type = ? AND active = 1
        ORDER BY updatedAt DESC
        LIMIT ?
      `).all(tenantId, params.type, limit) as unknown as RawMemoryRow[];
    }
    if (params.projectId) {
      return db.prepare(`
        SELECT * FROM governed_memory
        WHERE tenantId = ? AND projectId = ? AND active = 1
        ORDER BY updatedAt DESC
        LIMIT ?
      `).all(tenantId, params.projectId, limit) as unknown as RawMemoryRow[];
    }
    return db.prepare(`
      SELECT * FROM governed_memory
      WHERE tenantId = ? AND active = 1
      ORDER BY updatedAt DESC
      LIMIT ?
    `).all(tenantId, limit) as unknown as RawMemoryRow[];
  });

  return rows.map(hydrate);
}

/** Resolve vector candidates against current records without a newest-N cutoff. */
export function getGovernedMemoriesByIds(params: {
  tenantId: string; memoryIds: string[]; projectId?: string;
}): GovernedMemoryRecord[] {
  const tenantId = normalizeTenantId(params.tenantId);
  const ids = [...new Set(params.memoryIds)].slice(0, 500);
  if (!ids.length) return [];
  const placeholders = ids.map(() => '?').join(',');
  return getGovernanceStorage().read('getGovernedMemoriesByIds', db => {
    const rows = db.prepare(`SELECT * FROM governed_memory
      WHERE tenantId = ? AND active = 1 AND memoryId IN (${placeholders})
      ${params.projectId ? 'AND projectId = ?' : ''}`)
      .all(tenantId, ...ids, ...(params.projectId ? [params.projectId] : [])) as unknown as RawMemoryRow[];
    return rows.map(hydrate);
  });
}

export function recordMemoryRelationship(params: {
  tenantId: string;
  userId: string;
  sourceMemoryId: string;
  targetMemoryId: string;
  relationshipType: GovernedMemoryRelationshipType;
  confidence?: number;
  evidence?: Record<string, unknown>;
}): GovernedMemoryRelationship {
  const tenantId = normalizeTenantId(params.tenantId);
  const now = new Date().toISOString();
  const relationship: GovernedMemoryRelationship = {
    id: generateId('mrel'),
    tenantId,
    sourceMemoryId: params.sourceMemoryId,
    targetMemoryId: params.targetMemoryId,
    relationshipType: params.relationshipType,
    confidence: clampConfidence(params.confidence ?? 0.6),
    evidence: params.evidence || {},
    createdAt: now,
    auditEventId: '',
  };

  const ledger = appendLedger({
    tenantId: relationship.tenantId,
    userId: params.userId || 'memory-runtime',
    requestPayload: {
      action: 'memory.relationship.record',
      sourceMemoryId: relationship.sourceMemoryId,
      targetMemoryId: relationship.targetMemoryId,
      relationshipType: relationship.relationshipType,
    },
    responsePayload: {
      relationshipId: relationship.id,
      confidence: relationship.confidence,
    },
    recordType: 'ACTION',
  });
  relationship.auditEventId = ledger.hash;

  getGovernanceStorage().write('recordMemoryRelationship', (db) => {
    db.prepare(`
      INSERT INTO governed_memory_relationships
        (id, tenantId, sourceMemoryId, targetMemoryId, relationshipType, confidence, evidenceJson, createdAt, auditEventId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      relationship.id,
      relationship.tenantId,
      relationship.sourceMemoryId,
      relationship.targetMemoryId,
      relationship.relationshipType,
      relationship.confidence,
      JSON.stringify(relationship.evidence),
      relationship.createdAt,
      relationship.auditEventId,
    );
  });

  return relationship;
}

export function markMemoryStale(params: {
  tenantId: string;
  userId: string;
  memoryId: string;
  reason: string;
}): GovernedMemoryRecord | null {
  const tenantId = normalizeTenantId(params.tenantId);
  const now = new Date().toISOString();
  const ledger = appendLedger({
    tenantId,
    userId: params.userId || 'memory-runtime',
    requestPayload: {
      action: 'memory.mark_stale',
      memoryId: params.memoryId,
      reason: params.reason,
    },
    responsePayload: {
      memoryId: params.memoryId,
      stale: true,
    },
    recordType: 'ACTION',
  });

  getGovernanceStorage().write('markMemoryStale', (db) => {
    db.prepare(`
      UPDATE governed_memory
      SET stale = 1, active = 1, updatedAt = ?, auditEventId = ?
      WHERE tenantId = ? AND memoryId = ?
    `).run(now, ledger.hash, tenantId, params.memoryId);
  });

  return listGovernedMemory({ tenantId, limit: 200 })
    .find((memory) => memory.memoryId === params.memoryId) ?? null;
}

export function retrieveRelevantMemories(params: {
  tenantId: string;
  query: string;
  projectId?: string;
  limit?: number;
}): GovernedMemoryRetrievalResult[] {
  const tenantId = normalizeTenantId(params.tenantId);
  const queryTokens = tokenize(params.query);
  const memories = listGovernedMemory({
    tenantId,
    projectId: params.projectId,
    limit: 200,
  });

  const scored = memories.map((memory) => {
    const memoryTokens = tokenize(memory.content);
    const matchedTerms = queryTokens.filter((token) => memoryTokens.includes(token));
    const ageMs = Date.now() - Date.parse(memory.updatedAt);
    const ageDays = Number.isFinite(ageMs) ? ageMs / 86_400_000 : 0;
    const agePenalty = Math.min(0.35, Math.max(0, ageDays / 365) * 0.2);
    const stalePenalty = memory.stale ? 0.35 : 0;
    const score = Math.max(0, Math.min(1, (matchedTerms.length / Math.max(1, queryTokens.length)) * memory.confidence - agePenalty - stalePenalty));
    const conflicts = memories
      .filter((other) => other.memoryId !== memory.memoryId && detectContradictionTerms(memory, other))
      .map((other) => other.memoryId);

    return {
      memory,
      score,
      matchedTerms,
      staleWarning: memory.stale ? 'Memory is marked stale and cannot silently override newer evidence.' : null,
      conflictWarning: conflicts.length > 0 ? `Potential conflicting memory records: ${conflicts.slice(0, 5).join(', ')}` : null,
      disclosure: 'Memory was retrieved from governed local storage with deterministic lexical ranking. Missing memory was not invented.',
    } satisfies GovernedMemoryRetrievalResult;
  });

  return scored
    .filter((result) => result.score > 0 || result.conflictWarning)
    .sort((a, b) => b.score - a.score)
    .slice(0, boundedLimit(params.limit, 10, 50));
}
