import type { EnrichedContext } from '../../../contracts/types.js';
import { createSystemConnectorAdapter } from '../providers/system-connectors.js';

export async function enrichFromPersonalDataServer(
  tenantId: string,
  userId: string,
): Promise<EnrichedContext> {
  const connector = createSystemConnectorAdapter('personal-data-server', {
    id: 'personal-data-server-internal',
    label: 'Personal Data Server',
  });
  const result = await connector.execute({
    intent: 'lookup',
    capability: 'analytics_query',
    payload: { tenantId, subjectUserId: userId, limit: 25 },
    requireStructuredJson: false,
    requireToolCalling: false,
    allowImageInput: false,
    allowStreaming: false,
  });
  const summary = result.normalized.normalizedPayload as {
    totalRecords: number;
    sourceLabels: string[];
    schemaNames: string[];
    latestIngestionAt?: string;
    latestNumericMetrics: Record<string, number>;
    averageNumericMetrics: Record<string, number>;
    latestFields: Record<string, unknown>;
    recentRecords: Array<Record<string, unknown>>;
  };
  if (summary.totalRecords === 0) {
    return { sources: [], customFields: {} };
  }

  return {
    sources: [
      {
        name: 'personal-data-server',
        fetchedAt: new Date().toISOString(),
        success: true,
        data: {
          recordCount: summary.totalRecords,
          sourceLabels: summary.sourceLabels,
          schemaNames: summary.schemaNames,
          latestIngestionAt: summary.latestIngestionAt,
          latestNumericMetrics: summary.latestNumericMetrics,
          averageNumericMetrics: summary.averageNumericMetrics,
          latestFields: summary.latestFields,
          recentRecords: summary.recentRecords,
        },
      },
    ],
    customFields: {
      pds_record_count: summary.totalRecords,
      pds_source_labels: summary.sourceLabels,
      pds_schema_names: summary.schemaNames,
      ...(summary.latestIngestionAt ? { pds_latest_ingestion_at: summary.latestIngestionAt } : {}),
      pds_numeric_latest: summary.latestNumericMetrics,
      pds_numeric_average: summary.averageNumericMetrics,
      pds_latest_fields: summary.latestFields,
      pds_recent_records: summary.recentRecords,
    },
  };
}

