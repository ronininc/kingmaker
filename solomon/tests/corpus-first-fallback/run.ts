#!/usr/bin/env tsx
// CORPUS-FIRST FALLBACK GATE — an installed index that returns ZERO hits must NOT
// dump the whole raw corpus as the answer basis.
//
// The bug: researchCorpusFirst chose docs as
//   indexed.length ? [...uploads, ...indexed] : corpusDocuments(tenant, env)
// so when a PROVISIONED index simply routed a question to zero chunks, the else
// branch swept the entire raw-file corpus back in — turning a genuine index miss
// into "every unrelated bootstrapped file is now evidence". The raw-file walk is
// the fallback for having NO index at all, not for a query the index didn't match.
//
// The fix gates the raw fallback on availableFields(env).length === 0 (no shard
// installed anywhere). With a shard present but zero hits, docs is the tenant's
// own uploads only (here: none), and the network is asked for the rest.
//
// This test builds a real FTS shard about the Iliad (installed index), seeds the
// raw corpus with a photosynthesis document that WOULD match the query, then asks
// a photosynthesis question the shard cannot answer. The raw photosynthesis
// document must appear NOWHERE in the result — not as a passage, not as skipped.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { researchCorpusFirst } from '../../server/src/runtime/corpus-first-research.js';
import { availableFields, queryKnowledgeAsCorpusDocuments } from '../../server/src/runtime/knowledge-index.js';
import { bootstrappedDocuments } from '../../server/src/runtime/local-corpus.js';

const here = dirname(fileURLToPath(import.meta.url));
const indexScript = resolve(here, '../../scripts/solomon-index-knowledge.mjs');

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'solomon-corpus-fallback-'));
  const extracted = join(root, 'extracted');
  const indexPath = join(root, 'index');
  const corpus = join(root, 'corpus');
  const ledger = join(root, 'ledger.json');

  // 1) Build a REAL installed shard about the Iliad — nothing to do with photosynthesis.
  const field = 'classics';
  mkdirSync(join(extracted, field), { recursive: true });
  writeFileSync(join(extracted, field, 'extracted.jsonl'),
    [{ field, sourceId: 'iliad', chunk: 0, text: 'The Iliad narrates the wrath of Achilles before the walls of Troy.' },
     { field, sourceId: 'odyssey', chunk: 1, text: 'The Odyssey follows the long sea return of Odysseus to Ithaca.' }]
      .map((o) => JSON.stringify(o)).join('\n') + '\n');
  const buildEnv = { ...process.env, SOLOMON_EXTRACTED_DIR: extracted, SOLOMON_INDEX_DIR: indexPath };
  execFileSync(process.execPath, ['--experimental-sqlite', indexScript], { env: buildEnv, stdio: 'pipe' });

  // 2) Seed the RAW corpus with a photosynthesis document that WOULD match the query.
  const rawTitle = 'Photosynthesis Overview';
  mkdirSync(join(corpus, 'science'), { recursive: true });
  writeFileSync(join(corpus, 'science', 'Photosynthesis Overview.txt'),
    'Photosynthesis is the process by which a chloroplast in a plant cell captures light. '
    + 'The light reaction inside the chloroplast splits water and the plant stores the energy as sugar. '
    + 'Photosynthesis and the chloroplast together let the plant turn sunlight and carbon dioxide into food, '
    + 'and this photosynthesis summary is long enough to clear the reference minimum-length bar comfortably.');

  const env = {
    ...process.env,
    SOLOMON_INDEX_DIR: indexPath,
    SOLOMON_CORPUS_DIR: corpus,
    SOLOMON_CORPUS_LEDGER: ledger,
    SOLOMON_KNOWLEDGE_FIELDS: '',
  } as NodeJS.ProcessEnv;

  const query = 'photosynthesis chloroplast light reaction';

  // Preconditions: an index IS installed, the index returns ZERO hits for this query,
  // and the raw corpus DOES contain a matching document (so the old code would use it).
  check('an index is installed (availableFields non-empty)', availableFields(env).length >= 1,
    `fields=${JSON.stringify(availableFields(env))}`);
  const indexed = queryKnowledgeAsCorpusDocuments({ query, env, limit: 40 });
  check('the installed index returns zero hits for this query', indexed.length === 0,
    `indexed=${indexed.length}`);
  const raw = bootstrappedDocuments(env);
  check('the raw corpus contains the photosynthesis document', raw.some((d) => d.title === rawTitle),
    `raw titles=${JSON.stringify(raw.map((d) => d.title))}`);

  // The behaviour under test: with an installed-but-zero-hit index, the raw corpus is NOT the answer basis.
  const result = await researchCorpusFirst({ query, tenantId: 'tenant-fallback', env });

  const inPassages = result.passages.some((p) => p.document.title === rawTitle);
  const inSkipped = result.skipped.some((s) => s.title === rawTitle);
  check('the raw corpus document is NOT used as a passage', !inPassages,
    `passages=${JSON.stringify(result.passages.map((p) => p.document.title))}`);
  check('the raw corpus document is NOT surfaced as skipped', !inSkipped,
    `skipped=${JSON.stringify(result.skipped.map((s) => s.title))}`);
  check('with no in-corpus coverage the network is still asked', result.networkNeeded === true,
    `coverage=${result.coverage}`);

  console.log(`CORPUS_FIRST_FALLBACK PASS · ${passed} checks · an installed-but-zero-hit index does not dump the raw corpus`);
}

main().catch((error) => { console.error(error); process.exit(1); });
