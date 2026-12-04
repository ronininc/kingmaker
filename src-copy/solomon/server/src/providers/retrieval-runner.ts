import type { DecisionRequest, EnrichedContext } from '../../../contracts/types.js';
import type { ProviderExecutionEntry } from './contracts.js';
import { selectConnectors } from './connector-router.js';
import { normalizeHealthState } from './fan-out-shared.js';
import type { PerplexityRetrievalPayload } from './perplexity/client.js';
import { resolvePerplexityRoutingMode } from './perplexity/execute.js';
import { logger } from '../utils/logging.js';

export interface GovernedRetrievalResult {
  retrieval: PerplexityRetrievalPayload | null;
  execution: ProviderExecutionEntry[];
  enrichedContext: EnrichedContext;
}

function entry(
  connector: {
    id: string;
    type: string;
    connectorType: string;
    label: string;
    model: string;
  },
  status: ProviderExecutionEntry['status'],
  reason?: string,
  healthState?: ProviderExecutionEntry['healthState'],
  usage?: ProviderExecutionEntry['usage'],
): ProviderExecutionEntry {
  return {
    connectorId: connector.id,
    connectorType: connector.type,
    connectorRuntimeType: connector.connectorType as ProviderExecutionEntry['connectorRuntimeType'],
    connectorLabel: connector.label,
    providerId: connector.id,
    providerType: connector.type,
    providerLabel: connector.label,
    model: connector.model,
    capabilityUsed: 'retrieval',
    status,
    ...(reason ? { reason } : {}),
    ...(healthState ? { healthState } : {}),
    ...(usage ? { usage } : {}),
  };
}

export async function runGovernedRetrieval(
  request: DecisionRequest,
  enrichedContext: EnrichedContext,
): Promise<GovernedRetrievalResult> {
  const routingMode = resolvePerplexityRoutingMode(request);
  if (routingMode === 'disabled') {
    return { retrieval: null, execution: [], enrichedContext };
  }

  const selection = await selectConnectors({ capability: 'retrieval' });
  const perplexity = selection.matched.find((connector) => connector.connector.type === 'perplexity');
  const skippedPerplexity = selection.skipped.filter((item) => item.adapter.connector.type === 'perplexity');
  if (!perplexity) {
    if (routingMode === 'required') {
      const reason = skippedPerplexity[0]?.reason ?? 'Perplexity retrieval connector is not configured for this runtime.';
      throw new Error(`FAIL_CLOSED: Governed retrieval was required but Perplexity was unavailable: ${reason}`);
    }
    return {
      retrieval: null,
      execution: skippedPerplexity
        .map((item) => entry(item.adapter.connector, 'skipped', item.reason, normalizeHealthState(item.health?.state))),
      enrichedContext,
    };
  }

  try {
    const run = await perplexity.execute({
      intent: 'evaluate',
      capability: 'retrieval',
      request,
      enrichedContext,
      requireStructuredJson: true,
      requireToolCalling: false,
      allowImageInput: false,
      allowStreaming: false,
    });
    const retrieval = run.normalized.normalizedPayload as PerplexityRetrievalPayload;
    const nextContext: EnrichedContext = {
      ...enrichedContext,
      customFields: {
        ...enrichedContext.customFields,
        perplexity_summary: retrieval.summary,
        perplexity_uncertainty: retrieval.uncertaintyStatement,
        perplexity_sources: retrieval.sources.map((source) => source.domain).join(', '),
      },
      sources: [
        ...enrichedContext.sources,
        {
          name: perplexity.connector.label,
          fetchedAt: new Date().toISOString(),
          success: true,
          data: {
            summary: retrieval.summary,
            sourceCount: retrieval.sources.length,
            contradictionCount: retrieval.contradictions.length,
          },
        },
      ],
    };
    return {
      retrieval,
      execution: [entry(perplexity.connector, 'succeeded', 'Subordinate governed retrieval completed', 'ACTIVE', run.usage)],
      enrichedContext: nextContext,
    };
  } catch (error) {
    logger.warn('provider-perplexity', 'Governed retrieval failed', {
      routingMode,
      message: error instanceof Error ? error.message : String(error),
    });
    if (routingMode === 'required') {
      throw new Error(`FAIL_CLOSED: Governed retrieval failed: ${error instanceof Error ? error.message : String(error)}`);
    }
    return {
      retrieval: null,
      execution: [entry(
        perplexity.connector,
        'failed',
        error instanceof Error ? error.message : String(error),
        'FAILED',
      )],
      enrichedContext,
    };
  }
}

