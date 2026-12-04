import { logger } from '../../utils/logging.js';
import { assertOutboundChannelAllowed } from '../../runtime/network-policy.js';
import { assertNoBiometricEgress } from '../../runtime/egress-firewall.js';
import type { ConnectorCapability, ProviderAdapter, ProviderModule, ProviderRunContext } from '../contracts.js';
import { normalizeProviderError } from '../contracts.js';
import { buildAuthHeaders } from '../http-auth.js';

const apiKeyFields = [
  {
    key: 'apiKey',
    label: 'API Key',
    secret: true,
    required: true,
    placeholder: 'api-key',
    description: 'API key value sent in a request header.',
  },
  {
    key: 'headerName',
    label: 'API Key Header',
    secret: false,
    required: false,
    placeholder: 'x-api-key',
    description: 'Header name used when sending the API key.',
  },
] as const;

const bearerFields = [
  {
    key: 'token',
    label: 'Bearer Token',
    secret: true,
    required: true,
    placeholder: 'token',
    description: 'Bearer token sent in the Authorization header.',
  },
] as const;

const basicFields = [
  {
    key: 'username',
    label: 'Username',
    secret: false,
    required: true,
    placeholder: 'username',
    description: 'Basic auth username.',
  },
  {
    key: 'password',
    label: 'Password',
    secret: true,
    required: true,
    placeholder: 'password',
    description: 'Basic auth password.',
  },
] as const;

const customHeaderFields = [
  {
    key: 'headerName',
    label: 'Header Name',
    secret: false,
    required: true,
    placeholder: 'x-service-token',
    description: 'Custom header name.',
  },
  {
    key: 'headerValue',
    label: 'Header Value',
    secret: true,
    required: true,
    placeholder: 'secret',
    description: 'Custom header value.',
  },
] as const;

const descriptor = {
  type: 'generic-rest',
  connectorType: 'rest',
  label: 'Generic REST API',
  description: 'Universal REST connector for record lookups, analytics queries, and governed external API reads or writes.',
  defaultModel: 'n/a',
  supportsModel: false,
  supportsEndpoint: true,
  supportsBaseUrl: true,
  defaultAuthType: 'none',
  allowedAuthTypes: ['none', 'api_key', 'bearer_token', 'basic_auth', 'custom_header'],
  capabilities: {
    declared: ['record_lookup', 'record_write', 'analytics_query', 'retrieval', 'custom_action'],
    textGeneration: false,
    structuredJson: false,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: null,
  },
  defaultCapabilities: ['record_lookup'],
  supportedCapabilities: ['record_lookup', 'record_write', 'analytics_query', 'retrieval', 'custom_action'],
  authFields: [],
  authFieldMap: {
    none: [],
    api_key: apiKeyFields,
    bearer_token: bearerFields,
    basic_auth: basicFields,
    custom_header: customHeaderFields,
  },
  configFields: [
    {
      key: 'httpMethod',
      label: 'HTTP Method',
      type: 'text',
      required: false,
      placeholder: 'GET',
      description: 'Method used for the primary request route.',
    },
    {
      key: 'healthMethod',
      label: 'Health Method',
      type: 'text',
      required: false,
      placeholder: 'GET',
      description: 'Method used for the health route.',
    },
  ],
  routeFields: [
    {
      key: 'requestPath',
      label: 'Request Path',
      type: 'text',
      required: false,
      placeholder: '/v1/resource',
      description: 'Primary route path used when this connector executes.',
    },
    {
      key: 'healthPath',
      label: 'Health Path',
      type: 'text',
      required: false,
      placeholder: '/health',
      description: 'Optional health check path. Defaults to the base URL when empty.',
    },
  ],
  metadataFields: [
    {
      key: 'responseRoot',
      label: 'Response Root',
      type: 'text',
      required: false,
      placeholder: 'data.items',
      description: 'Optional dot-path used to extract the primary payload from JSON responses.',
    },
  ],
  healthCheckDescription: 'HTTP probe using the configured health path or base URL.',
} as const;

function normalizeMethod(raw: unknown, fallback: string): string {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim().toUpperCase() : fallback;
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(value) ? value : fallback;
}

function joinUrl(baseUrl: string, path: string): string {
  if (!path) return baseUrl;
  return new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
}

function responseAtPath(payload: unknown, dotPath: string | undefined): unknown {
  if (!dotPath || !payload || typeof payload !== 'object') return payload;
  return dotPath.split('.').reduce<unknown>((current, part) => {
    if (!current || typeof current !== 'object') return undefined;
    return (current as Record<string, unknown>)[part];
  }, payload);
}

function inferPayloadKind(capability: ConnectorCapability): 'records' | 'ack' | 'custom' {
  if (capability === 'record_lookup' || capability === 'analytics_query' || capability === 'retrieval') {
    return 'records';
  }
  if (capability === 'record_write') return 'ack';
  return 'custom';
}

class GenericRestAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  supportsCapability(capability: ConnectorCapability): boolean {
    return this.connector.capabilities.includes(capability);
  }

  async isAvailable() {
    if (!this.connector.baseUrl) {
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'DEGRADED' as const,
        checkedAt: new Date().toISOString(),
        message: 'REST connector base URL is not configured',
      };
    }

    const method = normalizeMethod(this.connector.config.healthMethod, 'GET');
    const url = joinUrl(this.connector.baseUrl, this.connector.endpointTemplates.healthPath ?? '');
    const start = Date.now();

    try {
      const response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
          ...buildAuthHeaders(this.connector),
        },
      });

      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: response.ok ? 'ACTIVE' : 'OFFLINE',
        checkedAt: new Date().toISOString(),
        message: response.ok ? `REST connector reachable (${response.status})` : `REST health probe returned ${response.status}`,
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      logger.warn('connector-rest', 'Health check failed', error);
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'OFFLINE' as const,
        checkedAt: new Date().toISOString(),
        message: error instanceof Error ? error.message : String(error),
        latencyMs: Date.now() - start,
      };
    }
  }

  async execute(context: ProviderRunContext) {
    if (!this.connector.baseUrl) {
      throw new Error('FAIL_CLOSED: REST connector execution requires a base URL');
    }

    const routePath = context.routeKey
      ? this.connector.endpointTemplates[context.routeKey]
      : this.connector.endpointTemplates.requestPath;
    if (!routePath) {
      throw new Error('FAIL_CLOSED: REST connector requires requestPath or explicit routeKey before execution');
    }

    const method = normalizeMethod(this.connector.config.httpMethod, 'GET');
    const url = joinUrl(this.connector.baseUrl, routePath);
    // Egress gate: a generic REST connector is an arbitrary operator-configured host —
    // hold it to the same network policy + approved-channel check as every other outbound
    // line, so customer data can only leave when the 'rest' channel is explicitly approved.
    assertOutboundChannelAllowed('rest', url);
    // Biometric backstop: this adapter's own fetch never passes through the connector
    // transport funnel (executeConnectorTransport), where assertNoBiometricEgress guards
    // the merchant lanes — so a voiceprint in the outbound body would leave here unchecked.
    // A biometric has no egress lane on ANY channel; guard the payload right at the wire.
    assertNoBiometricEgress('rest', context.payload, { reason: `generic REST connector ${this.connector.id}` });
    const start = Date.now();

    try {
      const response = await fetch(url, {
        method,
        headers: {
          Accept: 'application/json, text/plain;q=0.9, */*;q=0.8',
          'Content-Type': 'application/json',
          ...buildAuthHeaders(this.connector),
        },
        ...(context.payload !== undefined && method !== 'GET' && method !== 'HEAD'
          ? { body: JSON.stringify(context.payload) }
          : {}),
      });

      const rawText = await response.text();
      const parsed = rawText ? (() => {
        try {
          return JSON.parse(rawText);
        } catch {
          return rawText;
        }
      })() : null;

      if (!response.ok) {
        throw new Error(`REST connector returned ${response.status}`);
      }

      const normalizedPayload = responseAtPath(parsed, typeof this.connector.metadata.responseRoot === 'string'
        ? this.connector.metadata.responseRoot
        : undefined);
      const latencyMs = Date.now() - start;

      return {
        connectorId: this.connector.id,
        connectorType: this.connector.type,
        connectorRuntimeType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerLabel: this.connector.label,
        capabilities: this.descriptor.capabilities,
        capabilityUsed: context.capability,
        usage: { latencyMs, httpStatus: response.status },
        normalized: {
          sourceConnectorId: this.connector.id,
          sourceConnectorType: this.connector.type,
          sourceConnectorRuntimeType: this.connector.connectorType,
          sourceConnectorLabel: this.connector.label,
          capabilityUsed: context.capability,
          payloadKind: inferPayloadKind(context.capability),
          normalizedPayload,
          integrityFlags: ['REST_NORMALIZED'],
          executionMetadata: { latencyMs, httpStatus: response.status },
        },
      };
    } catch (error) {
      const normalized = normalizeProviderError(error, 'rest_request_failed', true);
      throw new Error(`FAIL_CLOSED: ${normalized.message}`);
    }
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new GenericRestAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;

