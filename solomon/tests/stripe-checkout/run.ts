#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import {
  stripeModeFor,
  resolveStripeConfig,
  encodeCheckoutBody,
  createCheckoutSession,
} from '../../server/src/runtime/stripe-checkout-adapter.js';

const TEST_ENV = { STRIPE_SECRET_KEY: 'sk_test_abc123' } as NodeJS.ProcessEnv;
const LIVE_ENV = { STRIPE_SECRET_KEY: 'sk_live_xyz789' } as NodeJS.ProcessEnv;
const LINES = [{ name: 'Mini PC (N100)', amountMinor: 9900, quantity: 1 }];

async function main(): Promise<void> {
  let passed = 0;

  // SC-01: INERT WITHOUT A KEY — no fabricated checkout, and it explains the fix.
  const none = resolveStripeConfig({} as NodeJS.ProcessEnv);
  assert.equal(none.ok, false);
  if (!none.ok) {
    assert.equal(none.state, 'CONFIG_REQUIRED');
    assert.match(none.reason, /without any business verification/i);
  }
  const noKey = await createCheckoutSession({ lines: LINES, orderRef: 'o1', transport: async () => { throw new Error('must not be called'); }, env: {} as NodeJS.ProcessEnv });
  assert.equal(noKey.ok, false);
  if (!noKey.ok) assert.equal(noKey.state, 'CONFIG_REQUIRED');
  console.log('PASS SC-01 no key → CONFIG_REQUIRED, transport never called, guidance names the free test path');
  passed += 1;

  // SC-02: TEST vs LIVE is decided by the key itself, never assumed.
  assert.equal(stripeModeFor('sk_test_x'), 'TEST');
  assert.equal(stripeModeFor('sk_live_x'), 'LIVE');
  assert.equal(stripeModeFor('pk_test_x'), null);
  assert.equal(stripeModeFor('garbage'), null);
  const bogus = resolveStripeConfig({ STRIPE_SECRET_KEY: 'not-a-key' } as NodeJS.ProcessEnv);
  assert.equal(bogus.ok, false);
  console.log('PASS SC-02 mode is derived from the key prefix; an unrecognisable key is refused');
  passed += 1;

  // SC-03: the request body is a valid Stripe Checkout payload.
  const cfg = resolveStripeConfig(TEST_ENV);
  assert.equal(cfg.ok, true);
  if (cfg.ok) {
    const body = encodeCheckoutBody(LINES, cfg.config, 'order-77');
    const parsed = new URLSearchParams(body);
    assert.equal(parsed.get('mode'), 'payment');
    assert.equal(parsed.get('client_reference_id'), 'order-77');
    assert.equal(parsed.get('line_items[0][price_data][unit_amount]'), '9900');
    assert.equal(parsed.get('line_items[0][price_data][currency]'), 'usd');
    assert.equal(parsed.get('line_items[0][quantity]'), '1');
  }
  console.log('PASS SC-03 checkout body encodes line items, currency and the order reference');
  passed += 1;

  // SC-04: HAPPY PATH — a session returns the hosted URL, flagged as a TEST payment.
  let seenAuth = ''; let seenUrl = '';
  const ok = await createCheckoutSession({
    lines: LINES, orderRef: 'order-77', env: TEST_ENV,
    transport: async (req) => { seenAuth = req.headers.authorization; seenUrl = req.url; return { status: 200, body: { id: 'cs_test_1', url: 'https://checkout.stripe.com/c/pay/cs_test_1' } }; },
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.checkoutUrl, 'https://checkout.stripe.com/c/pay/cs_test_1');
    assert.equal(ok.mode, 'TEST');
    assert.equal(ok.isTestPayment, true, 'a test payment must be labelled as such, never as revenue');
  }
  console.log('PASS SC-04 session returns the hosted URL and flags it as a TEST payment');
  passed += 1;

  // SC-05: SECRET SAFETY — the key travels in the header, never the URL.
  assert.equal(seenAuth, 'Bearer sk_test_abc123');
  assert.ok(!seenUrl.includes('sk_test_'), 'the secret key must never appear in the URL');
  console.log('PASS SC-05 the secret key rides in the Authorization header and never in the URL');
  passed += 1;

  // SC-06: a LIVE key is reported as LIVE — real money is never mislabelled as test.
  const live = await createCheckoutSession({
    lines: LINES, orderRef: 'o2', env: LIVE_ENV,
    transport: async () => ({ status: 200, body: { id: 'cs_live_1', url: 'https://checkout.stripe.com/c/pay/cs_live_1' } }),
  });
  assert.equal(live.ok, true);
  if (live.ok) {
    assert.equal(live.mode, 'LIVE');
    assert.equal(live.isTestPayment, false);
  }
  console.log('PASS SC-06 a live key is reported LIVE — real money is never mislabelled as a test');
  passed += 1;

  // SC-07: invalid orders are refused before any provider call.
  for (const [label, lines] of [
    ['empty order', []],
    ['no name', [{ name: '', amountMinor: 100, quantity: 1 }]],
    ['zero amount', [{ name: 'x', amountMinor: 0, quantity: 1 }]],
    ['negative amount', [{ name: 'x', amountMinor: -500, quantity: 1 }]],
    ['fractional amount', [{ name: 'x', amountMinor: 10.5, quantity: 1 }]],
    ['zero quantity', [{ name: 'x', amountMinor: 100, quantity: 0 }]],
  ] as const) {
    const res = await createCheckoutSession({ lines: lines as never, orderRef: 'o', env: TEST_ENV, transport: async () => { throw new Error(`transport called for ${label}`); } });
    assert.equal(res.ok, false, `${label} must be refused`);
    if (!res.ok) assert.equal(res.state, 'INVALID_ORDER', label);
  }
  console.log('PASS SC-07 malformed orders are refused locally, before any provider call');
  passed += 1;

  // SC-08: provider and transport failures fail closed with a real reason.
  const declined = await createCheckoutSession({
    lines: LINES, orderRef: 'o', env: TEST_ENV,
    transport: async () => ({ status: 400, body: { error: { message: 'Invalid API Key provided' } } }),
  });
  assert.equal(declined.ok, false);
  if (!declined.ok) {
    assert.equal(declined.state, 'PROVIDER_ERROR');
    assert.match(declined.reason, /Invalid API Key/);
  }
  const threw = await createCheckoutSession({ lines: LINES, orderRef: 'o', env: TEST_ENV, transport: async () => { throw new Error('network down'); } });
  assert.equal(threw.ok, false);
  if (!threw.ok) assert.equal(threw.state, 'TRANSPORT_FAILED');
  const noUrl = await createCheckoutSession({ lines: LINES, orderRef: 'o', env: TEST_ENV, transport: async () => ({ status: 200, body: { id: 'cs_1' } }) });
  assert.equal(noUrl.ok, false, 'a session without a URL is not a usable checkout');
  console.log('PASS SC-08 provider error, transport failure and a URL-less session each fail closed');
  passed += 1;

  console.log(`stripe checkout PASS (${passed}/8)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.message : 'stripe checkout failed'); process.exit(1); });
