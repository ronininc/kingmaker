import assert from 'node:assert/strict';
import { createMemoryBackendStore } from '../../server/src/mobile-backend/memory-store.js';
import { handleMobileBackendRequest } from '../../server/src/mobile-backend/routes.js';
import { preflightAdapterRequest } from '../../server/src/mobile-backend/execution-adapter-framework.js';
import { listServiceCapabilities } from '../../server/src/mobile-backend/service-capability-registry.js';
import type { BackendStore, ProviderStateRecord } from '../../server/src/mobile-backend/schema.js';

interface ApiEnvelope<T = any> {
  ok: boolean;
  data: T;
}

async function callApi(params: {
  store: BackendStore;
  tenantId?: string;
  userId?: string;
  path: string;
  method?: string;
  body?: Record<string, unknown>;
}): Promise<{ status: number; body: ApiEnvelope }> {
  const headers = new Headers({ 'content-type': 'application/json' });
  if (params.tenantId) headers.set('x-solomon-tenant', params.tenantId);
  if (params.userId) headers.set('x-solomon-user', params.userId);
  const response = await handleMobileBackendRequest(new Request(`https://solomon.local${params.path}`, {
    method: params.method ?? (params.body ? 'POST' : 'GET'),
    headers,
    body: params.body ? JSON.stringify(params.body) : undefined,
  }), { store: params.store });
  assert.ok(response, `route ${params.path} should return a response`);
  return { status: response.status, body: await response.json() as ApiEnvelope };
}

async function main(): Promise<void> {
  const store = createMemoryBackendStore();
  const tenantA = 'governed-actions-a';
  const tenantB = 'governed-actions-b';
  const userA = 'operator-a';
  const userB = 'operator-b';

  const missingScope = await callApi({ store, path: '/api/service-capabilities' });
  assert.equal(missingScope.status, 400);
  assert.equal(missingScope.body.data.status, 'TENANT_OR_USER_REQUIRED');
  console.log('  missing tenant/user scope fails closed');

  await store.createCrmCustomer({
    id: 'a-active', tenantId: tenantA, merchantId: 'merchant-a', name: 'A Active', status: 'active',
  });
  await store.createCrmCustomer({
    id: 'a-lead', tenantId: tenantA, merchantId: 'merchant-a', name: 'A Lead', status: 'lead',
  });
  await store.createCrmCustomer({
    id: 'b-active', tenantId: tenantB, merchantId: 'merchant-b', name: 'B Active', status: 'active',
  });

  const capabilityCatalog = await callApi({ store, tenantId: tenantA, userId: userA, path: '/api/service-capabilities' });
  assert.equal(capabilityCatalog.status, 200);
  assert.ok(capabilityCatalog.body.data.capabilities.some((item: any) => item.id === 'CRM.GENERIC.SEGMENT_CUSTOMERS'));
  assert.ok(capabilityCatalog.body.data.providerStates.some((item: any) => item.id === `${tenantA}:CRM:GENERIC` && item.status === 'CONNECTED'));
  assert.ok(capabilityCatalog.body.data.adapters.some((item: any) => item.family === 'CRM'
    && item.executionClass === 'LOCAL_COMPUTE'
    && item.executableMethods.includes('SEGMENT_CUSTOMERS')));
  assert.ok(capabilityCatalog.body.data.adapters.some((item: any) => item.provider === 'GITHUB'
    && item.executionClass === 'STAGING_ONLY'
    && item.executableMethods.length === 0));
  assert.equal(capabilityCatalog.body.data.doctrine.idempotencyKeyRequiredForExternalExecution, true);
  assert.doesNotMatch(JSON.stringify(capabilityCatalog.body), /bearer\s+[a-z0-9]|test-only-secret/i);
  console.log('  capability catalog exposes governed readiness without credential material');

  const segmentBody = {
    capabilityId: 'CRM.GENERIC.SEGMENT_CUSTOMERS',
    mode: 'EXECUTE',
    idempotencyKey: 'daily-active-segment-2026-07-21',
    payload: {
      merchantId: 'merchant-a',
      filters: { statuses: ['active'] },
      records: [{ id: 'forged-cross-tenant-record', status: 'active' }],
    },
  };
  const segment = await callApi({ store, tenantId: tenantA, userId: userA, path: '/api/provider-actions', body: segmentBody });
  assert.equal(segment.body.data.result.status, 'EXECUTED');
  assert.equal(segment.body.data.result.externalActionTaken, false);
  assert.deepEqual(segment.body.data.result.proof.selectedRecordIds, ['a-active']);
  assert.equal(segment.body.data.result.proof.inputCount, 2);
  assert.ok(!segment.body.data.result.proof.selectedRecordIds.includes('b-active'));
  assert.ok(!segment.body.data.result.proof.selectedRecordIds.includes('forged-cross-tenant-record'));

  const segmentRetry = await callApi({ store, tenantId: tenantA, userId: userA, path: '/api/provider-actions', body: segmentBody });
  assert.equal(segmentRetry.body.data.result.id, segment.body.data.result.id, 'same scoped idempotency key should yield the same operation identity');
  const segmentVerification = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: { ...segmentBody, mode: 'VERIFY' },
  });
  assert.equal(segmentVerification.body.data.result.status, 'VERIFIED');
  assert.equal(segmentVerification.body.data.result.externalActionTaken, false);
  assert.equal(segmentVerification.body.data.result.proof.resultDigest, segment.body.data.result.proof.resultDigest);

  const tenantBSegment = await callApi({
    store,
    tenantId: tenantB,
    userId: userB,
    path: '/api/provider-actions',
    body: { ...segmentBody, payload: { merchantId: 'merchant-b', filters: { statuses: ['active'] } } },
  });
  assert.deepEqual(tenantBSegment.body.data.result.proof.selectedRecordIds, ['b-active']);
  assert.notEqual(tenantBSegment.body.data.result.id, segment.body.data.result.id, 'idempotency identities must be tenant scoped');
  console.log('  native CRM execution is tenant scoped, deterministic on retry, and side-effect free');

  const consent = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: {
      capabilityId: 'CRM.GENERIC.FILTER_BY_CONSENT',
      mode: 'EXECUTE',
      payload: { merchantId: 'merchant-a', channel: 'EMAIL' },
    },
  });
  assert.equal(consent.body.data.result.status, 'EXECUTED');
  assert.equal(consent.body.data.result.proof.selectedCount, 0);
  assert.equal(consent.body.data.result.proof.unknownCount, 2);
  assert.equal(consent.body.data.result.proof.policy, 'EXPLICIT_TRUE_ONLY');
  console.log('  missing consent remains UNKNOWN and selects nobody');

  const logOutcome = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: { capabilityId: 'CRM.GENERIC.LOG_OUTCOME', mode: 'EXECUTE', payload: { merchantId: 'merchant-a' } },
  });
  assert.equal(logOutcome.body.data.result.status, 'BLOCKED');
  assert.equal(logOutcome.body.data.result.externalActionTaken, false);
  assert.match(logOutcome.body.data.result.truthfulState, /not implemented|No outcome was recorded/i);
  console.log('  non-durable CRM logging cannot masquerade as completed work');

  const timestamp = new Date().toISOString();
  await store.createApprovalRequest({
    id: 'approval-payment-a',
    tenantId: tenantA,
    planId: 'governed-action-plan',
    requestedAction: 'PAYMENTS.STRIPE.CREATE_PAYMENT_LINK:payment-attempt-1',
    reason: 'Focused test approval.',
    status: 'APPROVED',
    decidedBy: userA,
    decidedAt: timestamp,
  });
  const stripeState = await store.upsertProviderState({
    id: `${tenantA}:PAYMENTS:STRIPE`, tenantId: tenantA, family: 'PAYMENTS', provider: 'STRIPE',
    status: 'CONNECTED', preferred: true, scopes: ['READ', 'WRITE', 'SPEND'], environment: 'production',
    quotaStatus: 'OK', lastVerifiedAt: timestamp, healthMessage: 'Test-only configured state.',
  });
  const payment = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: {
      capabilityId: 'PAYMENTS.STRIPE.CREATE_PAYMENT_LINK',
      mode: 'EXECUTE',
      approved: true,
      approvalId: 'approval-payment-a',
      idempotencyKey: 'payment-attempt-1',
      payload: { amountCents: 1000 },
    },
  });
  assert.equal(payment.body.data.authority.reasonCode, 'SPEND_AUTHORITY_REQUIRED');
  assert.equal(payment.body.data.result.status, 'AUTHORITY_REQUIRED');
  assert.equal(payment.body.data.result.externalActionTaken, false);
  console.log('  explicit approval cannot elevate missing spend authority');

  const crmCapability = listServiceCapabilities({ includeOptional: true })
    .find((item) => item.id === 'CRM.GENERIC.SEGMENT_CUSTOMERS');
  assert.ok(crmCapability);
  const foreignProviderState: ProviderStateRecord = {
    ...stripeState,
    id: `${tenantB}:CRM:GENERIC`,
    tenantId: tenantB,
    family: 'CRM',
    provider: 'GENERIC',
  };
  const crossTenant = preflightAdapterRequest({
    tenantId: tenantA,
    userId: userA,
    capability: crmCapability,
    providerState: foreignProviderState,
    authority: {
      decision: 'ALLOW', reasonCode: 'WITHIN_GRANTED_SCOPE', requiredLevel: 'BUILD', grantedLevel: 'BUILD',
      approvalRequired: false, overrideAllowed: false, auditRequired: true, externalActionAllowed: false,
      spendAllowed: true, reason: 'Synthetic authority for preflight isolation test.',
    },
    mode: 'EXECUTE',
  });
  assert.equal(crossTenant?.status, 'BLOCKED');
  assert.match(crossTenant?.truthfulState ?? '', /different tenant/i);
  console.log('  foreign provider state is rejected before adapter execution');

  const githubState = await store.upsertProviderState({
    id: `${tenantA}:DEVOPS:GITHUB`, tenantId: tenantA, family: 'DEVOPS', provider: 'GITHUB',
    status: 'CONNECTED', preferred: true, scopes: ['READ', 'WRITE', 'DEPLOY'], environment: 'development',
    quotaStatus: 'OK', lastVerifiedAt: timestamp, healthMessage: 'Test-only configured state.',
  });
  assert.equal(githubState.tenantId, tenantA);
  const stagedGithub = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: {
      capabilityId: 'DEVOPS.GITHUB.COMMIT_CODE',
      mode: 'STAGE',
      payload: { repositoryFullName: 'owner/repo', path: 'README.md', content: 'hello', commitMessage: 'test' },
    },
  });
  assert.equal(stagedGithub.body.data.result.status, 'STAGED');
  assert.equal(stagedGithub.body.data.result.externalActionTaken, false);
  console.log('  external work can be staged without mutating or bypassing execute approval');

  await store.createApprovalRequest({
    id: 'approval-github-a',
    tenantId: tenantA,
    planId: 'governed-action-plan',
    requestedAction: 'DEVOPS.GITHUB.COMMIT_CODE:github-commit-1',
    reason: 'Focused test approval.',
    status: 'APPROVED',
    decidedBy: userA,
    decidedAt: timestamp,
  });
  const forgedApproval = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: {
      capabilityId: 'DEVOPS.GITHUB.COMMIT_CODE',
      mode: 'EXECUTE',
      approved: true,
      idempotencyKey: 'github-forged-approval',
      payload: { repositoryFullName: 'owner/repo', path: 'README.md', content: 'hello', commitMessage: 'test' },
    },
  });
  assert.equal(forgedApproval.body.data.approvalEvidenceValidated, false);
  assert.equal(forgedApproval.body.data.result.status, 'APPROVAL_REQUIRED');
  assert.equal(forgedApproval.body.data.result.externalActionTaken, false);
  console.log('  caller boolean cannot substitute for stored tenant-scoped approval');

  const githubCapability = listServiceCapabilities({ includeOptional: true })
    .find((item) => item.id === 'DEVOPS.GITHUB.COMMIT_CODE');
  assert.ok(githubCapability);
  const missingRetryIdentity = preflightAdapterRequest({
    tenantId: tenantA,
    userId: userA,
    capability: githubCapability,
    providerState: githubState,
    authority: {
      decision: 'ALLOW', reasonCode: 'WITHIN_GRANTED_SCOPE', requiredLevel: 'DEPLOY', grantedLevel: 'DEPLOY',
      approvalRequired: false, overrideAllowed: false, auditRequired: true, externalActionAllowed: true,
      spendAllowed: true, reason: 'Synthetic authority for execute preflight test.',
    },
    approved: true,
    mode: 'EXECUTE',
  });
  assert.equal(missingRetryIdentity?.status, 'BLOCKED');
  assert.match(missingRetryIdentity?.truthfulState ?? '', /idempotency key/i);

  const github = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: {
      capabilityId: 'DEVOPS.GITHUB.COMMIT_CODE',
      mode: 'EXECUTE',
      approved: true,
      approvalId: 'approval-github-a',
      payload: { repositoryFullName: 'owner/repo', path: 'README.md', content: 'hello', commitMessage: 'test' },
    },
  });
  assert.equal(github.body.data.approvalEvidenceValidated, false);
  assert.equal(github.body.data.result.status, 'APPROVAL_REQUIRED');
  assert.equal(github.body.data.result.externalActionTaken, false);

  const githubWithKey = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: {
      capabilityId: 'DEVOPS.GITHUB.COMMIT_CODE',
      mode: 'EXECUTE',
      approved: true,
      approvalId: 'approval-github-a',
      idempotencyKey: 'github-commit-1',
      payload: { repositoryFullName: 'owner/repo', path: 'README.md', content: 'hello', commitMessage: 'test' },
    },
  });
  assert.equal(githubWithKey.body.data.result.status, 'BLOCKED');
  assert.match(githubWithKey.body.data.result.truthfulState, /intentionally blocked|wiring/i);
  assert.equal(githubWithKey.body.data.result.externalActionTaken, false);
  console.log('  approvals bind to retry identity and external adapters remain blocked without real transport');

  const unknown = await callApi({
    store,
    tenantId: tenantA,
    userId: userA,
    path: '/api/provider-actions',
    body: { capabilityId: 'PAYMENTS.CLOVER.CHARGE_CARD', mode: 'EXECUTE', approved: true },
  });
  assert.equal(unknown.status, 404);
  assert.equal(unknown.body.data.status, 'UNKNOWN_CAPABILITY');
  console.log('  unregistered capabilities fail closed');

  console.log('mobile backend governed actions: 12/12 passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
