import type { ConnectorCapability, ProviderAdapter, ProviderModule, ProviderRunContext } from '../contracts.js';

type Primitive = string | number | boolean | null;
type FlatRecord = Record<string, Primitive>;

const descriptor = {
  type: 'file-ingest',
  connectorType: 'file_ingest',
  label: 'Structured File Ingest',
  description: 'Deterministic JSON and CSV parsing lane for operational data ingestion without LLM dependency.',
  defaultModel: 'n/a',
  supportsModel: false,
  supportsEndpoint: false,
  supportsBaseUrl: false,
  defaultAuthType: 'none',
  allowedAuthTypes: ['none'],
  capabilities: {
    declared: ['file_parse', 'retrieval'],
    textGeneration: false,
    structuredJson: false,
    toolCalling: false,
    imageInput: false,
    streaming: false,
    contextWindow: null,
  },
  defaultCapabilities: ['file_parse'],
  supportedCapabilities: ['file_parse', 'retrieval'],
  authFields: [],
  authFieldMap: { none: [] },
  configFields: [],
  routeFields: [],
  metadataFields: [],
  healthCheckDescription: 'Local deterministic parser health check.',
} as const;

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function isPrimitive(value: unknown): value is Primitive {
  return value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function normalizePrimitive(value: unknown): Primitive {
  if (value === null) return null;
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new Error('FAIL_CLOSED: Non-finite numeric value is not allowed in file ingestion');
    }
    return value;
  }
  if (typeof value === 'boolean') return value;
  throw new Error(`FAIL_CLOSED: Unsupported ingestion value type "${typeof value}"`);
}

function flattenRecord(input: unknown, prefix = ''): FlatRecord {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('FAIL_CLOSED: File ingest records must be JSON objects');
  }

  const record: FlatRecord = {};
  const entries = Object.entries(input as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  for (const [key, value] of entries) {
    const field = prefix ? `${prefix}.${key}` : key;
    if (Array.isArray(value)) {
      throw new Error(`FAIL_CLOSED: Arrays are not supported in field "${field}"`);
    }
    if (value && typeof value === 'object') {
      Object.assign(record, flattenRecord(value, field));
      continue;
    }
    if (!isPrimitive(value)) {
      throw new Error(`FAIL_CLOSED: Unsupported ingestion field "${field}"`);
    }
    record[field] = normalizePrimitive(value);
  }
  return record;
}

function parseJsonPayload(payload: unknown): unknown[] {
  if (typeof payload === 'string') {
    try {
      return parseJsonPayload(JSON.parse(payload));
    } catch (error) {
      throw new Error(`FAIL_CLOSED: Invalid JSON payload: ${(error as Error).message}`);
    }
  }
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const objectValue = payload as Record<string, unknown>;
    if (Array.isArray(objectValue.records)) return objectValue.records;
    return [payload];
  }
  throw new Error('FAIL_CLOSED: JSON ingest payload must be an object or array of objects');
}

function parseCsvRows(raw: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentValue = '';
  let inQuotes = false;

  for (let index = 0; index < raw.length; index++) {
    const char = raw[index];
    const next = raw[index + 1];

    if (char === '"') {
      if (inQuotes && next === '"') {
        currentValue += '"';
        index += 1;
      } else {
        inQuotes = !inQuotes;
      }
      continue;
    }

    if (!inQuotes && char === ',') {
      currentRow.push(currentValue);
      currentValue = '';
      continue;
    }

    if (!inQuotes && (char === '\n' || char === '\r')) {
      if (char === '\r' && next === '\n') index += 1;
      currentRow.push(currentValue);
      currentValue = '';
      if (currentRow.some((field) => field.trim().length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      continue;
    }

    currentValue += char;
  }

  currentRow.push(currentValue);
  if (currentRow.some((field) => field.trim().length > 0)) {
    rows.push(currentRow);
  }

  if (inQuotes) {
    throw new Error('FAIL_CLOSED: CSV payload contains unmatched quotes');
  }

  return rows;
}

function parseCsvPayload(payload: unknown): unknown[] {
  const raw = asTrimmedString(payload);
  if (!raw) {
    throw new Error('FAIL_CLOSED: CSV ingest payload is empty');
  }

  const rows = parseCsvRows(raw);
  if (rows.length < 2) {
    throw new Error('FAIL_CLOSED: CSV ingest payload must include a header row and at least one record');
  }

  const header = rows[0].map((field) => field.trim());
  if (header.some((field) => !field)) {
    throw new Error('FAIL_CLOSED: CSV header fields must be non-empty');
  }

  return rows.slice(1).map((row, rowIndex) => {
    if (row.length !== header.length) {
      throw new Error(`FAIL_CLOSED: CSV row ${rowIndex + 2} has ${row.length} fields but expected ${header.length}`);
    }

    const record: Record<string, Primitive> = {};
    for (let index = 0; index < header.length; index++) {
      const value = row[index]?.trim() ?? '';
      if (value === '') {
        record[header[index]] = null;
      } else if (/^(true|false)$/i.test(value)) {
        record[header[index]] = value.toLowerCase() === 'true';
      } else if (/^-?\d+(\.\d+)?$/.test(value)) {
        record[header[index]] = Number(value);
      } else {
        record[header[index]] = value;
      }
    }
    return record;
  });
}

function parseStructuredPayload(payload: unknown): { format: 'json' | 'csv'; records: FlatRecord[] } {
  const format = (payload && typeof payload === 'object' && !Array.isArray(payload) && typeof (payload as Record<string, unknown>).format === 'string'
    ? (payload as Record<string, unknown>).format
    : 'json') as 'json' | 'csv';
  const rawPayload = payload && typeof payload === 'object' && !Array.isArray(payload) && 'payload' in (payload as Record<string, unknown>)
    ? (payload as Record<string, unknown>).payload
    : payload;

  const records = (format === 'csv' ? parseCsvPayload(rawPayload) : parseJsonPayload(rawPayload))
    .map((record) => flattenRecord(record));

  if (records.length === 0) {
    throw new Error('FAIL_CLOSED: File ingest produced zero records');
  }

  return { format, records };
}

class FileIngestAdapter implements ProviderAdapter {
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
      message: 'Deterministic file parser available',
      latencyMs: 0,
    };
  }

  async execute(context: ProviderRunContext) {
    const start = Date.now();
    const parsed = parseStructuredPayload(context.payload);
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
        normalizedPayload: {
          format: parsed.format,
          records: parsed.records,
          recordCount: parsed.records.length,
        },
        integrityFlags: ['DETERMINISTIC_FILE_PARSE'],
        executionMetadata: { latencyMs },
      },
    };
  }
}

export const connectorModule: ProviderModule = {
  descriptor,
  createAdapter(connector) {
    return new FileIngestAdapter(connector, descriptor);
  },
};

export const providerModule = connectorModule;

