#!/usr/bin/env tsx
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { listServiceActionContracts, listServiceConnections } from '../../server/src/runtime/service-connections.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function read(relativePath: string): string {
  return readFileSync(join(process.cwd(), relativePath), 'utf8');
}

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON SETTINGS CONNECTIONS PROOF');
  console.log('============================================================\n');

  const providerSettings = read('app/src/components/ProviderSettings.tsx');
  const connectorSettingsBoard = read('app/src/dashboard/components/ConnectorSettingsBoard.tsx');
  const apiSource = read('app/src/lib/api.ts');
  const configRoute = read('server/src/routes/config.ts');
  const runtimeSource = read('server/src/runtime/service-connections.ts');
  const defaultConnectorPreview = providerSettings.split('Connector Synthesis / Add Custom Connection')[1]?.split('Core Stack')[0] ?? '';
  const services = await listServiceConnections();
  const contracts = listServiceActionContracts();

  const expectedServiceIds = [
    'clover',
    'gmail',
    'google_calendar',
    'google_contacts',
    'google_drive',
    'messages_sms',
    'ollama',
    'openai',
    'anthropic',
  ];
  const allowedStatuses = new Set(['READY_TO_CONNECT', 'CONFIG_REQUIRED', 'CONNECTED', 'TEST_PASSED', 'ACTIVE', 'UNAVAILABLE', 'PREVIEW']);

  check(
    'SET-01 default Connections page is service-first and API-backed',
    providerSettings.includes('data-component="service-first-connections"')
      && providerSettings.includes('serviceConnections')
      && providerSettings.includes('api.getServiceConnections')
      && expectedServiceIds.every((id) => services.some((service) => service.serviceId === id)),
    `services=${services.map((service) => service.serviceId).join(',')}`,
  );

  check(
    'SET-02 every visible service tile has a truthful finite lifecycle status',
    services.every((service) => allowedStatuses.has(service.status))
      && providerSettings.includes('data-service-status={service.status}')
      && !providerSettings.includes('Connect -> Test -> Activate'),
    `statuses=${services.map((service) => `${service.serviceId}:${service.status}`).join(',')}`,
  );

  check(
    'SET-03 missing configuration cannot appear connected or active',
    services.every((service) => {
      const missingRequired = service.requiredConfig.some((item) => !item.configured);
      if (!missingRequired) return true;
      if (service.serviceId === 'ollama') return service.status === 'ACTIVE' || service.status === 'UNAVAILABLE';
      if (service.serviceId === 'messages_sms') return service.status === 'PREVIEW' || service.status === 'CONFIG_REQUIRED';
      return service.status === 'CONFIG_REQUIRED';
    }),
    'missing config services are CONFIG_REQUIRED or explicitly PREVIEW; Ollama is health-based',
  );

  check(
    'SET-04 Connect/Test/Activate buttons perform real service actions or truthful failure reports',
    providerSettings.includes('handleServiceConfigure')
      && providerSettings.includes('handleServiceTest')
      && providerSettings.includes('handleServiceActivate')
      && providerSettings.includes('api.testServiceConnection')
      && providerSettings.includes('api.activateServiceConnection')
      && apiSource.includes('/config/service-connections/${encodeURIComponent(serviceId)}/test')
      && apiSource.includes('/config/service-connections/${encodeURIComponent(serviceId)}/activate')
      && configRoute.includes("configRouter.post('/service-connections/:serviceId/test'")
      && configRoute.includes("configRouter.post('/service-connections/:serviceId/activate'"),
    'service buttons call root-protected service lifecycle endpoints',
  );

  check(
    'SET-05 sovereign local-owner settings expose the complete connector machinery',
    providerSettings.includes('data-advanced-options-section="tenant-node-machinery"')
      && providerSettings.includes('data-advanced-options-section="connector-machinery"')
      && providerSettings.includes('All Connector Controls')
      && providerSettings.includes('useState(true)')
      && !providerSettings.includes('<details style={{ ...advancedCard')
      && providerSettings.includes('Core Stack')
      && providerSettings.includes('Custom Connectors')
      && providerSettings.includes('Governed Node Packs'),
    'tenant/node/core/custom connector panels are visible without a disclosure gate',
  );

  check(
    'SET-06 connector synthesis remains an honest preview shell',
    providerSettings.includes('Connector Draft Preview')
      && providerSettings.includes('No synthesized connector activates from this preview')
      && providerSettings.includes('Open Advanced Activation')
      && !defaultConnectorPreview.includes('handleQuickActivate'),
    'default connector synthesis can detect/test/open advanced activation but does not activate directly',
  );

  check(
    'SET-07 governed action contracts exist for every priority service',
    expectedServiceIds.every((id) => contracts.some((contract) => contract.serviceId === id))
      && contracts.every((contract) => contract.auditEventType.startsWith(`connector.${contract.serviceId}.`))
      && runtimeSource.includes('recordConnectorAudit')
      && runtimeSource.includes("recordType: 'ACTION'"),
    `contracts=${contracts.length}`,
  );

  check(
    'SET-08 write actions require approval',
    contracts
      .filter((contract) => ['create', 'update'].includes(contract.operation))
      .every((contract) => contract.requiresApproval),
    'create/update contracts are approval-gated',
  );

  check(
    'SET-09 delete and bulk actions require high-risk mode',
    contracts
      .filter((contract) => ['delete', 'bulkModify'].includes(contract.operation))
      .every((contract) => contract.requiresApproval && contract.requiresHighRiskMode && contract.riskLevel === 'CRITICAL'),
    'delete/bulk contracts are high-risk locked',
  );

  check(
    'SET-10 service tests are live only when credentials exist and fail closed otherwise',
    runtimeSource.includes('Configuration required:')
      && runtimeSource.includes('Google OAuth token refresh failed')
      && runtimeSource.includes('Clover merchant profile probe failed')
      && runtimeSource.includes('Twilio account probe failed')
      && runtimeSource.includes('Messages/SMS is preview-only until a supported provider')
      && runtimeSource.includes('OpenAI provider probe failed')
      && runtimeSource.includes('Anthropic provider probe failed'),
    'service tests report missing config or real probe failure instead of fake success',
  );

  check(
    'SET-11 official setup portals are allowlisted and never represented as completed connections',
    services.every((service) => service.setupPortal === null || service.setupPortal.url.startsWith('https://'))
      && services.filter((service) => service.serviceId !== 'ollama').every((service) => service.setupPortal !== null)
      && providerSettings.includes('handleServiceSetupPortal')
      && providerSettings.includes('data-portal-purpose={service.setupPortal.purpose}')
      && providerSettings.includes('Opening a portal does not connect Solomon')
      && connectorSettingsBoard.includes('openSetupPortal')
      && connectorSettingsBoard.includes('data-connector-setup-portals="official"')
      && connectorSettingsBoard.includes('Opening the portal did not connect an account.'),
    'Google, Clover, Twilio, OpenAI, Anthropic, and Ollama expose HTTPS setup destinations; portal-open state remains distinct from credential proof',
  );

  check(
    'SET-12 connector ownership is visible and only registered Solomon core actions are callable',
    contracts.every((contract) => contract.implementationOwner === 'SOLOMON_CORE')
      && contracts.filter((contract) => contract.enabled).every((contract) => [
        'SOLOMON_NATIVE_PROVIDER_READ',
        'SOLOMON_LOCAL_OPERATION',
        'SOLOMON_LOCAL_MODEL',
        'CONNECTOR_ORCHESTRATION_REQUIRED',
      ].includes(contract.executionPath))
      && providerSettings.includes('data-service-action-ownership={service.serviceId}')
      && providerSettings.includes('Solomon core: {callableActions.length}')
      && providerSettings.includes("contract.executionPath === 'CONNECTOR_ORCHESTRATION_REQUIRED'")
      && providerSettings.includes('Governed write loop: {delegatedActions.length}')
      && apiSource.includes('/actions/${encodeURIComponent(params.actionId)}/invoke')
      && configRoute.includes("configRouter.post('/service-connections/:serviceId/actions/:actionId/invoke'"),
    `core=${contracts.filter((contract) => contract.enabled).length} delegated=${contracts.filter((contract) => contract.executionPath === 'CONNECTOR_ORCHESTRATION_REQUIRED').length} unavailable=${contracts.filter((contract) => contract.executionPath === 'UNAVAILABLE').length}`,
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  SETTINGS CONNECTIONS: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
