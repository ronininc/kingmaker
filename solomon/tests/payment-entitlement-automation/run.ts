#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

const requireFromServer = createRequire(new URL('../../server/package.json', import.meta.url));
const express = requireFromServer('express');

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-payment-entitlement-');
  await bootstrapMetaGovernanceStorage();
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { getGovernanceStorage } = await import('../../server/src/storage/db.js');
  const runtime = await import('../../server/src/runtime/payment-entitlement-runtime.js');
  const { checkAndConsumeEntitlement } = await import('../../server/src/runtime/entitlement-engine.js');
  const { paymentEntitlementInboundRouter } = await import('../../server/src/routes/payment-entitlements.js');

  createTenant('entitlement-tenant-a', 'Entitlement Tenant A');
  createTenant('entitlement-tenant-b', 'Entitlement Tenant B');
  const secretA = 'tenant-a-entitlement-webhook-secret-at-least-32-bytes';
  const secretB = 'tenant-b-entitlement-webhook-secret-at-least-32-bytes';
  const customerA = 'cus_entitlement_tenant_a_001';
  const customerB = 'cus_entitlement_tenant_b_001';
  const registeredA = runtime.registerPaymentEntitlementContract('entitlement-tenant-a', {
    provider: 'clover', externalCustomerReference: customerA,
    allowedPlanIds: ['plan_flagship', 'plan_enterprise'], webhookSecret: secretA,
  });
  const registeredB = runtime.registerPaymentEntitlementContract('entitlement-tenant-b', {
    provider: 'clover', externalCustomerReference: customerB,
    allowedPlanIds: ['plan_flagship'], webhookSecret: secretB,
  });
  assert.match(registeredA.webhookEndpointId, /^pew_[A-Za-z0-9_-]{32}$/);
  assert.notEqual(registeredA.webhookEndpointId, registeredB.webhookEndpointId);
  assert.equal(registeredA.webhookEndpointId.includes('tenant-a'), false);
  assert.equal(registeredA.externalCustomerReferenceStored, false);
  console.log('PASS PEA-01 contracts bind opaque endpoints to tenant/provider/customer digests and sealed rotating secrets');

  const app = express();
  app.use('/api/payment-entitlement-webhooks', paymentEntitlementInboundRouter);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('PAYMENT_ENTITLEMENT_TEST_SERVER_UNAVAILABLE');
  const baseUrl = `http://127.0.0.1:${address.port}/api/payment-entitlement-webhooks`;
  const baseTime = Date.now();
  const signatureTimestamp = new Date(baseTime).toISOString();
  const event = (eventId: string, type: string, occurredOffsetMs: number, overrides: Record<string, unknown> = {}) => ({
    eventId,
    type,
    externalCustomerReference: customerA,
    subscriptionReference: 'sub_entitlement_a_001',
    planId: 'plan_flagship',
    occurredAt: new Date(baseTime + occurredOffsetMs).toISOString(),
    ...overrides,
  });
  const post = async (endpointId: string, body: any, secret: string, signatureBody = body) => {
    const response = await fetch(`${baseUrl}/${endpointId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-solomon-entitlement-signature': runtime.signPaymentEntitlementEvent(signatureBody, signatureTimestamp, secret),
        'x-solomon-entitlement-timestamp': signatureTimestamp,
      },
      body: JSON.stringify(body),
    });
    return { response, body: await response.json() as any };
  };

  try {
    const activation = event('evt_activation_001', 'subscription.activated', 0);
    const injection = await post(registeredA.webhookEndpointId, { ...activation, tenantId: 'entitlement-tenant-b' }, secretA, activation);
    assert.equal(injection.response.status, 400);
    assert.equal(runtime.resolveTenantPaymentEntitlement('entitlement-tenant-a').state, 'UNENTITLED');
    const wrongEndpoint = await post(`pew_${'x'.repeat(32)}`, activation, secretA);
    const wrongSignatureResponse = await fetch(`${baseUrl}/${registeredA.webhookEndpointId}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-solomon-entitlement-signature': '00'.repeat(32),
        'x-solomon-entitlement-timestamp': signatureTimestamp,
      },
      body: JSON.stringify(activation),
    });
    const wrongSignature = await wrongSignatureResponse.json() as any;
    assert.equal(wrongEndpoint.response.status, 400);
    assert.equal(wrongSignatureResponse.status, 400);
    assert.deepEqual(wrongEndpoint.body, wrongSignature);
    console.log('PASS PEA-02 unknown endpoints, bad signatures, and caller-selected tenant authority fail generically before mutation');

    const accepted = await post(registeredA.webhookEndpointId, activation, secretA);
    assert.equal(accepted.response.status, 200);
    assert.equal(accepted.body.data.state, 'ACTIVE');
    assert.equal(accepted.body.data.authority, 'VERIFIED_PROVIDER_EVENT');
    assert.equal(runtime.resolveTenantPaymentEntitlement('entitlement-tenant-a').entitled, true);
    assert.equal(runtime.resolveTenantPaymentEntitlement('entitlement-tenant-b').entitled, false);
    console.log('PASS PEA-03 a verified activation mutates only the server-bound tenant entitlement');

    const duplicate = await post(registeredA.webhookEndpointId, activation, secretA);
    assert.equal(duplicate.response.status, 200);
    assert.equal(duplicate.body.data.duplicate, true);
    const eventCount = getGovernanceStorage().read('paymentEntitlementTestCount', (db) => (
      db.prepare('SELECT COUNT(*) AS count FROM payment_entitlement_events WHERE tenantId = ?').get('entitlement-tenant-a') as { count: number }
    ).count);
    assert.equal(eventCount, 1);
    const conflict = event('evt_activation_001', 'subscription.activated', 0, { planId: 'plan_enterprise' });
    assert.throws(() => runtime.ingestPaymentEntitlementWebhook({
      endpointId: registeredA.webhookEndpointId,
      event: conflict,
      signature: runtime.signPaymentEntitlementEvent(conflict, signatureTimestamp, secretA),
      signatureTimestamp,
      now: baseTime,
    }), /EVENT_ID_CONFLICT/);
    console.log('PASS PEA-04 duplicate delivery is idempotent and conflicting reuse of a provider event ID is blocked');

    const apply = (input: any, nowOffsetMs: number) => runtime.ingestPaymentEntitlementWebhook({
      endpointId: registeredA.webhookEndpointId,
      event: input,
      signature: runtime.signPaymentEntitlementEvent(input, signatureTimestamp, secretA),
      signatureTimestamp,
      now: baseTime + nowOffsetMs,
    });
    const pastDue = apply(event('evt_past_due_001', 'subscription.past_due', 1_000), 1_000);
    assert.equal(pastDue.state, 'PAST_DUE');
    const staleRecovery = event('evt_stale_recovery_001', 'payment.recovered', 500);
    assert.throws(() => apply(staleRecovery, 1_500), /STALE_EVENT/);
    const recovered = apply(event('evt_recovered_001', 'payment.recovered', 2_000), 2_000);
    assert.equal(recovered.state, 'ACTIVE');
    const canceled = apply(event('evt_canceled_001', 'subscription.canceled', 3_000), 3_000);
    assert.equal(canceled.state, 'CANCELED');
    assert.throws(() => apply(event('evt_same_subscription_reactivate', 'subscription.activated', 4_000), 4_000), /TRANSITION_BLOCKED/);
    const reactivated = apply(event('evt_new_subscription_reactivate', 'subscription.activated', 5_000, {
      subscriptionReference: 'sub_entitlement_a_002',
    }), 5_000);
    assert.equal(reactivated.state, 'ACTIVE');
    console.log('PASS PEA-05 transition and chronology rules block stale or same-subscription resurrection while permitting a new verified subscription');

    const persisted = getGovernanceStorage().read('paymentEntitlementNoRawRefs', (db) => ({
      contract: db.prepare('SELECT externalCustomerDigest, secretReference FROM payment_entitlement_contracts WHERE tenantId = ?').get('entitlement-tenant-a'),
      events: db.prepare('SELECT subscriptionDigest, resultJson FROM payment_entitlement_events WHERE tenantId = ?').all('entitlement-tenant-a'),
    }));
    assert.equal(JSON.stringify(persisted).includes(customerA), false);
    assert.equal(JSON.stringify(persisted).includes('sub_entitlement_a_001'), false);
    assert.equal(JSON.stringify(persisted).includes(secretA), false);
    console.log('PASS PEA-06 raw customer, subscription, and webhook secret material never enter entitlement tables or receipts');

    process.env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS = '1';
    const entitledCheck = checkAndConsumeEntitlement('entitlement-tenant-a');
    const blockedCheck = checkAndConsumeEntitlement('entitlement-tenant-b');
    delete process.env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS;
    assert.equal(entitledCheck.allowed, true);
    assert.equal(entitledCheck.paymentEntitlementState, 'ACTIVE');
    assert.equal(blockedCheck.allowed, false);
    assert.equal(blockedCheck.blocker, 'PAYMENT_ENTITLEMENT_REQUIRED');
    console.log('PASS PEA-07 hosted enforcement grants evaluated capability only to tenants with active verified-provider entitlement');

    runtime.suspendPaymentEntitlementContract('entitlement-tenant-a', 'clover', 'provider credential rotation required');
    const afterSuspension = event('evt_after_suspend_001', 'subscription.past_due', 6_000);
    const suspendedResponse = await post(registeredA.webhookEndpointId, afterSuspension, secretA);
    assert.equal(suspendedResponse.response.status, 400);
    assert.equal(runtime.resolveTenantPaymentEntitlement('entitlement-tenant-a').state, 'ACTIVE');
    const indexSource = readFileSync(new URL('../../server/src/index.ts', import.meta.url), 'utf8');
    const inboundMount = indexSource.indexOf("app.use('/api/payment-entitlement-webhooks', paymentEntitlementInboundRouter)");
    const generalParser = indexSource.indexOf("app.use(express.json({ limit: '25mb' }))", inboundMount);
    const operatorMount = indexSource.indexOf("app.use('/api/payment-entitlements', authSessionMiddleware, requireRoles(['ROOT'])", inboundMount);
    assert.equal(inboundMount > 0 && generalParser > inboundMount && operatorMount > generalParser, true);
    console.log('PASS PEA-08 suspension revokes webhook authority and ingress remains narrow while contract administration stays ROOT-only');

    const proofPath = join(process.cwd(), '.test-runtime', 'proofs', 'payment-entitlement-automation-proof.json');
    mkdirSync(dirname(proofPath), { recursive: true });
    writeFileSync(proofPath, `${JSON.stringify({
      status: 'PAYMENT_ENTITLEMENT_AUTOMATION_PASS',
      passed: 8,
      paymentProviderEntitlementAutomation: true,
      verifiedProviderEventsRequired: true,
      replayProtection: true,
      tenantIsolation: true,
      rawCustomerReferencesStored: false,
      publicReachabilityProven: false,
      productionFinancialWritesEnabled: false,
    }, null, 2)}\n`, 'utf8');
    console.log(JSON.stringify({ status: 'PAYMENT_ENTITLEMENT_AUTOMATION_PASS', passed: 8 }));
  } finally {
    delete process.env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS;
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
