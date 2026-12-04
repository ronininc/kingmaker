#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  stripSpecDirectives,
  parseColors,
  parseSections,
  parsePages,
  parseTone,
  parseCallToAction,
  parseSiteSpec,
  specFromProfile,
  mergeSpecs,
  describeSpec,
  paletteFromColors,
  luminance,
} from '../../server/src/runtime/codegen-site-spec.js';
import { profileSite } from '../../server/src/runtime/web-page-extract.js';
import { buildPremiumStaticSiteFiles } from '../../server/src/runtime/codegen-premium-static-site.js';

// The failure this fixes: the generator picked one of five archetypes and used a
// HARDCODED palette, so "build it in navy and gold" produced the same teal site
// as everything else — and reported success. A specification that goes nowhere,
// on output that looks finished, is the worst kind of failure.

function main(): void {
  let passed = 0;

  // ── Reading a specification ────────────────────────────────────────────────

  // CSS-01: colours are read as hex and as names, longest name first so
  // "royal blue" is not swallowed by "blue".
  assert.deepEqual(parseColors('use #1a73e8 and #202124'), ['#1a73e8', '#202124']);
  assert.deepEqual(parseColors('make it navy and gold'), ['#0a1f44', '#c8a24a']);
  assert.deepEqual(parseColors('royal blue please'), ['#1a3fd4'], 'the longer name must win');
  assert.deepEqual(parseColors('#abc'), ['#aabbcc'], 'short hex expands');
  assert.deepEqual(parseColors('no colours here'), []);
  console.log('PASS CSS-01 hex and named colours are read; multi-word names are not eaten by shorter ones');
  passed += 1;

  // CSS-02: READABILITY. Whatever order colours are given in, the darkest becomes
  // the background and the lightest the text. A "spec-honouring" generator that
  // produces white-on-white has honoured nothing.
  const palette = paletteFromColors(['#ffffff', '#0a1f44', '#c8a24a']);
  assert.equal(palette?.bg, '#0a1f44', 'the darkest colour must become the background');
  assert.equal(palette?.ink, '#ffffff', 'the lightest must become the text');
  assert.ok(luminance('#ffffff') > luminance('#0a1f44'));
  const reversed = paletteFromColors(['#c8a24a', '#0a1f44', '#ffffff']);
  assert.deepEqual(reversed, palette, 'the order colours are listed in must not change the result');
  console.log('PASS CSS-02 darkest becomes background and lightest becomes text, whatever order they were given');
  passed += 1;

  // CSS-03: a SINGLE colour is an accent instruction, not a whole scheme. Making
  // up four more colours and calling them the operator's choice would be
  // inventing a specification.
  const single = paletteFromColors(['#c8a24a']);
  assert.deepEqual(single, { accent: '#c8a24a' });
  assert.equal(single?.bg, undefined, 'a background must NOT be invented from one colour');
  const singleSpec = parseSiteSpec('build a site in gold');
  assert.ok(singleSpec.unmet.some((u) => /only one colour/i.test(u)), 'the operator must be told what was not honoured');
  console.log('PASS CSS-03 one colour sets only the accent, and the gap is declared rather than invented');
  passed += 1;

  // CSS-04: sections are read from a known vocabulary, in the order requested.
  assert.deepEqual(parseSections('include sections: pricing, faq, contact'), ['pricing', 'faq', 'contact']);
  assert.deepEqual(parseSections('a site with a portfolio and testimonials'), ['portfolio', 'testimonials']);
  assert.deepEqual(parseSections('build something nice'), [], 'nothing is invented from vague prose');
  console.log('PASS CSS-04 sections are read from a known vocabulary in the requested order; vagueness invents nothing');
  passed += 1;

  // CSS-05: multi-page requests are read — "build all these websites out" needs
  // more than one page.
  const pages = parsePages('pages: home, about, pricing and contact');
  assert.deepEqual(pages.map((p) => p.slug), ['home', 'about', 'pricing', 'contact']);
  assert.equal(pages[1]?.title, 'About', 'titles are presentable');
  console.log(`PASS CSS-05 a multi-page request is read (${pages.length} pages) with slugs and titles`);
  passed += 1;

  // CSS-06: tone and an explicit call to action are read.
  assert.deepEqual(parseTone('minimal and elegant, quite bold'), ['minimal', 'bold', 'elegant']);
  assert.equal(parseCallToAction('the call to action should say "Book a fitting"'), 'Book a fitting');
  assert.equal(parseCallToAction('cta: "Get started"'), 'Get started');
  assert.equal(parseCallToAction('no cta here'), undefined);
  console.log('PASS CSS-06 tone words and an explicitly quoted call to action are read');
  passed += 1;

  // ── Mimicking a real service ───────────────────────────────────────────────

  // CSS-07: a profile from a genuinely fetched page becomes a spec, marked MIMIC
  // so it can never be confused with something the operator asked for.
  const referenceHtml = `<html><head><title>Acme</title>
    <style>:root{--a:#0b1220;--b:#f5f7ff;--c:#3d7dff}body{font-family:"Söhne",Helvetica}</style></head>
    <body><nav>x</nav><section class="hero"><h1>Ship</h1><a class="btn" href="/s">Start free</a></section>
    <section><h2>Pricing</h2></section><section><h2>Our process</h2></section><footer>f</footer></body></html>`;
  const profile = profileSite(referenceHtml, 'https://acme.example.com/');
  const mimic = specFromProfile(profile);
  assert.equal(mimic.provenance.palette, 'MIMIC');
  assert.equal(mimic.provenance.primaryAction, 'MIMIC');
  assert.equal(mimic.primaryAction, 'Start free', 'the reference site\'s own CTA copy is carried across');
  assert.ok(mimic.fontFamilies?.includes('Söhne'), 'the measured typeface is carried across');
  assert.ok(mimic.sections?.includes('pricing'), 'sections are derived from the real headings');
  assert.ok(mimic.sections?.includes('process'));
  console.log(`PASS CSS-07 a fetched page becomes a MIMIC spec: palette, "${mimic.primaryAction}", ${mimic.fontFamilies?.join('/')}, ${mimic.sections?.length} sections`);
  passed += 1;

  // CSS-08: what the read could NOT see travels with the spec. A site styled
  // entirely from an external stylesheet cannot have its palette measured, and
  // saying so beats inventing one.
  const externalOnly = profileSite('<html><head><title>t</title><link rel=stylesheet href=/a.css></head><body><h1>Hi</h1><p>Words enough to count properly here.</p></body></html>', 'https://e.com/');
  const thinMimic = specFromProfile(externalOnly);
  assert.equal(thinMimic.palette, undefined, 'no palette may be fabricated when none was measurable');
  assert.ok(thinMimic.unmet.some((u) => /external stylesheets/i.test(u)));
  console.log('PASS CSS-08 an unmeasurable reference yields no invented palette, and the gap is stated');
  passed += 1;

  // CSS-09: THE OPERATOR WINS. "Copy that site but in our colours" must land on
  // our colours, not theirs.
  const operator = parseSiteSpec('copy that but in navy and cream, cta: "Talk to us"');
  const merged = mergeSpecs(mimic, operator);
  assert.equal(merged.provenance.palette, 'SPEC', 'the operator\'s palette must win over the mimicked one');
  assert.equal(merged.palette?.bg, '#0a1f44', 'navy, not the reference site\'s colour');
  assert.equal(merged.primaryAction, 'Talk to us');
  assert.equal(merged.provenance.fontFamilies, 'MIMIC', 'fonts the operator did not mention still come from the reference');
  console.log('PASS CSS-09 merging keeps the operator\'s choices over the mimicked ones, and inherits the rest');
  passed += 1;

  // ── The generator must actually honour it ──────────────────────────────────

  // CSS-10: THE CORE FIX. The specified palette reaches the generated CSS. Before
  // this, the archetype's hardcoded colour was emitted no matter what was asked.
  const spec = parseSiteSpec('a technology platform site in navy and cream');
  const withSpec = buildPremiumStaticSiteFiles('Acme Platform', 'a technology platform site', undefined, '', spec);
  const css = withSpec['styles.css'] ?? '';
  assert.ok(css.includes('--bg:#0a1f44'), `the specified navy must reach the CSS; got: ${css.slice(0, 120)}`);
  assert.ok(!css.includes('--bg:#061116'), 'the technology archetype default must NOT survive a specification');
  // And with no spec, the archetype default is unchanged — existing behaviour intact.
  const noSpec = buildPremiumStaticSiteFiles('Acme Platform', 'a technology platform site', undefined, '');
  assert.ok((noSpec['styles.css'] ?? '').includes('--bg:#061116'), 'with no spec the archetype default must still apply');
  console.log('PASS CSS-10 a specified palette reaches the generated CSS; with no spec the archetype default is unchanged');
  passed += 1;

  // CSS-11: specified typography, CTA and sections reach the output too.
  const rich = mergeSpecs(mimic, parseSiteSpec('cta: "Book a fitting"'));
  const built = buildPremiumStaticSiteFiles('Acme', 'a studio site', undefined, '', rich);
  assert.ok((built['styles.css'] ?? '').includes('Söhne'), 'the specified typeface must reach the stylesheet');
  assert.ok((built['index.html'] ?? '').includes('Book a fitting'), 'the specified CTA must reach the page');
  console.log('PASS CSS-11 specified typeface and call-to-action copy reach the generated files');
  passed += 1;

  // CSS-12: THE HONESTY RECORD. The generated brief states which parts came from
  // the operator, which were measured, and what was not honoured — so I can
  // answer "did you use my colours?" truthfully, including when the answer is no.
  const brief = JSON.parse(withSpec['content/site-brief.json'] ?? '{}');
  assert.ok(typeof brief.specificationHonoured === 'string');
  assert.match(brief.specificationHonoured, /Colours.*as you specified/is);
  const description = describeSpec(rich);
  assert.match(description, /measured from the reference site/i);
  assert.match(description, /Call to action: Book a fitting — as you specified/i);
  const withGap = describeSpec(parseSiteSpec('build it in gold'));
  assert.match(withGap, /NOT HONOURED/, 'anything not honoured must be declared, not hidden');
  // And with no spec at all, the brief says so plainly rather than implying one.
  const plainBrief = JSON.parse(noSpec['content/site-brief.json'] ?? '{}');
  assert.match(String(plainBrief.specificationHonoured), /No specification was given/i);
  console.log('PASS CSS-12 the site brief records what was honoured, what was measured, and what was not');
  passed += 1;

  // CSS-13: THE OVER-CAPTURE. A page list must end where it ends. This exact
  // brief previously read six pages, inventing "Minimal", "Elegant" and "Cta"
  // from the rest of the sentence — found by generating a real site, not by a
  // unit test.
  const realBrief = 'Build a premium technology platform site in navy and cream, pages: home, pricing and contact, minimal and elegant, cta: "Talk to us"';
  const realSpec = parseSiteSpec(realBrief);
  assert.deepEqual(realSpec.pages?.map((p) => p.title), ['Home', 'Pricing', 'Contact'], 'the page list must stop at the next specification keyword');
  assert.ok(!realSpec.pages?.some((p) => /minimal|elegant|cta/i.test(p.title)), 'tone words and keywords are not pages');
  assert.deepEqual(realSpec.tone, ['minimal', 'premium', 'elegant'], 'those words are still read as TONE');
  assert.equal(realSpec.primaryAction, 'Talk to us');
  console.log('PASS CSS-13 a page list stops at the next keyword instead of swallowing the rest of the brief');
  passed += 1;

  // CSS-14: READABILITY AGAIN. Two colours are a background and a text colour;
  // there is no third to be an accent. Emitting accent === ink made every
  // accented element vanish into the body text.
  const twoColor = paletteFromColors(['#0a1f44', '#f5efe3']);
  assert.equal(twoColor?.bg, '#0a1f44');
  assert.equal(twoColor?.ink, '#f5efe3');
  assert.equal(twoColor?.accent, undefined, 'an accent must never duplicate the ink colour');
  assert.ok(realSpec.unmet.some((u) => /accent colour comes from the template/i.test(u)), 'the operator is told the accent was not theirs');
  // Three colours DO yield a distinct accent.
  const threeColor = paletteFromColors(['#0a1f44', '#f5efe3', '#c8a24a']);
  assert.equal(threeColor?.accent, '#c8a24a');
  assert.notEqual(threeColor?.accent, threeColor?.ink);
  // And the generated CSS keeps the template accent rather than an unreadable one.
  const twoColorSite = buildPremiumStaticSiteFiles('Acme', 'a technology site', undefined, '', realSpec);
  const twoCss = twoColorSite['styles.css'] ?? '';
  assert.ok(twoCss.includes('--bg:#0a1f44') && twoCss.includes('--ink:#f5efe3'));
  assert.ok(!twoCss.includes('--accent:#f5efe3'), 'the accent must not equal the ink in the emitted CSS');
  console.log('PASS CSS-14 two colours set background and text only; the accent never collides with the ink');
  passed += 1;

  // CSS-15: pages must be GENERATED, not merely parsed. Reading a page list and
  // then shipping one index.html is reading the specification and ignoring it.
  const multi = buildPremiumStaticSiteFiles('Acme', 'a technology site', undefined, '', realSpec);
  assert.ok(multi['pricing.html'], 'a requested page must exist as a real file');
  assert.ok(multi['contact.html'], 'every requested page must exist');
  assert.ok(!multi['home.html'], 'home is index.html, not a duplicate page');
  // Each page is a complete, styled, reachable document.
  const pricing = multi['pricing.html']!;
  assert.match(pricing, /<!doctype html>/i);
  assert.match(pricing, /<title>Pricing · Acme<\/title>/);
  assert.match(pricing, /<link rel="stylesheet" href="styles.css">/, 'pages must share the generated stylesheet');
  assert.match(pricing, /<h1>Pricing<\/h1>/);
  assert.match(pricing, /href="index.html"/, 'pages must link back home');
  // And they are reachable FROM the home page, not orphans on disk.
  assert.match(multi['index.html'] ?? '', /href="pricing\.html"/, 'the nav must link the generated pages');
  assert.match(multi['index.html'] ?? '', /href="contact\.html"/);
  // NO INVENTED CONTENT. An empty page says it is empty rather than inventing
  // prices or claims to look finished.
  assert.match(pricing, /does not invent copy, prices or claims/i);
  console.log('PASS CSS-15 requested pages are generated as real linked documents, and say what is unwritten instead of inventing it');
  passed += 1;

  // CSS-16: THE COPY LEAK. Found by looking at a generated site, not by any
  // markup assertion — the lede printed the instruction itself as the site's
  // marketing copy: 'A premium technology platform site in navy and cream,
  // pages: home, pricing and contact, minimal and elegant, cta: "Talk to us".'
  // The directives are already captured in the spec; printing them too is leakage.
  assert.equal(stripSpecDirectives(realBrief), 'Build a technology platform site');
  const clean = buildPremiumStaticSiteFiles('Acme', realBrief, undefined, '', realSpec);
  const html = clean['index.html'] ?? '';
  for (const directive of ['pages:', 'cta:', 'navy and cream', 'minimal and elegant']) {
    assert.ok(!html.includes(directive), `the brief directive "${directive}" leaked into the page copy`);
  }
  // The meaning survives — this must not strip the site into nonsense.
  assert.match(html, /technology platform site/i, 'the actual subject of the brief must survive stripping');
  // The specified CTA is still the BUTTON, it just is not prose.
  assert.ok(html.includes('Talk to us'), 'the call to action is still used as the action');
  // With no spec, nothing is stripped — existing behaviour untouched.
  assert.equal(stripSpecDirectives('a calm portfolio site for a joiner'), 'a calm portfolio site for a joiner');
  console.log('PASS CSS-16 specification directives do not leak into the page copy, and the brief\'s meaning survives');
  passed += 1;

  console.log(`codegen site spec PASS (${passed}/16)`);
}

main();
