import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

async function main() {
  const root = mkdtempSync(join(tmpdir(), 'section2-memory-'));
  process.env.SOLOMON_RUNTIME_ROOT = root;
  process.env.SOLOMON_DATA_DIR = join(root, 'data');
  process.env.SOLOMON_SECURE_ROOT = join(root, 'secure');
  process.env.SOLOMON_ENV_PATH = join(root, '.env');
  const { initDb } = await import('../server/src/storage/db.js');
  const { createTenant } = await import('../server/src/storage/tenants.js');
  const { indexTextLocally, retrieveLocalVectorContext } = await import('../server/src/runtime/local-vector-engine.js');
  initDb();
  createTenant('section2', 'Synthetic retrieval proof');
  createTenant('section2-other', 'Isolation decoy');
  const raw = readFileSync(resolve('tests/section2/fixtures/memory.json'), 'utf8');
  const fixture = JSON.parse(raw);
  const embeddingModel = process.env.SOLOMON_PROOF_EMBEDDING_MODEL || 'nomic-embed-text:latest';
  const out = resolve(process.env.SOLOMON_PROOF_OUTPUT || '.test-runtime/section2-20260913/memory.json');
  mkdirSync(resolve(out, '..'), { recursive: true });
  const indexed: any[] = [], results: any[] = [];
  const save = () => writeFileSync(out, JSON.stringify({ embeddingModel, runtimeRoot: root,
    fixtureSha256: createHash('sha256').update(raw).digest('hex'), indexed, results,
    scope: 'Real embeddings and local vector storage on synthetic records. Not a full cockpit, ingestion, deletion, or correction proof.',
    status: results.length === fixture.queries.length && results.every(r => r.pass) && indexed.every(r => r.semantic) ? 'PASS' : 'INCOMPLETE_OR_FAILED',
  }, null, 2));
  for (const doc of fixture.documents) {
    const started = Date.now();
    const records = await indexTextLocally({ tenantId: 'section2', userId: 'proof', sourceType: 'memory', sourceId: doc.id,
      text: doc.text, embeddingModel, allowOllamaEmbedding: true });
    indexed.push({ id: doc.id, semantic: records.length > 0 && records.every(r => r.embeddingProvider === 'LOCAL_OLLAMA' && r.embedding?.length),
      dimensions: records[0]?.embedding?.length, elapsedMs: Date.now() - started });
    save();
  }
  await indexTextLocally({ tenantId: 'section2-other', userId: 'proof', sourceType: 'memory', sourceId: 'foreign',
    text: fixture.documents.map((d: any) => d.text).join(' '), embeddingModel, allowOllamaEmbedding: true });
  for (const query of fixture.queries) {
    const started = Date.now();
    const hits = await retrieveLocalVectorContext({ tenantId: 'section2', query: query.query, embeddingModel, allowOllamaEmbedding: true, limit: 3 });
    const expected = query.expectedSourceIds;
    const top1 = expected.includes(hits[0]?.record.sourceId);
    const top3 = hits.some(r => expected.includes(r.record.sourceId));
    const semantic = hits.length > 0 && hits.every(r => r.retrievalMode === 'LOCAL_EMBEDDING');
    const isolated = hits.every(r => r.record.tenantId === 'section2' && r.record.sourceId !== 'foreign');
    results.push({ id: query.id, pass: top1 && semantic && isolated, top1, top3, semantic, isolated, elapsedMs: Date.now()-started,
      hits: hits.map(r => ({ sourceId: r.record.sourceId, score: r.score, mode: r.retrievalMode })) });
    save(); console.log(`${query.id} ${top1 && semantic && isolated ? 'PASS' : 'FAIL'}`);
  }
  save();
  if (results.some(r => !r.pass) || indexed.some(r => !r.semantic)) process.exitCode = 1;
}
main().catch(error => { console.error(error); process.exitCode = 1; });
