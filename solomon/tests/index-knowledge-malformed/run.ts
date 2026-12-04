#!/usr/bin/env tsx
// Guards fail-on-malformed in the index builder (scripts/solomon-index-knowledge.mjs). A truncated/malformed
// NON-EMPTY line in extracted.jsonl used to be silently skipped (`catch { continue; }`), after which the
// finished .building shard was atomically renamed over the live <field>.db anyway — producing a newer db with
// a valid chunks table that verify-once (mtime) and provisioning both accept as complete, even though
// knowledge was dropped. The fix treats a malformed non-empty line as a BUILD FAILURE: it aborts the build
// for that field WITHOUT the atomic swap, so the previous shard is retained and the field stays not-fresh.
//
// This test: (1) a clean file indexes normally into a valid shard; (2) re-indexing with one truncated line
// aborts (non-zero exit) and LEAVES THE PRIOR SHARD IN PLACE (old row count, no atomic replace) with no
// leftover .building tmp; (3) a clean file still indexes after the abort. Blank/trailing-newline lines stay
// fine and are exercised by the trailing '\n' on every fixture.
//
// FAILING-FIRST: revert scripts/solomon-index-knowledge.mjs line 78 back to
//   `let e; try { e = JSON.parse(line); } catch { continue; }`
// and the malformed run no longer throws — it swaps a 2-row shard over the live 3-row shard (or vice versa),
// so the "aborts + retains prior shard" assertions fail (the build silently completes with holes).
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const indexScript = resolve(here, '../../scripts/solomon-index-knowledge.mjs');
const root = mkdtempSync(join(tmpdir(), 'solomon-index-malformed-'));
const extracted = join(root, 'extracted');
const index = join(root, 'index');
const field = 'classics';
mkdirSync(join(extracted, field), { recursive: true });

const jsonlPath = join(extracted, field, 'extracted.jsonl');
const env = { ...process.env, SOLOMON_EXTRACTED_DIR: extracted, SOLOMON_INDEX_DIR: index };
const dbPath = join(index, `${field}.db`);

// Two clean records — the baseline shard the abort must preserve.
const CLEAN = [
  { field, sourceId: 's1', chunk: 0, text: 'The Iliad narrates the wrath of Achilles before the walls of Troy.' },
  { field, sourceId: 's1', chunk: 1, text: 'The Odyssey follows the long sea return of Odysseus to Ithaca.' },
];

function writeJsonl(records: object[], extraRaw = ''): void {
  writeFileSync(jsonlPath, records.map((o) => JSON.stringify(o)).join('\n') + '\n' + extraRaw);
}
function runIndex(extraArgs: string[] = []): void {
  execFileSync(process.execPath, ['--experimental-sqlite', indexScript, ...extraArgs], { env, stdio: 'pipe' });
}
function isValidSqlite(p: string): boolean {
  if (!existsSync(p)) return false;
  const fd = openSync(p, 'r');
  try { const buf = Buffer.alloc(16); readSync(fd, buf, 0, 16, 0); return buf.toString('ascii', 0, 15) === 'SQLite format 3'; }
  finally { closeSync(fd); }
}
function rowCount(p: string): number {
  const conn = new DatabaseSync(p);
  try { return (conn.prepare('SELECT count(*) AS n FROM chunks').get() as { n: number }).n; }
  finally { conn.close(); }
}

async function main(): Promise<void> {
  // (1) clean file indexes normally.
  writeJsonl(CLEAN);
  runIndex();
  assert.ok(isValidSqlite(dbPath), 'clean file builds a valid FTS shard');
  assert.equal(rowCount(dbPath), 2, 'clean shard has both records');
  assert.equal(existsSync(`${dbPath}.building`), false, 'no leftover .building tmp after clean build');

  // (2) a rewrite that adds a THIRD valid record plus a trailing TRUNCATED line. Were malformed lines still
  // silently skipped, the rebuild would swap in a 3-row shard; the fix must instead abort and leave the 2-row
  // shard untouched.
  const truncated = '{"field":"classics","sourceId":"s2","chunk":0,"text":"A third long passage about Rome and its marching legi';
  writeJsonl(
    [...CLEAN, { field, sourceId: 's2', chunk: 1, text: 'A valid extra passage on the founding myths of the Roman republic.' }],
    truncated,
  );
  let threw = false;
  let stderr = '';
  try { runIndex(['--rebuild']); }
  catch (err) { threw = true; stderr = String((err as { stderr?: Buffer }).stderr ?? ''); }
  assert.ok(threw, 'a malformed non-empty line aborts the build (non-zero exit) instead of silently skipping');
  assert.match(stderr, /malformed JSON/i, 'the error names the malformed-line failure');
  assert.match(stderr, new RegExp(`extracted\\.jsonl:\\d+`), 'the error names the bad line by path:line');

  // The prior shard must survive unchanged — no atomic replace happened.
  assert.ok(isValidSqlite(dbPath), 'prior shard is still a valid FTS db after the aborted build');
  assert.equal(rowCount(dbPath), 2, 'prior 2-row shard is RETAINED — the aborted build did not swap in the 3-row shard');
  assert.equal(existsSync(`${dbPath}.building`), false, 'no leftover .building tmp after the aborted build');

  // (3) once the source is clean again, indexing proceeds normally over the retained shard.
  writeJsonl([...CLEAN, { field, sourceId: 's2', chunk: 1, text: 'A valid extra passage on the founding myths of the Roman republic.' }]);
  runIndex(['--rebuild']);
  assert.ok(isValidSqlite(dbPath), 'a clean file re-indexes into a valid shard after the abort');
  assert.equal(rowCount(dbPath), 3, 'clean re-index now holds all three records');

  console.log('INDEX_KNOWLEDGE_MALFORMED PASS · malformed non-empty line aborts the build and retains the prior shard; clean files index normally');
}

main().catch((error) => { console.error(error); process.exit(1); });
