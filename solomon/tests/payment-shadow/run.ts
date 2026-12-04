#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-payment-shadow-');
  process.env.PAYMENT_SHADOW_WEBHOOK_SECRET = 'test-only-payment-shadow-secret-32-bytes-minimum';
  await bootstrapMetaGovernanceStorage();
  const { ingestPaymentShadowEvent, paymentShadowStatus, signPaymentShadowEvent } = await import('../../server/src/runtime/payment-shadow-runtime.js');
  const timestamp = '2026-07-21T22:00:00.000Z'; const now = Date.parse(timestamp);
  const event = { provider: 'testing-company', eventId: 'evt-1', type: 'payment.authorized', paymentToken: 'tok_payment_001', amountMinor: 12500, currency: 'USD', occurredAt: timestamp };
  const signature = signPaymentShadowEvent(event, timestamp);
  const first = ingestPaymentShadowEvent({ tenantId: 'primary', input: event, signature, signatureTimestamp: timestamp, now });
  assert.equal(first.state, 'AUTHORIZED'); assert.equal(first.externalActionPerformed, false); assert.equal(first.reconciled, true);
  console.log('PASS PAY-01 signed token-only authorization is accepted as read-only shadow evidence');

  const duplicate = ingestPaymentShadowEvent({ tenantId: 'primary', input: event, signature, signatureTimestamp: timestamp, now });
  assert.equal(duplicate.duplicate, true); assert.equal(duplicate.eventHash, first.eventHash);
  console.log('PASS PAY-02 duplicate provider event is idempotent');

  const mutatedDuplicate = { ...event, amountMinor: 999 };
  assert.throws(
    () => ingestPaymentShadowEvent({ tenantId: 'primary', input: mutatedDuplicate, signature: signPaymentShadowEvent(mutatedDuplicate, timestamp), signatureTimestamp: timestamp, now }),
    /EVENT_ID_CONFLICT/,
  );
  assert.equal((paymentShadowStatus('primary').eventCount as number), 1);
  console.log('PASS PAY-03 a reused provider event ID with a different signed payload fails closed');

  assert.throws(() => ingestPaymentShadowEvent({ tenantId: 'primary', input: { ...event, eventId: 'evt-bad' }, signature: '00'.repeat(32), signatureTimestamp: timestamp, now }), /SIGNATURE_INVALID/);
  console.log('PASS PAY-04 invalid signatures fail closed');

  const rawCard = { ...event, eventId: 'evt-card', paymentToken: 'tok_payment_002', metadata: { cardNumber: '4242424242424242' } };
  assert.throws(() => ingestPaymentShadowEvent({ tenantId: 'primary', input: rawCard, signature: signPaymentShadowEvent(rawCard, timestamp), signatureTimestamp: timestamp, now }), /PAYMENT_ACCOUNT_DATA_BLOCKED/);
  console.log('PASS PAY-05 raw card data is rejected before persistence');

  const capture = { ...event, eventId: 'evt-2', type: 'payment.captured', occurredAt: '2026-07-21T22:00:01.000Z' };
  const captureReceipt = ingestPaymentShadowEvent({ tenantId: 'primary', input: capture, signature: signPaymentShadowEvent(capture, timestamp), signatureTimestamp: timestamp, now });
  assert.equal(captureReceipt.state, 'CAPTURED'); assert.equal(captureReceipt.reconciled, true);
  const refund = { ...event, eventId: 'evt-3', type: 'payment.refunded', amountMinor: 13000, occurredAt: '2026-07-21T22:00:02.000Z' };
  const refundReceipt = ingestPaymentShadowEvent({ tenantId: 'primary', input: refund, signature: signPaymentShadowEvent(refund, timestamp), signatureTimestamp: timestamp, now });
  assert.equal(refundReceipt.reconciled, false); assert.ok(refundReceipt.anomalies.includes('REFUND_EXCEEDS_CAPTURE'));
  const refundDuplicate = ingestPaymentShadowEvent({ tenantId: 'primary', input: refund, signature: signPaymentShadowEvent(refund, timestamp), signatureTimestamp: timestamp, now });
  assert.equal(refundDuplicate.reconciled, false); assert.deepEqual(refundDuplicate.anomalies, refundReceipt.anomalies);
  console.log('PASS PAY-06 impossible financial transition is retained as evidence and flagged for reconciliation');

  const outOfOrderLater = { ...event, eventId: 'evt-ooo-later', paymentToken: 'tok_out_of_order_001', occurredAt: '2026-07-21T22:00:10.000Z' };
  const outOfOrderEarlier = { ...event, eventId: 'evt-ooo-earlier', paymentToken: 'tok_out_of_order_001', type: 'payment.pending', occurredAt: '2026-07-21T22:00:05.000Z' };
  const laterReceipt = ingestPaymentShadowEvent({ tenantId: 'out-of-order-tenant', input: outOfOrderLater, signature: signPaymentShadowEvent(outOfOrderLater, timestamp), signatureTimestamp: timestamp, now });
  const earlierReceipt = ingestPaymentShadowEvent({ tenantId: 'out-of-order-tenant', input: outOfOrderEarlier, signature: signPaymentShadowEvent(outOfOrderEarlier, timestamp), signatureTimestamp: timestamp, now });
  const outOfOrderStatus = paymentShadowStatus('out-of-order-tenant');
  assert.equal(laterReceipt.reconciled, true); assert.equal(earlierReceipt.reconciled, true);
  assert.equal(outOfOrderStatus.eventCount, 2); assert.equal(outOfOrderStatus.brokenChains, 0); assert.equal(outOfOrderStatus.chainValid, true);
  assert.deepEqual(outOfOrderStatus.states, { AUTHORIZED: 1 });
  console.log('PASS PAY-07 out-of-order delivery preserves arrival-order integrity and chronological payment state');

  const otherTenant = { ...event, eventId: 'evt-other', paymentToken: 'tok_payment_003' };
  ingestPaymentShadowEvent({ tenantId: 'tenant-b', input: otherTenant, signature: signPaymentShadowEvent(otherTenant, timestamp), signatureTimestamp: timestamp, now });
  assert.equal((paymentShadowStatus('primary').eventCount as number), 3); assert.equal((paymentShadowStatus('primary').reconciliationRequired as number), 1); assert.equal((paymentShadowStatus('tenant-b').eventCount as number), 1);
  console.log('PASS PAY-08 financial events and status remain tenant-isolated');

  for (let index = 0; index < 250; index += 1) {
    const loadEvent = { ...event, eventId: `load-${index}`, paymentToken: `tok_load_${String(index).padStart(6, '0')}`, amountMinor: index + 1 };
    ingestPaymentShadowEvent({ tenantId: 'load-tenant', input: loadEvent, signature: signPaymentShadowEvent(loadEvent, timestamp), signatureTimestamp: timestamp, now });
  }
  const load = paymentShadowStatus('load-tenant');
  assert.equal(load.eventCount, 250); assert.equal(load.paymentCount, 250); assert.equal(load.chainValid, true); assert.equal(load.externalWritesEnabled, false); assert.equal(load.shadowIngestionReady, true); assert.equal(load.operationalLoadReady, false); assert.equal(load.productionFinancialWritesReady, false);
  console.log('PASS PAY-09 bounded operational load preserves all events and hash chains without enabling writes');
}

main().catch((error) => { console.error(error); process.exit(1); });
