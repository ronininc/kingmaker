import { appendLedger } from '../storage/ledger.js';
import { getGovernanceStorage } from '../storage/db.js';
import { generateId } from '../utils/ids.js';
import { normalizeTenantId } from './tenant-context.js';

export type GovernedOrchestrationStepStatus = 'PLANNED' | 'BLOCKED' | 'AWAITING_APPROVAL' | 'PROVEN' | 'FAILED';
export type GovernedOrchestrationStatus = 'PLANNING_ONLY' | 'BLOCKED_DEPENDENCIES' | 'READY_FOR_OPERATOR_APPROVAL';

export interface GovernedOrchestrationStep {
  stepId: string;
  title: string;
  status: GovernedOrchestrationStepStatus;
  requiredProof: string[];
  blocker: string | null;
}

export interface GovernedOrchestrationPlan {
  planId: string;
  tenantId: string;
  userId: string;
  goal: string;
  status: GovernedOrchestrationStatus;
  steps: GovernedOrchestrationStep[];
  blockers: string[];
  rollbackPlan: string[];
  createdAt: string;
  updatedAt: string;
  auditEventId: string;
  disclosure: string;
}

export function decomposeGovernedGoal(params: {
  tenantId?: string;
  userId?: string;
  goal: string;
  approvalsAvailable?: boolean;
}): GovernedOrchestrationPlan {
  const tenantId = normalizeTenantId(params.tenantId);
  const now = new Date().toISOString();
  const goal = params.goal.trim();
  const needsApproval = /deploy|release|package|network|internet|machine|fabricat|delete|overwrite|payment/i.test(goal);
  const blockers = [
    ...(needsApproval && params.approvalsAvailable !== true ? ['Operator approval required before execution.'] : []),
    'Runtime proof must be attached before any completed-state claim.',
  ];
  const steps: GovernedOrchestrationStep[] = [
    {
      stepId: generateId('ostep'),
      title: 'Normalize goal and classify capability',
      status: 'PLANNED',
      requiredProof: ['capability classification', 'risk tier'],
      blocker: null,
    },
    {
      stepId: generateId('ostep'),
      title: 'Acquire evidence and memory context',
      status: 'PLANNED',
      requiredProof: ['memory IDs used', 'uploaded context IDs used or ignored'],
      blocker: null,
    },
    {
      stepId: generateId('ostep'),
      title: 'Execute only reversible or approved steps',
      status: needsApproval && params.approvalsAvailable !== true ? 'AWAITING_APPROVAL' : 'PLANNED',
      requiredProof: ['step proof record', 'rollback plan'],
      blocker: needsApproval && params.approvalsAvailable !== true ? 'Approval checkpoint not satisfied.' : null,
    },
    {
      stepId: generateId('ostep'),
      title: 'Verify outputs and write audit/session/memory records',
      status: 'PLANNED',
      requiredProof: ['artifact proof', 'audit event', 'session record', 'memory linkage'],
      blocker: null,
    },
  ];
  const plan: GovernedOrchestrationPlan = {
    planId: generateId('oplan'),
    tenantId,
    userId: params.userId || 'orchestration-runtime',
    goal,
    status: blockers.length > 0 ? 'BLOCKED_DEPENDENCIES' : 'READY_FOR_OPERATOR_APPROVAL',
    steps,
    blockers,
    rollbackPlan: [
      'Do not mutate release artifacts without explicit approval.',
      'Do not delete or overwrite generated proof.',
      'Fail closed and report incomplete steps if verification is missing.',
    ],
    createdAt: now,
    updatedAt: now,
    auditEventId: '',
    disclosure: 'This is a governed orchestration plan. No autonomous background execution is promised or performed.',
  };

  const ledger = appendLedger({
    tenantId: plan.tenantId,
    userId: plan.userId,
    requestPayload: {
      action: 'orchestration.plan.create',
      goal,
    },
    responsePayload: {
      planId: plan.planId,
      status: plan.status,
      blockerCount: plan.blockers.length,
    },
    recordType: 'ACTION',
  });
  plan.auditEventId = ledger.hash;

  getGovernanceStorage().write('decomposeGovernedGoal', (db) => {
    db.prepare(`
      INSERT INTO governed_orchestration_plans
        (planId, tenantId, userId, goal, status, stepsJson, blockersJson, rollbackPlanJson, createdAt, updatedAt, auditEventId)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      plan.planId,
      plan.tenantId,
      plan.userId,
      plan.goal,
      plan.status,
      JSON.stringify(plan.steps),
      JSON.stringify(plan.blockers),
      JSON.stringify(plan.rollbackPlan),
      plan.createdAt,
      plan.updatedAt,
      plan.auditEventId,
    );
  });

  return plan;
}

export function cannotCompleteContract(goal: string, blockers: string[]): {
  status: 'CANNOT_COMPLETE_WITHOUT_PROOF';
  goal: string;
  blockers: string[];
  nextSafeStep: string;
} {
  return {
    status: 'CANNOT_COMPLETE_WITHOUT_PROOF',
    goal,
    blockers,
    nextSafeStep: blockers[0] || 'Attach proof and rerun the governed verification step.',
  };
}
