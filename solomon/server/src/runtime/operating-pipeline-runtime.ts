import { listOperatingState, type OperatingTask, type OperatingSurface } from '../storage/operating-system.js';
import { createExecutionPackage, type ExecutionRecord, type ExecutionProofType } from './execution-runtime.js';
import { createOutcomeExpectation, type OutcomeRecord } from './outcome-runtime.js';
import { buildAttackOrder, type AttackOrderReport } from './attack-order-engine.js';
import { buildFounderOperationsBriefing, type FounderOperationsBriefing } from './founder-operations.js';
import { runAutonomousMaterialization, type AutonomousMaterializationResult } from './materialization-runtime.js';
import { appendAuditEvent } from '../storage/db.js';

export interface OperatingPipelineRequest {
  tenantId?: string;
  surface?: OperatingSurface;
  request: string;
  approved: boolean;
  createExecutions?: boolean;
  createOutcomes?: boolean;
  /**
   * The authenticated operator driving this run (the governed ROOT route passes it). When present, the run —
   * plan-only or materialized — is appended to the tenant's governed audit chain under this identity, AND the
   * materialized Kingmaker lifecycle records this operator as its requester, so a YELLOW brief it produces must
   * be approved by a DISTINCT identity (decideScopeBrief refuses the operator's self-approval).
   */
  actorId?: string;
}

export interface OperatingPipelineResult {
  materialization: AutonomousMaterializationResult;
  executions: ExecutionRecord[];
  outcomes: OutcomeRecord[];
  attackOrder?: AttackOrderReport;
  founderBriefing?: FounderOperationsBriefing;
  responsePlain: string;
}

function proofRequirementsForTask(task: OperatingTask): ExecutionProofType[] {
  const text = `${task.title} ${task.summary} ${task.expectedImpact}`.toLowerCase();
  if (/code|program|api|database|build|test|launcher/.test(text)) return ['BUILD_LOG', 'TEST_RESULT'];
  if (/fabricat|print|gcode|stl|machine/.test(text)) return ['FILE_ARTIFACT', 'AUDIT_EVENT'];
  if (/customer|merchant|crm|email|calendar|connector|notify/.test(text)) return ['CONNECTOR_RESULT', 'AUDIT_EVENT'];
  return ['AUDIT_EVENT', 'USER_CONFIRMATION'];
}

function expectedMetricForTask(task: OperatingTask): { metricName: string; expectedValue: number; unit: string; rationale: string } {
  const text = `${task.title} ${task.summary} ${task.expectedImpact}`.toLowerCase();
  if (/revenue|sale|merchant|customer|lead|conversion/.test(text)) {
    return {
      metricName: 'revenue_or_conversion_lift',
      expectedValue: 1,
      unit: 'positive_lift',
      rationale: 'Task is expected to improve revenue, conversion, customer activation, or merchant outcome.',
    };
  }
  if (/risk|governance|security|audit|approval/.test(text)) {
    return {
      metricName: 'risk_reduction_confirmed',
      expectedValue: 1,
      unit: 'confirmed',
      rationale: 'Task is expected to reduce governance, security, privacy, or execution risk.',
    };
  }
  if (/build|code|api|database|test|launcher/.test(text)) {
    return {
      metricName: 'artifact_verified',
      expectedValue: 1,
      unit: 'verified_artifact',
      rationale: 'Task is expected to produce a runnable or inspectable artifact.',
    };
  }
  return {
    metricName: 'task_value_confirmed',
    expectedValue: 1,
    unit: 'confirmed',
    rationale: 'Task is expected to create measurable operational progress.',
  };
}

function auditPipeline(input: OperatingPipelineRequest, tenantId: string, event: 'planned' | 'materialized', payload: Record<string, unknown>): void {
  const actorId = String(input.actorId ?? '').trim();
  if (!actorId) return;
  appendAuditEvent({
    tenantId, userId: actorId, mutationType: `operating_pipeline.${event}`, entityType: 'operating_pipeline', entityId: String(payload.lifecycleId ?? payload.planId ?? 'plan'),
    operation: `operating_pipeline.${event}`, payload,
  });
}

export function runOperatingPipeline(input: OperatingPipelineRequest): OperatingPipelineResult {
  const materialization = runAutonomousMaterialization({
    tenantId: input.tenantId,
    surface: input.surface,
    request: input.request,
    approved: input.approved,
    requesterUserId: String(input.actorId ?? '').trim() || undefined,
  });

  if (!input.approved || !materialization.materialized) {
    auditPipeline(input, materialization.plan.tenantId, 'planned', {
      approved: false, domain: materialization.plan.domain, riskClass: materialization.plan.riskClass, verdict: materialization.plan.verdict,
    });
    return {
      materialization,
      executions: [],
      outcomes: [],
      responsePlain: materialization.responsePlain,
    };
  }

  const tenantId = materialization.plan.tenantId;
  const executions: ExecutionRecord[] = [];
  const outcomes: OutcomeRecord[] = [];

  const state = listOperatingState(tenantId);
  const materializedTaskIds = new Set(materialization.materialized.taskIds);
  const tasks = state.tasks.filter((task) => materializedTaskIds.has(task.taskId));

  if (input.createExecutions !== false) {
    for (const task of tasks) {
      const execution = createExecutionPackage({
        tenantId,
        taskId: task.taskId,
        objectiveId: task.objectiveId,
        projectId: task.projectId,
        title: `Execute: ${task.title}`,
        requiredInputs: ['approved operating task', 'success criteria', 'proof requirements'],
        requiredNodes: ['SOLOMON_RUNTIME'],
        successCriteria: [task.expectedImpact || 'Task completes with required proof.'],
        failureCriteria: ['Required proof missing.', 'Execution blocked by governance.', 'Execution node reports failure.'],
        proofRequirements: proofRequirementsForTask(task),
        rollbackPath: 'Pause task, preserve audit trail, and restore last verified state.',
        requiresApproval: task.requiresApproval === 1,
        riskClass: task.priority === 'CRITICAL' ? 'HIGH' : task.priority === 'HIGH' ? 'MEDIUM' : 'LOW',
      });
      executions.push(execution);

      if (input.createOutcomes !== false) {
        const expected = expectedMetricForTask(task);
        outcomes.push(createOutcomeExpectation({
          tenantId,
          executionId: execution.executionId,
          projectId: task.projectId,
          objectiveId: task.objectiveId,
          taskId: task.taskId,
          metricName: expected.metricName,
          expectedValue: expected.expectedValue,
          unit: expected.unit,
          successThreshold: expected.expectedValue,
          comparison: 'GREATER_OR_EQUAL',
          rationale: expected.rationale,
        }));
      }
    }
  }

  auditPipeline(input, tenantId, 'materialized', {
    approved: true,
    riskClass: materialization.plan.riskClass,
    lifecycleId: materialization.materialized.lifecycleId ?? null,
    buildProgramId: materialization.materialized.buildProgramId ?? null,
    scopeBriefId: materialization.materialized.scopeBriefId ?? null,
    founderReviewId: materialization.materialized.founderReviewId ?? null,
    taskIds: materialization.materialized.taskIds,
    executionIds: executions.map((e) => e.executionId),
    outcomeIds: outcomes.map((o) => o.outcomeId),
  });

  const updatedState = listOperatingState(tenantId);
  const attackOrder = buildAttackOrder(updatedState, 12);
  const founderBriefing = buildFounderOperationsBriefing(updatedState);

  const responsePlain = [
    'Operating pipeline completed.',
    '',
    `Project: ${materialization.materialized.projectId}`,
    `Objective: ${materialization.materialized.objectiveId}`,
    `Tasks created: ${materialization.materialized.taskIds.length}`,
    `Execution packages created: ${executions.length}`,
    `Outcome expectations created: ${outcomes.length}`,
    materialization.materialized.founderReviewId ? `Founder review: ${materialization.materialized.founderReviewId}` : 'Founder review: not required',
    '',
    attackOrder.topItems[0] ? `Attack first: ${attackOrder.topItems[0].title}` : 'Attack first: no active item detected',
    '',
    founderBriefing.morningBriefingPlain,
  ].join('\n');

  return {
    materialization,
    executions,
    outcomes,
    attackOrder,
    founderBriefing,
    responsePlain,
  };
}
