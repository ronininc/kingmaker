// Persistence for knowledge/preference memory (compaction doctrine #2 consumer).
// Facts (observed/inferred) and preferences (explicit operator choice) share one
// spine — a keyed, tenant-scoped MemorySpec — and both persist through the same
// isolated per-node SQLite store used by spatial-scene-store.ts, so a read touches
// only the "knowledge-preference" node, never the governance monolith.
import { getNodeRecords, putNodeRecord } from './db.js';

const KNOWLEDGE_NODE = 'knowledge-preference';

export type MemorySpecKind = 'fact' | 'preference';

export interface MemorySpec {
  tenantId: string;
  kind: MemorySpecKind;
  key: string;
  value: unknown;
  confidence: number;
  source: string;
  updatedAt: string;
}

export interface WriteMemorySpecInput {
  tenantId: string;
  key: string;
  value: unknown;
  confidence?: number;
  source?: string;
  updatedAt?: string;
}

function normalizeTenantId(tenantId: string): string {
  const value = String(tenantId ?? '').trim();
  if (!value) throw new Error('FAIL_CLOSED: tenantId is required for knowledge/preference memory.');
  return value;
}

function normalizeKey(key: string): string {
  const value = String(key ?? '').trim();
  if (!value) throw new Error('FAIL_CLOSED: key is required for knowledge/preference memory.');
  return value;
}

function clampConfidence(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return 0.5;
  return Math.max(0, Math.min(1, value));
}

function writeSpec(kind: MemorySpecKind, input: WriteMemorySpecInput, defaultConfidence: number, defaultSource: string): MemorySpec {
  const spec: MemorySpec = {
    tenantId: normalizeTenantId(input.tenantId),
    kind,
    key: normalizeKey(input.key),
    value: input.value,
    confidence: clampConfidence(input.confidence ?? defaultConfidence),
    source: input.source?.trim() || defaultSource,
    updatedAt: input.updatedAt ?? new Date().toISOString(),
  };
  putNodeRecord(KNOWLEDGE_NODE, { tenantId: spec.tenantId, kind: spec.kind, key: spec.key, value: spec });
  return spec;
}

/** Persist an observed/inferred fact. Writing the same key again overwrites the prior fact. */
export function writeFact(input: WriteMemorySpecInput): MemorySpec {
  return writeSpec('fact', input, 0.7, 'observed');
}

/** Persist an explicit operator preference. Writing the same key again overwrites the prior preference. */
export function writePreference(input: WriteMemorySpecInput): MemorySpec {
  return writeSpec('preference', input, 1, 'explicit');
}

export function readFact(tenantId: string, key: string): MemorySpec | null {
  return getNodeRecords<MemorySpec>(KNOWLEDGE_NODE, { tenantId: normalizeTenantId(tenantId), kind: 'fact', key: normalizeKey(key) })[0] ?? null;
}

export function readPreference(tenantId: string, key: string): MemorySpec | null {
  return getNodeRecords<MemorySpec>(KNOWLEDGE_NODE, { tenantId: normalizeTenantId(tenantId), kind: 'preference', key: normalizeKey(key) })[0] ?? null;
}

/** Every spec (fact + preference) recorded for one key, order not significant — mergeSpecs resolves it. */
export function readSpecs(tenantId: string, key: string): MemorySpec[] {
  const id = normalizeTenantId(tenantId);
  const k = normalizeKey(key);
  return [
    ...getNodeRecords<MemorySpec>(KNOWLEDGE_NODE, { tenantId: id, kind: 'fact', key: k }),
    ...getNodeRecords<MemorySpec>(KNOWLEDGE_NODE, { tenantId: id, kind: 'preference', key: k }),
  ];
}

const KIND_RANK: Record<MemorySpecKind, number> = { preference: 1, fact: 0 };

function specValueString(spec: MemorySpec): string {
  try { return JSON.stringify(spec.value); } catch { return String(spec.value); }
}

/**
 * Deterministically resolve specs sharing one key into the single spec that governs it.
 * The result never depends on input order:
 *   1. An explicit preference always outranks an inferred fact.
 *   2. Within the same kind, the most recently updated spec wins.
 *   3. Ties break on higher confidence, then lexicographically on the serialized value.
 */
export function mergeSpecs(specs: MemorySpec[]): MemorySpec {
  if (!specs.length) throw new Error('FAIL_CLOSED: mergeSpecs requires at least one spec.');
  const keys = new Set(specs.map((spec) => spec.key));
  if (keys.size > 1) throw new Error('FAIL_CLOSED: mergeSpecs requires all specs to share one key.');
  return [...specs].sort((a, b) => {
    if (KIND_RANK[b.kind] !== KIND_RANK[a.kind]) return KIND_RANK[b.kind] - KIND_RANK[a.kind];
    if (a.updatedAt !== b.updatedAt) return b.updatedAt.localeCompare(a.updatedAt);
    if (a.confidence !== b.confidence) return b.confidence - a.confidence;
    return specValueString(a).localeCompare(specValueString(b));
  })[0];
}

/** Read every spec for a key and resolve it in one governed call — the read side of the merge spine. */
export function readMergedSpec(tenantId: string, key: string): MemorySpec | null {
  const specs = readSpecs(tenantId, key);
  return specs.length ? mergeSpecs(specs) : null;
}
