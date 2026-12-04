import type { LearningDataClassification } from '../../../contracts/types.js';
import { getBuildIdentity } from '../utils/build-identity.js';
import { getDb, withFailClosed } from './db.js';

type JsonRecord = Record<string, unknown>;

export interface RuntimeMetricRecord {
  id: string;
  metricName: string;
  metricScope: string;
  metricValue: number;
  classification: LearningDataClassification;
  dimensions: JsonRecord;
  createdAt: string;
}

export interface GlobalLearningRecord {
  id: string;
  classification: Extract<LearningDataClassification, 'NON_PROPRIETARY_GLOBAL' | 'EXPLICITLY_SHAREABLE'>;
  signalType: string;
  sourceArea: string;
  buildId: string;
  runtimeMode: string;
  payload: JsonRecord;
  createdAt: string;
}

const FORBIDDEN_KEYS = new Set([
  'tenantId',
  'userId',
  'query',
  'content',
  'text',
  'rawText',
  'extractedText',
  'storedPath',
  'filename',
  'fileName',
  'summary',
  'notes',
]);

let counter = 0;

function recordId(prefix: string): string {
  const ts = Date.now().toString(36);
  const seq = (++counter).toString(36).padStart(4, '0');
  return `${prefix}_${ts}_${seq}`;
}

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeValue(item)).filter((item) => item !== undefined);
  }
  if (value && typeof value === 'object') {
    const sanitized: JsonRecord = {};
    for (const [key, raw] of Object.entries(value as JsonRecord)) {
      if (FORBIDDEN_KEYS.has(key)) continue;
      const next = sanitizeValue(raw);
      if (next !== undefined) {
        sanitized[key] = next;
      }
    }
    return sanitized;
  }
  if (['string', 'number', 'boolean'].includes(typeof value) || value === null) {
    return value;
  }
  return undefined;
}

function sanitizePayload(payload: JsonRecord): JsonRecord {
  return sanitizeValue(payload) as JsonRecord;
}

export function recordRuntimeMetric(params: {
  metricName: string;
  metricScope: string;
  metricValue?: number;
  classification?: LearningDataClassification;
  dimensions?: JsonRecord;
}): RuntimeMetricRecord {
  const createdAt = new Date().toISOString();
  const record: RuntimeMetricRecord = {
    id: recordId('metric'),
    metricName: params.metricName,
    metricScope: params.metricScope,
    metricValue: Number.isFinite(params.metricValue) ? Number(params.metricValue) : 1,
    classification: params.classification ?? 'LOCAL_ONLY',
    dimensions: sanitizePayload(params.dimensions ?? {}),
    createdAt,
  };

  withFailClosed('recordRuntimeMetric', () => {
    getDb().prepare(`
      INSERT INTO runtime_metrics (id, metricName, metricScope, metricValue, classification, dimensionsJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.metricName,
      record.metricScope,
      record.metricValue,
      record.classification,
      JSON.stringify(record.dimensions),
      record.createdAt,
    );
  });

  return record;
}

export function recordGlobalLearningSignal(params: {
  classification?: Extract<LearningDataClassification, 'NON_PROPRIETARY_GLOBAL' | 'EXPLICITLY_SHAREABLE'>;
  signalType: string;
  sourceArea: string;
  payload: JsonRecord;
}): GlobalLearningRecord {
  const buildIdentity = getBuildIdentity();
  const createdAt = new Date().toISOString();
  const record: GlobalLearningRecord = {
    id: recordId('learn'),
    classification: params.classification ?? 'NON_PROPRIETARY_GLOBAL',
    signalType: params.signalType,
    sourceArea: params.sourceArea,
    buildId: buildIdentity.buildId,
    runtimeMode: buildIdentity.runtimeMode,
    payload: sanitizePayload(params.payload),
    createdAt,
  };

  withFailClosed('recordGlobalLearningSignal', () => {
    getDb().prepare(`
      INSERT INTO global_learning_records (id, classification, signalType, sourceArea, buildId, runtimeMode, payloadJson, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.id,
      record.classification,
      record.signalType,
      record.sourceArea,
      record.buildId,
      record.runtimeMode,
      JSON.stringify(record.payload),
      record.createdAt,
    );
  });

  return record;
}

export function listGlobalLearningRecords(limit = 50): GlobalLearningRecord[] {
  const requestedLimit = Number(limit);
  const boundedLimit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 200)) : 50;
  const rows = getDb().prepare(`
    SELECT * FROM global_learning_records
    ORDER BY createdAt DESC
    LIMIT ?
  `).all(boundedLimit) as Array<{
    id: string;
    classification: GlobalLearningRecord['classification'];
    signalType: string;
    sourceArea: string;
    buildId: string;
    runtimeMode: string;
    payloadJson: string;
    createdAt: string;
  }>;

  return rows.map((row) => ({
    id: row.id,
    classification: row.classification,
    signalType: row.signalType,
    sourceArea: row.sourceArea,
    buildId: row.buildId,
    runtimeMode: row.runtimeMode,
    payload: JSON.parse(row.payloadJson) as JsonRecord,
    createdAt: row.createdAt,
  }));
}

export function listRuntimeMetrics(limit = 100): RuntimeMetricRecord[] {
  const requestedLimit = Number(limit);
  const boundedLimit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 500)) : 100;
  const rows = getDb().prepare(`
    SELECT * FROM runtime_metrics
    ORDER BY createdAt DESC
    LIMIT ?
  `).all(boundedLimit) as Array<{
    id: string;
    metricName: string;
    metricScope: string;
    metricValue: number;
    classification: LearningDataClassification;
    dimensionsJson: string;
    createdAt: string;
  }>;

  return rows.map((row) => ({
    id: row.id,
    metricName: row.metricName,
    metricScope: row.metricScope,
    metricValue: row.metricValue,
    classification: row.classification,
    dimensions: JSON.parse(row.dimensionsJson) as JsonRecord,
    createdAt: row.createdAt,
  }));
}

export function getLearningStorageSummary(): {
  globalRecordCount: number;
  metricCount: number;
  classifications: Record<string, number>;
} {
  const classificationRows = getDb().prepare(`
    SELECT classification, COUNT(*) as count
    FROM global_learning_records
    GROUP BY classification
  `).all() as Array<{ classification: string; count: number }>;

  const classifications = Object.fromEntries(
    classificationRows.map((row) => [row.classification, row.count]),
  );

  const globalRecordCount = (getDb().prepare(`SELECT COUNT(*) as count FROM global_learning_records`).get() as { count: number }).count;
  const metricCount = (getDb().prepare(`SELECT COUNT(*) as count FROM runtime_metrics`).get() as { count: number }).count;

  return {
    globalRecordCount,
    metricCount,
    classifications,
  };
}
