#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-merchant-twin-');
  process.env.PAYMENT_SHADOW_WEBHOOK_SECRET = 'test-only-merchant-twin-secret-32-bytes-minimum';
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  createTenant('merchant-a', 'Merchant A'); createTenant('merchant-b', 'Merchant B');
  const twin = await import('../../server/src/runtime/merchant-twin.js');
  const payments = await import('../../server/src/runtime/payment-shadow-runtime.js');

  const absent = twin.buildMerchantTwin('merchant-a');
  assert.equal(absent.status, 'NOT_CONFIGURED');
  assert.equal(absent.authority.financial, 'READ_ONLY_SHADOW');
  console.log('PASS MT-01 absent merchant identity fails closed without granting authority');

  const saved = twin.saveMerchantTwin('merchant-a', { merchantName: 'Test Merchant', businessType: 'payment testing', operationalGoal: 'reconcile every transaction', decisionOwner: 'operations lead', successMetric: 'zero unexplained discrepancies' });
  assert.equal(saved.status, 'NEEDS_EVIDENCE');
  assert.equal(saved.identity?.merchantName, 'Test Merchant');
  console.log('PASS MT-02 tenant-scoped Merchant Twin identity persists with evidence required');

  const timestamp = '2026-07-21T23:00:00.000Z';
  const event = { provider: 'testing-company', eventId: 'merchant-event-1', type: 'payment.authorized', paymentToken: 'tok_merchant_001', amountMinor: 4200, currency: 'USD', occurredAt: timestamp };
  payments.ingestPaymentShadowEvent({ tenantId: 'merchant-a', input: event, signature: payments.signPaymentShadowEvent(event, timestamp), signatureTimestamp: timestamp, now: Date.parse(timestamp) });
  const ready = twin.buildMerchantTwin('merchant-a');
  assert.equal(ready.status, 'SHADOW_READY');
  assert.equal(ready.evidence.paymentEvents, 1);
  assert.equal(ready.authority.connectorWrites, false);
  assert.ok(ready.blockers.includes('PRODUCTION_FINANCIAL_WRITES_NOT_AUTHORIZED'));
  console.log('PASS MT-03 signed evidence advances the twin to shadow-ready without enabling writes');

  const other = twin.buildMerchantTwin('merchant-b');
  assert.equal(other.identity, null); assert.equal(other.evidence.paymentEvents, 0);
  console.log('PASS MT-04 Merchant Twin identity and financial evidence remain tenant-isolated');

  assert.throws(() => twin.saveMerchantTwin('merchant-b', { merchantName: '', businessType: 'retail', operationalGoal: 'grow', decisionOwner: 'owner', successMetric: 'revenue' }), /merchantName is required/);
  console.log('PASS MT-05 incomplete identities fail closed');
}

main().catch((error) => { console.error(error); process.exit(1); });
