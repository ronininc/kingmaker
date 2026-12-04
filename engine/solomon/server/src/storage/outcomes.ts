import type { OutcomeRecord, OutcomeStatus, OutcomeSummary } from '../../../contracts/types.js';
import { appendLedger } from './ledger.js';
import { getDb, withFailClosed } from './db.js';
import { getActionPlan } from './actions.js';
import { outcomeId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';

function mapOutcomeRow(row: Record<string, unknown>): OutcomeRecord {
  return {
    id: String(row.id),
    decisionId: String(row.decisionId),
    tenantId: String(row.tenantId),
    ...(row.actionId ? { actionId: String(row.actionId) } : {}),
    ...(row.operatorId ? { operatorId: String(row.operatorId) } : {}),
    traceId: String(row.traceId),
    status: row.status as OutcomeStatus,
    summary: String(row.summary),
    ...(row.notes ? { notes: String(row.notes) } : {}),
    timestamp: String(row.timestamp),
    ledgerHash: String(row.ledgerHash),
    previousHash: String(row.previousHash),
  };
}

export function listOutcomesForDecision(decisionId: string, tenantId: string): OutcomeRecord[] {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM outcomes
    WHERE decisionId = ? AND tenantId = ?
    ORDER BY timestamp DESC, id DESC
  `).all(decisionId, tenantId) as Array<Record<string, unknown>>;
  return rows.map(mapOutcomeRow);
}

export function summarizeOutcomes(records: OutcomeRecord[]): OutcomeSummary {
  const latest = records[0];
  if (!latest) {
    return {
      totalRecords: 0,
      latestStatus: null,
      latestSummary: null,
      lastUpdatedAt: null,
      statusSummaryPlain: 'No outcome has been recorded yet.',
    };
  }

  return {
    totalRecords: records.length,
    latestStatus: latest.status,
    latestSummary: latest.summary,
    lastUpdatedAt: latest.timestamp,
    statusSummaryPlain: `Latest outcome: ${latest.status}. ${latest.summary}`,
  };
}

export function recordOutcome(params: {
  decisionId: string;
  tenantId: string;
  status: OutcomeStatus;
  summary: string;
  traceId: string;
  actionId?: string;
  operatorId?: string;
  notes?: string;
}): { outcome: OutcomeRecord; summary: OutcomeSummary } {
  if (!params.summary.trim()) {
    throw new Error('FAIL_CLOSED: Outcome summary is required.');
  }

  return withFailClosed('recordOutcome', () => {
    const db = getDb();
    const decisionRow = db.prepare(`
      SELECT id FROM decisions WHERE id = ? AND tenantId = ?
    `).get(params.decisionId, params.tenantId) as { id: string } | undefined;
    if (!decisionRow) {
      throw new Error(`FAIL_CLOSED: Decision not found or tenant mismatch: ${params.decisionId}`);
    }
    if (params.actionId) {
      const plan = getActionPlan(params.actionId, params.tenantId);
      if (!plan || plan.decisionId !== params.decisionId) {
        throw new Error(`FAIL_CLOSED: Action not found or does not belong to decision: ${params.actionId}`);
      }
    }

    const timestamp = new Date().toISOString();
    const ledgerEntry = appendLedger({
      tenantId: params.tenantId,
      userId: params.operatorId ?? 'operator-outcome',
      requestPayload: {
        type: 'OUTCOME_RECORD',
        decisionId: params.decisionId,
        ...(params.actionId ? { actionId: params.actionId } : {}),
      },
      responsePayload: {
        status: params.status,
        summary: params.summary.trim(),
        ...(params.notes?.trim() ? { notes: params.notes.trim() } : {}),
        traceId: params.traceId,
        timestamp,
      },
      recordType: 'ACTION',
    });

    const outcome: OutcomeRecord = {
      id: outcomeId(),
      decisionId: params.decisionId,
      tenantId: params.tenantId,
      ...(params.actionId ? { actionId: params.actionId } : {}),
      ...(params.operatorId ? { operatorId: params.operatorId } : {}),
      traceId: params.traceId,
      status: params.status,
      summary: params.summary.trim(),
      ...(params.notes?.trim() ? { notes: params.notes.trim() } : {}),
      timestamp,
      ledgerHash: ledgerEntry.hash,
      previousHash: ledgerEntry.previousHash,
    };

    db.prepare(`
      INSERT INTO outcomes
        (id, decisionId, tenantId, actionId, operatorId, traceId, status, summary, notes, timestamp, ledgerHash, previousHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      outcome.id,
      outcome.decisionId,
      outcome.tenantId,
      outcome.actionId ?? null,
      outcome.operatorId ?? null,
      outcome.traceId,
      outcome.status,
      outcome.summary,
      outcome.notes ?? null,
      outcome.timestamp,
      outcome.ledgerHash,
      outcome.previousHash,
    );

    const records = listOutcomesForDecision(params.decisionId, params.tenantId);
    logger.audit('outcomes', 'Outcome recorded', {
      decisionId: params.decisionId,
      actionId: params.actionId,
      tenantId: params.tenantId,
      traceId: params.traceId,
      status: params.status,
    });

    return { outcome, summary: summarizeOutcomes(records) };
  });
}

