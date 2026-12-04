#!/usr/bin/env tsx
// UNIFIED EMBEDDINGS (8GB round 3a) — proof that the TEXT routing path and the KNOWLEDGE dense
// retrieval path now ride ONE shared small embedder, while FTS5 keyword recall stays intact as the
// recall safety net.
//
// Before this consolidation, knowledge embedded through its own resident stack (nomic-embed-text over
// Ollama) while routing/grounded re-rank used the model2vec static embedder — two neural text embedders
// in RAM. This test drives the SAME static-embedding math both subsystems now share, using an in-memory
// model2vec matrix (so it is hermetic — no 120MB weight download), and proves:
//
//   1. KNOWLEDGE dense retrieval through the shared embedder returns the RIGHT source and DISCRIMINATES
//      between topics (fabrication query -> fabrication doc; evidence query -> evidence doc).
//   2. ROUTING selects the correct route through the SAME shared embedder + matrix.
//   3. FTS5 keyword recall (runtime/knowledge-index.ts) returns the right source independently — the
//      safety net that preserves recall when the dense embedder changes.
//   4. The DEFAULT knowledge embedder resolves to the shared static stack (not nomic/Ollama) once its
//      weights are present — the consolidation is the default, not an opt-in.
//   5. Stored-vector COMPAT: a table persisted at a different dimensionality is not silently broken — the
//      read side fails SAFE (dense -> [] so FTS5 still answers) and the next ingest cleanly re-embeds it.

import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  bootstrapSovereignKnowledgeBase,
  ingestKnowledgeSource,
  searchKnowledge,
  createStaticEmbeddingProvider,
  defaultKnowledgeEmbeddingProvider,
  resolveSharedStaticModel,
  __resetSharedStaticModel,
  type KnowledgeEmbeddingProvider,
} from '../../server/src/runtime/sovereign-knowledge-base.js';
import { buildRoutingTable, routeQuestion, loadStaticModel, type StaticModel } from '../../server/src/intelligence/static-embedding.js';
import { queryKnowledge, closeKnowledgeIndex } from '../../server/src/runtime/knowledge-index.js';

// The full controlled vocabulary shared by docs, queries, and routes. Every content word lives here so
// tokenisation is deterministic; unknown tokens (punctuation) fall to the zero UNK row and contribute nothing.
const VOCAB_WORDS = [
  'fabrication', 'toolpath', 'geometry', 'cnc', 'machining', 'material', 'tolerance', 'manufacturability',
  'evidence', 'provenance', 'claims', 'assumptions', 'citation', 'truth', 'envelope', 'freshness',
];

/** Build a REAL model2vec StaticModel: a [vocab x dim] Float32 matrix (one-hot per word) + vocab + UNK. */
function buildSyntheticSharedModel(words: string[]): StaticModel {
  const vocab = new Map<string, number>([['[UNK]', 0]]);
  words.forEach((w, i) => vocab.set(w, i + 1));
  const dim = words.length;
  const matrix = new Float32Array((words.length + 1) * dim); // row 0 (UNK) stays all zeros
  words.forEach((_, i) => { matrix[(i + 1) * dim + i] = 1; });
  return { matrix, dim, vocab, unkId: 0 };
}

/** Serialise the same model to a safetensors + tokenizer.json dir that loadStaticModel accepts. */
function writeStaticModelDir(dir: string, words: string[]): void {
  mkdirSync(dir, { recursive: true });
  const dim = words.length;
  const rows = words.length + 1;
  const matrix = new Float32Array(rows * dim);
  words.forEach((_, i) => { matrix[(i + 1) * dim + i] = 1; });
  const data = Buffer.from(matrix.buffer, matrix.byteOffset, matrix.byteLength);
  const header = Buffer.from(JSON.stringify({ embeddings: { dtype: 'F32', shape: [rows, dim], data_offsets: [0, data.length] } }), 'utf8');
  const len = Buffer.alloc(8);
  len.writeBigUInt64LE(BigInt(header.length));
  writeFileSync(join(dir, 'model.safetensors'), Buffer.concat([len, header, data]));
  const vocab: Record<string, number> = { '[UNK]': 0 };
  words.forEach((w, i) => { vocab[w] = i + 1; });
  writeFileSync(join(dir, 'tokenizer.json'), JSON.stringify({ model: { vocab } }));
}

const FABRICATION_DOC = 'Fabrication generates toolpath geometry for cnc machining with material tolerance and manufacturability constraints.';
const EVIDENCE_DOC = 'Evidence separates provenance claims from assumptions with citation identifiers and truth envelope freshness.';

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'unified-embeddings-'));
  try {
    // ── The one shared embedder both subsystems will use ───────────────────────────────────────────
    const model = buildSyntheticSharedModel(VOCAB_WORDS);
    const shared: KnowledgeEmbeddingProvider = createStaticEmbeddingProvider({ model });
    assert.equal(shared.model, `static-embedding-${model.dim}d`, 'knowledge provider must be the shared static stack');

    // ── 1. Knowledge dense retrieval through the shared embedder ────────────────────────────────────
    await bootstrapSovereignKnowledgeBase({ SOLOMON_DATA_DIR: join(root, 'runtime') });
    const fabPath = join(root, 'fabrication.md');
    const evPath = join(root, 'evidence.md');
    await writeFile(fabPath, `# Fabrication\n\n${FABRICATION_DOC}\n`);
    await writeFile(evPath, `# Evidence\n\n${EVIDENCE_DOC}\n`);
    const fab = await ingestKnowledgeSource({ tenantId: 'tenant-a', filePath: fabPath, embeddingProvider: shared });
    const ev = await ingestKnowledgeSource({ tenantId: 'tenant-a', filePath: evPath, embeddingProvider: shared });
    assert.equal(fab.chunkCount, 1);
    assert.equal(ev.chunkCount, 1);

    const fabHits = await searchKnowledge({ tenantId: 'tenant-a', query: 'cnc toolpath machining material', embeddingProvider: shared, limit: 2 });
    assert.ok(fabHits.length >= 1, 'shared embedder returned no dense hits');
    assert.equal(fabHits[0].source_id, fab.receipt.sourceId, 'fabrication query must retrieve the fabrication doc first');
    const evHits = await searchKnowledge({ tenantId: 'tenant-a', query: 'provenance citation truth envelope', embeddingProvider: shared, limit: 2 });
    assert.ok(evHits.length >= 1, 'shared embedder returned no dense hits for evidence query');
    assert.equal(evHits[0].source_id, ev.receipt.sourceId, 'evidence query must retrieve the evidence doc first — the embedder discriminates, it does not just return something');

    // Tenant isolation still holds through the shared embedder.
    assert.equal((await searchKnowledge({ tenantId: 'tenant-b', query: 'cnc toolpath', embeddingProvider: shared })).length, 0, 'cross-tenant dense retrieval must stay denied');

    // ── 2. Routing selects correctly through the SAME shared matrix ─────────────────────────────────
    const table = buildRoutingTable([
      { name: 'fabrication', examples: ['fabrication toolpath cnc machining', 'material tolerance manufacturability geometry'] },
      { name: 'evidence', examples: ['evidence provenance citation', 'truth envelope freshness assumptions claims'] },
    ], model);
    assert.equal(routeQuestion('cnc toolpath machining material', table).route, 'fabrication', 'routing must select fabrication through the shared embedder');
    assert.equal(routeQuestion('provenance citation truth envelope', table).route, 'evidence', 'routing must select evidence through the shared embedder');

    // ── 3. FTS5 keyword recall — the safety net, independent of the dense embedder ──────────────────
    const indexDir = join(root, 'index');
    mkdirSync(indexDir, { recursive: true });
    const shardPath = join(indexDir, 'general.db');
    const db = new DatabaseSync(shardPath);
    db.exec("CREATE VIRTUAL TABLE chunks USING fts5(text, title, sourceId UNINDEXED, chunkNo UNINDEXED, refs UNINDEXED, tokenize = 'unicode61 remove_diacritics 2');");
    const insert = db.prepare('INSERT INTO chunks(text, title, sourceId, chunkNo, refs) VALUES (?, ?, ?, ?, ?)');
    insert.run(FABRICATION_DOC, 'Fabrication', fab.receipt.sourceId, 0, '[]');
    insert.run(EVIDENCE_DOC, 'Evidence', ev.receipt.sourceId, 0, '[]');
    db.close();
    const ftsEnv = { ...process.env, SOLOMON_INDEX_DIR: indexDir };
    const kwFab = queryKnowledge({ query: 'cnc toolpath machining', fields: ['general'], env: ftsEnv });
    assert.ok(kwFab.length >= 1 && kwFab[0].sourceId === fab.receipt.sourceId, 'FTS5 keyword recall must find the fabrication doc');
    const kwEv = queryKnowledge({ query: 'provenance citation', fields: ['general'], env: ftsEnv });
    assert.ok(kwEv.length >= 1 && kwEv[0].sourceId === ev.receipt.sourceId, 'FTS5 keyword recall must find the evidence doc');
    closeKnowledgeIndex();

    // ── 4. The DEFAULT knowledge embedder resolves to the shared static stack (not nomic/Ollama) ────
    const weightsDir = join(root, 'weights');
    writeStaticModelDir(weightsDir, VOCAB_WORDS);
    assert.ok(loadStaticModel(weightsDir).ok, 'test-written weights must parse');
    __resetSharedStaticModel();
    const defEnv = { ...process.env, SOLOMON_STATIC_EMBEDDING_DIR: weightsDir };
    assert.ok(resolveSharedStaticModel(defEnv), 'shared static model must load from its weights dir');
    const def = defaultKnowledgeEmbeddingProvider(defEnv);
    assert.match(def.model, /^static-embedding-\d+d$/, 'default knowledge embedder must be the shared static stack, not nomic');

    // ── 5. Stored-vector COMPAT — a legacy (different-dim) table is not silently broken ─────────────
    const legacy: KnowledgeEmbeddingProvider = { model: 'legacy-768', embed: async (texts) => texts.map(() => [0.1, 0.2, 0.3, 0.4, 0.5]) };
    const migPath = join(root, 'migrate.md');
    await writeFile(migPath, `# Migrate\n\n${FABRICATION_DOC}\n`);
    const legacyIngest = await ingestKnowledgeSource({ tenantId: 'tenant-compat', filePath: migPath, embeddingProvider: legacy });
    // Read side fails SAFE: querying the dim-5 table with the shared (dim-16) embedder returns no dense
    // hits instead of throwing — FTS5 keyword recall would still answer.
    assert.equal((await searchKnowledge({ tenantId: 'tenant-compat', query: 'cnc toolpath', embeddingProvider: shared })).length, 0, 'dimension mismatch must fail safe to no dense hits, not throw');
    // Ingest side re-embeds cleanly: the table is migrated to the shared dimensionality.
    const migrated = await ingestKnowledgeSource({ tenantId: 'tenant-compat', filePath: migPath, embeddingProvider: shared });
    assert.equal(migrated.receipt.sourceId, legacyIngest.receipt.sourceId, 'same source, re-embedded');
    const migratedHits = await searchKnowledge({ tenantId: 'tenant-compat', query: 'cnc toolpath machining material', embeddingProvider: shared, limit: 1 });
    assert.ok(migratedHits.length === 1 && migratedHits[0].source_id === migrated.receipt.sourceId, 'after re-embed, dense retrieval works at the shared dimensionality');

    console.log('UNIFIED_EMBEDDINGS PASS · routing + knowledge share one static embedder, FTS5 keeps keyword recall, stored vectors migrate cleanly');
  } finally {
    closeKnowledgeIndex();
    await rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
