import { logger } from '../../utils/logging.js';
import { assertOutboundChannelAllowed } from '../../runtime/network-policy.js';
import { assertNoBiometricEgress } from '../../runtime/egress-firewall.js';
import type { ConnectorCapability, ProviderAdapter, ProviderModule, ProviderRunContext } from '../contracts.js';
import { normalizeProviderError } from '../contracts.js';
import { buildAuthHeaders } from '../http-auth.js';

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

const customHeaderFields = [
  {
    key: 'headerName',
    label: 'Header Name',
    secret: false,
    required: true,
    placeholder: 'x-webhook-secret',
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
  type: 'generic-webhook',
  connectorType: 'webhook',
  label: 'Generic Webhook',
  description: 'Outbound webhook connector for governed notifications and future action hooks.',
  defaultModel: 'n/a',
  supportsModel: false,
  supportsEndpoint: true,
  supportsBaseUrl: true,
  defaultAuthType: 'none',
  allowedAuthTypes: ['none', 'bearer_token', 'custom_header'],
  capabilities: {
    declared: ['custom_action', 'record_write'],
    textGeneration: false,
    structuredJson: false,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: null,
  },
  defaultCapabilities: ['custom_action'],
  supportedCapabilities: ['custom_action', 'record_write'],
  authFields: [],
  authFieldMap: {
    none: [],
    bearer_token: bearerFields,
    custom_header: customHeaderFields,
  },
  configFields: [
    {
      key: 'httpMethod',
      label: 'HTTP Method',
      type: 'text',
      required: false,
      placeholder: 'POST',
      description: 'Method used when delivering the webhook.',
    },
  ],
  routeFields: [
    {
      key: 'deliveryPath',
      label: 'Delivery Path',
      type: 'text',
      required: false,
      placeholder: '/hooks/events',
      description: 'Optional path appended to the base URL.',
    },
    {
      key: 'healthPath',
      label: 'Health Path',
      type: 'text',
      required: false,
      placeholder: '/health',
      description: 'Optional health route. Without one, configuration remains unverified and cannot prove readiness.',
    },
  ],
  metadataFields: [],
  healthCheckDescription: 'HTTP health probe when configured; structural configuration alone remains unverified.',
} as const;

function joinUrl(baseUrl: string, path: string): string {
  if (!path) return baseUrl;
  return new URL(path, baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`).toString();
}

function normalizeMethod(raw: unknown): string {
  const value = typeof raw === 'string' && raw.trim() ? raw.trim().toUpperCase() : 'POST';
  return ['POST', 'PUT', 'PATCH'].includes(value) ? value : 'POST';
}

class GenericWebhookAdapter implements ProviderAdapter {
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
        message: 'Webhook connector base URL is not configured',
      };
    }

    const healthPath = this.connector.endpointTemplates.healthPath ?? '';
    if (!healthPath) {
      return {
        connectorId: this.connector.id,
        adapterType: this.connector.type,
        connectorType: this.connector.connectorType,
        connectorLabel: this.connector.label,
        providerId: this.connector.id,
        providerType: this.connector.type,
        providerLabel: this.connector.label,
        state: 'CONFIGURED_UNVERIFIED' as const,
        checkedAt: new Date().toISOString(),
        message: 'Webhook configuration is present, but no health route is configured; readiness is CONFIGURED_UNVERIFIED until a live probe succeeds',
        issueKind: 'unknown' as const,
        displayLabel: 'Configured, unverified',
        temporary: false,
        nextActionPlain: 'Configure a health route and run a successful live connector test before activation.',
      };
    }

    const url = joinUrl(this.connector.baseUrl, healthPath);
    const start = Date.now();
    try {
      const response = await fetch(url, {
        method: 'GET',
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
        message: response.ok ? `Webhook health route reachable (${response.status})` : `Webhook health route returned ${response.status}`,
        latencyMs: Date.now() - start,
      };
    } catch (error) {
      logger.warn('connector-webhook', 'Health check failed', error);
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
      throw new Error('FAIL_CLOSED: Webhook connector execution requires a base URL');
    }

    const url = joinUrl(this.connector.baseUrl, this.connector.endpointTemplates.deliveryPath ?? '');
    // Egress gate: a generic webhook is an arbitrary operator-configured host — hold it to
    // the same network policy + approved-channel check as every other outbound line, so
    // customer data can only leave here when the 'webhook' channel is explicitly approved.
    assertOutboundChannelAllowed('webhook', url);
    // Biometric backstop: like the generic REST adapter, this webhook's own fetch bypasses
    // the connector transport funnel, so the biometric guard must sit on the outbound body
    // itself. A voiceprint is irrevocable PII with no permitted egress lane on any channel.
    assertNoBiometricEgress('webhook', context.payload, { reason: `generic webhook connector ${this.connector.id}` });
    const method = normalizeMethod(this.connector.config.httpMethod);
    const start = Date.now();

    try {
      const response = await fetch(url, {
        method,
        headers: {
          'Content-Type': 'application/json',
          ...buildAuthHeaders(this.connector),
        },
        body: JSON.stringify(context.payload ?? {}),
      });

      const text = await response.text();
      if (!response.ok) {
        throw new Error(`Webhook returned ${response.status}: ${text.slice(0, 120)}`);
      }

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
          payloadKind: 'ack',
          normalizedPayload: {
            delivered: true,
            responseStatus: response.status,
            responsePreview: text.slice(0, 200),
          },
          integrityFlags: ['WEBHOOK_DELIVERED'],
          executionMetadata: { latencyMs, httpStatus: response.status },
        },
      };
    } catch (error) {
      const normalized = normalizeProviderError(error, 'webhook_request_failed', true);
      throw new Error(`FAIL_CLOSED: ${normalized.message}`);
    }
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new GenericWebhookAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;
