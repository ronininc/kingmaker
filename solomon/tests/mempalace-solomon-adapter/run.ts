#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'solomon-mempalace-proof-'));
  try {
    initMetaGovernanceTestRuntime('solomon-mempalace-storage-');
    await bootstrapMetaGovernanceStorage();
    const { createTenant } = await import('../../server/src/storage/tenants.js');
    createTenant('tenant-a','Memory palace tenant A');
    createTenant('tenant-b','Memory palace tenant B');
    const knowledge = await import('../../server/src/runtime/sovereign-knowledge-base.js');
    const palace = await import('../../server/src/runtime/mempalace-solomon-adapter.js');
    await knowledge.bootstrapSovereignKnowledgeBase({ SOLOMON_DATA_DIR: join(root, 'knowledge') });
    const embedder = { model:'proof', embed:async(texts:string[]) => texts.map((text) => [text.length, text.toLowerCase().includes('inventory') ? 1 : 0, 0.5]) };
    const first = await palace.rememberInPalace({
      tenantId:'tenant-a', userId:'operator', room:'merchant', drawer:'conductor',
      verbatim:'Inventory count is 42 and the founder wants a vocal report.', evidenceReceiptIds:['receipt-1'], embeddingProvider:embedder,
    });
    assert.equal(first.address.wing, 'tenant-a');
    assert.equal(first.address.room, 'merchant');
    assert.equal(first.vectorIndex, 'INDEXED');
    const recall = await palace.recallFromPalace({ tenantId:'tenant-a', room:'merchant', drawer:'conductor', query:'inventory count', embeddingProvider:embedder });
    assert.equal(recall.entries[0]?.verbatim, 'Inventory count is 42 and the founder wants a vocal report.');
    assert.deepEqual(recall.entries[0]?.evidenceReceiptIds, ['receipt-1']);
    assert.ok(recall.semanticSourceIds.length > 0);
    // Finding 2 (comment_id 3815... :227): a LEXICAL recall from SQLite must not relabel the vector-index
    // status INDEXED — a memory whose LanceDB indexing was DEFERRED at write time would otherwise be falsely
    // certified indexed on recall. The vector-indexed sources are the separate semanticSourceIds.
    assert.equal(recall.entries[0]?.vectorIndex, 'DEFERRED', 'lexical recall reports DEFERRED (not confirmed indexed by this path)');
    assert.equal((await palace.recallFromPalace({ tenantId:'tenant-b', room:'merchant', drawer:'conductor', query:'inventory count', embeddingProvider:embedder })).entries.length, 0);
    assert.equal((await palace.recallFromPalace({ tenantId:'tenant-a', room:'different-project', drawer:'conductor', query:'inventory count', embeddingProvider:embedder })).entries.length, 0);
    const replacement = await palace.rememberInPalace({
      tenantId:'tenant-a', userId:'operator', room:'merchant', drawer:'conductor',
      verbatim:'Inventory count is now 43.', evidenceReceiptIds:['receipt-2'], supersedesMemoryId:first.memoryId, embeddingProvider:embedder,
    });
    assert.equal(replacement.vectorIndex, 'INDEXED');
    // Finding 1 (comment_id 3815... :121): a bogus supersedesMemoryId must fail closed BEFORE recording an
    // orphaned replacement (validate-the-prior-first). Without the fix the replacement is recorded, then the
    // supersede lookup throws, leaving an orphaned memory — so the room's memory count would grow by one.
    const { listGovernedMemory } = await import('../../server/src/storage/memory.js');
    const beforeCount = listGovernedMemory({ tenantId:'tenant-a', projectId:'merchant', limit:200 }).length;
    await assert.rejects(
      palace.rememberInPalace({ tenantId:'tenant-a', userId:'operator', room:'merchant', drawer:'conductor', verbatim:'Orphan attempt.', evidenceReceiptIds:['receipt-x'], supersedesMemoryId:'does-not-exist', embeddingProvider:embedder }),
      /MEMPALACE_SUPERSEDED_MEMORY_NOT_FOUND_IN_ROOM/,
      'a bogus supersedesMemoryId must be rejected',
    );
    assert.equal(listGovernedMemory({ tenantId:'tenant-a', projectId:'merchant', limit:200 }).length, beforeCount, 'a rejected supersede must NOT durably record an orphaned replacement');
    assert.equal(palace.invalidatePalaceEntry({ tenantId:'tenant-a', room:'merchant', memoryId:replacement.memoryId, userId:'operator', reason:'operator deleted the retained fact' }).stale, true);
    assert.throws(() => palace.invalidatePalaceEntry({ tenantId:'tenant-b', room:'merchant', memoryId:replacement.memoryId, userId:'operator', reason:'cross tenant' }), /NOT_FOUND/);
    console.log('MEMPALACE_SOLOMON_ADAPTER PASS · verbatim SQLite authority + LanceDB signal + tenant/project/engine isolation + temporal invalidation');
  } finally { await rm(root,{recursive:true,force:true}); }
}
main().catch((error)=>{console.error(error);process.exit(1);});
