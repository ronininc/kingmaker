import { LocalProvider } from '../local.js';
import type { ConnectorCapability, ProviderAdapter, ProviderModule, ProviderRunContext } from '../contracts.js';

const descriptor = {
  type: 'local',
  connectorType: 'internal_service',
  label: 'Solomon Core',
  description: 'Deterministic local governance engine with no external network dependency.',
  defaultModel: 'solomon-core-v1',
  supportsModel: false,
  supportsEndpoint: false,
  supportsBaseUrl: false,
  defaultAuthType: 'none',
  allowedAuthTypes: ['none'],
  capabilities: {
    declared: ['text_generation', 'structured_json'],
    textGeneration: true,
    structuredJson: true,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: null,
  },
  defaultCapabilities: ['text_generation', 'structured_json'],
  supportedCapabilities: ['text_generation', 'structured_json'],
  authFields: [],
  authFieldMap: { none: [] },
  configFields: [],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'Built-in deterministic runtime health check.',
} as const;

class LocalAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  async isAvailable() {
    return {
      connectorId: this.connector.id,
      adapterType: this.connector.type,
      connectorType: this.connector.connectorType,
      connectorLabel: this.connector.label,
      providerId: this.connector.id,
      providerType: this.connector.type,
      providerLabel: this.connector.label,
      state: 'ACTIVE' as const,
      checkedAt: new Date().toISOString(),
      message: 'Deterministic local runtime available',
      latencyMs: 0,
    };
  }

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  async execute(context: ProviderRunContext) {
    const start = Date.now();
    const localProvider = new LocalProvider();
    if (!context.request) {
      throw new Error('FAIL_CLOSED: Local connector execution requires a decision request');
    }
    const result = await localProvider.runStructuredReasoning(context.request);
    const latencyMs = Date.now() - start;

    return {
      connectorId: this.connector.id,
      connectorType: this.connector.type,
      connectorRuntimeType: this.connector.connectorType,
      connectorLabel: this.connector.label,
      providerLabel: this.connector.label,
      capabilities: this.descriptor.capabilities,
      capabilityUsed: context.capability,
      usage: { latencyMs },
      normalized: {
        sourceConnectorId: this.connector.id,
        sourceConnectorType: this.connector.type,
        sourceConnectorRuntimeType: this.connector.connectorType,
        sourceConnectorLabel: this.connector.label,
        capabilityUsed: context.capability,
        payloadKind: 'reasoning',
        normalizedPayload: result,
        confidence: result.confidence,
        integrityFlags: ['DETERMINISTIC_LOCAL_RUNTIME'],
        executionMetadata: { latencyMs },
      },
      result: {
        ...result,
        providerDisplayName: this.connector.label,
        rawModel: this.connector.model || descriptor.defaultModel,
      },
    };
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new LocalAdapter(
      {
        ...connector,
        model: connector.model || descriptor.defaultModel,
      },
      descriptor,
    );
  },
};

export const providerModule = connectorModule;

