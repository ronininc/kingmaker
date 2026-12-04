import type {
  BoundaryActionRecord,
  CapabilityPermissionDecision,
  LearningBoundaryRecord,
  PolicyDecisionRecord,
  RecoveryAttentionItem,
  RuntimeSnapshotRecord,
  ScheduledJobRecord,
  StateTransitionRecord,
  SystemEventEnvelope,
  WorkflowInstance,
  WorkflowStepResult,
} from '../../../../contracts/types.js';

export function parseJsonObject(value: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(value || '{}') as Record<string, unknown>;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function parseJsonArray(value: string): unknown[] {
  try {
    const parsed = JSON.parse(value || '[]') as unknown[];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function parseStringArray(value: string): string[] {
  return parseJsonArray(value).filter((entry): entry is string => typeof entry === 'string');
}

export function mapPolicyRecord(record: {
  id: string;
  tenantId: string;
  subjectType: string;
  subjectId: string;
  policyDomain: string;
  outcome: PolicyDecisionRecord['outcome'];
  reasonCode: string;
  detailPlain: string;
  inputJson: string;
  createdAt: string;
  ledgerHash: string;
}): PolicyDecisionRecord {
  return {
    id: record.id,
    tenantId: record.tenantId,
    subjectType: record.subjectType,
    subjectId: record.subjectId,
    policyDomain: record.policyDomain,
    outcome: record.outcome,
    reasonCode: record.reasonCode,
    detailPlain: record.detailPlain,
    input: parseJsonObject(record.inputJson),
    createdAt: record.createdAt,
    ledgerHash: record.ledgerHash,
  };
}

export function mapPermissionRecord(record: {
  id: string;
  tenantId: string;
  userId: string;
  capabilityKey: string;
  runtimeEdition: string;
  role: string;
  authorityMode: string;
  internetMode: string;
  sandboxMode: string;
  hardwareState: string;
  installedEntitlementsJson: string;
  outcome: CapabilityPermissionDecision['outcome'];
  reasonCode: string;
  createdAt: string;
  ledgerHash: string;
}): CapabilityPermissionDecision {
  return {
    id: record.id,
    tenantId: record.tenantId,
    userId: record.userId,
    capabilityKey: record.capabilityKey,
    runtimeEdition: record.runtimeEdition as CapabilityPermissionDecision['runtimeEdition'],
    role: record.role,
    authorityMode: record.authorityMode,
    internetMode: record.internetMode as CapabilityPermissionDecision['internetMode'],
    sandboxMode: record.sandboxMode,
    hardwareState: record.hardwareState,
    installedEntitlements: parseStringArray(record.installedEntitlementsJson),
    outcome: record.outcome,
    reasonCode: record.reasonCode,
    createdAt: record.createdAt,
    ledgerHash: record.ledgerHash,
  };
}

export function mapStateTransitionRecord(record: StateTransitionRecord): StateTransitionRecord {
  return { ...record };
}

export function mapSystemEventRecord(record: {
  id: string;
  schemaVersion: string;
  eventType: string;
  tenantId: string;
  userId: string;
  sessionId: string | null;
  workflowId: string | null;
  idempotencyKey: string;
  causalEventId: string | null;
  payloadJson: string;
  createdAt: string;
  ledgerHash: string;
}): SystemEventEnvelope {
  return {
    id: record.id,
    schemaVersion: record.schemaVersion,
    eventType: record.eventType,
    tenantId: record.tenantId,
    userId: record.userId,
    sessionId: record.sessionId,
    workflowId: record.workflowId,
    idempotencyKey: record.idempotencyKey,
    causalEventId: record.causalEventId,
    payload: parseJsonObject(record.payloadJson),
    createdAt: record.createdAt,
    ledgerHash: record.ledgerHash,
  };
}

export function mapWorkflowInstanceRecord(record: {
  id: string;
  tenantId: string;
  workflowType: string;
  subjectType: string;
  subjectId: string;
  currentStep: string;
  status: WorkflowInstance['status'];
  checkpointJson: string;
  recoveryPolicyJson: string;
  createdAt: string;
  updatedAt: string;
}): WorkflowInstance {
  return {
    id: record.id,
    tenantId: record.tenantId,
    workflowType: record.workflowType,
    subjectType: record.subjectType,
    subjectId: record.subjectId,
    currentStep: record.currentStep,
    status: record.status,
    checkpoint: parseJsonObject(record.checkpointJson),
    recoveryPolicy: parseJsonObject(record.recoveryPolicyJson),
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function mapWorkflowStepRecord(record: {
  id: string;
  workflowId: string;
  stepKey: string;
  stepOrder: number;
  status: WorkflowStepResult['status'];
  prerequisiteJson: string;
  resultJson: string;
  compensationJson: string;
  startedAt: string | null;
  completedAt: string | null;
}): WorkflowStepResult {
  return {
    id: record.id,
    workflowId: record.workflowId,
    stepKey: record.stepKey,
    stepOrder: record.stepOrder,
    status: record.status,
    prerequisite: parseJsonArray(record.prerequisiteJson),
    result: parseJsonObject(record.resultJson),
    compensation: parseJsonObject(record.compensationJson),
    startedAt: record.startedAt,
    completedAt: record.completedAt,
  };
}

export function mapBoundaryActionRecord(record: {
  id: string;
  tenantId: string;
  boundaryType: string;
  boundaryClass: BoundaryActionRecord['boundaryClass'];
  direction: BoundaryActionRecord['direction'];
  targetLabel: string;
  requestJson: string;
  resultJson: string;
  outcome: string;
  actorId: string;
  createdAt: string;
  ledgerHash: string;
}): BoundaryActionRecord {
  return {
    id: record.id,
    tenantId: record.tenantId,
    boundaryType: record.boundaryType,
    boundaryClass: record.boundaryClass,
    direction: record.direction,
    targetLabel: record.targetLabel,
    request: parseJsonObject(record.requestJson),
    result: parseJsonObject(record.resultJson),
    outcome: record.outcome,
    actorId: record.actorId,
    createdAt: record.createdAt,
    ledgerHash: record.ledgerHash,
  };
}

export function mapScheduledJobRecord(record: {
  id: string;
  tenantId: string;
  jobType: string;
  workflowId: string | null;
  scheduleKey: string;
  timezone: string;
  status: ScheduledJobRecord['status'];
  runAt: string;
  nextRunAt: string | null;
  retryAfter: string | null;
  dedupeKey: string;
  payloadJson: string;
  leaseToken: string | null;
  leasedAt: string | null;
  completedAt: string | null;
}): ScheduledJobRecord {
  return {
    id: record.id,
    tenantId: record.tenantId,
    jobType: record.jobType,
    workflowId: record.workflowId,
    scheduleKey: record.scheduleKey,
    timezone: record.timezone,
    status: record.status,
    runAt: record.runAt,
    nextRunAt: record.nextRunAt,
    retryAfter: record.retryAfter,
    dedupeKey: record.dedupeKey,
    payload: parseJsonObject(record.payloadJson),
    leaseToken: record.leaseToken,
    leasedAt: record.leasedAt,
    completedAt: record.completedAt,
  };
}

export function mapRuntimeSnapshotRecord(record: Omit<RuntimeSnapshotRecord, 'runtimeEdition'> & { runtimeEdition: string }): RuntimeSnapshotRecord {
  return {
    ...record,
    runtimeEdition: record.runtimeEdition as RuntimeSnapshotRecord['runtimeEdition'],
  };
}

export function mapLearningBoundaryRecord(record: {
  id: string;
  tenantId: string;
  sourceType: string;
  sourceLabel: string;
  recordType: string;
  status: LearningBoundaryRecord['status'];
  confidence: number;
  payloadJson: string;
  reversibleToken: string | null;
  createdAt: string;
  updatedAt: string;
}): LearningBoundaryRecord {
  return {
    id: record.id,
    tenantId: record.tenantId,
    sourceType: record.sourceType,
    sourceLabel: record.sourceLabel,
    recordType: record.recordType,
    status: record.status,
    confidence: record.confidence,
    payload: parseJsonObject(record.payloadJson),
    reversibleToken: record.reversibleToken,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function mapRecoveryAttentionItem(record: RecoveryAttentionItem): RecoveryAttentionItem {
  return { ...record };
}

