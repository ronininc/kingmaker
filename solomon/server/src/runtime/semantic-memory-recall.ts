/**
 * Wires the existing local vector engine (local-vector-engine.ts) into governed
 * memory recall. Lexical term-overlap retrieval (retrieveRelevantMemories in
 * storage/memory.ts) stays intact and is used both as a fallback and as the
 * source of stale/conflict disclosures; this module adds a cosine-ranked
 * semantic pass on top of it and merges the two into one result set, with
 * semantic hits ranked first (a cosine score and a term-overlap ratio are
 * different scales and are never sorted against each other).
 */
import {
  indexTextLocally,
  retrieveLocalVectorContext,
} from './local-vector-engine.js';
import {
  getGovernedMemoriesByIds,
  retrieveRelevantMemories,
  type GovernedMemoryRecord,
  type GovernedMemoryRetrievalResult,
} from '../storage/memory.js';
import { normalizeTenantId } from './tenant-context.js';
import { logger } from '../utils/logging.js';

export type MemoryRetrievalMode = 'LOCAL_EMBEDDING' | 'LEXICAL_TERM_OVERLAP';

export interface SemanticMemoryRetrievalResult extends GovernedMemoryRetrievalResult {
  retrievalMode: MemoryRetrievalMode;
}

function textForMemoryContent(memory: Pick<GovernedMemoryRecord, 'source' | 'type' | 'content' | 'tags'>): string {
  return [
    memory.source,
    memory.type,
    JSON.stringify(memory.content ?? {}),
    (memory.tags ?? []).join(' '),
  ].filter(Boolean).join('\n');
}

function boundedLimit(value: unknown, fallback: number, maximum: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(1, Math.min(Math.trunc(parsed), maximum)) : fallback;
}

/**
 * Indexes a governed memory record into the local vector engine so it becomes
 * reachable by semantic (cosine) recall. Best-effort: the memory record itself
 * is already durably persisted by the time this is called, so an embedding or
 * storage hiccup here must not fail the caller — it degrades to the existing
 * lexical fallback, which local-vector-engine.ts already provides per-record.
 */
export async function indexMemoryForSemanticRecall(
  memory: GovernedMemoryRecord,
  userId?: string,
): Promise<void> {
  try {
    await indexTextLocally({
      tenantId: memory.tenantId,
      userId: userId || 'memory-runtime',
      sourceType: 'memory',
      sourceId: memory.memoryId,
      text: textForMemoryContent(memory),
      allowOllamaEmbedding: true,
    });
  } catch (error) {
    logger.warn('memory', 'Semantic indexing failed for governed memory; lexical recall remains available', {
      memoryId: memory.memoryId,
      tenantId: memory.tenantId,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * Semantic-first memory recall. Runs the existing lexical retrieval
 * (unchanged) alongside a cosine-ranked pass over the same tenant's indexed
 * memory vectors, then merges by memoryId: semantic hits are listed first (as
 * a block, per local-vector-engine.ts's own no-cross-scale-sort rule), any
 * remaining lexical hits follow. If the vector engine is unavailable for any
 * reason, this degrades to exactly the lexical result set.
 */
export async function retrieveRelevantMemoriesSemantic(params: {
  tenantId: string;
  query: string;
  projectId?: string;
  limit?: number;
}): Promise<SemanticMemoryRetrievalResult[]> {
  const tenantId = normalizeTenantId(params.tenantId);
  const limit = boundedLimit(params.limit, 10, 50);

  const lexical = retrieveRelevantMemories({
    tenantId,
    query: params.query,
    projectId: params.projectId,
    limit: 50,
  });
  const lexicalById = new Map(lexical.map((result) => [result.memory.memoryId, result]));

  let semanticHits: Awaited<ReturnType<typeof retrieveLocalVectorContext>> = [];
  try {
    semanticHits = await retrieveLocalVectorContext({
      tenantId,
      query: params.query,
      sourceType: 'memory',
      limit: 50,
    });
  } catch (error) {
    logger.warn('memory', 'Semantic memory retrieval failed; falling back to lexical recall only', {
      tenantId,
      error: error instanceof Error ? error.message : String(error),
    });
  }

  // Vector records outlive individual memory reads (they are not deleted with a
  // stale-mark), so a semantic hit's sourceId is resolved back against the current
  // memory set rather than trusted directly.
  const candidateMemories = getGovernedMemoriesByIds({ tenantId, projectId: params.projectId, memoryIds: semanticHits.map(hit => hit.record.sourceId) });
  const memoryById = new Map(candidateMemories.map((memory) => [memory.memoryId, memory]));

  const merged: SemanticMemoryRetrievalResult[] = [];
  const seen = new Set<string>();

  for (const hit of semanticHits) {
    if (hit.retrievalMode !== 'LOCAL_EMBEDDING') continue;
    const memory = memoryById.get(hit.record.sourceId);
    if (!memory || seen.has(memory.memoryId)) continue;
    seen.add(memory.memoryId);
    const lexicalMatch = lexicalById.get(memory.memoryId);
    merged.push({
      memory,
      score: hit.score,
      matchedTerms: hit.matchedTerms,
      staleWarning: memory.stale ? 'Memory is marked stale and cannot silently override newer evidence.' : null,
      conflictWarning: lexicalMatch?.conflictWarning ?? null,
      disclosure: hit.disclosure,
      retrievalMode: 'LOCAL_EMBEDDING',
    });
  }

  for (const result of lexical) {
    if (seen.has(result.memory.memoryId)) continue;
    seen.add(result.memory.memoryId);
    merged.push({ ...result, retrievalMode: 'LEXICAL_TERM_OVERLAP' });
  }

  return merged.slice(0, limit);
}
