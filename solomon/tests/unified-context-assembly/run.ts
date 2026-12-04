#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { assembleTruthEnvelope } from '../../server/src/runtime/truth-envelope-assembler.js';
import { assembleUnifiedContext } from '../../server/src/runtime/unified-context-assembly.js';
import { bootstrapSovereignKnowledgeBase, ingestKnowledgeSource } from '../../server/src/runtime/sovereign-knowledge-base.js';

async function main(): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'solomon-context-'));
  const source = join(root, 'knowledge.md');
  await writeFile(source, '# Project\nThe governed project requires local evidence and signed authorization.');
  await bootstrapSovereignKnowledgeBase({ SOLOMON_DATA_DIR: join(root, 'data') });
  const embeddingProvider = { model: 'proof', embed: async (texts: string[]) => texts.map((text) => [text.length, 1, .5]) };
  await ingestKnowledgeSource({ tenantId: 'tenant-a', filePath: source, embeddingProvider });
  const context = await assembleUnifiedContext({
    tenantId: 'tenant-a', query: 'governed project', embeddingProvider, requestInternet: true,
    supplied: [{ receiptId: 'upload-r', sourceId: 'upload://brief', sourceKind: 'UPLOAD', claimKey: 'authorization', statement: 'Authorization is required.', confidence: 1 }],
    openAlephSearch: async () => ({ results: [{ id: 'entity-1', schema: 'Project', label: 'Sovereign project' }] }),
    internetResearch: async () => [{ sourceId: 'https://primary.example/proof', statement: 'Authorization is required.', claimKey: 'authorization', confidence: .9 }],
  });
  assert.equal(context.sourceStatus.knowledge, 'USED');
  assert.equal(context.sourceStatus.openaleph, 'USED');
  assert.equal(context.sourceStatus.internet, 'USED');
  const truth = assembleTruthEnvelope({ runId: 'context-proof', observations: context.observations, unknowns: context.unknowns });
  assert.equal(truth.researchPerformed, true);
  assert.ok(truth.contextReceiptIds.length >= 4);
  assert.ok(truth.sourceIds.includes('https://primary.example/proof'));
  console.log('UNIFIED_CONTEXT_ASSEMBLY PASS · upload, local vectors, OpenAleph, internet, receipts, and Truth Envelope proven');
}
main().catch((error) => { console.error(error); process.exit(1); });
