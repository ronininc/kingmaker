import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-news-')), 'data');
process.env.SOLOMON_NIM_ENABLED = '0';
async function main() {
  const { compileSearchQuery, buildNewsSearchPlan, acceptsNewsHit, isRecentNewsRequest, groundAnswer, resetGroundingCache } = await import('../../server/src/intelligence/grounded-answer.js');
  const { buildGroundedInformationalResult } = await import('../../server/src/intelligence/informational-engine.js');
  const query = 'tell me what happened in finance this week';
  assert.equal(compileSearchQuery(query).query.includes('finance week'), false);
  assert.equal(isRecentNewsRequest('what happened in finance in 2008'), false);
  assert.equal(isRecentNewsRequest('what is the current margin sweet spot?'), false);
  const plan = buildNewsSearchPlan(query);
  assert.equal(plan.queries.length, 2);
  const date = new Date(Date.now() - 86_400_000).toUTCString();
  const good = { title: 'Stocks rise as inflation eases', url: 'https://reuters.com/markets/update', provider: 'fixture', publishedAt: new Date(date).toISOString() };
  assert.ok(acceptsNewsHit(good, plan));
  for (const hit of [
    { ...good, publishedAt: '2020-01-01T00:00:00Z' },
    { ...good, publishedAt: new Date(Date.now() + 86_400_000).toISOString() },
    { ...good, publishedAt: undefined },
    { ...good, url: 'https://dealroom.co/events/abu-dhabi-finance-week-2026/' },
    { ...good, title: 'A new restaurant opens downtown' },
  ]) assert.equal(acceptsNewsHit(hit, plan), false);
  const rss = (title: string, url: string, published = date, publisher = 'https://reuters.com') => `<item><title>${title}</title><link>${url}</link><pubDate>${published}</pubDate><source url="${publisher}">Publisher</source></item>`;
  const calls: string[] = [];
  const fetcher = async (url: string): Promise<any> => {
    calls.push(url);
    if (!url.includes('/rss/search')) throw new Error('Unexpected fetch ' + url);
    const first = new URL(url).searchParams.get('q')!.includes('financial markets');
    const body = `<rss><channel>${first
      ? rss('Abu Dhabi Finance Week conference', 'https://dealroom.co/events/finance-week/') + rss('Stocks rise as inflation eases', good.url) + rss('Stocks fell years ago', 'https://old.example/story', 'Mon, 01 Jan 2024 00:00:00 GMT')
      : rss('Stocks rise as inflation eases', good.url) + rss('Bonds rally after central bank announcement', 'https://apnews.com/bonds', date, 'https://apnews.com') + rss('Economic growth report released', 'https://bbc.com/economy', date, 'https://bbc.com')
    }</channel></rss>`;
    return { ok: true, url, body, contentType: 'application/rss+xml', status: 200 };
  };
  // Breadth under a DEEP budget (research-effort.ts): both planned queries + OSIRIS. A SIMPLE ask of the same
  // shape sends ONE query — proven in tests/research-effort-budget.
  const grounding = await groundAnswer(query, { fetcher, forceRefresh: true, researchTier: 'DEEP' });
  assert.equal(calls.filter(url => url.includes('/rss/search')).length, 2, 'One weak source must not terminate research');
  assert.ok(calls.includes('https://osirisai.live/api/news'), 'Current-news research must consult the bounded OSIRIS discovery feed');
  assert.ok(grounding.grounded);
  if (!grounding.grounded) throw new Error(grounding.reason);
  assert.equal(grounding.sources.length, 3, 'Reject old/event results and deduplicate repeated reports');
  assert.equal(grounding.searchQueries?.length, 2);
  assert.equal(grounding.belowStrictFloor, true, 'Headlines cannot claim full article verification');
  const answer = await buildGroundedInformationalResult({ query, tenantId: 'fixture' }, { confidence: 1 }, async () => grounding, {
    forceRefresh: true, reasoner: async () => { throw new Error('A news brief must not call the business-advice reasoner'); },
  });
  assert.equal(answer.framework, 'informational-news-digest');
  assert.match(answer.executiveSummary, /Stocks rise as inflation eases/);
  assert.match(answer.executiveSummary, /Bonds rally/);
  assert.match(answer.executiveSummary, /Historical cross-check:/);
  assert.match(String((answer as any).historicalCheckSummary), /No verified local record overlapped/i);
  assert.doesNotMatch(answer.executiveSummary, /margin|fulfillment|cash flow|converge on/);
  assert.equal(answer.sources?.length, 3);
  assert.equal(answer.belowStrictFloor, true);
  resetGroundingCache();
  const controller = new AbortController(); controller.abort();
  let cancelledCalls = 0;
  const cancelled = await groundAnswer(query, { forceRefresh: true, signal: controller.signal, fetcher: async () => { cancelledCalls++; throw new Error('Cancelled'); } });
  assert.equal(cancelledCalls, 0); assert.equal(cancelled.grounded, false);
  const unavailable = await buildGroundedInformationalResult({ query }, { confidence: 1 }, async () => ({ grounded: false, query, reason: 'Offline', unread: [] }), { forceRefresh: true });
  assert.equal(unavailable.framework, 'informational-news-unavailable');
  assert.doesNotMatch(unavailable.executiveSummary, /margin|revenue|cash flow/);
  console.log('PASS current news: two searches, topic/date rejection, duplicate removal, actual findings, honest shallow evidence, cancellation, no advice fallback');
}
main().catch(error => { console.error(error); process.exitCode = 1; });
