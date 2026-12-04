import type { ProviderAdapter, ProviderModule, ProviderRunContext } from '../contracts.js';
import { buildProviderFailure } from '../contracts.js';
import { perplexityDescriptor } from '../perplexity/config.js';
import { executePerplexityRetrieval, shouldUsePerplexityForRequest } from '../perplexity/execute.js';
import { postPerplexityEnvelope } from '../perplexity/client.js';

function unavailable(connector: Parameters<ProviderModule['createAdapter']>[0], message: string, state: 'DEGRADED' | 'OFFLINE' = 'DEGRADED') {
  return {
    connectorId: connector.id,
    adapterType: connector.type,
    connectorType: connector.connectorType,
    connectorLabel: connector.label,
    providerId: connector.id,
    providerType: connector.type,
    providerLabel: connector.label,
    state,
    checkedAt: new Date().toISOString(),
    message,
  };
}

class PerplexityAdapter implements ProviderAdapter {
  constructor(
    public connector: Parameters<ProviderModule['createAdapter']>[0],
    public descriptor: ProviderModule['descriptor'],
  ) {}

  supportsCapability(capability: string): boolean {
    return capability === 'retrieval';
  }

  async isAvailable() {
    const apiKey = this.connector.auth.apiKey?.trim();
    if (!apiKey) return unavailable(this.connector, 'Perplexity API key is not configured');
    if (!apiKey.startsWith('pplx-')) return unavailable(this.connector, 'Perplexity API key format is invalid');
    try {
      const result = await postPerplexityEnvelope(this.connector, {
        model: this.connector.model || 'sonar',
        temperature: 0,
        messages: [
          { role: 'system', content: 'Return only {"summary":"ok","confidence":0.5,"keyDrivers":[],"uncertaintyStatement":"ok","contradictions":[],"sources":[]}' },
          { role: 'user', content: 'health ping' },
        ],
      });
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
        message: 'Perplexity connector reachable',
        latencyMs: result.latencyMs,
      };
    } catch (error) {
      return unavailable(this.connector, error instanceof Error ? error.message : String(error), 'OFFLINE');
    }
  }

  async execute(context: ProviderRunContext) {
    if (context.capability !== 'retrieval') {
      throw buildProviderFailure('perplexity_capability_blocked', 'Perplexity is retrieval-only and cannot act as a final decision engine');
    }
    if (!context.request || !shouldUsePerplexityForRequest(context.request)) {
      throw buildProviderFailure('perplexity_route_rejected', 'Solomon did not authorize external retrieval for this request');
    }
    return executePerplexityRetrieval(this.connector, this.descriptor, context);
  }
}

export const connectorModule: ProviderModule = {
  descriptor: perplexityDescriptor,
  createAdapter(connector) {
    return new PerplexityAdapter(connector, perplexityDescriptor);
  },
};

export const providerModule = connectorModule;

