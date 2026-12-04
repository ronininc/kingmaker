import type {
  ApprovalRequestRecord,
  BackendStore,
  GeneratedArtifactRecord,
  ObjectiveRecord,
  PlanPackageRecord,
  PlanTaskRecord,
} from './schema.js';

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function includesAny(value: string, needles: string[]): boolean {
  const lower = value.toLowerCase();
  return needles.some((needle) => lower.includes(needle));
}

export interface CompiledObjectivePackage {
  plan: PlanPackageRecord;
  tasks: PlanTaskRecord[];
  artifacts: GeneratedArtifactRecord[];
  approvals: ApprovalRequestRecord[];
  compiler: {
    doctrine: 'GOVERNED_OBJECTIVE_OPERATOR';
    buildLevel: PlanPackageRecord['buildLevel'];
    readinessState: PlanPackageRecord['readinessState'];
    externalActionRequiresApproval: true;
    numericalEstimatesPolicy: 'UNKNOWN_UNLESS_EVIDENCE_BACKED';
  };
}

interface ObjectiveBlueprint {
  recommendedPath: string;
  noActionPath: string;
  zeroCostPath: string;
  lowCostPath: string;
  requestedActionPath: string;
  selectedPathRationale: string;
  taskTemplates: Array<{
    label: string;
    description: string;
    requiresApproval: boolean;
    connectorRequired: string | null;
  }>;
  artifactTemplates: Array<{
    artifactType: GeneratedArtifactRecord['artifactType'];
    title: string;
    content: string;
    requiresReview: boolean;
  }>;
}

function revenueBlueprint(objective: ObjectiveRecord): ObjectiveBlueprint {
  return {
    recommendedPath: 'Customer Reactivation Campaign',
    noActionPath: 'Take no action and continue measuring baseline revenue, retention, and customer response signals.',
    zeroCostPath: 'Use existing CRM customers for manual follow-up, retention messaging, dormant lead reactivation, and offer refinement before paid acquisition.',
    lowCostPath: 'Create a constrained retargeting, SMS, or email campaign only after CRM follow-up gaps are packaged.',
    requestedActionPath: 'Honor requested campaign direction only after cost, evidence, connector availability, and approval checks are recorded.',
    selectedPathRationale: 'Existing customer reactivation is the minimum-cost path likely to improve revenue before new capital spend. No ROI or success probability is asserted without business evidence.',
    taskTemplates: [
      {
        label: 'Segment existing customers',
        description: 'Identify active, dormant, high-value, follow-up, and lost customer groups from CRM data. If CRM data is missing, mark the evidence gap instead of inventing segmentation.',
        requiresApproval: false,
        connectorRequired: 'crm',
      },
      {
        label: 'Build reactivation messaging package',
        description: 'Create email, SMS, and call-script assets tied to the confirmed objective and success metric.',
        requiresApproval: false,
        connectorRequired: null,
      },
      {
        label: 'Build follow-up workflow',
        description: 'Create a staged follow-up sequence with owner, timing, trigger, and stop conditions.',
        requiresApproval: false,
        connectorRequired: 'crm',
      },
      {
        label: 'Define tracking and reporting',
        description: 'Define KPIs, measurement windows, and outcome replay checkpoints. Numerical targets remain UNKNOWN unless supported by data.',
        requiresApproval: false,
        connectorRequired: null,
      },
      {
        label: 'Approve customer-facing deployment',
        description: 'External customer contact requires explicit approval before sending, publishing, or triggering automation.',
        requiresApproval: true,
        connectorRequired: 'approval_gate',
      },
    ],
    artifactTemplates: [
      {
        artifactType: 'STRATEGY',
        title: 'Customer Reactivation Strategy',
        content: `Objective: ${objective.confirmedGoal}\nRecommended path: Customer Reactivation Campaign\nWhy: Minimum necessary cost before paid acquisition.\nSuccess metric: ${objective.successMetric}\nUnsupported estimates: UNKNOWN until CRM or historical evidence is attached.`,
        requiresReview: true,
      },
      {
        artifactType: 'AUDIENCE',
        title: 'Audience Segmentation Plan',
        content: 'Segments to inspect: active customers, dormant customers, high-value customers, abandoned leads, lost opportunities, and customers with incomplete follow-up. Use real CRM data only.',
        requiresReview: true,
      },
      {
        artifactType: 'EMAIL',
        title: 'Email Reactivation Sequence Draft',
        content: 'Sequence shell: 1) reconnection message, 2) value reminder, 3) offer or next-step prompt, 4) final check-in. Must be adapted to merchant voice and approved before sending.',
        requiresReview: true,
      },
      {
        artifactType: 'SMS',
        title: 'SMS Reactivation Sequence Draft',
        content: 'SMS shell: concise opt-in respectful reactivation touchpoints. Must respect consent, local rules, and customer contact permissions before use.',
        requiresReview: true,
      },
      {
        artifactType: 'CRM_WORKFLOW',
        title: 'CRM Follow-Up Workflow',
        content: 'Workflow: segment → message → wait → follow-up → outcome mark → replay. Stop conditions: customer replies, opts out, purchase completes, or owner cancels.',
        requiresReview: true,
      },
      {
        artifactType: 'TRACKING_PLAN',
        title: 'Revenue Tracking Plan',
        content: 'Track sent count, response count, booked calls, closed sales, recovered revenue, unsubscribes, complaints, and manual effort. Estimates remain UNKNOWN until measured.',
        requiresReview: true,
      },
      {
        artifactType: 'DEPLOYMENT_CHECKLIST',
        title: 'Deployment Readiness Checklist',
        content: 'Confirm customer permissions, message approval, CRM segment accuracy, owner approval, tracking fields, rollback path, and replay date before launch.',
        requiresReview: true,
      },
    ],
  };
}

function buildBlueprint(objective: ObjectiveRecord): ObjectiveBlueprint {
  return {
    recommendedPath: 'Backend-first implementation package',
    noActionPath: 'Pause implementation and preserve current runtime state.',
    zeroCostPath: 'Use existing repository code, local tests, existing Cloudflare assets, and current connectors before buying infrastructure.',
    lowCostPath: 'Add only the smallest required managed service after local proof fails or durability requires it.',
    requestedActionPath: 'Build the requested system component after objective, dependencies, rollback path, and proof command are recorded.',
    selectedPathRationale: 'Backend-first work reduces architecture theater and creates auditable operational capability before UI polish.',
    taskTemplates: [
      {
        label: 'Confirm technical objective',
        description: `Confirmed goal: ${objective.confirmedGoal}. Scope: ${objective.scopeBoundary}.`,
        requiresApproval: false,
        connectorRequired: null,
      },
      {
        label: 'Define backend contract',
        description: 'Create or update schema, route contract, store interface, and truthful failure states.',
        requiresApproval: false,
        connectorRequired: 'repository',
      },
      {
        label: 'Implement durable pathway',
        description: 'Ensure data objects survive runtime restart when durable storage is available.',
        requiresApproval: false,
        connectorRequired: 'database',
      },
      {
        label: 'Create proof command',
        description: 'Create a repeatable proof path that validates health, objective intake, package creation, and persistence.',
        requiresApproval: false,
        connectorRequired: null,
      },
      {
        label: 'Approve production deployment',
        description: 'Production deployment requires explicit operator approval and rollback awareness.',
        requiresApproval: true,
        connectorRequired: 'approval_gate',
      },
    ],
    artifactTemplates: [
      {
        artifactType: 'STRATEGY',
        title: 'Backend Implementation Strategy',
        content: `Objective: ${objective.confirmedGoal}\nPath: Backend-first implementation\nDoctrine: guts before skin. Build durable operational capability before interface polish.`,
        requiresReview: true,
      },
      {
        artifactType: 'TRACKING_PLAN',
        title: 'Backend Proof Plan',
        content: 'Proof requirements: /api/health returns JSON, /api/ask creates objective/package/decision, /api/objectives lists persisted objectives, /api/plans lists package records.',
        requiresReview: true,
      },
      {
        artifactType: 'RISK_REVIEW',
        title: 'Implementation Risk Review',
        content: 'Risks: compile drift, route/store mismatch, migration failure, false readiness, external deployment before proof. Mitigation: schema/store parity and proof-first deployment.',
        requiresReview: true,
      },
      {
        artifactType: 'DEPLOYMENT_CHECKLIST',
        title: 'Backend Deployment Checklist',
        content: 'Verify build, D1 binding, migrations, health endpoint, objective route, ask route, and rollback command before declaring production-ready.',
        requiresReview: true,
      },
    ],
  };
}

function genericBlueprint(objective: ObjectiveRecord): ObjectiveBlueprint {
  return {
    recommendedPath: 'Governed objective package',
    noActionPath: 'Take no action until the objective, authority, and success metric are clarified.',
    zeroCostPath: 'Use existing records, staff process, available tools, and manual verification before spending money.',
    lowCostPath: 'Use a constrained pilot with a fixed success metric and explicit stop condition.',
    requestedActionPath: 'Proceed with the requested path only after authority and evidence gaps are logged.',
    selectedPathRationale: 'The safest general path is to package the objective, expose assumptions, evaluate alternatives, and require approval before external action.',
    taskTemplates: [
      {
        label: 'Clarify objective',
        description: `Objective: ${objective.objectiveText}. Confirmed goal: ${objective.confirmedGoal}.`,
        requiresApproval: false,
        connectorRequired: null,
      },
      {
        label: 'Evaluate alternatives',
        description: 'Compare no-action, zero-cost, low-cost, and requested-action paths.',
        requiresApproval: false,
        connectorRequired: null,
      },
      {
        label: 'Package recommended path',
        description: 'Create strategy, risk review, success metric, and deployment checklist artifacts.',
        requiresApproval: false,
        connectorRequired: null,
      },
      {
        label: 'Request approval before external action',
        description: 'No external, financial, destructive, or customer-facing action proceeds without explicit authority.',
        requiresApproval: true,
        connectorRequired: 'approval_gate',
      },
    ],
    artifactTemplates: [
      {
        artifactType: 'STRATEGY',
        title: 'Governed Objective Strategy',
        content: `Objective: ${objective.confirmedGoal}\nScope: ${objective.scopeBoundary}\nBudget boundary: ${objective.budgetBoundary}\nSuccess metric: ${objective.successMetric}`,
        requiresReview: true,
      },
      {
        artifactType: 'RISK_REVIEW',
        title: 'Risk and Authority Review',
        content: `Authority scope: ${objective.authorityScope}\nUnsupported numerical estimates: UNKNOWN\nExternal action: approval required.`,
        requiresReview: true,
      },
      {
        artifactType: 'DEPLOYMENT_CHECKLIST',
        title: 'Objective Readiness Checklist',
        content: 'Confirm owner, evidence, scope, budget, approval authority, connectors, rollback path, and replay checkpoint before execution.',
        requiresReview: true,
      },
    ],
  };
}

export function blueprintForObjective(objective: ObjectiveRecord): ObjectiveBlueprint {
  const text = `${objective.objectiveText} ${objective.confirmedGoal}`;
  if (includesAny(text, ['revenue', 'sales', 'customer', 'retention', 'reactivation', 'lead', 'merchant'])) return revenueBlueprint(objective);
  if (includesAny(text, ['build', 'deploy', 'code', 'workflow', 'app', 'backend', 'frontend', 'runtime', 'database'])) return buildBlueprint(objective);
  return genericBlueprint(objective);
}

export async function compileObjectivePackage(store: BackendStore, objective: ObjectiveRecord): Promise<CompiledObjectivePackage> {
  const blueprint = blueprintForObjective(objective);
  const plan = await store.createPlanPackage({
    id: nowId('plan'),
    tenantId: objective.tenantId,
    objectiveId: objective.id,
    buildLevel: 'DEPLOYMENT_PACKAGE',
    readinessState: 'PACKAGED',
    approvalStatus: 'REQUIRED',
    recommendedPath: blueprint.recommendedPath,
    noActionPath: blueprint.noActionPath,
    zeroCostPath: blueprint.zeroCostPath,
    lowCostPath: blueprint.lowCostPath,
    requestedActionPath: blueprint.requestedActionPath,
    selectedPathRationale: blueprint.selectedPathRationale,
  });

  const tasks: PlanTaskRecord[] = [];
  for (const task of blueprint.taskTemplates) {
    tasks.push(await store.createPlanTask({
      id: nowId('task'),
      tenantId: objective.tenantId,
      planId: plan.id,
      label: task.label,
      description: task.description,
      status: task.requiresApproval ? 'WAITING_FOR_APPROVAL' : 'READY',
      requiresApproval: task.requiresApproval,
      connectorRequired: task.connectorRequired,
    }));
  }

  const artifacts: GeneratedArtifactRecord[] = [];
  for (const artifact of blueprint.artifactTemplates) {
    artifacts.push(await store.createGeneratedArtifact({
      id: nowId('artifact'),
      tenantId: objective.tenantId,
      planId: plan.id,
      artifactType: artifact.artifactType,
      title: artifact.title,
      content: artifact.content,
      readinessState: 'BUILT',
      requiresReview: artifact.requiresReview,
    }));
  }

  const approvals = [await store.createApprovalRequest({
    id: nowId('approval'),
    tenantId: objective.tenantId,
    planId: plan.id,
    requestedAction: 'Approve this package before any external, financial, destructive, or customer-facing action.',
    reason: 'Solomon may prepare operational packages without approval. External reality-changing actions require explicit authority.',
    status: 'REQUIRED',
  })];

  return {
    plan,
    tasks,
    artifacts,
    approvals,
    compiler: {
      doctrine: 'GOVERNED_OBJECTIVE_OPERATOR',
      buildLevel: plan.buildLevel,
      readinessState: plan.readinessState,
      externalActionRequiresApproval: true,
      numericalEstimatesPolicy: 'UNKNOWN_UNLESS_EVIDENCE_BACKED',
    },
  };
}
