#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { assessSource, rankSources, describeSourceMix } from '../../server/src/intelligence/source-quality.js';
import { isThrottleSignal, parseWikipediaResults, parseSearchResults } from '../../server/src/intelligence/grounded-answer.js';

// Retrieval was returning a Stack Exchange thread about TIPPING and a personal
// finance question about BANKRUPTCY for a restaurant pricing question, ranked
// identically to a trade publication. Keyword relevance cannot separate them:
// all of them contain "restaurant" and "prices".

function main(): void {
  let passed = 0;

  // SQ-01: THE ACTUAL FAILURE. Forum threads are recognised from host or path.
  for (const url of [
    'https://money.stackexchange.com/questions/117963/is-it-principled-to-tip-less',
    'https://www.reddit.com/r/restaurantowners/comments/abc/pricing',
    'https://www.quora.com/How-do-I-price-a-menu',
    'https://example.com/forum/thread/menu-pricing',
  ]) {
    const a = assessSource({ url });
    assert.equal(a.sourceClass, 'USER_FORUM', `${url} must be recognised as a forum`);
    assert.equal(a.rank, 1, 'forum threads rank lowest');
    assert.match(a.note, /not edited or checked/i);
  }
  console.log('PASS SQ-01 forum and Q&A threads are recognised from host or path and ranked lowest');
  passed += 1;

  // SQ-02: listicles are written to rank in search, not to inform.
  assert.equal(assessSource({ url: 'https://x.com/10-best-ways-to-price-a-menu' }).sourceClass, 'SEO_LISTICLE');
  assert.equal(assessSource({ url: 'https://x.com/a', title: '7 Best Menu Pricing Tips' }).sourceClass, 'SEO_LISTICLE');
  assert.match(assessSource({ url: 'https://x.com/top-5-reasons-to-raise-prices' }).note, /rank in search rather than to inform/i);
  console.log('PASS SQ-02 numbered listicles are recognised from the slug or the title');
  passed += 1;

  // SQ-03: a vendor page has something to sell inside the answer.
  assert.equal(assessSource({ url: 'https://pos-vendor.com/pricing' }).sourceClass, 'VENDOR');
  assert.equal(assessSource({ url: 'https://pos-vendor.com/get-started' }).sourceClass, 'VENDOR');
  assert.match(assessSource({ url: 'https://pos-vendor.com/plans' }).note, /something to sell/i);
  // But a vendor's editorial BLOG is not a pricing page — trade content is
  // often published by vendors and is still the best available source.
  assert.equal(assessSource({ url: 'https://pos.toasttab.com/blog/on-the-line/restaurant-menu-pricing' }).sourceClass, 'PUBLICATION');
  console.log('PASS SQ-03 vendor product pages are demoted; a vendor\'s editorial blog is not');
  passed += 1;

  // SQ-04: reference and institutional sources rank highest.
  for (const url of ['https://en.wikipedia.org/wiki/Pricing', 'https://www.investopedia.com/terms/g/grossmargin.asp', 'https://www.sba.gov/pricing']) {
    assert.equal(assessSource({ url }).rank, 4, `${url} should rank highest`);
  }
  console.log('PASS SQ-04 reference and institutional sources rank highest');
  passed += 1;

  // SQ-05: ranking is BEST-FIRST and DROPS NOTHING. A niche question may have
  // only forum posts, and "I found nothing" would be worse than "these are
  // forum threads, treat them accordingly".
  const hits = [
    { url: 'https://money.stackexchange.com/questions/1/tipping' },
    { url: 'https://pos.toasttab.com/blog/menu-pricing' },
    { url: 'https://x.com/10-best-ways-to-price' },
  ];
  const ranked = rankSources(hits);
  assert.equal(ranked.length, 3, 'nothing may be dropped');
  assert.ok(ranked[0]!.url.includes('toasttab'), 'the trade publication reads first');
  assert.ok(ranked[2]!.url.includes('stackexchange'), 'the forum thread reads last');
  console.log('PASS SQ-05 candidates are ordered best-first and nothing is discarded');
  passed += 1;

  // SQ-06: ordering is STABLE within a rank, so the provider's own ordering
  // still carries information.
  const sameRank = [
    { url: 'https://a.com/article-one' },
    { url: 'https://b.com/article-two' },
    { url: 'https://c.com/article-three' },
  ];
  assert.deepEqual(rankSources(sameRank).map((h) => h.url), sameRank.map((h) => h.url));
  console.log('PASS SQ-06 sources of equal standing keep the provider\'s original order');
  passed += 1;

  // SQ-07: the mix is REPORTED. Silence about a weak evidence base is the
  // failure this exists to prevent.
  const mix = describeSourceMix([
    { url: 'https://money.stackexchange.com/questions/1/x' },
    { url: 'https://x.com/10-best-ways-to-price' },
    { url: 'https://vendor.com/pricing' },
    { url: 'https://pos.toasttab.com/blog/menu-pricing' },
  ]);
  assert.match(mix, /3 of 4 source\(s\) are weak/);
  assert.match(mix, /forum or Q&A thread/);
  assert.match(mix, /listicle/);
  assert.match(mix, /something to sell/);
  // All-solid sources produce NO noise — a warning that always fires is ignored.
  assert.equal(describeSourceMix([{ url: 'https://pos.toasttab.com/blog/a' }, { url: 'https://en.wikipedia.org/wiki/Pricing' }]), '');
  console.log('PASS SQ-07 a weak source mix is stated plainly; a solid one produces no noise');
  passed += 1;

  // ── The retrieval bug behind all of it ─────────────────────────────────────

  // SQ-08: THE ROOT CAUSE. Every HTTP_ERROR and every timeout used to penalty-box
  // the provider for 60s doubling to 16 minutes. So one 404 or one blip demoted
  // the BEST search engine and dropped every later question to weaker ones.
  assert.equal(isThrottleSignal({ ok: false, code: 'HTTP_ERROR', status: 429 }), true, '429 is a real rate limit');
  assert.equal(isThrottleSignal({ ok: false, code: 'HTTP_ERROR', status: 403 }), true, '403 is a real block');
  assert.equal(isThrottleSignal({ ok: false, code: 'HTTP_ERROR', status: 404 }), false, 'a 404 is a miss, not a refusal');
  assert.equal(isThrottleSignal({ ok: false, code: 'HTTP_ERROR', status: 500 }), false, 'a 500 is their fault, not a block on us');
  assert.equal(isThrottleSignal({ ok: false, code: 'TIMEOUT' }), false, 'a timeout is not a refusal');
  assert.equal(isThrottleSignal({ ok: false, code: 'DNS_FAILED' }), false);
  console.log('PASS SQ-08 only 429/403/401 penalise a provider — a 404, a 500 or a timeout no longer demotes the best engine');
  passed += 1;

  // SQ-09: A 2xx WITH NO RESULTS IS A BOT BLOCK, not an empty web. DuckDuckGo
  // answers 202 with a challenge page and Mojeek answers 200 with navigation
  // only; both were being counted as a completed search that found nothing.
  const ddgChallenge = '<html><body><div>Please verify you are human</div></body></html>';
  assert.equal(parseSearchResults(ddgChallenge, 'ddg').length, 0);
  const mojeekNav = ['<a href="https://www.mojeek.com/">Mojeek</a>', '<a href="/about/">About us here</a>'].join('');
  assert.equal(parseSearchResults(mojeekNav, 'mojeek').length, 0, 'navigation is not a result');
  console.log('PASS SQ-09 a challenge page and a nav-only page both parse to zero results, so a soft block cannot pass as a search');
  passed += 1;

  // SQ-10: MediaWiki answers JSON, which the HTML parser cannot read at all.
  const wiki = JSON.stringify({ query: { search: [{ title: 'Pricing strategies' }, { title: 'Gross margin' }] } });
  assert.equal(parseSearchResults(wiki, 'wikipedia').length, 0, 'the HTML parser finds nothing in JSON — this was the bug');
  const parsed = parseWikipediaResults(wiki, 'wikipedia');
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0]!.url, 'https://en.wikipedia.org/wiki/Pricing_strategies');
  assert.equal(parsed[1]!.title, 'Gross margin');
  assert.deepEqual(parseWikipediaResults('not json at all', 'wikipedia'), [], 'malformed JSON yields nothing rather than throwing');
  console.log('PASS SQ-10 the Wikipedia JSON lane parses article results the HTML parser could never see');
  passed += 1;

  console.log(`source quality PASS (${passed}/10)`);
}

main();
