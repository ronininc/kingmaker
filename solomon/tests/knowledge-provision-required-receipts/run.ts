#!/usr/bin/env tsx
/**
 * KNOWLEDGE PROVISION — REQUIRED-CORPUS RECEIPTS (Codex 3827476918)
 *
 * A REQUIRED field (`language`) was reported PRESENT as long as SOME source built a nonempty shard — so a
 * MANDATORY corpus that was blocked/unconfirmed (its download skipped, exit 1 accepted) hid behind a shard
 * that OTHER language sources produced. The presence gate now also requires a RECEIPT for each mandatory
 * corpus (REQUIRED_CORPUS_RECEIPTS, written by the downloader only when that corpus's confirmed sources all
 * arrived). Enforced ONLY once the downloader has run (its .receipts dir exists), so direct/hermetic builds
 * keep the shard-existence gate.
 *
 *   KRR-01  no .receipts dir (direct build): a valid language shard ⇒ PRESENT (no regression)
 *   KRR-02  .receipts exists but the mandatory corpus receipt (kaikki-multilingual) is missing ⇒ NOT PRESENT,
 *           missingRequired names it — even though the language shard has chunks (the exact finding)
 *   KRR-03  add the mandatory corpus receipt ⇒ PRESENT again
 *
 * GATE SENSITIVITY: drop the missingRequired term from the PRESENT condition and KRR-02 flips to PRESENT.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/knowledge-provision-required-receipts/run.ts
 */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const root = mkdtempSync(join(tmpdir(), 'knowledge-required-receipts-'));
const indexDir = join(root, 'knowledge', 'index');
const sourcesDir = join(root, 'knowledge', 'sources');
const receiptsDir = join(sourcesDir, '.receipts');
mkdirSync(indexDir, { recursive: true });
mkdirSync(sourcesDir, { recursive: true });

// A minimal field contract: only `language` is non-optional, so the target set is exactly ['language'].
const contract = join(root, 'knowledge-fields.json');
writeFileSync(contract, JSON.stringify({ fields: [{ field: 'language', optional: false }] }), 'utf8');

// Build a REAL, usable language.db shard (FTS5 `chunks` with one row) so shardHasChunks() is true and the
// shard-existence gate would, on its own, report PRESENT.
function buildShard(field: string): void {
  const db = new DatabaseSync(join(indexDir, `${field}.db`));
  db.exec("CREATE VIRTUAL TABLE chunks USING fts5(text, title, sourceId UNINDEXED, chunkNo UNINDEXED, refs UNINDEXED, tokenize='unicode61 remove_diacritics 2');");
  db.prepare('INSERT INTO chunks(text, title, sourceId, chunkNo, refs) VALUES (?, ?, ?, ?, ?)')
    .run('a real language dictionary sense entry long enough to be indexed', 'entry', 'kaikki', 0, '[]');
  db.close();
}
buildShard('language');

const env = {
  ...process.env,
  SOLOMON_DATA_DIR: root,
  SOLOMON_INDEX_DIR: indexDir,
  SOLOMON_CORPUS_DIR: sourcesDir,
  SOLOMON_KNOWLEDGE_FIELDS: contract,
} as NodeJS.ProcessEnv;

async function main(): Promise<void> {
  const { knowledgeStatus } = await import('../../desktop/knowledge-provision.mjs');
  let passed = 0;
  const check = (label: string, cond: boolean, detail = ''): void => { assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`); console.log(`PASS ${label}`); passed += 1; };

  // KRR-01: no .receipts dir yet — the receipt gate is inactive, so a valid shard is PRESENT.
  const a = knowledgeStatus(env);
  check('KRR-01 direct build (no .receipts) with a valid language shard is PRESENT', a.state === 'PRESENT', `state=${a.state} missingRequired=${JSON.stringify(a.missingRequired)}`);

  // KRR-02: the downloader HAS run (.receipts exists) but the mandatory corpus receipt is absent — a
  // different language source's receipt is present, the shard has chunks, yet the state must NOT be PRESENT.
  mkdirSync(receiptsDir, { recursive: true });
  writeFileSync(join(receiptsDir, 'wiktionary-etymology.json'), JSON.stringify({ id: 'wiktionary-etymology', field: 'language' }), 'utf8');
  const b = knowledgeStatus(env);
  check('KRR-02 a blocked mandatory corpus (no kaikki receipt) is NOT reported PRESENT', b.state !== 'PRESENT', `state=${b.state}`);
  check('KRR-02b missingRequired names the absent mandatory corpus', Array.isArray(b.missingRequired) && b.missingRequired.includes('language:kaikki-multilingual'), `missingRequired=${JSON.stringify(b.missingRequired)}`);

  // KRR-03: once the mandatory corpus receipt lands, the library is PRESENT again.
  writeFileSync(join(receiptsDir, 'kaikki-multilingual.json'), JSON.stringify({ id: 'kaikki-multilingual', field: 'language' }), 'utf8');
  const c = knowledgeStatus(env);
  check('KRR-03 with the mandatory corpus receipt present, state is PRESENT', c.state === 'PRESENT', `state=${c.state} missingRequired=${JSON.stringify(c.missingRequired)}`);

  console.log(`\nKNOWLEDGE_PROVISION_REQUIRED_RECEIPTS PASS (${passed}/4)`);
  if (passed !== 4) process.exit(1);
}

main()
  .catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exitCode = 1; })
  .finally(() => { try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ } });
