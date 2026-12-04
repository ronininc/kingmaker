import { ingestPersonalData, summarizePersonalData } from '../../storage/personal-data.js';
import type { ConnectorCapability, ProviderAdapter, ProviderModule, ProviderRunContext } from '../contracts.js';

const descriptor = {
  type: 'personal-data-server',
  connectorType: 'internal_service',
  label: 'Personal Data Server',
  description: 'Append-only historical record store exposed as a deterministic internal connector.',
  defaultModel: 'n/a',
  supportsModel: false,
  supportsEndpoint: false,
  supportsBaseUrl: false,
  defaultAuthType: 'none',
  allowedAuthTypes: ['none'],
  capabilities: {
    declared: ['record_lookup', 'record_write', 'analytics_query', 'retrieval'],
    textGeneration: false,
    structuredJson: false,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: null,
  },
  defaultCapabilities: ['record_lookup', 'analytics_query'],
  supportedCapabilities: ['record_lookup', 'record_write', 'analytics_query', 'retrieval'],
  authFields: [],
  authFieldMap: { none: [] },
  configFields: [],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'Internal storage-backed service check.',
} as const;

class PersonalDataServerAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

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
      message: 'Personal data server is available',
      latencyMs: 0,
    };
  }

  async execute(context: ProviderRunContext) {
    const start = Date.now();
    if (context.intent === 'ingest') {
      const payload = context.payload as {
        tenantId: string;
        subjectUserId?: string;
        sourceLabel: string;
        schemaName?: string;
        format: 'json' | 'csv';
        payload: unknown;
      };
      const result = ingestPersonalData(payload);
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
          payloadKind: 'ack',
          normalizedPayload: result,
          integrityFlags: ['APPEND_ONLY_PERSONAL_DATA'],
          executionMetadata: { latencyMs },
        },
      };
    }

    const payload = context.payload as {
      tenantId: string;
      subjectUserId?: string;
      limit?: number;
    };
    const summary = summarizePersonalData(payload.tenantId, payload.subjectUserId, payload.limit);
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
        payloadKind: 'records',
        normalizedPayload: summary,
        integrityFlags: ['APPEND_ONLY_PERSONAL_DATA'],
        executionMetadata: { latencyMs },
      },
    };
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new PersonalDataServerAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;

