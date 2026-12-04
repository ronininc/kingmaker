#!/usr/bin/env tsx
// CORPUS-FIRST COVERAGE BAR — "the library has this covered" (coverage FULL → no web lookup) must mean the
// library is actually ON the question, not that some passages share two of its words.
//
// The bug, observed live (sbench research/reasoning FAILs, 2026-09-25): every probe question reached FULL on
// off-topic passages and never asked the web —
//   - "tallest mountain in Arizona"  → the generic "Mountain" article + "Eucalyptus regnans" (tallest+mountain)
//   - "golden ratio"                 → Wendy Rogers / Trafalgar Square / Heinz Lieven, three chunks of the one
//                                      simplewiki DUMP counted as "one source hit hard"
//   - "how tall is the eiffel tower" → two FRUS diplomatic-archive volumes that mention it in passing
//   - "are you mature enough yet to be cloned into Kingmaker" → a Wiktionary entry matching you/enough/yet/still
// Three causes: STRONG was any 2 terms; coverage counted DUMPS not articles; function words were terms.
//
// Driven through researchCorpusFirst's `documents` seam so the predicate is exercised directly.
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { researchCorpusFirst, substantiveTerms } from '../../server/src/runtime/corpus-first-research.js';
import type { CorpusDocument } from '../../server/src/runtime/local-corpus.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const DUMP = 'corpus:encyclopedia:simplewiki_xml_bz2';
// Verification rejects bodies under 200 chars as too thin to be evidence; pad with neutral text that carries
// none of the probe questions' terms, so every fixture is a real VERIFIED passage (no vacuous pass).
const PAD = ' Reference material continues here so the document clears the minimum body size required of a usable reference rather than a fragment of one.';
function doc(sourceId: string, title: string, text: string): CorpusDocument {
  return { sourceId, title, text: text + PAD + PAD, origin: 'BOOTSTRAP' } as CorpusDocument;
}

async function main(): Promise<void> {
  const root = mkdtempSync(join(tmpdir(), 'solomon-corpus-bar-'));
  const env = { ...process.env, SOLOMON_CORPUS_LEDGER: join(root, 'ledger.json') } as NodeJS.ProcessEnv;
  const run = (query: string, documents: CorpusDocument[]) =>
    researchCorpusFirst({ query, tenantId: 'tenant-bar', env, documents });

  // ── 1. Two of three terms is not the question. ───────────────────────────────────────────────────────
  const mountain = 'Mount Everest is the tallest mountain on Earth. A mountain is a large landform; the tallest mountain ranges are young.';
  const arizona = await run('what is the tallest mountain in Arizona', [
    doc(DUMP, 'Mountain', mountain),
    doc(DUMP, 'Mountain', `${mountain} Some mountain chains run for thousands of kilometres.`),
    doc(DUMP, 'Mountain', `${mountain} The tallest mountain by base-to-peak is Mauna Kea.`),
    doc(DUMP, 'Eucalyptus regnans', 'Eucalyptus regnans is among the tallest trees and grows on mountain slopes.'),
  ]);
  check('the fixtures are real verified passages', arizona.passages.length === 4, `passages=${arizona.passages.length}`);
  check('tallest+mountain (no Arizona) does NOT reach FULL', arizona.coverage !== 'FULL', `coverage=${arizona.coverage}`);
  check('... so the web is still asked', arizona.networkNeeded === true);

  // ── 2. One dump is not one article. ─────────────────────────────────────────────────────────────────
  const offTopic = await run('what is the golden ratio', [
    doc(DUMP, 'Wendy Rogers (politician)', 'She won a golden award; the vote ratio was two to one.'),
    doc(DUMP, 'Trafalgar Square', 'The golden fountains sit at a ratio of height to width of three.'),
    doc(DUMP, 'Heinz Lieven', 'His golden years saw a win-loss ratio above average.'),
  ]);
  check('... all three verified', offTopic.passages.length === 3, `passages=${offTopic.passages.length}`);
  check('three chunks of three unrelated articles in one dump do NOT reach FULL', offTopic.coverage !== 'FULL',
    `coverage=${offTopic.coverage}`);

  // ── 3. The article that IS the subject still answers alone (the ~9s web fetch stays saved). ────────────
  const golden = await run('what is the golden ratio', [
    doc(DUMP, 'Golden ratio', 'The ratio is about 1.618 and is written with the Greek letter phi.'),
    doc(DUMP, 'Golden ratio', 'Two quantities are in this ratio if their ratio equals the ratio of their sum to the larger.'),
    doc(DUMP, 'Golden ratio', 'Artists have used the ratio in painting and architecture for centuries.'),
  ]);
  check('the "Golden ratio" article (3 chunks, subject in its title) reaches FULL', golden.coverage === 'FULL',
    `coverage=${golden.coverage}`);
  check('... and its title counts toward the passage matching "golden"',
    golden.passages.every((p) => p.matchedTerms.includes('golden')));

  // ── 4. Body-text coincidences in archives never settle a question alone. ─────────────────────────────
  const frus = 'The delegation, tall and formal, dined near the Eiffel Tower before the talks resumed at the tower annex.';
  const eiffel = await run('how tall is the eiffel tower', [
    doc('corpus:history:frus_volumes_frus1977_80v06_xml', 'frus volumes frus1977 80v06 xml', frus),
    doc('corpus:history:frus_volumes_frus1977_80v01_xml', 'frus volumes frus1977 80v01 xml', `${frus} Minutes follow.`),
  ]);
  check('... both archive passages carry every term', eiffel.passages.every((p) => p.matchedTerms.length === 3));
  check('two archive volumes matching every term in passing do NOT reach FULL', eiffel.coverage !== 'FULL',
    `coverage=${eiffel.coverage}`);

  // ── 5. On-topic passages lead. ──────────────────────────────────────────────────────────────────────
  const lead = await run('how tall is the eiffel tower', [
    doc('corpus:history:frus_volumes_frus1977_80v06_xml', 'frus volumes frus1977 80v06 xml', frus),
    doc(DUMP, 'Eiffel Tower', 'The Eiffel Tower in Paris was finished in 1889.'),
  ]);
  check('the title-anchored "Eiffel Tower" passage is ranked first', lead.passages[0]?.document.title === 'Eiffel Tower',
    `first=${lead.passages[0]?.document.title}`);

  // ── 6. Function words are not the subject. ─────────────────────────────────────────────────────────
  const terms = substantiveTerms("Solomon, are you mature enough yet to be cloned into Kingmaker? What's still missing?");
  check('function words are dropped from the query terms',
    !['you', 'enough', 'yet', 'into', 'still'].some((w) => terms.includes(w)), `terms=${terms.join(',')}`);
  check('... and the subject words are kept', ['solomon', 'kingmaker', 'cloned', 'mature'].every((w) => terms.includes(w)),
    `terms=${terms.join(',')}`);
  // A tenant's own documents keep the body-term bar: arbitrary titles are labels, not subjects.
  const tenant = await run('wholesale tomato case price', [
    doc('notes-a', 'Produce', 'Wholesale tomato case price averaged forty-one dollars.'),
    doc('notes-b', 'Market', 'The tomato case price at wholesale held steady this season.'),
  ]);
  check("a tenant's two on-question documents still reach FULL without title anchors", tenant.coverage === 'FULL',
    `coverage=${tenant.coverage}`);
  const wiktionary = await run("Solomon, are you mature enough yet to be cloned into Kingmaker? What's still missing?", [
    doc('corpus:language:enwiktionary_xml_bz2', '都無咧', 'People are already even tired enough, yet you still want people to work overtime.'),
  ]);
  check('a passage sharing only function words is not evidence at all', wiktionary.passages.length === 0,
    `passages=${wiktionary.passages.length}`);
  check('who/won questions lose "who"', !substantiveTerms('who won the 2022 world cup').includes('who'));

  console.log(`CORPUS_FIRST_COVERAGE_BAR PASS · ${passed} checks · FULL means the library is on the question`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
