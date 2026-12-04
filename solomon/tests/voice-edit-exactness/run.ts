import assert from 'node:assert/strict';

async function main() {
  const { buildPremiumStaticSiteFiles } = await import('../../server/src/runtime/codegen-premium-static-site.js');
  const { editSite, parseSiteEdit, recognizeSiteEdit, isImperativeSiteEdit } = await import('../../server/src/runtime/site-voice-edit.js');

  const START = '/* solomon-operator-overrides:start */';
  const END = '/* solomon-operator-overrides:end */';
  const stripOverrides = (css: string) => {
    const s = css.indexOf(START), e = css.indexOf(END);
    return (s === -1 ? css : css.slice(0, s) + css.slice(e + END.length)).replace(/\s+$/, '');
  };
  const maskH1 = (html: string) => html.replace(/<h1\b[^>]*id="hero-title"[^>]*>[\s\S]*?<\/h1>/i, '<<H1>>');

  const files = buildPremiumStaticSiteFiles('placeholder', 'a coffee shop site', undefined, '', undefined);
  const html0 = files['index.html'] as string;
  const css0 = files['styles.css'] as string;

  // ── PARSE — the canonical commands that used to be no-ops now resolve. ──
  assert.equal(parseSiteEdit('make the header navy')?.op.kind, 'color', 'header colour');
  assert.equal(parseSiteEdit('center the headline')?.op.kind, 'align', 'headline align');
  assert.equal(parseSiteEdit("change the headline to 'Fresh coffee daily'")?.op.kind, 'text', 'headline text');
  assert.equal(parseSiteEdit('make the headline bigger')?.op.kind, 'size', 'headline size');
  assert.equal(parseSiteEdit('hide the tagline')?.op.kind, 'hide', 'hide tagline');
  // "headline to blue" is a colour, not the literal text "blue".
  assert.equal(parseSiteEdit('change the headline to blue')?.op.kind, 'color', 'colour-not-text disambiguation');
  // Refusals: unrelated instructions and structural deletes.
  assert.equal(parseSiteEdit('what is the weather today'), null, 'non-edit -> null');
  assert.equal(parseSiteEdit('rebuild the entire website from scratch'), null, 'whole rebuild -> null');
  assert.equal(recognizeSiteEdit('make the header teal'), true, 'recognizer positive');
  assert.equal(recognizeSiteEdit('hire five engineers'), false, 'recognizer negative');

  // ── EXACTNESS: a style edit changes ONLY the css overrides block. ──
  const e1 = editSite(html0, css0, 'make the header navy');
  assert.ok(e1.applied && /\.site-header\{[^}]*background:#0a1f44/.test(e1.css), 'header colour applied');
  assert.equal(e1.html, html0, 'html byte-identical after a style edit');
  assert.equal(stripOverrides(e1.css), stripOverrides(css0), 'css identical outside the overrides block');

  // ── EXACTNESS: a text edit changes ONLY the anchored element, css untouched. ──
  const e2 = editSite(html0, css0, "change the headline to 'Fresh coffee daily'");
  assert.ok(e2.applied && e2.html.includes('Fresh coffee daily'), 'headline text applied');
  assert.equal(e2.css, css0, 'css byte-identical after a text edit');
  assert.equal(maskH1(e2.html), maskH1(html0), 'everything outside the h1 is identical');
  assert.equal((e2.html.match(/<h1[\s>]/gi) || []).length, 1, 'exactly one h1 remains');

  // ── TEXT is HTML-escaped (no markup injection into the page). ──
  const e3 = editSite(html0, css0, 'change the headline to <script>alert(1)</script>');
  assert.doesNotMatch(e3.html, /<script>alert\(1\)<\/script>/, 'text edit escapes markup');
  assert.match(e3.html, /&lt;script&gt;/, 'escaped form present');

  // ── COMPOSITION: successive edits accumulate; same-selector props merge. ──
  let h = html0, c = css0;
  for (const cmd of ['make the header navy', 'make the headline bigger', 'align the header left', 'make the accent gold', 'hide the tagline']) {
    const r = editSite(h, c, cmd);
    assert.ok(r.applied, `compose applied: ${cmd} (${r.reason ?? ''})`);
    h = r.html; c = r.css;
  }
  assert.match(c, /\.site-header\{[^}]*background:#0a1f44/, 'header colour survived');
  assert.match(c, /\.site-header\{[^}]*justify-content:flex-start/, 'header alignment merged into same selector');
  assert.match(c, /\.hero h1\{[^}]*font-size:/, 'headline size survived');
  assert.match(c, /:root\{[^}]*--accent:#c8a24a/, 'accent token survived');
  // SCOPE: the tagline override targets ONLY the hero eyebrow (.hero .eyebrow), not the shared
  // `.eyebrow` class the contact-section kicker also uses — so hiding the tagline never hides
  // unrelated contact copy. The override block therefore emits no bare `.eyebrow{...display:none}`.
  const overridesBlock = c.slice(c.indexOf(START), c.indexOf(END) + END.length);
  assert.match(overridesBlock, /\.hero \.eyebrow\{[^}]*display:none/, 'tagline hidden survived (hero-scoped)');
  assert.doesNotMatch(overridesBlock, /[^ ]\.eyebrow\{[^}]*display:none/, 'the tagline override is hero-scoped, never a bare .eyebrow');
  assert.equal((c.match(/solomon-operator-overrides:start/g) || []).length, 1, 'exactly one overrides block');

  // ── FROM→TO: the DESTINATION colour (after "to"/"into") is applied, not the source. ──
  const fromTo = editSite(html0, css0, 'change the header from red to blue');
  assert.ok(fromTo.applied, 'from-to edit applied');
  assert.match(fromTo.css, /\.site-header\{[^}]*background:#1a73e8/, 'the destination colour (blue) is applied');
  assert.doesNotMatch(fromTo.css, /\.site-header\{[^}]*background:#d64545/, 'the source colour (red) is NOT applied');
  // The reverse order confirms it is position-based, not a fixed first/last choice.
  assert.match(editSite(html0, css0, 'change the header from blue to red').css, /\.site-header\{[^}]*background:#d64545/, 'from blue to red applies red');

  // ── IDEMPOTENCY: re-issuing an edit replaces its value, never duplicates. ──
  const twice = editSite(html0, editSite(html0, css0, 'make the header navy').css, 'make the header red');
  assert.match(twice.css, /\.site-header\{[^}]*background:#d64545/, 'header colour replaced');
  assert.doesNotMatch(twice.css, /background:#0a1f44/, 'old header colour gone (no duplicate rule)');

  // ── ADVERSARIAL FIXES ──
  // #1 logo is scoped to .brand, not the whole header.
  assert.equal(parseSiteEdit('make the brand navy')?.targetKey, 'logo', 'brand -> logo target');
  assert.match(editSite(html0, css0, 'make the logo red').css, /\.brand\{[^}]*color:#d64545/, 'logo edit hits .brand');
  assert.doesNotMatch(editSite(html0, css0, 'hide the logo').css, /\.site-header\{[^}]*display:none/, 'hiding the logo never hides the header');
  assert.match(editSite(html0, css0, 'hide the logo').css, /\.brand\{[^}]*display:none/, 'hide the logo hides .brand');

  // #2 an edit whose anchor is absent refuses (applied:false) rather than lying.
  const barePage = '<!doctype html><html><body><h2>hi</h2></body></html>';
  assert.equal(editSite(barePage, '', 'make the header blue').applied, false, 'no anchor -> not applied (no silent success)');
  assert.equal(editSite(barePage, '', 'hide the contact section').applied, false, 'absent selector style op refuses');

  // #3 "contact button" is the CTA, not the contact section.
  assert.equal(parseSiteEdit('make the contact button blue')?.targetKey, 'button', 'contact button -> button');
  assert.equal(parseSiteEdit('hide the contact section')?.targetKey, 'contact', 'contact section -> contact');

  // #4 a quoted text edit is never hijacked into align-center by "middle"/"centered".
  const e4 = parseSiteEdit("set the headline to 'Meet in the middle'");
  assert.equal(e4?.op.kind, 'text', 'quoted text beats align');
  assert.equal(e4?.op.kind === 'text' && e4.op.value, 'Meet in the middle', 'the quoted copy is preserved');

  // #5 region/document qualifiers don't over-broaden to global tokens/headline.
  assert.notEqual(parseSiteEdit('change the hero background to navy')?.targetKey, 'background', 'hero background is not the page --bg');
  assert.equal(parseSiteEdit('change the header background to navy')?.targetKey, 'header', 'header background -> header');
  assert.equal(parseSiteEdit("change the page title to 'X'"), null, 'page title is not the hero headline');

  // #6 the first style edit does not touch a single byte outside the block.
  const first = editSite(html0, css0, 'make the header navy');
  assert.ok(first.css.startsWith(css0), 'source css preserved byte-for-byte before the appended block');

  // ── IMPERATIVE GATE (adversarial HIGH): a question/musing that parses as an edit
  // must NOT be treated as a command (a live edit self-applies).
  assert.equal(isImperativeSiteEdit('make the header navy'), true, 'a command is imperative');
  assert.equal(isImperativeSiteEdit('change the headline to "Hi"'), true, 'change ... is imperative');
  assert.equal(isImperativeSiteEdit('hide the tagline'), true, 'hide ... is imperative');
  assert.equal(isImperativeSiteEdit('should the headline be bigger?'), false, 'a question is not a command');
  assert.equal(isImperativeSiteEdit('is the header navy'), false, 'an interrogative is not a command');
  assert.equal(isImperativeSiteEdit('maybe the tagline could be smaller'), false, 'a musing is not a command');
  assert.equal(isImperativeSiteEdit('the headline should be centered'), false, 'a subjunctive is not a command');
  // recognizeSiteEdit still sees these as edit-shaped (the difference is command vs not).
  assert.equal(recognizeSiteEdit('should the headline be bigger?'), true, 'still edit-shaped, just not a command');

  console.log('voice-edit exactness: all checks PASS');
}

main().catch((error) => { console.error(error); process.exit(1); });
