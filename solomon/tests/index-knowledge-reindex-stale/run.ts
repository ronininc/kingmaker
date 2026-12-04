#!/usr/bin/env tsx
// Proves solomon-index-knowledge.mjs REBUILDS a shard the presence gate marks unusable (Codex 3827111221).
// needsReindex() was mtime-only: an empty/corrupt/chunkless <field>.db with an mtime NEWER than its
// extracted.jsonl was reported "up to date", so every provisioning run skipped the index build and returned
// INCOMPLETE forever even though the extracted data was valid. The fix adds a shardUsable() check (mirrors
// knowledgeStatus()'s shardHasChunks) so an unusable shard is rebuilt regardless of mtime.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, '../../scripts/solomon-index-knowledge.mjs');
const root = mkdtempSync(join(tmpdir(), 'reindex-stale-'));
const field = 'world-history';
const extractedDir = join(root, 'knowledge', 'extracted', field);
const indexDir = join(root, 'knowledge', 'index');
mkdirSync(extractedDir, { recursive: true });
mkdirSync(indexDir, { recursive: true });

// Valid extracted data (each text ≥ 40 chars so the indexer keeps it).
const jsonl = join(extractedDir, 'extracted.jsonl');
writeFileSync(jsonl, [
  JSON.stringify({ text: 'Herodotus recorded the customs of the Persians, Egyptians, and Scythians in detail.', title: 'Histories I', sourceId: 'herodotus', chunk: 0, refs: [] }),
  JSON.stringify({ text: 'The Upanishads set out the earliest Indian reflections on self, cosmos, and knowledge.', title: 'Upanishads', sourceId: 'sbe', chunk: 0, refs: [] }),
].join('\n') + '\n', 'utf8');

// A CHUNKLESS shard (bogus bytes — cannot open as a valid FTS db) with an mtime NEWER than the jsonl:
// exactly the "empty/corrupt shard, fresh mtime" case that used to be skipped forever.
const shard = join(indexDir, `${field}.db`);
writeFileSync(shard, 'not a real sqlite database — a truncated / corrupt shard', 'utf8');
const past = Date.now() / 1000 - 3600; // jsonl one hour in the past
utimesSync(jsonl, past, past);         // ⇒ shard mtime (now) is strictly newer than the jsonl

async function main(): Promise<void> {
  execFileSync(process.execPath, ['--experimental-sqlite', script], {
    env: { ...process.env, SOLOMON_DATA_DIR: root },
    stdio: 'pipe',
  });
  assert.ok(existsSync(shard), 'the shard file exists after indexing');
  // The unusable shard must have been REBUILT: it now opens and holds indexed chunks (> 0).
  const db = new DatabaseSync(shard, { readOnly: true });
  try {
    const row = db.prepare('SELECT count(*) AS n FROM chunks').get() as { n: number };
    assert.ok(Number(row.n) >= 2, `an unusable-but-newer shard is rebuilt from the valid extracted.jsonl — got ${row.n} chunks (pre-fix: skipped, stayed chunkless forever)`);
  } finally {
    db.close();
  }
  console.log('INDEX_KNOWLEDGE_REINDEX_STALE PASS · a chunkless shard newer than its extracted.jsonl is rebuilt (not reported up-to-date), so provisioning can reach PRESENT');
}

main().catch((error) => { console.error(error); process.exit(1); });
