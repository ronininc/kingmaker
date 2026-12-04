#!/usr/bin/env tsx
// SPECIFIC-FACT SUBJECT GATE — a specific-fact answer may only be built from evidence that mentions every
// subject word of the question.
//
// The bug, observed live (sbench research FAIL sb-muinvi97-8jb1, 2026-09-26): "what is the tallest mountain
// in Arizona" read pages about the trans-Neptunian object 307261 Máni and its 25 km peak. Every figure in
// the phrased answer was on those pages, so the specifics check admitted it, and it shipped as "The
// tallest mountain in Arizona is a 25 km tall mountain-like peak". No page read said "Arizona". A
// fraction-of-terms floor would pass it too (tallest + mountain = 67%).
//
// Driven through the real buildGroundedInformationalResult with an injected grounder — no network, no model.
import assert from 'node:assert/strict';
import { buildGroundedInformationalResult, missingSubjectTerms } from '../../server/src/intelligence/informational-engine.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

const CLASSIFICATION = { type: 'INFORMATIONAL', confidence: 0.8, signals: [] } as never;
const OPTIONS = { forceRefresh: true, palaceRecall: async () => ({ entries: [], invoked: true }) };
const grounded = (query: string, passages: Array<{ text: string; url: string; title: string }>) => async () => ({
  grounded: true, query, passages: passages.map((p) => ({ ...p, score: 5 })),
  sources: passages.map((p) => ({ url: p.url, title: p.title })),
  injectionWarnings: [], unread: [], searchProvider: 'test', compiledSearchQuery: query, searchKeywords: [],
  counterQueries: [], counterHitsRejected: 0, sourceMix: 'test', searchedForCounterEvidence: false,
}) as never;
const ask = (query: string, passages: Array<{ text: string; url: string; title: string }>) =>
  buildGroundedInformationalResult({ tenantId: 't1', userId: 'u1', query } as never, CLASSIFICATION, grounded(query, passages), OPTIONS);

async function main(): Promise<void> {
  // ── 1. The live failure: off-subject pages never become the answer. ──────────────────────────────────
  const mani = await ask('what is the tallest mountain in Arizona', [
    { title: '307261 Máni', url: 'https://en.wikipedia.org/wiki/307261_M%C3%A1ni', text: 'A 25 km tall mountain-like peak was detected via an occultation, one of the tallest known mountains in the Solar System.' },
    { title: 'List of tallest mountains in the Solar System', url: 'https://en.wikipedia.org/wiki/List_of_tallest_mountains_in_the_Solar_System', text: 'Olympus Mons on Mars is the tallest mountain in the Solar System at about 22 km.' },
  ]);
  check('an answer is NOT built from pages that never mention Arizona', !/25 km|22 km|Olympus/i.test(mani.executiveSummary), mani.executiveSummary);
  check('... and the reply says which subject word was missing', /never mention "arizona"/i.test(mani.executiveSummary), mani.executiveSummary);

  // ── 1b. Nor from a union of pages that each cover a fragment (the live Wikipedia results). ─────────
  const union = await ask('what is the tallest mountain in Arizona', [
    { title: 'List of tallest mountains in the Solar System', url: 'https://en.wikipedia.org/wiki/List_of_tallest_mountains_in_the_Solar_System', text: 'A 25 km tall mountain-like peak was detected via an occultation on 307261 Máni.' },
    { title: 'List of tallest buildings in Arizona', url: 'https://en.wikipedia.org/wiki/List_of_tallest_buildings_in_Arizona', text: 'It held the title of tallest building in Arizona for four years.' },
  ]);
  check('"mountain" from one page and "Arizona" from another is not coverage',
    /never mention/i.test(union.executiveSummary) && !/25 km/.test(union.executiveSummary), union.executiveSummary);

  // ── 2. On-subject evidence still answers. ────────────────────────────────────────────────────────────
  const humphreys = await ask('what is the tallest mountain in Arizona', [
    { title: 'Humphreys Peak', url: 'https://en.wikipedia.org/wiki/Humphreys_Peak', text: 'Humphreys Peak is the tallest mountain in Arizona, with an elevation of 12,633 feet (3,851 m).' },
  ]);
  check('evidence that names Arizona still answers', /12,633/.test(humphreys.executiveSummary), humphreys.executiveSummary);

  // ── 3. Freshness words are not subject words. ───────────────────────────────────────────────────────
  check('"current" is not required to appear in the evidence',
    missingSubjectTerms("what's the current population of Phoenix, Arizona?", [{ text: 'Phoenix, Arizona had an estimated population of 1,665,481 in July 2025.' }]).length === 0);

  // ── 3b. The asked DIMENSION is not a subject word: "length 2,737 m" answers "how long", "highest point in
  // Arizona" answers "tallest mountain in Arizona".
  check('"long" need not appear for "how long is the golden gate bridge"',
    missingSubjectTerms('how long is the golden gate bridge', [{ title: 'Golden Gate Bridge', text: 'The total length of the Golden Gate Bridge is 8,981 feet (2,737 m).' }]).length === 0);
  check('"tallest" need not appear when the page says "highest point"',
    missingSubjectTerms('what is the tallest mountain in Arizona', [{ title: 'Humphreys Peak', text: 'Humphreys Peak is the highest natural point in Arizona, a mountain of 12,633 feet.' }]).length === 0);

  // ── 4. The page title counts: a sentence on the "Eiffel Tower" page need not repeat the name. ────────────
  check('a passage title carries its subject',
    missingSubjectTerms('how tall is the eiffel tower', [{ title: 'Eiffel Tower', text: 'The tower is 330 metres (1,083 ft) tall.' }]).length === 0);

  // ── 5. Only specific-fact lookups are gated; a general explainer is not. ─────────────────────────────
  const explainer = await ask('tell me about mountains in the solar system', [
    { title: 'List of tallest mountains in the Solar System', url: 'https://en.wikipedia.org/wiki/List_of_tallest_mountains_in_the_Solar_System', text: 'Olympus Mons on Mars is the tallest mountain in the Solar System at about 22 km.' },
  ]);
  check('a non-specific question is not refused by the gate', !/never mention/i.test(explainer.executiveSummary), explainer.executiveSummary);

  console.log(`SPECIFIC_FACT_SUBJECT_GATE PASS · ${passed} checks · a specific fact is answered only from evidence about its subject`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
