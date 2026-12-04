import { connectorModule as fileIngestModule } from './adapters/file-ingest.js';
import { connectorModule as personalDataModule } from './adapters/personal-data-server.js';
import type { ProviderAdapter, ProviderConnectorConfig, ProviderModule } from './contracts.js';

const DEFAULT_TIMEOUT_MS = 20_000;

const systemModules = new Map<string, ProviderModule>([
  [fileIngestModule.descriptor.type, fileIngestModule],
  [personalDataModule.descriptor.type, personalDataModule],
]);

export function createSystemConnectorAdapter(
  type: string,
  overrides: Partial<ProviderConnectorConfig> = {},
): ProviderAdapter {
  const module = systemModules.get(type);
  if (!module) {
    throw new Error(`FAIL_CLOSED: Unknown system connector adapter "${type}"`);
  }

  const descriptor = module.descriptor;
  const connector: ProviderConnectorConfig = {
    id: overrides.id ?? `${type}-system`,
    type,
    label: overrides.label ?? descriptor.label,
    enabled: overrides.enabled ?? true,
    order: overrides.order ?? 0,
    connectorType: overrides.connectorType ?? descriptor.connectorType,
    authType: overrides.authType ?? descriptor.defaultAuthType,
    model: overrides.model ?? descriptor.defaultModel,
    ...(overrides.baseUrl ? { baseUrl: overrides.baseUrl, endpoint: overrides.baseUrl } : {}),
    capabilities: overrides.capabilities ?? [...descriptor.defaultCapabilities],
    endpointTemplates: overrides.endpointTemplates ?? {},
    auth: overrides.auth ?? {},
    config: overrides.config ?? {},
    metadata: overrides.metadata ?? {},
    timeoutMs: overrides.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    retryPolicy: overrides.retryPolicy ?? { maxAttempts: 1, backoffMs: 0 },
  };

  return module.createAdapter(connector);
}

