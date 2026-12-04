#!/usr/bin/env tsx
// HOSTED-CHECKOUT LINK BUILDER → GENERATED STOREFRONT PAY BUTTONS.
//   - HOSTED_CHECKOUT_BASE set   → the Pay button is live and the order route hands back the SIGNED link.
//   - not configured             → the Pay button renders DISABLED ("Checkout not configured") and the
//                                  route states it; the order is still recorded.
//   - never any card field on the page or in the link; nothing is charged by Solomon.
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHmac } from 'node:crypto';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-hosted-checkout-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_INTERNET_ACCESS = '0';
for (const k of ['HOSTED_CHECKOUT_BASE', 'HOSTED_CHECKOUT_LINK_SIGNING_SECRET', 'STRIPE_SECRET_KEY']) delete process.env[k];

let passed = 0;
const ok = (id: string, cond: unknown, detail = '') => { assert.ok(cond, `${id} ${detail}`); passed += 1; console.log(`  PASS ${id}`); };
const CARD_FIELD = /type="password"|autocomplete="cc-|name="card|cardnumber|\bcvv\b|\bcvc\b|card[_-]?number|\bpan=|expiry|exp_month/i;
const BASE = 'https://pay.example-partner.test/checkout';
const SECRET = 'unit-test-signing-secret';

async function main(): Promise<void> {
  const { buildHostedCheckoutUrl, hostedCheckoutConfigured } = await import('../../server/src/mobile-backend/adapters/hosted-checkout-adapter.js');
  const { buildStorefrontFiles, storefrontCheckoutReady, storefrontBriefFor } = await import('../../server/src/runtime/codegen-storefront.js');

  // ── the link builder ──
  const signed = buildHostedCheckoutUrl({ amountMinor: 4999, currency: 'usd', orderRef: 'ord_abc-123', base: BASE, signingSecret: SECRET, description: 'Smart Glasses' });
  assert.ok(signed.ok);
  const u = new URL(signed.url);
  const expectedSig = createHmac('sha256', SECRET).update('4999:USD:ord_abc-123').digest('hex');
  ok('HCS-01 signed link: base + amount/currency/order_ref + HMAC sig', u.origin + u.pathname === BASE && u.searchParams.get('amount') === '4999' && u.searchParams.get('currency') === 'USD' && u.searchParams.get('order_ref') === 'ord_abc-123' && u.searchParams.get('sig') === expectedSig && signed.signed === true);
  ok('HCS-02 link carries no card data', signed.carriesCardData === false && [...u.searchParams.keys()].every((k) => ['amount', 'currency', 'order_ref', 'desc', 'sig'].includes(k)) && !CARD_FIELD.test(signed.url));
  const pan = buildHostedCheckoutUrl({ amountMinor: 100, currency: 'USD', orderRef: 'ord_1', base: BASE, description: 'card 4242 4242 4242 4242' });
  ok('HCS-03 a card number smuggled into the description is REFUSED', !pan.ok && pan.error === 'CARD_DATA_REJECTED');
  const notConfigured = buildHostedCheckoutUrl({ amountMinor: 100, currency: 'USD', orderRef: 'ord_1' });
  ok('HCS-04 no base → fail-closed HOSTED_CHECKOUT_BASE_NOT_CONFIGURED', !notConfigured.ok && notConfigured.error === 'HOSTED_CHECKOUT_BASE_NOT_CONFIGURED');
  ok('HCS-05 an http (non-TLS) base is not "configured"', !hostedCheckoutConfigured({ HOSTED_CHECKOUT_BASE: 'http://pay.test' } as NodeJS.ProcessEnv) && hostedCheckoutConfigured({ HOSTED_CHECKOUT_BASE: BASE } as NodeJS.ProcessEnv));

  // ── generated storefront: disabled when not configured ──
  const PROMPT = 'build a dropshipping storefront for smart glasses and earbuds';
  ok('HCS-06 nothing configured → checkout NOT ready', storefrontCheckoutReady(storefrontBriefFor('T', PROMPT)) === false);
  const offFiles = buildStorefrontFiles('T', PROMPT);
  const offHtml = Object.entries(offFiles).filter(([k]) => k.endsWith('.html')).map(([, v]) => v).join('\n');
  const offButtons = offHtml.match(/<button class="pod__buy"[^>]*>[^<]*<\/button>/g) ?? [];
  ok('HCS-07 every Pay button is DISABLED and says "Checkout not configured"', offButtons.length > 0 && offButtons.every((b) => / disabled /.test(b) && /data-checkout="not-configured"/.test(b) && />Checkout not configured</.test(b)), `${offButtons.length} buttons`);
  ok('HCS-08 no card fields on the unconfigured store', !CARD_FIELD.test(offHtml));

  // ── generated storefront: live when HOSTED_CHECKOUT_BASE is set ──
  process.env.HOSTED_CHECKOUT_BASE = BASE;
  process.env.HOSTED_CHECKOUT_LINK_SIGNING_SECRET = SECRET;
  const onFiles = buildStorefrontFiles('T', PROMPT);
  const onHtml = Object.entries(onFiles).filter(([k]) => k.endsWith('.html')).map(([, v]) => v).join('\n');
  const onButtons = onHtml.match(/<button class="pod__buy"[^>]*>[^<]*<\/button>/g) ?? [];
  ok('HCS-09 configured → every Pay button is live ("Buy now", not disabled)', onButtons.length > 0 && onButtons.every((b) => !/disabled/.test(b) && />Buy now</.test(b)));
  ok('HCS-10 no card fields on the configured store either', !CARD_FIELD.test(onHtml) && !CARD_FIELD.test(onFiles['script.js']));

  // ── the LIVE order route hands back the signed link ──
  const express = (await import('../../server/node_modules/express/index.js')).default;
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { storefrontOrdersRouter } = await import('../../server/src/routes/storefront-orders.js');
  const { listStorefrontOrders } = await import('../../server/src/runtime/storefront-order-store.js');
  initDb();
  try { createTenant('primary', 'Primary Tenant'); } catch { /* reused root */ }
  const app = express();
  app.use(express.json());
  app.use('/api/storefront', storefrontOrdersRouter);
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const post = async (body: object) => (await fetch(`http://127.0.0.1:${port}/api/storefront/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
  try {
    const live = await post({ productId: 'sg-1', productName: 'Smart Glasses', amountMinor: 12900, currency: 'USD' });
    const link = new URL(live.data.checkoutUrl);
    const orderId = live.data.order.id;
    ok('HCS-11 route returns the SIGNED hosted-checkout URL for the recorded order', live.ok === true && live.data.provider === 'hosted-checkout' && link.origin + link.pathname === BASE && link.searchParams.get('order_ref') === orderId && link.searchParams.get('sig') === createHmac('sha256', SECRET).update(`12900:USD:${orderId}`).digest('hex'));
    const order = listStorefrontOrders('primary').find((o: any) => o.id === orderId);
    ok('HCS-12 nothing auto-charges: the order stays unpaid until the provider confirms', order && order.status !== 'PAID', order?.status);
    ok('HCS-13 route response carries no card data', live.data.carriesCardData === false && !CARD_FIELD.test(JSON.stringify(live)));

    delete process.env.HOSTED_CHECKOUT_BASE;
    delete process.env.HOSTED_CHECKOUT_LINK_SIGNING_SECRET;
    const off = await post({ productId: 'sg-1', productName: 'Smart Glasses', amountMinor: 12900, currency: 'USD' });
    ok('HCS-14 unconfigured → honest "not configured", no URL, order still recorded', off.ok === false && off.data.checkoutUrl === null && typeof off.data.reason === 'string' && !!off.data.order?.id);
  } finally {
    server.close();
  }
  console.log(`\nHOSTED CHECKOUT STOREFRONT: ${passed} passed`);
}

main().catch((e) => { console.error(e); process.exit(1); });
