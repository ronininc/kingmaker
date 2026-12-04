#!/usr/bin/env tsx
// KNOWLEDGE DATA ROUTING — when no keyword trigger names a field, the library's own term statistics pick
// the shards, and untitled library passages can reach coverage only by carrying every subject term.
//
// Live failures this locks down (packaged app, 2026-09-27, real 39 GB library):
//  - "What happens to Hector at the end of the Iliad?" matched no trigger, swept all fifteen shards in
//    5-13s, and an encyclopedia chunk matching "happens"/"end" ranked first.
//  - Twelve of fifteen shards store chunks without titles, so title-anchored coverage could never pass
//    for them: the library answered nothing from classics, philosophy, history, software...
//  - "Sermon on the Mount" must still reach the encyclopedia's own article, which concentration alone
//    never nominates (a general shard spreads any one word thin).
// Built with the real indexer (scripts/solomon-index-knowledge.mjs) over synthetic shards.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { profileQueryTerms, dataRoutedFields, queryKnowledge, availableFields } from '../../server/src/runtime/knowledge-index.js';
import { researchCorpusFirst } from '../../server/src/runtime/corpus-first-research.js';

const here = dirname(fileURLToPath(import.meta.url));
const indexScript = resolve(here, '../../scripts/solomon-index-knowledge.mjs');
let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const FILLER = 'The record continues with ordinary material about weather harvests roads markets letters and travel. ';
function shard(field: string, rows: Array<{ sourceId: string; text: string; title?: string }>, size = 1200): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = rows.map((r, i) => ({ field, chunk: i, ...r }));
  // Pad to a realistic shard size; every 40th chunk says "what happens at the end" (2.5% density),
  // so "happens" and "end" are COMMON across every substantial shard.
  for (let i = out.length; i < size; i += 1) {
    const common = i % 40 === 0 ? ' What happens at the end of the day is recorded here. ' : ' ';
    out.push({ field, chunk: i, sourceId: `${field}-pad-${i % 97}`, text: `${FILLER}${common}${FILLER}Entry ${field} ${i}.` });
  }
  return out;
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'solomon-kb-data-routing-'));
  const extracted = join(root, 'extracted');
  const indexPath = join(root, 'index');
  const iliad = 'In the Iliad Hector, prince of Troy, is slain by Achilles, who drags his body around the walls; the Iliad closes with the funeral of Hector after Priam ransoms him. ';
  const fields: Record<string, Array<Record<string, unknown>>> = {
    // Untitled, like 12 of the 15 real shards. Two distinct sources carry BOTH subject terms.
    classics: shard('classics', [
      ...[0, 1, 2].map((n) => ({ sourceId: 'homer-iliad-murray', text: `${iliad}${FILLER}Book ${24 - n}.` })),
      ...[0, 1].map((n) => ({ sourceId: 'homer-iliad-butler', text: `${iliad}${FILLER}Butler prose, part ${n}.` })),
      // One subject term alone: must never anchor coverage for a Hector-AND-Troy-archives question.
      { sourceId: 'misc-hector', text: `${FILLER}A later chronicle names a merchant called Hector who kept a shop.` },
    ]),
    // Titled general reference: the article about the subject lives here.
    encyclopedia: shard('encyclopedia', [
      { sourceId: 'simplewiki', title: 'Sermon on the Mount', text: `The Sermon on the Mount is a collection of teachings in the Gospel of Matthew, including the Beatitudes. ${FILLER}` },
    ]),
    // "sermon" is DENSER here (collections of sermons), which is why concentration alone picked it.
    'primary-documents': shard('primary-documents', Array.from({ length: 40 }, (_, i) => ({ sourceId: `sermons-${i}`, title: `A Sermon Preached ${1700 + i}`, text: `This sermon was preached on a feast day. ${FILLER}` }))),
    history: shard('history', []),
    software: shard('software', []),
    language: shard('language', []),
  };
  for (const [field, rows] of Object.entries(fields)) {
    mkdirSync(join(extracted, field), { recursive: true });
    writeFileSync(join(extracted, field, 'extracted.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n');
  }
  execFileSync(process.execPath, ['--experimental-sqlite', indexScript], {
    env: { ...process.env, SOLOMON_EXTRACTED_DIR: extracted, SOLOMON_INDEX_DIR: indexPath }, stdio: 'pipe' });
  const env = { ...process.env, SOLOMON_INDEX_DIR: indexPath, SOLOMON_CORPUS_DIR: join(root, 'none'),
    SOLOMON_CORPUS_LEDGER: join(root, 'ledger.json'), SOLOMON_KNOWLEDGE_FIELDS: '' } as NodeJS.ProcessEnv;
  check('six shards installed', availableFields(env).length === 6, JSON.stringify(availableFields(env)));

  const hectorQ = 'What happens to Hector at the end of the Iliad?';
  const profile = profileQueryTerms(hectorQ, env);
  check('subject terms are the rare words (hector, iliad)', JSON.stringify(profile.subject) === JSON.stringify(['hector', 'iliad']), JSON.stringify(profile));
  check('filler spread across many shards is COMMON (happens, end)', ['happens', 'end'].every((t) => profile.common.includes(t)), JSON.stringify(profile.common));

  const routed = dataRoutedFields(hectorQ, env);
  check('no trigger: the library routes Hector to classics only', JSON.stringify(routed) === JSON.stringify(['classics']), JSON.stringify(routed));
  const hits = queryKnowledge({ query: hectorQ, env, limit: 5 });
  check('top hits carry both subject terms, none from filler shards', hits.length > 0 && hits.every((h) => h.field === 'classics') && /hector/i.test(hits[0]!.text) && /iliad/i.test(hits[0]!.text),
    JSON.stringify(hits.map((h) => [h.field, h.sourceId])));

  const hector = await researchCorpusFirst({ query: hectorQ, tenantId: 'tenant-kb-routing', env });
  check('untitled library passages reach FULL on every subject term from two sources', hector.coverage === 'FULL',
    `coverage=${hector.coverage} subject=${JSON.stringify(hector.subjectTerms)}`);

  const split = await researchCorpusFirst({ query: 'Which merchant named Hector kept archives in Carthage?', tenantId: 'tenant-kb-routing', env });
  check('a subject term missing from every passage never reaches FULL', split.coverage !== 'FULL', `coverage=${split.coverage}`);

  const sermonRouted = dataRoutedFields('What is the Sermon on the Mount?', env);
  check('an article titled for the question routes its shard first (encyclopedia)', sermonRouted[0] === 'encyclopedia', JSON.stringify(sermonRouted));
  const sermon = queryKnowledge({ query: 'What is the Sermon on the Mount?', env, limit: 3 });
  check('the titled article is the top hit', sermon[0]?.title === 'Sermon on the Mount', JSON.stringify(sermon.map((h) => h.title)));

  const noSubject = profileQueryTerms('What happens at the end?', env);
  check('a question of only common words has no subject, so the full sweep still runs', noSubject.subject.length === 0 && dataRoutedFields('What happens at the end?', env).length === 0,
    JSON.stringify(noSubject));

  console.log(`KNOWLEDGE_DATA_ROUTING PASS · ${passed} checks · data-routed shards, subject-anchored coverage, titled articles kept, filler sweeps unchanged`);
}

main().catch((error) => { console.error(error); process.exit(1); });
