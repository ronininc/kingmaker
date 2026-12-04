#!/usr/bin/env tsx
// Proves the staging→commit merge is crash-safe DURING the multi-block append, not only before it. If a run
// is killed while folding a source's staging file into the shared field JSONL, the JSONL holds a partial
// appended prefix with no receipt; the previous resumability fix only covered a crash BEFORE end(). Now end()
// records the pre-merge byte offset in a `.offset` marker, and recoverPartialMerge (run at the start of the
// field) truncates the JSONL back to that offset — so a re-extract does not append the source's chunks a
// second time and duplicate the prefix.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'solomon-merge-recovery-'));
process.env.SOLOMON_CORPUS_DIR = join(root, 'sources'); // EXTRACTED = root/extracted
const field = 'classics';
const fieldDir = join(root, 'extracted', field);
const stagingDir = join(fieldDir, '.staging');
const out = join(fieldDir, 'extracted.jsonl');

function chunkCount(sourceId: string): number {
  if (!existsSync(out)) return 0;
  return readFileSync(out, 'utf8').trim().split('\n').filter(Boolean)
    .map((l) => { try { return JSON.parse(l); } catch { return {}; } })
    .filter((o: any) => o.sourceId === sourceId).length;
}

async function main(): Promise<void> {
  const mod: any = await import('../../scripts/solomon-extract-knowledge.mjs');
  const { makeSink, recoverPartialMerge } = mod;
  assert.equal(typeof recoverPartialMerge, 'function', 'recoverPartialMerge must be exported');
  mkdirSync(stagingDir, { recursive: true });

  // A prior COMPLETED source's chunk is already committed (it has a receipt in a real run; here just its bytes).
  const priorLine = JSON.stringify({ field, sourceId: 'prior', chunk: 0, text: 'A completed earlier source that must be preserved intact through recovery.' }) + '\n';
  writeFileSync(out, priorLine);
  const preSize = statSync(out).size;

  // Simulate a crash DURING the merge of source "dump": its FIRST chunk was fully appended before the kill,
  // and the `.offset` marker records where that append began. No receipt was written for "dump" — so without
  // recovery the re-run would append dump's chunks again and DUPLICATE this already-written chunk.
  const partialChunk = JSON.stringify({ field, sourceId: 'dump', chunk: 0, text: 'the first dump chunk the killed merge already appended before dying' }) + '\n';
  writeFileSync(out, priorLine + partialChunk);
  writeFileSync(join(stagingDir, 'dump.offset'), String(preSize));
  assert.ok(statSync(out).size > preSize, 'precondition: the JSONL has a partial append past the pre-merge offset');

  // Recovery: truncate the partial away.
  recoverPartialMerge(field);
  assert.equal(readFileSync(out, 'utf8'), priorLine, 'recovery truncates the partial append back to the pre-merge offset, preserving the prior source');
  assert.equal(existsSync(join(stagingDir, 'dump.offset')), false, 'the offset marker is cleared after recovery');

  // Now re-extract "dump" for real: its chunks must land exactly ONCE, appended after the prior content.
  const sink = makeSink(field, 'dump');
  sink.add('The dump is re-extracted after recovery and this sentence is long enough to form a single retrieval chunk.');
  const n = sink.end();
  assert.ok(n >= 1, 're-extraction produced the source chunk');
  assert.equal(chunkCount('dump'), 1, 'the re-extracted source appears exactly once — the crashed partial was not duplicated');
  assert.equal(chunkCount('prior'), 1, 'the prior completed source is still present exactly once');

  console.log('KNOWLEDGE_EXTRACT_MERGE_RECOVERY PASS · a crash during the staging→commit append is truncated back on recovery; the re-extract does not duplicate the partial prefix');
}

main().catch((error) => { console.error(error); process.exit(1); });
