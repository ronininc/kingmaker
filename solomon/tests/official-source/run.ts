#!/usr/bin/env tsx
// Proof: when a question compares named products, the makers' own docs are searched for and read first.
// Measured 2026-09-23 (sbench): "Should I host … on Cloudflare Workers or Cloudflare Pages?" was grounded
// on a customer case study + an agency blog; developers.cloudflare.com never entered the candidates.
// Hermetic: search + page fetch injected into groundAnswer.
import assert from 'node:assert/strict';
import { productPhrases, brandsOf, isProductComparison, officialBrandOf, preferOfficial, officialDocsQuery, officialFigureStatements, officialPassageQualifies, nonProductTerms } from '../../server/src/intelligence/official-source.js';
import { groundAnswer } from '../../server/src/intelligence/grounded-answer.js';
import type { FetchOutcome } from '../../server/src/runtime/native-web-fetch.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

const Q = 'Should I host new client restaurant sites on Cloudflare Workers or Cloudflare Pages?';
const page = (body: string, url: string): FetchOutcome => ({ ok: true, url, requestedUrl: url, status: 200, contentType: 'text/html', body, truncated: false, redirectChain: [], resolvedIp: '93.184.216.34', byteLength: body.length }) as FetchOutcome;
const html = (p: string) => `<html><body><article><p>${p}</p></article></body></html>`;

async function main() {
  // ── Recognition (universal: brands come from the question, official from the domain) ──
  check('OS-01 product phrases + the maker', JSON.stringify(productPhrases(Q)) === '["Cloudflare Workers","Cloudflare Pages"]' && JSON.stringify(brandsOf(Q)) === '["cloudflare"]', `${JSON.stringify(productPhrases(Q))} ${JSON.stringify(brandsOf(Q))}`);
  check('OS-02 two makers', JSON.stringify(brandsOf('Should I use Stripe or Square for card payments at a small taco shop?')) === '["stripe","square"]');
  check('OS-03 comparison detection', isProductComparison(Q) && !isProductComparison('What is Cloudflare Workers?') && !isProductComparison('should I raise prices or not'));
  check('OS-04 official = the brand\'s own registrable domain (squareup ⊃ square), never a lookalike',
    officialBrandOf('https://developers.cloudflare.com/workers/', ['cloudflare']) === 'cloudflare'
    && officialBrandOf('https://squareup.com/us/en/payments', ['square']) === 'square'
    && officialBrandOf('https://cloudflare-tips.blogspot.com/x', ['cloudflare']) === null
    && officialBrandOf('https://www.forbes.com/advisor/square-vs-stripe/', ['stripe', 'square']) === null);
  const ordered = preferOfficial([
    { url: 'https://valiantweb.co/build/how-to-choose-a-web-stack/' },
    { url: 'https://www.cloudflare.com/case-studies/dig/' },
    { url: 'https://developers.cloudflare.com/workers/static-assets/' },
  ], ['cloudflare']).map((h) => h.url);
  check('OS-05 docs first, then the maker\'s other pages, then the rest (nothing dropped)', ordered.join(' ') === 'https://developers.cloudflare.com/workers/static-assets/ https://www.cloudflare.com/case-studies/dig/ https://valiantweb.co/build/how-to-choose-a-web-stack/', ordered.join(' | '));
  check('OS-06 the docs query names the products', officialDocsQuery(Q) === 'Cloudflare Workers vs Cloudflare Pages official documentation' && officialDocsQuery('what is a sales pipeline') === null, String(officialDocsQuery(Q)));

  // ── groundAnswer end to end ──
  const searched: string[] = [];
  const fetched: string[] = [];
  const grounded = await groundAnswer(Q, {
    forceRefresh: true,
    search: async (q: string) => {
      searched.push(q);
      return q.includes('official documentation')
        ? { hits: [{ url: 'https://developers.cloudflare.com/workers/static-assets/migration-guides/migrate-from-pages/', title: 'Migrate from Pages to Workers · Cloudflare Workers docs', provider: 'test' }], provider: 'test', tried: ['test'] }
        : { hits: [
          { url: 'https://valiantweb.co/build/how-to-choose-a-web-stack/', title: 'How to choose a web stack for client restaurant sites: Cloudflare Pages or Workers', provider: 'test' },
          { url: 'https://www.cloudflare.com/case-studies/dig/', title: 'Dig restaurant site on Cloudflare Workers and Pages', provider: 'test' },
        ], provider: 'test', tried: ['test'] };
    },
    fetcher: async (url: string) => {
      fetched.push(url);
      if (url.includes('developers.cloudflare.com')) return page(html('For new projects, Cloudflare recommends Cloudflare Workers with static assets over Cloudflare Pages; Workers now supports the features that previously required Pages for client sites.'), url);
      if (url.includes('valiantweb')) return page(html('For client restaurant sites we often host on Cloudflare Pages because it is simple for a static site.'), url);
      return page(html('Dig runs its restaurant ordering site on Cloudflare Workers and Cloudflare Pages.'), url);
    },
  } as never);
  check('OS-07 an official case study but no DOCS page in the first pass → ONE extra search for the makers\' documentation', searched.filter((q) => q === 'Cloudflare Workers vs Cloudflare Pages official documentation').length === 1, JSON.stringify(searched));
  check('OS-08 the official docs page was read', fetched.some((u) => u.includes('developers.cloudflare.com')), fetched.join(' | '));
  const firstSource = grounded.grounded ? grounded.sources[0]?.url ?? '' : '';
  check('OS-09 the answer leads with the maker\'s documentation', grounded.grounded && firstSource.includes('developers.cloudflare.com'), grounded.grounded ? grounded.sources.map((x) => x.url).join(' | ') : grounded.reason);

  searched.length = 0;
  await groundAnswer('What is a profit margin for a restaurant?', { forceRefresh: true, search: async (q: string) => { searched.push(q); return { hits: [{ url: 'https://example.com/a', title: 'Restaurant profit margin', provider: 'test' }], provider: 'test', tried: ['test'] }; }, fetcher: async (url: string) => page(html('A restaurant profit margin is profit divided by revenue.'), url) } as never);
  check('OS-10 a non-comparison question issues NO docs search', !searched.some((q) => /official documentation/.test(q)), JSON.stringify(searched));

  // ── A maker's pricing page (measured live: read, then rejected for never saying "taco shop") ──
  const STRIPE_CARD = 'Pricing built for businesses of all sizes\n\nStandard\n\nAccess a complete payments platform with simple, pay-as-you-go pricing. No setup fees, monthly fees, or hidden fees.\n\nGet started\n\n2.9% + 30¢\n\nper successful transaction for domestic cards\n\nCustom';
  check('OS-11 a pricing card\'s split lines join into one statement', JSON.stringify(officialFigureStatements(STRIPE_CARD)) === '["2.9% + 30¢ per successful transaction for domestic cards."]', JSON.stringify(officialFigureStatements(STRIPE_CARD)));
  const SQ = 'Should I use Stripe or Square for card payments at a small taco shop?';
  check('OS-12 the product names do not count as touching the question', JSON.stringify(nonProductTerms(['stripe', 'square', 'card', 'payments', 'taco'], SQ)) === '["card","payments","taco"]');
  check('OS-13 a deciding attribute qualifies; marketing figures and JSON-LD debris do not',
    officialPassageQualifies('2.9% + 30¢ per successful transaction for domestic cards.', 0.2)
    && !officialPassageQualifies('100+ category leaders each process more than $1 billion per year on Stripe.', 0)
    && !officialPassageQualifies('\\u003Ca href=\\"https://squareup.com/us/en/payments/our-fees\\">See all processing rates\\u003C/a>"}},{"@type":"Question"', 0.3));
  const priced = await groundAnswer(SQ, {
    forceRefresh: true,
    search: async (q: string) => ({ hits: q.includes('official documentation') ? [] : [{ url: 'https://stripe.com/pricing', title: 'Stripe Pricing & Fees', provider: 'test' }], provider: 'test', tried: ['test'] }),
    fetcher: async (url: string) => page(`<html><body><main><h1>Pricing built for businesses of all sizes</h1><p>Access a complete payments platform with simple, pay-as-you-go pricing.</p><h2>2.9% + 30¢</h2><p>per successful transaction for domestic cards</p><h2>2.9% + 30¢</h2><p>per successful transaction for domestic cards</p><p>100+ category leaders each process more than $1 billion per year on Stripe.</p></main></body></html>`, url),
  } as never);
  const pricedText = priced.grounded ? priced.passages.map((p) => p.text) : [];
  check('OS-14 end to end: the maker\'s pricing page (title never says "payments") is read and its rate is the evidence, once', pricedText.filter((t) => t.startsWith('2.9% + 30¢ per successful transaction')).length === 1 && !pricedText.some((t) => /\$1 billion/.test(t)), JSON.stringify(pricedText));

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `official-source checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('OFFICIAL_SOURCE_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
