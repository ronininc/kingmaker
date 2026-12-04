import http from 'node:http';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

interface TestResult {
  name: string;
  ok: boolean;
  detail: string;
}

const results: TestResult[] = [];

function check(name: string, ok: boolean, detail: string): void {
  results.push({ name, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}: ${detail}`);
  if (!ok) throw new Error(`${name}: ${detail}`);
}

// Deterministic stand-in for the local embedding model. Serving these over real HTTP
// (rather than stubbing requestOllamaEmbedding) keeps the production request path —
// endpoint resolution, POST, parse, failure-to-null — inside the proof.
const CAT_TEXT = 'Feline companions prefer warm windowsills and long afternoon naps.';
const REVENUE_TEXT = 'Quarterly revenue projections for the widget division exceeded plan.';
const FIXED_EMBEDDINGS = new Map<string, number[]>([
  [CAT_TEXT, [1, 0, 0]],
  [REVENUE_TEXT, [0, 1, 0]],
  ['cat', [0.99, 0.1, 0]],
  ['windowsills warm', [0.98, 0.15, 0]],
]);

function startEmbeddingStub(): Promise<{ endpoint: string; close: () => Promise<void> }> {
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { prompt?: string };
      const embedding = FIXED_EMBEDDINGS.get((body.prompt || '').trim());
      res.writeHead(embedding ? 200 : 404, { 'Content-Type': 'application/json' });
      // No fixture for an unknown prompt: the stub reports "no embedding" rather than
      // inventing one, so the fallback path is exercised honestly.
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

async function main() {
  process.env.SOLOMON_DATA_DIR = process.env.SOLOMON_DATA_DIR || join(process.cwd(), '.test-runtime', 'local-vector-semantic');
  mkdirSync(process.env.SOLOMON_DATA_DIR, { recursive: true });

  const stub = await startEmbeddingStub();
  process.env.SOLOMON_OLLAMA_ENDPOINT = stub.endpoint;

  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { indexTextLocally, retrieveLocalVectorContext, cosineSimilarity } = await import('../../server/src/runtime/local-vector-engine.js');

  initDb();

  const semanticTenant = `tenant_vec_semantic_${Date.now()}`;
  const lexicalTenant = `tenant_vec_lexical_${Date.now()}`;
  createTenant(semanticTenant, 'Semantic retrieval tenant');
  createTenant(lexicalTenant, 'Lexical fallback tenant');

  check(
    'cosine reports orthogonality as 0 and incomparable vectors as null',
    cosineSimilarity([1, 0], [0, 1]) === 0
      && cosineSimilarity([1, 0], [1, 0, 0]) === null
      && cosineSimilarity([0, 0], [1, 0]) === null,
    `orthogonal=${cosineSimilarity([1, 0], [0, 1])} mismatched=${cosineSimilarity([1, 0], [1, 0, 0])} zeroNorm=${cosineSimilarity([0, 0], [1, 0])}`,
  );

  for (const [sourceId, text] of [['cat-chunk', CAT_TEXT], ['revenue-chunk', REVENUE_TEXT]] as const) {
    const indexed = await indexTextLocally({
      tenantId: semanticTenant,
      userId: 'vector-test',
      sourceType: 'memory',
      sourceId,
      text,
      allowOllamaEmbedding: true,
    });
    check(
      `embedding persisted for ${sourceId}`,
      indexed.length === 1 && indexed[0]?.embeddingProvider === 'LOCAL_OLLAMA' && (indexed[0]?.embedding?.length ?? 0) === 3,
      `provider=${indexed[0]?.embeddingProvider} dims=${indexed[0]?.embedding?.length}`,
    );
  }

  // THE POINT OF SEMANTIC SEARCH: "cat" shares no token with "Feline companions prefer
  // warm windowsills..." — under term-overlap ranking this query scored 0 against every
  // record and returned nothing at all.
  const semantic = await retrieveLocalVectorContext({ tenantId: semanticTenant, query: 'cat', limit: 5 });
  check(
    'cosine ranking surfaces a record that shares NO query terms',
    semantic.length === 1
      && semantic[0]?.record.chunkText === CAT_TEXT
      && semantic[0]?.retrievalMode === 'LOCAL_EMBEDDING'
      && semantic[0]?.matchedTerms.length === 0,
    `hits=${semantic.length} top=${semantic[0]?.record.sourceId} mode=${semantic[0]?.retrievalMode} matchedTerms=${JSON.stringify(semantic[0]?.matchedTerms)}`,
  );
  check(
    'a semantic hit carries no fallback reason and discloses cosine ranking',
    semantic[0]?.fallbackReason === null && /cosine similarity/i.test(semantic[0]?.disclosure ?? ''),
    `reason=${semantic[0]?.fallbackReason} disclosure=${semantic[0]?.disclosure}`,
  );
  check(
    'the unrelated record is excluded by the similarity floor, not merely outranked',
    !semantic.some((result) => result.record.chunkText === REVENUE_TEXT),
    `returned=${semantic.map((result) => result.record.sourceId).join(',') || 'none'}`,
  );

  // Ollama unreachable while the records DO carry embeddings: the result must degrade to
  // term overlap and SAY SO. A lexical score must never wear the LOCAL_EMBEDDING label.
  const liveEndpoint = process.env.SOLOMON_OLLAMA_ENDPOINT;
  await stub.close();
  const degraded = await retrieveLocalVectorContext({ tenantId: semanticTenant, query: 'windowsills warm', limit: 5 });
  check(
    'unreachable Ollama degrades to lexical and names the reason',
    degraded.length > 0
      && degraded.every((result) => result.retrievalMode === 'LEXICAL_FALLBACK_ONLY')
      && degraded.every((result) => result.fallbackReason === 'QUERY_EMBEDDING_UNAVAILABLE')
      && degraded.every((result) => /not by embedding similarity/i.test(result.disclosure)),
    `hits=${degraded.length} mode=${degraded[0]?.retrievalMode} reason=${degraded[0]?.fallbackReason}`,
  );
  check(
    'the degraded query would have been served semantically had the endpoint answered',
    liveEndpoint !== undefined && degraded[0]?.record.embedding !== null,
    `storedEmbeddingDims=${degraded[0]?.record.embedding?.length}`,
  );

  // Records indexed without embeddings at all: the original lexical ranking still works.
  await indexTextLocally({
    tenantId: lexicalTenant,
    userId: 'vector-test',
    sourceType: 'memory',
    sourceId: 'lexical-chunk',
    text: 'Restaurant ad spend should be staged until qualified leads are proven.',
    allowOllamaEmbedding: false,
  });
  const lexical = await retrieveLocalVectorContext({ tenantId: lexicalTenant, query: 'qualified leads restaurant', limit: 5 });
  check(
    'lexical fallback still ranks records that have no stored embedding',
    lexical.length === 1
      && lexical[0]?.retrievalMode === 'LEXICAL_FALLBACK_ONLY'
      && lexical[0]?.fallbackReason === 'RECORD_EMBEDDING_MISSING'
      && (lexical[0]?.score ?? 0) > 0
      && (lexical[0]?.matchedTerms.length ?? 0) >= 3,
    `hits=${lexical.length} mode=${lexical[0]?.retrievalMode} reason=${lexical[0]?.fallbackReason} score=${lexical[0]?.score} matched=${JSON.stringify(lexical[0]?.matchedTerms)}`,
  );

  const optedOut = await retrieveLocalVectorContext({
    tenantId: semanticTenant,
    query: 'windowsills warm',
    limit: 5,
    allowOllamaEmbedding: false,
  });
  check(
    'opting out of embedding is reported as a disabled semantic lane, not a missing record',
    optedOut.every((result) => result.fallbackReason === 'SEMANTIC_RETRIEVAL_DISABLED'),
    `reasons=${optedOut.map((result) => result.fallbackReason).join(',') || 'none'}`,
  );

  console.log(`local-vector-semantic PASS ${results.length}/${results.length}`);
}

main().catch((error) => {
  console.error(`local-vector-semantic FAIL: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
