import type {
  ActionExecutionState,
  ActionPlanItem,
  ConnectorCapability,
  ConnectorRuntimeType,
  DecisionRequest,
  DecisionResponse,
  ExecutionMode,
  RiskLevel,
} from '../../../contracts/types.js';
import type { RuntimeSystemState } from './system-state.js';
import type { ProviderConnectorConfig } from '../providers/contracts.js';
import { getDb } from '../storage/db.js';
import { ensureActionPlans, getActionPlan, listActionPlans, recordActionApproval, recordActionExecution } from '../storage/actions.js';
import { findDecisionLedgerRecord, getLedgerRecord } from '../storage/ledger.js';
import { getReviewItemByDecision } from '../storage/reviews.js';
import { selectConnectors } from '../providers/connector-router.js';
import { logger } from '../utils/logging.js';
import { requireLicensedCapability } from './product-license.js';

const HIGH_RISK_WARNINGS = [
  'High-risk execution mode enabled',
  'Actions may affect external systems',
  'Approval required before execution',
] as const;

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function toSentenceCase(input: string): string {
  const text = input.trim().replace(/\s+/g, ' ');
  if (!text) return 'Action';
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function normalizeTitle(step: string): string {
  const cleaned = step
    .replace(/^[0-9]+\.\s*/, '')
    .replace(/\s+[—-]\s+.*$/, '')
    .trim();
  return toSentenceCase(cleaned.length > 72 ? `${cleaned.slice(0, 69)}...` : cleaned);
}

function fallbackActionStep(response: DecisionResponse): string {
  switch (response.intentType) {
    case 'RETRIEVAL':
      return 'Review the retrieved records and decide if any outside action is needed.';
    case 'STRATEGY':
      return 'Turn the recommendation into a small operator plan before any outside action.';
    case 'DIAGNOSTIC':
      return 'Check the diagnosed issue and confirm the cause before any outside action.';
    case 'INFORMATIONAL':
      return 'Write down the answer and confirm whether any outside action is needed.';
    default:
      return 'Write down the governed result before any outside action is tried.';
  }
}

function deriveRiskLevel(response: DecisionResponse): RiskLevel {
  if (response.riskLevel) return response.riskLevel;
  if (response.verdict === 'BLOCKED') return 'CRITICAL';
  if (response.escalation?.posture === 'HOLD') return 'CRITICAL';
  if (response.verdict === 'ESCALATED' || response.policyStatus === 'ESCALATED') return 'HIGH';
  if (response.verdict === 'CONDITIONS') return 'MEDIUM';
  return 'LOW';
}

function inferCapability(step: string, framework: string): ConnectorCapability {
  const lower = step.toLowerCase();
  const frameworkLower = framework.toLowerCase();
  if (/\b(pay|payment|charge|refund|invoice|billing)\b/.test(lower)) return 'payment_action';
  if (/\b(sync|crm|salesforce|hubspot|customer record)\b/.test(lower)) return 'crm_sync';
  if (/\b(write|update|create|append|record|register|log|store|save)\b/.test(lower)) return 'record_write';
  if (/\b(notify|notification|alert|email|slack|webhook|send)\b/.test(lower)) return 'custom_action';
  if (frameworkLower === 'compliance' || frameworkLower === 'security') return 'record_write';
  return 'custom_action';
}

function inferPreferredConnectorType(capability: ConnectorCapability): ConnectorRuntimeType | undefined {
  if (capability === 'payment_action' || capability === 'crm_sync' || capability === 'record_write') return 'rest';
  if (capability === 'custom_action') return 'webhook';
  return undefined;
}

function governanceAllowsExecution(response: DecisionResponse): boolean {
  return (
    response.policyStatus === 'PASSED' &&
    response.verdict !== 'BLOCKED' &&
    response.verdict !== 'ESCALATED' &&
    response.escalation?.posture !== 'HOLD'
  );
}

function buildPlanWarnings(
  response: DecisionResponse,
  preferredConnectorId: string | undefined,
  executionMode: ExecutionMode,
  highRiskLicensed: boolean,
): string[] {
  const warnings: string[] = [];
  if (!preferredConnectorId) warnings.push('No ready connector can carry out this action yet.');
  if (!governanceAllowsExecution(response)) warnings.push('Governance is blocking this action right now.');
  if (executionMode !== 'high-risk') warnings.push('Standard mode blocks execution.');
  if (executionMode === 'high-risk' && !highRiskLicensed) warnings.push('Activation is still required before high-risk execution can be used.');
  return unique(warnings);
}

function actionPayloadTemplate(
  request: DecisionRequest,
  response: DecisionResponse,
  step: string,
  capability: ConnectorCapability,
): Record<string, unknown> {
  return {
    decisionId: response.decisionId,
    tenantId: request.tenantId,
    userId: request.userId,
    framework: response.framework,
    verdict: response.verdict,
    policyStatus: response.policyStatus,
    capability,
    actionSummary: step,
    reasoningSummary: response.reasoning_summary ?? response.executiveSummary,
    traceId: response.traceId,
  };
}

export function resolveExecutionMode(raw: unknown): ExecutionMode {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'high-risk'
    ? 'high-risk'
    : 'standard';
}

export function executionModeWarnings(mode: ExecutionMode): string[] {
  return mode === 'high-risk' ? [...HIGH_RISK_WARNINGS] : [];
}

export function deriveExecutionAllowed(
  response: DecisionResponse,
  executionMode: ExecutionMode,
  highRiskLicensed: boolean,
): boolean {
  if (executionMode !== 'high-risk') return false;
  if (!highRiskLicensed) return false;
  return governanceAllowsExecution(response);
}

function preferredConnectorForAction(
  connectors: ProviderConnectorConfig[],
  capability: ConnectorCapability,
  connectorType: ConnectorRuntimeType | undefined,
): ProviderConnectorConfig | undefined {
  return connectors.find((connector) => {
    if (!connector.enabled) return false;
    if (!connector.capabilities.includes(capability)) return false;
    if (connectorType && connector.connectorType !== connectorType) return false;
    return connector.connectorType !== 'internal_service';
  });
}

function seedActionPlans(
  request: DecisionRequest,
  response: DecisionResponse,
  executionMode: ExecutionMode,
  connectors: ProviderConnectorConfig[],
): Array<{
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
}> {
  const steps = (response.next_actions ?? response.nextSteps ?? []).filter((step) => step.trim().length > 0);
  const sourceSteps = steps.length > 0 ? steps : [fallbackActionStep(response)];
  const riskLevel = deriveRiskLevel(response);

  const highRiskLicensed = systemHighRiskAllowed();
  return sourceSteps.slice(0, 5).map((step, index) => {
    const capability = inferCapability(step, response.framework);
    const preferredConnectorType = inferPreferredConnectorType(capability);
    const preferredConnector = preferredConnectorForAction(connectors, capability, preferredConnectorType);
    const actionId = `${response.decisionId}-act-${String(index + 1).padStart(2, '0')}`;

    return {
      id: actionId,
      decisionId: response.decisionId,
      tenantId: request.tenantId,
      userId: request.userId,
      title: normalizeTitle(step),
      description: step.trim(),
      rationale: response.reasoning_summary ?? response.executiveSummary,
      riskLevel,
      capability,
      preferredConnectorType,
      ...(preferredConnector ? { preferredConnectorId: preferredConnector.id } : {}),
      payloadTemplate: actionPayloadTemplate(request, response, step, capability),
      autoSafe: false,
      requiresApproval: true,
      warnings: buildPlanWarnings(response, preferredConnector?.id, executionMode, highRiskLicensed),
      traceId: response.traceId ?? 'trace-unavailable',
    };
  });
}

function systemHighRiskAllowed(): boolean {
  try {
    requireLicensedCapability('high_risk');
    return true;
  } catch {
    return false;
  }
}

export async function enrichEvaluationWithActionAuthority(
  request: DecisionRequest,
  response: DecisionResponse,
  systemState: RuntimeSystemState,
): Promise<DecisionResponse> {
  const executionMode = resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE);
  const highRiskLicensed = systemState.licenseActivation.features.highRiskModeAllowed;
  if (response.actionControlsEligible === false) {
    return {
      ...response,
      actionPlan: [],
      executionMode,
      executionAllowed: false,
      warnings: unique(response.warnings ?? response.warningFlags ?? []),
      licenseActivation: systemState.licenseActivation,
    };
  }
  const actionPlan = ensureActionPlans(
    seedActionPlans(request, response, executionMode, systemState.enabledConnectors),
  );
  const warnings = unique([
    ...(response.warnings ?? response.warningFlags ?? []),
    ...executionModeWarnings(executionMode),
    ...(!highRiskLicensed && executionMode === 'high-risk'
      ? ['High-risk mode is configured, but device activation is still required.']
      : []),
  ]);

  return {
    ...response,
    actionPlan,
    executionMode,
    executionAllowed: deriveExecutionAllowed(response, executionMode, highRiskLicensed),
    warnings,
    licenseActivation: systemState.licenseActivation,
  };
}

function loadDecisionResponse(decisionId: string, tenantId: string): DecisionResponse {
  const db = getDb();
  const row = db.prepare(`
    SELECT ledgerId FROM decisions WHERE id = ? AND tenantId = ?
  `).get(decisionId, tenantId) as { ledgerId: string } | undefined;
  const ledger = row
    ? getLedgerRecord(row.ledgerId, tenantId)
    : findDecisionLedgerRecord(decisionId, tenantId);
  if (!ledger) {
    throw new Error(`FAIL_CLOSED: Decision not found or tenant mismatch: ${decisionId}`);
  }
  return JSON.parse(ledger.responsePayload) as DecisionResponse;
}

function isObjectPayload(payload: unknown): payload is Record<string, unknown> {
  return Boolean(payload) && typeof payload === 'object' && !Array.isArray(payload);
}

async function rejectExecutionAttempt(
  actionId: string,
  tenantId: string,
  operatorId: string,
  traceId: string,
  message: string,
) {
  return recordActionExecution({
    actionId,
    tenantId,
    operatorId,
    connectorId: 'none',
    connectorType: 'none',
    executionState: 'REJECTED',
    requestPayload: {},
    responsePayload: { ok: false, message },
    message,
    traceId,
  });
}

export async function approveGovernedAction(params: {
  actionId: string;
  tenantId: string;
  operatorId: string;
  approvalState: 'APPROVED' | 'REJECTED';
  rationale: string;
  traceId: string;
}) {
  const executionMode = resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE);
  if (executionMode !== 'high-risk') {
    throw new Error('FAIL_CLOSED: Standard mode does not allow action approval.');
  }
  requireLicensedCapability('high_risk');
  if (!params.rationale.trim() || params.rationale.trim().length < 10) {
    throw new Error('FAIL_CLOSED: Add a short reason with at least 10 characters before approval.');
  }
  return recordActionApproval({
    actionId: params.actionId,
    tenantId: params.tenantId,
    operatorId: params.operatorId,
    approvalState: params.approvalState,
    rationale: params.rationale.trim(),
    traceId: params.traceId,
  });
}

export async function executeGovernedAction(params: {
  actionId: string;
  tenantId: string;
  operatorId: string;
  traceId: string;
  connectorId?: string;
  payload?: unknown;
  routeKey?: string;
}) {
  const executionMode = resolveExecutionMode(process.env.SOLOMON_EXECUTION_MODE);
  const highRiskLicensed = systemHighRiskAllowed();
  const plan = getActionPlan(params.actionId, params.tenantId);
  if (!plan) {
    throw new Error(`FAIL_CLOSED: Action plan not found or tenant mismatch: ${params.actionId}`);
  }

  const reject = async (message: string) => {
    logger.warn('action-authority', 'Execution rejected', {
      actionId: params.actionId,
      tenantId: params.tenantId,
      operatorId: params.operatorId,
      traceId: params.traceId,
      message,
    });
    return rejectExecutionAttempt(params.actionId, params.tenantId, params.operatorId, params.traceId, message);
  };

  if (executionMode !== 'high-risk') {
    return reject('FAIL_CLOSED: Standard mode blocks action execution.');
  }
  if (!highRiskLicensed) {
    return reject('FAIL_CLOSED: Device activation is required before high-risk execution can run.');
  }
  if (plan.requiresApproval && plan.approvalState !== 'APPROVED') {
    return reject('FAIL_CLOSED: Approve this action before you try to run it.');
  }

  const decisionResponse = loadDecisionResponse(plan.decisionId, params.tenantId);
  if (!governanceAllowsExecution(decisionResponse)) {
    return reject('FAIL_CLOSED: Governance is not allowing this action right now.');
  }

  // A queued human review is the authority of record for its decision. Until this gate the
  // review engine only recorded an opinion — nothing read it back — so a reviewer's REJECT or a
  // still-PENDING item let execution proceed on governance alone. Absence of a review item means
  // no review was required, so unreviewed decisions keep their previous behaviour, and only
  // APPROVED clears the gate: this check can refuse, never permit.
  const review = getReviewItemByDecision(plan.decisionId, params.tenantId);
  if (review && review.status !== 'APPROVED') {
    return reject(
      `FAIL_CLOSED: Human review of this decision is ${review.status}. Approve the review before you run this action.`,
    );
  }

  const payload = params.payload ?? plan.payloadTemplate;
  if (!isObjectPayload(payload) || Object.keys(payload).length === 0) {
    return reject('FAIL_CLOSED: Action payload must be a non-empty JSON object.');
  }

  const routing = await selectConnectors({ capability: plan.capability });
  const selected = params.connectorId
    ? routing.matched.find((adapter) => adapter.connector.id === params.connectorId)
    : routing.matched.find((adapter) => adapter.connector.id === plan.preferredConnectorId) ?? routing.matched[0];

  if (!selected) {
    return reject(`FAIL_CLOSED: No healthy connector is ready for capability ${plan.capability}.`);
  }

  try {
    logger.info('action-authority', 'Execution attempt starting', {
      actionId: params.actionId,
      tenantId: params.tenantId,
      operatorId: params.operatorId,
      connectorId: selected.connector.id,
      connectorType: selected.connector.type,
      traceId: params.traceId,
    });
    const result = await selected.execute({
      intent: 'action',
      capability: plan.capability,
      payload,
      routeKey: params.routeKey,
      requireStructuredJson: false,
      requireToolCalling: false,
      allowImageInput: false,
      allowStreaming: false,
    });

    return recordActionExecution({
      actionId: params.actionId,
      tenantId: params.tenantId,
      operatorId: params.operatorId,
      connectorId: selected.connector.id,
      connectorType: selected.connector.type,
      executionState: 'SUCCEEDED',
      requestPayload: payload,
      responsePayload: result.normalized.normalizedPayload,
      message: 'Action ran successfully.',
      traceId: params.traceId,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return recordActionExecution({
      actionId: params.actionId,
      tenantId: params.tenantId,
      operatorId: params.operatorId,
      connectorId: selected.connector.id,
      connectorType: selected.connector.type,
      executionState: 'FAILED',
      requestPayload: payload,
      responsePayload: { ok: false, message },
      message,
      traceId: params.traceId,
    });
  }
}

export function actionPlanForReplay(decisionId: string, tenantId: string): ActionPlanItem[] {
  return listActionPlans(decisionId, tenantId);
}

