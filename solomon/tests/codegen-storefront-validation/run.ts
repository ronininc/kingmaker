#!/usr/bin/env tsx
/**
 * CodeGen STOREFRONT VALIDATION proof (review round 4).
 *
 * A storefront prompt builds the storefront scaffold, but it used to be validated with the
 * PREMIUM static-site checks, which import tools/serve-static.mjs — a file the storefront never
 * shipped. Every storefront generation therefore ended PARTIALLY_VALIDATED with
 * `local_validation: … MODULE_NOT_FOUND`, and `npm run dev` / launch-dev pointed at nothing.
 *
 *   SV-01  the storefront scaffold ships its own preview tooling (package.json dev/test scripts,
 *          tools/serve-static.mjs exporting startStaticServer, tools/preview-smoke.mjs), no inline
 *          event handler or inline style attribute (the preview CSP refuses both);
 *   SV-02  the shipped smoke script runs standalone and fetches every page the catalog names;
 *   SV-03  the storefront contract rejects a rendered price that disagrees with the catalog, a
 *          JSON-LD offer at the wrong price, a missing niche page, an inline handler, and a
 *          supplier cost in the shipped catalog file —
 *          each by name (the validator is not a rubber stamp);
 *   SV-04  real runGovernedCodeGeneration on a storefront prompt: judged by the STOREFRONT
 *          contract (no premium mobile-menu/contact-form checks, no MODULE_NOT_FOUND), and every
 *          check — contract, preview, render of every page, Details, Buy — passes → TESTED, with
 *          the in-browser order endpoint disclosed as not a live order capture;
 *   SV-05  a storefront whose Buy posts the WRONG amount FAILS browser_buy_posts_order (the
 *          interaction check reads the real request body, not the button's existence);
 *   SV-06  with the browser forced absent the render check is SKIPPED and disclosed, and the
 *          storefront is not claimed TESTED.
 *
 * Exits 2 (SKIP, never a pass) when no Chromium is installed — SV-04/05 need a real browser.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-codegen-storefront-validation-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_CODEGEN_AUTO_DISCOVER_LOCAL_MODEL;

const TOTAL = 8;
let passed = 0;
function ok(name: string, condition: boolean, detail = ''): void {
  assert.ok(condition, `${name}: ${detail}`);
  console.log(`  PASS ${name}${detail ? ` — ${detail}` : ''}`);
  passed += 1;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(join(root, path, '..'), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

async function main(): Promise<void> {
  console.log('\n  CODEGEN STOREFRONT VALIDATION\n');
  const render = await import('../../server/src/runtime/codegen-render-verify.js');
  try {
    const probe = await render.launchVerificationChromium({ owner: 'codegen-storefront-validation-probe' });
    await probe.browser.close();
  } catch (error) {
    if (error instanceof render.ChromiumUnavailableError) {
      console.log(`SKIP codegen-storefront-validation: ${error.message}`);
      process.exit(2);
    }
    throw error;
  }

  const { buildStorefrontFiles } = await import('../../server/src/runtime/codegen-storefront.js');
  const [{ initDb }, { createTenant }, core] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/codegen-core.js'),
  ]);

  // ── SV-01 scaffold ships its tooling ────────────────────────────────────────
  const overrides = {
    niches: [
      { slug: 'mini-pcs', title: 'Mini PCs', intro: 'Compact computers for makers.', products: [
        { id: 'minipc', name: 'Mini PC (N100)', priceMinor: 9900, sourceCostMinor: 4200, blurb: 'Quad-core mini PC.' },
        { id: 'pcstick', name: 'Compute Stick', priceMinor: 1900, blurb: 'Tiny wireless PC.' },
      ] },
      { slug: 'sensors', title: 'Sensors', intro: 'Measure the world around the board.', products: [
        { id: 'bme280', name: 'BME280 Sensor', priceMinor: 1450, blurb: 'Temperature, humidity, pressure.' },
      ] },
    ],
  };
  const files = buildStorefrontFiles('Maker Depot', 'a mini pc and sensors store', overrides);
  const pkg = JSON.parse(files['package.json'] ?? '{}') as { scripts?: Record<string, string> };
  const pages = Object.entries(files).filter(([path]) => path.endsWith('.html'));
  ok('SV-01 the storefront scaffold ships package.json dev/test scripts, tools/serve-static.mjs (startStaticServer) and tools/preview-smoke.mjs, with no inline handler or inline style',
    pkg.scripts?.dev === 'node ./tools/serve-static.mjs' && pkg.scripts?.test === 'node ./tools/preview-smoke.mjs'
      && /export async function startStaticServer/.test(files['tools/serve-static.mjs'] ?? '')
      && /script-src 'self'/.test(files['tools/serve-static.mjs'] ?? '')
      && /STOREFRONT_PREVIEW_PASS/.test(files['tools/preview-smoke.mjs'] ?? '')
      && pages.length === 3 && pages.every(([, html]) => !/\son[a-z]+="/i.test(html) && !/\sstyle="/i.test(html)),
    `scripts=${JSON.stringify(pkg.scripts)} pages=${pages.map(([path]) => path).join(',')}`);

  // ── SV-02 the smoke script runs standalone ─────────────────────────────────
  const fixture = mkdtempSync(join(tmpdir(), 'solomon-storefront-fixture-'));
  writeFiles(fixture, files);
  const smoke = execFileSync(process.execPath, [join(fixture, 'tools', 'preview-smoke.mjs')], { cwd: fixture, encoding: 'utf8', timeout: 20_000 });
  ok('SV-02 the shipped preview smoke serves and fetches every catalog page', /STOREFRONT_PREVIEW_PASS 3 page\(s\)/.test(smoke), smoke.trim());

  // ── SV-03 the contract rejects real defects, each by name ──────────────────
  const clean = core.storefrontContractViolations(fixture);
  const tamper = (mutate: (root: string) => void): string[] => {
    const copy = mkdtempSync(join(tmpdir(), 'solomon-storefront-tamper-'));
    cpSync(fixture, copy, { recursive: true });
    mutate(copy);
    const { violations } = core.storefrontContractViolations(copy);
    rmSync(copy, { recursive: true, force: true });
    return violations;
  };
  const edit = (root: string, path: string, from: string, to: string): void => {
    const before = readFileSync(join(root, path), 'utf8');
    assert.ok(before.includes(from), `tamper anchor missing in ${path}: ${from}`);
    writeFileSync(join(root, path), before.replace(from, to));
  };
  const wrongPrice = tamper((root) => edit(root, 'index.html', 'data-price-minor="9900"', 'data-price-minor="9800"'));
  const wrongOffer = tamper((root) => edit(root, 'index.html', '"price":"99.00"', '"price":"89.00"'));
  const missingPage = tamper((root) => rmSync(join(root, 'sensors.html')));
  const costLeak = tamper((root) => edit(root, 'catalog/storefront.json', '"priceMinor": 9900,', '"priceMinor": 9900, "sourceCostMinor": 4200,'));
  const inlineHandler = tamper((root) => edit(root, 'index.html', '<form class="search" role="search">', '<form class="search" role="search" onsubmit="return false;">'));
  ok('SV-03 the storefront contract passes the clean build and rejects a wrong rendered price, a wrong JSON-LD offer, a missing niche page, an inline handler, and a supplier cost in the shipped catalog',
    clean.violations.length === 0 && clean.products === 3 && clean.pages.length === 3
      && wrongPrice.some((line) => /minipc: rendered price 9800 != catalog price 9900/.test(line))
      && wrongOffer.some((line) => /minipc: JSON-LD offer 89\.00 USD does not match/.test(line))
      && missingPage.some((line) => /sensors\.html is missing/.test(line))
      && inlineHandler.some((line) => /index\.html: inline event handler/.test(line))
      && costLeak.some((line) => /catalog\/storefront\.json: carries a supplier cost field/.test(line)),
    `clean=${clean.violations.length} price=${wrongPrice[0]} offer=${wrongOffer[0]} page=${missingPage[0]} handler=${inlineHandler[0]}`);

  // ── SV-04 real CodeGen: a storefront prompt reaches TESTED on its own contract ─
  initDb();
  createTenant('primary', 'Storefront Validation Tenant');
  const result = await core.runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'storefront-validation', promptOrigin: 'typed', surfaceOrigin: 'codegen',
    prompt: 'Build a dropshipping storefront for mini PCs and smart home sensors.',
  });
  const names = result.validationChecks.map((check) => check.name);
  const failed = result.validationChecks.filter((check) => !check.passed);
  const required = ['storefront_catalog_contract_test', 'controlled_local_preview', 'browser_render_verified', 'browser_site_opens', 'browser_product_details', 'browser_buy_posts_order'];
  const renderDetail = result.validationChecks.find((check) => check.name === 'browser_render_verified')?.detail ?? '';
  ok('SV-04 a storefront generation is judged by the storefront contract (no premium menu/form checks, no MODULE_NOT_FOUND) and reaches TESTED, with the in-browser order endpoint disclosed',
    result.outputTruth === 'TESTED' && failed.length === 0
      && required.every((name) => names.includes(name))
      && !names.includes('browser_mobile_menu') && !names.includes('browser_contact_form_validation') && !names.includes('local_validation')
      && /every generated page/.test(renderDetail)
      && (result.validationNotPerformed ?? []).some((line) => /order capture and hosted checkout against the live Solomon API/.test(line))
      && !/MODULE_NOT_FOUND/.test(JSON.stringify(result.validationChecks)),
    `truth=${result.outputTruth} failed=${failed.map((check) => `${check.name}: ${check.detail.slice(0, 160)}`).join(' | ') || 'none'}`);

  // ── SV-07 no checkout configured → Buy is validated as honestly DISABLED, never clicked ─
  // (Machine UI branch: the generator renders "Checkout not configured" unless a hosted checkout is configured.)
  const plainChecks = await core.validateStorefront(fixture);
  const plainBuy = plainChecks.find((check) => check.name === 'browser_buy_posts_order');
  ok('SV-07 with no checkout configured the Buy action is verified DISABLED with the honest "Checkout not configured" label (no click, no order posted) and every check passes',
    plainBuy?.passed === true && /DISABLED with the honest label "Checkout not configured"/.test(plainBuy.detail) && plainChecks.every((check) => check.passed),
    plainBuy?.detail ?? 'missing');

  // A storefront whose hosted checkout IS configured: Buy is live, so the validator really clicks it and the order post is proven.
  const configured = mkdtempSync(join(tmpdir(), 'solomon-storefront-configured-'));
  writeFiles(configured, buildStorefrontFiles('Maker Depot', 'a mini pc and sensors store', { ...overrides, claims: { checkoutConfigured: true } }));
  const configuredChecks = await core.validateStorefront(configured);
  const configuredBuy = configuredChecks.find((check) => check.name === 'browser_buy_posts_order');
  ok('SV-08 with checkout configured Buy now is clicked and posts one order with the real price (the click path still runs)',
    configuredBuy?.passed === true && /posted one order to \/api\/storefront\/orders with its real price/.test(configuredBuy.detail) && configuredChecks.every((check) => check.passed),
    configuredBuy?.detail ?? 'missing');

  // ── SV-05 Buy posting the wrong amount fails the interaction check ─────────
  // Uses the checkout-configured storefront: only a LIVE Buy action posts an order to tamper with.
  const wrongBuy = mkdtempSync(join(tmpdir(), 'solomon-storefront-wrongbuy-'));
  cpSync(configured, wrongBuy, { recursive: true });
  edit(wrongBuy, 'script.js', "amountMinor: Number(buyCard.getAttribute('data-price-minor')),", "amountMinor: Number(buyCard.getAttribute('data-price-minor')) - 1,");
  const wrongBuyChecks = await core.validateStorefront(wrongBuy);
  const buyCheck = wrongBuyChecks.find((check) => check.name === 'browser_buy_posts_order');
  const otherChecks = wrongBuyChecks.filter((check) => check.name !== 'browser_buy_posts_order');
  ok('SV-05 a storefront whose Buy posts the wrong amount FAILS browser_buy_posts_order while its other checks still pass',
    buyCheck?.passed === false && /bodyMatches=false/.test(buyCheck.detail) && otherChecks.every((check) => check.passed),
    buyCheck?.detail ?? 'missing');

  // ── SV-06 no browser → SKIPPED and disclosed, never TESTED ─────────────────
  process.env.SOLOMON_CHROMIUM_EXECUTABLE = join(fixture, 'no-such-chrome');
  const skipped = await core.runGovernedCodeGeneration({
    tenantId: 'primary', userId: 'storefront-validation-skip', promptOrigin: 'typed', surfaceOrigin: 'codegen',
    prompt: 'Build a dropshipping storefront for camping gear.',
  });
  delete process.env.SOLOMON_CHROMIUM_EXECUTABLE;
  ok('SV-06 with no browser the storefront render check is SKIPPED and disclosed, and the run is not TESTED',
    skipped.outputTruth !== 'TESTED'
      && !skipped.validationChecks.some((check) => check.name === 'browser_render_verified')
      && (skipped.validationNotPerformed ?? []).some((line) => /browser render verification \(SKIPPED: .*does not exist/.test(line)),
    `truth=${skipped.outputTruth}`);

  rmSync(fixture, { recursive: true, force: true });
  rmSync(wrongBuy, { recursive: true, force: true });
  rmSync(configured, { recursive: true, force: true });
  console.log(`\ncodegen storefront validation PASS (${passed}/${TOTAL})`);
  process.exit(passed === TOTAL ? 0 : 1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
