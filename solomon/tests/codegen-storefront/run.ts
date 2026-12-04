#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { buildStorefrontFiles, storefrontBriefFor } from '../../server/src/runtime/codegen-storefront.js';

const PROMPT = 'build a dropshipping storefront for smart glasses, watches, earbuds, old school ipods, raspberry pi and motherboards';

function main(): void {
  let passed = 0;

  // CSF-01: Solomon derives the niches from the prompt (not a hardcoded single store).
  const brief = storefrontBriefFor('Ronin Tech', PROMPT);
  const slugs = brief.niches.map((n) => n.slug);
  for (const expected of ['smart-glasses', 'smart-watches', 'earbuds', 'retro-tech', 'motherboards']) {
    assert.ok(slugs.includes(expected), `expected niche ${expected} in ${slugs.join(',')}`);
  }
  // The prompt still asks for raspberry pi: that category was removed (operator, 2026-10-06).
  assert.ok(!slugs.includes('raspberry-pi'), `raspberry-pi must not be a niche: ${slugs.join(',')}`);
  console.log(`PASS CSF-01 niches derived from the prompt: ${slugs.join(', ')}`);
  passed += 1;

  // CSF-01b: no prompt produces a Raspberry Pi category or product — not a Pi-only ask,
  // not an SBC ask, and not the full "every kind of smart tech" catalog.
  for (const ask of ['a raspberry pi store', 'single-board computers and pi 5 kits', 'every kind of smart tech']) {
    const askFiles = buildStorefrontFiles('Ronin Tech', ask);
    const leaked = Object.entries(askFiles).filter(([, content]) => /raspberry|single-board/i.test(content)).map(([name]) => name);
    assert.deepEqual(leaked, [], `"${ask}" leaked a Raspberry Pi category into ${leaked.join(', ')}`);
  }
  console.log('PASS CSF-01b no prompt generates a Raspberry Pi category or product');
  passed += 1;

  // CSF-02: every niche gets its own SEO landing page + the core site files exist.
  const files = buildStorefrontFiles('Ronin Tech', PROMPT);
  for (const required of ['index.html', 'styles.css', 'script.js', 'sitemap.xml', 'robots.txt', 'SEO.md', 'catalog/storefront.json']) {
    assert.ok(files[required], `missing ${required}`);
  }
  for (const slug of slugs) assert.ok(files[`${slug}.html`], `missing landing page ${slug}.html`);
  console.log(`PASS CSF-02 core files + ${slugs.length} per-niche SEO landing pages generated`);
  passed += 1;

  // CSF-03: schema.org Product/Offer JSON-LD is valid, parseable structured data.
  const index = files['index.html'];
  const blocks = [...index.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
  assert.ok(blocks.length > 0, 'no JSON-LD emitted');
  for (const b of blocks) {
    assert.equal(b['@context'], 'https://schema.org');
    assert.equal(b['@type'], 'Product');
    assert.ok(b.name && b.sku);
    assert.equal(b.offers['@type'], 'Offer');
    assert.ok(/^\d+\.\d{2}$/.test(b.offers.price), `price not decimal: ${b.offers.price}`);
    assert.equal(b.offers.priceCurrency, 'USD');
  }
  console.log(`PASS CSF-03 ${blocks.length} valid schema.org Product/Offer JSON-LD blocks (rich-result eligible)`);
  passed += 1;

  // CSF-04: sitemap lists the home page + every niche page; robots points at it.
  const sitemap = files['sitemap.xml'];
  assert.ok(sitemap.includes('<loc>https://ronininc.org</loc>'));
  for (const slug of slugs) assert.ok(sitemap.includes(`${slug}.html`), `sitemap missing ${slug}`);
  assert.ok(files['robots.txt'].includes('Sitemap: https://ronininc.org/sitemap.xml'));
  console.log('PASS CSF-04 sitemap.xml covers home + every niche page; robots.txt references it');
  passed += 1;

  // CSF-05: canonical + meta description on every page (technical SEO baseline).
  for (const slug of slugs) {
    const page = files[`${slug}.html`];
    assert.ok(page.includes(`<link rel="canonical" href="https://ronininc.org/${slug}.html" />`), `no canonical on ${slug}`);
    assert.ok(page.includes('<meta name="description"'), `no description on ${slug}`);
  }
  console.log('PASS CSF-05 canonical URL + meta description on every landing page');
  passed += 1;

  // CSF-06: the storefront takes money via an EXTERNAL hosted checkout and never
  // collects card data itself — no card inputs anywhere in the generated site.
  const allHtml = Object.entries(files).filter(([k]) => k.endsWith('.html')).map(([, v]) => v).join('\n');
  assert.ok(/data-buy=/.test(allHtml), 'no buy action rendered');
  assert.ok(!/type="password"|autocomplete="cc-|name="card|cardnumber|cvv|cvc/i.test(allHtml), 'generated store must never collect card data');
  assert.ok(files['script.js'].includes('/api/storefront/orders'), 'order capture not wired');
  assert.ok(files['script.js'].includes('checkoutUrl'), 'external checkout handoff not wired');
  console.log('PASS CSF-06 buy action posts the order to Solomon then hands off to external checkout; zero card fields');
  passed += 1;

  // CSF-07: MARGIN PROTECTION — a source cost supplied to Solomon must never be
  // rendered into any public file. Only the customer-facing price is public.
  const withCost = buildStorefrontFiles('Ronin Tech', 'mini pc store', {
    niches: [{
      slug: 'mini-pcs',
      title: 'Mini PCs',
      intro: 'Compact computers.',
      products: [{ id: 'minipc', name: 'Mini PC (N100)', priceMinor: 9900, sourceCostMinor: 4200, blurb: 'Compact PC.' }],
    }],
  });
  // Every shipped file — the catalog JSON included: it sits in the deployable root.
  const publicFiles = Object.entries(withCost);
  for (const [name, content] of publicFiles) {
    assert.ok(!content.includes('4200'), `source cost leaked into ${name}`);
    assert.ok(!/sourceCost/i.test(content), `sourceCost field leaked into ${name}`);
  }
  assert.ok(withCost['index.html'].includes('$99.00'), 'customer price must be shown');
  console.log('PASS CSF-07 margin protected: source cost never rendered in any public file; customer price shown');
  passed += 1;

  // CSF-08: deterministic — same input yields byte-identical output (no model, no clock).
  const again = buildStorefrontFiles('Ronin Tech', PROMPT);
  assert.deepEqual(Object.keys(again).sort(), Object.keys(files).sort());
  for (const key of Object.keys(files)) assert.equal(again[key], files[key], `non-deterministic file: ${key}`);
  console.log('PASS CSF-08 generation is fully deterministic (byte-identical on repeat)');
  passed += 1;

  // CSF-09: HTML escaping — a hostile product name cannot inject markup.
  const hostile = buildStorefrontFiles('X', 'pi', {
    niches: [{ slug: 'n', title: 'N', intro: 'i', products: [{ id: 'p1', name: '<img src=x onerror=alert(1)>', priceMinor: 100 }] }],
  });
  assert.ok(!hostile['index.html'].includes('<img src=x'), 'unescaped HTML injected');
  assert.ok(hostile['index.html'].includes('&lt;img'), 'name not escaped');
  console.log('PASS CSF-09 hostile product content is HTML-escaped (no markup injection)');
  passed += 1;

  // CSF-10: the SEO doc tells the truth about ranking rather than overselling.
  const seo = files['SEO.md'];
  assert.ok(/cannot guarantee a #1 ranking/i.test(seo));
  assert.ok(/stuffing is a PENALTY/i.test(seo));
  console.log('PASS CSF-10 SEO notes state honest limits (no guaranteed-ranking claim, no stuffing)');
  passed += 1;

  // CSF-11: the Solomon helper orb ships on every generated page.
  for (const page of ['index.html', ...slugs.map((s2) => `${s2}.html`)]) {
    assert.ok(files[page].includes('id="solomon-orb"'), `orb missing on ${page}`);
    assert.ok(files[page].includes('data-orb="deals"'), `orb deals action missing on ${page}`);
  }
  assert.ok(files['script.js'].includes('data-saving-minor'), 'orb guidance not wired to savings');
  console.log('PASS CSF-11 Solomon helper orb ships on every page with deterministic client-side guidance');
  passed += 1;

  // CSF-12: margin-aware ranking works — the higher-margin item outranks the
  // lower-margin one when customer value is equal.
  const ranked = buildStorefrontFiles('R', 'pi', {
    niches: [{
      slug: 'n', title: 'N', intro: 'i', products: [
        { id: 'lowmargin', name: 'Low Margin', priceMinor: 10000, sourceCostMinor: 9000 },
        { id: 'highmargin', name: 'High Margin', priceMinor: 10000, sourceCostMinor: 2000 },
      ],
    }],
  });
  const rankOf = (id: string) => Number(ranked['index.html'].match(new RegExp(`data-product="${id}"[^>]*data-rank="(\\d+)"`))?.[1] ?? -1);
  assert.ok(rankOf('highmargin') > rankOf('lowmargin'), `high margin must outrank low margin (${rankOf('highmargin')} vs ${rankOf('lowmargin')})`);
  console.log(`PASS CSF-12 margin-aware ranking promotes the better-margin item (${rankOf('highmargin')} > ${rankOf('lowmargin')})`);
  passed += 1;

  // CSF-13: HONESTY GUARD — margin alone can NEVER manufacture a savings claim.
  // A high-margin item with no real reference saving gets no badge.
  assert.ok(!ranked['index.html'].includes('pod__save'), 'a deal badge was shown without a genuine saving');
  const genuine = buildStorefrontFiles('R', 'pi', {
    niches: [{ slug: 'n', title: 'N', intro: 'i', products: [
      { id: 'real', name: 'Real Deal', priceMinor: 8000, referencePriceMinor: 10000, sourceCostMinor: 3000 },
    ] }],
  });
  assert.ok(genuine['index.html'].includes('Save $20.00'), 'a genuine saving must be shown');
  console.log('PASS CSF-13 honesty guard: only a real reference saving earns a deal badge; margin alone never does');
  passed += 1;

  // CSF-14: margin data never reaches the browser, even with ranking active.
  for (const [name, content] of Object.entries(ranked)) {
    if (name === 'catalog/storefront.json') continue;
    assert.ok(!/sourceCost/i.test(content), `sourceCost leaked into ${name}`);
    assert.ok(!content.includes('9000') && !content.includes('2000'), `source cost value leaked into ${name}`);
  }
  console.log('PASS CSF-14 ranking ships as an opaque rank only — no cost or margin reaches the client');
  passed += 1;

  // CSF-15: the orb's own copy never overclaims (no "lowest price anywhere").
  const js = files['script.js'];
  assert.ok(/Not a claim of the lowest price anywhere/.test(js), 'picks must be labeled truthfully');
  assert.ok(/real savings against the usual price/.test(js), 'deals must be labeled truthfully');
  console.log('PASS CSF-15 orb copy is truthful: picks are labeled recommendations, not lowest-price claims');
  passed += 1;

  // CSF-16: NO FALSE ADVERTISING. With nothing backed, the storefront must make
  // zero verification claims and must disclose that pricing is indicative.
  const unbacked = buildStorefrontFiles('Ronin Tech', PROMPT);
  const home = unbacked['index.html'];
  for (const claim of ['Verified components', 'Market pricing', 'Sourced from reliable suppliers', 'Secure hosted checkout', 'listed at market price', 'Reliably sourced']) {
    assert.ok(!home.includes(claim), `unbacked claim rendered: "${claim}"`);
  }
  assert.ok(home.includes('data-unbacked-claims="none-rendered"'), 'missing disclosure when nothing is backed');
  assert.ok(/indicative/i.test(home), 'must disclose indicative pricing');
  console.log('PASS CSF-16 no verification claim is rendered when nothing is backed; indicative pricing disclosed');
  passed += 1;

  // CSF-17: a claim appears ONLY when its backing flag is genuinely set.
  const backed = buildStorefrontFiles('Ronin Tech', PROMPT, {
    claims: { componentsVerified: true, checkoutConfigured: true },
  });
  const backedHome = backed['index.html'];
  assert.ok(backedHome.includes('Components verified'), 'a backed claim must render');
  assert.ok(backedHome.includes('Secure hosted checkout'), 'a backed claim must render');
  assert.ok(!backedHome.includes('Live supplier pricing'), 'an UNbacked claim must stay hidden');
  assert.ok(!backedHome.includes('Priced against live market data'), 'an UNbacked claim must stay hidden');
  console.log('PASS CSF-17 backed claims render, unbacked claims stay hidden (per-claim, not all-or-nothing)');
  passed += 1;

  // CSF-18: a verified price drops the "indicative" marker; an unverified one keeps it.
  const priced = buildStorefrontFiles('Ronin Tech', 'mini pc store', {
    niches: [{ slug: 'mini-pcs', title: 'Mini PCs', intro: 'Compact computers.', products: [
      { id: 'real', name: 'Verified Mini PC', priceMinor: 9900, priceVerified: true },
      { id: 'prov', name: 'Indicative Mini PC', priceMinor: 8900 },
    ] }],
  });
  const pricedHome = priced['index.html'];
  const realCard = pricedHome.slice(pricedHome.indexOf('data-product="real"'), pricedHome.indexOf('data-product="prov"'));
  assert.ok(!realCard.includes('indicative'), 'a verified price must not be marked indicative');
  assert.ok(pricedHome.slice(pricedHome.indexOf('data-product="prov"')).includes('indicative'), 'an unverified price must be marked indicative');
  console.log('PASS CSF-18 indicative marker tracks real price verification per product');
  passed += 1;

  // CSF-19: the Buy button must send the product NAME and read the real response
  // envelope, or checkout silently never redirects.
  const buyJs = files['script.js'];
  assert.ok(buyJs.includes("productName: buyCard.getAttribute('data-name')"), 'buy must send the product name');
  assert.ok(buyJs.includes('payload.data'), 'buy must read the { data: ... } envelope');
  assert.ok(buyJs.includes('data.reason'), 'buy must surface the real failure reason');
  console.log('PASS CSF-19 buy action sends the product name, unwraps the response envelope, and reports the real reason');
  passed += 1;

  // CSF-20: the orb ships a real chat that posts to the GOVERNED public
  // assistant — never to an engine, and never with catalogue internals attached.
  const chatJs = files['script.js'];
  assert.ok(files['index.html'].includes('id="orb-ask"'), 'the orb must ship an ask form');
  assert.ok(chatJs.includes('/api/public-assistant/ask'), 'chat must post to the governed assistant');
  // Strip comments before checking — the word "margin" legitimately appears in a
  // comment stating the assistant holds none, which is documentation, not a leak.
  const chatCode = chatJs.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const secret of ['sourceCost', 'margin', 'supplier', 'cjdropshipping', 'alibaba']) {
    assert.ok(!chatCode.includes(secret), `chat code must not reference ${secret}`);
  }
  for (const engine of ['/api/evaluate', '/api/codegen', '/api/productions', '/api/connector']) {
    assert.ok(!chatJs.includes(engine), `chat must not be able to reach ${engine}`);
  }
  console.log('PASS CSF-20 orb chat posts only to the governed public assistant; no engine route, no cost or margin');
  passed += 1;

  console.log(`codegen storefront PASS (${passed}/20)`);
}

main();
