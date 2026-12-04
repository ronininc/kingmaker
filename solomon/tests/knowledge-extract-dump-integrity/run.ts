#!/usr/bin/env tsx
// Proves scripts/solomon-extract-knowledge.mjs refuses to commit a partial MediaWiki dump when the
// decompressor fails. extractDump streams bzcat/gzcat; a CRC/truncation error emits a partial dump then
// exits NON-ZERO, but the old code just let the stdout iterator end, committed the emitted prefix, and let
// extractField write a receipt — so every later resumable run skipped the source and permanently omitted the
// rest of the corpus while reporting success. The fix awaits the child exit and commits only on a clean exit
// (or a handled cap break). Here: a truncated .xml.gz makes gzcat exit non-zero → no receipt, nothing committed.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const script = resolve(here, '../../scripts/solomon-extract-knowledge.mjs');
const root = mkdtempSync(join(tmpdir(), 'solomon-dump-integrity-'));
const field = 'world-history';
const corpus = join(root, 'sources');
mkdirSync(join(corpus, field), { recursive: true });
const dumpPath = join(corpus, field, 'dump.xml.gz');
const receiptPath = join(root, 'extracted', '.receipts', `${field}__dump_xml_gz.txt`);
const extractedFile = join(root, 'extracted', field, 'extracted.jsonl');

// Valid dump body: one main-namespace page whose text is long enough to form a chunk.
const xml = `<mediawiki>
<page><ns>0</ns><title>Rome</title><revision><text>The founding of the city is traditionally dated to seven hundred fifty three before the common era, a sentence deliberately long enough to become a retrieval chunk.</text></revision></page>
</mediawiki>
`;
const gz = gzipSync(Buffer.from(xml, 'utf8'));
// Drop the trailing bytes (CRC/ISIZE trailer + a little body) so gzcat decompresses a prefix then exits
// non-zero on the unexpected EOF — the exact "partial dump, error after" case the fix must reject.
writeFileSync(dumpPath, gz.subarray(0, gz.length - 12));

async function main(): Promise<void> {
  execFileSync(process.execPath, [script], { env: { ...process.env, SOLOMON_CORPUS_DIR: corpus }, stdio: 'pipe' });
  assert.equal(existsSync(receiptPath), false, 'a failed decompression must NOT write a receipt — else the truncated source is skipped forever as "done"');
  const committed = existsSync(extractedFile) ? readFileSync(extractedFile, 'utf8').trim() : '';
  assert.equal(committed, '', 'a failed decompression must not commit a partial dump to the shared field JSONL');
  console.log('KNOWLEDGE_EXTRACT_DUMP_INTEGRITY PASS · a CRC/truncation error commits nothing and writes no receipt (source retried, not silently omitted)');
}

main().catch((error) => { console.error(error); process.exit(1); });
