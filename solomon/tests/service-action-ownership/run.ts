#!/usr/bin/env tsx
import assert from 'node:assert/strict';
import { bootstrapMetaGovernanceStorage, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-service-action-ownership-');
  await bootstrapMetaGovernanceStorage();
  const [
    { configureConnector },
    { createTenant },
    { getLedgerRecord },
    { sharedConnectorPermissionGrantRuntime },
    { invokeServiceAction },
    { getServiceActionContract, listServiceActionContracts },
  ] = await Promise.all([
    import('../../server/src/connectors/connector-runtime.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/storage/ledger.js'),
    import('../../server/src/runtime/connector-permission-grants.js'),
    import('../../server/src/runtime/service-action-executor.js'),
    import('../../server/src/runtime/service-connections.js'),
  ]);

  const tenantId = 'primary';
  const userId = 'service-action-proof';
  const contracts = listServiceActionContracts();
  assert.ok(contracts.length > 0);
  assert.ok(contracts.every((contract) => contract.implementationOwner === 'SOLOMON_CORE'));
  assert.ok(contracts.filter((contract) => contract.enabled).every((contract) => [
    'SOLOMON_NATIVE_PROVIDER_READ', 'SOLOMON_LOCAL_OPERATION', 'SOLOMON_LOCAL_MODEL', 'CONNECTOR_ORCHESTRATION_REQUIRED',
  ].includes(contract.executionPath)));
  assert.equal(getServiceActionContract('google_drive', 'createFile')?.enabled, true);
  assert.equal(getServiceActionContract('google_drive', 'createFile')?.executionPath, 'CONNECTOR_ORCHESTRATION_REQUIRED');
  assert.equal(getServiceActionContract('gmail', 'sendMessage')?.enabled, true);
  assert.equal(getServiceActionContract('gmail', 'sendMessage')?.executionPath, 'CONNECTOR_ORCHESTRATION_REQUIRED');
  assert.equal(getServiceActionContract('openai', 'testProvider')?.enabled, true);
  assert.equal(getServiceActionContract('openai', 'optionalReasoning')?.enabled, false);
  console.log('PASS SAO-01 catalog enablement comes only from explicit Solomon core execution paths');

  const governedWrite = await invokeServiceAction({ serviceId: 'google_drive', actionId: 'createFile', tenantId, userId, input: { name: 'proposed.txt' }, operatorApproved: true, highRiskMode: true });
  assert.equal(governedWrite.status, 'ORCHESTRATION_REQUIRED');
  assert.equal(governedWrite.performedWork, false);
  assert.equal(governedWrite.providerRequestMade, false);
  assert.equal(governedWrite.externalMutation, false);
  assert.equal((governedWrite.output as any).handoff.adapterId, 'gmail');
  assert.equal((governedWrite.output as any).handoff.providerActionId, 'createFile');
  assert.ok(getLedgerRecord(governedWrite.auditEventId, tenantId));
  console.log('PASS SAO-02 governed connector writes return an audited proposal handoff without a provider request');

  const mutationContracts = contracts.filter((contract) => ['create', 'update', 'delete', 'bulkModify'].includes(contract.operation));
  assert.ok(mutationContracts.length >= 15);
  assert.ok(mutationContracts.every((contract) => contract.enabled && contract.executionPath === 'CONNECTOR_ORCHESTRATION_REQUIRED'));
  for (const contract of mutationContracts) {
    const handoff = await invokeServiceAction({ serviceId: contract.serviceId, actionId: contract.actionId, tenantId, userId, input: { proposedChange: 'proof-only' }, operatorApproved: true, highRiskMode: true });
    assert.equal(handoff.status, 'ORCHESTRATION_REQUIRED', `${contract.serviceId}.${contract.actionId}`);
    assert.equal(handoff.providerRequestMade, false, `${contract.serviceId}.${contract.actionId}`);
    assert.equal(handoff.externalMutation, false, `${contract.serviceId}.${contract.actionId}`);
    assert.equal((handoff.output as any).handoff.providerServiceId, contract.serviceId);
    assert.equal((handoff.output as any).handoff.providerActionId, contract.actionId);
  }
  console.log(`PASS SAO-02A all ${mutationContracts.length} connector mutation contracts enter the same governed loop`);

  const draft = await invokeServiceAction({ serviceId: 'gmail', actionId: 'draftReply', tenantId, userId, input: { to: 'merchant@example.com', subject: 'Follow-up', body: 'Draft body stays local.' } });
  assert.equal(draft.status, 'COMPLETED');
  assert.equal(draft.executionPath, 'SOLOMON_LOCAL_OPERATION');
  assert.equal(draft.providerRequestMade, false);
  assert.equal((draft.output as any).providerDraftCreated, false);
  const draftAudit = getLedgerRecord(draft.auditEventId, tenantId);
  assert.ok(draftAudit);
  assert.doesNotMatch(draftAudit!.requestPayload, /Draft body stays local/);
  assert.doesNotMatch(draftAudit!.responsePayload, /Draft body stays local/);
  console.log('PASS SAO-03 local draft is a real Solomon function and its audit stores digests, not message contents');

  let deniedFetches = 0;
  const denied = await invokeServiceAction({ serviceId: 'clover', actionId: 'readOrders', tenantId, userId }, {
    environment: { CLOVER_MERCHANT_ID: 'merchant-1', CLOVER_API_TOKEN: 'secret', CLOVER_ENVIRONMENT: 'sandbox' },
    fetchAdapter: async () => { deniedFetches += 1; return { ok: true, status: 200, body: {}, text: '{}' }; },
  });
  assert.equal(denied.status, 'PERMISSION_DENIED');
  assert.equal(deniedFetches, 0);
  console.log('PASS SAO-04 provider reads require an explicit reviewed connector permission before transport');

  const cloverGrant = sharedConnectorPermissionGrantRuntime.request({ tenantId, connectorId: 'clover', requestedScope: 'connector_read', duration: 'session', requestedBy: userId, transcriptText: 'Request Clover read access.' });
  assert.equal(sharedConnectorPermissionGrantRuntime.voiceConfirm({ grantId: cloverGrant.grantId, tenantId, transcriptText: 'Yes, allow read access for this session.', transcriptReviewed: true, typedFallbackConfirmed: true }).status, 'granted');
  let cloverRequest: { url: string; authorization: string } | null = null;
  const clover = await invokeServiceAction({ serviceId: 'clover', actionId: 'readOrders', tenantId, userId, input: { limit: 7 } }, {
    environment: { CLOVER_MERCHANT_ID: 'merchant-1', CLOVER_API_TOKEN: 'secret', CLOVER_ENVIRONMENT: 'sandbox' },
    fetchAdapter: async (url, init) => {
      cloverRequest = { url, authorization: String((init?.headers as Record<string, string>)?.authorization ?? '') };
      return { ok: true, status: 200, body: { elements: [{ id: 'order-1' }] }, text: '{"elements":[{"id":"order-1"}]}' };
    },
  });
  assert.equal(clover.status, 'COMPLETED');
  assert.equal(clover.performedWork, true);
  assert.equal(clover.providerRequestMade, true);
  assert.match(cloverRequest!.url, /sandbox\.dev\.clover\.com\/v3\/merchants\/merchant-1\/orders\?limit=7/);
  assert.equal(cloverRequest!.authorization, 'Bearer secret');
  assert.ok(getLedgerRecord(clover.auditEventId, tenantId));
  console.log('PASS SAO-05 Clover reads execute through Solomon permission, adapter, and append-only audit ownership');

  const driveGrant = sharedConnectorPermissionGrantRuntime.request({ tenantId, connectorId: 'google_drive', requestedScope: 'connector_read', duration: 'session', requestedBy: userId, transcriptText: 'Request Drive read access.' });
  sharedConnectorPermissionGrantRuntime.voiceConfirm({ grantId: driveGrant.grantId, tenantId, transcriptText: 'Yes, allow Drive read access this session.', transcriptReviewed: true, voiceConfirmed: true });
  const googleRequests: string[] = [];
  const drive = await invokeServiceAction({ serviceId: 'google_drive', actionId: 'readFile', tenantId, userId, input: { fileId: 'file-123' } }, {
    environment: { GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret', GOOGLE_REFRESH_TOKEN: 'refresh' },
    fetchAdapter: async (url, init) => {
      googleRequests.push(url);
      if (url.includes('oauth2.googleapis.com/token')) {
        assert.doesNotMatch(String(init?.body), /Bearer/);
        return { ok: true, status: 200, body: { access_token: 'access-token' }, text: '{"access_token":"access-token"}' };
      }
      assert.equal((init?.headers as Record<string, string>).authorization, 'Bearer access-token');
      return { ok: true, status: 200, body: { id: 'file-123', name: 'Merchant ledger' }, text: '{"id":"file-123","name":"Merchant ledger"}' };
    },
  });
  assert.equal(drive.status, 'COMPLETED');
  assert.equal(googleRequests.length, 2);
  assert.match(googleRequests[1], /drive\/v3\/files\/file-123\?fields=/);
  console.log('PASS SAO-06 Google reads use Solomon-owned OAuth refresh, fixed provider routing, permission, and audit paths');

  createTenant('tenant-b', 'Service Action Tenant B');
  process.env.CLOVER_MERCHANT_ID = 'merchant-1';
  process.env.CLOVER_API_TOKEN = 'secret';
  process.env.CLOVER_ENVIRONMENT = 'sandbox';
  configureConnector({ tenantId, connectorId: 'clover', enabled: true, settings: { serviceConnectionActive: true, testedAt: '2026-07-22T00:00:00.000Z' } });
  const [{ listServiceConnections }] = await Promise.all([import('../../server/src/runtime/service-connections.js')]);
  const primaryClover = (await listServiceConnections(tenantId)).find((service) => service.serviceId === 'clover');
  const otherClover = (await listServiceConnections('tenant-b')).find((service) => service.serviceId === 'clover');
  assert.equal(primaryClover?.status, 'ACTIVE');
  assert.equal(primaryClover?.active, true);
  assert.equal(otherClover?.status, 'CONFIG_REQUIRED');
  assert.equal(otherClover?.configured, false);
  assert.equal(otherClover?.active, false);
  console.log('PASS SAO-07 service activation persists in Solomon core while deployment-level credentials remain primary-tenant-only');

  console.log('service action ownership PASS (7/7)');
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : 'service action ownership failed');
  process.exit(1);
});
