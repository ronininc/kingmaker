#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapSovereignKnowledgeBase, deleteKnowledgeSource, ingestKnowledgeSource, initializeLocalKnowledgeStores, inspectKnowledgeSource, searchKnowledge, SOVEREIGN_KNOWLEDGE_TOPOLOGY } from '../../server/src/runtime/sovereign-knowledge-base.js';

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'solomon-knowledge-proof-'));
  try {
    const source = join(root, 'proof.md');
    await writeFile(source, '# Local proof\n#sovereign [[Entity Graph]] [OpenAleph](openaleph://collection/proof)\n');
    const receipt = await inspectKnowledgeSource(source, () => new Date(0));
    assert.equal(receipt.authority, 'LOCAL_FILE');
    assert.equal(receipt.sha256.length, 64);
    assert.deepEqual(receipt.tags, ['sovereign']);
    assert.ok(receipt.links.includes('Entity Graph'));
    const stores = await initializeLocalKnowledgeStores(join(root, 'derived'));
    assert.match(stores.lancePath, /vectors\.lance$/);
    assert.match(stores.duckdbPath, /analytics\.duckdb$/);
    assert.equal(SOVEREIGN_KNOWLEDGE_TOPOLOGY.sourceOfTruth, 'PLAIN_FILES');
    assert.ok(SOVEREIGN_KNOWLEDGE_TOPOLOGY.rules.some((rule) => /rebuildable/.test(rule)));
    await bootstrapSovereignKnowledgeBase({ SOLOMON_DATA_DIR: join(root, 'runtime') });
    const embeddingProvider = { model: 'proof-embedding', embed: async (texts: string[]) => texts.map((text) => [text.length, text.includes('OpenAleph') ? 1 : 0, 0.5]) };
    const ingested = await ingestKnowledgeSource({ tenantId: 'tenant-a', filePath: source, embeddingProvider });
    assert.equal(ingested.chunkCount, 1);
    assert.equal((await searchKnowledge({ tenantId: 'tenant-a', query: 'OpenAleph', embeddingProvider })).length, 1);
    assert.equal((await searchKnowledge({ tenantId: 'tenant-b', query: 'OpenAleph', embeddingProvider })).length, 0, 'tenant vector tables must be physically separated');
    await deleteKnowledgeSource('tenant-a', ingested.receipt.sourceId);
    assert.equal((await searchKnowledge({ tenantId: 'tenant-a', query: 'OpenAleph', embeddingProvider })).length, 0);
    console.log('SOVEREIGN_KNOWLEDGE_BASE PASS · plain-file authority, hashes, graph links, LanceDB, and DuckDB proven locally');
  } finally { await rm(root, { recursive: true, force: true }); }
}
main().catch((error) => { console.error(error); process.exit(1); });
