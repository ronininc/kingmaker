#!/usr/bin/env tsx
// RONIN SUPPLY — store Phase 1.
//   1. Supplier sourcing: CJ (API: cost + freight to the US), Made-in-China / Yiwugo /
//      Alibaba agent (portal capture). No product goes live without supplier cost,
//      shipping time to the US, and supplier name, all verified, and not before
//      Robbie approves a three-product end-to-end demo.
//   2. Robbie's shipping-delay apology, verbatim, on the shipping policy page and the
//      order confirmation screen; composed into the confirmation email; and retired
//      per product the moment fulfillment switches to OWN_STOCK.
//   3. Store stock is INVENTORY, never an investment: ledger, P&L, balance sheet, export.
//
// Every supplier record below is a TEST FIXTURE (example.* names, mocked CJ
// responses). None of it is a real sourced product or a real price.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-ronin-supply-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_INTERNET_ACCESS = '0';
for (const k of ['HOSTED_CHECKOUT_BASE', 'STRIPE_SECRET_KEY', 'CJ_ACCESS_TOKEN', 'CJ_API_KEY', 'CJ_EMAIL', 'RESEND_API_KEY', 'SENDGRID_API_KEY', 'MAILCHANNELS_API_KEY']) delete process.env[k];

let passed = 0;
const ok = (id: string, cond: unknown, detail = '') => { assert.ok(cond, `${id} ${detail}`); passed += 1; console.log(`  PASS ${id}${detail ? ` (${detail})` : ''}`); };
const throwsMatching = (fn: () => unknown, pattern: RegExp): boolean => {
  try { fn(); return false; } catch (error) { return pattern.test(error instanceof Error ? error.message : String(error)); }
};
const unescape = (html: string) => html.split('&#39;').join("'").split('&quot;').join('"').split('&lt;').join('<').split('&gt;').join('>').split('&amp;').join('&');

// Robbie's words, typed out independently of the source so an edit to either fails.
const ROBBIE_COPY = "Thanks for ordering from Ronin Supply. Honest heads-up: your item ships direct from our supplier, so it'll take a little longer than usual — we're a small operation building toward holding our own stock. We appreciate your patience, and we'll send tracking the moment it's moving. — Robbie";
const ROBBIE_COPY_SHA256 = createHash('sha256').update(ROBBIE_COPY, 'utf8').digest('hex');

const TENANT = 'ronin-supply-test';
const NOW = new Date('2026-10-06T12:00:00.000Z');
const CJ_ENV = { CJ_ACCESS_TOKEN: 'cj-key-fixture', CJ_EMAIL: 'owner@example.com' } as NodeJS.ProcessEnv;
const NO_WAIT = { minIntervalMs: 0, sleep: async () => {} };

function cjTransport(over: { detail?: unknown; freight?: unknown; seen?: Array<{ url: string; body?: string }> } = {}) {
  return async (req: { url: string; headers: Record<string, string>; body?: string }) => {
    over.seen?.push({ url: req.url, body: req.body });
    if (req.url.includes('/authentication/getAccessToken')) return { status: 200, body: { result: true, data: { accessToken: 'tok-fixture' } } };
    if (req.url.includes('/product/query')) {
      return { status: 200, body: over.detail ?? { result: true, data: { pid: 'P100', productNameEn: 'Faraday Pouch for Phones', sellPrice: '2.10', productImage: 'https://cf.cjdropshipping.com/p100.jpg', variants: [{ vid: 'V1', variantNameEn: 'Black', variantSellPrice: '1.95' }] } } };
    }
    if (req.url.includes('/logistic/freightCalculate')) {
      return { status: 200, body: over.freight ?? { result: true, data: [
        { logisticName: 'CJPacket Ordinary', logisticAging: '7-12', logisticPrice: 3.10 },
        { logisticName: 'USPS+', logisticAging: '4-7', logisticPrice: 5.40 },
        { logisticName: 'Broken Line', logisticAging: '', logisticPrice: 1.00 },
      ] } };
    }
    return { status: 404, body: {} };
  };
}

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const cj = await import('../../server/src/runtime/cj-product-feed.js');
  const sourcing = await import('../../server/src/runtime/ronin-supply/sourcing.js');
  const apology = await import('../../server/src/runtime/ronin-supply/shipping-apology.js');
  const books = await import('../../server/src/runtime/ronin-supply/inventory-accounting.js');
  const store = await import('../../server/src/runtime/ronin-supply/store.js');
  const { bookPaidOrder } = await import('../../server/src/runtime/ronin-supply/order-books.js');
  const orders = await import('../../server/src/runtime/storefront-order-store.js');
  const { buildStorefrontFiles } = await import('../../server/src/runtime/codegen-storefront.js');
  const { roninSupplyRouter, roninSupplyOrderPagesRouter } = await import('../../server/src/routes/ronin-supply.js');
  const { authSessionMiddleware, requireRoles } = await import('../../server/src/runtime/account-auth.js');
  const { default: express } = await import('../../server/node_modules/express/index.js');

  initDb();
  createTenant(TENANT, 'Ronin Supply Test');

  console.log('\n── 1. Supplier sourcing ──');

  const readiness = sourcing.getSourcingReadiness({} as NodeJS.ProcessEnv);
  const lanes = Object.fromEntries(readiness.lanes.map((l) => [l.platform, l]));
  ok('RS-01 four lanes: CJ via API, Made-in-China / Yiwugo / Alibaba agent via portal capture, every account free',
    lanes.CJ_DROPSHIPPING.lane === 'API' && lanes.MADE_IN_CHINA.lane === 'PORTAL_ASSISTED' && lanes.YIWUGO.lane === 'PORTAL_ASSISTED' && lanes.ALIBABA_AGENT.lane === 'PORTAL_ASSISTED'
      && readiness.lanes.every((l) => l.accountCost === 'FREE'));
  ok('RS-02 $0 new spend: paid plans need Robbie, CJ without a key names the free signup', readiness.newSpend === 0 && readiness.paidPlansRequireRobbieApproval === true
    && lanes.CJ_DROPSHIPPING.state === 'FREE_ACCOUNT_KEY_REQUIRED' && /free/i.test(String((lanes.CJ_DROPSHIPPING as { nextStep?: string }).nextStep)));

  const portalBase = {
    tenantId: TENANT,
    platform: 'MADE_IN_CHINA',
    productUrl: 'https://example-shielding.en.made-in-china.com/product/abc/Faraday-Backpack.html',
    supplierName: 'Example Shielding Co. (fixture)',
    title: 'Faraday Backpack',
    supplierCostMinor: 1200,
    shippingCostMinor: 900,
    shippingMinDays: 10,
    shippingMaxDays: 18,
    category: 'Faraday Gear',
    capturedBy: 'robbie',
    now: NOW,
  };
  ok('RS-03 portal capture refuses a quote missing the supplier name', throwsMatching(() => sourcing.captureSupplierQuote({ ...portalBase, supplierName: ' ' }), /supplierName is required/));
  ok('RS-04 portal capture refuses a quote missing the supplier cost', throwsMatching(() => sourcing.captureSupplierQuote({ ...portalBase, supplierCostMinor: undefined }), /supplierCostMinor/));
  ok('RS-05 portal capture refuses a quote missing the US shipping time', throwsMatching(() => sourcing.captureSupplierQuote({ ...portalBase, shippingMaxDays: undefined }), /shippingMaxDays/)
    && throwsMatching(() => sourcing.captureSupplierQuote({ ...portalBase, shippingMinDays: 12, shippingMaxDays: 5 }), /at least shippingMinDays/));
  ok('RS-06 product URLs are pinned to the platform over HTTPS',
    throwsMatching(() => sourcing.captureSupplierQuote({ ...portalBase, productUrl: 'https://evil.example/made-in-china.com/x' }), /HTTPS on made-in-china\.com/)
    && throwsMatching(() => sourcing.captureSupplierQuote({ ...portalBase, productUrl: 'http://www.made-in-china.com/x' }), /HTTPS/)
    && throwsMatching(() => sourcing.captureSupplierQuote({ ...portalBase, platform: 'CJ_DROPSHIPPING' }), /CJ API lane/));
  ok('RS-07 a quote dated in the future is refused', throwsMatching(() => sourcing.captureSupplierQuote({ ...portalBase, quoteObservedAt: '2027-01-01T00:00:00Z' }), /future/));

  const mic = sourcing.captureSupplierQuote(portalBase);
  ok('RS-08 a complete portal quote carries cost, US shipping window, supplier name, and its evidence',
    mic.supplierCostMinor === 1200 && mic.shippingToUs.destination === 'US' && mic.shippingToUs.minDays === 10 && mic.shippingToUs.maxDays === 18
      && mic.supplierName.startsWith('Example Shielding') && mic.evidence.basis === 'PORTAL_QUOTE' && mic.fulfillment === 'SUPPLIER_DIRECT' && mic.status === 'SOURCED');

  // CJ lane.
  ok('RS-09 logistic windows parse exactly; anything else is not a window',
    JSON.stringify(cj.parseLogisticAging('7-12')) === '{"minDays":7,"maxDays":12}' && JSON.stringify(cj.parseLogisticAging('5')) === '{"minDays":5,"maxDays":5}'
      && cj.parseLogisticAging('') === null && cj.parseLogisticAging('12-7') === null && cj.parseLogisticAging('soon') === null);

  cj.resetCjTokenCache(); cj.resetCjPacing();
  const notConfigured = await sourcing.sourceFromCj({ tenantId: TENANT, pid: 'P100', capturedBy: 'robbie', env: {} as NodeJS.ProcessEnv, transport: async () => { throw new Error('must not be called'); }, pacing: NO_WAIT, now: NOW });
  ok('RS-10 CJ without credentials is CONFIG_REQUIRED and never calls out', !notConfigured.ok && notConfigured.state === 'CONFIG_REQUIRED');

  const seen: Array<{ url: string; body?: string }> = [];
  cj.resetCjTokenCache(); cj.resetCjPacing();
  const cjResult = await sourcing.sourceFromCj({ tenantId: TENANT, pid: 'P100', category: 'Faraday Gear', capturedBy: 'robbie', env: CJ_ENV, transport: cjTransport({ seen }), pacing: NO_WAIT, now: NOW });
  assert.ok(cjResult.ok, JSON.stringify(cjResult));
  const cjProduct = cjResult.product;
  const freightCall = seen.find((s) => s.url.includes('/logistic/freightCalculate'));
  const freightBody = JSON.parse(freightCall?.body ?? '{}');
  ok('RS-11 CJ freight is quoted per variant to the US',
    freightBody.endCountryCode === 'US' && freightBody.startCountryCode === 'CN' && freightBody.products?.[0]?.vid === 'V1' && freightBody.products?.[0]?.quantity === 1);
  ok('RS-12 a CJ product arrives with variant cost, the cheapest US window, and CJ as the supplier',
    cjProduct.supplierCostMinor === 195 && cjProduct.shippingToUs.method === 'CJPacket Ordinary' && cjProduct.shippingToUs.minDays === 7 && cjProduct.shippingToUs.maxDays === 12
      && cjProduct.shippingToUs.costMinor === 310 && cjProduct.supplierName === 'CJ Dropshipping' && cjProduct.evidence.basis === 'SUPPLIER_API'
      && cjResult.shippingOptions.length === 2 && cjProduct.title === 'Faraday Pouch for Phones (Black)');

  cj.resetCjTokenCache(); cj.resetCjPacing();
  const noWindow = await sourcing.sourceFromCj({ tenantId: TENANT, pid: 'P100', capturedBy: 'robbie', env: CJ_ENV, transport: cjTransport({ freight: { result: true, data: [{ logisticName: 'Mystery', logisticAging: '', logisticPrice: 2 }] } }), pacing: NO_WAIT, now: NOW });
  ok('RS-13 no stated delivery window means the product is not pulled in', !noWindow.ok && /No verified shipping time/.test(noWindow.reason));
  cj.resetCjTokenCache(); cj.resetCjPacing();
  const noCost = await sourcing.sourceFromCj({ tenantId: TENANT, pid: 'P100', capturedBy: 'robbie', env: CJ_ENV, transport: cjTransport({ detail: { data: { pid: 'P100', productNameEn: 'Faraday Pouch', variants: [{ vid: 'V1' }] } } }), pacing: NO_WAIT, now: NOW });
  ok('RS-14 no stated supplier cost means the product is not pulled in', !noCost.ok && /no supplier cost/i.test(noCost.reason));

  // Research findings: the three hard no's, and Faraday gear is not caught by them.
  ok('RS-15 hard no\'s are blocked: hardware wallets, de-Googled phones, Raspberry Pi kits',
    ['Bitcoin Hardware Wallet', 'Ledger Nano X clone', 'Crypto cold storage wallet', 'De-Googled Pixel phone', 'GrapheneOS phone', 'Raspberry Pi 5 Starter Kit'].every((t) => sourcing.blockedCategoryFor(t) !== null));
  ok('RS-16 Faraday wallets, pouches, and bags are not mistaken for hard no\'s',
    ['Faraday Wallet RFID Blocking', 'Faraday Pouch for Phones', 'Faraday Backpack', 'RFID blocking card wallet'].every((t) => sourcing.blockedCategoryFor(t) === null));
  cj.resetCjTokenCache(); cj.resetCjPacing();
  const blockedCj = await sourcing.sourceFromCj({ tenantId: TENANT, pid: 'P9', capturedBy: 'robbie', env: CJ_ENV, transport: cjTransport({ detail: { data: { pid: 'P9', productNameEn: 'Bitcoin Hardware Wallet', variants: [{ vid: 'V9', variantSellPrice: '9.00' }] } } }), pacing: NO_WAIT, now: NOW });
  ok('RS-17 a blocked category from CJ is refused at intake', !blockedCj.ok && blockedCj.state === 'BLOCKED_CATEGORY');

  // Listing draft.
  const cjDraft = sourcing.draftListing(cjProduct, { now: NOW });
  ok('RS-18 the listing is priced on LANDED cost (supplier + US shipping) by the margin rule',
    cjDraft.listing!.landedCostMinor === 505 && cjDraft.listing!.product.priceMinor === cj.retailPriceFor(505) && cjDraft.listing!.product.priceMinor === 1099
      && cjDraft.listing!.product.priceVerified === true && cjDraft.listing!.product.sourceCostMinor === 505 && cjDraft.status === 'DRAFT');
  ok('RS-19 the draft carries fulfillment and the verified window', cjDraft.listing!.product.fulfillment === 'SUPPLIER_DIRECT'
    && cjDraft.listing!.product.shippingEstimate?.maxDays === 12 && cjDraft.listing!.shippingWindow === 'Est. delivery 7-12 days to the US.');
  ok('RS-20 a price at or below landed cost is refused', throwsMatching(() => sourcing.draftListing(cjProduct, { priceMinor: 505 }), /above the landed cost/));

  // The go-live gate.
  const codes = (p: Parameters<typeof sourcing.evaluateGoLive>[0], approval: Parameters<typeof sourcing.evaluateGoLive>[1]['demoApproval'] = null, now = NOW) =>
    sourcing.evaluateGoLive(p, { demoApproval: approval, now }).blocks.map((b) => b.code);
  ok('RS-21 nothing goes live before a listing draft or before Robbie approves the demo',
    codes(cjProduct).includes('NO_LISTING_DRAFT') && codes(cjProduct).includes('DEMO_NOT_APPROVED') && JSON.stringify(codes(cjDraft)) === '["DEMO_NOT_APPROVED"]');
  const tampered = { ...cjDraft, supplierName: '', supplierCostMinor: 0, shippingToUs: { ...cjDraft.shippingToUs, maxDays: 0 } };
  ok('RS-22 a stored record missing any of the three is blocked by name',
    ['SUPPLIER_NAME_MISSING', 'SUPPLIER_COST_MISSING', 'SHIPPING_TIME_TO_US_MISSING'].every((c) => codes(tampered).includes(c as never)));
  ok('RS-23 a quote older than 30 days must be re-verified', codes(cjDraft, null, new Date('2026-11-20T00:00:00Z')).includes('QUOTE_STALE'));
  ok('RS-24 a margin under the 20% floor is blocked', codes(sourcing.draftListing(cjProduct, { priceMinor: 600, now: NOW })).includes('MARGIN_BELOW_FLOOR'));
  const certified = sourcing.draftListing({ ...cjProduct, title: 'Certified Faraday Pouch' }, { now: NOW });
  ok('RS-25 "certified" in a title needs certification evidence', codes(certified).includes('UNBACKED_CLAIM')
    && !codes({ ...certified, evidence: { ...certified.evidence, certificationEvidence: 'Lab report fixture #1' } }).includes('UNBACKED_CLAIM'));
  const recaptured = { ...cjDraft, supplierCostMinor: 400 };
  ok('RS-26 a changed supplier cost invalidates the old listing draft', codes(recaptured).includes('NO_LISTING_DRAFT'));

  // The three-product demo.
  const yiwu = sourcing.draftListing(sourcing.captureSupplierQuote({ ...portalBase, platform: 'YIWUGO', productUrl: 'https://en.yiwugo.com/product/detail/123.html', supplierName: 'Yiwu Example Trading (fixture)', title: 'Faraday Key Fob Pouch', supplierCostMinor: 80, shippingCostMinor: 250, shippingMinDays: 12, shippingMaxDays: 20 }), { now: NOW });
  const micDraft = sourcing.draftListing(mic, { priceMinor: 8900, now: NOW });
  const twoOnly = sourcing.buildSourcingDemo({ tenantId: TENANT, products: [cjDraft, yiwu], now: NOW });
  ok('RS-27 two products are not a demo, and approval is refused', !twoOnly.readyForRobbie && throwsMatching(() => sourcing.approveSourcingDemo(twoOnly, 'robbie', NOW), /not ready/));
  const withIncomplete = sourcing.buildSourcingDemo({ tenantId: TENANT, products: [cjDraft, yiwu, mic], now: NOW });
  ok('RS-28 an undrafted product keeps the demo from being ready', !withIncomplete.readyForRobbie && withIncomplete.reasons.some((r) => r.includes('NO_LISTING_DRAFT')));
  const demo = sourcing.buildSourcingDemo({ tenantId: TENANT, products: [cjDraft, yiwu, micDraft], now: NOW });
  ok('RS-29 three complete products walk lookup → cost → shipping estimate → listing draft',
    demo.readyForRobbie && demo.steps.length === 3 && demo.steps.every((s) => s.complete && s.lookup.supplierName && s.cost.supplierCostMinor > 0 && s.shipping.maxDays > 0 && s.listingDraft !== null));
  const approval = sourcing.approveSourcingDemo(demo, 'robbie', NOW);
  ok('RS-30 after Robbie approves, a complete product may go live', sourcing.evaluateGoLive(cjDraft, { demoApproval: approval, now: NOW }).allowed
    && sourcing.markLive(cjDraft, { demoApproval: approval, now: NOW }).status === 'LIVE'
    && throwsMatching(() => sourcing.markLive(cjProduct, { demoApproval: approval, now: NOW }), /NO_LISTING_DRAFT/));

  // Supplier order placement is a handoff, never a purchase.
  const liveCj = sourcing.markLive(cjDraft, { demoApproval: approval, now: NOW });
  ok('RS-31 an unpaid or TEST order never produces a supplier order',
    throwsMatching(() => sourcing.buildSupplierOrderHandoff({ product: liveCj, order: { id: 'o1', status: 'AWAITING_PAYMENT', quantity: 1, isTestPayment: false } }), /Only a PAID/)
      && throwsMatching(() => sourcing.buildSupplierOrderHandoff({ product: liveCj, order: { id: 'o1', status: 'PAID', quantity: 1, isTestPayment: true } }), /TEST payment/));
  const handoff = sourcing.buildSupplierOrderHandoff({ product: liveCj, order: { id: 'o2', status: 'PAID', quantity: 2, isTestPayment: false } });
  ok('RS-32 a paid supplier-direct order hands off with the quoted method and no purchase executed',
    handoff.handoffType === 'SUPPLIER_DIRECT_ORDER' && handoff.externalPurchaseExecuted === false && handoff.providerHostedPaymentRequired === true
      && handoff.expectedLandedCostMinor === 1010 && handoff.shippingMethod === 'CJPacket Ordinary' && /variant V1/.test(handoff.nextAction));
  ok('RS-33 own-stock orders ship from stock, no supplier order',
    sourcing.buildSupplierOrderHandoff({ product: sourcing.switchFulfillment(liveCj, 'OWN_STOCK', NOW), order: { id: 'o3', status: 'PAID', quantity: 1, isTestPayment: false } }).handoffType === 'SHIP_FROM_OWN_STOCK');

  const overrides = sourcing.roninSupplyStorefrontOverrides([liveCj, yiwu, micDraft]);
  ok('RS-34 the storefront lists LIVE products only, and claims supplier-feed pricing only when every price came from an API',
    overrides.niches?.flatMap((n) => n.products).map((p) => p.id).join(',') === liveCj.id && overrides.claims?.pricesFromSupplierFeed === true
      && sourcing.roninSupplyStorefrontOverrides([liveCj, sourcing.markLive(yiwu, { demoApproval: approval, now: NOW })]).claims?.pricesFromSupplierFeed !== true);

  console.log('\n── 2. Shipping-delay apology ──');

  ok('AP-01 the installed copy is Robbie\'s, byte for byte', apology.RONIN_SUPPLY_SHIPPING_APOLOGY === ROBBIE_COPY
    && createHash('sha256').update(apology.RONIN_SUPPLY_SHIPPING_APOLOGY, 'utf8').digest('hex') === ROBBIE_COPY_SHA256, ROBBIE_COPY_SHA256.slice(0, 12));
  ok('AP-02 kill condition: supplier-direct shows it, own stock and unknown products do not',
    apology.shippingApologyFor({ fulfillment: 'SUPPLIER_DIRECT' }) === ROBBIE_COPY && apology.shippingApologyFor({ fulfillment: 'OWN_STOCK' }) === null
      && apology.shippingApologyFor(null) === null && apology.shippingApologyFor({}) === null);

  const files = buildStorefrontFiles('Ronin Supply', '', overrides, undefined);
  const policy = files['shipping-policy.html'] ?? '';
  ok('AP-03 the store gets a shipping policy page carrying the copy verbatim', unescape(policy).includes(ROBBIE_COPY) && /data-shipping-apology="supplier-direct"/.test(policy));
  ok('AP-04 the policy page is linked from every page footer and listed in the sitemap',
    Object.entries(files).filter(([k]) => k.endsWith('.html') && k !== 'shipping-policy.html').every(([, v]) => v.includes('href="shipping-policy.html"'))
      && files['sitemap.xml'].includes('/shipping-policy.html'));
  ok('AP-05 the policy page lists the verified delivery window', policy.includes('7-12 days to US'));
  const ownStockFiles = buildStorefrontFiles('Ronin Supply', '', sourcing.roninSupplyStorefrontOverrides([sourcing.switchFulfillment(liveCj, 'OWN_STOCK', NOW)]), undefined);
  ok('AP-06 once nothing ships supplier-direct, the policy page drops the apology', !unescape(ownStockFiles['shipping-policy.html']).includes('Honest heads-up') && !ownStockFiles['shipping-policy.html'].includes('data-shipping-apology'));
  const generic = buildStorefrontFiles('Other Store', 'build a dropshipping storefront for smart watches');
  ok('AP-07 other stores are untouched: no policy page, no link, no apology', !('shipping-policy.html' in generic) && !Object.values(generic).some((v) => v.includes('shipping-policy') || v.includes('Honest heads-up')));
  const page = apology.renderOrderConfirmationHtml({ storeName: 'Ronin Supply', orderId: 'ord_x', productName: 'Faraday Pouch', apology: ROBBIE_COPY });
  ok('AP-08 the confirmation screen renders the copy verbatim', unescape(page).includes(ROBBIE_COPY) && page.includes('ord_x'));
  const plain = apology.renderOrderConfirmationHtml({ apology: null });
  ok('AP-09 without a sourced product: no apology and no Ronin Supply branding', !plain.includes('Honest heads-up') && !plain.includes('Ronin Supply') && plain.includes('Back to the store'));
  const email = apology.composeOrderConfirmationEmail({ orderId: 'ord_x', productName: 'Faraday Pouch', fulfillment: 'SUPPLIER_DIRECT' });
  const emailOwn = apology.composeOrderConfirmationEmail({ orderId: 'ord_y', productName: 'Faraday Pouch', fulfillment: 'OWN_STOCK' });
  ok('AP-10 the confirmation email carries the copy for supplier-direct and drops it for own stock',
    email.text.includes(ROBBIE_COPY) && email.includesShippingApology && !emailOwn.text.includes('Honest heads-up') && !emailOwn.includesShippingApology);
  const noProvider = apology.resolveOrderEmailReadiness({} as NodeJS.ProcessEnv);
  const resend = apology.resolveOrderEmailReadiness({ RESEND_API_KEY: 're_fixture' } as NodeJS.ProcessEnv);
  ok('AP-11 no email goes out until Robbie connects a provider, and a key alone is not reported as sending',
    noProvider.state === 'PROVIDER_NOT_CONNECTED' && noProvider.autoSend === false && noProvider.connectOptions.map((o) => o.provider).join(',') === 'RESEND,SENDGRID,MAILCHANNELS'
      && resend.state === 'PROVIDER_CONNECTED_SEND_NOT_WIRED' && resend.autoSend === false);

  console.log('\n── 3. Inventory accounting ──');

  const chart = Object.values(books.STORE_CHART_OF_ACCOUNTS);
  ok('AC-01 the store chart has no investment account; Inventory is a current asset classified INVENTORY',
    chart.every((a) => !/invest/i.test(`${a.name} ${a.classification}`)) && books.STORE_CHART_OF_ACCOUNTS['1200'].classification === 'INVENTORY'
      && books.STORE_CHART_OF_ACCOUNTS['1200'].type === 'ASSET' && books.STORE_CHART_OF_ACCOUNTS['1200'].group === 'CURRENT_ASSET');
  const ledger = new books.StoreLedger(TENANT);
  ok('AC-02 booking stock as an investment is refused, whatever it is called',
    ['INVESTMENT', 'Short-term investments', 'marketable securities'].every((c) => throwsMatching(() => ledger.postInventoryPurchase({ reference: `bad-${c}`, productId: 'p', quantity: 1, unitCostMinor: 100, classification: c }), /never an investment/))
      && throwsMatching(() => books.assertStockIsInventory('PREPAID_EXPENSE'), /INVENTORY only/) && ledger.list().length === 0);
  const purchase = ledger.postInventoryPurchase({ reference: 'INV-1', productId: 'pouch', quantity: 10, unitCostMinor: 200, date: '2026-10-01T00:00:00Z' });
  ledger.postInventoryPurchase({ reference: 'INV-2', productId: 'pouch', quantity: 5, unitCostMinor: 300, paidWith: 'PAYABLE', date: '2026-10-02T00:00:00Z' });
  ok('AC-03 held stock is Dr Inventory / Cr Cash', purchase.lines[0].account === '1200' && purchase.lines[0].debitMinor === 2000 && purchase.lines[1].account === '1000' && purchase.lines[1].creditMinor === 2000);
  const sale = ledger.postSale({ orderId: 'ord-own-1', productId: 'pouch', quantity: 12, revenueMinor: 30000, fulfillment: 'OWN_STOCK', isTestPayment: false, date: '2026-10-03T00:00:00Z' });
  const cogsLine = sale.lines.find((l) => l.account === '5000');
  const invLine = sale.lines.find((l) => l.account === '1200');
  ok('AC-04 selling held stock moves FIFO cost from Inventory to COGS (10x$2 + 2x$3 = $26)', cogsLine?.debitMinor === 2600 && invLine?.creditMinor === 2600 && ledger.unitsOnHand('pouch') === 3);
  ok('AC-05 selling more than the books hold is refused', throwsMatching(() => ledger.postSale({ orderId: 'ord-own-2', productId: 'pouch', quantity: 4, revenueMinor: 100, fulfillment: 'OWN_STOCK', isTestPayment: false }), /cannot relieve/));
  const dropship = ledger.postSale({ orderId: 'ord-ds-1', productId: 'rs-cj', quantity: 1, revenueMinor: 1099, fulfillment: 'SUPPLIER_DIRECT', supplierCostMinor: 505, isTestPayment: false, date: '2026-10-04T00:00:00Z' });
  ok('AC-06 a supplier-direct sale books COGS against the supplier and never touches Inventory',
    !dropship.lines.some((l) => l.account === '1200') && dropship.lines.some((l) => l.account === '5000' && l.debitMinor === 505) && dropship.lines.some((l) => l.account === '2000' && l.creditMinor === 505));
  ok('AC-07 test payments and duplicate postings are refused',
    throwsMatching(() => ledger.postSale({ orderId: 'ord-test', productId: 'rs-cj', quantity: 1, revenueMinor: 1099, fulfillment: 'SUPPLIER_DIRECT', supplierCostMinor: 505, isTestPayment: true }), /not revenue/)
      && throwsMatching(() => ledger.postSale({ orderId: 'ord-ds-1', productId: 'rs-cj', quantity: 1, revenueMinor: 1099, fulfillment: 'SUPPLIER_DIRECT', supplierCostMinor: 505, isTestPayment: false }), /already on the books/));
  ledger.postSupplierPayment({ reference: 'PAY-1', amountMinor: 505, date: '2026-10-05T00:00:00Z' });
  const pnl = ledger.profitAndLoss();
  ok('AC-08 the P&L shows revenue, COGS, and gross profit only', pnl.revenueMinor === 31099 && pnl.costOfGoodsSoldMinor === 3105 && pnl.grossProfitMinor === 27994
    && pnl.lines.map((l) => l.classification).join(',') === 'SALES_REVENUE,COST_OF_GOODS_SOLD');
  const bs = ledger.balanceSheet();
  ok('AC-09 the balance sheet carries remaining stock (3 x $3) as Inventory under current assets', bs.inventoryMinor === 900
    && bs.currentAssets.some((a) => a.classification === 'INVENTORY' && a.amountMinor === 900) && bs.currentLiabilities[0].amountMinor === 1500);
  const csv = ledger.exportCsv();
  const rows = csv.trim().split('\n');
  ok('AC-10 the export labels every line with its type and classification, and nothing reads as an investment',
    rows[0].startsWith('date,entry_id,reference,kind,account_code,account_name,account_type,classification') && !/invest/i.test(csv)
      && rows.slice(1).filter((r) => r.includes(',1200,')).every((r) => r.includes(',ASSET,INVENTORY,')) && rows.length === 1 + ledger.list().reduce((n, e) => n + e.lines.length, 0));

  console.log('\n── 4. Durable records, the paid-order path, and the routes ──');

  for (const p of [liveCj, sourcing.markLive(yiwu, { demoApproval: approval, now: NOW }), micDraft]) store.saveSourcedProduct(p);
  store.saveDemoApproval(approval);
  ok('IN-01 sourced products and the demo approval persist, tenant-scoped',
    store.listSourcedProducts(TENANT).length === 3 && store.getDemoApproval(TENANT)?.approvedBy === 'robbie' && store.listSourcedProducts('some-other-tenant').length === 0);

  const order = orders.createStorefrontOrder({ tenantId: TENANT, productId: liveCj.id, productName: liveCj.title, amountMinor: 1099, currency: 'USD', quantity: 1 }).order;
  orders.attachCheckoutSession({ tenantId: TENANT, orderId: order.id, checkoutSessionId: 'cs_live_fixture_1', isTestPayment: false });
  ok('IN-02 an unpaid order is never booked', bookPaidOrder(order.id).posted === false);
  orders.markStorefrontOrderPaid(order.id, { amountMinor: 1099, isTestPayment: false });
  const booked = bookPaidOrder(order.id);
  const persisted = books.loadStoreLedger(TENANT);
  ok('IN-03 a real paid order for a sourced product posts revenue + supplier COGS, durably',
    booked.posted && persisted.profitAndLoss().revenueMinor === 1099 && persisted.profitAndLoss().costOfGoodsSoldMinor === 505 && persisted.balanceSheet().inventoryMinor === 0);
  ok('IN-04 booking the same order twice is refused', throwsMatching(() => bookPaidOrder(order.id), /already on the books/));
  const testOrder = orders.createStorefrontOrder({ tenantId: TENANT, productId: liveCj.id, productName: liveCj.title, amountMinor: 1099, currency: 'USD', quantity: 1 }).order;
  orders.markStorefrontOrderPaid(testOrder.id, { amountMinor: 1099, isTestPayment: true });
  ok('IN-05 a TEST payment is never booked', bookPaidOrder(testOrder.id).posted === false && books.loadStoreLedger(TENANT).list().length === 1);

  const app = express();
  app.use('/order', roninSupplyOrderPagesRouter);
  app.use('/api/ronin-supply', authSessionMiddleware, requireRoles(['ROOT', 'OWNER', 'ADMIN', 'OPERATOR']), express.json(), roninSupplyRouter);
  // A second mount with a stubbed session so the operator flow can be driven end-to-end.
  const asRole = (role: string) => (_req: unknown, res: { locals: Record<string, unknown> }, next: () => void) => { res.locals.authSession = { account: { id: `acct-${role.toLowerCase()}`, role, defaultTenantId: TENANT } }; next(); };
  app.use('/owner', asRole('OWNER') as never, express.json(), roninSupplyRouter);
  app.use('/operator', asRole('OPERATOR') as never, express.json(), roninSupplyRouter);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (path: string, body: unknown) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  try {
    const confirmation = await (await fetch(`${base}/order/success?session=cs_live_fixture_1`)).text();
    ok('IN-06 the order confirmation screen shows Robbie\'s copy for a supplier-direct order', unescape(confirmation).includes(ROBBIE_COPY) && confirmation.includes(order.id));
    const switched = await post(`/owner/sourcing/products/${liveCj.id}/fulfillment`, { fulfillment: 'OWN_STOCK' });
    const switchedBody = await switched.json() as { data: { shippingApologyActive: boolean } };
    const afterSwitch = await (await fetch(`${base}/order/success?session=cs_live_fixture_1`)).text();
    ok('IN-07 switching the product to OWN_STOCK retires the apology on the confirmation screen', switched.status === 200 && switchedBody.data.shippingApologyActive === false
      && !afterSwitch.includes('Honest heads-up') && afterSwitch.includes(order.id));
    const unknown = await (await fetch(`${base}/order/success?session=cs_nope`)).text();
    ok('IN-08 an unknown reference gets a plain page: no apology, no order data', !unknown.includes('Honest heads-up') && !unknown.includes('ord_'));

    const anonymous = await fetch(`${base}/api/ronin-supply/sourcing/products`);
    ok('IN-09 supplier costs are not public: the API refuses a request without an operator session', anonymous.status === 401);

    const captured = await post('/operator/sourcing/capture', { ...portalBase, now: undefined, capturedBy: undefined, quoteObservedAt: undefined, productUrl: 'https://example-shielding.en.made-in-china.com/product/def/Faraday-Sleeve.html', title: 'Faraday Laptop Sleeve' });
    const capturedBody = await captured.json() as { data: { product: { id: string; goLive: { allowed: boolean; blocks: Array<{ code: string }> } } } };
    ok('IN-10 an operator captures a portal quote; it is gated until drafted', captured.status === 201 && capturedBody.data.product.goLive.allowed === false
      && capturedBody.data.product.goLive.blocks.some((b) => b.code === 'NO_LISTING_DRAFT'));
    const incomplete = await post('/operator/sourcing/capture', { ...portalBase, now: undefined, capturedBy: undefined, shippingMinDays: undefined });
    ok('IN-11 the API refuses an incomplete quote', incomplete.status === 400);
    const newId = capturedBody.data.product.id;
    const drafted = await post(`/operator/sourcing/products/${newId}/draft`, {});
    ok('IN-12 drafting through the API prices the listing', drafted.status === 200);
    const operatorGoLive = await post(`/operator/sourcing/products/${newId}/go-live`, { operatorConfirmed: true });
    ok('IN-13 going live is Robbie\'s tap: an OPERATOR session is refused', operatorGoLive.status === 403);
    const unconfirmed = await post(`/owner/sourcing/products/${newId}/go-live`, {});
    ok('IN-14 the owner must confirm explicitly', unconfirmed.status === 409);
    const goLive = await post(`/owner/sourcing/products/${newId}/go-live`, { operatorConfirmed: true });
    ok('IN-15 with the demo approved and all evidence present, the owner takes it live', goLive.status === 200 && (await goLive.json() as { data: { product: { status: string } } }).data.product.status === 'LIVE');

    const invest = await post('/owner/accounting/inventory-purchase', { reference: 'INV-API-1', productId: newId, quantity: 5, unitCostMinor: 1200, classification: 'INVESTMENT' });
    ok('IN-16 the books API refuses stock booked as an investment', invest.status === 422 && (await invest.json() as { data: { status: string } }).data.status === 'CLASSIFICATION_REFUSED');
    const stocked = await post('/owner/accounting/inventory-purchase', { reference: 'INV-API-1', productId: newId, quantity: 5, unitCostMinor: 1200 });
    const sheet = await (await fetch(`${base}/owner/accounting/balance-sheet`)).json() as { data: { inventoryMinor: number } };
    const exported = await (await fetch(`${base}/owner/accounting/export.csv`)).text();
    ok('IN-17 stock bought through the API lands in Inventory and exports as INVENTORY', stocked.status === 201 && sheet.data.inventoryMinor === 6000
      && exported.split('\n').some((r) => r.includes('INV-API-1') && r.includes(',1200,') && r.includes(',INVENTORY,')) && !/invest/i.test(exported));
  } finally {
    await new Promise((r) => server.close(r));
  }

  console.log(`\nRONIN-SUPPLY-PHASE1: ${passed} checks passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
