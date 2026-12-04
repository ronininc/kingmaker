// PROOF — event-evidence-research: event-scoped article retrieval ranked by date/time/location.
// Hermetic and offline: every fetch is an INJECTED fake. Proves (a) when+where matches rank on top,
// (b) date/location filtering, (c) empty fetcher → [] (no fabrication), (d) determinism, plus the
// supporting seams (date normalisation, geo-hint place matching, URL screening, RSS parsing).

import assert from 'node:assert/strict';
import type { EventFetcher, RawEventArticle } from '../../server/src/runtime/event-evidence-research.js';

async function main(): Promise<void> {
  const {
    retrieveEventArticles, rankEventArticles,
    parseDateMs, normalizeArticleDate, resolveWhenWindow, matchesWhen,
    matchesWhere, placeMatchTokens, queryTerms, queryCoverage,
    compileEventQuery, parseRssItems,
  } = await import('../../server/src/runtime/event-evidence-research.js');

  // ── Date normalisation ──────────────────────────────────────────────────────
  assert.equal(parseDateMs('2026-09-06T01:00:00Z'), Date.parse('2026-09-06T01:00:00Z'), 'ISO 8601');
  assert.equal(parseDateMs('Sat, 06 Sep 2026 01:00:00 GMT'), Date.parse('2026-09-06T01:00:00Z'), 'RFC 2822 RSS pubDate');
  assert.equal(parseDateMs('September 6, 2026'), Date.UTC(2026, 8, 6), 'US long form');
  assert.equal(parseDateMs('6 September 2026'), Date.UTC(2026, 8, 6), 'day-first fallback');
  assert.equal(parseDateMs('not a date'), null, 'garbage → null, never a guess');
  assert.equal(parseDateMs(''), null, 'empty → null');
  assert.equal(normalizeArticleDate('September 6, 2026'), new Date(Date.UTC(2026, 8, 6)).toISOString(), 'ISO out');
  assert.equal(normalizeArticleDate('nonsense'), null, 'unreadable date → null');

  // ── When windows (absolute + relative) ───────────────────────────────────────
  const dayWin = resolveWhenWindow('2026-09-06', new Date('2026-09-06T00:00:00Z'), 1);
  assert.ok(dayWin && dayWin.granularity === 'day', 'absolute date → day window');
  assert.equal(matchesWhen(Date.parse('2026-09-06T12:00:00Z'), dayWin), true, 'same day matches');
  assert.equal(matchesWhen(Date.parse('2026-09-07T12:00:00Z'), dayWin), true, '±1 tolerance day matches');
  assert.equal(matchesWhen(Date.parse('2026-09-10T12:00:00Z'), dayWin), false, 'outside window filtered');
  assert.equal(matchesWhen(null, dayWin), false, 'no article date → no when match');
  assert.equal(matchesWhen(Date.parse('2026-09-06T12:00:00Z'), null), false, 'no window (no when asked) → no match');

  const monthWin = resolveWhenWindow('September 2026', new Date('2026-09-06T00:00:00Z'), 1);
  assert.ok(monthWin && monthWin.granularity === 'month', 'month+year → month window');
  assert.equal(matchesWhen(Date.parse('2026-09-30T23:00:00Z'), monthWin), true, 'end of month in window');
  assert.equal(matchesWhen(Date.parse('2026-10-01T00:00:00Z'), monthWin), false, 'next month out');

  const rel = resolveWhenWindow('yesterday', new Date('2026-09-06T12:00:00Z'), 0);
  assert.equal(matchesWhen(Date.parse('2026-09-05T10:00:00Z'), rel), true, 'yesterday resolved vs now');
  assert.equal(matchesWhen(Date.parse('2026-09-06T10:00:00Z'), rel), false, 'today is not yesterday');

  // ── Location matching + geo-hint ─────────────────────────────────────────────
  assert.equal(matchesWhere('Phoenix, AZ', 'Quake felt across Phoenix, Arizona'), true, 'city token match');
  assert.equal(matchesWhere('AZ', 'Statewide alert issued in Arizona'), true, 'abbrev → full-name geo-hint');
  assert.equal(matchesWhere('Arizona', 'Alert for AZ residents'), true, 'full-name → abbrev geo-hint');
  assert.equal(matchesWhere('New York', 'Flooding reported in New York overnight'), true, 'multi-word state');
  assert.equal(matchesWhere('Phoenix, AZ', 'Unrelated report about Ohio'), false, 'no place → no match');
  assert.equal(matchesWhere(null, 'anything'), false, 'no place asked → false');
  assert.ok(placeMatchTokens('Phoenix, AZ').includes('arizona'), 'AZ expands to arizona token');

  // ── Query relevance ──────────────────────────────────────────────────────────
  assert.deepEqual(queryTerms('The earthquake magnitude in Japan'), ['earthquake', 'magnitude', 'japan'], 'stopwords dropped');
  assert.equal(queryCoverage('earthquake magnitude', 'Magnitude 4.2 earthquake felt'), 1, 'full coverage (incl. inflection)');
  assert.equal(queryCoverage('earthquake magnitude', 'Preparedness earthquake guide'), 0.5, 'half coverage');
  assert.equal(compileEventQuery({ query: 'earthquake', where: 'Phoenix, AZ' }), 'earthquake Phoenix, AZ', 'compiled query');

  // ── Ranking fixtures: query "earthquake magnitude", 2026-09-06, Phoenix AZ ────
  const A: RawEventArticle = { title: 'Magnitude 4.2 earthquake felt across Phoenix, Arizona', url: 'https://news.example/a', source: 'Example News', publishedAt: '2026-09-06T05:00:00Z', snippet: 'A magnitude 4.2 quake struck near Phoenix.' };
  const B: RawEventArticle = { title: 'Arizona geology report', url: 'https://news.example/b', source: 'Geo Weekly', publishedAt: '2026-08-01T00:00:00Z', snippet: 'Seismic background notes for the state.' };
  const C: RawEventArticle = { title: 'Strong earthquake rattles the region', url: 'https://news.example/c', source: 'Wire', publishedAt: '2026-09-06T09:00:00Z', snippet: 'Tremors reported widely.' };
  const D: RawEventArticle = { title: 'Earthquake preparedness magnitude guide', url: 'https://news.example/d', source: 'Safety', publishedAt: '2026-01-01T00:00:00Z', snippet: 'How to prepare.' };
  const distinct = [A, B, C, D];
  const descriptor = { query: 'earthquake magnitude', when: '2026-09-06', where: 'Phoenix, AZ' };

  const ranked = rankEventArticles(descriptor, distinct);
  // (a) when+where match ranks first.
  assert.equal(ranked[0]!.url, A.url, '(a) both-match article is #1');
  assert.equal(ranked[0]!.matchedWhen && ranked[0]!.matchedWhere, true, '(a) #1 matched both when and where');
  assert.equal(ranked[0]!.relevanceScore, 3, '(a) both matches (2) + full coverage (1) = 3');
  // Full order: A (3.0) > C (1.5, when only) > B (1.0, where only, newer) > D (1.0, neither, older).
  assert.deepEqual(ranked.map((r) => r.url), [A.url, C.url, B.url, D.url], '(a)+(b) full ranked order');
  // (b) filtering: each flag is correct per article.
  const byUrl = Object.fromEntries(ranked.map((r) => [r.url, r]));
  assert.equal(byUrl[C.url]!.matchedWhen === true && byUrl[C.url]!.matchedWhere === false, true, '(b) C when-only');
  assert.equal(byUrl[B.url]!.matchedWhere === true && byUrl[B.url]!.matchedWhen === false, true, '(b) B where-only (Arizona geo token, out-of-window date)');
  assert.equal(byUrl[D.url]!.matchedWhen === false && byUrl[D.url]!.matchedWhere === false, true, '(b) D neither');
  // (b) B (where-only, 1.0) outranks D (neither, 1.0) on the publishedAt tie-break.
  assert.ok(byUrl[B.url]!.relevanceScore === byUrl[D.url]!.relevanceScore, '(b) B and D tie on score');
  assert.ok(ranked.indexOf(byUrl[B.url]!) < ranked.indexOf(byUrl[D.url]!), '(b) tie broken by newer publishedAt');

  // (b) publishedAt is normalised to ISO, never fabricated.
  assert.equal(byUrl[A.url]!.publishedAt, new Date('2026-09-06T05:00:00Z').toISOString(), '(b) ISO publishedAt');

  // ── URL screening + dedupe + honest fallbacks (no fabrication) ────────────────
  const dirty: RawEventArticle[] = [
    A,
    { title: 'dupe of A', url: 'https://news.example/a', publishedAt: '2026-09-06T05:00:00Z' }, // dup URL
    { title: 'js payload', url: 'javascript:alert(1)' },                                          // dropped
    { title: 'no url' },                                                                          // dropped
    { url: 'https://news.example/e', publishedAt: 'garbage-date' },                               // title←host, date→null
  ];
  const cleaned = rankEventArticles({ query: 'earthquake', when: null, where: null }, dirty);
  assert.equal(cleaned.length, 2, 'only A + E survive: dup collapsed, javascript + url-less dropped');
  assert.equal(cleaned.some((r) => r.url === 'javascript:alert(1)'), false, 'non-http(s) URL never returned');
  const e = cleaned.find((r) => r.url === 'https://news.example/e')!;
  assert.equal(e.title, 'news.example', 'missing title falls back to host, not fiction');
  assert.equal(e.source, 'news.example', 'missing source falls back to host');
  assert.equal(e.publishedAt, null, 'unreadable date → null, never invented');

  // ── (c) empty / null / undefined / throwing fetcher → [] (NO fabrication) ─────
  const emptyFetcher: EventFetcher = async () => [];
  const nullFetcher: EventFetcher = async () => null;
  const undefFetcher: EventFetcher = async () => undefined;
  const throwFetcher: EventFetcher = async () => { throw new Error('provider down'); };
  assert.deepEqual(await retrieveEventArticles(descriptor, { fetch: emptyFetcher }), [], '(c) empty fetcher → []');
  assert.deepEqual(await retrieveEventArticles(descriptor, { fetch: nullFetcher }), [], '(c) null → []');
  assert.deepEqual(await retrieveEventArticles(descriptor, { fetch: undefFetcher }), [], '(c) undefined → []');
  assert.deepEqual(await retrieveEventArticles(descriptor, { fetch: throwFetcher }), [], '(c) throw → [] (fail-closed)');

  // retrieveEventArticles end-to-end with an injected fetcher returns the ranked set.
  let calls = 0;
  const liveFetcher: EventFetcher = async (input) => {
    calls += 1;
    assert.equal(input.compiledQuery, 'earthquake magnitude Phoenix, AZ', 'fetcher receives compiled query');
    return distinct;
  };
  const viaFetch = await retrieveEventArticles(descriptor, { fetch: liveFetcher });
  assert.equal(calls, 1, 'fetcher invoked exactly once');
  assert.deepEqual(viaFetch.map((r) => r.url), [A.url, C.url, B.url, D.url], 'retrieve → same ranked order as rank');

  // ── (d) determinism: same input → identical output; order-independent total sort ──
  const first = rankEventArticles(descriptor, distinct);
  const second = rankEventArticles(descriptor, distinct);
  assert.deepEqual(first, second, '(d) same input → identical output');
  const reversed = rankEventArticles(descriptor, [...distinct].reverse());
  assert.deepEqual(reversed, first, '(d) result independent of input order (total, stable sort)');
  const viaFetchAgain = await retrieveEventArticles(descriptor, { fetch: liveFetcher });
  assert.deepEqual(viaFetchAgain, viaFetch, '(d) retrieve is deterministic across calls');

  // ── maxResults cap ───────────────────────────────────────────────────────────
  assert.equal(rankEventArticles(descriptor, distinct, { maxResults: 2 }).length, 2, 'maxResults caps output');

  // ── RSS parsing (feeds the default fetcher; parsed deterministically, screened downstream) ──
  const rss = [
    '<rss><channel>',
    '<item><title>Quake hits region</title><link>https://ex.org/a</link>',
    '<pubDate>Sat, 06 Sep 2026 01:00:00 GMT</pubDate>',
    '<description>&lt;p&gt;A magnitude quake&lt;/p&gt;</description>',
    '<source url="https://ex.org">Example</source></item>',
    '<item><title>Bad scheme</title><link>javascript:alert(1)</link></item>',
    '</channel></rss>',
  ].join('');
  const items = parseRssItems(rss);
  assert.equal(items.length, 2, 'both <item> rows parsed');
  assert.equal(items[0]!.url, 'https://ex.org/a', 'link extracted');
  assert.equal(items[0]!.source, 'Example', 'source extracted');
  assert.equal(items[0]!.snippet, 'A magnitude quake', 'description HTML stripped for snippet');
  assert.equal(normalizeArticleDate(items[0]!.publishedAt), new Date('2026-09-06T01:00:00Z').toISOString(), 'pubDate normalised');
  // The javascript-scheme item is screened out only when ranked (URL screening lives in the ranker).
  const rankedRss = rankEventArticles({ query: 'quake', when: null, where: null }, items);
  assert.equal(rankedRss.length, 1, 'ranker drops the non-http(s) RSS item');

  console.log('event-evidence-research: date normalisation, when-window filtering, geo-hint location match, query relevance, when+where-first ranking, URL screening + dedupe, empty/null/throwing-fetcher → [] (no fabrication), determinism, maxResults cap and RSS parsing all passed.');
}

void main();
