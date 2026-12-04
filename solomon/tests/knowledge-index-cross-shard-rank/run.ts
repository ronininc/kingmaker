#!/usr/bin/env tsx
/**
 * KNOWLEDGE-INDEX CROSS-SHARD RANK FUSION (Codex 3827306704)
 *
 * When a query routes to multiple field shards, queryKnowledge used to merge them by comparing raw
 * FTS5 bm25() values across INDEPENDENTLY-built databases and truncating to `limit`. Those scores are
 * not comparable between shards (each depends on its own corpus statistics), so a shard with a more
 * negative score scale could occupy the entire limit and EXCLUDE more-relevant hits from another field.
 *
 * The merge is now single-shard RANK FUSION (fuseCrossShardHits): interleave shards by per-shard rank so
 * the best hit of every routed field competes before any field's second hit, with a corpus-independent
 * relevance tie-break. This test drives the pure merge with deliberately incomparable raw scores.
 *
 *   KXR-01  a shard with a far-more-negative bm25 scale no longer monopolises the limit; the other
 *           field's best (rank-0) hit is retained (pre-fix: excluded by raw-score sort)
 *   KXR-02  in-shard order is preserved (a shard's rank-0 hit still precedes its own rank-1 hit)
 *   KXR-03  a single-shard query is unchanged (fusion of one list == that list, truncated)
 *
 * GATE SENSITIVITY: replace the body with `perShard.flat().sort((a,b)=>a.score-b.score).slice(0,limit)`
 * (the pre-fix raw-bm25 merge) and KXR-01 flips — B's best hit falls out of the limit.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/knowledge-index-cross-shard-rank/run.ts
 */
import assert from 'node:assert/strict';
import { fuseCrossShardHits, type KnowledgeHit } from '../../server/src/runtime/knowledge-index.js';

const terms = ['quorum', 'senate', 'vote'];
function hit(field: string, sourceId: string, score: number, text: string): KnowledgeHit {
  return { field, sourceId, chunkNo: 0, title: '', text, refs: [], score };
}

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; }

// Shard A: three hits whose raw bm25 is FAR more negative than shard B's single hit (e.g. A's docs are
// short → bm25 length-normalises them very negative). Shard B: one genuinely on-topic hit, less negative.
const shardA: KnowledgeHit[] = [
  hit('constitution', 'a0', -50, 'quorum senate vote clause one'),
  hit('constitution', 'a1', -40, 'quorum senate vote clause two'),
  hit('constitution', 'a2', -30, 'quorum senate vote clause three'),
];
const shardB: KnowledgeHit[] = [
  hit('law', 'b0', -5, 'the quorum required for a senate vote is defined here in full statutory detail'),
];

// KXR-01: with limit 2, B's rank-0 hit must survive — it is not evicted by A's more-negative scale.
const fused = fuseCrossShardHits([shardA, shardB], terms, 2);
check('KXR-01 the other field\'s best hit is retained across the limit',
  fused.some((h) => h.field === 'law' && h.sourceId === 'b0'));
// And a plain raw-bm25 sort WOULD have excluded it (this is the pre-fix behaviour, shown as a control).
const rawMerged = [...shardA, ...shardB].sort((a, b) => a.score - b.score).slice(0, 2);
check('KXR-01b control: the raw-bm25 merge DOES exclude B (proving the scenario is real)',
  !rawMerged.some((h) => h.field === 'law'));

// KXR-02: in-shard order is preserved — A's a0 precedes a1 precedes a2 in the fused output.
const fullFused = fuseCrossShardHits([shardA, shardB], terms, 10);
const aOrder = fullFused.filter((h) => h.field === 'constitution').map((h) => h.sourceId);
check('KXR-02 in-shard bm25 order is preserved', JSON.stringify(aOrder) === JSON.stringify(['a0', 'a1', 'a2']));

// KXR-03: a single-shard query is unchanged (fusion of one list is that list, truncated).
const single = fuseCrossShardHits([shardA], terms, 2);
check('KXR-03 single-shard result is the shard order, truncated',
  single.length === 2 && single[0]!.sourceId === 'a0' && single[1]!.sourceId === 'a1');

console.log(`\nKNOWLEDGE_INDEX_CROSS_SHARD_RANK PASS (${passed}/4)`);
if (passed !== 4) process.exit(1);
