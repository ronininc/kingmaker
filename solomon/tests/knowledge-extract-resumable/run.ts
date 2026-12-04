#!/usr/bin/env tsx
// Proves scripts/solomon-extract-knowledge.mjs is crash-safe / resumable: a source killed mid-extraction
// must leave NOTHING in the shared field JSONL, and a resumed run must write that source's chunks exactly
// once (no duplicated prefix). Before the staging→commit fix, makeSink streamed each chunk straight into
// the shared extracted.jsonl while the receipt lagged, so a mid-source kill orphaned a prefix that the next
// run re-appended — this test fails on step 1 (shared file non-empty after a crash) against that version.
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'solomon-extract-resume-'));
process.env.SOLOMON_CORPUS_DIR = join(root, 'sources');   // EXTRACTED = dirname(CORPUS)/extracted = root/extracted
const EXTRACTED = join(root, 'extracted');

async function main(): Promise<void> {
  const mod: any = await import('../../scripts/solomon-extract-knowledge.mjs');
  const makeSink = mod.makeSink;
  assert.equal(typeof makeSink, 'function', 'makeSink must be exported so the resumability invariant is unit-provable');

  const field = 'classics';
  const sourceId = 'homer_iliad';
  const outFile = join(EXTRACTED, field, 'extracted.jsonl');
  const para = 'A'.repeat(4000); // > MAX_CHUNK (3500) → each add() flushes one chunk

  // 1) Crash mid-source: extract several chunks, then die WITHOUT calling end() (no commit, no receipt).
  const crashed = makeSink(field, sourceId);
  crashed.add(para); crashed.add(para); crashed.add(para);
  const afterCrash = existsSync(outFile) ? readFileSync(outFile, 'utf8') : '';
  assert.equal(afterCrash, '', 'a crash before commit must leave the shared field JSONL empty — no orphaned prefix for the next run to duplicate');

  // 2) Resume: full extraction of the SAME source, completed with end().
  const resumed = makeSink(field, sourceId);
  resumed.add(para); resumed.add(para); resumed.add(para); resumed.add(para);
  const n: number = resumed.end();
  assert.ok(n >= 4, `resume must extract every chunk (got ${n})`);

  // 3) The shared JSONL holds exactly the resumed run's chunks, once — a clean 0..n-1 with no duplicates.
  const lines = readFileSync(outFile, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const chunkIdxs = lines.map((l) => l.chunk);
  assert.deepEqual(chunkIdxs, [...Array(n).keys()], `chunk indices must be a clean 0..${n - 1}; got ${JSON.stringify(chunkIdxs)}`);
  assert.equal(new Set(chunkIdxs).size, chunkIdxs.length, 'no duplicate chunk indices after crash + resume');
  assert.ok(lines.every((l) => l.sourceId === sourceId && l.field === field), 'every committed line carries the source provenance');

  console.log(`KNOWLEDGE_EXTRACT_RESUMABLE PASS · crash before commit left 0 orphans; resume wrote ${n} chunks once`);
}

main().catch((error) => { console.error(error); process.exit(1); });
