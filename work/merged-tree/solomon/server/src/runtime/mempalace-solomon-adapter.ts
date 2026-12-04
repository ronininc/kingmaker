import {
  listGovernedMemory,
  markMemoryStale,
  recordGovernedMemory,
  recordMemoryRelationship,
  retrieveRelevantMemories,
  type GovernedMemoryRecord,
} from '../storage/memory.js';
import type { KnowledgeEmbeddingProvider, KnowledgeEngineId } from './sovereign-knowledge-base.js';
import { MEMORY_PALACE_DRAWERS } from './memory-palace-membrane.js';

export const MEMPALACE_SOLOMON_ADAPTER_VERSION = 'solomon-mempalace-v1' as const;

export interface PalaceAddress {
  /** MemPalace wing -> Solomon tenant. Never caller-overridable. */
  wing: string;
  /** MemPalace room -> project, person twin, or bounded working domain. */
  room: string;
  /** MemPalace drawer -> one installed specialist engine diary. */
  drawer: KnowledgeEngineId;
}

export interface PalaceEntry {
  memoryId: string;
  address: PalaceAddress;
  verbatim: string;
  evidenceReceiptIds: string[];
  validFrom: string;
  validUntil: string | null;
  stale: boolean;
  auditEventId: string;
  vectorIndex: 'INDEXED' | 'DEFERRED';
  vectorSourceId: string | null;
}

function boundedText(value: unknown, name: string, maximum: number): string {
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`MEMPALACE_${name}_REQUIRED`);
  if (Buffer.byteLength(text, 'utf8') > maximum) throw new Error(`MEMPALACE_${name}_TOO_LARGE`);
  return text;
}

function engine(value: string): KnowledgeEngineId {
  if (!(MEMORY_PALACE_DRAWERS as readonly string[]).includes(value)) throw new Error('MEMPALACE_DRAWER_NOT_INSTALLED');
  return value as KnowledgeEngineId;
}

function uniqueReceipts(values: string[]): string[] {
  return [...new Set(values.map((value) => String(value).trim()).filter(Boolean))].slice(0, 64);
}

function content(memory: GovernedMemoryRecord): Record<string, unknown> {
  return memory.content && typeof memory.content === 'object' ? memory.content : {};
}

function toEntry(memory: GovernedMemoryRecord, vectorIndex: PalaceEntry['vectorIndex'] = 'DEFERRED', vectorSourceId: string | null = null): PalaceEntry {
  const value = content(memory);
  return {
    memoryId: memory.memoryId,
    address: {
      wing: memory.tenantId,
      room: memory.projectId,
      drawer: engine(String(value.drawer ?? 'conductor')),
    },
    verbatim: String(value.verbatim ?? ''),
    evidenceReceiptIds: Array.isArray(value.evidenceReceiptIds) ? uniqueReceipts(value.evidenceReceiptIds.map(String)) : [],
    validFrom: String(value.validFrom ?? memory.createdAt),
    validUntil: value.validUntil ? String(value.validUntil) : null,
    stale: memory.stale,
    auditEventId: memory.auditEventId,
    vectorIndex,
    vectorSourceId,
  };
}

/**
 * Adopt MemPalace's wing/room/drawer and verbatim-memory mechanics without
 * adopting its Chroma backend or creating another authority plane. SQLite is
 * canonical; LanceDB is a rebuildable tenant/engine-scoped retrieval index.
 */
export async function rememberInPalace(input: {
  tenantId: string;
  userId: string;
  room: string;
  drawer: KnowledgeEngineId;
  verbatim: string;
  evidenceReceiptIds: string[];
  validFrom?: string;
  validUntil?: string | null;
  supersedesMemoryId?: string;
  embeddingProvider?: KnowledgeEmbeddingProvider;
}): Promise<PalaceEntry> {
  const tenantId = boundedText(input.tenantId, 'TENANT', 256);
  const room = boundedText(input.room, 'ROOM', 512);
  const drawer = engine(input.drawer);
  const verbatim = boundedText(input.verbatim, 'VERBATIM', 32_000);
  const receipts = uniqueReceipts(input.evidenceReceiptIds);
  if (!receipts.length) throw new Error('MEMPALACE_EVIDENCE_RECEIPT_REQUIRED');
  const validFrom = input.validFrom ?? new Date().toISOString();
  // Resolve + validate the superseded memory BEFORE durably recording the replacement: an invalid
  // supersedesMemoryId (missing, another room, or outside the 200-row window) must fail closed WITHOUT
  // leaving an orphaned replacement recorded with no relationship and the prior entry un-marked stale.
  const prior = input.supersedesMemoryId
    ? listGovernedMemory({ tenantId, projectId: room, limit: 200 }).find((entry) => entry.memoryId === input.supersedesMemoryId)
    : undefined;
  if (input.supersedesMemoryId && !prior) throw new Error('MEMPALACE_SUPERSEDED_MEMORY_NOT_FOUND_IN_ROOM');
  const memory = recordGovernedMemory({
    tenantId,
    userId: input.userId,
    projectId: room,
    type: 'project_memory',
    source: 'MEMPALACE_SOLOMON_ADAPTER',
    provenance: `EVIDENCE_RECEIPTS:${receipts.join(',')}`,
    confidence: 0.82,
    tags: ['mempalace', `drawer:${drawer}`, ...receipts.map((id) => `receipt:${id}`)],
    content: {
      schemaVersion: MEMPALACE_SOLOMON_ADAPTER_VERSION,
      wing: tenantId,
      room,
      drawer,
      verbatim,
      evidenceReceiptIds: receipts,
      validFrom,
      validUntil: input.validUntil ?? null,
    },
  });

  if (prior) {
    recordMemoryRelationship({
      tenantId,
      userId: input.userId,
      sourceMemoryId: memory.memoryId,
      targetMemoryId: prior.memoryId,
      relationshipType: 'REFINES',
      confidence: 1,
      evidence: { receiptIds: receipts, temporal: 'SUPERSEDES' },
    });
    markMemoryStale({ tenantId, userId: input.userId, memoryId: prior.memoryId, reason: `Superseded by ${memory.memoryId}` });
  }

  try {
    const { persistEngineKnowledgeContext } = await import('./sovereign-knowledge-base.js');
    const indexed = await persistEngineKnowledgeContext({
      tenantId,
      engineId: drawer,
      title: `Memory palace · ${room} · ${drawer}`,
      question: `Recall governed memory ${memory.memoryId} for ${room}`,
      compiledQuery: `${room} ${drawer} ${verbatim}`.slice(0, 4_000),
      keywords: ['mempalace', room, drawer, ...receipts],
      answer: [`Memory ID: ${memory.memoryId}`, `Valid from: ${validFrom}`, `Evidence receipts: ${receipts.join(', ')}`, '', verbatim].join('\n'),
      sources: receipts.map((receiptId) => ({ title: `Evidence receipt ${receiptId}`, url: `solomon://evidence/${encodeURIComponent(receiptId)}` })),
      embeddingProvider: input.embeddingProvider,
    });
    return toEntry(memory, 'INDEXED', indexed.receipt.sourceId);
  } catch {
    // The exact SQLite record remains canonical and auditable. A secondary
    // index outage is surfaced, never relabelled as a lost or indexed memory.
    return toEntry(memory, 'DEFERRED');
  }
}

/**
 * Extract one ACCEPTED evidence source (a verified passage, not the Q&A pair) into the palace as its
 * OWN retrievable knowledge — so a future turn recalls "site X states '<passage>' [ACCEPTED · HIGH ·
 * CURRENT]", not "operator asked X, Solomon said Y". This is how Solomon gets faster the more it has
 * verified: internet truth folded into local governed memory. Only ACCEPTED sources should reach here.
 * A STALE source is given a short validUntil so recall auto-expires (verify-once / monthly re-arm).
 */
export async function rememberAcceptedSourceInPalace(input: {
  tenantId: string;
  userId: string;
  room: string;
  drawer: KnowledgeEngineId;
  source: {
    url?: string;
    title?: string;
    publisher?: string;
    relevantPassage: string;
    authorityStatus?: string;
    freshnessStatus?: string;
    sourceHash?: string;
    proofId?: string;
  };
  validUntil?: string | null;
}): Promise<PalaceEntry> {
  const s = input.source;
  const passage = String(s.relevantPassage ?? '').trim();
  if (!passage) throw new Error('MEMPALACE_ACCEPTED_SOURCE_PASSAGE_REQUIRED');
  const receipts = [s.proofId, s.sourceHash].map((v) => String(v ?? '').trim()).filter(Boolean);
  if (!receipts.length) throw new Error('MEMPALACE_ACCEPTED_SOURCE_RECEIPT_REQUIRED');
  const host = (() => { try { return s.url ? new URL(s.url).hostname.replace(/^www\./, '') : ''; } catch { return ''; } })();
  const label = String(s.publisher || s.title || host || 'source').trim();
  const verdict = [s.authorityStatus, s.freshnessStatus].map((v) => String(v ?? '').trim().toUpperCase()).filter(Boolean).join(' · ') || 'ACCEPTED';
  const verbatim = [
    `SOURCE ${label}${s.url ? ` (${s.url})` : ''} [ACCEPTED · ${verdict}]`,
    passage.slice(0, 4_000),
  ].join('\n');
  const validUntil = input.validUntil !== undefined
    ? input.validUntil
    : (String(s.freshnessStatus ?? '').toUpperCase().includes('STALE') ? new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString() : null);
  return rememberInPalace({
    tenantId: input.tenantId,
    userId: input.userId,
    room: input.room,
    drawer: input.drawer,
    verbatim,
    evidenceReceiptIds: receipts,
    validUntil,
  });
}

export async function recallFromPalace(input: {
  tenantId: string;
  room: string;
  drawer: KnowledgeEngineId;
  query: string;
  limit?: number;
  embeddingProvider?: KnowledgeEmbeddingProvider;
  semantic?: boolean;
}): Promise<{ entries: PalaceEntry[]; semanticSourceIds: string[]; disclosure: string }> {
  const tenantId = boundedText(input.tenantId, 'TENANT', 256);
  const room = boundedText(input.room, 'ROOM', 512);
  const drawer = engine(input.drawer);
  const query = boundedText(input.query, 'QUERY', 4_000);
  const limit = Math.max(1, Math.min(20, Math.trunc(input.limit ?? 6)));
  const lexical = retrieveRelevantMemories({ tenantId, projectId: room, query, limit: 50 })
    .filter(({ memory }) => memory.source === 'MEMPALACE_SOLOMON_ADAPTER' && content(memory).drawer === drawer)
    // A superseded or invalidated entry is history, not current truth — it must not be recalled.
    // (retrieveRelevantMemories only down-ranks stale rows; supersede/invalidate would otherwise be cosmetic.)
    .filter(({ memory }) => !memory.stale)
    .filter(({ memory }) => {
      const until = content(memory).validUntil;
      return !until || Date.parse(String(until)) >= Date.now();
    })
    .slice(0, limit)
    // Do NOT claim INDEXED here. This is a LEXICAL recall from canonical SQLite; it does not verify the
    // LanceDB vector index, and a memory whose indexing was DEFERRED at write time must not be relabelled
    // INDEXED on recall. toEntry defaults to DEFERRED (honest "not confirmed indexed by this path"); the
    // vector-indexed sources are reported separately as semanticSourceIds below.
    .map(({ memory }) => toEntry(memory));
  let semanticSourceIds: string[] = [];
  try {
    if(input.semantic===false) throw new Error('SEMANTIC_RECALL_BYPASSED');
    const { searchKnowledge } = await import('./sovereign-knowledge-base.js');
    semanticSourceIds = (await searchKnowledge({ tenantId, engineId: drawer, query, limit, embeddingProvider: input.embeddingProvider }))
      .map((row) => row.source_id);
  } catch { /* deterministic lexical recall remains available and disclosed */ }
  return {
    entries: lexical,
    semanticSourceIds: [...new Set(semanticSourceIds)],
    disclosure: 'Exact text came from governed tenant/project SQLite memory. LanceDB supplied only a rebuildable engine-scoped retrieval signal; ChromaDB and autonomous action authority were not used.',
  };
}

export function invalidatePalaceEntry(input: { tenantId: string; room: string; memoryId: string; userId: string; reason: string }): PalaceEntry {
  const tenantId = boundedText(input.tenantId, 'TENANT', 256);
  const room = boundedText(input.room, 'ROOM', 512);
  const existing = listGovernedMemory({ tenantId, projectId: room, limit: 200 }).find((memory) => memory.memoryId === input.memoryId && memory.source === 'MEMPALACE_SOLOMON_ADAPTER');
  if (!existing) throw new Error('MEMPALACE_MEMORY_NOT_FOUND_IN_ROOM');
  const stale = markMemoryStale({ tenantId, userId: input.userId, memoryId: input.memoryId, reason: boundedText(input.reason, 'INVALIDATION_REASON', 1_000) });
  if (!stale) throw new Error('MEMPALACE_INVALIDATION_FAILED');
  return toEntry(stale, 'DEFERRED');
}
