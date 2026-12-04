import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';

export type FounderMemoryEntityType = 'GOAL' | 'DECISION' | 'OUTCOME' | 'CONSTRAINT' | 'PREFERENCE' | 'PROJECT' | 'RISK' | 'OPPORTUNITY';
export type FounderMemoryStatus = 'ACTIVE' | 'SUPERSEDED' | 'ARCHIVED' | 'INVALIDATED' | 'PENDING_REVIEW';
export type DecisionValidity = 'VALID' | 'QUESTIONABLE' | 'INVALIDATED' | 'UNKNOWN';
export type DecisionImpact = 'LOW' | 'MEDIUM' | 'HIGH' | 'TRANSFORMATIVE';

export interface FounderMemoryInput {
  tenantId?: string;
  entityType: FounderMemoryEntityType;
  title: string;
  summary: string;
  source?: string;
  status?: FounderMemoryStatus;
  confidence?: number;
}

export interface FounderMemoryRecord {
  memoryId: string;
  tenantId: string;
  entityType: FounderMemoryEntityType;
  title: string;
  summary: string;
  source: string;
  status: FounderMemoryStatus;
  confidence: number;
  createdAt: string;
  updatedAt: string;
}

export interface DecisionLedgerInput {
  tenantId?: string;
  goalMemoryId?: string | null;
  decision: string;
  context: string;
  reason: string;
  alternativesConsidered?: string[];
  expectedResult?: string;
  impact?: DecisionImpact;
}

export interface DecisionLedgerRecord {
  decisionId: string;
  tenantId: string;
  goalMemoryId: string | null;
  decision: string;
  context: string;
  reason: string;
  alternativesJson: string;
  expectedResult: string;
  actualResult: string | null;
  validity: DecisionValidity;
  impact: DecisionImpact;
  createdAt: string;
  updatedAt: string;
  reviewedAt: string | null;
}

export interface DecisionOutcomeInput {
  decisionId: string;
  actualResult: string;
  validity?: DecisionValidity;
}

export interface FounderWhyReport {
  tenantId: string;
  query: string;
  matchedMemories: FounderMemoryRecord[];
  matchedDecisions: DecisionLedgerRecord[];
  answerPlain: string;
}

type SqlRow = Record<string, unknown>;

function nowIso(): string {
  return new Date().toISOString();
}

function normalizeTenantId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw) throw new Error('FAIL_CLOSED: tenantId is required for founder memory operations.');
  return raw;
}

function boundedConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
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

function normalizeMemoryType(value: unknown): FounderMemoryEntityType {
  if (
    value === 'GOAL' || value === 'DECISION' || value === 'OUTCOME' || value === 'CONSTRAINT' ||
    value === 'PREFERENCE' || value === 'PROJECT' || value === 'RISK' || value === 'OPPORTUNITY'
  ) return value;
  return 'PROJECT';
}

function normalizeMemoryStatus(value: unknown): FounderMemoryStatus {
  if (value === 'ACTIVE' || value === 'SUPERSEDED' || value === 'ARCHIVED' || value === 'INVALIDATED' || value === 'PENDING_REVIEW') return value;
  return 'ACTIVE';
}

function normalizeValidity(value: unknown): DecisionValidity {
  if (value === 'VALID' || value === 'QUESTIONABLE' || value === 'INVALIDATED' || value === 'UNKNOWN') return value;
  return 'UNKNOWN';
}

function normalizeImpact(value: unknown): DecisionImpact {
  if (value === 'LOW' || value === 'MEDIUM' || value === 'HIGH' || value === 'TRANSFORMATIVE') return value;
  return 'MEDIUM';
}

function mapMemory(row: SqlRow): FounderMemoryRecord {
  return {
    memoryId: text(row, 'memoryId'),
    tenantId: text(row, 'tenantId'),
    entityType: normalizeMemoryType(row.entityType),
    title: text(row, 'title'),
    summary: text(row, 'summary'),
    source: text(row, 'source'),
    status: normalizeMemoryStatus(row.status),
    confidence: numberValue(row, 'confidence'),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
  };
}

function mapDecision(row: SqlRow): DecisionLedgerRecord {
  return {
    decisionId: text(row, 'decisionId'),
    tenantId: text(row, 'tenantId'),
    goalMemoryId: nullableText(row, 'goalMemoryId'),
    decision: text(row, 'decision'),
    context: text(row, 'context'),
    reason: text(row, 'reason'),
    alternativesJson: text(row, 'alternativesJson', '[]'),
    expectedResult: text(row, 'expectedResult'),
    actualResult: nullableText(row, 'actualResult'),
    validity: normalizeValidity(row.validity),
    impact: normalizeImpact(row.impact),
    createdAt: text(row, 'createdAt'),
    updatedAt: text(row, 'updatedAt'),
    reviewedAt: nullableText(row, 'reviewedAt'),
  };
}

function searchScore(query: string, haystack: string): number {
  const terms = query.toLowerCase().split(/\s+/).map((term) => term.trim()).filter(Boolean);
  const target = haystack.toLowerCase();
  if (!terms.length) return 0;
  return terms.reduce((score, term) => score + (target.includes(term) ? 1 : 0), 0);
}

export function ensureFounderMemorySchema(): void {
  getGovernanceStorage().write('ensureFounderMemorySchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS kingmaker_founder_memory (
        memoryId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        entityType TEXT NOT NULL,
        title TEXT NOT NULL,
        summary TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        confidence INTEGER NOT NULL DEFAULT 70,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_founder_memory_tenant ON kingmaker_founder_memory(tenantId, entityType, status, updatedAt DESC)');

    db.exec(`
      CREATE TABLE IF NOT EXISTS kingmaker_decision_ledger (
        decisionId TEXT PRIMARY KEY,
        tenantId TEXT NOT NULL,
        goalMemoryId TEXT,
        decision TEXT NOT NULL,
        context TEXT NOT NULL,
        reason TEXT NOT NULL,
        alternativesJson TEXT NOT NULL DEFAULT '[]',
        expectedResult TEXT NOT NULL DEFAULT '',
        actualResult TEXT,
        validity TEXT NOT NULL,
        impact TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        reviewedAt TEXT
      )
    `);
    db.exec('CREATE INDEX IF NOT EXISTS idx_decision_ledger_tenant ON kingmaker_decision_ledger(tenantId, validity, updatedAt DESC)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_decision_ledger_goal ON kingmaker_decision_ledger(goalMemoryId, updatedAt DESC)');
  });
}

export function rememberFounderContext(input: FounderMemoryInput): FounderMemoryRecord {
  ensureFounderMemorySchema();
  const title = input.title.trim();
  const summary = input.summary.trim();
  if (!title) throw new Error('FAIL_CLOSED: Founder memory title is required.');
  if (!summary) throw new Error('FAIL_CLOSED: Founder memory summary is required.');
  const timestamp = nowIso();
  const record: FounderMemoryRecord = {
    memoryId: generateId('fmem'),
    tenantId: normalizeTenantId(input.tenantId),
    entityType: normalizeMemoryType(input.entityType),
    title,
    summary,
    source: input.source ?? 'founder_command',
    status: normalizeMemoryStatus(input.status),
    confidence: boundedConfidence(input.confidence ?? 80),
    createdAt: timestamp,
    updatedAt: timestamp,
  };

  getGovernanceStorage().write('rememberFounderContext', (db) => {
    db.prepare(`
      INSERT INTO kingmaker_founder_memory
        (memoryId, tenantId, entityType, title, summary, source, status, confidence, createdAt, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(record.memoryId, record.tenantId, record.entityType, record.title, record.summary, record.source, record.status, record.confidence, record.createdAt, record.updatedAt);
  });

  return record;
}

export function recordFounderDecision(input: DecisionLedgerInput): DecisionLedgerRecord {
  ensureFounderMemorySchema();
  const decision = input.decision.trim();
  const context = input.context.trim();
  const reason = input.reason.trim();
  if (!decision) throw new Error('FAIL_CLOSED: Decision is required.');
  if (!context) throw new Error('FAIL_CLOSED: Decision context is required.');
  if (!reason) throw new Error('FAIL_CLOSED: Decision reason is required.');
  const timestamp = nowIso();
  const record: DecisionLedgerRecord = {
    decisionId: generateId('dec'),
    tenantId: normalizeTenantId(input.tenantId),
    goalMemoryId: input.goalMemoryId ?? null,
    decision,
    context,
    reason,
    alternativesJson: JSON.stringify(input.alternativesConsidered ?? []),
    expectedResult: input.expectedResult ?? '',
    actualResult: null,
    validity: 'UNKNOWN',
    impact: normalizeImpact(input.impact),
    createdAt: timestamp,
    updatedAt: timestamp,
    reviewedAt: null,
  };

  getGovernanceStorage().write('recordFounderDecision', (db) => {
    db.prepare(`
      INSERT INTO kingmaker_decision_ledger
        (decisionId, tenantId, goalMemoryId, decision, context, reason, alternativesJson, expectedResult, actualResult, validity, impact, createdAt, updatedAt, reviewedAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(record.decisionId, record.tenantId, record.goalMemoryId, record.decision, record.context, record.reason, record.alternativesJson, record.expectedResult, record.actualResult, record.validity, record.impact, record.createdAt, record.updatedAt, record.reviewedAt);
  });

  return record;
}

export function updateFounderDecisionOutcome(input: DecisionOutcomeInput): DecisionLedgerRecord {
  ensureFounderMemorySchema();
  const actualResult = input.actualResult.trim();
  if (!actualResult) throw new Error('FAIL_CLOSED: Actual result is required.');
  const timestamp = nowIso();
  getGovernanceStorage().write('updateFounderDecisionOutcome', (db) => {
    const row = db.prepare('SELECT * FROM kingmaker_decision_ledger WHERE decisionId = ?').get(input.decisionId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Decision not found.');
    db.prepare(`
      UPDATE kingmaker_decision_ledger
      SET actualResult = ?, validity = ?, reviewedAt = ?, updatedAt = ?
      WHERE decisionId = ?
    `).run(actualResult, normalizeValidity(input.validity), timestamp, timestamp, input.decisionId);
  });
  return getFounderDecision(input.decisionId);
}

export function getFounderDecision(decisionId: string): DecisionLedgerRecord {
  ensureFounderMemorySchema();
  return getGovernanceStorage().read('getFounderDecision', (db) => {
    const row = db.prepare('SELECT * FROM kingmaker_decision_ledger WHERE decisionId = ?').get(decisionId) as SqlRow | undefined;
    if (!row) throw new Error('FAIL_CLOSED: Decision not found.');
    return mapDecision(row);
  });
}

export function listFounderMemories(input: { tenantId?: string; entityType?: FounderMemoryEntityType; status?: FounderMemoryStatus } = {}): FounderMemoryRecord[] {
  ensureFounderMemorySchema();
  const tenantId = normalizeTenantId(input.tenantId);
  return getGovernanceStorage().read('listFounderMemories', (db) => {
    const rows = db.prepare(`
      SELECT * FROM kingmaker_founder_memory
      WHERE tenantId = ?
      ORDER BY updatedAt DESC
      LIMIT 300
    `).all(tenantId) as SqlRow[];
    return rows.map(mapMemory).filter((memory) => {
      if (input.entityType && memory.entityType !== input.entityType) return false;
      if (input.status && memory.status !== input.status) return false;
      return true;
    });
  });
}

export function listFounderDecisions(input: { tenantId?: string; validity?: DecisionValidity } = {}): DecisionLedgerRecord[] {
  ensureFounderMemorySchema();
  const tenantId = normalizeTenantId(input.tenantId);
  return getGovernanceStorage().read('listFounderDecisions', (db) => {
    const rows = db.prepare(`
      SELECT * FROM kingmaker_decision_ledger
      WHERE tenantId = ?
      ORDER BY updatedAt DESC
      LIMIT 300
    `).all(tenantId) as SqlRow[];
    return rows.map(mapDecision).filter((decision) => input.validity ? decision.validity === input.validity : true);
  });
}

export function explainFounderWhy(input: { tenantId?: string; query: string }): FounderWhyReport {
  ensureFounderMemorySchema();
  const tenantId = normalizeTenantId(input.tenantId);
  const query = input.query.trim();
  if (!query) throw new Error('FAIL_CLOSED: Why query is required.');

  const memories = listFounderMemories({ tenantId }).map((memory) => ({
    memory,
    score: searchScore(query, `${memory.title} ${memory.summary} ${memory.entityType}`),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map((item) => item.memory);

  const decisions = listFounderDecisions({ tenantId }).map((decision) => ({
    decision,
    score: searchScore(query, `${decision.decision} ${decision.context} ${decision.reason} ${decision.expectedResult} ${decision.actualResult ?? ''}`),
  })).filter((item) => item.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map((item) => item.decision);

  const answerPlain = [
    `Why report for: ${query}`,
    memories.length ? `Matched memories: ${memories.map((memory) => memory.title).join(', ')}` : 'Matched memories: none',
    decisions.length ? `Matched decisions: ${decisions.map((decision) => decision.decision).join(', ')}` : 'Matched decisions: none',
    decisions[0] ? `Most relevant reason: ${decisions[0].reason}` : memories[0] ? `Most relevant context: ${memories[0].summary}` : 'No supporting founder memory exists yet.',
  ].join('\n');

  return {
    tenantId,
    query,
    matchedMemories: memories,
    matchedDecisions: decisions,
    answerPlain,
  };
}
