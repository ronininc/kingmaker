#!/usr/bin/env tsx
// Proves desktop/knowledge-provision.mjs VALIDATES shard content, not just shard existence.
//
// The finding (knowledge-provision:validate-shard): knowledgeStatus's per-field check was existence + mtime
// only — a `<field>.db` that exists and is newer than its extracted.jsonl was counted PRESENT even if the file
// is empty/corrupt or its FTS `chunks` table was never built. Such a shard opens (or fails to) and answers
// EVERY query with zero hits, so the presence gate would report the library COMPLETE/PRESENT while queries
// silently return nothing. The fix opens each shard read-only and confirms its `chunks` table holds rows;
// a shard that cannot answer is flagged STALE (like a jsonl-newer shard) → the gate reads PARTIAL, never
// PRESENT.
//
// This test seeds a FULL target set of REAL, populated shards (that alone must read PRESENT), then swaps ONE
// field's shard for a valid SQLite file that has NO `chunks` table (the empty/corrupt case) and asserts the
// gate no longer reports PRESENT and flags that field STALE. Restoring a real shard returns the gate to
// PRESENT — proving a valid populated shard IS counted present (no false-negative regression).
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const HERE = dirname(fileURLToPath(import.meta.url));
const MODULE = join(HERE, '..', '..', 'desktop', 'knowledge-provision.mjs');
const CONTRACT = join(HERE, '..', '..', 'contracts', 'knowledge-fields.json');

// A real, populated shard — the same `chunks` FTS5 schema the indexer builds and the reader queries.
function writeValidShard(path: string): void {
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  db.exec("CREATE VIRTUAL TABLE chunks USING fts5(text, title, sourceId UNINDEXED, chunkNo UNINDEXED, refs UNINDEXED);");
  db.prepare('INSERT INTO chunks(text, title, sourceId, chunkNo, refs) VALUES (?, ?, ?, ?, ?)')
    .run('a chunk of indexed knowledge text long enough to be a real row', 'Title', 'src-1', 0, '[]');
  db.close();
}

// A file that opens as SQLite but has NO `chunks` table — the empty/corrupt shard the finding is about.
function writeChunklessShard(path: string): void {
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  db.exec('CREATE TABLE placeholder(id INTEGER);'); // valid db, wrong/missing schema — answers zero queries
  db.close();
}

async function main(): Promise<void> {
  const mod: any = await import(MODULE);

  const root = mkdtempSync(join(tmpdir(), 'solomon-shard-validate-'));
  const env: Record<string, string> = {
    ...process.env,
    SOLOMON_DATA_DIR: root,
    SOLOMON_KNOWLEDGE_FIELDS: CONTRACT, // deterministic target set regardless of cwd
  };
  const roots = mod.knowledgeRoots(env);
  mkdirSync(roots.index, { recursive: true });

  const target: string[] = mod.targetFields(env);
  assert.ok(target.length > 1, 'guard: contract must define a target set');
  assert.ok(target.includes('language'), 'guard: language must be a target field');

  // Baseline: every target shard is a real, populated shard → the gate must read PRESENT.
  for (const field of target) writeValidShard(join(roots.index, `${field}.db`));
  const base = mod.knowledgeStatus(env);
  assert.equal(base.state, 'PRESENT', `guard: a full set of valid shards must read PRESENT; saw ${base.state}`);
  assert.deepEqual(base.stale, [], 'guard: valid populated shards must not be flagged stale');

  // Swap ONE field for a valid SQLite file with NO `chunks` table (exists + fresh mtime, but answers nothing).
  const victim = target.find((f) => f !== 'language') ?? target[0];
  writeChunklessShard(join(roots.index, `${victim}.db`));

  const after = mod.knowledgeStatus(env);
  // Core assertion: a shard that cannot answer must NOT leave the gate reporting PRESENT.
  assert.notEqual(after.state, 'PRESENT', `a shard lacking the chunks table must not be counted PRESENT; state=${after.state}`);
  assert.ok(after.stale.includes(victim), `the chunkless shard "${victim}" must be flagged stale; stale=${JSON.stringify(after.stale)}`);

  // Restoring a real shard returns the gate to PRESENT — a valid populated shard IS counted present.
  writeValidShard(join(roots.index, `${victim}.db`));
  const healed = mod.knowledgeStatus(env);
  assert.equal(healed.state, 'PRESENT', `restoring a valid shard must return the gate to PRESENT; saw ${healed.state}`);
  assert.ok(!healed.stale.includes(victim), 'the restored valid shard must no longer be stale');

  rmSync(root, { recursive: true, force: true });
  console.log('KNOWLEDGE_PROVISION_SHARD_VALIDATE PASS · empty/chunkless shard refused PRESENT; valid shard counted present');
}

main().catch((error) => { console.error(error); process.exit(1); });
