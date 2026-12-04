#!/usr/bin/env tsx
// Proves scripts/solomon-extract-knowledge.mjs stages a changed source's replacement BEFORE it drops the
// previously-valid chunks (stage → drop-old → commit), so a failed re-extraction never destroys good data.
//
// The bug: when a source changed at the same path, extractField removed its old chunks from the shared field
// JSONL FIRST and only then ran the replacement extraction. If that extraction failed (a corrupt/truncated
// dump makes gzcat exit non-zero and extractDump throws), the old chunks were already gone — no receipt was
// written, so the source was retried, but the good data was lost and the indexer rebuilt the shard with the
// source silently missing until a future extraction happened to succeed.
//
// The fix: extraction stages the fresh chunks into a private .part first; only AFTER it succeeds does
// extractField drop the old chunks and commit the new ones. On failure the old chunks stay in place and no
// (misleading) receipt is written.
//
// Scenario here: run 1 extracts a VALID dump (chunk committed + receipt written). Run 2 replaces the SAME
// path with a TRUNCATED dump whose decompression fails. Assert the run-1 chunk is still present and the
// receipt still points at the valid version — the failed replacement changed nothing.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, '../../scripts/solomon-extract-knowledge.mjs');
const root = mkdtempSync(join(tmpdir(), 'solomon-extract-stage-'));
const field = 'world-history';
const corpus = join(root, 'sources');
mkdirSync(join(corpus, field), { recursive: true });
const dumpPath = join(corpus, field, 'dump.xml.gz');
const receiptPath = join(root, 'extracted', '.receipts', `${field}__dump_xml_gz.txt`);
const extractedFile = join(root, 'extracted', field, 'extracted.jsonl');

// A distinctive sentence so we can prove THIS chunk survives the failed replacement.
const MARKER = 'PRIOR_VALID_CHUNK_MARKER_9f2a founding of the city is traditionally dated to the eighth century before the common era, a sentence deliberately long enough to become a retrieval chunk.';
const validXml = `<mediawiki>
<page><ns>0</ns><title>Rome</title><revision><text>${MARKER}</text></revision></page>
</mediawiki>
`;

function runCli(): void {
  execFileSync(process.execPath, [script], { env: { ...process.env, SOLOMON_CORPUS_DIR: corpus }, stdio: 'pipe' });
}

async function main(): Promise<void> {
  // ── Run 1: a valid dump → one committed chunk + a receipt. ──────────────────────────────────────────
  writeFileSync(dumpPath, gzipSync(Buffer.from(validXml, 'utf8')));
  runCli();
  assert.equal(existsSync(extractedFile), true, 'run 1 must commit the valid source to the shared field JSONL');
  const afterRun1 = readFileSync(extractedFile, 'utf8');
  assert.ok(afterRun1.includes(MARKER), 'run 1 must extract the source chunk into the shared JSONL');
  assert.equal(existsSync(receiptPath), true, 'run 1 must write a receipt for the extracted source');
  const receiptRun1 = readFileSync(receiptPath, 'utf8');

  // ── Run 2: replace the SAME path with a truncated dump whose decompression fails. ───────────────────
  // Dropping the trailing bytes makes gzcat emit a partial prefix then exit non-zero, so extractDump throws
  // — the exact "changed source, replacement extraction fails" case. size differs from run 1, so verify-once
  // treats it as a genuine change (not a skip).
  const gz = gzipSync(Buffer.from(validXml + '<!-- more bytes so the truncation still differs in size -->', 'utf8'));
  writeFileSync(dumpPath, gz.subarray(0, gz.length - 12));
  runCli(); // the per-source failure is caught inside the CLI; the process itself exits 0

  // The previously-valid chunks must NOT have been deleted by the failed replacement.
  assert.equal(existsSync(extractedFile), true, 'a failed replacement must not remove the shared field JSONL');
  const afterRun2 = readFileSync(extractedFile, 'utf8');
  assert.ok(
    afterRun2.includes(MARKER),
    'a changed source whose replacement extraction FAILS must leave the previously-valid chunks in place — ' +
    'they must not be dropped before the replacement succeeds',
  );

  // And the failure must not have written a misleading receipt claiming the corrupt version was extracted:
  // the receipt still points at the run-1 valid version, so the source is retried rather than reported done.
  assert.equal(existsSync(receiptPath), true, 'the receipt for the still-valid chunks must remain');
  assert.equal(
    readFileSync(receiptPath, 'utf8'),
    receiptRun1,
    'a failed replacement must NOT overwrite the receipt — else the source is reported current while the shard lost it',
  );

  console.log('EXTRACT_KNOWLEDGE_STAGE PASS · a failed replacement leaves the prior chunks intact and writes no misleading receipt (stage → drop-old → commit)');
}

main().catch((error) => { console.error(error); process.exit(1); });
