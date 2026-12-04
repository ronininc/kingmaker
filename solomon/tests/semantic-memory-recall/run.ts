#!/usr/bin/env tsx
/**
 * Proves the local vector engine (server/src/runtime/local-vector-engine.ts) is
 * actually wired into memory recall via server/src/runtime/semantic-memory-recall.ts,
 * not just built-and-tested-in-isolation (SYSTEM_MAP gap #1).
 *
 * Acceptance:
 *   1. Store memories that are semantically related but lexically different.
 *   2. Issue a query sharing NO tokens with the target memory's content.
 *   3. The existing lexical-only retrieval (storage/memory.ts) must MISS it.
 *   4. The new semantic-first retrieval must SURFACE it, ranked by cosine
 *      similarity, with zero matched lexical terms.
 *   5. When the local embedding endpoint is unavailable, recall must still
 *      degrade to the original lexical term-overlap behavior rather than
 *      returning nothing.
 */
import { mkdirSync, mkdtempSync } from 'node:fs';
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

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-semantic-memory-recall-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';

// Deterministic stand-in for the local Ollama embedding model, served over real
// HTTP (not a stubbed function) so the production request path in
// local-vector-engine.ts is genuinely exercised. Matching is by substring
// rather than exact prompt text because indexMemoryForSemanticRecall chunks
// and whitespace-normalizes the memory's serialized content before embedding.
const TARGET_QUERY = 'domesticated whiskered mammal sleeping habits';
function embeddingForPrompt(prompt: string): number[] | null {
  if (prompt.includes('windowsills')) return [1, 0, 0]; // target memory content
  if (prompt.includes('quarterly revenue')) return [0, 1, 0]; // lexically-unrelated decoy memory
  if (prompt === TARGET_QUERY) return [0.99, 0.08, 0]; // query: near the target, far from the decoy
  return null;
}

function startEmbeddingStub(): Promise<{ endpoint: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt?: string };
      const embedding = embeddingForPrompt((body.prompt || '').trim());
      res.writeHead(embedding ? 200 : 404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(embedding ? { embedding } : { error: 'no fixture for prompt' }));
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        endpoint: `http://127.0.0.1:${port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

async function main(): Promise<void> {
  const stub = await startEmbeddingStub();
  process.env.SOLOMON_OLLAMA_ENDPOINT = stub.endpoint;

  const { initDb, getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { recordGovernedMemory, retrieveRelevantMemories, listGovernedMemory, getGovernedMemoriesByIds } = await import('../../server/src/storage/memory.js');
  const { indexMemoryForSemanticRecall, retrieveRelevantMemoriesSemantic } = await import('../../server/src/runtime/semantic-memory-recall.js');

  initDb();
  const tenantId = `tenant_semantic_recall_${Date.now()}`;
  createTenant(tenantId, 'Semantic memory recall tenant');

  // --- Store memories that are semantically related but lexically different ---
  const targetMemory = recordGovernedMemory({
    tenantId,
    userId: 'semantic-recall-test',
    type: 'user_memory',
    source: 'pet_notes',
    content: { note: 'Feline companions prefer warm windowsills and long afternoon naps.' },
  });
  const decoyMemory = recordGovernedMemory({
    tenantId,
    userId: 'semantic-recall-test',
    type: 'business_memory',
    source: 'finance_notes',
    content: { note: 'Quarterly revenue projections for the widget division exceeded plan.' },
  });

  await indexMemoryForSemanticRecall(targetMemory, 'semantic-recall-test');
  await indexMemoryForSemanticRecall(decoyMemory, 'semantic-recall-test');

  // --- Confirm the query really does share zero lexical tokens with the target ---
  const queryTokens = new Set(TARGET_QUERY.toLowerCase().split(/\s+/));
  const targetTokens = new Set(
    JSON.stringify(targetMemory.content).toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter(Boolean),
  );
  const overlap = [...queryTokens].filter((token) => targetTokens.has(token));
  check(
    'the test query shares no literal tokens with the target memory content',
    overlap.length === 0,
    `overlap=${JSON.stringify(overlap)}`,
  );

  // --- A pure lexical search misses the target memory entirely ---
  const lexicalOnly = retrieveRelevantMemories({ tenantId, query: TARGET_QUERY, limit: 10 });
  check(
    'existing lexical-only retrieval (storage/memory.ts) misses the semantically related memory',
    !lexicalOnly.some((result) => result.memory.memoryId === targetMemory.memoryId),
    `lexicalOnly hits=${lexicalOnly.map((result) => result.memory.memoryId).join(',') || 'none'}`,
  );

  // --- Semantic recall surfaces it via cosine similarity, with the vector engine wired in ---
  const semantic = await retrieveRelevantMemoriesSemantic({ tenantId, query: TARGET_QUERY, limit: 10 });
  check(
    'semantic recall returns the target memory as the top hit',
    semantic.length > 0 && semantic[0]?.memory.memoryId === targetMemory.memoryId,
    `top=${semantic[0]?.memory.memoryId} hits=${semantic.map((r) => r.memory.memoryId).join(',')}`,
  );
  check(
    'the top hit is disclosed as a real semantic (embedding) match, not a lexical one',
    semantic[0]?.retrievalMode === 'LOCAL_EMBEDDING' && (semantic[0]?.matchedTerms.length ?? -1) === 0,
    `mode=${semantic[0]?.retrievalMode} matchedTerms=${JSON.stringify(semantic[0]?.matchedTerms)}`,
  );
  check(
    'the lexically-unrelated, semantically-unrelated decoy memory is not returned as the top hit',
    semantic[0]?.memory.memoryId !== decoyMemory.memoryId,
    `top=${semantic[0]?.memory.memoryId} decoy=${decoyMemory.memoryId}`,
  );

  // A larger current-memory set must not hide an older vector hit. These are
  // explicit storage fixtures; only the target and original decoy are embedded.
  getGovernanceStorage().write('semantic-retention-fixture', db => {
    db.prepare('UPDATE governed_memory SET updatedAt=?,projectId=? WHERE memoryId=?').run('2000-01-01T00:00:00.000Z','project-a',targetMemory.memoryId);
    const insert = db.prepare(`INSERT INTO governed_memory
      (memoryId,tenantId,projectId,type,contentJson,source,confidence,provenance,stale,active,auditEventId,tagsJson,createdAt,updatedAt)
      SELECT ?,tenantId,?,type,contentJson,source,confidence,provenance,stale,active,auditEventId,tagsJson,createdAt,?
      FROM governed_memory WHERE memoryId=?`);
    for(let i=0;i<205;i++) insert.run(`retention-decoy-${i}`,'project-b','2026-09-13T00:00:00.000Z',decoyMemory.memoryId);
  });
  assert.equal(listGovernedMemory({tenantId,limit:200}).some(m=>m.memoryId===targetMemory.memoryId),false);
  const older = await retrieveRelevantMemoriesSemantic({tenantId,query:TARGET_QUERY,projectId:'project-a'});
  check('semantic hits older than the newest 200 records still resolve',older[0]?.memory.memoryId===targetMemory.memoryId,'205 newer storage fixtures');
  assert.equal(getGovernedMemoriesByIds({tenantId,memoryIds:[targetMemory.memoryId],projectId:'project-b'}).length,0);
  assert.equal(listGovernedMemory({tenantId,type:'business_memory',projectId:'project-a',limit:200}).length,0);
  check('project and type filters apply together',true,'foreign-project rows excluded in both exact lookup and list');
  getGovernanceStorage().write('semantic-inactive-fixture', db => db.prepare('UPDATE governed_memory SET active=0 WHERE memoryId=?').run(targetMemory.memoryId));
  const inactive = await retrieveRelevantMemoriesSemantic({tenantId,query:TARGET_QUERY,projectId:'project-a'});
  check('inactive memory cannot resurface through a retained vector',!inactive.some(r=>r.memory.memoryId===targetMemory.memoryId),'live storage status overrides old index');
  getGovernanceStorage().write('semantic-restore-fixture', db => db.prepare('UPDATE governed_memory SET active=1,contentJson=? WHERE memoryId=?').run(JSON.stringify({note:'Corrected current record.'}),targetMemory.memoryId));
  const restored = await retrieveRelevantMemoriesSemantic({tenantId,query:TARGET_QUERY,projectId:'project-a'});
  check('restored record returns current content rather than old vector text',restored[0]?.memory.content.note==='Corrected current record.','storage fixture restore; relevance reindex/backup recovery remain separate');

  // --- Lexical fallback still works when the embedding endpoint is unavailable ---
  await stub.close();

  const fallbackMemory = recordGovernedMemory({
    tenantId,
    userId: 'semantic-recall-test',
    type: 'project_memory',
    source: 'ops_notes',
    content: { note: 'Warehouse scheduling requires updated shift coverage every weekend.' },
  });
  // Indexing while the embedding endpoint is down must not throw; it degrades
  // to a lexical-only vector record (embeddingProvider = LEXICAL_FALLBACK_ONLY).
  await indexMemoryForSemanticRecall(fallbackMemory, 'semantic-recall-test');

  const fallbackQuery = 'warehouse shift scheduling coverage';
  const fallback = await retrieveRelevantMemoriesSemantic({ tenantId, query: fallbackQuery, limit: 10 });
  check(
    'with the embedding endpoint unavailable, semantic-first recall still returns the lexically matching memory',
    fallback.length > 0 && fallback[0]?.memory.memoryId === fallbackMemory.memoryId,
    `top=${fallback[0]?.memory.memoryId} hits=${fallback.map((r) => r.memory.memoryId).join(',')}`,
  );
  check(
    'the fallback hit is honestly disclosed as lexical term overlap, not a fabricated semantic match',
    fallback[0]?.retrievalMode === 'LEXICAL_TERM_OVERLAP' && (fallback[0]?.matchedTerms.length ?? 0) > 0,
    `mode=${fallback[0]?.retrievalMode} matchedTerms=${JSON.stringify(fallback[0]?.matchedTerms)}`,
  );

  // Plain lexical retrieval (unchanged) must agree the fallback memory is a real match,
  // proving the merged function's fallback path is not inventing a result.
  const plainLexicalFallback = retrieveRelevantMemories({ tenantId, query: fallbackQuery, limit: 10 });
  check(
    'the original lexical retrieval function independently confirms the fallback match',
    plainLexicalFallback.some((result) => result.memory.memoryId === fallbackMemory.memoryId),
    `plainLexicalFallback hits=${plainLexicalFallback.map((r) => r.memory.memoryId).join(',') || 'none'}`,
  );

  console.log(`semantic-memory-recall PASS ${results.length}/${results.length}`);
}

main().catch((error) => {
  console.error(`semantic-memory-recall FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
