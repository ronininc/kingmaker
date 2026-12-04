#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { buildHostedCheckoutUrl } from '../../server/src/mobile-backend/adapters/hosted-checkout-adapter.js';

const BASE = 'https://pay.example/checkout';

function main(): void {
  let passed = 0;

  // SSC-01: inert until configured — no base means fail-closed, never a fabricated link.
  delete process.env.HOSTED_CHECKOUT_BASE;
  const unconfigured = buildHostedCheckoutUrl({ amountMinor: 1999, currency: 'USD', orderRef: 'ord_abc123' });
  assert.equal(unconfigured.ok, false);
  if (!unconfigured.ok) assert.equal(unconfigured.error, 'HOSTED_CHECKOUT_BASE_NOT_CONFIGURED');
  console.log('SSC-01 fail-closed until hosted-checkout base is configured');
  passed += 1;

  // SSC-02: a well-formed link carries amount, currency, order ref, and NO card data.
  const ok = buildHostedCheckoutUrl({ amountMinor: 1999, currency: 'usd', orderRef: 'ord_abc123', base: BASE });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    const u = new URL(ok.url);
    assert.equal(u.protocol, 'https:');
    assert.equal(u.searchParams.get('amount'), '1999');
    assert.equal(u.searchParams.get('currency'), 'USD');
    assert.equal(u.searchParams.get('order_ref'), 'ord_abc123');
    assert.equal(ok.carriesCardData, false);
    assert.equal(ok.signed, false);
  }
  console.log('SSC-02 well-formed https link carries amount/currency/order_ref, no card data');
  passed += 1;

  // SSC-03: with a signing secret the link is HMAC-signed (tamper-evident).
  const signed = buildHostedCheckoutUrl({ amountMinor: 500, currency: 'USD', orderRef: 'ord_x', base: BASE, signingSecret: 's3cret-signing-key' });
  assert.equal(signed.ok, true);
  if (signed.ok) {
    assert.equal(signed.signed, true);
    assert.ok(new URL(signed.url).searchParams.get('sig'));
  }
  console.log('SSC-03 signing secret produces an HMAC-signed link');
  passed += 1;

  // SSC-04: only https gateways are accepted.
  const insecure = buildHostedCheckoutUrl({ amountMinor: 100, currency: 'USD', orderRef: 'ord_y', base: 'http://pay.example/checkout' });
  assert.equal(insecure.ok, false);
  if (!insecure.ok) assert.equal(insecure.error, 'CHECKOUT_BASE_MUST_BE_HTTPS');
  console.log('SSC-04 non-https gateway base is rejected');
  passed += 1;

  // SSC-05: amount must be a positive integer within the sanity ceiling.
  for (const amt of [0, -100, 1.5, 100_000_000]) {
    const bad = buildHostedCheckoutUrl({ amountMinor: amt, currency: 'USD', orderRef: 'ord_z', base: BASE });
    assert.equal(bad.ok, false, `amount ${amt} must be rejected`);
    if (!bad.ok) assert.equal(bad.error, 'INVALID_AMOUNT_MINOR');
  }
  console.log('SSC-05 zero / negative / fractional / over-ceiling amounts are rejected');
  passed += 1;

  // SSC-06: currency and order-ref are validated.
  assert.equal(buildHostedCheckoutUrl({ amountMinor: 100, currency: 'US', orderRef: 'ord_a', base: BASE }).ok, false);
  assert.equal(buildHostedCheckoutUrl({ amountMinor: 100, currency: 'USD', orderRef: 'bad ref!', base: BASE }).ok, false);
  console.log('SSC-06 malformed currency and unsafe order-ref are rejected');
  passed += 1;

  // SSC-07: PCI defense-in-depth — a Luhn-valid card number can never ride the link.
  const panRef = buildHostedCheckoutUrl({ amountMinor: 100, currency: 'USD', orderRef: '4111111111111111', base: BASE });
  assert.equal(panRef.ok, false);
  if (!panRef.ok) assert.equal(panRef.error, 'CARD_DATA_REJECTED');
  const panDesc = buildHostedCheckoutUrl({ amountMinor: 100, currency: 'USD', orderRef: 'ord_ok', description: 'pay 4111 1111 1111 1111 now', base: BASE });
  assert.equal(panDesc.ok, false);
  if (!panDesc.ok) assert.equal(panDesc.error, 'CARD_DATA_REJECTED');
  console.log('SSC-07 Luhn-valid card data in ref or description is rejected (PCI defense-in-depth)');
  passed += 1;

  // SSC-08: a base that already carries a query/hash is rejected (link stays canonical).
  const dirtyBase = buildHostedCheckoutUrl({ amountMinor: 100, currency: 'USD', orderRef: 'ord_b', base: 'https://pay.example/checkout?evil=1' });
  assert.equal(dirtyBase.ok, false);
  console.log('SSC-08 checkout base with a pre-existing query/hash is rejected');
  passed += 1;

  console.log(`hosted checkout link PASS (${passed}/8)`);
}

main();
