#!/usr/bin/env tsx
// Proves scripts/solomon-extract-knowledge.mjs refuses to commit a partial JSONL source when a non-empty
// record is malformed/truncated. extractJsonl used to `catch { /* skip malformed line */ }`, so a corrupt
// record was silently dropped, the emitted prefix committed, and extractField wrote a receipt — every later
// resumable run then skipped the (size/mtime-changed) source as "unchanged" and permanently omitted the
// missing knowledge while the shard reported current. The fix throws on a parse failure (same abort policy
// as extractDump's CRC/truncation refusal): here a truncated trailing record makes extraction commit NOTHING
// and write NO receipt, so the source is retried rather than silently accepted.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, '../../scripts/solomon-extract-knowledge.mjs');
const root = mkdtempSync(join(tmpdir(), 'solomon-jsonl-integrity-'));
const field = 'world-history';
const corpus = join(root, 'sources');
mkdirSync(join(corpus, field), { recursive: true });
const jsonlPath = join(corpus, field, 'lex.jsonl');
const receiptPath = join(root, 'extracted', '.receipts', `${field}__lex_jsonl.txt`);
const extractedFile = join(root, 'extracted', field, 'extracted.jsonl');

// A valid first record, then a TRUNCATED second record (missing the closing braces) — exactly what a crash
// mid-write, or a corrupt download, leaves behind. The valid record is long enough to form a chunk.
const good = JSON.stringify({ word: 'Rome', senses: [{ glosses: ['the founding of the city is traditionally dated to seven hundred fifty three before the common era, a gloss deliberately long enough to become a retrieval chunk'] }] });
const truncated = '{"word":"Carthage","senses":[{"glosses":["a rival city whose record was cut off mid-writ';
writeFileSync(jsonlPath, good + '\n' + truncated + '\n', 'utf8');

async function main(): Promise<void> {
  // The script processes every field/source under SOLOMON_CORPUS_DIR; a malformed record must abort THIS source.
  execFileSync(process.execPath, [script], { env: { ...process.env, SOLOMON_CORPUS_DIR: corpus }, stdio: 'pipe' });
  assert.equal(existsSync(receiptPath), false, 'a malformed JSONL record must NOT write a receipt — else the truncated source is skipped forever as "done"');
  const committed = existsSync(extractedFile) ? readFileSync(extractedFile, 'utf8').trim() : '';
  assert.equal(committed, '', 'a malformed JSONL record must not commit a partial source to the shared field JSONL');
  console.log('KNOWLEDGE_EXTRACT_JSONL_INTEGRITY PASS · a malformed/truncated JSONL record commits nothing and writes no receipt (source retried, not silently omitted)');
}

main().catch((error) => { console.error(error); process.exit(1); });
