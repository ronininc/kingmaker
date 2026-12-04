import assert from 'node:assert/strict';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bootstrapEngineExpertise, bootstrapSovereignKnowledgeBase, engineKnowledgeStatus, ingestEngineExpertiseCorpus, KNOWLEDGE_ENGINE_IDS } from '../../server/src/runtime/sovereign-knowledge-base.js';

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'solomon-engine-expertise-'));
  await bootstrapSovereignKnowledgeBase({ SOLOMON_DATA_DIR:join(root, 'data') });
  const embeddingProvider = { model:'test-deterministic', embed:async (texts:string[]) => texts.map((text) => [text.length, text.split(/\s+/).length, 1]) };
  const seeded = await bootstrapEngineExpertise('primary', embeddingProvider);
  assert.equal(seeded.length, KNOWLEDGE_ENGINE_IDS.length);
  assert(seeded.every((row) => row.rows > 0));
  const status = await engineKnowledgeStatus('primary');
  assert.equal(status.length, 10);
  assert(status.every((row) => row.ready && row.vectorRows > 0 && row.sourceReceipts > 0));
  assert(status.some((row) => row.engineId === 'fabrication'));
  const foundation = join(root, 'foundation');
  await mkdir(join(foundation, 'conductor'), { recursive:true });
  await mkdir(join(foundation, 'openaleph'), { recursive:true });
  await writeFile(join(foundation, 'conductor', 'runtime.md'), '# Conductor\n\nShared-state synthesis and governed engine coordination.');
  await writeFile(join(foundation, 'openaleph', 'investigation.md'), '# OpenAleph\n\nEntity extraction, cross-reference, maps, and network diagrams.');
  const corpus = await ingestEngineExpertiseCorpus({ tenantId:'primary', foundationRoot:foundation, embeddingProvider });
  assert.deepEqual(corpus.map((row) => row.engineId), ['conductor','openaleph']);
  assert(corpus.every((row) => row.sources === 1 && row.chunks === 1));
  console.log('engine expertise bootstrap: 7/7 PASS');
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
