#!/usr/bin/env tsx
// Two provisioning-pipeline correctness fixes:
//  #5 the extractor must write to SOLOMON_EXTRACTED_DIR (the same path the provisioner + indexer read), not
//     always beside SOLOMON_CORPUS_DIR — else extraction "succeeds" onto one volume while indexing looks at
//     another and every field stays reported missing.
//  #6 a `provision --dry` (SOLOMON_CORPUS_DRY=1, propagated to the stage scripts) must do NO real work — no
//     extracted JSONL, no index shard — instead of downloading/extracting/indexing gigabytes.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const extractScript = resolve(here, '../../scripts/solomon-extract-knowledge.mjs');
const indexScript = resolve(here, '../../scripts/solomon-index-knowledge.mjs');
const CHUNK = 'This sentence is deliberately long enough to become a retrieval chunk of forty plus characters.';

function runNode(scriptPath: string, env: Record<string, string>, sqlite = false): void {
  execFileSync(process.execPath, sqlite ? ['--experimental-sqlite', scriptPath] : [scriptPath], { env: { ...process.env, ...env }, stdio: 'pipe' });
}

async function main(): Promise<void> {
  // #5 — SOLOMON_EXTRACTED_DIR is honored, not the corpus-adjacent default.
  const root = mkdtempSync(join(tmpdir(), 'solomon-pipeline-config-'));
  const corpus = join(root, 'sources');
  const separateExtracted = join(root, 'other-volume', 'extracted'); // deliberately NOT dirname(corpus)/extracted
  mkdirSync(join(corpus, 'classics'), { recursive: true });
  writeFileSync(join(corpus, 'classics', 'book.txt'), `Alpha content. ${CHUNK}`);
  runNode(extractScript, { SOLOMON_CORPUS_DIR: corpus, SOLOMON_EXTRACTED_DIR: separateExtracted });
  assert.ok(existsSync(join(separateExtracted, 'classics', 'extracted.jsonl')), 'extraction must write to SOLOMON_EXTRACTED_DIR (the path the indexer reads)');
  assert.equal(existsSync(join(root, 'extracted', 'classics', 'extracted.jsonl')), false, 'extraction must NOT use the corpus-adjacent path when SOLOMON_EXTRACTED_DIR is set');

  // #6 — a dry run writes nothing.
  const dryRoot = mkdtempSync(join(tmpdir(), 'solomon-pipeline-dry-'));
  const dryCorpus = join(dryRoot, 'sources');
  const dryExtracted = join(dryRoot, 'extracted');
  const dryIndex = join(dryRoot, 'index');
  mkdirSync(join(dryCorpus, 'classics'), { recursive: true });
  writeFileSync(join(dryCorpus, 'classics', 'book.txt'), `Beta content. ${CHUNK}`);
  const dryEnv = { SOLOMON_CORPUS_DIR: dryCorpus, SOLOMON_EXTRACTED_DIR: dryExtracted, SOLOMON_INDEX_DIR: dryIndex, SOLOMON_CORPUS_DRY: '1' };
  runNode(extractScript, dryEnv);
  assert.equal(existsSync(join(dryExtracted, 'classics', 'extracted.jsonl')), false, 'a dry extract must write no extracted JSONL');
  // Give the indexer something it WOULD index, and confirm it still writes no shard under the dry switch.
  mkdirSync(join(dryExtracted, 'classics'), { recursive: true });
  writeFileSync(join(dryExtracted, 'classics', 'extracted.jsonl'), `${JSON.stringify({ field: 'classics', sourceId: 'x', chunk: 0, text: CHUNK })}\n`);
  runNode(indexScript, dryEnv, true);
  const wroteShard = existsSync(dryIndex) && readdirSync(dryIndex).some((f) => f.endsWith('.db'));
  assert.equal(wroteShard, false, 'a dry index must write no shard');

  console.log('KNOWLEDGE_PIPELINE_CONFIG PASS · extraction honors SOLOMON_EXTRACTED_DIR; a dry run writes no extracted JSONL and no index shard');
}

main().catch((error) => { console.error(error); process.exit(1); });
