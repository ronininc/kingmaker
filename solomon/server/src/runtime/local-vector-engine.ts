import http from 'node:http';
import { appendLedger } from '../storage/ledger.js';
import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { getOllamaEndpoint } from './ollama-local-provider.js';
import { awaitVoiceWindowLoadClearance, gateVoiceWindowLoad, type VoiceWindowLoadLane } from './voice-window-load-gate.js';
import { normalizeTenantId } from './tenant-context.js';
import { resolveSharedStaticModel } from './sovereign-knowledge-base.js';
import { embed as embedStatic } from '../intelligence/static-embedding.js';

export type VectorReadinessState = 'VECTOR_READY' | 'VECTOR_UNAVAILABLE' | 'LEXICAL_FALLBACK_ONLY';
export type VectorSourceType = 'memory' | 'uploaded_file' | 'internet_source' | 'session' | 'codegen' | 'fabrication';
export type VectorRetrievalMode = 'LOCAL_EMBEDDING' | 'LEXICAL_FALLBACK_ONLY';

// Why a result fell back to term overlap. A caller must be able to tell a real cosine
// ranking from a lexical one WITHOUT inspecting the score, because the two are not the
// same measurement and a lexical hit must never be read as a semantic one.
export type VectorLexicalFallbackReason =
  | 'SEMANTIC_RETRIEVAL_DISABLED'
  | 'QUERY_EMBEDDING_UNAVAILABLE'
  | 'RECORD_EMBEDDING_MISSING'
  | 'EMBEDDING_NOT_COMPARABLE';

export interface LocalVectorIndexRecord {
  id: string;
  tenantId: string;
  sourceType: VectorSourceType;
  sourceId: string;
  chunkText: string;
  lexicalTokens: string[];
  embedding: number[] | null;
  embeddingProvider: 'LOCAL_OLLAMA' | 'LOCAL_STATIC' | 'LEXICAL_FALLBACK_ONLY';
  /** Which embedder produced `embedding` (e.g. 'nomic-embed-text', 'static-embedding-256d'); null
   *  for a lexical-only row or a row written before this column existed (treated as the legacy
   *  Ollama default — see resolveEmbedding). Used to refuse a cross-embedder cosine compare even if
   *  two different embedders happened to produce same-length vectors. */
  embeddingModel: string | null;
  createdAt: string;
  updatedAt: string;
  auditEventId: string;
}

export interface LocalVectorRetrievalResult {
  record: LocalVectorIndexRecord;
  // Cosine similarity when retrievalMode is LOCAL_EMBEDDING, term-overlap ratio when it
  // is LEXICAL_FALLBACK_ONLY. Different scales — do not compare across modes.
  score: number;
  matchedTerms: string[];
  retrievalMode: VectorRetrievalMode;
  fallbackReason: VectorLexicalFallbackReason | null;
  disclosure: string;
}

interface RawVectorRow extends Omit<LocalVectorIndexRecord, 'lexicalTokens' | 'embedding'> {
  lexicalTokensJson: string;
  embeddingJson: string | null;
}

function tokens(text: string): string[] {
  return [...new Set(
    text
      .toLowerCase()
      .replace(/[^a-z0-9$.\s-]/g, ' ')
      .split(/\s+/)
      .map((token) => token.trim())
      .filter((token) => token.length >= 3)
      .slice(0, 400)
  )];
}

export function chunkTextForLocalIndex(text: string, maxChars = 1200): string[] {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const chunks: string[] = [];
  for (let i = 0; i < clean.length; i += maxChars) {
    chunks.push(clean.slice(i, i + maxChars));
  }
  return chunks;
}

function hydrate(row: RawVectorRow): LocalVectorIndexRecord {
  return {
    ...row,
    lexicalTokens: JSON.parse(row.lexicalTokensJson || '[]') as string[],
    embedding: row.embeddingJson ? JSON.parse(row.embeddingJson) as number[] : null,
  };
}

// Returns null rather than 0 when the vectors cannot be compared (empty, mismatched
// dimensions, or a zero-norm vector). 0 is a legitimate cosine value — "orthogonal" —
// so it must not double as "could not measure".
export function cosineSimilarity(a: number[], b: number[]): number | null {
  if (a.length === 0 || a.length !== b.length) return null;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return null;
  const similarity = dot / (Math.sqrt(normA) * Math.sqrt(normB));
  return Number.isFinite(similarity) ? similarity : null;
}

async function requestOllamaEmbedding(model: string, prompt: string, timeoutMs = 3500, lane: VoiceWindowLoadLane = 'background'): Promise<number[] | null> {
  // An Ollama embedding model is a model LOAD: while the operator is talking on the 8 GB floor (or under memory
  // pressure) it is deferred so it never evicts the voice model (voice-window-load-gate.ts). Null = the caller's
  // existing "no vector" path (lexical recall), exactly as for an unreachable Ollama.
  if (gateVoiceWindowLoad(model, { lane, caller: 'local-vector-embedding' }).defer) return null;
  const endpoint = new URL('/api/embeddings', getOllamaEndpoint());
  const payload = Buffer.from(JSON.stringify({ model, prompt }));

  return new Promise((resolve) => {
    const req = http.request(
      {
        hostname: endpoint.hostname,
        port: Number(endpoint.port || 80),
        path: endpoint.pathname,
        method: 'POST',
        timeout: timeoutMs,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': payload.length,
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          try {
            const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { embedding?: unknown };
            const embedding = Array.isArray(parsed.embedding)
              ? parsed.embedding.map(Number).filter((value) => Number.isFinite(value))
              : [];
            resolve(embedding.length > 0 ? embedding : null);
          } catch {
            resolve(null);
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('Ollama embedding timeout')));
    req.on('error', () => resolve(null));
    req.write(payload);
    req.end();
  });
}

interface ResolvedEmbedding {
  vector: number[] | null;
  provider: 'LOCAL_OLLAMA' | 'LOCAL_STATIC' | null;
  /** The embedder identity to persist/compare against — set even when `vector` is null so a caller
   *  can still record what was attempted. */
  modelId: string;
}

// The former hardcoded default. Ollama nomic-embed-text is what a caller's explicit `embeddingModel`
// override still resolves through, and the fallback default when no static weights are provisioned —
// unchanged behavior for a deployment that has not run `npm run bootstrap:embeddings`.
const LEGACY_OLLAMA_DEFAULT_MODEL = 'nomic-embed-text';

/**
 * Resolve one text's embedding through the DEFAULT local embedder: the SAME static (model2vec)
 * embedder the knowledge base already loads via `resolveSharedStaticModel` — a shared, already-
 * resident process-level singleton, so routing local-vector-index through it does not load a second,
 * distinct embedder — when its weights are provisioned; otherwise Ollama nomic-embed-text (the prior
 * default, unchanged when static weights are absent, so no second model competes for the pinned
 * Ollama slot until an operator opts in by provisioning the static weights).
 *
 * A caller-supplied `explicitModel` bypasses this resolution entirely and always goes straight to
 * Ollama with that exact model — the pre-existing override contract is unchanged.
 */
async function resolveEmbedding(text: string, explicitModel?: string, timeoutMs = 3500, lane: VoiceWindowLoadLane = 'background'): Promise<ResolvedEmbedding> {
  if (explicitModel) {
    const vector = await requestOllamaEmbedding(explicitModel, text, timeoutMs, lane);
    return { vector, provider: vector ? 'LOCAL_OLLAMA' : null, modelId: explicitModel };
  }
  const staticModel = resolveSharedStaticModel();
  if (staticModel) {
    const modelId = `static-embedding-${staticModel.dim}d`;
    return { vector: Array.from(embedStatic(text, staticModel)), provider: 'LOCAL_STATIC', modelId };
  }
  const vector = await requestOllamaEmbedding(LEGACY_OLLAMA_DEFAULT_MODEL, text, timeoutMs, lane);
  return { vector, provider: vector ? 'LOCAL_OLLAMA' : null, modelId: LEGACY_OLLAMA_DEFAULT_MODEL };
}

export async function indexTextLocally(params: {
  tenantId: string;
  userId: string;
  sourceType: VectorSourceType;
  sourceId: string;
  text: string;
  embeddingModel?: string;
  allowOllamaEmbedding?: boolean;
}): Promise<LocalVectorIndexRecord[]> {
  const tenantId = normalizeTenantId(params.tenantId);
  const now = new Date().toISOString();
  const chunks = chunkTextForLocalIndex(params.text);
  const records: LocalVectorIndexRecord[] = [];
  const ledger = appendLedger({
    tenantId,
    userId: params.userId || 'vector-runtime',
    requestPayload: {
      action: 'vector.index',
      sourceType: params.sourceType,
      sourceId: params.sourceId,
      chunks: chunks.length,
    },
    responsePayload: {
      indexingMode: params.allowOllamaEmbedding ? 'LOCAL_OLLAMA_OR_LEXICAL' : 'LEXICAL_FALLBACK_ONLY',
    },
    recordType: 'ACTION',
  });

  // An Ollama-embedded index is batch work: wait (bounded) for a conversation on the 8 GB floor to pause before
  // the embedding model loads, rather than index this source lexical-only (voice-window-load-gate.ts).
  const ollamaEmbeddingModel = params.embeddingModel || (resolveSharedStaticModel() ? null : LEGACY_OLLAMA_DEFAULT_MODEL);
  if (params.allowOllamaEmbedding && ollamaEmbeddingModel) {
    await awaitVoiceWindowLoadClearance(ollamaEmbeddingModel, { lane: 'batch', caller: 'local-vector-index' });
  }
  for (const chunk of chunks) {
    const resolved = params.allowOllamaEmbedding
      // Ingestion must allow a cold model to load. Interactive recall keeps its
      // shorter deadline; the first documents must not become permanently lexical
      // just because loading took longer than a conversational query budget.
      ? await resolveEmbedding(chunk, params.embeddingModel, 30000, 'batch') // indexing is batch work
      : null;
    const embedding = resolved?.vector ?? null;
    records.push({
      id: generateId('vec'),
      tenantId,
      sourceType: params.sourceType,
      sourceId: params.sourceId,
      chunkText: chunk,
      lexicalTokens: tokens(chunk),
      embedding,
      embeddingProvider: embedding ? (resolved!.provider ?? 'LOCAL_OLLAMA') : 'LEXICAL_FALLBACK_ONLY',
      embeddingModel: embedding ? resolved!.modelId : null,
      createdAt: now,
      updatedAt: now,
      auditEventId: ledger.hash,
    });
  }

  getGovernanceStorage().transaction('indexTextLocally', (db) => {
    // Reindexing replaces this source's chunks atomically, including empty input.
    // Keeping previous chunks makes corrections and shortened documents stale.
    db.prepare('DELETE FROM local_vector_index WHERE tenantId=? AND sourceType=? AND sourceId=?')
      .run(tenantId, params.sourceType, params.sourceId);
    for (const record of records) {
      db.prepare(`
        INSERT INTO local_vector_index
          (id, tenantId, sourceType, sourceId, chunkText, lexicalTokensJson, embeddingJson, embeddingProvider, embeddingModel, createdAt, updatedAt, auditEventId)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        record.id,
        record.tenantId,
        record.sourceType,
        record.sourceId,
        record.chunkText,
        JSON.stringify(record.lexicalTokens),
        record.embedding ? JSON.stringify(record.embedding) : null,
        record.embeddingProvider,
        record.embeddingModel,
        record.createdAt,
        record.updatedAt,
        record.auditEventId,
      );
    }
  });

  return records;
}

// Cosine floor for a semantic hit. nomic-embed-text is not zero-centred — two unrelated
// short texts still land around 0.3-0.45 — so anything below this returns noise dressed
// up as context. The floor is a property of the embedding model, so a caller running a
// different model should pass its own minSimilarity.
const DEFAULT_MIN_SIMILARITY = 0.5;

const SEMANTIC_DISCLOSURE =
  'Ranked by cosine similarity over locally stored embeddings; no cloud vector service was used.';

function lexicalDisclosure(reason: VectorLexicalFallbackReason): string {
  return `Ranked by local lexical term overlap, NOT by embedding similarity (${reason}); this result is not semantic retrieval.`;
}

export async function retrieveLocalVectorContext(params: {
  tenantId: string;
  query: string;
  sourceType?: VectorSourceType;
  limit?: number;
  embeddingModel?: string;
  allowOllamaEmbedding?: boolean;
  minSimilarity?: number;
}): Promise<LocalVectorRetrievalResult[]> {
  const tenantId = normalizeTenantId(params.tenantId);
  const limit = Math.max(1, Math.min(Number(params.limit ?? 10), 50));
  const queryTokens = tokens(params.query);
  const minSimilarity = Number.isFinite(Number(params.minSimilarity))
    ? Number(params.minSimilarity)
    : DEFAULT_MIN_SIMILARITY;
  const rows = getGovernanceStorage().read('retrieveLocalVectorContext', (db) => {
    if (params.sourceType) {
      return db.prepare(`
        SELECT * FROM local_vector_index
        WHERE tenantId = ? AND sourceType = ?
        ORDER BY updatedAt DESC
        LIMIT 500
      `).all(tenantId, params.sourceType) as unknown as RawVectorRow[];
    }
    return db.prepare(`
      SELECT * FROM local_vector_index
      WHERE tenantId = ?
      ORDER BY updatedAt DESC
      LIMIT 500
    `).all(tenantId) as unknown as RawVectorRow[];
  }).map(hydrate);

  // Embedding the query costs a round trip (Ollama) or a few microseconds (static), so only pay for
  // it when at least one candidate actually carries a stored vector to compare against.
  const semanticRequested = params.allowOllamaEmbedding !== false;
  const anyStoredEmbedding = rows.some((record) => (record.embedding?.length ?? 0) > 0);
  const resolvedQuery = semanticRequested && anyStoredEmbedding
    ? await resolveEmbedding(params.query, params.embeddingModel)
    : null;
  const queryEmbedding = resolvedQuery?.vector ?? null;
  const queryEmbeddingModel = resolvedQuery?.modelId ?? null;

  // Why the whole query, not any single record, cannot be served semantically.
  const queryLevelFallback: VectorLexicalFallbackReason | null = !semanticRequested
    ? 'SEMANTIC_RETRIEVAL_DISABLED'
    : !anyStoredEmbedding
      ? 'RECORD_EMBEDDING_MISSING'
      : !queryEmbedding
        ? 'QUERY_EMBEDDING_UNAVAILABLE'
        : null;

  return rows
    .map((record) => {
      const matchedTerms = queryTokens.filter((token) => record.lexicalTokens.includes(token));
      // A stored vector is compared only against a query vector from the SAME embedder. A record
      // written before the embeddingModel column existed (null) is treated as the legacy Ollama
      // default rather than forced into an unreachable "never comparable" state. cosineSimilarity's
      // own length check is a second, independent guard beneath this one.
      const modelMismatch = Boolean(
        queryEmbeddingModel
        && record.embeddingModel
        && record.embeddingModel !== queryEmbeddingModel,
      );
      const similarity = queryEmbedding && record.embedding && !modelMismatch
        ? cosineSimilarity(queryEmbedding, record.embedding)
        : null;
      if (similarity !== null) {
        return {
          record,
          score: similarity,
          matchedTerms,
          retrievalMode: 'LOCAL_EMBEDDING',
          fallbackReason: null,
          disclosure: SEMANTIC_DISCLOSURE,
        } satisfies LocalVectorRetrievalResult;
      }
      const fallbackReason = queryLevelFallback
        ?? (record.embedding ? 'EMBEDDING_NOT_COMPARABLE' : 'RECORD_EMBEDDING_MISSING');
      return {
        record,
        score: queryTokens.length === 0 ? 0 : matchedTerms.length / queryTokens.length,
        matchedTerms,
        retrievalMode: 'LEXICAL_FALLBACK_ONLY',
        fallbackReason,
        disclosure: lexicalDisclosure(fallbackReason),
      } satisfies LocalVectorRetrievalResult;
    })
    .filter((result) => (result.retrievalMode === 'LOCAL_EMBEDDING'
      ? result.score >= minSimilarity
      : result.score > 0))
    // A cosine similarity and a term-overlap ratio are different scales, so they are never
    // sorted against each other: semantic hits rank above fallback hits as a block, and
    // each block is ordered by its own score.
    .sort((a, b) => {
      if (a.retrievalMode !== b.retrievalMode) return a.retrievalMode === 'LOCAL_EMBEDDING' ? -1 : 1;
      return b.score - a.score;
    })
    .slice(0, limit);
}

export function getVectorReadiness(): { state: VectorReadinessState; detail: string } {
  try {
    const row = getGovernanceStorage().read('getVectorReadiness', (db) => db.prepare(`
      SELECT embeddingProvider, COUNT(*) AS count
      FROM local_vector_index
      GROUP BY embeddingProvider
    `).all() as Array<{ embeddingProvider: string; count: number }>);
    const hasLocalEmbeddings = row.some((entry) => (entry.embeddingProvider === 'LOCAL_OLLAMA' || entry.embeddingProvider === 'LOCAL_STATIC') && Number(entry.count) > 0);
    const hasLexical = row.some((entry) => entry.embeddingProvider === 'LEXICAL_FALLBACK_ONLY' && Number(entry.count) > 0);
    if (hasLocalEmbeddings) return { state: 'VECTOR_READY', detail: 'Local embedding records exist in governed vector storage.' };
    if (hasLexical) return { state: 'LEXICAL_FALLBACK_ONLY', detail: 'Lexical fallback index exists; no cloud vector dependency is required.' };
    return { state: 'VECTOR_UNAVAILABLE', detail: 'No local vector records have been indexed yet.' };
  } catch (error) {
    return { state: 'VECTOR_UNAVAILABLE', detail: error instanceof Error ? error.message : String(error) };
  }
}
