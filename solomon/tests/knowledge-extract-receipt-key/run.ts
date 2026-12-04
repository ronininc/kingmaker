#!/usr/bin/env tsx
// Proves scripts/solomon-extract-knowledge.mjs invalidates an extraction receipt when the source file
// changes at the same path. The verify-once skip must compare the stored path:size:mtime KEY, not merely
// check that a receipt file exists — otherwise a corpus file replaced/updated in place is skipped forever
// and the extracted JSONL + FTS shard go stale while status reports them current. On a real change the old
// chunks must be REPLACED (rebuilt), not left mixed with the new ones.
//
// End-to-end: runs the actual script twice against a temp corpus, mutating the source between runs.
// Against the existsSync-only version the second run skips (JSONL still holds v1) and this test fails.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, '../../scripts/solomon-extract-knowledge.mjs');
const root = mkdtempSync(join(tmpdir(), 'solomon-extract-receiptkey-'));
const field = 'classics';
const corpus = join(root, 'sources');
const src = join(corpus, field, 'book.txt');
const extractedFile = join(root, 'extracted', field, 'extracted.jsonl');
mkdirSync(dirname(src), { recursive: true });

function run(): void {
  execFileSync(process.execPath, [script], { env: { ...process.env, SOLOMON_CORPUS_DIR: corpus }, stdio: 'pipe' });
}
function runCorpus(corpusDir: string): string {
  return execFileSync(process.execPath, [script], { env: { ...process.env, SOLOMON_CORPUS_DIR: corpusDir }, encoding: 'utf8' });
}
function extractedText(): string {
  return readFileSync(extractedFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).text).join(' ');
}

async function main(): Promise<void> {
  // v1
  writeFileSync(src, 'Alpha edition. The original inventory list names forty two crates of olives shipped from Athens.');
  run();
  assert.ok(existsSync(extractedFile), 'first extraction must write the field JSONL');
  assert.match(extractedText(), /Alpha/, 'v1 content is extracted on first run');

  // Replace the source in place with different content AND a different length (guarantees the receipt key
  // changes via size, independent of mtime resolution).
  writeFileSync(src, 'Beta revision replaces the whole file. The corrected ledger now records forty three crates of dates from Cairo, no olives at all.');
  run();
  const after = extractedText();
  assert.match(after, /Beta/, 'a CHANGED source must be re-extracted (fresh content present), not skipped forever because a receipt exists');
  assert.doesNotMatch(after, /Alpha/, 'the stale v1 chunks must be REPLACED on rebuild, never left mixed with the new ones');

  // sourceId-collision regression guard: two files whose slugs collide to one sourceId (sourceIdFor collapses
  // non-alphanumerics + truncates) share one receipt. The key-compare rebuild must NOT turn that into a
  // per-run thrash (each stripping the other and re-extracting). The fix detects the collision (receipt names
  // a different path) and skips — so a second run produces NO new chunks and skips both, exactly as before.
  const collRoot = mkdtempSync(join(tmpdir(), 'solomon-extract-collision-'));
  const collField = join(collRoot, 'sources', 'philosophy');
  mkdirSync(collField, { recursive: true });
  writeFileSync(join(collField, 'note-a.txt'), 'Alpha note collides here. This sentence is long enough to make one chunk of forty plus characters.');
  writeFileSync(join(collField, 'note_a.txt'), 'Bravo note collides too. This other sentence is also long enough to make a chunk of forty plus characters.');
  runCorpus(join(collRoot, 'sources'));                               // run 1: one extracts, its colliding twin skips
  const done2 = JSON.parse(runCorpus(join(collRoot, 'sources')).match(/EXTRACT_DONE (\{.*\})/)![1]); // run 2
  assert.equal(done2.chunks, 0, 'run 2 must produce NO new chunks for colliding sources — no thrash/re-extract');
  assert.equal(done2.skipped, 2, 'both colliding files are verify-once skipped on the second run (stable, not re-extracted every run)');

  console.log('KNOWLEDGE_EXTRACT_RECEIPT_KEY PASS · changed source re-extracted; stale replaced, none duplicated; colliding sourceIds skip stably (no thrash)');
}

main().catch((error) => { console.error(error); process.exit(1); });
