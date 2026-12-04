#!/usr/bin/env tsx
/**
 * STOREFRONT → TENANT BINDING
 *
 * A generated storefront is deployed as static files that an ANONYMOUS shopper hits;
 * the Buy button POSTs to /api/storefront/orders with no auth session. The route used
 * to attribute every such order to the device's primary tenant, so a non-primary
 * merchant's sale was routed to `primary` — the owner never saw it and the primary
 * tenant received another tenant's customer details.
 *
 * The fix is a SERVER-OWNED binding: at generation the storefront is issued an
 * unguessable id that maps to the owning tenant (storefront_bindings). The id is
 * embedded in the page and echoed back on checkout; the order route resolves the
 * tenant from the server-owned mapping. The shopper can present the id but can never
 * select a *different* tenant with it.
 *
 * Proves, through the LIVE route:
 *   - an anonymous order carrying a merchant's binding id lands under the merchant;
 *   - the merchant sees it and the primary tenant does NOT;
 *   - an order with no binding id falls back to the local primary tenant;
 *   - a forged/unknown binding id is a safe no-op fallback (never an error, never a
 *     cross-tenant leak);
 *   - the binding is stable per (tenant, project) across regenerations.
 */
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { mkdtempSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-storefront-binding-'));
mkdirSync(join(runtimeRoot, 'data', 'sqlite'), { recursive: true });
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');
process.env.SOLOMON_ENV_PATH = join(runtimeRoot, '.env');
process.env.SOLOMON_SECURE_ROOT = join(runtimeRoot, 'secure');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_INTERNET_ACCESS = '0';

let passed = 0;
function ok(id: string, detail: string): void {
  console.log(`  PASS ${id} ${detail}`);
  passed += 1;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  STOREFRONT → TENANT BINDING');
  console.log('============================================================\n');

  const express = (await import('../../server/node_modules/express/index.js')).default;
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { storefrontOrdersRouter } = await import('../../server/src/routes/storefront-orders.js');
  const { optionalAuthSessionMiddleware } = await import('../../server/src/runtime/account-auth.js');
  const { bindStorefrontToTenant, resolveStorefrontTenant } = await import('../../server/src/runtime/storefront-binding-store.js');
  const { listStorefrontOrders } = await import('../../server/src/runtime/storefront-order-store.js');

  initDb();
  createTenant('primary', 'Primary Tenant');
  const MERCHANT = 'merchant-taqueria';
  createTenant(MERCHANT, 'Taqueria Merchant');

  // A binding is issued for the merchant's storefront and is STABLE across regenerations.
  const storefrontId = bindStorefrontToTenant(MERCHANT, 'taqueria-store');
  assert.match(storefrontId, /^sf_[0-9a-f]{32}$/, 'binding id is a server-issued opaque token');
  assert.equal(bindStorefrontToTenant(MERCHANT, 'taqueria-store'), storefrontId, 'binding is stable per (tenant, project)');
  assert.equal(resolveStorefrontTenant(storefrontId), MERCHANT, 'the id resolves to the owning merchant');
  assert.equal(resolveStorefrontTenant('sf_' + '0'.repeat(32)), null, 'an unknown well-formed id resolves to no tenant');
  assert.equal(resolveStorefrontTenant('not-a-real-id'), null, 'a malformed id resolves to no tenant');
  ok('STB-01', 'binding is stable, well-formed, and resolves only to the owning tenant');

  const app = express();
  app.use(express.json());
  app.use('/api/storefront', optionalAuthSessionMiddleware, storefrontOrdersRouter);
  const server = await new Promise<import('node:http').Server>((resolve) => {
    const instance = app.listen(0, () => resolve(instance));
  });
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}`;

  async function placeOrder(body: Record<string, unknown>): Promise<{ status: number; body: any }> {
    const response = await fetch(`${baseUrl}/api/storefront/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  }

  try {
    // An anonymous order carrying the merchant's binding id lands under the MERCHANT.
    const withBinding = await placeOrder({ productId: 'taco-plate', productName: 'Taco Plate', amountMinor: 1499, currency: 'USD', storefrontId });
    assert.equal(withBinding.status, 200, 'order accepted');
    const merchantOrders = listStorefrontOrders(MERCHANT);
    const primaryOrders = listStorefrontOrders('primary');
    assert.equal(merchantOrders.length, 1, 'the merchant sees exactly its own order');
    assert.equal(merchantOrders[0].productId, 'taco-plate', 'it is the placed order');
    assert.equal(primaryOrders.length, 0, 'the primary tenant NEVER receives the merchant order');
    ok('STB-02', 'an anonymous bound order lands under the merchant, never primary');

    // An order with no binding id falls back to the local primary tenant.
    const noBinding = await placeOrder({ productId: 'primary-widget', productName: 'Widget', amountMinor: 999, currency: 'USD' });
    assert.equal(noBinding.status, 200, 'order accepted');
    assert.equal(listStorefrontOrders('primary').length, 1, 'a binding-less order falls back to primary');
    assert.equal(listStorefrontOrders(MERCHANT).length, 1, 'the merchant is unaffected by the primary order');
    ok('STB-03', 'a binding-less anonymous order falls back to the local primary tenant');

    // A forged/unknown binding id is a safe no-op fallback (never an error, never a leak).
    const forged = await placeOrder({ productId: 'ghost', productName: 'Ghost', amountMinor: 500, currency: 'USD', storefrontId: 'sf_' + 'f'.repeat(32) });
    assert.equal(forged.status, 200, 'unknown id is not an error');
    assert.equal(listStorefrontOrders('primary').length, 2, 'an unknown id falls back to primary, not the merchant');
    assert.equal(listStorefrontOrders(MERCHANT).length, 1, 'a forged id can never attribute an order to the merchant it does not own');
    ok('STB-04', 'a forged/unknown binding id is a safe primary fallback, never a cross-tenant write');

    // A client-supplied tenantId that mismatches the resolved binding is rejected — the
    // shopper cannot override the server-owned authority with a body value.
    const forgeTenant = await placeOrder({ productId: 'x', productName: 'X', amountMinor: 500, currency: 'USD', storefrontId, tenantId: 'primary' });
    assert.equal(forgeTenant.status, 403, 'a mismatched body tenantId is denied');
    assert.equal(listStorefrontOrders(MERCHANT).length, 1, 'no extra order was written to the merchant');
    ok('STB-05', 'a client body tenantId cannot override the server-bound tenant');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const EXPECTED = 5;
  assert.equal(passed, EXPECTED, `expected ${EXPECTED} checks, got ${passed}`);
  console.log(`\nstorefront tenant-binding PASS (${passed}/${EXPECTED})\n`);
}

main().catch((error) => { console.error(error); process.exit(1); });
