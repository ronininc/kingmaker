import type { EnrichedContext } from '../../../contracts/types.js';
import { selectConnectors } from '../providers/connector-router.js';
import { logger } from '../utils/logging.js';

type NormalizedRecordsPayload = {
  rowCount?: number;
  rows?: Array<Record<string, unknown>>;
  latestRow?: Record<string, unknown> | null;
  latestNumericMetrics?: Record<string, number>;
  averageNumericMetrics?: Record<string, number>;
  contextNamespace?: string;
};

function namespaceFor(connectorId: string, explicit: unknown): string {
  const candidate = typeof explicit === 'string' && explicit.trim() ? explicit.trim() : connectorId;
  return candidate.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'storage';
}

export async function enrichFromConfiguredStorageConnectors(
  tenantId: string,
  userId: string,
  query: string,
  framework: string,
): Promise<EnrichedContext> {
  const routing = await selectConnectors({ capability: 'analytics_query' });
  const eligible = routing.matched.filter((adapter) => adapter.connector.config.contextEnabled === true);

  if (eligible.length === 0) {
    return { sources: [], customFields: {} };
  }

  const sources: EnrichedContext['sources'] = [];
  const customFields: Record<string, unknown> = {};

  for (const adapter of eligible) {
    try {
      const result = await adapter.execute({
        intent: 'lookup',
        capability: 'analytics_query',
        payload: {
          tenantId,
          userId,
          subjectUserId: userId,
          framework,
          queryText: query,
          limit: 25,
        },
        requireStructuredJson: false,
        requireToolCalling: false,
        allowImageInput: false,
        allowStreaming: false,
      });

      const payload = (result.normalized.normalizedPayload ?? {}) as NormalizedRecordsPayload;
      const namespace = namespaceFor(adapter.connector.id, payload.contextNamespace);
      const rowCount = typeof payload.rowCount === 'number' ? payload.rowCount : Array.isArray(payload.rows) ? payload.rows.length : 0;

      sources.push({
        name: adapter.connector.label,
        fetchedAt: new Date().toISOString(),
        success: true,
        data: {
          rowCount,
          latestRow: payload.latestRow ?? null,
          latestNumericMetrics: payload.latestNumericMetrics ?? {},
          averageNumericMetrics: payload.averageNumericMetrics ?? {},
        },
      });

      customFields[`storage_${namespace}_row_count`] = rowCount;
      if (payload.latestRow) customFields[`storage_${namespace}_latest_row`] = payload.latestRow;
      if (payload.latestNumericMetrics) customFields[`storage_${namespace}_latest_numeric`] = payload.latestNumericMetrics;
      if (payload.averageNumericMetrics) customFields[`storage_${namespace}_average_numeric`] = payload.averageNumericMetrics;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn('connector-storage', `Storage enrichment failed for ${adapter.connector.id}`, error);
      sources.push({
        name: adapter.connector.label,
        fetchedAt: new Date().toISOString(),
        success: false,
        data: {},
        errorMessage: message,
      });
    }
  }

  return { sources, customFields };
}

