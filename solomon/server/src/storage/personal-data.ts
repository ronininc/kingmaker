import { canonicalJson } from '../utils/canonical-json.js';
import { chainedHash, GENESIS_HASH, sha256, verifyHash } from '../utils/hashing.js';
import { logger } from '../utils/logging.js';
import { getDb, withFailClosed } from './db.js';

type Primitive = string | number | boolean | null;
type FlatRecord = Record<string, Primitive>;
export type PersonalDataFormat = 'json' | 'csv';

export interface PersonalDataRecord {
  id: string;
  tenantId: string;
  subjectUserId: string;
  sourceLabel: string;
  schemaName: string;
  ingestFormat: PersonalDataFormat;
  recordIndex: number;
  recordJson: string;
  flattenedJson: string;
  timestamp: string;
  hash: string;
  previousHash: string;
}

export interface PersonalDataIngestionInput {
  tenantId: string;
  subjectUserId?: string;
  sourceLabel: string;
  schemaName?: string;
  format: PersonalDataFormat;
  payload: unknown;
}

export interface PersonalDataIngestionResult {
  ingestedCount: number;
  sourceLabel: string;
  schemaName: string;
  latestHash: string;
}

export interface PersonalDataSummary {
  tenantId: string;
  subjectUserId: string;
  totalRecords: number;
  sourceLabels: string[];
  schemaNames: string[];
  latestIngestionAt?: string;
  latestNumericMetrics: Record<string, number>;
  averageNumericMetrics: Record<string, number>;
  latestFields: FlatRecord;
  recentRecords: FlatRecord[];
}

const PERSONAL_KEY_PATTERN = /(user|email|phone|address|name|ssn|dob|birth|token|secret|key|password)/i;

function personalDataId(timestamp: string, recordIndex: number, uniquenessKey: unknown): string {
  const safeTs = timestamp.replace(/[-:.TZ]/g, '');
  const uniqueSuffix = sha256({ timestamp, recordIndex, uniquenessKey }).slice(0, 10);
  return `pds_${safeTs}_${recordIndex.toString().padStart(4, '0')}_${uniqueSuffix}`;
}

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
      throw new Error('FAIL_CLOSED: Non-finite numeric value is not allowed in personal data ingestion');
    }
    return value;
  }
  if (typeof value === 'boolean') return value;
  throw new Error(`FAIL_CLOSED: Unsupported personal data value type "${typeof value}"`);
}

function flattenRecord(input: unknown, prefix = ''): FlatRecord {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('FAIL_CLOSED: Personal data records must be JSON objects');
  }

  const record: FlatRecord = {};
  const entries = Object.entries(input as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b));
  for (const [key, value] of entries) {
    const field = prefix ? `${prefix}.${key}` : key;
    if (Array.isArray(value)) {
      throw new Error(`FAIL_CLOSED: Arrays are not supported in personal data field "${field}"`);
    }
    if (value && typeof value === 'object') {
      Object.assign(record, flattenRecord(value, field));
      continue;
    }
    if (!isPrimitive(value)) {
      throw new Error(`FAIL_CLOSED: Unsupported personal data field "${field}"`);
    }
    record[field] = normalizePrimitive(value);
  }
  return record;
}

function parseJsonPayload(payload: unknown): unknown[] {
  if (typeof payload === 'string') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(payload);
    } catch (error) {
      throw new Error(`FAIL_CLOSED: Invalid JSON personal data payload: ${(error as Error).message}`);
    }
    return parseJsonPayload(parsed);
  }

  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    const asObject = payload as Record<string, unknown>;
    if (Array.isArray(asObject.records)) return asObject.records;
    return [payload];
  }

  throw new Error('FAIL_CLOSED: JSON personal data payload must be an object or array of objects');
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
    throw new Error('FAIL_CLOSED: CSV personal data payload is empty');
  }

  const rows = parseCsvRows(raw);
  if (rows.length < 2) {
    throw new Error('FAIL_CLOSED: CSV personal data payload must include a header row and at least one record row');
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

function parsePayload(input: PersonalDataIngestionInput): FlatRecord[] {
  if (
    input.payload &&
    typeof input.payload === 'object' &&
    !Array.isArray(input.payload) &&
    Array.isArray((input.payload as { records?: unknown[] }).records)
  ) {
    const normalizedRecords = (input.payload as { records: unknown[] }).records;
    if (normalizedRecords.length === 0) {
      throw new Error('FAIL_CLOSED: Personal data ingestion produced zero records');
    }
    return normalizedRecords.map((record) => flattenRecord(record));
  }

  const records = input.format === 'json'
    ? parseJsonPayload(input.payload)
    : parseCsvPayload(input.payload);

  if (records.length === 0) {
    throw new Error('FAIL_CLOSED: Personal data ingestion produced zero records');
  }

  return records.map((record) => flattenRecord(record));
}

function latestPersonalDataHash(tenantId: string): string {
  const db = getDb();
  const row = db.prepare(`
    SELECT hash FROM personal_data_records
    WHERE tenantId = ?
    ORDER BY timestamp DESC, id DESC
    LIMIT 1
  `).get(tenantId) as { hash: string } | undefined;
  return row?.hash ?? GENESIS_HASH;
}

function sanitizeFieldMap(record: FlatRecord): FlatRecord {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([key]) => !PERSONAL_KEY_PATTERN.test(key))
      .sort(([a], [b]) => a.localeCompare(b)),
  );
}

function average(values: number[]): number {
  const total = values.reduce((sum, value) => sum + value, 0);
  return Number((total / values.length).toFixed(4));
}

export function ingestPersonalData(input: PersonalDataIngestionInput): PersonalDataIngestionResult {
  const tenantId = asTrimmedString(input.tenantId);
  const subjectUserId = asTrimmedString(input.subjectUserId) || '*';
  const sourceLabel = asTrimmedString(input.sourceLabel);
  const schemaName = asTrimmedString(input.schemaName) || sourceLabel || 'default';

  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required for personal data ingestion');
  if (!sourceLabel) throw new Error('FAIL_CLOSED: sourceLabel is required for personal data ingestion');

  const records = parsePayload(input);
  const timestamp = new Date().toISOString();
  let previousHash = latestPersonalDataHash(tenantId);
  let latestHash = previousHash;

  withFailClosed('ingestPersonalData', () => {
    const db = getDb();
    const insert = db.prepare(`
      INSERT INTO personal_data_records (
        id, tenantId, subjectUserId, sourceLabel, schemaName, ingestFormat,
        recordIndex, recordJson, flattenedJson, timestamp, hash, previousHash
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    records.forEach((record, recordIndex) => {
      const id = personalDataId(timestamp, recordIndex, {
        tenantId,
        subjectUserId,
        sourceLabel,
        schemaName,
        ingestFormat: input.format,
        record,
      });
      const canonical = {
        id,
        tenantId,
        subjectUserId,
        sourceLabel,
        schemaName,
        ingestFormat: input.format,
        recordIndex,
        flattenedRecord: record,
        timestamp,
      };
      const hash = chainedHash(previousHash, canonical);
      latestHash = hash;

      insert.run(
        id,
        tenantId,
        subjectUserId,
        sourceLabel,
        schemaName,
        input.format,
        recordIndex,
        canonicalJson(record),
        canonicalJson(record),
        timestamp,
        hash,
        previousHash,
      );

      previousHash = hash;
    });
  });

  logger.audit('personal-data', 'Personal data ingested', {
    tenantId,
    subjectUserId,
    sourceLabel,
    schemaName,
    ingestedCount: records.length,
    latestHash,
  });

  return {
    ingestedCount: records.length,
    sourceLabel,
    schemaName,
    latestHash,
  };
}

export function listPersonalDataRecords(tenantId: string, subjectUserId?: string, limit = 20): PersonalDataRecord[] {
  const db = getDb();
  const requestedLimit = Number(limit);
  const boundedLimit = Number.isFinite(requestedLimit) ? Math.max(1, Math.min(Math.trunc(requestedLimit), 200)) : 20;
  const args: (string | number)[] = [tenantId];
  const conditions = ['tenantId = ?'];

  if (subjectUserId) {
    conditions.push('(subjectUserId = ? OR subjectUserId = ?)');
    args.push(subjectUserId, '*');
  }

  args.push(boundedLimit);

  return db.prepare(`
    SELECT * FROM personal_data_records
    WHERE ${conditions.join(' AND ')}
    ORDER BY timestamp DESC, id DESC
    LIMIT ?
  `).all(...args) as unknown as PersonalDataRecord[];
}

export function summarizePersonalData(tenantId: string, subjectUserId?: string, limit = 25): PersonalDataSummary {
  const records = listPersonalDataRecords(tenantId, subjectUserId, limit);
  const totalRecords = records.length;
  const sourceLabels = [...new Set(records.map((record) => record.sourceLabel))].sort((a, b) => a.localeCompare(b));
  const schemaNames = [...new Set(records.map((record) => record.schemaName))].sort((a, b) => a.localeCompare(b));
  const latestIngestionAt = records[0]?.timestamp;

  const numericValues = new Map<string, number[]>();
  let latestFields: FlatRecord = {};

  records.forEach((record, index) => {
    const flattened = JSON.parse(record.flattenedJson) as FlatRecord;
    const sanitized = sanitizeFieldMap(flattened);
    if (index === 0) {
      latestFields = sanitized;
    }
    for (const [key, value] of Object.entries(sanitized)) {
      if (typeof value !== 'number') continue;
      const current = numericValues.get(key) ?? [];
      current.push(value);
      numericValues.set(key, current);
    }
  });

  const latestNumericMetrics = Object.fromEntries(
    [...numericValues.entries()]
      .map(([key, values]) => [key, values[0]])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
  );
  const averageNumericMetrics = Object.fromEntries(
    [...numericValues.entries()]
      .map(([key, values]) => [key, average(values)])
      .sort((left, right) => String(left[0]).localeCompare(String(right[0]))),
  );
  const recentRecords = records
    .slice(0, 3)
    .map((record) => sanitizeFieldMap(JSON.parse(record.flattenedJson) as FlatRecord));

  return {
    tenantId,
    subjectUserId: subjectUserId ?? '*',
    totalRecords,
    sourceLabels,
    schemaNames,
    ...(latestIngestionAt ? { latestIngestionAt } : {}),
    latestNumericMetrics,
    averageNumericMetrics,
    latestFields,
    recentRecords,
  };
}

export function verifyPersonalDataChain(tenantId: string): { valid: boolean; brokenAt: string[] } {
  const db = getDb();
  const records = db.prepare(`
    SELECT * FROM personal_data_records
    WHERE tenantId = ?
    ORDER BY timestamp ASC, id ASC
  `).all(tenantId) as unknown as PersonalDataRecord[];

  const brokenAt: string[] = [];
  for (const record of records) {
    const canonical = {
      id: record.id,
      tenantId: record.tenantId,
      subjectUserId: record.subjectUserId,
      sourceLabel: record.sourceLabel,
      schemaName: record.schemaName,
      ingestFormat: record.ingestFormat,
      recordIndex: record.recordIndex,
      flattenedRecord: JSON.parse(record.flattenedJson),
      timestamp: record.timestamp,
    };
    if (!verifyHash(record.previousHash, canonical, record.hash)) {
      brokenAt.push(record.id);
    }
  }
  return { valid: brokenAt.length === 0, brokenAt };
}
