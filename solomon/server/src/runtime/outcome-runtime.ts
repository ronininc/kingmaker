import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';

export type OutcomeStatus = 'EXPECTED' | 'MEASURED' | 'SUCCESS' | 'PARTIAL' | 'FAILED' | 'INCONCLUSIVE';
export type OutcomeImpactClass = 'NEGATIVE' | 'NEUTRAL' | 'POSITIVE' | 'TRANSFORMATIVE' | 'UNKNOWN';

export interface OutcomeExpectationInput {
  tenantId?: string;
  executionId: string;
  projectId?: string | null;
  objectiveId?: string | null;
  taskId?: string | null;
  metricName: string;
  expectedValue: number;
  unit?: string;
  successThreshold?: number;
  comparison?: 'GREATER_OR_EQUAL' | 'LESS_OR_EQUAL' | 'EQUAL' | 'DELTA_POSITIVE';
  rationale?: string;
}

export interface OutcomeMeasurementInput {
  outcomeId: string;
  actualValue: number;
  evidenceSummary: string;
  evidenceReference?: string;
}

export interface OutcomeRecord {
  outcomeId: string;
  tenantId: string;
  executionId: string;
  projectId: string | null;
  objectiveId: string | null;
  taskId: string | null;
  metricName: string;
  expectedValue: number;
  actualValue: number | null;
  unit: string;
  successThreshold: number;
  comparison: string;
  status: OutcomeStatus;
  impactClass: OutcomeImpactClass;
  variance: number | null;
  successScore: number | null;
  rationale: string;
  evidenceSummary: string | null;
  evidenceReference: string | null;
  lessonPlain: string | null;
  recommendationPlain: string | null;
  createdAt: string;
  measuredAt: string | null;
  updatedAt: string;
}

type SqlRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for outcome operations.');
  return raw;
}

function text(row: SqlRow, key: string, fallback = ''): string {
  const value = row[key];
  return typeof value === 'string' ? value : fallback;
}

function nullableText(row: SqlRow, key: string): string | null {
  const value = row[key];
  return typeof value === 'string' && value.trim() ? value : null;
}

function numberValue(row: SqlRow, key: string, fallback = 0): number {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function nullableNumber(row: SqlRow, key: string): number | null {
  const value = row[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function normalizeComparison(value: unknown): OutcomeRecord['comparison'] {
  if (value === 'LESS_OR_EQUAL' || value === 'EQUAL' || value === 'DELTA_POSITIVE') return value;
  return 'GREATER_OR_EQUAL';
}

function bounded(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function evaluateOutcome(expected: number, actual: number, threshold: number, comparison: string): Pick<OutcomeRecord, 'status' | 'impactClass' | 'variance' | 'successScore' | 'lessonPlain' | 'recommendationPlain'> {
  const variance = actual - expected;
  let passed = false;
  let ratio = expected === 0 ? (actual === 0 ? 1 : 0) : actual / expected;

  if (comparison === 'LESS_OR_EQUAL') {
    passed = actual <= threshold;
    ratio = threshold === 0 ? (actual === 0 ? 1 : 0) : threshold / Math.max(actual, 0.000001);
  } else if (comparison === 'EQUAL') {
    passed = actual === expected;
    ratio = actual === expected ? 1 : 0;
  } else if (comparison === 'DELTA_POSITIVE') {
    passed = variance > 0;
    ratio = expected === 0 ? (actual > 0 ? 1 : 0) : (actual - expected) / Math.abs(expected);
  } else {
    passed = actual >= threshold;
  }

  const successScore = bounded(ratio * 100);
  const status: OutcomeStatus = passed
    ? successScore >= 100 ? 'SUCCESS' : 'PARTIAL'
    : successScore >= 60 ? 'PARTIAL' : 'FAILED';
  const impactClass: OutcomeImpactClass = status === 'SUCCESS'
    ? successScore >= 140 ? 'TRANSFORMATIVE' : 'POSITIVE'
    : status === 'PARTIAL'
      ? 'NEUTRAL'
      : 'NEGATIVE';

  const lessonPlain = status === 'SUCCESS'
    ? 'Execution met or exceeded its expected outcome.'
    : status === 'PARTIAL'
      ? 'Execution produced partial value but did not fully hit target.'
      : 'Execution failed to hit the expected outcome.';

  const recommendationPlain = status === 'SUCCESS'
    ? 'Preserve this pattern for similar future work and compare against future deployments.'
    : status === 'PARTIAL'
      ? 'Analyze constraints, tighten execution path, and rerun a smaller controlled attempt.'
      : 'Run failure review before repeating this action.';

  return { status, impactClass, variance, successScore, lessonPlain, recommendationPlain };
}

function mapOutcome(row: SqlRow): OutcomeRecord {
  return {
    outcomeId: text(row, 'outcomeId'),
    tenantId: text(row, 'tenantId'),
    executionId: text(row, 'executionId'),
    projectId: nullableText(row, 'projectId'),
    objectiveId: nullableText(row, 'objectiveId'),
    taskId: nullableText(row, 'taskId'),
    metricName: text(row, 'metricName'),
    expectedValue: numberValue(row, 'expectedValue'),
    actualValue: nullableNumber(row, 'actualValue'),
    unit: text(row, 'unit'),
    successThreshold: numberValue(row, 'successThreshold'),
    comparison: text(row, 'comparison', 'GREATER_OR_EQUAL'),
    status: text(row, 'status', 'EXPECTED') as OutcomeStatus,
    impactClass: text(row, 'impactClass', 'UNKNOWN') as OutcomeImpactClass,
    variance: nullableNumber(row, 'variance'),
    successScore: nullableNumber(row, 'successScore'),
    rationale: text(row, 'rationale'),
    evidenceSummary: nullableText(row, 'evidenceSummary'),
    evidenceReference: nullableText(row, 'evidenceReference'),
    lessonPlain: nullableText(row, 'lessonPlain'),
    recommendationPlain: nullableText(row, 'recommendationPlain'),
    createdAt: text(row, 'createdAt'),
    measuredAt: nullableText(row, 'measuredAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

export function ensureOutcomeRuntimeSchema(): void {
  getGovernanceStorage().write('ensureOutcomeRuntimeSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS solomon_outcome_records (
        outcomeId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        executionId TEXT NOT NULL,
        projectId TEXT,
        objectiveId TEXT,
        taskId TEXT,
        metricName TEXT NOT NULL,
        expectedValue REAL NOT NULL,
        actualValue REAL,
        unit TEXT NOT NULL DEFAULT '',
        successThreshold REAL NOT NULL,
        comparison TEXT NOT NULL,
        status TEXT NOT NULL,
        impactClass TEXT NOT NULL,
        variance REAL,
        successScore REAL,
        rationale TEXT NOT NULL DEFAULT '',
        evidenceSummary TEXT,
        evidenceReference TEXT,
        lessonPlain TEXT,
        recommendationPlain TEXT,
        createdAt TEXT NOT NULL,
        measuredAt TEXT,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_outcome_records_tenant ON solomon_outcome_records(tenantId, status, updatedAt DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_outcome_records_execution ON solomon_outcome_records(executionId, updatedAt DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_outcome_records_project ON solomon_outcome_records(projectId, updatedAt DESC)');
  });
}

export function createOutcomeExpectation(input: OutcomeExpectationInput): OutcomeRecord {
  ensureOutcomeRuntimeSchema();
  const timestamp = nowIso();
  const metricName = input.metricName.trim();
  if (!metricName) throw new Error('FAIL_CLOSED: Outcome metric name is required.');
  if (!input.executionId.trim()) throw new Error('FAIL_CLOSED: Execution ID is required.');

  const record: OutcomeRecord = {
    outcomeId: generateId('out'),
    tenantId: normalizeTenantId(input.tenantId),
    executionId: input.executionId,
    projectId: input.projectId ?? null,
    objectiveId: input.objectiveId ?? null,
    taskId: input.taskId ?? null,
    metricName,
    expectedValue: input.expectedValue,
    actualValue: null,
    unit: input.unit ?? '',
    successThreshold: input.successThreshold ?? input.expectedValue,
    comparison: normalizeComparison(input.comparison),
    status: 'EXPECTED',
    impactClass: 'UNKNOWN',
    variance: null,
    successScore: null,
    rationale: input.rationale ?? '',
    evidenceSummary: null,
    evidenceReference: null,
    lessonPlain: null,
    recommendationPlain: null,
    createdAt: timestamp,
    measuredAt: null,
    updatedAt: timestamp,
  };

  getGovernanceStorage().write('createOutcomeExpectation', (db) => {
    db.prepare(`
      INSERT INTO solomon_outcome_records
        (outcomeId, tenantId, executionId, projectId, objectiveId, taskId, metricName, expectedValue, actualValue, unit, successThreshold, comparison, status, impactClass, variance, successScore, rationale, evidenceSummary, evidenceReference, lessonPlain, recommendationPlain, createdAt, measuredAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.outcomeId,
      record.tenantId,
      record.executionId,
      record.projectId,
      record.objectiveId,
      record.taskId,
      record.metricName,
      record.expectedValue,
      record.actualValue,
      record.unit,
      record.successThreshold,
      record.comparison,
      record.status,
      record.impactClass,
      record.variance,
      record.successScore,
      record.rationale,
      record.evidenceSummary,
      record.evidenceReference,
      record.lessonPlain,
      record.recommendationPlain,
      record.createdAt,
      record.measuredAt,
      record.updatedAt,
    );
  });

  return record;
}

export function measureOutcome(input: OutcomeMeasurementInput): OutcomeRecord {
  ensureOutcomeRuntimeSchema();
  const timestamp = nowIso();
  const evidenceSummary = input.evidenceSummary.trim();
  if (!evidenceSummary) throw new Error('FAIL_CLOSED: Evidence summary is required.');

  return getGovernanceStorage().transaction('measureOutcome', (db) => {
    const row = db.prepare('SELECT * FROM solomon_outcome_records WHERE outcomeId = ?').get(input.outcomeId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Outcome record not found.');
    const current = mapOutcome(row);
    const evaluation = evaluateOutcome(current.expectedValue, input.actualValue, current.successThreshold, current.comparison);

    db.prepare(`
      UPDATE solomon_outcome_records
      SET actualValue = ?, status = ?, impactClass = ?, variance = ?, successScore = ?, evidenceSummary = ?, evidenceReference = ?, lessonPlain = ?, recommendationPlain = ?, measuredAt = ?, updatedAt = ?
      WHERE outcomeId = ?
    `).run(
      input.actualValue,
      evaluation.status,
      evaluation.impactClass,
      evaluation.variance,
      evaluation.successScore,
      evidenceSummary,
      input.evidenceReference ?? '',
      evaluation.lessonPlain,
      evaluation.recommendationPlain,
      timestamp,
      timestamp,
      input.outcomeId,
    );

    const updated = db.prepare('SELECT * FROM solomon_outcome_records WHERE outcomeId = ?').get(input.outcomeId) as SqlRow;
    return mapOutcome(updated);
  });
}

export function getOutcome(outcomeId: string): OutcomeRecord {
  ensureOutcomeRuntimeSchema();
  return getGovernanceStorage().read('getOutcome', (db) => {
    const row = db.prepare('SELECT * FROM solomon_outcome_records WHERE outcomeId = ?').get(outcomeId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Outcome record not found.');
    return mapOutcome(row);
  });
}

export function listOutcomes(tenantIdInput?: string): OutcomeRecord[] {
  ensureOutcomeRuntimeSchema();
  const tenantId = normalizeTenantId(tenantIdInput);
  return getGovernanceStorage().read('listOutcomes', (db) => (db.prepare(`
    SELECT * FROM solomon_outcome_records
    WHERE tenantId = ?
    ORDER BY updatedAt DESC
    LIMIT 200
  `).all(tenantId) as SqlRow[]).map(mapOutcome));
}

export function summarizeOutcomeLearning(tenantIdInput?: string): string {
  const outcomes = listOutcomes(tenantIdInput);
  const measured = outcomes.filter((outcome) => outcome.status !== 'EXPECTED');
  if (measured.length === 0) return 'No measured outcomes exist yet.';
  const successes = measured.filter((outcome) => outcome.status === 'SUCCESS').length;
  const partials = measured.filter((outcome) => outcome.status === 'PARTIAL').length;
  const failures = measured.filter((outcome) => outcome.status === 'FAILED').length;
  const averageScore = Math.round(measured.reduce((sum, outcome) => sum + (outcome.successScore ?? 0), 0) / measured.length);
  return `Outcome learning: ${measured.length} measured, ${successes} success, ${partials} partial, ${failures} failed. Average success score: ${averageScore}%.`;
}
