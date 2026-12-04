#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  wikipediaProvider,
  tavilyProvider,
  githubProvider,
  type FactualHit,
} from '../../server/src/runtime/factual-retrieval-providers.js';
import { searchWeb, groundAnswer, isGeneralNewsBriefing } from '../../server/src/intelligence/grounded-answer.js';
import type { FetchOutcome } from '../../server/src/runtime/native-web-fetch.js';

// The defect this closes: the search-provider ladder was dominated by generic
// HTML scrapers that soft-block server-side fetches or surface stale SEO pages,
// with Wikipedia buried last and its snippet discarded. These providers add a
// purpose-built factual lane AHEAD of the scrape. Every transport here is MOCKED
// — no network, no fetchPublicJson/fetchPublicPage is ever called.

function ok(body: string, url = 'https://example.com/a'): FetchOutcome {
  return { ok: true, url, requestedUrl: url, status: 200, contentType: 'application/json', body, truncated: false, redirectChain: [], resolvedIp: '93.184.216.34', byteLength: body.length };
}
function fail(code: string): FetchOutcome {
  return { ok: false, code: code as never, reason: 'mock failure', url: 'https://example.com/a' };
}

const WIKI_JSON = JSON.stringify({
  query: {
    search: [
      { title: 'Mount Everest', snippet: 'Mount Everest is the <span class="searchmatch">tallest</span> <b>mountain</b> above sea level on <b>earth</b>.' },
      { title: 'K2', snippet: 'K2 is the second-tallest <b>mountain</b> on <b>earth</b>.' },
    ],
  },
});
const BOT_SHELL = '<html><body><div>Just a moment... verifying your browser.</div></body></html>';

// ARTICLE reused for the anti-fabrication floor check (FRP-06). Its body is the
// ONLY text that may become a passage — never a provider snippet.
const ARTICLE = `<html><head><title>Raising restaurant prices</title></head><body>
<h1>Raising restaurant prices</h1>
<p>Operators should raise prices in small increments across the menu rather than a single large jump that guests notice immediately.</p>
<p>Menu prices at full-service restaurants rose 4.4% year over year, while wholesale food costs remain far above pre-pandemic levels.</p>
</body></html>`;

async function main(): Promise<void> {
  let passed = 0;

  // ── FRP-01 Wikipedia parses url/title/snippet ────────────────────────────────
  {
    const get = async (_url: string): Promise<FetchOutcome> => ok(WIKI_JSON);
    const hits = await wikipediaProvider('tallest mountain on earth', get);
    assert.ok(hits.length === 2, 'both search results parsed');
    assert.equal(hits[0]!.url, 'https://en.wikipedia.org/wiki/Mount_Everest');
    assert.match(hits[0]!.url, /en\.wikipedia\.org\/wiki\//);
    assert.equal(hits[0]!.title, 'Mount Everest');
    // HTML stripped from the snippet, but the readable text survives.
    assert.ok(!/[<>]/.test(hits[0]!.snippet), 'no tags remain in snippet');
    assert.match(hits[0]!.snippet, /tallest mountain above sea level on earth/);
    console.log('PASS FRP-01 Wikipedia parses url/title/snippet with HTML stripped');
    passed += 1;
  }

  // ── FRP-02 Wikipedia is used first, ahead of the scrape ──────────────────────
  {
    let scrapeCalls = 0;
    const fetcher = async (url: string): Promise<FetchOutcome> => {
      if (url.includes('/w/api.php')) return ok(WIKI_JSON);
      scrapeCalls += 1;
      return ok(BOT_SHELL, url); // every scraper answers a bot-challenge shell
    };
    const postSpy = async (): Promise<FetchOutcome> => { throw new Error('post must not be called'); };
    const result = await searchWeb('what is the tallest mountain on earth', { fetcher, postJson: postSpy, env: {} });
    assert.equal(result.provider, 'wikipedia', 'the factual lane answers first');
    assert.equal(scrapeCalls, 0, 'no scraper was ever fetched — the factual lane short-circuits');
    assert.ok(result.hits.every((h) => /en\.wikipedia\.org/.test(h.url)), 'all hits are the Wikipedia lane');
    console.log('PASS FRP-02 Wikipedia lane runs ahead of the scrape and short-circuits it');
    passed += 1;
  }

  // ── FRP-03 Tavily skipped without a key ──────────────────────────────────────
  {
    let postCalls = 0;
    const postSpy = async (): Promise<FetchOutcome> => { postCalls += 1; return ok('{}'); };
    const direct = await tavilyProvider('anything', postSpy, {} as NodeJS.ProcessEnv);
    assert.deepEqual(direct, [] as FactualHit[], 'no key => empty, keyless path intact');
    assert.equal(postCalls, 0, 'post transport is never invoked without a key');

    // And the ladder in searchWeb still returns results (Wikipedia), keyless.
    const fetcher = async (url: string): Promise<FetchOutcome> =>
      url.includes('/w/api.php') ? ok(WIKI_JSON) : ok(BOT_SHELL, url);
    const result = await searchWeb('what is the tallest mountain on earth', { fetcher, postJson: postSpy, env: {} });
    assert.equal(result.provider, 'wikipedia');
    assert.equal(postCalls, 0, 'the ladder never reached the keyless-skipped Tavily transport');
    console.log('PASS FRP-03 Tavily skipped without a key; keyless ladder still answers');
    passed += 1;
  }

  // ── FRP-04 keyed factual fallback (current-news searches now require dated RSS) ──
  {
    const TAVILY_JSON = JSON.stringify({
      results: [
        { url: 'https://example.com/ai-news', title: 'A big week', content: 'The latest AI developments include a new model release this week.' },
      ],
    });
    let capturedUrl = '';
    let capturedBody: unknown = null;
    const postSpy = async (url: string, body: unknown): Promise<FetchOutcome> => {
      capturedUrl = url;
      capturedBody = body;
      return ok(TAVILY_JSON);
    };
    // News-intent => Wikipedia is skipped; if reached, it returns empty anyway.
    const fetcher = async (url: string): Promise<FetchOutcome> =>
      url.includes('/w/api.php') ? ok(JSON.stringify({ query: { search: [] } })) : ok(BOT_SHELL, url);
    const result = await searchWeb('AI developments', {
      fetcher,
      postJson: postSpy,
      env: { SOLOMON_TAVILY_API_KEY: 'test-key' } as NodeJS.ProcessEnv,
    });
    assert.equal(capturedUrl, 'https://api.tavily.com/search', 'the Tavily endpoint was called');
    assert.equal((capturedBody as { api_key?: string })?.api_key, 'test-key', 'the key travels in the body');
    assert.equal(result.provider, 'tavily', 'keyed factual fallback remains available when Wikipedia has no result');
    console.log('PASS FRP-04 Tavily is used only when the key is set, on a factual query');
    passed += 1;
  }

  // ── FRP-05 fail-soft never throws ────────────────────────────────────────────
  {
    const transportFail = async (): Promise<FetchOutcome> => fail('TRANSPORT_FAILED');
    const notJson = async (): Promise<FetchOutcome> => ok('<<not json>>');
    assert.deepEqual(await wikipediaProvider('q', transportFail), []);
    assert.deepEqual(await wikipediaProvider('q', notJson), []);
    const env = { SOLOMON_TAVILY_API_KEY: 'k' } as NodeJS.ProcessEnv;
    assert.deepEqual(await tavilyProvider('q', transportFail, env), []);
    assert.deepEqual(await tavilyProvider('q', notJson, env), []);
    console.log('PASS FRP-05 both providers fail soft to [] on transport failure and bad JSON');
    passed += 1;
  }

  // ── FRP-06 anti-fabrication floor preserved ──────────────────────────────────
  {
    const SNIPPET_SENTINEL = 'SENTINEL_SNIPPET_NEVER_A_PASSAGE_9f3a';
    const wikipediaHits = async () => ({
      hits: [{ url: 'https://en.wikipedia.org/wiki/Restaurant_prices', title: 'Raising restaurant prices', provider: 'wikipedia', snippet: SNIPPET_SENTINEL }],
      provider: 'wikipedia',
      tried: ['wikipedia'],
    });
    const grounded = await groundAnswer('should I raise prices at my restaurant', {
      search: wikipediaHits,
      fetcher: async (url: string): Promise<FetchOutcome> => ok(ARTICLE, url) as FetchOutcome,
      counterSearch: false,
    });
    assert.equal(grounded.grounded, true, 'the fetched article yields passages');
    if (grounded.grounded) {
      assert.ok(grounded.passages.length > 0, 'passages come from the fetched body');
      assert.ok(
        grounded.passages.every((p) => !p.text.includes(SNIPPET_SENTINEL)),
        'a provider snippet is NEVER admitted as a passage — only the read body is',
      );
    }

    // With an empty page, the floor holds: NOT_GROUNDED, no invented answer.
    const empty = await groundAnswer('should I raise prices at my restaurant', {
      search: wikipediaHits,
      fetcher: async (url: string): Promise<FetchOutcome> => ok('<html><body></body></html>', url) as FetchOutcome,
      counterSearch: false,
    });
    assert.equal(empty.grounded, false, 'an unreadable page floor-fails to NOT_GROUNDED');
    console.log('PASS FRP-06 anti-fabrication floor preserved — snippet never a passage, empty page => not grounded');
    passed += 1;
  }

  // ── FRP-07 general news briefing uses the TOP-STORIES feed, not a keyword search ──
  {
    // A general briefing ("news of the week") has no topic, so a keyword SEARCH matched "Week 1"/"Spirit
    // Week" junk. The briefing lane instead pulls Google News TOP-STORIES and skips the term-coverage
    // filter (the feed IS the news; its only query term would be "news"). This asserts the TOP-STORIES
    // URL is fetched, the keyword-search URL is NOT, and a TOPIC news ask is not treated as a briefing.
    const TOP_STORIES_RSS = `<?xml version="1.0"?><rss version="2.0"><channel>
<item><title>US military says three tankers struck in the Gulf - CNN</title><link>https://news.google.com/rss/articles/top1</link></item>
<item><title>Envoys arrive in Moscow ahead of talks - BBC</title><link>https://news.google.com/rss/articles/top2</link></item>
<item><title>Federal judge blocks an executive order - NPR</title><link>https://news.google.com/rss/articles/top3</link></item>
</channel></rss>`;
    let topStoriesFetched = false;
    let keywordSearchFetched = false;
    const fetcher = async (url: string): Promise<FetchOutcome> => {
      if (/^https:\/\/news\.google\.com\/rss\?/.test(url)) { topStoriesFetched = true; return ok(TOP_STORIES_RSS, url); }
      if (url.includes('news.google.com/rss/search')) { keywordSearchFetched = true; return ok(TOP_STORIES_RSS, url); }
      return ok(BOT_SHELL, url); // searxng/scrapers only ever answer a bot-challenge shell here
    };
    const postSpy = async (): Promise<FetchOutcome> => ok('{}');
    assert.equal(isGeneralNewsBriefing('what is the news of the week'), true, 'a bare news-of-the-week ask is a briefing');
    const briefing = await searchWeb('what is the news of the week', { fetcher, postJson: postSpy, env: {} });
    assert.equal(briefing.provider, 'google-news-rss', 'a briefing is served by the Google News lane');
    assert.ok(briefing.tried.includes('google-news-top-stories'), 'the TOP-STORIES lane ran');
    assert.equal(topStoriesFetched, true, 'the top-stories feed URL was fetched');
    assert.equal(keywordSearchFetched, false, 'the keyword SEARCH url was NOT fetched — the briefing skips it');
    assert.ok(briefing.hits.length >= 3, 'multiple top headlines returned — a briefing, not one result');
    // Scope: a TOPIC news ask keeps its subject ("ai") and is NOT a general briefing.
    assert.equal(isGeneralNewsBriefing('latest AI news this week'), false, 'topic news ("AI") is not a general briefing');
    console.log('PASS FRP-07 general news briefing uses the top-stories feed; topic news does not');
    passed += 1;
  }

  // ── FRP-08 a repo question is answered by GitHub, ahead of the scrape ────────
  // The live miss this closes (2026-10-01): "find the github repo YouTube AI Agent Studio by
  // raunakpatil" ran the open-web scrape until the research deadline and returned no source.
  {
    const ASKED = 'find the github repo YouTube AI Agent Studio by raunakpatil — the free automated faceless youtube studio with gemini, edge tts and pexels. is it real and can it actually make money on youtube?';
    const OWNER_REPOS = JSON.stringify({ items: [
      { full_name: 'raunakpatil/portfolio', description: 'My personal site', stargazers_count: 1, pushed_at: '2025-01-02T00:00:00Z' },
      { full_name: 'raunakpatil/youtube-agentic-ai-studio', description: 'A 100% free AI pipeline that researches, scripts, narrates, and uploads faceless YouTube videos — one command', stargazers_count: 34, pushed_at: '2026-06-03T17:03:17Z', license: { spdx_id: 'MIT' } },
    ] });
    const ghCalls: string[] = [];
    let scrapeCalls = 0;
    const fetcher = async (url: string): Promise<FetchOutcome> => {
      if (url.startsWith('https://api.github.com/')) { ghCalls.push(url); return ok(OWNER_REPOS, url); }
      scrapeCalls += 1;
      return ok(BOT_SHELL, url);
    };
    const postSpy = async (): Promise<FetchOutcome> => { throw new Error('post must not be called'); };
    const result = await searchWeb('github repo YouTube AI Agent Studio raunakpatil free automated faceless youtube studio gemini edge tts pexels real make money youtube official GitHub', { fetcher, postJson: postSpy, env: {}, newsQuestion: ASKED });
    assert.equal(result.provider, 'github', 'the GitHub lane answered');
    assert.equal(result.hits[0]?.url, 'https://github.com/raunakpatil/youtube-agentic-ai-studio', 'the asked-for repo ranks first');
    assert.ok(!result.hits.some((h) => h.url.endsWith('/portfolio')), "the owner's unrelated repo is not offered");
    assert.equal(ghCalls.length, 1, 'one GitHub API call');
    assert.match(ghCalls[0]!, /q=user%3Araunakpatil/, '"by raunakpatil" became an owner-scoped search');
    assert.equal(scrapeCalls, 0, 'no scraper was fetched');
    assert.match(result.hits[0]!.snippet, /34 stars/);
    console.log('PASS FRP-08 a repo question is answered by the GitHub lane, owner-scoped, ahead of the scrape');
    passed += 1;
  }

  // ── FRP-09 GitHub lane: explicit slug, keyword fallback, and staying out of the way ──
  {
    const REPO = JSON.stringify({ full_name: 'Lightricks/LTX-Video', description: 'Official repository for LTX-Video', stargazers_count: 9000, pushed_at: '2026-09-01T00:00:00Z' });
    const calls: string[] = [];
    const slug = await githubProvider('is github.com/Lightricks/LTX-Video. still maintained?', async (url) => { calls.push(url); return ok(REPO, url); });
    assert.equal(calls[0], 'https://api.github.com/repos/Lightricks/LTX-Video', 'an explicit slug is read directly, trailing dot dropped');
    assert.equal(slug[0]?.title, 'Lightricks/LTX-Video');

    const kw: string[] = [];
    const SEARCH = JSON.stringify({ items: [{ full_name: 'acme/clip-cutter', description: 'Cut long videos into vertical clips', stargazers_count: 12 }] });
    const viaKeywords = await githubProvider('is there an open source repo that does vertical clip cutting runs 24/7 and/or locally', async (url) => {
      kw.push(url);
      return url.includes('in%3Aname%2Cdescription') && url.includes('vertical') ? ok(SEARCH, url) : ok('{"items":[]}', url);
    });
    assert.ok(!kw.some((u) => /\/repos\//.test(u)), '"24/7" and "and/or" are not read as owner/repo slugs');
    assert.equal(viaKeywords[0]?.url, 'https://github.com/acme/clip-cutter', 'the keyword search finds it');
    assert.ok(kw.length <= 3, 'at most three GitHub calls');

    const madeByAi = await githubProvider('find the repo for a recipe planner made by ai', async (url) =>
      url.includes('user%3Aai') ? ok(JSON.stringify({ items: [{ full_name: 'ai/unrelated', description: 'planner', stargazers_count: 1 }] }), url) : ok('{"items":[]}', url));
    assert.ok(!madeByAi.some((h) => h.title === 'ai/unrelated'), 'one shared word is not enough to accept an owner-scoped hit');

    let touched = 0;
    const none = await githubProvider('what is the tallest mountain on earth', async (url) => { touched += 1; return ok('{}', url); });
    assert.deepEqual(none, [] as FactualHit[]);
    assert.equal(touched, 0, 'a non-repo question never calls GitHub');
    const down = await githubProvider('find the github repo for youtube studio', async () => fail('NETWORK_ERROR'));
    assert.deepEqual(down, [] as FactualHit[], 'GitHub down => empty, never a throw');
    console.log('PASS FRP-09 GitHub lane reads explicit slugs, falls back to keywords, ignores non-repo asks, fails soft');
    passed += 1;
  }

  console.log(`factual retrieval providers PASS (${passed}/9)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
