#!/usr/bin/env tsx
/**
 * NEWS SET-PHRASE DIGEST SUITE
 *
 * Live 2026-10-06 (solomon.log news-research): "Solomon, tell me what happened in the news cycle this week."
 * was searched as "cycle news after:2026-09-29 before:2026-10-07" — "news cycle" was split, "news" dropped as
 * a news word and "cycle" kept as the SUBJECT. The relevance gate then admitted 82 of 100 cycling stories,
 * local records about bike rides were attached as a "historical cross-check", and the turn was spoken as
 * "8 results … 92% confident".
 *
 * Proves:
 *   A. news set phrases ("news cycle", "news roundup", "current affairs", "biggest stories") are the news
 *      itself, never a subject; topics inside them survive ("AI news cycle" keeps "ai");
 *   B. the live utterance compiles to a subjectless general digest: no "cycle", no "week." keyword, and the
 *      news plan searches the period's top reporting ("world news after:… before:…");
 *   C. the relevance gate: a digest demands no subject; a topic plan still rejects off-subject hits;
 *   D. end to end through groundAnswer with a fixture feed: the digest is grounded on the period's top
 *      stories (Google News top-stories feed; a SIMPLE ask spends no keyword search when the feed covers the
 *      period) and never searches for, or cites, the cycling stories; a topic digest never reads the feed;
 *   E. the news digest runs no local-record cross-check without a subject (nothing to be the history OF),
 *      so off-subject records can no longer pad the source count; a topic digest still runs it.
 * Hermetic: every fetch is a fixture.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/news-cycle-digest/run.ts
 */
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-news-cycle-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ''): void {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${detail && !ok ? ` — ${detail}` : ''}`);
  if (ok) passed += 1; else failed += 1;
}

const LIVE = 'Solomon, tell me what happened in the news cycle this week.';

async function main(): Promise<void> {
  const g = await import('../../server/src/intelligence/grounded-answer.js');
  const { buildGroundedInformationalResult } = await import('../../server/src/intelligence/informational-engine.js');

  console.log('A. set phrases are the news itself, never a subject');
  check('"news cycle" collapses to "news"', g.normalizeNewsSetPhrases('the news cycle this week') === 'the news this week');
  check('"news roundup" / "current affairs" / "biggest stories" collapse to "news"',
    g.normalizeNewsSetPhrases('a news roundup') === 'a news'
    && g.normalizeNewsSetPhrases('what is going on in current affairs') === 'what is going on in news'
    && /\bnews\b/.test(g.normalizeNewsSetPhrases('what are the biggest stories today')));
  for (const q of [LIVE, 'Solomon, what happened in the news cycle today?', 'what happened in the news cycle', 'give me a news roundup for today', 'what is going on in current affairs', 'what are the biggest stories today', 'catch me up on the news cycle']) {
    check(`subjectless: "${q}"`, g.newsSubjectTerms(q).length === 0, JSON.stringify(g.newsSubjectTerms(q)));
  }
  check('"cycle" is never a term of the live utterance', !g.queryTerms(LIVE).includes('cycle'), JSON.stringify(g.queryTerms(LIVE)));
  check('a topic inside the phrase survives ("AI news cycle" → ai)', JSON.stringify(g.newsSubjectTerms('what happened in the AI news cycle this week')) === '["ai"]', JSON.stringify(g.newsSubjectTerms('what happened in the AI news cycle this week')));
  check('a plain topic digest keeps its subject (finance)', JSON.stringify(g.newsSubjectTerms('tell me what happened in finance this week')) === '["finance"]');
  check('a real cycling ask keeps its subject ("cycling news")', g.newsSubjectTerms('latest cycling news this week').includes('cycling'));
  check('the live utterance is still a recent-news request', g.isRecentNewsRequest(LIVE) === true);
  check('"current affairs" alone is a recent-news request', g.isRecentNewsRequest('what is going on in current affairs') === true);

  console.log('B. the live utterance compiles to a general digest');
  const compiled = g.compileSearchQuery(LIVE);
  check('compiled query carries no "cycle"', !/cycle/i.test(compiled.query), compiled.query);
  check('sentence punctuation never becomes a keyword ("week.")', !compiled.keywords.some((k) => /[.]$/.test(k)) && !/week\./.test(compiled.query), compiled.query);
  check('internal dots/plus survive ("node.js", "c++")', g.compileSearchQuery('is node.js faster than c++?').keywords.includes('node.js') && g.compileSearchQuery('is node.js faster than c++?').keywords.includes('c++'), JSON.stringify(g.compileSearchQuery('is node.js faster than c++?').keywords));
  const now = new Date('2026-10-06T23:35:13Z');
  const plan = g.buildNewsSearchPlan(LIVE, now);
  check('plan has no subject terms', plan.terms.length === 0, JSON.stringify(plan.terms));
  check('plan searches the period\'s top reporting ("world news after:…")', plan.queries.every((q) => q.startsWith('world ') && !/cycle/.test(q)), JSON.stringify(plan.queries));
  check('plan window is the past 7 days', /after:2026-09-29/.test(plan.queries[0]!) && /before:2026-10-07/.test(plan.queries[0]!), plan.queries[0]);
  // Live 2026-10-07T00:18Z the same phrase with "today" grounded on "Cycle to School Week" and a motorcycle launch.
  const today = g.buildNewsSearchPlan('Solomon, what happened in the news cycle today?', now);
  check('"the news cycle today" is today\'s top reporting, not "cycle"', today.terms.length === 0 && today.queries.every((q) => q.startsWith('world ') && !/cycle/.test(q)), JSON.stringify(today.queries));

  console.log('C. the relevance gate');
  const dated = new Date(Date.now() - 3_600_000).toISOString();
  const livePlan = g.buildNewsSearchPlan(LIVE);
  const senate = { title: 'Senate passes budget deal after marathon session', url: 'https://apnews.com/a1', provider: 'fixture', publishedAt: dated };
  check('a digest admits a dated top story without demanding a subject word', g.acceptsNewsHit(senate, livePlan));
  check('a digest still rejects an undated / stale hit', !g.acceptsNewsHit({ ...senate, publishedAt: undefined }, livePlan) && !g.acceptsNewsHit({ ...senate, publishedAt: '2020-01-01T00:00:00Z' }, livePlan));
  const aiPlan = g.buildNewsSearchPlan('latest AI news this week');
  check('a topic plan rejects an off-subject cycling story', !g.acceptsNewsHit({ ...senate, title: 'Cycle News Magazine 2026 Issue 40 - Cycle News', url: 'https://cyclenews.com/40' }, aiPlan));
  check('a topic plan admits an on-subject story', g.acceptsNewsHit({ ...senate, title: 'OpenAI ships a new reasoning model' }, aiPlan));

  console.log('D. end to end: the digest is grounded on the period\'s top stories');
  const pub = new Date(Date.now() - 3_600_000).toUTCString();
  const item = (t: string, u: string, src = 'https://apnews.com') => `<item><title>${t}</title><link>${u}</link><pubDate>${pub}</pubDate><description>${t}</description><source url="${src}">Publisher</source></item>`;
  const searched: string[] = [];
  let topStoriesReads = 0;
  const TOP = item('Senate passes budget deal after marathon session', 'https://apnews.com/a1') + item('Storm batters Gulf coast as millions lose power', 'https://reuters.com/a2', 'https://reuters.com') + item('Markets rally on strong jobs report', 'https://bbc.com/a3', 'https://bbc.com');
  const fetcher = async (url: string): Promise<any> => {
    if (url.startsWith('https://news.google.com/rss?')) {
      topStoriesReads += 1;
      return { ok: true, url, status: 200, contentType: 'application/rss+xml', body: `<rss><channel>${TOP}</channel></rss>` };
    }
    if (url.startsWith('https://news.google.com/rss/search')) {
      const q = new URL(url).searchParams.get('q') ?? '';
      searched.push(q);
      const body = /cycle/i.test(q)
        ? item('Cycle 66 bike ride celebrates Route 66 centennial', 'https://edmondok.gov/m/newsflash', 'https://edmondok.gov') + item('Cycle News Magazine 2026 Issue 40', 'https://cyclenews.com/40', 'https://cyclenews.com')
        : TOP;
      return { ok: true, url, status: 200, contentType: 'application/rss+xml', body: `<rss><channel>${body}</channel></rss>` };
    }
    if (url.startsWith('https://osirisai.live')) return { ok: false, url, code: 'BLOCKED', reason: 'fixture', status: 403 };
    if (url.includes('bing.com')) return { ok: true, url, status: 200, contentType: 'application/rss+xml', body: '<rss><channel></channel></rss>' };
    return { ok: false, url, code: 'HTTP_ERROR', reason: 'fixture: no article bodies', status: 404 };
  };
  g.resetGroundingCache();
  const grounding = await g.groundAnswer(LIVE, { fetcher, forceRefresh: true, researchTier: 'STANDARD' } as never);
  check('no search ever asked for "cycle"', searched.length > 0 && searched.every((q) => !/cycle/i.test(q)), JSON.stringify(searched));
  check('the digest is grounded', grounding.grounded === true, grounding.grounded ? '' : grounding.reason);
  const urls = grounding.grounded ? grounding.sources.map((s) => s.url) : [];
  check('its sources are the period\'s top stories', urls.length >= 3 && urls.every((u) => /apnews|reuters|bbc/.test(u)), JSON.stringify(urls));
  check('no cycling source is cited', !urls.some((u) => /cyclenews|edmondok/.test(u)), JSON.stringify(urls));
  check('a general digest reads the top-stories feed', topStoriesReads === 1, String(topStoriesReads));
  // A SIMPLE (voice) ask: the top-stories feed covers the period, so no keyword search is spent at all.
  g.resetGroundingCache();
  const searchedBefore = searched.length;
  const simple = await g.groundAnswer(LIVE, { fetcher, forceRefresh: true, researchTier: 'SIMPLE' } as never);
  check('SIMPLE digest: grounded on the top stories with no keyword search', simple.grounded === true && searched.length === searchedBefore && topStoriesReads === 2 && simple.grounded && simple.sources.every((src) => /apnews|reuters|bbc/.test(src.url)), `searched=${JSON.stringify(searched.slice(searchedBefore))} reads=${topStoriesReads}`);
  // A topic ask never reads the top-stories feed (its subject decides the search).
  g.resetGroundingCache();
  const readsBefore = topStoriesReads;
  await g.groundAnswer('latest AI news this week', { fetcher, forceRefresh: true, researchTier: 'SIMPLE' } as never);
  check('a topic digest does not read the top-stories feed', topStoriesReads === readsBefore && searched.at(-1)!.startsWith('ai news'), JSON.stringify(searched.at(-1)));

  console.log('D2. a digest passage must be about its headline\'s story, never page furniture');
  const FOOTER = '© 2026 Guardian News & Media Limited or its affiliated companies, and all of the news on this site is ours.';
  const LEAD = 'The Senate passed a sweeping budget deal on Tuesday after a marathon session that stretched past midnight, lawmakers said.';
  const pageFetcher = async (url: string): Promise<any> => {
    if (url.startsWith('https://news.google.com/rss?')) {
      const feed = `<item><title>Senate passes budget deal after marathon session - AP News</title><link>https://news.google.com/rss/articles/x1</link><pubDate>${pub}</pubDate><description>Senate passes budget deal</description><source url="https://apnews.com">AP News</source></item>`
        + `<item><title>Storm batters Gulf coast as millions lose power - The Guardian</title><link>https://news.google.com/rss/articles/x2</link><pubDate>${pub}</pubDate><description>Storm batters Gulf coast</description><source url="https://theguardian.com">The Guardian</source></item>`;
      return { ok: true, url, status: 200, contentType: 'application/rss+xml', body: `<rss><channel>${feed}</channel></rss>` };
    }
    if (url.includes('/rss/search') || url.includes('bing.com')) return { ok: true, url, status: 200, contentType: 'application/rss+xml', body: '<rss><channel></channel></rss>' };
    if (url.includes('articles/x1')) return { ok: true, url: 'https://apnews.com/article/budget', status: 200, contentType: 'text/html', body: `<html><head><title>Senate passes budget deal</title></head><body><p>${LEAD}</p><p>${FOOTER}</p></body></html>` };
    if (url.includes('articles/x2')) return { ok: true, url: 'https://www.theguardian.com/storm', status: 200, contentType: 'text/html', body: `<html><head><title>Storm</title></head><body><p>${FOOTER}</p></body></html>` };
    return { ok: false, url, code: 'HTTP_ERROR', reason: 'fixture', status: 404 };
  };
  g.resetGroundingCache();
  const read = await g.groundAnswer(LIVE, { fetcher: pageFetcher, forceRefresh: true, researchTier: 'STANDARD' } as never);
  const deep = read.grounded ? read.passages.filter((p) => !p.belowStrictFloor) : [];
  check('the lead sentence about the headline\'s story is the deep passage', deep.some((p) => p.text === LEAD), JSON.stringify(read.grounded ? read.passages.map((p) => [p.text.slice(0, 60), p.belowStrictFloor]) : read));
  check('a page footer that merely says "news" is never a passage', read.grounded && !read.passages.some((p) => /Guardian News & Media/.test(p.text)), JSON.stringify(read.grounded ? read.passages.map((p) => p.text.slice(0, 60)) : []));

  console.log('E. no local-record cross-check without a subject');
  const lookups: string[] = [];
  const bikeRecord = { passages: [{ document: { title: 'Cycle 66 bike ride', sourceId: 'kb:cycle-66' }, extract: 'Senate passes budget deal after marathon session; Cycle 66 bike ride drew 700 cyclists.' }] };
  const historyCorpus = (async (input: { query: string }) => { lookups.push(input.query); return bikeRecord; }) as never;
  const digest = await buildGroundedInformationalResult({ query: LIVE, tenantId: 'fixture' } as never, { confidence: 1 } as never, async () => grounding, {
    forceRefresh: true, historyCorpus, reasoner: async () => { throw new Error('a news digest must not call the advice reasoner'); },
  });
  check('the digest framework', digest.framework === 'informational-news-digest', String(digest.framework));
  check('no local-record lookup ran for a subjectless digest', lookups.length === 0, JSON.stringify(lookups));
  check('every digest source is a current report (no padded local records)', (digest.sources ?? []).every((s: { url: string }) => /^https:\/\//.test(s.url)) && (digest.sources ?? []).length === urls.length, JSON.stringify((digest.sources ?? []).map((s: { url: string }) => s.url)));
  check('the digest says plainly that no cross-check ran', /no local-record cross-check was run/i.test(digest.executiveSummary), digest.executiveSummary.slice(-160));
  const topicGrounding = { ...grounding, query: 'latest AI news this week' } as typeof grounding;
  await buildGroundedInformationalResult({ query: 'latest AI news this week', tenantId: 'fixture' } as never, { confidence: 1 } as never, async () => topicGrounding, { forceRefresh: true, historyCorpus });
  check('a topic digest still runs the cross-check, by its subject only', JSON.stringify(lookups) === '["ai"]', JSON.stringify(lookups));

  console.log(`\nNEWS CYCLE DIGEST: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
