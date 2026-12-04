import type {
  ActionApprovalRecord,
  ActionApprovalState,
  ActionExecutionRecord,
  ActionExecutionState,
  ActionPlanItem,
  ConnectorCapability,
  ConnectorRuntimeType,
  RiskLevel,
} from '../../../contracts/types.js';
import { appendLedger } from './ledger.js';
import { getDb, withFailClosed } from './db.js';
import { actionApprovalId, actionExecutionId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';

interface ActionPlanSeed {
  id: string;
  decisionId: string;
  tenantId: string;
  userId: string;
  title: string;
  description: string;
  rationale: string;
  riskLevel: RiskLevel;
  capability: ConnectorCapability;
  preferredConnectorType?: ConnectorRuntimeType;
  preferredConnectorId?: string;
  payloadTemplate: Record<string, unknown>;
  autoSafe: boolean;
  requiresApproval: boolean;
  warnings: string[];
  traceId: string;
}

function parseJsonObject<T>(value: string, fallback: T): T {
  try {
    return JSON.parse(value) as T;
  } catch {
    return fallback;
  }
}

function mapPlanRow(row: Record<string, unknown>): ActionPlanItem {
  return {
    actionId: String(row.id),
    decisionId: String(row.decisionId),
    title: String(row.title),
    description: String(row.description),
    rationale: String(row.rationale),
    riskLevel: row.riskLevel as RiskLevel,
    capability: row.capability as ConnectorCapability,
    ...(row.preferredConnectorType ? { preferredConnectorType: row.preferredConnectorType as ConnectorRuntimeType } : {}),
    ...(row.preferredConnectorId ? { preferredConnectorId: String(row.preferredConnectorId) } : {}),
    payloadTemplate: parseJsonObject<Record<string, unknown>>(String(row.payloadTemplate ?? '{}'), {}),
    autoSafe: Number(row.autoSafe) === 1,
    requiresApproval: Number(row.requiresApproval) === 1,
    approvalState: row.approvalState as ActionApprovalState,
    executionState: row.executionState as ActionExecutionState,
    ...(row.approvedBy ? { approvedBy: String(row.approvedBy) } : {}),
    ...(row.approvedAt ? { approvedAt: String(row.approvedAt) } : {}),
    ...(row.lastExecutionAt ? { lastExecutionAt: String(row.lastExecutionAt) } : {}),
    ...(row.lastExecutionConnectorId ? { lastExecutionConnectorId: String(row.lastExecutionConnectorId) } : {}),
    ...(row.lastExecutionMessage ? { lastExecutionMessage: String(row.lastExecutionMessage) } : {}),
    warnings: parseJsonObject<string[]>(String(row.warnings ?? '[]'), []),
  };
}

function mapApprovalRow(row: Record<string, unknown>): ActionApprovalRecord {
  return {
    id: String(row.id),
    actionId: String(row.actionId),
    decisionId: String(row.decisionId),
    tenantId: String(row.tenantId),
    operatorId: String(row.operatorId),
    approvalState: row.approvalState as ActionApprovalState,
    rationale: String(row.rationale),
    timestamp: String(row.timestamp),
    traceId: String(row.traceId),
    ledgerHash: String(row.ledgerHash),
    previousHash: String(row.previousHash),
  };
}

function mapExecutionRow(row: Record<string, unknown>): ActionExecutionRecord {
  return {
    id: String(row.id),
    actionId: String(row.actionId),
    decisionId: String(row.decisionId),
    tenantId: String(row.tenantId),
    operatorId: String(row.operatorId),
    connectorId: String(row.connectorId),
    connectorType: String(row.connectorType),
    executionState: row.executionState as ActionExecutionState,
    timestamp: String(row.timestamp),
    traceId: String(row.traceId),
    message: String(row.message),
    ledgerHash: String(row.ledgerHash),
    previousHash: String(row.previousHash),
  };
}

export function listActionPlans(decisionId: string, tenantId: string): ActionPlanItem[] {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM action_plans
    WHERE decisionId = ? AND tenantId = ?
    ORDER BY id ASC
  `).all(decisionId, tenantId) as Array<Record<string, unknown>>;
  return rows.map(mapPlanRow);
}

export function getActionPlan(actionId: string, tenantId: string): ActionPlanItem | null {
  const db = getDb();
  const row = db.prepare(`
    SELECT * FROM action_plans
    WHERE id = ? AND tenantId = ?
  `).get(actionId, tenantId) as Record<string, unknown> | undefined;
  return row ? mapPlanRow(row) : null;
}

export function ensureActionPlans(seeds: ActionPlanSeed[]): ActionPlanItem[] {
  if (seeds.length === 0) return [];

  return withFailClosed('ensureActionPlans', () => {
    const db = getDb();
    const insert = db.prepare(`
      INSERT OR IGNORE INTO action_plans (
        id, decisionId, tenantId, userId, title, description, rationale, riskLevel, capability,
        preferredConnectorType, preferredConnectorId, payloadTemplate, autoSafe, requiresApproval,
        approvalState, executionState, warnings, createdAt, updatedAt, traceId
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', 'NOT_EXECUTED', ?, ?, ?, ?)
    `);
    const now = new Date().toISOString();

    for (const seed of seeds) {
      insert.run(
        seed.id,
        seed.decisionId,
        seed.tenantId,
        seed.userId,
        seed.title,
        seed.description,
        seed.rationale,
        seed.riskLevel,
        seed.capability,
        seed.preferredConnectorType ?? null,
        seed.preferredConnectorId ?? null,
        JSON.stringify(seed.payloadTemplate),
        seed.autoSafe ? 1 : 0,
        seed.requiresApproval ? 1 : 0,
        JSON.stringify(seed.warnings),
        now,
        now,
        seed.traceId,
      );
    }

    const plans = listActionPlans(seeds[0].decisionId, seeds[0].tenantId);
    logger.audit('action-authority', 'Action plans ensured', {
      decisionId: seeds[0].decisionId,
      tenantId: seeds[0].tenantId,
      actionIds: plans.map((plan) => plan.actionId),
      traceId: seeds[0].traceId,
    });
    return plans;
  });
}

export function listActionApprovals(actionId: string, tenantId: string): ActionApprovalRecord[] {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM action_approvals
    WHERE actionId = ? AND tenantId = ?
    ORDER BY timestamp ASC
  `).all(actionId, tenantId) as Array<Record<string, unknown>>;
  return rows.map(mapApprovalRow);
}

export function listActionExecutions(actionId: string, tenantId: string): ActionExecutionRecord[] {
  const db = getDb();
  const rows = db.prepare(`
    SELECT * FROM action_executions
    WHERE actionId = ? AND tenantId = ?
    ORDER BY timestamp ASC
  `).all(actionId, tenantId) as Array<Record<string, unknown>>;
  return rows.map(mapExecutionRow);
}

export function recordActionApproval(params: {
  actionId: string;
  tenantId: string;
  operatorId: string;
  approvalState: ActionApprovalState;
  rationale: string;
  traceId: string;
}): { approval: ActionApprovalRecord; plan: ActionPlanItem } {
  const existing = getActionPlan(params.actionId, params.tenantId);
  if (!existing) {
    throw new Error(`FAIL_CLOSED: Action plan not found or tenant mismatch: ${params.actionId}`);
  }

  return withFailClosed('recordActionApproval', () => {
    const timestamp = new Date().toISOString();
    const ledgerEntry = appendLedger({
      tenantId: params.tenantId,
      userId: params.operatorId,
      requestPayload: {
        type: 'ACTION_APPROVAL',
        actionId: params.actionId,
        decisionId: existing.decisionId,
      },
      responsePayload: {
        approvalState: params.approvalState,
        rationale: params.rationale,
        timestamp,
        traceId: params.traceId,
      },
      recordType: 'ACTION',
    });

    const approval: ActionApprovalRecord = {
      id: actionApprovalId(),
      actionId: params.actionId,
      decisionId: existing.decisionId,
      tenantId: params.tenantId,
      operatorId: params.operatorId,
      approvalState: params.approvalState,
      rationale: params.rationale,
      timestamp,
      traceId: params.traceId,
      ledgerHash: ledgerEntry.hash,
      previousHash: ledgerEntry.previousHash,
    };

    const db = getDb();
    db.prepare(`
      INSERT INTO action_approvals
        (id, actionId, decisionId, tenantId, operatorId, approvalState, rationale, timestamp, traceId, ledgerHash, previousHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      approval.id,
      approval.actionId,
      approval.decisionId,
      approval.tenantId,
      approval.operatorId,
      approval.approvalState,
      approval.rationale,
      approval.timestamp,
      approval.traceId,
      approval.ledgerHash,
      approval.previousHash,
    );

    db.prepare(`
      UPDATE action_plans
      SET approvalState = ?, approvedBy = ?, approvedAt = ?, updatedAt = ?
      WHERE id = ? AND tenantId = ?
    `).run(
      approval.approvalState,
      approval.operatorId,
      approval.timestamp,
      approval.timestamp,
      approval.actionId,
      approval.tenantId,
    );

    logger.audit('action-authority', 'Action approval recorded', {
      actionId: approval.actionId,
      decisionId: approval.decisionId,
      approvalState: approval.approvalState,
      operatorId: approval.operatorId,
      traceId: approval.traceId,
    });

    return { approval, plan: getActionPlan(params.actionId, params.tenantId)! };
  });
}

export function recordActionExecution(params: {
  actionId: string;
  tenantId: string;
  operatorId: string;
  connectorId: string;
  connectorType: string;
  executionState: ActionExecutionState;
  requestPayload: unknown;
  responsePayload: unknown;
  message: string;
  traceId: string;
}): { execution: ActionExecutionRecord; plan: ActionPlanItem } {
  const existing = getActionPlan(params.actionId, params.tenantId);
  if (!existing) {
    throw new Error(`FAIL_CLOSED: Action plan not found or tenant mismatch: ${params.actionId}`);
  }

  return withFailClosed('recordActionExecution', () => {
    const timestamp = new Date().toISOString();
    const ledgerEntry = appendLedger({
      tenantId: params.tenantId,
      userId: params.operatorId,
      requestPayload: {
        type: 'ACTION_EXECUTION',
        actionId: params.actionId,
        decisionId: existing.decisionId,
        connectorId: params.connectorId,
      },
      responsePayload: {
        executionState: params.executionState,
        message: params.message,
        responsePayload: params.responsePayload,
        timestamp,
        traceId: params.traceId,
      },
      recordType: 'ACTION',
    });

    const execution: ActionExecutionRecord = {
      id: actionExecutionId(),
      actionId: params.actionId,
      decisionId: existing.decisionId,
      tenantId: params.tenantId,
      operatorId: params.operatorId,
      connectorId: params.connectorId,
      connectorType: params.connectorType,
      executionState: params.executionState,
      timestamp,
      traceId: params.traceId,
      message: params.message,
      ledgerHash: ledgerEntry.hash,
      previousHash: ledgerEntry.previousHash,
    };

    const db = getDb();
    db.prepare(`
      INSERT INTO action_executions
        (id, actionId, decisionId, tenantId, operatorId, connectorId, connectorType, executionState, requestPayload, responsePayload, timestamp, traceId, message, ledgerHash, previousHash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      execution.id,
      execution.actionId,
      execution.decisionId,
      execution.tenantId,
      execution.operatorId,
      execution.connectorId,
      execution.connectorType,
      execution.executionState,
      JSON.stringify(params.requestPayload),
      JSON.stringify(params.responsePayload),
      execution.timestamp,
      execution.traceId,
      execution.message,
      execution.ledgerHash,
      execution.previousHash,
    );

    db.prepare(`
      UPDATE action_plans
      SET executionState = ?, lastExecutionAt = ?, lastExecutionConnectorId = ?, lastExecutionMessage = ?, updatedAt = ?
      WHERE id = ? AND tenantId = ?
    `).run(
      execution.executionState,
      execution.timestamp,
      execution.connectorId,
      execution.message,
      execution.timestamp,
      execution.actionId,
      execution.tenantId,
    );

    logger.audit('action-authority', 'Action execution recorded', {
      actionId: execution.actionId,
      decisionId: execution.decisionId,
      executionState: execution.executionState,
      connectorId: execution.connectorId,
      traceId: execution.traceId,
    });

    return { execution, plan: getActionPlan(params.actionId, params.tenantId)! };
  });
}

