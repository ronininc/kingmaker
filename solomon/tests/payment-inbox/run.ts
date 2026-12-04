#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-payment-inbox-');
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { getGovernanceStorage, initDb } = await import('../../server/src/storage/db.js');
  const sandbox = await import('../../server/src/runtime/processor-sandbox.js');
  const payments = await import('../../server/src/runtime/payment-shadow-runtime.js');
  const inbox = await import('../../server/src/runtime/payment-inbox.js');

  const base = Date.now();
  const timestamp = new Date(base).toISOString();
  const secret = 'durable-payment-inbox-secret-at-least-32-bytes';
  createTenant('inbox-a', 'Inbox A');
  const registration = sandbox.registerProcessorSandboxContract('inbox-a', {
    provider: 'testing-company',
    allowedEvents: ['payment.authorized'],
    allowedCurrencies: ['USD'],
    maxAmountMinor: 100_000,
    webhookSecret: secret,
  });

  const contractSnapshot = () => getGovernanceStorage().read('testPaymentInboxContract', (db) => db.prepare(`
    SELECT id, tenantId, provider, allowedEventsJson, allowedCurrenciesJson, maxAmountMinor, status, updatedAt
    FROM processor_sandbox_contracts WHERE id = ?`).get(registration.contractId) as inbox.PaymentInboxContractSnapshot);
  const event = (eventId: string, paymentToken: string, amountMinor = 2_500): payments.PaymentShadowEventInput => ({
    provider: 'testing-company', eventId, type: 'payment.authorized', paymentToken,
    amountMinor, currency: 'USD', occurredAt: timestamp,
  });
  const enqueue = (input: payments.PaymentShadowEventInput, now = base, options: Partial<inbox.PaymentInboxConfig> = {}) => {
    const signature = payments.signPaymentShadowEvent(input, timestamp, secret);
    return inbox.enqueueVerifiedPaymentEvent({
      tenantId: 'inbox-a', provider: input.provider, providerEventId: input.eventId,
      contractId: registration.contractId,
      contractSnapshotDigest: inbox.paymentInboxContractSnapshotDigest(contractSnapshot()),
      event: input, signature, signatureTimestamp: timestamp, secretMaterial: secret, verifiedAt: timestamp,
    }, options, now);
  };

  const firstEvent = event('durable-1', 'tok_durable_001');
  const receipt = sandbox.ingestProcessorSandboxEvent({
    tenantId: 'inbox-a', provider: firstEvent.provider, event: firstEvent,
    signature: payments.signPaymentShadowEvent(firstEvent, timestamp, secret), signatureTimestamp: timestamp, now: base,
  });
  const firstRow = inbox.getPaymentInboxRecord('inbox-a', receipt.inboxId);
  assert.equal(firstRow?.verificationStatus, 'VERIFIED');
  assert.equal(firstRow?.status, 'PROCESSED');
  assert.equal(receipt.durableBeforeProcessing, true);
  assert.equal((sandbox.processorSandboxStatus('inbox-a').inbox.states.PROCESSED), 1);
  console.log('PASS PIN-01 verified webhook is durably RECEIVED before shadow processing and reaches PROCESSED');

  const duplicate = sandbox.ingestProcessorSandboxEvent({
    tenantId: 'inbox-a', provider: firstEvent.provider, event: firstEvent,
    signature: payments.signPaymentShadowEvent(firstEvent, timestamp, secret), signatureTimestamp: timestamp, now: base,
  });
  assert.equal(duplicate.duplicate, true);
  assert.equal(inbox.paymentInboxMetrics('inbox-a').states.PROCESSED, 1);
  const mutated = { ...firstEvent, amountMinor: firstEvent.amountMinor + 1 };
  assert.throws(() => sandbox.ingestProcessorSandboxEvent({
    tenantId: 'inbox-a', provider: mutated.provider, event: mutated,
    signature: payments.signPaymentShadowEvent(mutated, timestamp, secret), signatureTimestamp: timestamp, now: base,
  }), /MUTATED_DUPLICATE_CONFLICT/);
  console.log('PASS PIN-02 exact duplicates are idempotent and mutated event IDs fail closed');

  const rawCredentialEvent = { ...event('raw-card', 'tok_durable_raw'), metadata: { cardNumber: '4111111111111111', cvv: '123' } };
  assert.throws(() => sandbox.ingestProcessorSandboxEvent({
    tenantId: 'inbox-a', provider: rawCredentialEvent.provider, event: rawCredentialEvent,
    signature: payments.signPaymentShadowEvent(rawCredentialEvent, timestamp, secret), signatureTimestamp: timestamp, now: base,
  }), /PAYMENT_ACCOUNT_DATA_BLOCKED/);
  const rawRow = getGovernanceStorage().read('testNoRawInboxRow', (db) => db.prepare(`SELECT id FROM payment_event_inbox
    WHERE tenantId = ? AND providerEventId = ?`).get('inbox-a', 'raw-card'));
  const inboxColumns = getGovernanceStorage().read('testInboxColumns', (db) => db.prepare('PRAGMA table_info(payment_event_inbox)').all() as Array<{ name: string }>);
  assert.equal(rawRow, undefined);
  assert.equal(inboxColumns.some((column) => column.name === 'signature'), false);
  const storedFirst = getGovernanceStorage().read('testNoRawSignature', (db) => db.prepare(`SELECT eventJson, signatureDigest
    FROM payment_event_inbox WHERE id = ?`).get(receipt.inboxId) as { eventJson: string; signatureDigest: string });
  assert.equal(storedFirst.eventJson.includes(payments.signPaymentShadowEvent(firstEvent, timestamp, secret)), false);
  assert.match(storedFirst.signatureDigest, /^[a-f0-9]{64}$/);
  const forgedEvent = event('forged-verified', 'tok_durable_forged');
  assert.throws(() => inbox.enqueueVerifiedPaymentEvent({
    tenantId: 'inbox-a', provider: forgedEvent.provider, providerEventId: forgedEvent.eventId,
    contractId: registration.contractId,
    contractSnapshotDigest: inbox.paymentInboxContractSnapshotDigest(contractSnapshot()),
    event: forgedEvent, signature: '00'.repeat(32), signatureTimestamp: timestamp,
    secretMaterial: secret, verifiedAt: timestamp,
  }, {}, base), /SIGNATURE_INVALID/);
  assert.throws(() => getGovernanceStorage().read('testImmutableVerificationProof', (db) => db.prepare(`
    UPDATE payment_event_inbox SET verificationDigest = ? WHERE id = ?`).run('b'.repeat(64), receipt.inboxId)), /VERIFIED_IDENTITY_IMMUTABLE/);
  assert.equal('ingestVerifiedPaymentShadowEvent' in payments, false);
  console.log('PASS PIN-03 token-only validation and signature verification precede INSERT; rows retain an immutable proof digest, never the raw HMAC');

  const beforeRotationDigest = inbox.paymentInboxContractSnapshotDigest(contractSnapshot());
  const rotatedSecret = 'rotated-durable-payment-inbox-secret-32-bytes';
  sandbox.registerProcessorSandboxContract('inbox-a', {
    provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'],
    maxAmountMinor: 99_999, webhookSecret: rotatedSecret,
  });
  const afterRotationDigest = inbox.paymentInboxContractSnapshotDigest(contractSnapshot());
  assert.notEqual(afterRotationDigest, beforeRotationDigest);
  const rotatedDuplicate = sandbox.ingestProcessorSandboxEvent({
    tenantId: 'inbox-a', provider: firstEvent.provider, event: firstEvent,
    signature: payments.signPaymentShadowEvent(firstEvent, timestamp, rotatedSecret), signatureTimestamp: timestamp, now: base,
  });
  assert.equal(rotatedDuplicate.duplicate, true);
  assert.equal(rotatedDuplicate.inboxId, receipt.inboxId);
  console.log('PASS PIN-04 exact-payload provider retries remain idempotent across secret/policy rotation');

  const retryEvent = event('durable-retry', 'tok_durable_retry');
  const retryQueued = enqueue(retryEvent, base, { maxAttempts: 2, baseBackoffMs: 100, maxBackoffMs: 100 });
  let outcome = inbox.processPaymentInboxBatch({
    tenantId: 'inbox-a', workerId: 'retry-worker', now: base, options: { maxAttempts: 2, baseBackoffMs: 100, maxBackoffMs: 100 },
    handler: () => { throw new Error('SIMULATED_PROCESSOR_OUTAGE'); },
  });
  assert.equal(outcome.failed.find((item) => item.id === retryQueued.record.id)?.status, 'RETRY');
  assert.equal(inbox.leasePaymentInboxEvent({ inboxId: retryQueued.record.id, tenantId: 'inbox-a', workerId: 'early', now: base + 99, options: { maxAttempts: 2 } }), null);
  outcome = inbox.processPaymentInboxBatch({
    tenantId: 'inbox-a', workerId: 'retry-worker', now: base + 100,
    options: { maxAttempts: 2, baseBackoffMs: 100, maxBackoffMs: 100 },
    handler: () => { throw new Error('SIMULATED_PROCESSOR_OUTAGE'); },
  });
  assert.equal(outcome.failed.find((item) => item.id === retryQueued.record.id)?.status, 'DLQ');
  inbox.redrivePaymentInboxEvent({ tenantId: 'inbox-a', inboxId: retryQueued.record.id, now: base + 200 });
  const redriven = inbox.processPaymentInboxBatch({
    tenantId: 'inbox-a', workerId: 'recovery-worker', now: base + 200,
    options: { maxAttempts: 2 }, handler: () => ({ recovered: true }),
  });
  assert.equal(redriven.processed.some((item) => item.record.id === retryQueued.record.id), true);
  const retryMetrics = inbox.paymentInboxMetrics('inbox-a', base + 200);
  assert.equal(retryMetrics.failures >= 2, true);
  assert.equal(retryMetrics.redrives, 1);
  console.log('PASS PIN-05 bounded exponential retry reaches DLQ and an explicit tenant-scoped redrive recovers it');

  const leaseEvent = enqueue(event('durable-lease', 'tok_durable_lease'), base + 300);
  const leased = inbox.leasePaymentInboxEvent({
    inboxId: leaseEvent.record.id, tenantId: 'inbox-a', workerId: 'crashed-worker', now: base + 300,
    options: { leaseMs: 50, maxAttempts: 3 },
  });
  assert.equal(leased?.status, 'LEASED');
  initDb();
  const reclaimed = inbox.leasePaymentInboxEvent({
    inboxId: leaseEvent.record.id, tenantId: 'inbox-a', workerId: 'restart-worker', now: base + 351,
    options: { leaseMs: 50, maxAttempts: 3 },
  });
  assert.equal(reclaimed?.reclaimCount, 1);
  assert.equal(reclaimed?.attempts, 2);
  inbox.completePaymentInboxEvent({ inboxId: leaseEvent.record.id, workerId: 'restart-worker', receipt: { recoveredAfterRestart: true }, now: base + 351 });
  assert.equal(inbox.getPaymentInboxRecord('inbox-a', leaseEvent.record.id)?.status, 'PROCESSED');
  console.log('PASS PIN-06 expired leases are reclaimed after database restart without losing the verified event');

  createTenant('capacity-b', 'Capacity B'); createTenant('capacity-c', 'Capacity C');
  const registerCapacity = (tenantId: string) => sandbox.registerProcessorSandboxContract(tenantId, {
    provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'], maxAmountMinor: 100_000,
    webhookSecret: `${tenantId}-durable-payment-inbox-secret-material-32`,
  });
  const capacityRegistrationB = registerCapacity('capacity-b');
  const capacityRegistrationC = registerCapacity('capacity-c');
  const enqueueFor = (tenantId: string, contractId: string, id: string, tenantSecret: string, options: Partial<inbox.PaymentInboxConfig>) => {
    const stored = getGovernanceStorage().read('testCapacityContract', (db) => db.prepare(`SELECT id, tenantId, provider,
      allowedEventsJson, allowedCurrenciesJson, maxAmountMinor, status, updatedAt FROM processor_sandbox_contracts WHERE id = ?`).get(contractId) as inbox.PaymentInboxContractSnapshot);
    const input = event(id, `tok_${id.replace(/[^A-Za-z0-9]/g, '_')}_000001`);
    const signature = payments.signPaymentShadowEvent(input, timestamp, tenantSecret);
    return inbox.enqueueVerifiedPaymentEvent({ tenantId, provider: input.provider, providerEventId: input.eventId, contractId,
      contractSnapshotDigest: inbox.paymentInboxContractSnapshotDigest(stored), event: input,
      signature, signatureTimestamp: timestamp, secretMaterial: tenantSecret, verifiedAt: timestamp }, options, base + 500);
  };
  const capacitySecretB = 'capacity-b-durable-payment-inbox-secret-material-32';
  const capacitySecretC = 'capacity-c-durable-payment-inbox-secret-material-32';
  enqueueFor('capacity-b', capacityRegistrationB.contractId, 'capacity-b-1', capacitySecretB, { tenantCapacity: 1, globalCapacity: 100 });
  assert.throws(() => enqueueFor('capacity-b', capacityRegistrationB.contractId, 'capacity-b-2', capacitySecretB, { tenantCapacity: 1, globalCapacity: 100 }), (error) => error instanceof inbox.PaymentInboxOverloadError && error.scope === 'TENANT');
  assert.throws(() => enqueueFor('capacity-c', capacityRegistrationC.contractId, 'capacity-c-1', capacitySecretC, { tenantCapacity: 1, globalCapacity: 1 }), (error) => error instanceof inbox.PaymentInboxOverloadError && error.scope === 'GLOBAL');
  console.log('PASS PIN-07 typed tenant/global overload errors bound active queue depth before accepting more work');

  console.log(JSON.stringify({ passed: 7, inbox: inbox.paymentInboxMetrics('inbox-a'), productionWritesEnabled: false }));
}

main().catch((error) => { console.error(error); process.exit(1); });
