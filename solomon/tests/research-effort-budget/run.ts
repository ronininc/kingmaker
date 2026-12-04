#!/usr/bin/env tsx
// RESEARCH-EFFORT BUDGET — a simple world-update question must not fan out like an engineering project.
// 2026-09-28 15:47-15:51Z (solomon.log): one spoken world-update ask → 7 news searches, 15 Google News
// wrapper resolves (all TIMEOUT), 13 background captures, 32-134 s turns. Hermetic: every search and
// page fetch is a stub; no network, no model, no Chrome capture is started.

import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-research-effort-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';

let passed = 0;
const pass = (name: string) => { passed += 1; console.log(`PASS ${name}`); };

async function main() {
  const effort = await import('../../server/src/intelligence/research-effort.js');
  const ga = await import('../../server/src/intelligence/grounded-answer.js');
  const { queueSourceCaptures } = await import('../../server/src/runtime/background-source-capture.js');
  const { classifyResearchEffort, researchBudgetFor, claimResearchTurn, selectCapturesForResearchTurn, __resetPendingResearchTurns } = effort;
  const { groundAnswer, resetGroundingCache, __resetFailedWrapperMemo, parseRssResults } = ga;

  // Capture the one-line research log.
  const researchLines: Array<Record<string, any>> = [];
  const origLog = console.log;
  console.log = (...args: unknown[]) => {
    const line = String(args[0] ?? '');
    if (line.includes('"context":"research-effort"')) { try { researchLines.push(JSON.parse(line)); } catch { /* not json */ } }
    else if (!line.startsWith('{"ts"')) origLog(...args);
  };

  // ── RE-01 classification ─────────────────────────────────────────────────────────────────────────
  for (const q of ['what happened in the world today', "what's the latest on the Fed", 'who won the Suns game last night',
    "what's the price of bitcoin", 'when is the next full moon', 'where is the Eiffel Tower', 'tell me what happened in finance this week']) {
    assert.equal(classifyResearchEffort(q).tier, 'SIMPLE', q);
  }
  for (const q of ['compare Stripe vs Square fees for a taco shop', 'explain how inflation works', 'should I raise prices at my restaurant',
    "what's the current population of Phoenix", 'what is the tallest mountain in Arizona']) {
    assert.equal(classifyResearchEffort(q).tier, 'STANDARD', q);
  }
  for (const q of ['plan an entire electric car from the ground up', 'research thoroughly the market for solid-state batteries',
    'design a whole delivery drone and its charging network', 'help me engineer a food truck kitchen layout', 'how would we build a car']) {
    assert.equal(classifyResearchEffort(q).tier, 'DEEP', q);
  }
  assert.equal(classifyResearchEffort('who will build the new stadium').tier, 'SIMPLE', 'a news noun "build" is not a design ask');
  pass('RE-01 SIMPLE / STANDARD / DEEP classified from the wording before any fetch');

  // ── RE-02 config overrides ───────────────────────────────────────────────────────────────────────
  assert.deepEqual(researchBudgetFor('SIMPLE', {}), { maxSearches: 1, maxReads: 3, earlyExitSources: 1 });
  assert.deepEqual(researchBudgetFor('STANDARD', {}), { maxSearches: 2, maxReads: 5, earlyExitSources: 0 });
  assert.equal(researchBudgetFor('SIMPLE', { SOLOMON_RESEARCH_SIMPLE_MAX_READS: '2', SOLOMON_RESEARCH_SIMPLE_MAX_SEARCHES: '0' } as never).maxReads, 2);
  assert.equal(researchBudgetFor('SIMPLE', { SOLOMON_RESEARCH_SIMPLE_MAX_SEARCHES: '0' } as never).maxSearches, 1, 'never below one search');
  assert.equal(researchBudgetFor('SIMPLE', { SOLOMON_RESEARCH_EFFORT: 'off' } as never).maxSearches, Number.POSITIVE_INFINITY);
  pass('RE-02 limits are env-overridable; SOLOMON_RESEARCH_EFFORT=off restores full breadth');

  // ── Stubbed news world ───────────────────────────────────────────────────────────────────────────
  const date = new Date(Date.now() - 60_000).toUTCString();
  const STORIES = [
    ['World leaders gather in Geneva for emergency summit', 'reuters.com', 'world/geneva-summit'],
    ['Markets across the world steady after central bank move', 'apnews.com', 'article/markets-steady'],
    ['Storm batters coastal towns across the region', 'bbc.com', 'news/world-storm'],
    ['Election results reshape parliament overnight', 'aljazeera.com', 'news/election-results'],
    ['Aid convoy reaches border crossing after delays', 'theguardian.com', 'world/aid-convoy'],
  ] as const;
  const wrapperOf = (i: number) => `https://news.google.com/rss/articles/CBMiSTORY${i}?oc=5`;
  const articleOf = (i: number) => `https://www.${STORIES[i]![1]}/${STORIES[i]![2]}`;
  // embed=true: the item's description carries the publisher article href (resolve from the item itself).
  const feed = (embed: boolean) => `<rss><channel>${STORIES.map(([title, host], i) => `<item><title>${title}</title><link>${wrapperOf(i)}</link><pubDate>${date}</pubDate>`
    + `<description>${embed ? `&lt;a href="${articleOf(i)}"&gt;${title}&lt;/a&gt;` : `&lt;a href="${wrapperOf(i)}"&gt;${title}&lt;/a&gt;`}</description>`
    + `<source url="https://www.${host}">${host}</source></item>`).join('')}</channel></rss>`;
  const ARTICLE = (title: string) => `<html><head><title>${title}</title></head><body><p>World leaders said the world summit today will shape how the world responds to the crisis across the world.</p></body></html>`;

  const makeFetcher = (opts: { embed: boolean; wrapperMode?: 'redirect' | 'fail' }) => {
    const calls: string[] = [];
    const fetcher = async (url: string): Promise<any> => {
      calls.push(url);
      if (url.includes('/rss/search')) return { ok: true, url, body: feed(opts.embed), contentType: 'application/rss+xml', status: 200 };
      if (url.includes('osirisai.live') || url.includes('bing.com')) return { ok: true, url, body: '[]', status: 200 };
      const wrapperIndex = STORIES.findIndex((_, i) => url === wrapperOf(i));
      if (wrapperIndex >= 0) {
        if (opts.wrapperMode === 'fail') return { ok: false, code: 'TIMEOUT', reason: 'stub timeout', url };
        // A redirecting wrapper lands on the publisher page — its body is reused, not fetched again.
        return { ok: true, url: articleOf(wrapperIndex), body: ARTICLE(STORIES[wrapperIndex]![0]), status: 200 };
      }
      const articleIndex = STORIES.findIndex((_, i) => url === articleOf(i));
      if (articleIndex >= 0) return { ok: true, url, body: ARTICLE(STORIES[articleIndex]![0]), status: 200 };
      throw new Error('unexpected fetch ' + url);
    };
    const count = (pred: (u: string) => boolean) => calls.filter(pred).length;
    return { calls, fetcher, searches: () => count((u) => u.includes('/rss/search') || u.includes('osirisai') || u.includes('bing.com')),
      wrappers: () => count((u) => u.includes('/rss/articles/')), articles: () => count((u) => STORIES.some((_, i) => u === articleOf(i))) };
  };
  const QUESTION = 'what happened in the world today';

  // ── RE-03 SIMPLE: one search, embedded publisher URL, early exit after the first source ────────────
  resetGroundingCache(); __resetFailedWrapperMemo(); __resetPendingResearchTurns(); researchLines.length = 0;
  {
    const f = makeFetcher({ embed: true });
    const res = await groundAnswer(QUESTION, { fetcher: f.fetcher, forceRefresh: true, tenantId: 't-simple' });
    assert.ok(res.grounded, 'the world update grounds');
    if (!res.grounded) return;
    assert.equal(res.researchEffort?.tier, 'SIMPLE');
    assert.equal(f.searches(), 1, `SIMPLE sends ONE discovery request, got ${f.calls.join(' | ')}`);
    assert.equal(res.researchEffort?.searches, 1);
    assert.equal(f.wrappers(), 0, 'items carrying the publisher URL are read directly — no wrapper fetch');
    assert.equal(f.articles(), 1, 'the first source answered, so reading stopped there');
    assert.equal(res.researchEffort?.reads, 1);
    assert.equal(res.researchEffort?.earlyExit, true);
    assert.ok((res.researchEffort?.reads ?? 99) <= 3);
    assert.ok(res.passages.some((p) => !p.belowStrictFloor && p.url === articleOf(0)), 'the deep passage comes from the publisher page');
    assert.ok(res.sources.length > 1, 'unread headlines still stand as headline-level evidence (no fetch)');
    // Capture ≤ reads, and a SIMPLE voice turn captures only what it actually read and quoted.
    const record = claimResearchTurn('t-simple', res.sources.map((s) => s.url));
    assert.ok(record, 'the capture site can claim the research turn by its source URLs');
    assert.equal(record!.captureCap, 1);
    const voicePicked = selectCapturesForResearchTurn(res.sources, record!, 'voice');
    assert.deepEqual(voicePicked.map((s) => s.url), [articleOf(0)]);
    assert.ok(selectCapturesForResearchTurn(res.sources, record!, 'text').length <= record!.reads, 'captures never exceed reads');
  }
  pass('RE-03 SIMPLE world update: 1 search, 0 wrapper fetches, 1 read (early exit), captures ≤ reads and only cited on voice');

  // ── RE-04 wrapper-only items: resolve budgeted to reads, resolved body reused ──────────────────────
  resetGroundingCache(); __resetFailedWrapperMemo(); __resetPendingResearchTurns();
  {
    const f = makeFetcher({ embed: false, wrapperMode: 'redirect' });
    const res = await groundAnswer(QUESTION, { fetcher: f.fetcher, forceRefresh: true });
    assert.ok(res.grounded);
    assert.equal(f.searches(), 1);
    assert.ok(f.wrappers() <= 3, 'wrapper resolves are capped at the read budget');
    assert.equal(f.wrappers(), 1, 'first resolved source answered — no more resolves');
    assert.equal(f.articles(), 0, 'the redirect already delivered the publisher page; it is not fetched twice');
    assert.equal(res.researchEffort?.resolves, 1);
  }
  pass('RE-04 wrapper-only items: resolves ≤ read budget, the redirect body is reused (no second fetch)');

  // ── RE-05 failed wrappers are skipped, never re-fetched, and remembered across turns ───────────────
  resetGroundingCache(); __resetFailedWrapperMemo(); __resetPendingResearchTurns(); researchLines.length = 0;
  {
    const f = makeFetcher({ embed: false, wrapperMode: 'fail' });
    const res = await groundAnswer(QUESTION, { fetcher: f.fetcher, forceRefresh: true, tenantId: 't-fail' });
    assert.ok(res.grounded, 'headlines still answer when no publisher could be resolved');
    assert.equal(f.wrappers(), 3, 'each of the 3 read slots tried its wrapper exactly once (no re-fetch as the article)');
    assert.equal(res.researchEffort?.reads, 0);
    // Capture site integration: 0 reads → 0 captures, and no Chrome is launched.
    const queued = queueSourceCaptures({ tenantId: 't-fail', conversationId: 'c', mode: 'voice', sources: res.grounded ? res.sources.map((s) => ({ url: s.url })) : [] });
    assert.equal(queued.queued, 0, 'a turn that read nothing captures nothing');
    const line = researchLines.find((l) => l.meta?.tier === 'SIMPLE');
    assert.ok(line, 'one research-effort line was logged');
    for (const key of ['tier', 'searches', 'reads', 'captures', 'ms']) assert.ok(key in line!.meta, `log line carries ${key}`);
    assert.equal(line!.meta.captures, 0);
    const again = makeFetcher({ embed: false, wrapperMode: 'fail' });
    resetGroundingCache();
    const second = await groundAnswer(QUESTION, { fetcher: again.fetcher, forceRefresh: true });
    assert.equal(again.wrappers(), 0, 'wrappers that just failed are not retried on the next turn');
    assert.ok((second.researchEffort?.resolvesSaved ?? 0) >= 3);
  }
  pass('RE-05 failed wrappers stay headlines, are not re-fetched or retried; the turn logs tier/searches/reads/captures/ms');

  // ── RE-06 DEEP keeps the broad fan-out ─────────────────────────────────────────────────────────────
  resetGroundingCache(); __resetFailedWrapperMemo(); __resetPendingResearchTurns();
  {
    const f = makeFetcher({ embed: true });
    const res = await groundAnswer(QUESTION, { fetcher: f.fetcher, forceRefresh: true, researchTier: 'DEEP' });
    assert.ok(res.grounded);
    assert.equal(f.calls.filter((u) => u.includes('/rss/search')).length, 2, 'DEEP runs both planned queries');
    assert.ok(f.calls.some((u) => u.includes('osirisai')), 'DEEP consults OSIRIS in parallel');
    assert.ok(f.articles() >= 4, `DEEP reads broadly, got ${f.articles()}`);
    assert.equal(res.researchEffort?.earlyExit, false);
    const classified = classifyResearchEffort('research thoroughly what happened in the world today');
    assert.equal(classified.tier, 'DEEP');
  }
  pass('RE-06 DEEP keeps both queries + OSIRIS and reads the whole candidate set');

  // ── RE-07 general (non-news) lane: SIMPLE early exit + no extra searches ───────────────────────────
  resetGroundingCache(); __resetPendingResearchTurns();
  {
    let searchCalls = 0; const reads: string[] = [];
    const page = (title: string) => `<html><head><title>${title}</title></head><body><p>The Eiffel Tower is located in Paris on the Champ de Mars in France.</p></body></html>`;
    const res = await groundAnswer('where is the Eiffel Tower', {
      search: async () => { searchCalls += 1; return { hits: [1, 2, 3, 4, 5].map((i) => ({ url: `https://site${i}.example.org/eiffel-tower`, title: 'Eiffel Tower location', provider: 'test' })), provider: 'test', tried: ['test'] }; },
      fetcher: async (url: string) => { reads.push(url); return { ok: true, url, body: page('Eiffel Tower'), status: 200 } as any; },
    });
    assert.ok(res.grounded);
    assert.equal(searchCalls, 1);
    assert.equal(reads.length, 1, `early exit after the first grounding source, read ${reads.length}`);
  }
  pass('RE-07 general lane: SIMPLE fact makes 1 search and stops after the first grounding page');

  // RSS parser unit: Bing click-through and path-less <source url> handling.
  const [bingHit] = parseRssResults('<rss><item><title>Bing click through item title</title><link>https://www.bing.com/news/apiclick.aspx?url=https%3a%2f%2fwww.npr.org%2f2026%2f09%2f28%2fstory</link></item></rss>', 'bing-rss');
  assert.equal(bingHit?.publisherArticleUrl, 'https://www.npr.org/2026/09/28/story');
  const [rootOnly] = parseRssResults(`<rss><item><title>Wrapper only item title</title><link>${wrapperOf(0)}</link><source url="https://www.reuters.com">Reuters</source></item></rss>`, 'google-news-rss');
  assert.equal(rootOnly?.publisherArticleUrl, undefined, 'a bare publisher homepage is not the article');
  pass('RE-08 feed parser: unwraps Bing click-throughs, refuses bare homepages as the article');

  console.log = origLog;
  __resetPendingResearchTurns();
  console.log(`research-effort-budget: ${passed} checks passed`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
