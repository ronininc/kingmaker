#!/usr/bin/env tsx
/**
 * CodeGen RENDER VERIFICATION proof — generated pages are loaded in a REAL headless
 * Chromium (not just fetched over node:http) through the browser admission door.
 * Exits 2 (SKIP, never a pass) when no Chromium is installed on this host.
 *
 *   RV-01      an installed Chromium is resolved (Playwright's pinned build, else a
 *              discovered one — the detail names which) and launched under
 *              launchWithSlot: the shared heavy-admission ledger carries a 'browser'
 *              job while it runs and nothing after it closes;
 *   RV-02..03  a clean page renders; its screenshot sha256 is stable across renders
 *              and differs between different pages; a media-only page is not "blank";
 *   RV-04..08  each failure class fails the page with its own evidence: console.error,
 *              an uncaught script error, a 404 asset, an off-origin request (blocked —
 *              it never leaves the box), a blank body;
 *   RV-09      page discovery covers every generated page and skips tooling and the
 *              fetched `_original.html`;
 *   RV-10      no Chromium → ChromiumUnavailableError (the SKIP path), never a pass;
 *   RV-11..12  CodeGen (real runGovernedCodeGeneration): a multi-page static site passes
 *              browser_render_verified for EVERY page with screenshot hashes; with the
 *              browser forced absent the check is SKIPPED, disclosed in
 *              validationNotPerformed, and the run is not TESTED;
 *   RV-13      a model page whose stylesheet 404s passes the old smoke fetch but FAILS
 *              the render check; the real failed request is fed back and the repaired
 *              page converges to a TESTED model-generated site.
 *   RV-14      a DECLARED remote image origin (the artifact's own CSP img-src names it —
 *              a reconstruction's real logo host) is not fetched by design: the image is
 *              stood in hermetically, recorded as not fetched, and the page still passes;
 *              an undeclared origin on the same page, a non-image request to the declared
 *              origin, and a wildcard / scheme-only img-src all still FAIL;
 *   RV-15      CodeGen (real runGovernedCodeGeneration): a branded reconstruction that
 *              uses its real remote logo stays TESTED — every page renders, the logo
 *              request is disclosed as not fetched, and nothing left the box.
 *   RV-16      the render cap never hides a page (review round 2): discovery counts every
 *              generated page (a page 4 directories deep included), the pages beyond the
 *              cap and any directory too deep to walk are returned and described as NOT
 *              rendered;
 *   RV-17      CodeGen with the cap below the page count: the check detail LEADS with
 *              "Rendered N of M generated page(s)" and names the unrendered page, and the
 *              gap is listed in validationNotPerformed — never "every page".
 */
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { extname, join, normalize } from 'node:path';
import type { AddressInfo } from 'node:net';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-render-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;

let passed = 0;
const TOTAL = 17;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

const MIME: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml' };
async function serve(root: string): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const path = normalize(decodeURIComponent(new URL(String(req.url), 'http://x').pathname)).replace(/^([/\\])+/, '');
    const file = join(root, path || 'index.html');
    if (!file.startsWith(root) || !existsSync(file)) { res.statusCode = 404; res.end('not found'); return; }
    res.setHeader('content-type', MIME[extname(file)] ?? 'application/octet-stream');
    res.end(readFileSync(file));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const page = (body: string, head = ''): string => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>t</title><link rel="stylesheet" href="site.css">${head}</head><body>${body}</body></html>`;

async function main(): Promise<void> {
  console.log('\n  CODEGEN RENDER VERIFICATION (real Chromium)\n');
  const render = await import('../../server/src/runtime/codegen-render-verify.js');
  const admission = await import('../../server/src/runtime/heavy-job-admission.js');
  const mutex = await import('../../server/src/runtime/browser-instance-mutex.js');

  let launched: Awaited<ReturnType<typeof render.launchVerificationChromium>>;
  try {
    launched = await render.launchVerificationChromium({ owner: 'codegen-render-verify-proof' });
  } catch (error) {
    if (error instanceof render.ChromiumUnavailableError) {
      console.log(`SKIP codegen-render-verify: ${error.message}`);
      process.exit(2);
    }
    throw error;
  }

  const fixtures = mkdtempSync(join(tmpdir(), 'solomon-render-fixtures-'));
  writeFileSync(join(fixtures, 'site.css'), 'body { font-family: sans-serif; background: #fff; color: #111; } .hero { padding: 24px; }');
  writeFileSync(join(fixtures, 'app.js'), "document.querySelector('.hero').dataset.ready = 'yes';");
  writeFileSync(join(fixtures, 'good.html'), page('<main class="hero"><h1>Render proof</h1><p>A clean page with local CSS and JS.</p></main><script src="app.js"></script>'));
  writeFileSync(join(fixtures, 'good-2.html'), page('<main class="hero"><h1>A different page</h1><p>Different words paint different pixels.</p></main>'));
  writeFileSync(join(fixtures, 'media-only.html'), page('<svg width="120" height="80" viewBox="0 0 120 80"><rect width="120" height="80" fill="#2b6"/></svg>'));
  writeFileSync(join(fixtures, 'console-error.html'), page('<p>Has text.</p><script>console.error("SOLOMON_RENDER_PROOF_CONSOLE_ERROR")</script>'));
  writeFileSync(join(fixtures, 'throws.html'), page('<p>Has text.</p><script>window.notAFunction()</script>'));
  writeFileSync(join(fixtures, 'missing-asset.html'), page('<p>Has text.</p>', '<link rel="stylesheet" href="missing-theme.css">'));
  writeFileSync(join(fixtures, 'external.html'), page('<p>Has text.</p><img src="https://solomon-render-proof.invalid/pixel.png" alt="">'));
  writeFileSync(join(fixtures, 'blank.html'), page(''));
  mkdirSync(join(fixtures, 'tools'), { recursive: true });
  writeFileSync(join(fixtures, 'tools', 'report.html'), page('<p>tooling</p>'));
  writeFileSync(join(fixtures, '_original.html'), page('<p>the fetched original</p>'));
  const { server, url } = await serve(fixtures);
  try {
    const ledgerWhileOpen = admission.heavyJobAdmissionState().admitted.filter((job) => job.kind === 'browser');
    const verify = (pages: string[]) => render.verifyRenderedPages({ browser: launched.browser, baseUrl: url, pages, launch: launched.launch });
    const clean = await verify(['good.html', 'good-2.html', 'media-only.html']);
    const again = await verify(['good.html']);
    await launched.browser.close();
    const ledgerAfter = admission.heavyJobAdmissionState().admitted.filter((job) => job.kind === 'browser');
    ok('RV-01 Chromium is resolved and launched under the admission door (a browser job in the shared ledger while open, none after)',
      ['PLAYWRIGHT_PINNED', 'DISCOVERED', 'ENV_OVERRIDE'].includes(launched.launch.source) && ledgerWhileOpen.length === 1
        && ledgerWhileOpen[0].owner === 'codegen-render-verify-proof' && ledgerAfter.length === 0 && mutex.activeBrowserSlots() === 0,
      `${launched.launch.source} ${launched.launch.executablePath ?? '(playwright pinned)'} v${launched.launch.version}; ledger open=${ledgerWhileOpen.length} after=${ledgerAfter.length}`);
    const [good, good2, media] = clean.pages;
    ok('RV-02 a clean page renders with a screenshot hash that is stable across renders and differs between pages',
      clean.ok && good.ok && good.screenshotSha256 !== null && good.screenshotSha256 === again.pages[0].screenshotSha256
        && good.screenshotSha256 !== good2.screenshotSha256 && good.bodyTextLength > 0 && good.screenshotBytes > 0,
      `good=${good.screenshotSha256?.slice(0, 16)} again=${again.pages[0].screenshotSha256?.slice(0, 16)} good-2=${good2.screenshotSha256?.slice(0, 16)}`);
    ok('RV-03 a media-only page (an SVG, no text) is painted, not blank', media.ok && media.bodyTextLength === 0 && media.visibleMedia >= 1, `media=${media.visibleMedia}`);

    const relaunch = await render.launchVerificationChromium({ owner: 'codegen-render-verify-proof' });
    try {
      const bad = await render.verifyRenderedPages({ browser: relaunch.browser, baseUrl: url, pages: ['console-error.html', 'throws.html', 'missing-asset.html', 'external.html', 'blank.html'] });
      const [consoleError, throws, missing, external, blank] = bad.pages;
      ok('RV-04 console.error fails the page with the console text as evidence',
        !consoleError.ok && consoleError.consoleErrors.some((line) => line.includes('SOLOMON_RENDER_PROOF_CONSOLE_ERROR')), consoleError.problems.join('; '));
      ok('RV-05 an uncaught script error fails the page', !throws.ok && throws.pageErrors.some((line) => /notAFunction/.test(line)), throws.problems.join('; '));
      ok('RV-06 a 404 asset fails the page (the old smoke fetch of index/css/js/svg never looked at it)',
        !missing.ok && missing.failedRequests.some((line) => /missing-theme\.css \(HTTP 404\)/.test(line)), missing.problems.join('; '));
      ok('RV-07 an off-origin request is BLOCKED (never leaves the box) and fails the page — a generated site must be self-contained',
        !external.ok && external.blockedExternal.some((line) => line.startsWith('https://solomon-render-proof.invalid/')) && external.failedRequests.length === 0,
        external.problems.join('; '));
      ok('RV-08 a blank body fails the page', !blank.ok && blank.problems.some((problem) => /blank body/.test(problem)), blank.problems.join('; '));
      assert.ok(!bad.ok && /Render check failed for 5 page/.test(bad.detail));
    } finally {
      await relaunch.browser.close();
    }
    // RV-14: the artifact's own CSP declares a remote image origin (a reconstruction's real logo host).
    const cspServer = createServer((req, res) => {
      const path = new URL(String(req.url), 'http://x').pathname;
      // The browser enforces the CSP itself, so each fixture's CSP lets the request REACH the verifier's
      // router: only then is it the verifier (not the CSP) that decides stand-in vs fail.
      const csp = path.includes('wildcard') ? "default-src 'self'; img-src 'self' data: https: *"
        : path.includes('mixed') ? "default-src 'self'; img-src 'self' data: https://cdn.declared-logo.example https:"
        : path.includes('script') ? "default-src 'self'; img-src 'self' data: https://cdn.declared-logo.example; script-src 'self' https://cdn.declared-logo.example"
        : "default-src 'self'; img-src 'self' data: https://cdn.declared-logo.example";
      res.setHeader('content-security-policy', csp);
      res.setHeader('content-type', path.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8');
      if (path.endsWith('.css')) { res.end('body { font-family: sans-serif; } img { width: 48px; height: 48px; }'); return; }
      if (path === '/logo.html' || path === '/wildcard.html') { res.end(page('<header><img src="https://cdn.declared-logo.example/brand/logo.png" alt="Brand"></header><h1>Declared logo</h1>')); return; }
      if (path === '/mixed.html') { res.end(page('<img src="https://cdn.declared-logo.example/brand/logo.png" alt="Brand"><img src="https://tracker.undeclared.example/p.gif" alt=""><h1>Mixed</h1>')); return; }
      if (path === '/script.html') { res.end(page('<h1>Script</h1><script src="https://cdn.declared-logo.example/brand/widget.js"></script>')); return; }
      res.statusCode = 404; res.end('not found');
    });
    await new Promise<void>((resolve) => cspServer.listen(0, '127.0.0.1', resolve));
    const cspUrl = `http://127.0.0.1:${(cspServer.address() as AddressInfo).port}`;
    const cspLaunch = await render.launchVerificationChromium({ owner: 'codegen-render-verify-proof' });
    try {
      const declared = await render.verifyRenderedPages({ browser: cspLaunch.browser, baseUrl: cspUrl, pages: ['logo.html', 'mixed.html', 'script.html', 'wildcard.html'] });
      const [logo, mixed, script, wildcard] = declared.pages;
      ok('RV-14 a CSP-declared remote image origin is stood in (not fetched, disclosed) and passes; an undeclared origin, a non-image request to the declared origin, and a wildcard img-src still FAIL',
        logo.ok && logo.declaredRemoteNotFetched.some((line) => line.startsWith('https://cdn.declared-logo.example/brand/logo.png')) && logo.blockedExternal.length === 0 && logo.consoleErrors.length === 0 && logo.visibleMedia >= 1
          && /not fetched/.test(declared.detail)
          && !mixed.ok && mixed.blockedExternal.some((line) => line.startsWith('https://tracker.undeclared.example/')) && mixed.declaredRemoteNotFetched.length === 1
          && !script.ok && script.blockedExternal.some((line) => line.startsWith('https://cdn.declared-logo.example/brand/widget.js'))
          && !wildcard.ok && wildcard.declaredRemoteNotFetched.length === 0 && wildcard.blockedExternal.some((line) => line.startsWith('https://cdn.declared-logo.example/'))
          && render.declaredImageOriginsFromCsp("img-src 'self' data: https://cdn.a.example https://cdn.b.example:8443/ http://*.c.example https: *").join(',') === 'https://cdn.a.example,https://cdn.b.example:8443',
        `logo=${logo.ok}:${logo.problems.join('; ')} mixed=${mixed.problems.join('; ')} script=${script.problems.join('; ')} wildcard=${wildcard.problems.join('; ')}`);
    } finally {
      await cspLaunch.browser.close();
      await new Promise<void>((resolve) => cspServer.close(() => resolve()));
    }

    const listed = render.listGeneratedPages(fixtures);
    ok('RV-09 page discovery lists every generated page (index-first ordering), skipping tools/ and the fetched _original.html',
      listed.includes('good.html') && listed.includes('blank.html') && !listed.some((path) => path.startsWith('tools/')) && !listed.includes('_original.html'),
      listed.join(','));

    const capRoot = mkdtempSync(join(tmpdir(), 'solomon-render-cap-'));
    for (let index = 0; index < 13; index += 1) writeFileSync(join(capRoot, `p${String(index).padStart(2, '0')}.html`), page('<p>page</p>'));
    mkdirSync(join(capRoot, 'a', 'b', 'c', 'd'), { recursive: true });
    writeFileSync(join(capRoot, 'a', 'b', 'c', 'd', 'deep.html'), page('<p>deep</p>'));
    const capped = render.discoverGeneratedPages(capRoot);
    const shallow = render.discoverGeneratedPages(capRoot, { maxDepth: 2 });
    const cappedNote = render.describeUnrenderedPages(capped);
    const shallowNote = render.describeUnrenderedPages(shallow);
    const everything = render.discoverGeneratedPages(capRoot, { maxPages: 20 });
    ok('RV-16 the render cap never hides a page: all 14 are counted (one 4 directories deep), the 2 beyond the 12-page cap and a directory too deep to walk are returned and described as NOT rendered',
      capped.found === 14 && capped.pages.length === 12 && capped.pages.includes('a/b/c/d/deep.html') && capped.notRendered.join(',') === 'p11.html,p12.html'
        && /2 page\(s\) beyond the 12-page render cap were NOT rendered \(p11\.html, p12\.html\)/.test(cappedNote)
        && shallow.found === 13 && shallow.unexplored.join(',') === 'a/b/c' && /1 directory was too deep to search, so any page inside was NOT rendered \(a\/b\/c\)/.test(shallowNote)
        && everything.found === 14 && everything.notRendered.length === 0 && render.describeUnrenderedPages(everything) === ''
        && render.listGeneratedPages(capRoot).length === 12,
      `${cappedNote} | ${shallowNote}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  let unavailable = '';
  try {
    const opened = await render.launchVerificationChromium({ env: { SOLOMON_CHROMIUM_EXECUTABLE: join(fixtures, 'no-such-chrome') } as NodeJS.ProcessEnv });
    await opened.browser.close();
  } catch (error) {
    unavailable = error instanceof render.ChromiumUnavailableError ? error.message : `WRONG ERROR: ${String(error)}`;
  }
  ok('RV-10 no Chromium → ChromiumUnavailableError (the honest SKIP path), with the reason', /does not exist/.test(unavailable) && mutex.activeBrowserSlots() === 0, unavailable);

  // ── CodeGen integration ──────────────────────────────────────────────────────
  const [{ initDb }, { createTenant }, { runGovernedCodeGeneration }, premium, siteSpec] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/codegen-core.js'),
    import('../../server/src/runtime/codegen-premium-static-site.js'),
    import('../../server/src/runtime/codegen-site-spec.js'),
  ]);
  initDb();
  createTenant('primary', 'Render Verify Tenant');
  const multi = await runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'render-multi', promptOrigin: 'typed', surfaceOrigin: 'codegen',
    prompt: 'Build a website for Render Proof Studio, a technology platform site, pages: home, pricing and contact.',
  });
  const renderCheck = multi.validationChecks.find((check) => check.name === 'browser_render_verified');
  ok('RV-11 a multi-page static site passes browser_render_verified for EVERY page, with screenshot hashes, and reaches TESTED',
    multi.outputTruth === 'TESTED' && renderCheck?.passed === true && /^Rendered 3 page\(s\) \(every generated page\)/.test(renderCheck.detail)
      && !(multi.validationNotPerformed ?? []).some((line) => /NOT performed/.test(line))
      && (renderCheck.detail.match(/screenshot sha256:[0-9a-f]{16}/g) ?? []).length === 3 && /pricing\.html rendered/.test(renderCheck.detail),
    renderCheck?.detail.slice(0, 500) ?? 'missing');

  process.env.SOLOMON_CODEGEN_RENDER_MAX_PAGES = '2';
  const overCap = await runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'render-cap', promptOrigin: 'typed', surfaceOrigin: 'codegen',
    prompt: 'Build a website for Render Cap Studio, a technology platform site, pages: home, pricing and contact.',
  });
  delete process.env.SOLOMON_CODEGEN_RENDER_MAX_PAGES;
  const overCapCheck = overCap.validationChecks.find((check) => check.name === 'browser_render_verified');
  const overCapGap = (overCap.validationNotPerformed ?? []).find((line) => /browser render verification of every generated page \(NOT performed/.test(line)) ?? '';
  ok('RV-17 with the render cap below the page count the detail LEADS with "Rendered 2 of 3", names the unrendered page, and validationNotPerformed lists the gap — never "every page"',
    overCapCheck?.passed === true && /^Rendered 2 of 3 generated page\(s\) — 1 page\(s\) beyond the 2-page render cap were NOT rendered \(pricing\.html\)/.test(overCapCheck.detail)
      && !/every generated page/.test(overCapCheck.detail) && (overCapCheck.detail.match(/screenshot sha256:[0-9a-f]{16}/g) ?? []).length === 2
      && /pricing\.html/.test(overCapGap),
    `${overCapCheck?.detail.slice(0, 260) ?? 'missing'} :: ${overCapGap}`);

  process.env.SOLOMON_CHROMIUM_EXECUTABLE = join(fixtures, 'no-such-chrome');
  const skipped = await runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'render-skip', promptOrigin: 'typed', surfaceOrigin: 'codegen',
    prompt: 'Build a website landing page called Render Skip Studio for a ceramics workshop.',
  });
  delete process.env.SOLOMON_CHROMIUM_EXECUTABLE;
  ok('RV-12 with no browser the render check is SKIPPED and disclosed (never a pass), and the site is not claimed TESTED',
    !skipped.validationChecks.some((check) => check.name === 'browser_render_verified')
      && (skipped.validationNotPerformed ?? []).some((line) => /browser render verification \(SKIPPED: .*does not exist/.test(line))
      && skipped.outputTruth !== 'TESTED',
    `truth=${skipped.outputTruth} notPerformed[0]=${(skipped.validationNotPerformed ?? [])[0]}`);

  // RV-15: a branded reconstruction that renders its REAL remote logo (spec.logoUrl).
  const logoSpec = { ...siteSpec.emptySpec(), brandName: 'Acme Remote Logo Bakery', logoUrl: 'https://cdn.acme.example/logo.png', provenance: {} };
  const branded = await runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'render-remote-logo', promptOrigin: 'typed', surfaceOrigin: 'codegen', groundingSpec: logoSpec,
    prompt: 'Rebuild the website for Acme Remote Logo Bakery, a neighbourhood bakery, pages: home, menu and contact.',
  });
  const brandedCheck = branded.validationChecks.find((check) => check.name === 'browser_render_verified');
  const brandedIndex = readFileSync(join(branded.project!.rootPath, 'index.html'), 'utf8');
  ok('RV-15 a branded reconstruction using its real remote logo stays TESTED: every page renders, the logo request is disclosed as not fetched, nothing left the box',
    branded.outputTruth === 'TESTED' && brandedCheck?.passed === true && brandedIndex.includes('https://cdn.acme.example/logo.png')
      && /not fetched/.test(brandedCheck.detail) && /https:\/\/cdn\.acme\.example/.test(brandedCheck.detail) && !/off-origin request\(s\) blocked/.test(brandedCheck.detail),
    `truth=${branded.outputTruth} :: ${brandedCheck?.detail.slice(0, 600) ?? 'missing'} :: failed=${branded.validationChecks.filter((check) => !check.passed).map((check) => `${check.name}: ${check.detail.slice(0, 200)}`).join(' | ')}`);

  // A model page whose stylesheet 404s: invisible to the smoke fetch, caught by the render.
  const projectName = 'Render Repair Studio';
  const prompt = 'Build a website landing page called Render Repair Studio for a bicycle repair studio.';
  const cleanHtml = premium.buildPremiumStaticSiteFiles(projectName, prompt, undefined, '', siteSpec.parseSiteSpec(prompt))['index.html'];
  assert.ok(cleanHtml && cleanHtml.includes('</head>'));
  const brokenHtml = cleanHtml.replace('</head>', '  <link rel="stylesheet" href="./theme-overrides.css">\n</head>');
  const prompts: string[] = [];
  const modelServer = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk) => chunks.push(chunk as Buffer));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as { prompt?: string };
      const text = String(body.prompt ?? '');
      prompts.push(text);
      const fedBack = text.slice(text.lastIndexOf('Task:'));
      // The repaired page is served ONLY when the real failed request reached the model.
      const reply = /theme-overrides\.css \(HTTP 404\)/.test(fedBack)
        ? { edits: [{ path: 'index.html', old: '  <link rel="stylesheet" href="./theme-overrides.css">\n', new: '' }] }
        : { files: [{ path: 'index.html', content: brokenHtml }] };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ response: JSON.stringify(reply) }));
    });
  });
  await new Promise<void>((resolve) => modelServer.listen(0, '127.0.0.1', resolve));
  try {
    process.env.SOLOMON_LOCAL_CODING_MODEL = 'solomon-render-proof-stub';
    process.env.SOLOMON_LOCAL_CODING_MODEL_URL = `http://127.0.0.1:${(modelServer.address() as AddressInfo).port}`;
    process.env.SOLOMON_CODEGEN_MODEL_ATTEMPTS = '2';
    process.env.SOLOMON_CODEGEN_MODEL_TIMEOUT_MS = '240000';
    const repaired = await runGovernedCodeGeneration({ tenantId: 'primary', userId: 'render-repair', promptOrigin: 'typed', surfaceOrigin: 'codegen', prompt });
    const fedBack = (prompts[1] ?? '').slice((prompts[1] ?? '').lastIndexOf('Task:'));
    const shipped = readFileSync(join(repaired.project!.rootPath, 'index.html'), 'utf8');
    ok('RV-13 a 404 stylesheet passes the smoke fetch but FAILS the render; the real failed request is fed back and the edit-repaired page ships TESTED',
      prompts.length === 2 && /browser_render_verified/.test(fedBack) && /theme-overrides\.css \(HTTP 404\)/.test(fedBack)
        && /controlled_local_preview/.test(fedBack) === false
        && repaired.generationProvenance?.modelGenerated === true && /localized REPAIR/.test(repaired.generationProvenance?.reason ?? '')
        && repaired.outputTruth === 'TESTED' && !shipped.includes('theme-overrides.css'),
      `calls=${prompts.length} truth=${repaired.outputTruth} generated=${repaired.generationProvenance?.modelGenerated} :: ${fedBack.slice(fedBack.indexOf('Failing checks'), fedBack.indexOf('Failing checks') + 900)} :: ${(repaired.generationProvenance?.reason ?? '').slice(0, 600)}`);
  } finally {
    await new Promise<void>((resolve) => modelServer.close(() => resolve()));
  }

  console.log(`\n  CODEGEN RENDER VERIFICATION: ${passed}/${TOTAL} PASSED\n`);
  assert.equal(passed, TOTAL);
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
