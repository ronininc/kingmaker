#!/usr/bin/env tsx
// CANONICAL ARTICLE — a specific fact about a named subject is read from that subject's own article first,
// and the sentence stating it survives every filter on the way to the answer.
//
// The bugs, observed live (2026-09-26):
//   - search ranking missed the subject's article: "how deep is the grand canyon" read the Skywalk, the
//     Grand Canyon of the Yellowstone and Greenland's Grand Canyon, never "Grand Canyon".
//   - splitSentences dropped figure-heavy sentences as "not prose" (58% letters counting spaces): "The Grand
//     Canyon is 277 miles (446 km) long … a depth of over a mile ( 6,093 feet or 1,857 meters )."
//   - a capitalised word earned an identity bonus under "what is the population of Tokyo", so "Between
//     1940 and 1945, the population … dwindled" beat "over 14 million as of 2023".
//   - the subject's own page says "it": "it is the world's tallest structure, with a total height of 829.8
//     m" carried no question term and was not considered an answer.
import assert from 'node:assert/strict';
import { subjectOfQuestion, findCanonicalArticle } from '../../server/src/intelligence/canonical-article.js';
import { groundAnswer, splitSentences } from '../../server/src/intelligence/grounded-answer.js';
import { answerAffinity } from '../../server/src/intelligence/reasoning-scaffold.js';
import type { FetchOutcome } from '../../server/src/runtime/native-web-fetch.js';

let passed = 0;
function check(label: string, cond: boolean, detail = ''): void {
  assert.ok(cond, `FAIL ${label}${detail ? ` :: ${detail}` : ''}`);
  console.log(`PASS ${label}`);
  passed += 1;
}
function page(body: string, url: string): FetchOutcome {
  return { ok: true, url, requestedUrl: url, status: 200, contentType: 'text/html', body, truncated: false, redirectChain: [], resolvedIp: '93.184.216.34', byteLength: body.length };
}

async function main(): Promise<void> {
  // ── 1. The subject of a specific-fact question. ─────────────────────────────────────────────────────
  const subjects: Array<[string, string | null]> = [
    ['how deep is the grand canyon', 'Grand Canyon'],
    ['what is the population of Tokyo', 'Tokyo'],
    ['how tall is the burj khalifa', 'Burj Khalifa'],
    ['who won the 2022 world cup', '2022 World Cup'],
    ['how long is the golden gate bridge', 'Golden Gate Bridge'],
    ['what is the tallest mountain in Arizona', null], // a ranking has no single subject article
  ];
  for (const [q, want] of subjects) check(`subject of "${q}" is ${JSON.stringify(want)}`, subjectOfQuestion(q) === want, String(subjectOfQuestion(q)));

  // ── 2. Title resolution: redirects followed, missing and disambiguation pages refused. ────────────────
  const api = (pages: Record<string, unknown>, extra: Record<string, unknown> = {}) => async () => page(JSON.stringify({ query: { pages, ...extra } }), 'https://en.wikipedia.org/w/api.php');
  check('a redirect resolves to the article title',
    (await findCanonicalArticle('2022 World Cup', api({ 1: { title: '2022 FIFA World Cup' } }, { redirects: [{ from: '2022 World Cup', to: '2022 FIFA World Cup' }] })))?.url === 'https://en.wikipedia.org/wiki/2022_FIFA_World_Cup');
  // "when did the Berlin Wall FALL" → "Berlin Wall Fall" has no article; the shorter variant does.
  let asked = '';
  const berlin = await findCanonicalArticle('Berlin Wall Fall', async (url) => {
    asked = decodeURIComponent(url);
    return page(JSON.stringify({ query: { pages: { '-1': { title: 'Berlin Wall Fall', missing: '' }, 7: { title: 'Berlin Wall' }, '-2': { title: 'Wall Fall', missing: '' } } } }), url);
  });
  check('a trailing verb falls back to the shorter title, in ONE call', berlin?.title === 'Berlin Wall' && asked.includes('Berlin Wall Fall|Berlin Wall|Wall Fall'), `${berlin?.title} ${asked}`);
  check('a missing page is refused', (await findCanonicalArticle('Nope', api({ '-1': { title: 'Nope', missing: '' } }))) === null);
  check('a disambiguation page is refused', (await findCanonicalArticle('Mercury', api({ 2: { title: 'Mercury', pageprops: { disambiguation: '' } } }))) === null);
  check('a rate-limited lookup fails soft', (await findCanonicalArticle('Tokyo', async () => ({ ok: false, code: 'HTTP_ERROR', reason: '429', url: 'x' }) as FetchOutcome)) === null);

  // ── 3. Sentence filtering keeps a sentence that carries figures. ─────────────────────────────────────
  const gc = 'The Grand Canyon is 277 miles (446 km) long, up to 18 miles (29 km) wide and attains a depth of over a mile ( 6,093 feet or 1,857 meters ).';
  check('a figure-heavy sentence is still a sentence', splitSentences(`Intro sentence about the canyon and its long history here. ${gc} More text follows about the canyon rims.`).includes(gc));
  check('a numeric table row is still not a sentence', splitSentences('2019 12.3 14.5 16.1 18.2 20.4 22.9 25.1 27.7 30.2 33.0 36.1 Tokyo 39.4 42.8 46.3.').length === 0);

  // ── 4. A measurable question is answered by its figure, not by a capitalised word. ───────────────────
  const q = 'what is the population of Tokyo';
  check('"over 14 million as of 2023" outranks "Between 1940 and 1945 … dwindled"',
    answerAffinity(q, 'The population of the city proper was over 14 million as of 2023.')
      >= answerAffinity(q, 'Between 1940 and 1945, the population of Tokyo dwindled from 6,700,000 to less than 2,800,000.'));

  // ── 5. End to end: the canonical article is read first, and its "it …" lead sentence answers. ─────────
  const BURJ = `<html><head><title>Burj Khalifa - Wikipedia</title></head><body><article>
<p>The Burj Khalifa is a skyscraper in Dubai, United Arab Emirates. Designed by the SOM architectural firm, it is the world's tallest structure, with a total height of 829.8 m (2,722 ft, or just over half a mile).</p>
<p>The Burj's typical curtain wall panels measure 4 ft 6 in (1.4 m) wide by 10 ft 8 in (3.3 m) high and weigh about 800 pounds each.</p>
</article></body></html>`;
  const OTHER = `<html><head><title>List of tallest buildings - Wikipedia</title></head><body><article>
<p>The list of tallest buildings ranks skyscrapers by height; the tallest buildings are over 600 metres tall in several cities.</p>
</article></body></html>`;
  let lookedUp = '';
  const grounded = await groundAnswer('how tall is the burj khalifa', {
    search: async () => ({ hits: [{ url: 'https://en.wikipedia.org/wiki/List_of_tallest_buildings', title: 'List of tallest buildings - Wikipedia', provider: 'test' }], provider: 'test', tried: ['test'] }),
    fetcher: async (url: string) => page(url.includes('Burj_Khalifa') ? BURJ : OTHER, url),
    canonicalLookup: async (subject) => { lookedUp = subject; return { title: 'Burj Khalifa', url: 'https://en.wikipedia.org/wiki/Burj_Khalifa' }; },
    counterSearch: false,
  });
  check('the question\'s subject is looked up', lookedUp === 'Burj Khalifa', lookedUp);
  check('the canonical article is read even though search never returned it', grounded.sources.some((s) => /Burj_Khalifa/.test(s.url)), JSON.stringify(grounded.sources));
  check('its "it is … a total height of 829.8 m" sentence is kept and leads',
    /829\.8 m/.test(grounded.passages[0]?.text ?? ''), JSON.stringify(grounded.passages.map((p) => p.text.slice(0, 80))));

  console.log(`CANONICAL_ARTICLE PASS · ${passed} checks · the subject's own article is read first and its figure reaches the answer`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
