import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { composeExtractiveAnswer, answerAffinity } from '../../server/src/intelligence/reasoning-scaffold';
import { parseSuperlativeAsk, superlativeAffinity, superlativeRestatedQuery } from '../../server/src/intelligence/superlative-question';
import { wikidataProvider } from '../../server/src/runtime/factual-retrieval-providers';

// sbench 2026-09-26/27 graded research FAILs: "who won the 2022 world cup" answered with the cricket T20
// and later with a round-of-16 result; "what is the tallest mountain in Arizona" answered with Sugarloaf
// Mountain ("tallest peak in the … Hummingbird Springs Wilderness") plus Máni and Olympus Mons.
// Fixtures are the REAL passages the live grounder returned for those questions.
const HERE = dirname(fileURLToPath(import.meta.url));
const fixture = (name: string) => JSON.parse(readFileSync(join(HERE, 'fixtures', name), 'utf8'));
const compose = (f: { q: string; passages: unknown[] }) => composeExtractiveAnswer({ question: f.q, passages: f.passages } as never);
let passed = 0;
const pass = (name: string) => { passed += 1; console.log(`PASS ${name}`); };

for (const name of ['who-won-2022-world-cup.a.json', 'who-won-2022-world-cup.b.json']) {
  const out = compose(fixture(name));
  assert.ok(out && /^Argentina were crowned the champions/.test(out.answer), `${name}: ${out?.answer}`);
}
pass('RFE-01 who won the 2022 world cup → the sentence that crowns Argentina, on both live passage sets');

{
  const q = 'who won the 2022 world cup';
  const decisive = answerAffinity(q, 'Argentina were crowned the champions after winning the final against the title holder France 4–2 on penalties.');
  for (const s of [
    'England won the group, winning two games and drawing the other.',
    'The United Arab Emirates won the Global Qualifier A to be placed in Group A.',
    'Ecuador beat host nation Qatar 2–0 in the tournament\'s opening match.',
    'Despite Harry Kane scoring a penalty for England, it was not enough to beat France, who won 2–1.',
    'The other World Cup winners are Germany and Italy, with four titles each; Argentina, with three titles.',
    'As defending champions, France also entered the 2022 World Cup as one of the favourites to win.',
    'It was the second time that a team won the tournament after losing their opening match.',
  ]) assert.ok(answerAffinity(q, s) < decisive, `should rank below the decisive result: ${s}`);
  pass('RFE-02 stage wins, scorelines, all-time tallies, expectations and generic subjects rank below the title result');
}

{
  const a = parseSuperlativeAsk('what is the tallest mountain in Arizona')!;
  assert.deepEqual([a.superlative, a.kind, a.scope], ['tallest', 'mountain', 'arizona']);
  assert.ok(superlativeAffinity(a, 'Humphreys Peak is the highest natural point in the state of Arizona, with an elevation of 12,637 feet.') > 0);
  assert.ok(superlativeAffinity(a, "Arizona's highest point is Humphreys Peak.") > 0);
  assert.ok(superlativeAffinity(a, 'The highest point in the state is Humphreys Peak at 12,633 ft.') > 0);
  assert.ok(superlativeAffinity(a, 'Sugarloaf Mountain, of Arizona is the tallest peak in the arid Hummingbird Springs Wilderness.') < 0);
  assert.ok(superlativeAffinity(a, 'Olympus Mons, the tallest planetary mountain in the Solar System.') < 0);
  assert.ok(superlativeAffinity(a, 'It held the title of tallest building in Arizona.') < 0);
  assert.ok(superlativeAffinity(a, 'The city is just south of the San Francisco Peaks, the highest mountain range in the state of Arizona.') <= 0, 'a mountain RANGE is not a mountain');
  const co = parseSuperlativeAsk("what's the highest peak in Colorado")!;
  assert.ok(superlativeAffinity(co, 'Longs Peak is the highest peak in Rocky Mountain National Park and northern Colorado.') < 0, 'northern Colorado is a sub-region');
  assert.ok(superlativeAffinity(co, 'The summit of Windom Peak is the highest point of the San Juan Mountains and La Plata County, Colorado.') <= 0, 'a county of Colorado is a sub-region');
  assert.ok(superlativeAffinity(co, 'Of the 50 highest county high points in the United States, 30 are located in Colorado.') <= 0, 'a new clause after the comma is not the scope');
  assert.ok(superlativeAffinity(co, 'Mount Elbert is the highest summit of the Rocky Mountains and the highest point in the state of Colorado.') > 0);
  pass('RFE-03 a superlative answers only in the asked scope and of the asked kind (highest-point phrasing accepted; ranges and sub-regions rejected)');
}

assert.equal(compose(fixture('tallest-mountain-arizona.json')), null);
pass('RFE-04 no Arizona-scoped mountain on the page → no stitched answer (was Sugarloaf + Máni + Olympus Mons)');

{
  const out = compose(fixture('longest-river-texas.json'));
  assert.ok(out && /longest river .*within Texas/i.test(out.answer), String(out?.answer));
  pass('RFE-05 a scope stated later in the clause counts ("the longest river … within Texas")');
}

assert.equal(superlativeRestatedQuery('what is the tallest mountain in Arizona'), 'highest point in arizona');
assert.equal(superlativeRestatedQuery("what's the highest peak in Colorado?"), 'highest point in colorado');
assert.equal(superlativeRestatedQuery('what is the longest river in Texas'), null);
assert.equal(superlativeRestatedQuery('how tall is the eiffel tower'), null);
pass('RFE-06 only a landform height superlative earns the one restated "highest point in <scope>" search');

{ // controls: questions this change must not touch
  assert.equal(parseSuperlativeAsk('how tall is the eiffel tower'), null);
  assert.equal(parseSuperlativeAsk('who wrote pride and prejudice'), null);
  assert.equal(parseSuperlativeAsk('what is the capital of Australia'), null);
  const q = 'who wrote pride and prejudice';
  assert.ok(answerAffinity(q, 'Pride and Prejudice is a novel by English author Jane Austen.') >= 3);
  pass('RFE-07 non-superlative / non-"who won" questions keep their existing scoring');
}

void (async () => { // RFE-08 the blocked-site placeholder is never a source's words, on any lane (it led the evidence board as [1])
  const placeholder = "We would like to show you a description here but the site won't allow us.";
  const hits = await wikidataProvider('evidence', async () => ({ ok: true, status: 200, body: JSON.stringify({ search: [
    { concepturi: 'https://example.org/a', label: 'Blocked', description: placeholder },
    { concepturi: 'https://example.org/b', label: 'Evidence', description: 'Evidence is an open source, code-based alternative to drag-and-drop BI tools.' },
  ] }) }) as never);
  assert.equal(hits[0]!.snippet, '', 'placeholder-only snippet must be dropped');
  assert.match(hits[1]!.snippet, /open source, code-based alternative/);
  const reasoner = readFileSync(join(HERE, '../../server/src/runtime/decision-reasoner.ts'), 'utf8');
  const events = readFileSync(join(HERE, '../../server/src/runtime/event-evidence-research.ts'), 'utf8');
  assert.ok(/cleanSearchSnippet\(str\(s\.snippet\)\)/.test(reasoner), 'reasoner must clean snippets before the model reads them');
  assert.equal((events.match(/cleanSearchSnippet\(/g) || []).length, 2, 'both event-research snippet entry points must be cleaned');
  pass('RFE-08 blocked-site placeholder snippets are dropped on the provider, event and reasoner lanes');
  console.log(`\nresearch-fact-extraction ${passed}/8`);
})().catch((error) => { console.error(error); process.exit(1); });
