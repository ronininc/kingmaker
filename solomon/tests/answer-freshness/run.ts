#!/usr/bin/env tsx
// Proof: a current-figure question leads with the newest official estimate and quotes each sentence once.
// Measured 2026-09-23 (sbench): "What's the current population of Phoenix, Arizona?" led with "1.7 million
// … as of July 2024" (a vintage behind the Census July 2025 estimate, 1,665,481) and quoted it TWICE from
// two sites. Hermetic: search + page fetch injected into groundAnswer.
import assert from 'node:assert/strict';
import { isCurrentFigureQuestion, passageYear, collapseDuplicatePassages, freshestFirst } from '../../server/src/intelligence/answer-freshness.js';
import { groundAnswer } from '../../server/src/intelligence/grounded-answer.js';
import { isCacheable } from '../../server/src/intelligence/evidence-cache.js';
import type { FetchOutcome } from '../../server/src/runtime/native-web-fetch.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };
const page = (body: string, url: string): FetchOutcome => ({ ok: true, url, requestedUrl: url, status: 200, contentType: 'text/html', body, truncated: false, redirectChain: [], resolvedIp: '93.184.216.34', byteLength: body.length }) as FetchOutcome;
const html = (...ps: string[]) => `<html><body><article>${ps.map((p) => `<p>${p}</p>`).join('')}</article></body></html>`;
const Q = "What's the current population of Phoenix, Arizona?";
const OLD = 'The City of Phoenix is a diverse city with an estimated population of 1.7 million people as of July 2024 and is the fifth largest city in the country.';
const NEW = 'The Census Bureau estimates the population of Phoenix city, Arizona at 1,665,481 as of July 1, 2025, making Phoenix the fifth largest city in the country.';

async function main() {
  const now = new Date('2026-09-23T12:00:00Z');
  check('AF-01 current-figure detection', isCurrentFigureQuestion(Q) && isCurrentFigureQuestion('what is the unemployment rate in Arizona') && !isCurrentFigureQuestion('what is the history of Phoenix') && !isCurrentFigureQuestion('Should I use Stripe or Square?'));
  check('AF-02 passage year', passageYear(OLD, now) === 2024 && passageYear(NEW, now) === 2025 && passageYear('no date here', now) === null && passageYear('founded in 1998, projected to 2099', now) === 1998);
  check('AF-03 syndicated copy collapses to one quote (case/punctuation-insensitive)', collapseDuplicatePassages([{ text: OLD }, { text: OLD.toUpperCase() }, { text: NEW }]).length === 2);
  const kept = [{ text: OLD }, { text: 'Phoenix is the capital of Arizona.' }];
  const fresh = freshestFirst(kept, [...kept, { text: NEW }], now).map((p) => p.text);
  check('AF-04 the newest-dated passage survives the cap and leads (swap, never grow)', fresh.length === 2 && fresh[0] === NEW && fresh[1] === OLD, JSON.stringify(fresh.map((t) => t.slice(0, 30))));

  const searched: string[] = [];
  const grounded = await groundAnswer(Q, {
    forceRefresh: true,
    search: async (q: string) => {
      searched.push(q);
      return q.endsWith('official estimate')
        ? { hits: [{ url: 'https://www.census.gov/quickfacts/fact/table/phoenixcityarizona/PST045225', title: 'U.S. Census Bureau QuickFacts: Phoenix city, Arizona population', provider: 'test' }], provider: 'test', tried: ['test'] }
        : { hits: [
          { url: 'https://www.phoenix.gov/about', title: 'About Phoenix population', provider: 'test' },
          { url: 'https://visitphoenix.example.com/facts', title: 'Phoenix Arizona population facts', provider: 'test' },
          { url: 'https://en.wikipedia.org/wiki/Phoenix,_Arizona', title: 'Phoenix, Arizona population', provider: 'test' },
        ], provider: 'test', tried: ['test'] };
    },
    fetcher: async (url: string) => {
      if (url.includes('census.gov')) return page(html(NEW), url);
      if (url.includes('wikipedia')) return page(html('Phoenix has the largest urban Native American population in Arizona among all cities in the state.'), url);
      return page(html(OLD), url);
    },
  } as never);
  const texts = grounded.grounded ? grounded.passages.map((p) => p.text) : [];
  check('AF-05 a current figure → ONE extra search for the official estimate (even when a city .gov already answered — that was the stale source)', searched.filter((q) => q.endsWith('official estimate')).length === 1, JSON.stringify(searched));
  check('AF-06 the answer LEADS with the newest official figure (1,665,481, July 2025)', texts[0] === NEW, texts[0]?.slice(0, 80) ?? 'none');
  check('AF-07 the syndicated 2024 sentence is quoted ONCE', texts.filter((t) => t === OLD).length <= 1, `${texts.filter((t) => t === OLD).length} copies`);
  check('AF-08 both syndicating sites stay listed as sources (corroboration kept)', grounded.grounded && grounded.sources.filter((s) => /phoenix\.gov|visitphoenix/.test(s.url)).length === 2, grounded.grounded ? grounded.sources.map((s) => s.url).join(' | ') : '');

  check('AF-09 a CURRENT-figure question is never cached (was served stale for hours)', !isCacheable(Q).cacheable && !isCacheable('what is the most recent unemployment rate').cacheable && isCacheable('what is a profit margin').cacheable, isCacheable(Q).reason);

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `answer-freshness checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('ANSWER_FRESHNESS_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
