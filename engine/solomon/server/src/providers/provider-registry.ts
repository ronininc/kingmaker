import { existsSync, readdirSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { logger } from '../utils/logging.js';
import { noteRuntimeStatusChanged } from '../runtime/status-changes.js';
import { normalizeConnectorHealthResult } from './health-classification.js';
import { assertValidConnectorCollection, readRuntimeConnectorConfig } from './config-store.js';
import {
  buildPolicyBlockedHealth,
  connectorAllowedByNetworkPolicy,
  networkPolicyBlockMessage,
} from '../runtime/network-policy.js';
import { connectorModule as anthropicModule } from './adapters/anthropic.js';
import { connectorModule as claudeCodeModule } from './adapters/claude-code.js';
import { connectorModule as fileIngestModule } from './adapters/file-ingest.js';
import { connectorModule as genericRestModule } from './adapters/generic-rest.js';
import { connectorModule as genericWebhookModule } from './adapters/generic-webhook.js';
import { connectorModule as googleModule } from './adapters/google.js';
import { connectorModule as localModule } from './adapters/local.js';
import { connectorModule as openAiModule } from './adapters/openai.js';
import { connectorModule as perplexityModule } from './adapters/perplexity.js';
import { connectorModule as personalDataModule } from './adapters/personal-data-server.js';
import { connectorModule as poeModule } from './adapters/poe.js';
import { connectorModule as postgresModule } from './adapters/postgres.js';
import type {
  ConnectorAdapter,
  ConnectorCatalogEntry,
  ConnectorConfig,
  ConnectorHealthResult,
  ConnectorInput,
  ConnectorModule,
  ProviderAdapter,
  ProviderCatalogEntry,
  ProviderConnectorConfig,
  ProviderConnectorInput,
  ProviderHealthResult,
  ProviderModule,
  RuntimeConnectorConfig,
} from './contracts.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ADAPTERS_DIR = join(__dirname, 'adapters');
const BUILTIN_ADAPTER_MODULES: ConnectorModule[] = [
  anthropicModule,
  claudeCodeModule,
  fileIngestModule,
  genericRestModule,
  genericWebhookModule,
  googleModule,
  localModule,
  openAiModule,
  perplexityModule,
  personalDataModule,
  poeModule,
  postgresModule,
];

let moduleCache: Map<string, ConnectorModule> | null = null;
let runtimeConfigCache: RuntimeConnectorConfig | null = null;
let adapterCache: ConnectorAdapter[] | null = null;
let defaultLocalAdapterCache: ConnectorAdapter | null = null;
const observedHealth = new Map<string, ProviderHealthResult>();
let observationGeneration = 0;

/** UI readers consume completed probes; they never initiate a probe themselves. */
export function getObservedConnectorHealth(): Map<string, ProviderHealthResult> { return new Map(observedHealth); }
export function getConnectorObservationGeneration(): number { return observationGeneration; }
export function recordObservedConnectorHealth(results: Iterable<ProviderHealthResult>, generation = observationGeneration): void {
  if (generation !== observationGeneration) return; // a probe of replaced configuration is obsolete
  let changed = false;
  for (const result of results) {
    if (JSON.stringify(observedHealth.get(result.connectorId)) !== JSON.stringify(result)) changed = true;
    observedHealth.set(result.connectorId, result);
  }
  if (changed) noteRuntimeStatusChanged();
}

function isAdapterModuleFile(fileName: string): boolean {
  const extension = extname(fileName);
  if (!['.ts', '.js', '.mts', '.mjs'].includes(extension)) return false;
  if (fileName.endsWith('.d.ts')) return false;
  if (fileName.startsWith('_')) return false;
  return true;
}

async function loadConnectorModules(): Promise<Map<string, ConnectorModule>> {
  if (moduleCache) return moduleCache;

  const modules = new Map<string, ConnectorModule>();
  const registerModule = (connectorModule: ConnectorModule, source: string) => {
    if (modules.has(connectorModule.descriptor.type)) {
      throw new Error(`FAIL_CLOSED: Duplicate connector adapter type "${connectorModule.descriptor.type}" discovered from ${source}`);
    }
    modules.set(connectorModule.descriptor.type, connectorModule);
  };

  if (existsSync(ADAPTERS_DIR)) {
    const files = readdirSync(ADAPTERS_DIR)
      .filter(isAdapterModuleFile)
      .sort((a, b) => a.localeCompare(b));

    for (const file of files) {
      const href = pathToFileURL(join(ADAPTERS_DIR, file)).href;
      const imported = await import(href);
      const connectorModule = (imported.connectorModule ?? imported.providerModule) as ConnectorModule | undefined;
      if (!connectorModule) {
        throw new Error(`FAIL_CLOSED: Connector adapter module "${file}" does not export connectorModule or providerModule`);
      }
      registerModule(connectorModule, file);
    }
  } else {
    for (const connectorModule of BUILTIN_ADAPTER_MODULES) {
      registerModule(connectorModule, `builtin:${connectorModule.descriptor.type}`);
    }
    logger.info('provider-registry', 'Adapter directory unavailable, using bundled connector modules', {
      adapterCount: BUILTIN_ADAPTER_MODULES.length,
    });
  }

  moduleCache = modules;
  return modules;
}

function sortCatalog(entries: ConnectorCatalogEntry[]): ConnectorCatalogEntry[] {
  return [...entries].sort((a, b) => a.type.localeCompare(b.type));
}

export async function getConnectorCatalog(): Promise<ConnectorCatalogEntry[]> {
  const modules = await loadConnectorModules();
  return sortCatalog([...modules.values()].map((module) => module.descriptor));
}

function buildDefaultLocalConnector(catalog: ConnectorCatalogEntry[]): ConnectorConfig {
  const localDescriptor = catalog.find((entry) => entry.type === 'local');
  if (!localDescriptor) {
    throw new Error('FAIL_CLOSED: No local connector adapter is registered');
  }

  return {
    id: 'local-fallback',
    type: 'local',
    label: 'Solomon Core',
    enabled: true,
    order: Number.MAX_SAFE_INTEGER,
    connectorType: localDescriptor.connectorType,
    authType: localDescriptor.defaultAuthType,
    model: localDescriptor.defaultModel,
    capabilities: [...localDescriptor.defaultCapabilities],
    endpointTemplates: {},
    auth: {},
    config: {},
    metadata: { systemManaged: true },
    timeoutMs: 20_000,
    retryPolicy: { maxAttempts: 1, backoffMs: 0 },
  };
}

async function instantiateAdapters(connectors: ConnectorConfig[]): Promise<ConnectorAdapter[]> {
  const modules = await loadConnectorModules();
  return connectors.map((connector) => {
    const module = modules.get(connector.type);
    if (!module) {
      throw new Error(`FAIL_CLOSED: Connector "${connector.id}" references unsupported adapter "${connector.type}"`);
    }
    return module.createAdapter(connector);
  });
}

export async function getRuntimeConnectorConfig(): Promise<RuntimeConnectorConfig> {
  if (runtimeConfigCache) return runtimeConfigCache;
  runtimeConfigCache = readRuntimeConnectorConfig(await getConnectorCatalog());
  return runtimeConfigCache;
}

export async function getConfiguredConnectors(): Promise<ConnectorConfig[]> {
  return (await getRuntimeConnectorConfig()).connectors;
}

export async function getEnabledConnectors(): Promise<ConnectorConfig[]> {
  return (await getConfiguredConnectors()).filter((connector) => connector.enabled);
}

export async function getDefaultLocalProvider(): Promise<ConnectorAdapter> {
  if (defaultLocalAdapterCache) return defaultLocalAdapterCache;

  const modules = await loadConnectorModules();
  const localModule = modules.get('local');
  if (!localModule) {
    throw new Error('FAIL_CLOSED: Local connector adapter module is not registered');
  }

  defaultLocalAdapterCache = localModule.createAdapter(buildDefaultLocalConnector(await getConnectorCatalog()));
  return defaultLocalAdapterCache;
}

export async function createConnectorAdapter(input: ConnectorInput): Promise<ConnectorAdapter> {
  const catalog = await getConnectorCatalog();
  const connector = assertValidConnectorCollection([input], catalog)[0];
  const adapters = await instantiateAdapters([connector]);
  return adapters[0];
}

export async function getConnectors(): Promise<ConnectorAdapter[]> {
  if (adapterCache) return adapterCache;

  const enabledConnectors = await getEnabledConnectors();
  if (enabledConnectors.length === 0) {
    adapterCache = [];
    return adapterCache;
  }

  adapterCache = await instantiateAdapters(enabledConnectors);
  return adapterCache;
}

export async function getProviderCatalog(): Promise<ProviderCatalogEntry[]> {
  return getConnectorCatalog();
}

export async function getProviders(): Promise<ProviderAdapter[]> {
  return getConnectors();
}

export async function getProvider(): Promise<ProviderAdapter> {
  const connectors = await getConnectors();
  if (connectors.length === 0) return getDefaultLocalProvider();
  return connectors[0];
}

export async function getProviderName(): Promise<string> {
  const connectors = await getEnabledConnectors();
  const reasoningConnectors = connectors.filter((connector) => connector.capabilities.includes('text_generation'));
  if (reasoningConnectors.length === 0) return 'local';
  if (reasoningConnectors.length === 1) return reasoningConnectors[0].type;
  return 'multi';
}

export async function testConnectorDefinition(
  input: ProviderConnectorInput,
  existingConnectors: ProviderConnectorConfig[] = [],
): Promise<ProviderHealthResult> {
  const catalog = await getConnectorCatalog();
  const connector = assertValidConnectorCollection([input], catalog, existingConnectors)[0];
  if (!connectorAllowedByNetworkPolicy(connector)) {
    return buildPolicyBlockedHealth(
      connector,
      networkPolicyBlockMessage(connector, process.env, 'connector test'),
    );
  }
  const adapters = await instantiateAdapters([connector]);
  return normalizeConnectorHealthResult(await adapters[0].isAvailable());
}

export async function getConnectorHealthById(
  connectors?: ProviderConnectorConfig[],
): Promise<Map<string, ProviderHealthResult>> {
  const generation = observationGeneration;
  const targetConnectors = (connectors ?? await getConfiguredConnectors()).filter((connector) => connector.enabled);
  const adapters = await instantiateAdapters(targetConnectors);
  const map = new Map<string, ConnectorHealthResult>();
  for (const adapter of adapters) {
    if (!connectorAllowedByNetworkPolicy(adapter.connector)) {
      map.set(
        adapter.connector.id,
        buildPolicyBlockedHealth(
          adapter.connector,
          networkPolicyBlockMessage(adapter.connector, process.env, 'connector'),
        ),
      );
      continue;
    }
    try {
      map.set(adapter.connector.id, normalizeConnectorHealthResult(await adapter.isAvailable()));
    } catch (error) {
      logger.warn('provider-registry', `Health check failed for ${adapter.connector.id}`, error);
      map.set(adapter.connector.id, normalizeConnectorHealthResult({
        connectorId: adapter.connector.id,
        adapterType: adapter.connector.type,
        connectorType: adapter.connector.connectorType,
        connectorLabel: adapter.connector.label,
        providerId: adapter.connector.id,
        providerType: adapter.connector.type,
        providerLabel: adapter.connector.label,
        state: 'OFFLINE',
        checkedAt: new Date().toISOString(),
        message: error instanceof Error ? error.message : String(error),
      }));
    }
  }
  recordObservedConnectorHealth(map.values(), generation);
  return map;
}

export function resetProviderRegistry(): void {
  runtimeConfigCache = null;
  adapterCache = null;
  defaultLocalAdapterCache = null;
  moduleCache = null;
  observedHealth.clear();
  observationGeneration++;
  noteRuntimeStatusChanged();
}

export type { ConnectorAdapter, ConnectorCatalogEntry, ProviderModule };
