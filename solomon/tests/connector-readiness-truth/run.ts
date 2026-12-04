import assert from 'node:assert/strict';
import {
  actionSpecForNode,
  listConnectorCapabilities,
} from '../../server/src/mobile-backend/connector-registry.js';
import type { ExecutionGraphNode } from '../../server/src/mobile-backend/execution-graph.js';
import {
  getProviderAdapterRegistration,
  isFreshSuccessfulProviderProbe,
  listProviderAdapters,
  type ProviderProbeReceipt,
} from '../../server/src/mobile-backend/provider-adapter-registry.js';
import {
  buildProviderStateRegistry,
  providerStateSummary,
} from '../../server/src/mobile-backend/provider-state-registry.js';
import { connectorModule as genericWebhookModule } from '../../server/src/providers/adapters/generic-webhook.js';
import type { ConnectorConfig } from '../../server/src/providers/contracts.js';

const tenantId = 'connector-truth-tenant';
const nowMs = Date.parse('2026-07-21T20:00:00.000Z');
const freshReceipt: ProviderProbeReceipt = {
  tenantId,
  family: 'EMAIL',
  provider: 'GMAIL',
  status: 'SUCCEEDED',
  checkedAt: '2026-07-21T19:59:00.000Z',
};

function node(connectorKind: ExecutionGraphNode['connectorKind']): ExecutionGraphNode {
  return {
    id: `node-${connectorKind}`,
    planId: 'truth-plan',
    label: `Test ${connectorKind}`,
    description: 'Focused connector truth regression proof.',
    connectorKind,
    authorityRequired: 'DEPLOY',
    status: 'NEEDS_APPROVAL',
    dependsOn: [],
    externalAction: true,
    approvalRequired: true,
    proofRequired: true,
  };
}

function webhookConnector(healthPath = ''): ConnectorConfig {
  return {
    id: 'webhook-truth',
    type: 'generic-webhook',
    label: 'Truth Webhook',
    enabled: true,
    order: 1,
    connectorType: 'webhook',
    authType: 'none',
    model: 'n/a',
    baseUrl: 'https://hooks.example.test',
    capabilities: ['custom_action'],
    endpointTemplates: { deliveryPath: '/events', healthPath },
    auth: {},
    config: { httpMethod: 'POST' },
    metadata: {},
    timeoutMs: 5_000,
    retryPolicy: { maxAttempts: 1, backoffMs: 0 },
  };
}

async function main(): Promise<void> {
  const gmailRegistration = getProviderAdapterRegistration('EMAIL', 'GMAIL');
  const stripeRegistration = getProviderAdapterRegistration('PAYMENTS', 'STRIPE');
  const crmRegistration = getProviderAdapterRegistration('CRM', 'GENERIC');
  assert.deepEqual(
    { registered: gmailRegistration.registered, callable: gmailRegistration.callable, executionClass: gmailRegistration.executionClass },
    { registered: true, callable: false, executionClass: 'STAGING_ONLY' },
  );
  assert.equal(stripeRegistration.executionClass, 'STAGING_ONLY');
  assert.equal(stripeRegistration.callable, false);
  assert.equal(crmRegistration.executionClass, 'LOCAL_COMPUTE');
  assert.equal(crmRegistration.callable, true);
  const adapters = listProviderAdapters();
  for (const provider of ['SHOPIFY', 'CJ_DROPSHIPPING', 'PRINTFUL', 'PRINTIFY', 'CUSTOM_URL']) {
    assert.ok(adapters.some((adapter) => adapter.provider === provider && adapter.executionClass === 'LIVE_CALLABLE' && adapter.executableMethods.length > 0));
  }
  for (const provider of ['GMAIL', 'STRIPE', 'ALIBABA', 'SANMAR']) {
    assert.ok(adapters.some((adapter) => adapter.provider === provider && adapter.executionClass === 'STAGING_ONLY'));
  }
  console.log('  adapter registry distinguishes proven callable commerce transports, local compute, and staging-only shells');

  assert.equal(isFreshSuccessfulProviderProbe({ receipt: freshReceipt, tenantId, family: 'EMAIL', provider: 'GMAIL', nowMs }), true);
  assert.equal(isFreshSuccessfulProviderProbe({ receipt: freshReceipt, tenantId, family: 'EMAIL', provider: 'GMAIL', nowMs: nowMs + 10 * 60_000 }), false);
  assert.equal(isFreshSuccessfulProviderProbe({ receipt: freshReceipt, tenantId: 'foreign-tenant', family: 'EMAIL', provider: 'GMAIL', nowMs }), false);
  assert.equal(isFreshSuccessfulProviderProbe({ receipt: { ...freshReceipt, checkedAt: '2026-07-21T20:01:00.000Z' }, tenantId, family: 'EMAIL', provider: 'GMAIL', nowMs }), false);
  console.log('  successful probes must be fresh, tenant-bound, provider-bound, and not future-dated');

  const states = buildProviderStateRegistry({
    tenantId,
    nowMs,
    probeReceipts: [freshReceipt],
    env: {
      GMAIL_ACCESS: 'configured',
      STRIPE_ACCESS: 'configured',
      GITHUB_ACCESS: 'configured',
      WEBSITE_DEPLOY_ACCESS: 'configured',
    },
  });
  const byId = new Map(states.map((state) => [state.id, state]));
  assert.equal(byId.get(`${tenantId}:CRM:GENERIC`)?.status, 'CONNECTED');
  assert.equal(byId.get(`${tenantId}:EMAIL:GMAIL`)?.status, 'STAGING_ONLY');
  assert.equal(byId.get(`${tenantId}:EMAIL:GMAIL`)?.lastVerifiedAt, undefined, 'a probe cannot promote a non-callable staging adapter');
  assert.equal(byId.get(`${tenantId}:PAYMENTS:STRIPE`)?.status, 'STAGING_ONLY');
  assert.equal(byId.get(`${tenantId}:DEVOPS:GITHUB`)?.status, 'STAGING_ONLY');
  assert.equal(byId.get(`${tenantId}:WEBSITE:GENERIC`)?.status, 'STAGING_ONLY');
  assert.equal(byId.get(`${tenantId}:CALENDAR:GOOGLE`)?.status, 'CONFIG_REQUIRED');
  assert.equal(states.filter((state) => state.family !== 'CRM' && state.status === 'CONNECTED').length, 0);
  assert.match(providerStateSummary(states), /Staging-only: 4/);
  console.log('  environment-only Gmail, Stripe, GitHub, and website states never claim connected readiness');

  const connectorCapabilities = listConnectorCapabilities({
    GMAIL_ACCESS: 'configured',
    DB: 'configured',
  }, {
    tenantId,
    nowMs,
    probeReceipts: [freshReceipt],
  });
  const connectorByKind = new Map(connectorCapabilities.map((capability) => [capability.kind, capability]));
  assert.equal(connectorByKind.get('gmail')?.availability, 'STAGING_ONLY');
  assert.equal(connectorByKind.get('database')?.availability, 'CONFIGURED_UNVERIFIED');
  assert.equal(connectorByKind.get('calendar')?.availability, 'CONFIG_REQUIRED');
  const gmailAction = actionSpecForNode(node('gmail'), { GMAIL_ACCESS: 'configured' }, { tenantId, nowMs, probeReceipts: [freshReceipt] });
  assert.equal(gmailAction.status, 'STAGED');
  assert.equal(gmailAction.capability.availability, 'STAGING_ONLY');
  assert.match(gmailAction.truthfulState, /staging-only/i);
  console.log('  configured connectors stage safely until a callable adapter and fresh probe both exist');

  const originalFetch = globalThis.fetch;
  try {
    let fetchCalls = 0;
    globalThis.fetch = async () => {
      fetchCalls += 1;
      return new Response(null, { status: 204 });
    };

    const unprobedAdapter = genericWebhookModule.createAdapter(webhookConnector());
    const unprobedHealth = await unprobedAdapter.isAvailable();
    assert.equal(unprobedHealth.state, 'CONFIGURED_UNVERIFIED');
    assert.equal(fetchCalls, 0, 'structural configuration must not masquerade as a network probe');
    assert.match(unprobedHealth.message, /CONFIGURED_UNVERIFIED/);

    const probedAdapter = genericWebhookModule.createAdapter(webhookConnector('/health'));
    const probedHealth = await probedAdapter.isAvailable();
    assert.equal(probedHealth.state, 'ACTIVE');
    assert.equal(fetchCalls, 1);
  } finally {
    globalThis.fetch = originalFetch;
  }
  console.log('  generic webhook becomes active only after a configured live health route succeeds');

  console.log('connector readiness truth: 5/5 passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
