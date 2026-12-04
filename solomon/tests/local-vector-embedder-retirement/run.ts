#!/usr/bin/env tsx
/**
 * PROOF: local-vector-engine.ts no longer DEFAULTS to the 'nomic-embed-text' Ollama model once the
 * shared static (model2vec) embedder the knowledge base already loads has weights provisioned — so a
 * second neural embedder no longer competes with the pinned chat model for the single Ollama slot —
 * while staying dimension-safe: a legacy row from a DIFFERENT embedder is never silently
 * cross-compared, even when it happens to carry a same-length vector. A caller's explicit
 * `embeddingModel` override still goes straight to Ollama, unchanged. semantic-memory-recall.ts and
 * convergence-readiness.ts (downstream consumers with zero embedding logic of their own) still return
 * correct hits under the new default.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/local-vector-embedder-retirement/run.ts
 */
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

interface TestResult { name: string; ok: boolean; detail: string; }
const results: TestResult[] = [];
function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) throw new Error(`${name}: ${detail}`);
}

// A REAL (tiny, synthetic) model2vec safetensors + tokenizer pair — not a mocked function. Same
// binary layout static-embedding.ts's own proof (tests/static-embedding/run.ts) constructs: an
// 8-byte LE header length, JSON header, then raw F32 tensor bytes.
function buildStaticModelFixture(dir: string, entries: Array<{ token: string; vector: number[] }>): void {
  mkdirSync(dir, { recursive: true });
  const dim = entries[0]!.vector.length;
  const matrix = new Float32Array(entries.length * dim);
  entries.forEach((entry, i) => entry.vector.forEach((v, d) => { matrix[i * dim + d] = v; }));
  const payload = Buffer.from(matrix.buffer, matrix.byteOffset, matrix.byteLength);
  const header = Buffer.from(JSON.stringify({ embeddings: { dtype: 'F32', shape: [entries.length, dim], data_offsets: [0, payload.length] } }), 'utf8');
  const lenBuf = Buffer.alloc(8);
  lenBuf.writeBigUInt64LE(BigInt(header.length));
  writeFileSync(join(dir, 'model.safetensors'), Buffer.concat([lenBuf, header, payload]));
  const vocab: Record<string, number> = {};
  entries.forEach((entry, i) => { vocab[entry.token] = i; });
  writeFileSync(join(dir, 'tokenizer.json'), JSON.stringify({ model: { vocab } }));
}

function startEmbeddingStub(response: (prompt: string) => number[] | null): Promise<{ endpoint: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt?: string };
      const embedding = response((body.prompt || '').trim());
      res.writeHead(embedding ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(embedding ? { embedding } : { error: 'no fixture for prompt' }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({ endpoint: `http://127.0.0.1:${port}`, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}

async function main(): Promise<void> {
  const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-local-vector-embedder-retirement-'));
  mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
  process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
  process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
  process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
  process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
  process.env.NODE_ENV = 'test';

  // A REAL static model, 4-dim, 5 tokens: cat/kitten cluster one direction, revenue/shift another.
  const staticDir = join(runtimeRoot, 'static-embedding');
  buildStaticModelFixture(staticDir, [
    { token: 'cat', vector: [1, 0, 0, 0] },
    { token: 'kitten', vector: [0.9, 0.1, 0, 0] },
    { token: 'revenue', vector: [0, 0, 1, 0] },
    { token: 'shift', vector: [0, 0, 0.1, 0.99] },
    { token: '[UNK]', vector: [0, 0, 0, 0] },
  ]);
  process.env.SOLOMON_STATIC_EMBEDDING_DIR = staticDir;

  // No Ollama stub bound yet — proves the default path never dials out to Ollama at all.
  process.env.SOLOMON_OLLAMA_ENDPOINT = 'http://127.0.0.1:1'; // deliberately unreachable

  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { indexTextLocally, retrieveLocalVectorContext, getVectorReadiness } = await import('../../server/src/runtime/local-vector-engine.js');
  const { resolveSharedStaticModel, __resetSharedStaticModel } = await import('../../server/src/runtime/sovereign-knowledge-base.js');

  initDb();
  __resetSharedStaticModel();
  const staticModel = resolveSharedStaticModel();
  check('the shared static embedder resolves real weights from the fixture', staticModel !== null && staticModel.dim === 4, `dim=${staticModel?.dim}`);

  const tenantId = `tenant_embedder_retirement_${Date.now()}`;
  createTenant(tenantId, 'Embedder retirement tenant');

  // --- 1) The default no longer requests nomic-embed-text; it routes through the shared static embedder ---
  const targetDocs = await indexTextLocally({
    tenantId, userId: 'retirement-test', sourceType: 'memory', sourceId: 'doc-cat',
    text: 'The cat and kitten prefer warm windowsills.', allowOllamaEmbedding: true,
  });
  const decoyDocs = await indexTextLocally({
    tenantId, userId: 'retirement-test', sourceType: 'memory', sourceId: 'doc-revenue',
    text: 'Quarterly revenue and shift projections exceeded plan.', allowOllamaEmbedding: true,
  });
  check(
    'indexing with the default embedder produces LOCAL_STATIC, never LOCAL_OLLAMA / nomic-embed-text',
    targetDocs.every((r) => r.embeddingProvider === 'LOCAL_STATIC' && r.embeddingModel === 'static-embedding-4d'),
    `providers=${targetDocs.map((r) => `${r.embeddingProvider}:${r.embeddingModel}`).join(',')}`,
  );
  check(
    'the unreachable Ollama stand-in was never dialed (no fallback to lexical from a failed Ollama call)',
    targetDocs.every((r) => r.embedding && r.embedding.length === 4),
    `dims=${targetDocs.map((r) => r.embedding?.length).join(',')}`,
  );

  const semanticHits = await retrieveLocalVectorContext({ tenantId, query: 'kitten', sourceType: 'memory', limit: 10 });
  check(
    'cosine ranking over the static embedder surfaces the cat/kitten doc, not the revenue/shift doc',
    semanticHits[0]?.record.sourceId === 'doc-cat' && semanticHits[0]?.retrievalMode === 'LOCAL_EMBEDDING',
    `top=${semanticHits[0]?.record.sourceId} mode=${semanticHits[0]?.retrievalMode} score=${semanticHits[0]?.score}`,
  );
  check(
    'the decoy (orthogonal direction) is excluded by the similarity floor',
    !semanticHits.some((h) => h.record.sourceId === 'doc-revenue' && h.retrievalMode === 'LOCAL_EMBEDDING'),
    `hits=${semanticHits.map((h) => `${h.record.sourceId}:${h.retrievalMode}`).join(',')}`,
  );

  // --- 2) Dimension/embedder-identity safety: a legacy row from a DIFFERENT embedder, even with a
  //     SAME-LENGTH vector pointing in the exact same direction as the live query, is never silently
  //     cross-compared — the embeddingModel tag guard catches what a length check alone would miss. ---
  const now = new Date().toISOString();
  getGovernanceStorage().transaction('insertLegacyNomicRow', (db) => {
    db.prepare(`
      INSERT INTO local_vector_index
        (id, tenantId, sourceType, sourceId, chunkText, lexicalTokensJson, embeddingJson, embeddingProvider, embeddingModel, createdAt, updatedAt, auditEventId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      'legacy-nomic-row', tenantId, 'memory', 'doc-legacy-nomic',
      'legacy kitten note indexed before the embedder switch',
      JSON.stringify(['legacy', 'kitten', 'note', 'indexed', 'before', 'the', 'embedder', 'switch']),
      JSON.stringify([0.9, 0.1, 0, 0]), // identical direction to the live "kitten" query vector
      'LOCAL_OLLAMA', 'nomic-embed-text', now, now, 'fake-audit-hash',
    );
  });
  const afterLegacyRow = await retrieveLocalVectorContext({ tenantId, query: 'kitten', sourceType: 'memory', limit: 10 });
  const legacyHit = afterLegacyRow.find((h) => h.record.sourceId === 'doc-legacy-nomic');
  check(
    'the legacy nomic-tagged row (same-length, same-direction vector) is NEVER cosine-compared against the static query',
    legacyHit !== undefined && legacyHit.retrievalMode === 'LEXICAL_FALLBACK_ONLY' && legacyHit.fallbackReason === 'EMBEDDING_NOT_COMPARABLE',
    `mode=${legacyHit?.retrievalMode} reason=${legacyHit?.fallbackReason}`,
  );
  check(
    'the real static-embedded doc still ranks above the excluded legacy row',
    afterLegacyRow[0]?.record.sourceId === 'doc-cat' && afterLegacyRow[0]?.retrievalMode === 'LOCAL_EMBEDDING',
    `top=${afterLegacyRow[0]?.record.sourceId}`,
  );

  // --- 3) getVectorReadiness reports VECTOR_READY for LOCAL_STATIC rows, not just LOCAL_OLLAMA ---
  const readiness = getVectorReadiness();
  check('vector readiness reports VECTOR_READY for a static-only index', readiness.state === 'VECTOR_READY', `state=${readiness.state} detail=${readiness.detail}`);

  // --- 4) An explicit embeddingModel override still goes straight to Ollama, unchanged ---
  const stub = await startEmbeddingStub((prompt) => (prompt.includes('override probe') ? [5, 5, 5] : null));
  const savedEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
  process.env.SOLOMON_OLLAMA_ENDPOINT = stub.endpoint;
  const overrideDocs = await indexTextLocally({
    tenantId, userId: 'retirement-test', sourceType: 'session', sourceId: 'doc-override',
    text: 'override probe text', allowOllamaEmbedding: true, embeddingModel: 'some-explicit-model',
  });
  await stub.close();
  process.env.SOLOMON_OLLAMA_ENDPOINT = savedEndpoint;
  check(
    'an explicit embeddingModel override bypasses the static default and goes straight to Ollama',
    overrideDocs.every((r) => r.embeddingProvider === 'LOCAL_OLLAMA' && r.embeddingModel === 'some-explicit-model' && r.embedding?.length === 3),
    `providers=${overrideDocs.map((r) => `${r.embeddingProvider}:${r.embeddingModel}:${r.embedding?.length}`).join(',')}`,
  );

  // --- 5) Downstream consumers (zero embedding logic of their own) still return correct hits ---
  const { recordGovernedMemory } = await import('../../server/src/storage/memory.js');
  const { indexMemoryForSemanticRecall, retrieveRelevantMemoriesSemantic } = await import('../../server/src/runtime/semantic-memory-recall.js');
  const { buildConvergenceReadinessReport } = await import('../../server/src/runtime/convergence-readiness.js');

  const memory = recordGovernedMemory({
    tenantId, userId: 'retirement-test', type: 'user_memory', source: 'pet_notes',
    content: { note: 'Our kitten curls up on the cat bed every afternoon.' },
  });
  await indexMemoryForSemanticRecall(memory, 'retirement-test');
  const memoryHits = await retrieveRelevantMemoriesSemantic({ tenantId, query: 'kitten', limit: 10 });
  check(
    'semantic-memory-recall.ts still returns the correct hit under the new default embedder',
    memoryHits[0]?.memory.memoryId === memory.memoryId && memoryHits[0]?.retrievalMode === 'LOCAL_EMBEDDING',
    `top=${memoryHits[0]?.memory.memoryId} mode=${memoryHits[0]?.retrievalMode}`,
  );

  const convergence = await buildConvergenceReadinessReport(tenantId);
  check(
    'convergence-readiness.ts still reports vector readiness correctly under the new default embedder',
    convergence.proof.vector.state === 'VECTOR_READY',
    `state=${convergence.proof.vector.state}`,
  );

  console.log(`\nlocal-vector-embedder-retirement PASS ${results.length}/${results.length}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
