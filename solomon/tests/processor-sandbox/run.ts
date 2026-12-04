#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-processor-sandbox-'); await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js'); createTenant('merchant-a', 'Merchant A'); createTenant('merchant-b', 'Merchant B');
  const sandbox = await import('../../server/src/runtime/processor-sandbox.js'); const payments = await import('../../server/src/runtime/payment-shadow-runtime.js');
  const webhookSecret = 'sandbox-provider-webhook-secret-at-least-32-bytes';
  const registered = sandbox.registerProcessorSandboxContract('merchant-a', { provider: 'testing-company', allowedEvents: ['payment.authorized', 'payment.captured', 'payment.refunded'], allowedCurrencies: ['USD'], maxAmountMinor: 100_000, webhookSecret });
  assert.equal(registered.secretReturned, false); assert.equal(registered.productionWritesEnabled, false);
  assert.throws(() => sandbox.registerProcessorSandboxContract('merchant-b', { provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'], maxAmountMinor: 100, webhookSecret: 'short' }), /SECRET_TOO_SHORT/);
  console.log('PASS PS-01 tenant/provider sandbox contract stores its webhook secret through governed storage');

  const timestamp = '2026-07-21T23:30:00.000Z'; const event = { eventId: 'sandbox-evt-1', type: 'payment.authorized', paymentToken: 'tok_sandbox_001', amountMinor: 2500, currency: 'USD', occurredAt: timestamp };
  const normalized = { ...event, provider: 'testing-company' }; const signature = payments.signPaymentShadowEvent(normalized, timestamp, webhookSecret);
  const receipt = sandbox.ingestProcessorSandboxEvent({ tenantId: 'merchant-a', provider: 'testing-company', event, signature, signatureTimestamp: timestamp, now: Date.parse(timestamp) });
  assert.equal(receipt.reconciled, true); assert.equal(receipt.externalActionPerformed, false);
  console.log('PASS PS-02 contract-normalized signed event enters the immutable shadow ledger');

  assert.throws(() => sandbox.ingestProcessorSandboxEvent({ tenantId: 'merchant-a', provider: 'testing-company', event: { ...event, eventId: 'bad-currency', currency: 'EUR' }, signature, signatureTimestamp: timestamp, now: Date.parse(timestamp) }), /CURRENCY_NOT_ALLOWED/);
  assert.throws(() => sandbox.ingestProcessorSandboxEvent({ tenantId: 'merchant-a', provider: 'testing-company', event: { ...event, eventId: 'over-limit', amountMinor: 100_001 }, signature, signatureTimestamp: timestamp, now: Date.parse(timestamp) }), /AMOUNT_LIMIT_EXCEEDED/);
  console.log('PASS PS-03 currency and transaction ceilings fail closed before persistence');

  assert.throws(() => sandbox.ingestProcessorSandboxEvent({ tenantId: 'merchant-a', provider: 'testing-company', event: { ...event, eventId: 'unsupported', type: 'payment.settled' }, signature, signatureTimestamp: timestamp, now: Date.parse(timestamp) }), /EVENT_NOT_ALLOWED/);
  assert.throws(() => sandbox.ingestProcessorSandboxEvent({ tenantId: 'merchant-b', provider: 'testing-company', event, signature, signatureTimestamp: timestamp, now: Date.parse(timestamp) }), /CONTRACT_REQUIRED/);
  console.log('PASS PS-04 event policy and contracts remain tenant-isolated');

  const status = sandbox.processorSandboxStatus('merchant-a'); assert.equal(status.sandboxReady, true); assert.equal(status.productionWritesEnabled, false); assert.equal(status.contracts.length, 1);
  console.log('PASS PS-05 sandbox readiness cannot be represented as production financial authority');

  const nextSecret = 'rotated-sandbox-webhook-secret-at-least-32-bytes';
  const rotated = sandbox.registerProcessorSandboxContract('merchant-a', { provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'], maxAmountMinor: 100_000, webhookSecret: nextSecret });
  assert.equal(rotated.secretRotated, true);
  const nextEvent = { ...event, eventId: 'sandbox-evt-2' };
  assert.throws(() => sandbox.ingestProcessorSandboxEvent({ tenantId: 'merchant-a', provider: 'testing-company', event: nextEvent, signature: payments.signPaymentShadowEvent({ ...nextEvent, provider: 'testing-company' }, timestamp, webhookSecret), signatureTimestamp: timestamp, now: Date.parse(timestamp) }), /SIGNATURE_INVALID/);
  const nextReceipt = sandbox.ingestProcessorSandboxEvent({ tenantId: 'merchant-a', provider: 'testing-company', event: nextEvent, signature: payments.signPaymentShadowEvent({ ...nextEvent, provider: 'testing-company' }, timestamp, nextSecret), signatureTimestamp: timestamp, now: Date.parse(timestamp) });
  assert.equal(nextReceipt.accepted, true);
  console.log('PASS PS-06 contract re-registration rotates webhook authority and rejects the old signature');
}
main().catch((error) => { console.error(error); process.exit(1); });
