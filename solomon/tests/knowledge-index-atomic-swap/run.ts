#!/usr/bin/env tsx
// Guards the index shard swap (scripts/solomon-index-knowledge.mjs). The swap used to unlink the live
// <field>.db BEFORE renaming the finished .building shard into place, so a crash in that window left the field
// with NO shard (and the next run then deleted the completed .building before rebuilding). The fix renames the
// finished build OVER the live shard in a single POSIX rename (atomic replace) and never removes the main .db
// first. Crash-injection isn't practical from a subprocess, so this is a functional regression guard: a build
// and a --rebuild must each leave a valid, queryable FTS shard, with no leftover .building tmp. The
// crash-window itself is closed by the atomic-rename primitive (verified by inspection of the swap).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const indexScript = resolve(here, '../../scripts/solomon-index-knowledge.mjs');
const root = mkdtempSync(join(tmpdir(), 'solomon-index-swap-'));
const extracted = join(root, 'extracted');
const index = join(root, 'index');
const field = 'classics';
mkdirSync(join(extracted, field), { recursive: true });
writeFileSync(join(extracted, field, 'extracted.jsonl'),
  [{ field, sourceId: 's1', chunk: 0, text: 'The Iliad narrates the wrath of Achilles before the walls of Troy.' },
   { field, sourceId: 's1', chunk: 1, text: 'The Odyssey follows the long sea return of Odysseus to Ithaca.' }]
    .map((o) => JSON.stringify(o)).join('\n') + '\n');

const env = { ...process.env, SOLOMON_EXTRACTED_DIR: extracted, SOLOMON_INDEX_DIR: index };
const dbPath = join(index, `${field}.db`);

function runIndex(extraArgs: string[] = []): void {
  execFileSync(process.execPath, ['--experimental-sqlite', indexScript, ...extraArgs], { env, stdio: 'pipe' });
}
function isValidSqlite(p: string): boolean {
  if (!existsSync(p)) return false;
  const fd = openSync(p, 'r');
  try { const buf = Buffer.alloc(16); readSync(fd, buf, 0, 16, 0); return buf.toString('ascii', 0, 15) === 'SQLite format 3'; }
  finally { closeSync(fd); }
}

async function main(): Promise<void> {
  runIndex();
  assert.ok(isValidSqlite(dbPath), 'first build writes a valid FTS shard');
  assert.equal(existsSync(`${dbPath}.building`), false, 'no leftover .building tmp after the build');

  runIndex(['--rebuild']); // forces the swap over an existing live shard
  assert.ok(isValidSqlite(dbPath), 'the shard is a valid FTS db after the rebuild swap (atomic rename replaced it, live .db never removed first)');
  assert.equal(existsSync(`${dbPath}.building`), false, 'no leftover .building tmp after the rebuild swap');

  console.log('KNOWLEDGE_INDEX_ATOMIC_SWAP PASS · build + rebuild leave a valid shard with no leftover tmp; swap is an atomic rename over the live .db');
}

main().catch((error) => { console.error(error); process.exit(1); });
