#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import {
  verifyStripeWebhook,
  parseStripeSignatureHeader,
  interpretEvent,
  isDuplicateEvent,
  rememberEvent,
  resetSeenEvents,
  DEFAULT_TOLERANCE_SECONDS,
} from '../../server/src/runtime/stripe-webhook.js';

const SECRET = 'whsec_test_secret_value';
const NOW = 1_800_000_000;

function paidEvent(over: Record<string, unknown> = {}) {
  return JSON.stringify({
    id: 'evt_1', type: 'checkout.session.completed', livemode: false,
    data: { object: { client_reference_id: 'ord_abc', amount_total: 9900, currency: 'usd', payment_status: 'paid', ...over } },
  });
}

function sign(body: string, secret = SECRET, ts = NOW): string {
  const sig = createHmac('sha256', secret).update(`${ts}.${body}`, 'utf8').digest('hex');
  return `t=${ts},v1=${sig}`;
}

function main(): void {
  let passed = 0;

  // SW-01: a genuine, correctly-signed event verifies.
  const body = paidEvent();
  const good = verifyStripeWebhook({ rawBody: body, signatureHeader: sign(body), secret: SECRET, nowSeconds: NOW });
  assert.equal(good.ok, true);
  if (good.ok) assert.equal(good.event.id, 'evt_1');
  console.log('PASS SW-01 a genuine correctly-signed event verifies');
  passed += 1;

  // SW-02: FORGERY — an attacker without the secret cannot mint a payment.
  const forged = verifyStripeWebhook({ rawBody: body, signatureHeader: sign(body, 'whsec_attacker_guess'), secret: SECRET, nowSeconds: NOW });
  assert.equal(forged.ok, false);
  if (!forged.ok) assert.equal(forged.code, 'BAD_SIGNATURE');
  console.log('PASS SW-02 an event signed with the wrong secret is rejected — payment cannot be forged');
  passed += 1;

  // SW-03: TAMPERING — a valid signature does not travel to a modified body.
  // Raising the amount, or repointing at another order, must both fail.
  const header = sign(body);
  for (const [label, tampered] of [
    ['amount raised', body.replace('9900', '99900')],
    ['order repointed', body.replace('ord_abc', 'ord_victim')],
    ['status flipped', paidEvent({ payment_status: 'paid', amount_total: 1 })],
  ] as const) {
    const res = verifyStripeWebhook({ rawBody: tampered, signatureHeader: header, secret: SECRET, nowSeconds: NOW });
    assert.equal(res.ok, false, `${label} must be rejected`);
  }
  console.log('PASS SW-03 tampering with amount, order ref or payload invalidates the signature');
  passed += 1;

  // SW-04: REPLAY — a genuinely signed but OLD event is refused.
  const old = verifyStripeWebhook({ rawBody: body, signatureHeader: sign(body, SECRET, NOW - DEFAULT_TOLERANCE_SECONDS - 60), secret: SECRET, nowSeconds: NOW });
  assert.equal(old.ok, false);
  if (!old.ok) assert.equal(old.code, 'STALE_TIMESTAMP');
  // A future-dated event is equally suspect.
  const future = verifyStripeWebhook({ rawBody: body, signatureHeader: sign(body, SECRET, NOW + DEFAULT_TOLERANCE_SECONDS + 60), secret: SECRET, nowSeconds: NOW });
  assert.equal(future.ok, false);
  console.log('PASS SW-04 a correctly-signed but stale or future-dated event is rejected as a replay');
  passed += 1;

  // SW-05: NO SECRET => nothing is ever accepted as payment.
  const noSecret = verifyStripeWebhook({ rawBody: body, signatureHeader: header, secret: '', nowSeconds: NOW });
  assert.equal(noSecret.ok, false);
  if (!noSecret.ok) {
    assert.equal(noSecret.code, 'NO_SECRET');
    assert.match(noSecret.reason, /every event is rejected/i);
  }
  console.log('PASS SW-05 with no webhook secret configured, every event is rejected');
  passed += 1;

  // SW-06: malformed headers are refused rather than parsed loosely.
  for (const bad of ['', 'garbage', 't=only', 'v1=only', 't=abc,v1=def']) {
    const res = verifyStripeWebhook({ rawBody: body, signatureHeader: bad, secret: SECRET, nowSeconds: NOW });
    assert.equal(res.ok, false, `header "${bad}" must be rejected`);
  }
  assert.equal(parseStripeSignatureHeader('t=1,v1=a,v1=b')?.signatures.length, 2, 'rotation sends two v1 values');
  console.log('PASS SW-06 malformed signature headers are refused; key rotation (two v1 values) is supported');
  passed += 1;

  // SW-07: THE TRAP — a "completed" session that was NOT paid must not mark the
  // order paid. Session completion and payment are different facts.
  const unpaidBody = paidEvent({ payment_status: 'unpaid' });
  const unpaid = verifyStripeWebhook({ rawBody: unpaidBody, signatureHeader: sign(unpaidBody), secret: SECRET, nowSeconds: NOW });
  assert.equal(unpaid.ok, true, 'the event itself is genuine');
  if (unpaid.ok) {
    const outcome = interpretEvent(unpaid.event);
    assert.equal(outcome.kind, 'IGNORED', 'completed-but-unpaid must NOT mark the order paid');
    assert.match(outcome.reason, /not paid/i);
  }
  console.log('PASS SW-07 a completed-but-unpaid session does not mark the order paid');
  passed += 1;

  // SW-08: a real paid event yields the order ref, amount and test flag.
  const outcome = interpretEvent(JSON.parse(body));
  assert.equal(outcome.kind, 'PAID');
  assert.equal(outcome.orderRef, 'ord_abc');
  assert.equal(outcome.amountMinor, 9900);
  assert.equal(outcome.currency, 'USD');
  assert.equal(outcome.isTestPayment, true, 'livemode:false is a TEST payment, never revenue');
  console.log('PASS SW-08 a paid event yields order ref, amount, currency and the test-payment flag');
  passed += 1;

  // SW-09: missing livemode is treated as TEST — assuming real revenue on absent
  // data is the dangerous direction.
  const noLivemode = interpretEvent(JSON.parse(JSON.stringify({ id: 'e', type: 'checkout.session.completed', data: { object: { payment_status: 'paid', client_reference_id: 'o' } } })));
  assert.equal(noLivemode.isTestPayment, true);
  console.log('PASS SW-09 an event without livemode is treated as TEST, never assumed to be real revenue');
  passed += 1;

  // SW-10: failed and expired checkouts are reported as failures, not ignored.
  for (const type of ['checkout.session.async_payment_failed', 'checkout.session.expired']) {
    const res = interpretEvent({ id: 'e', type, data: { object: { client_reference_id: 'ord_x' } } } as never);
    assert.equal(res.kind, 'FAILED', type);
  }
  console.log('PASS SW-10 failed and expired checkouts are surfaced as failures');
  passed += 1;

  // SW-11: IDEMPOTENCY — Stripe retries, so the same event must apply once.
  resetSeenEvents();
  assert.equal(isDuplicateEvent('evt_1'), false);
  rememberEvent('evt_1');
  assert.equal(isDuplicateEvent('evt_1'), true, 'a retried event must be recognised as a duplicate');
  assert.equal(isDuplicateEvent('evt_2'), false);
  console.log('PASS SW-11 retried events are detected as duplicates so one payment applies once');
  passed += 1;

  console.log(`stripe webhook PASS (${passed}/11)`);
}

main();
