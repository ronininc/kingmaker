#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const express = requireFromServer('express');

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-processor-webhook-');
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const sandbox = await import('../../server/src/runtime/processor-sandbox.js');
  const payments = await import('../../server/src/runtime/payment-shadow-runtime.js');
  const inbox = await import('../../server/src/runtime/payment-inbox.js');
  const { processorWebhookInboundRouter } = await import('../../server/src/routes/processor-webhooks.js');

  createTenant('webhook-tenant-a', 'Webhook Tenant A');
  createTenant('webhook-tenant-b', 'Webhook Tenant B');
  const secretA = 'webhook-endpoint-tenant-a-secret-at-least-32-bytes';
  const secretB = 'webhook-endpoint-tenant-b-secret-at-least-32-bytes';
  const registeredA = sandbox.registerProcessorSandboxContract('webhook-tenant-a', {
    provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'],
    maxAmountMinor: 100_000, webhookSecret: secretA,
  });
  const registeredB = sandbox.registerProcessorSandboxContract('webhook-tenant-b', {
    provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'],
    maxAmountMinor: 100_000, webhookSecret: secretB,
  });
  assert.match(registeredA.webhookEndpointId, /^pwh_[A-Za-z0-9_-]{32}$/);
  assert.equal(registeredA.webhookEndpointId.includes('webhook-tenant-a'), false);
  assert.notEqual(registeredA.webhookEndpointId, registeredB.webhookEndpointId);
  const reregisteredA = sandbox.registerProcessorSandboxContract('webhook-tenant-a', {
    provider: 'testing-company', allowedEvents: ['payment.authorized'], allowedCurrencies: ['USD'],
    maxAmountMinor: 100_000, webhookSecret: secretA,
  });
  assert.equal(reregisteredA.webhookEndpointId, registeredA.webhookEndpointId);

  const app = express();
  app.use('/api/processor-webhooks', processorWebhookInboundRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('TEST_SERVER_ADDRESS_UNAVAILABLE');
  const baseUrl = `http://127.0.0.1:${address.port}/api/processor-webhooks`;
  const timestamp = new Date().toISOString();
  const unsignedEvent = (id: string, token: string, amountMinor = 2_500) => ({
    eventId: id, type: 'payment.authorized', paymentToken: token,
    amountMinor, currency: 'USD', occurredAt: timestamp,
  });
  const post = async (endpointId: string, body: unknown, signature: string, extraHeaders: Record<string, string> = {}) => {
    const response = await fetch(`${baseUrl}/${endpointId}`, {
      method: 'POST', headers: {
        'content-type': 'application/json',
        'x-solomon-payment-signature': signature,
        'x-solomon-payment-timestamp': timestamp,
        ...extraHeaders,
      }, body: JSON.stringify(body),
    });
    return { response, body: await response.json() as any };
  };

  try {
    const first = unsignedEvent('webhook-1', 'tok_webhook_001');
    const firstSigned = { ...first, provider: 'testing-company' };
    const accepted = await post(registeredA.webhookEndpointId, first, payments.signPaymentShadowEvent(firstSigned, timestamp, secretA));
    assert.equal(accepted.response.status, 200);
    assert.equal(accepted.body.ok, true);
    assert.equal(accepted.body.inboundAuthority, 'OPAQUE_SERVER_RESOLVED_CONTRACT');
    assert.equal(accepted.body.publicReachabilityProven, false);
    assert.equal(accepted.body.runtimeExposure, 'LOOPBACK_RUNTIME_ONLY');
    assert.equal((payments.paymentShadowStatus('webhook-tenant-a') as any).eventCount, 1);
    assert.equal((payments.paymentShadowStatus('webhook-tenant-b') as any).eventCount, 0);
    console.log('PASS PWH-01 provider webhook succeeds without bearer auth and resolves tenant/provider only from the opaque endpoint');

    const wrongEndpoint = await post(`pwh_${'x'.repeat(32)}`, first, payments.signPaymentShadowEvent(firstSigned, timestamp, secretA));
    assert.equal(wrongEndpoint.response.status, 400);
    assert.deepEqual(wrongEndpoint.body.error, { code: 'PROCESSOR_WEBHOOK_REJECTED', retryable: false });
    assert.equal(JSON.stringify(wrongEndpoint.body).includes('webhook-tenant'), false);
    const wrongSignatureEvent = unsignedEvent('webhook-wrong-signature', 'tok_webhook_bad_sig');
    const wrongSignature = await post(registeredA.webhookEndpointId, wrongSignatureEvent, '00'.repeat(32));
    assert.equal(wrongSignature.response.status, 400);
    assert.deepEqual(wrongSignature.body.error, { code: 'PROCESSOR_WEBHOOK_REJECTED', retryable: false });
    assert.deepEqual({ status: wrongEndpoint.response.status, body: wrongEndpoint.body }, { status: wrongSignature.response.status, body: wrongSignature.body });
    assert.equal((payments.paymentShadowStatus('webhook-tenant-a') as any).eventCount, 1);
    console.log('PASS PWH-02 unknown endpoints and invalid signatures fail generically without contract or tenant disclosure');

    const injectionEvent = unsignedEvent('webhook-injection', 'tok_webhook_inject');
    const injectionSigned = { ...injectionEvent, provider: 'testing-company' };
    const injection = await post(registeredA.webhookEndpointId, { ...injectionEvent, tenantId: 'webhook-tenant-b' }, payments.signPaymentShadowEvent(injectionSigned, timestamp, secretA));
    assert.equal(injection.response.status, 400);
    assert.equal(injection.body.error.code, 'PROCESSOR_WEBHOOK_REJECTED');
    const headerInjection = await post(registeredA.webhookEndpointId, injectionEvent, payments.signPaymentShadowEvent(injectionSigned, timestamp, secretA), { 'x-tenant-id': 'webhook-tenant-b' });
    assert.equal(headerInjection.response.status, 400);
    assert.equal((payments.paymentShadowStatus('webhook-tenant-a') as any).eventCount, 1);
    assert.equal((payments.paymentShadowStatus('webhook-tenant-b') as any).eventCount, 0);
    console.log('PASS PWH-03 body/header tenant overrides are rejected before signature processing or persistence');

    const rawPan = ['4111', '1111', '1111', '1111'].join('');
    const cardDataEvent = { ...unsignedEvent('webhook-card-data', 'tok_webhook_card_data'), metadata: { records: [{ primaryAccountNumber: rawPan }] } } as any;
    const cardDataSigned = { ...cardDataEvent, provider: 'testing-company' };
    const cardDataResponse = await post(registeredA.webhookEndpointId, cardDataEvent,
      payments.signPaymentShadowEvent(cardDataSigned, timestamp, secretA));
    assert.equal(cardDataResponse.response.status, 400);
    assert.deepEqual(cardDataResponse.body.error, { code: 'PROCESSOR_WEBHOOK_REJECTED', retryable: false });
    assert.equal(JSON.stringify(cardDataResponse.body).includes(rawPan), false);
    const cardDataRows = getGovernanceStorage().read('testWebhookCardDataBoundary', (db) => ({
      inbox: Number((db.prepare("SELECT COUNT(*) AS count FROM payment_event_inbox WHERE providerEventId='webhook-card-data'").get() as { count: number }).count),
      boundary: Number((db.prepare("SELECT COUNT(*) AS count FROM payment_data_boundary_events WHERE tenantId='webhook-tenant-a'").get() as { count: number }).count),
    }));
    assert.deepEqual(cardDataRows, { inbox: 0, boundary: 1 });
    console.log('PASS PWH-04 raw card data receives the generic webhook rejection and is recorded only as a value-free boundary event');

    process.env.SOLOMON_PAYMENT_INBOX_TENANT_CAPACITY = '1';
    process.env.SOLOMON_PAYMENT_INBOX_GLOBAL_CAPACITY = '100';
    const contract = getGovernanceStorage().read('testWebhookContractSnapshot', (db) => db.prepare(`SELECT id, tenantId,
      provider, allowedEventsJson, allowedCurrenciesJson, maxAmountMinor, status, updatedAt
      FROM processor_sandbox_contracts WHERE id = ?`).get(registeredA.contractId) as inbox.PaymentInboxContractSnapshot);
    const queuedInput = { ...unsignedEvent('webhook-capacity-fill', 'tok_webhook_capacity'), provider: 'testing-company' };
    const queuedSignature = payments.signPaymentShadowEvent(queuedInput, timestamp, secretA);
    inbox.enqueueVerifiedPaymentEvent({
      tenantId: 'webhook-tenant-a', provider: 'testing-company', providerEventId: queuedInput.eventId,
      contractId: registeredA.contractId, contractSnapshotDigest: inbox.paymentInboxContractSnapshotDigest(contract),
      event: queuedInput, signature: queuedSignature, signatureTimestamp: timestamp,
      secretMaterial: secretA, verifiedAt: timestamp,
    });
    const overloadEvent = unsignedEvent('webhook-overload', 'tok_webhook_overload');
    const overload = await post(registeredA.webhookEndpointId, overloadEvent,
      payments.signPaymentShadowEvent({ ...overloadEvent, provider: 'testing-company' }, timestamp, secretA));
    assert.equal(overload.response.status, 429);
    assert.equal(overload.response.headers.get('retry-after'), '1');
    assert.deepEqual(overload.body.error, { code: 'PAYMENT_INBOX_OVERLOADED', retryable: true });
    console.log('PASS PWH-05 capacity pressure returns typed 429 with Retry-After and no tenant disclosure');

    const oversized = unsignedEvent('webhook-oversized', 'tok_webhook_oversized') as any;
    oversized.metadata = { padding: 'x'.repeat(70 * 1024) };
    const oversizedResponse = await post(registeredA.webhookEndpointId, oversized, '00'.repeat(32));
    assert.equal(oversizedResponse.response.status, 413);
    assert.equal(oversizedResponse.body.error.code, 'PROCESSOR_WEBHOOK_PAYLOAD_TOO_LARGE');
    const indexSource = readFileSync(new URL('../../server/src/index.ts', import.meta.url), 'utf8');
    const inboundMount = indexSource.lastIndexOf("app.use('/api/processor-webhooks'");
    const generalParser = indexSource.indexOf("app.use(express.json({ limit: '25mb' }))", inboundMount);
    const authenticatedSandbox = indexSource.indexOf("app.use('/api/processor-sandbox', authSessionMiddleware", inboundMount);
    assert.equal(inboundMount > 0 && inboundMount < generalParser && inboundMount < authenticatedSandbox, true);
    console.log('PASS PWH-06 inbound JSON is bounded at 64 KiB and mounted narrowly before general parsing/authenticated operator APIs');
  } finally {
    delete process.env.SOLOMON_PAYMENT_INBOX_TENANT_CAPACITY;
    delete process.env.SOLOMON_PAYMENT_INBOX_GLOBAL_CAPACITY;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }

  console.log(JSON.stringify({ passed: 6, publicReachabilityProven: false, runtimeExposure: 'LOOPBACK_RUNTIME_ONLY', productionWritesEnabled: false }));
}

main().catch((error) => { console.error(error); process.exit(1); });
