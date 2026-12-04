import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Readiness A3: the background vector-learning loop (informational-engine, gated on
// SOLOMON_BACKGROUND_VECTOR_LEARNING) persists via persistEngineKnowledgeContext. This proves the
// learning primitive ACCUMULATES durable source memory when invoked — WITHOUT flipping the production
// flag. Integration-scoped: it opens the real native knowledge stores (LanceDB + DuckDB) under a temp
// SOLOMON_DATA_DIR.
//
// Ingestion REQUIRES a dense embedder: the runtime deliberately fails the ingest (and the memory palace
// marks the entry DEFERRED) when none is available, rather than writing a receipt with no vectors. So:
//   1. HERMETIC: the primitive is always proven through the real shared-static-embedder code path with an
//      in-memory model2vec matrix (createStaticEmbeddingProvider({ model })) — no weights, no network.
//   2. DEFAULT EMBEDDER: the exact production call (no injected provider) is exercised when this machine
//      has one (shared static weights at SOLOMON_STATIC_EMBEDDING_DIR, or a local Ollama that serves the
//      embedding model SOLOMON_EMBEDDING_MODEL, default nomic-embed-text). When
//      it has none, the suite asserts the default path fails closed with no phantom receipt, and exits 2
//      (SKIP) — the production path was not proven here.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const dir = await mkdtemp(join(tmpdir(), 'bg-vec-learn-'));
  process.env.SOLOMON_DATA_DIR = dir;
  let skipReason: string | null = null;
  try {
    const kb: any = await import(join(root, 'server/src/runtime/sovereign-knowledge-base.ts'));
    const { persistEngineKnowledgeContext, engineKnowledgeStatus, createStaticEmbeddingProvider, resolveSharedStaticModel } = kb;

    const statusFor = async (): Promise<any> => (await engineKnowledgeStatus('primary')).find((e: any) => e.engineId === 'evidence') ?? { sourceReceipts: 0, vectorRows: 0 };
    const context = (question: string) => ({
      tenantId: 'primary', engineId: 'evidence',
      title: `Web context: ${question}`,
      question, compiledQuery: question.replace(/^what is /, ''),
      keywords: question.split(' ').slice(-2), answer: 'Paris is the capital of France.',
      sources: [{ url: 'https://example.org/france', title: 'France' }],
    });

    // 1) Hermetic proof through the shared static embedder code path.
    const words = ['[UNK]', 'paris', 'capital', 'france', 'the', 'of', 'is', 'what', 'web', 'context'];
    const dim = 8;
    const matrix = new Float32Array(words.length * dim);
    words.forEach((_, row) => { for (let col = 0; col < dim; col += 1) matrix[row * dim + col] = Math.sin((row + 1) * (col + 1)); });
    const model = { matrix, dim, vocab: new Map(words.map((w, i) => [w, i])), unkId: 0 };
    const hermetic = createStaticEmbeddingProvider({ model });

    const before = await statusFor();
    const result = await persistEngineKnowledgeContext({ ...context('what is the capital of France'), embeddingProvider: hermetic });
    assert.ok(result?.receipt?.sourceId, 'persistEngineKnowledgeContext returns an ingestion result with a receipt');
    const afterHermetic = await statusFor();
    assert.ok(afterHermetic.sourceReceipts > before.sourceReceipts,
      `durable source memory accumulated (evidence receipts ${before.sourceReceipts} -> ${afterHermetic.sourceReceipts})`);
    assert.ok(afterHermetic.vectorRows > before.vectorRows, `vector rows accumulated (${before.vectorRows} -> ${afterHermetic.vectorRows})`);
    console.log(`PASS hermetic — the learning primitive accumulates: evidence source receipts ${before.sourceReceipts} -> ${afterHermetic.sourceReceipts}, vectorRows ${before.vectorRows} -> ${afterHermetic.vectorRows}`);

    // 2) The production call, with the default embedder.
    const ollamaUrl = String(process.env.SOLOMON_OLLAMA_URL ?? 'http://127.0.0.1:11434').replace(/\/$/, '');
    // A reachable Ollama is not enough: the legacy dense lane needs its EMBEDDING model pulled
    // (SOLOMON_EMBEDDING_MODEL, default nomic-embed-text). A chat-only Ollama answers /api/embed 404.
    const embedModel = String(process.env.SOLOMON_EMBEDDING_MODEL ?? 'nomic-embed-text');
    const ollamaModels: string[] = await fetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(1500) })
      .then(async (r) => (r.ok ? ((await r.json()) as { models?: Array<{ name?: string }> }).models ?? [] : []).map((m) => String(m.name ?? '')), () => []);
    const ollamaEmbedder = ollamaModels.some((name) => name === embedModel || name === `${embedModel}:latest` || name.split(':')[0] === embedModel);
    const hasDefaultEmbedder = Boolean(resolveSharedStaticModel()) || ollamaEmbedder;
    const second = context('what is the capital city of France');
    if (hasDefaultEmbedder) {
      const pre = await statusFor();
      await persistEngineKnowledgeContext(second);
      const post = await statusFor();
      assert.ok(post.sourceReceipts > pre.sourceReceipts, `default-embedder path accumulated (${pre.sourceReceipts} -> ${post.sourceReceipts})`);
      console.log(`PASS default embedder — the production call accumulates: receipts ${pre.sourceReceipts} -> ${post.sourceReceipts}, vectorRows ${post.vectorRows}`);
    } else {
      const pre = await statusFor();
      await assert.rejects(persistEngineKnowledgeContext(second), 'with no embedder the ingest fails closed (the caller defers), never a silent success');
      const post = await statusFor();
      assert.equal(post.sourceReceipts, pre.sourceReceipts, 'no phantom receipt is written when the dense lane is unavailable');
      console.log('PASS default embedder absent — the production call fails closed with no phantom receipt');
      skipReason = `no default embedder on this machine (no shared static weights, no Ollama at ${ollamaUrl} serving ${embedModel}${ollamaModels.length ? `; it serves only ${ollamaModels.join(', ')}` : ''}) — the production-embedder path was not proven`;
    }

    if (skipReason) {
      console.log(`\nSKIP background-vector-learning: ${skipReason}`);
    } else {
      console.log('\nALL PASS — SOLOMON_BACKGROUND_VECTOR_LEARNING persists + accumulates when invoked (no production flag flipped)');
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  if (skipReason) process.exitCode = 2;
}
main().catch((e) => { console.error('FAIL', e?.message || e); process.exitCode = 1; });
