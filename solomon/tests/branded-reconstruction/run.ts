import assert from 'node:assert/strict';

async function main() {
  const { inferWorkflowRoute } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { buildRecreationSpec, recreateSiteFromUrl, firstUrlInText, firstSiteInText } =
    await import('../../server/src/runtime/recreate-site.js');
  type FetchedPage = { ok: boolean; html?: string; truncated?: boolean; reason?: string };
  const { buildPremiumStaticSiteFiles } = await import('../../server/src/runtime/codegen-premium-static-site.js');

  // ── 1. ROUTING — "rebuild/recreate/clone this site <url>" reaches CodeGen.
  assert.equal(inferWorkflowRoute('rebuild this site https://ridgeline.example', ''), 'codegen', 'rebuild a site -> codegen');
  assert.equal(inferWorkflowRoute('recreate the website for our shop', ''), 'codegen', 'recreate a website -> codegen');
  assert.equal(inferWorkflowRoute('rebuild my homepage https://foo.com', ''), 'codegen', 'homepage + url -> codegen (under-capture fix)');
  // A URL-bearing recreation is unambiguous and must beat connector/fabrication.
  assert.equal(inferWorkflowRoute('clone my Clover storefront https://old.com', ''), 'codegen', 'url+clone beats the connector branch');
  assert.equal(inferWorkflowRoute('recreate the site https://x.com and render the hero dark', ''), 'codegen', 'url+recreate beats the fabrication "render" branch');
  // Must NOT over-capture (adversarial defects #2): weak verb + non-web noun, no URL.
  assert.notEqual(inferWorkflowRoute('rebuild my car engine', ''), 'codegen', 'rebuild a car is not codegen');
  assert.notEqual(inferWorkflowRoute('copy this page of my notebook', ''), 'codegen', 'copy a notebook page is not codegen');
  assert.notEqual(inferWorkflowRoute('recreate the store layout in my warehouse', ''), 'codegen', 'a warehouse store layout is not codegen');
  // A bare domain + an unambiguous rebuild verb is a recreation (sbench 2026-10-05: this went to web research).
  assert.equal(inferWorkflowRoute('reverse engineer ronininc.org and build me a digital twin of it', ''), 'codegen', 'reverse engineer + bare domain -> codegen');
  assert.equal(inferWorkflowRoute('clone lalomita.com', ''), 'codegen', 'clone + bare domain -> codegen');
  assert.equal(inferWorkflowRoute('build me a digital twin of quikburrito.com', ''), 'codegen', 'digital twin of a domain -> codegen');
  assert.notEqual(inferWorkflowRoute('copy the address from yelp.com', ''), 'codegen', '"copy" with a bare domain stays a lookup');
  assert.notEqual(inferWorkflowRoute('what is ronininc.org', ''), 'codegen', 'a question about a domain is not a rebuild');
  assert.equal(firstSiteInText('reverse engineer ronininc.org and build me a digital twin of it'), 'https://ronininc.org/', 'bare domain -> https URL');
  assert.equal(firstSiteInText('rebuild https://foo.com/menu.'), 'https://foo.com/menu', 'a full URL still wins');
  assert.equal(firstSiteInText('email bob@acme.com the menu'), null, 'an email address is not a site');

  // firstUrlInText: trailing punctuation trimmed, but a balanced path is preserved.
  assert.equal(firstUrlInText('rebuild this: https://ridgeline.example/home.'), 'https://ridgeline.example/home', 'trailing period trimmed');
  assert.equal(firstUrlInText('see [https://foo.com]!'), 'https://foo.com/', 'stray bracket/bang trimmed');
  assert.equal(firstUrlInText('clone https://en.wikipedia.org/wiki/Foo_(bar)'), 'https://en.wikipedia.org/wiki/Foo_(bar)', 'balanced parens preserved');
  assert.equal(firstUrlInText('no link here'), null, 'no url -> null');

  // ── 2. LIVE ORCHESTRATOR — fetch page + its stylesheet through an injected
  // transport, measure the real brand (colours from EXTERNAL css).
  const page: Record<string, FetchedPage> = {
    'https://ridgeline.example': {
      ok: true,
      truncated: false,
      html: `<title>Ridgeline Coffee — Flagstaff</title>
        <meta name="description" content="Small-batch mountain coffee.">
        <meta property="og:image" content="/logo.png">
        <link rel="stylesheet" href="/site.css">
        <h1>Roasted in the mountains</h1><h2>About</h2>`,
    },
    'https://ridgeline.example/site.css': { ok: true, truncated: false, html: 'body{background:#123524;color:#efe7d8}.btn{background:#c9822f}' },
  };
  const rec = await recreateSiteFromUrl({
    url: 'https://ridgeline.example',
    operatorPrompt: 'rebuild this site',
    fetchPage: async (u) => page[u] ?? { ok: false, reason: 'not found' },
  });
  assert.equal(rec.fetched, true, 'page fetched');
  assert.equal(rec.spec.brandName, 'Ridgeline Coffee', 'brand measured from title');
  assert.equal(rec.spec.heroHeadline, 'Roasted in the mountains', 'headline = the visible H1, not the SEO meta description');
  assert.equal(rec.spec.logoUrl, 'https://ridgeline.example/logo.png', 'logo resolved absolute');
  assert.equal(rec.spec.palette?.bg, '#123524', 'background measured from EXTERNAL css');
  assert.equal(rec.spec.provenance.palette, 'MIMIC', 'palette is measured, not invented');

  // ── 3. FAIL-OPEN — an unreadable source never fakes a result.
  const miss = await recreateSiteFromUrl({ url: 'https://down.example', fetchPage: async () => ({ ok: false, reason: 'blocked' }) });
  assert.equal(miss.fetched, false, 'unreadable source -> not fetched');
  assert.match(miss.reason ?? '', /blocked/, 'reason surfaced');
  assert.equal(miss.spec.brandName, undefined, 'no brand invented on failure');

  // ── 4. GENERATION — the grounded spec renders the merchant, not the template.
  const files = buildPremiumStaticSiteFiles('placeholder', 'rebuild this site', undefined, '', rec.spec);
  const index = files['index.html'] as string;
  assert.match(index, /Ridgeline Coffee/, 'real brand name in output');
  assert.match(index, /Roasted in the mountains/, 'real headline (the H1) in output');
  assert.match(index, /https:\/\/ridgeline\.example\/logo\.png/, 'real logo referenced');
  assert.match(index, /#123524/, 'themed with the real background');
  assert.doesNotMatch(index, /Make the difficult feel/, 'template headline replaced');
  assert.doesNotMatch(index, /placeholder/, 'placeholder name gone');
  assert.equal((index.match(/<h1[\s>]/gi) || []).length, 1, 'exactly one h1 preserved');
  // A "store" prompt must still render the measured brand — the premium builder
  // (the one a grounded rebuild is now routed to) honours the spec regardless of
  // storefront wording, so the "Grounded" claim can never be a lie.
  const storeFiles = buildPremiumStaticSiteFiles('placeholder', 'rebuild this store', undefined, '', rec.spec);
  assert.match(storeFiles['index.html'] as string, /Ridgeline Coffee/, 'store-worded rebuild still renders the real brand');

  // ── 5. SECURITY — a hostile logo value from a fetched page must never reach src.
  const hostile = buildRecreationSpec({
    html: `<title>Evil</title><meta property="og:image" content="javascript:alert(1)">`,
    url: 'https://evil.example',
  });
  assert.equal(hostile.spec.logoUrl, undefined, 'javascript: logo rejected at extraction (only http(s))');
  const forced = buildPremiumStaticSiteFiles('x', 'rebuild', undefined, '', { provenance: {}, unmet: [], brandName: 'X', logoUrl: 'javascript:alert(1)' } as never);
  const forcedIndex = forced['index.html'] as string;
  assert.doesNotMatch(forcedIndex, /javascript:alert/, 'javascript: logo never rendered into markup');
  assert.match(forcedIndex, /brand-mark\.svg/, 'falls back to the safe generated mark');

  // ── 6. LOGO PRECEDENCE — when a page declares BOTH an og:image social card and
  // a real <img class="logo">, the identified brand mark wins. og:image is a wide
  // social/hero card, not a 28–34px header mark, so it is only a last-resort
  // fallback. (Regression for the case where og:image was returned first.)
  const bothMarks = buildRecreationSpec({
    html: `<title>Ridgeline</title>
      <meta property="og:image" content="/social-card.png">
      <img class="logo" src="/brand-mark.svg" alt="Ridgeline">`,
    url: 'https://ridgeline.example',
  });
  assert.equal(bothMarks.spec.logoUrl, 'https://ridgeline.example/brand-mark.svg', 'the <img class="logo"> wins over og:image');
  const onlySocial = buildRecreationSpec({
    html: `<title>Ridgeline</title><meta property="og:image" content="/social-card.png">`,
    url: 'https://ridgeline.example',
  });
  assert.equal(onlySocial.spec.logoUrl, 'https://ridgeline.example/social-card.png', 'og:image is still used when no real mark exists');

  // ── 7. REMOTE-LOGO CSP — when a reconstruction references a REAL remote logo, the generated static
  // server's CSP must allow that logo's origin, or `img-src 'self' data:` blocks it and (since the
  // markup no longer points at brand-mark.svg) the header/footer show no logo when run via npm run dev.
  const remoteLogo = buildPremiumStaticSiteFiles('placeholder', 'rebuild', undefined, '', {
    provenance: { logoUrl: 'MIMIC' }, unmet: [], brandName: 'Acme', logoUrl: 'https://cdn.acme.example/logo.png',
  } as never);
  assert.match(remoteLogo['tools/serve-static.mjs'] as string, /img-src 'self' data: https:\/\/cdn\.acme\.example[; ]/, 'the remote logo origin is allowed in the generated CSP');
  assert.match(remoteLogo['index.html'] as string, /https:\/\/cdn\.acme\.example\/logo\.png/, 'the header references the real remote logo');
  const localLogo = buildPremiumStaticSiteFiles('placeholder', 'a coffee shop site', undefined, '', undefined);
  assert.match(localLogo['tools/serve-static.mjs'] as string, /img-src 'self' data:;/, 'no logo origin is added when none was extracted (CSP stays tight)');
  assert.match(localLogo['index.html'] as string, /brand-mark\.svg/, 'the self-hosted mark is used when no remote logo exists');

  console.log('branded reconstruction: all checks PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
