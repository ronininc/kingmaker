#!/usr/bin/env tsx
// Proves scripts/solomon-extract-knowledge.mjs reconciles VANISHED sources. When a previously-extracted
// corpus file is deleted (or renamed), its old chunks in the shared field JSONL and its receipt must be
// purged on the next field run — otherwise retrieval can cite content whose source no longer exists, and the
// receipt lingers so the source is never re-examined. Surviving sources must be untouched.
//
// The walk only sees CURRENT files, so before this fix a vanished source's records were never passed through
// removeSourceChunks(); they persisted forever. This test runs the actual script twice against a temp corpus,
// deleting one source between runs, and asserts the deleted source's chunks + receipt are gone while the
// survivor's remain.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, '../../scripts/solomon-extract-knowledge.mjs');
const root = mkdtempSync(join(tmpdir(), 'solomon-extract-vanished-'));
const field = 'classics';
const corpus = join(root, 'sources');
const keepSrc = join(corpus, field, 'keep.txt');
const goneSrc = join(corpus, field, 'gone.txt');
const extractedFile = join(root, 'extracted', field, 'extracted.jsonl');
const receipts = join(root, 'extracted', '.receipts');
// sourceIdFor slugifies the path relative to CORPUS/field: "keep.txt" -> "keep_txt", "gone.txt" -> "gone_txt".
const goneReceipt = join(receipts, `${field}__gone_txt.txt`);
const keepReceipt = join(receipts, `${field}__keep_txt.txt`);
mkdirSync(dirname(keepSrc), { recursive: true });

function run(): void {
  execFileSync(process.execPath, [script], { env: { ...process.env, SOLOMON_CORPUS_DIR: corpus }, stdio: 'pipe' });
}
function sourceIds(): string[] {
  return readFileSync(extractedFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).sourceId);
}

function main(): void {
  writeFileSync(keepSrc, 'Alpha keeper. The surviving inventory names forty two crates of olives shipped from Athens today.');
  writeFileSync(goneSrc, 'Beta doomed. This vanished source names ninety nine amphorae of wine bound for Rome by next spring.');
  run();
  assert.ok(existsSync(extractedFile), 'first extraction must write the field JSONL');
  let ids = new Set(sourceIds());
  assert.ok(ids.has('gone_txt'), 'the source we will delete must be present after the first run');
  assert.ok(ids.has('keep_txt'), 'the surviving source must be present after the first run');
  assert.ok(existsSync(goneReceipt), 'the deleted source must have a receipt after the first run');
  assert.ok(existsSync(keepReceipt), 'the surviving source must have a receipt after the first run');

  // The source vanishes (deleted / renamed away). Its records must be reconciled on the next run.
  rmSync(goneSrc);
  run();

  ids = new Set(sourceIds());
  assert.ok(!ids.has('gone_txt'), 'a vanished source\'s chunks must be purged from extracted.jsonl on the next run');
  assert.ok(!existsSync(goneReceipt), 'a vanished source\'s receipt must be deleted on the next run');
  assert.ok(ids.has('keep_txt'), 'the surviving source\'s chunks must be untouched');
  assert.ok(existsSync(keepReceipt), 'the surviving source\'s receipt must be untouched');

  console.log('EXTRACT_KNOWLEDGE_REMOVE_VANISHED PASS · deleted source chunks + receipt purged; survivor untouched');
}

main();
