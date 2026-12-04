import { buildCapabilityGraph } from './capability-graph-builder.js';
import { resolveCapabilitiesForObjective } from './capability-resolution-engine.js';
import type {
  ApprovalRequestRecord,
  BackendStore,
  GeneratedArtifactRecord,
  ObjectiveRecord,
  PackageRunRecord,
  PlanPackageRecord,
} from './schema.js';
import type { ExecutionGraph, ExecutionGraphNode } from './execution-graph.js';

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function progressFor(nodes: ExecutionGraphNode[]): number {
  if (!nodes.length) return 0;
  const complete = nodes.filter((node) => node.status === 'COMPLETE').length;
  return Math.round((complete / nodes.length) * 100);
}

function statusFor(nodes: ExecutionGraphNode[]): ExecutionGraph['status'] {
  if (nodes.some((node) => node.status === 'BLOCKED' || node.status === 'FAILED')) return 'BLOCKED';
  if (nodes.some((node) => node.status === 'NEEDS_APPROVAL')) return 'WAITING_FOR_APPROVAL';
  if (nodes.every((node) => node.status === 'COMPLETE')) return 'COMPLETE';
  if (nodes.some((node) => node.status === 'RUNNING')) return 'RUNNING';
  return 'READY_FOR_REVIEW';
}

export interface CapabilityExecutionGraphResult {
  graph: ExecutionGraph;
  capabilityResolution: ReturnType<typeof resolveCapabilitiesForObjective>;
  capabilityGraphSummary: string;
}

export async function createCapabilityExecutionGraph(params: {
  store: BackendStore;
  objective: ObjectiveRecord;
  plan: PlanPackageRecord;
  artifacts: GeneratedArtifactRecord[];
  triggeredBy: string;
  env?: Record<string, unknown>;
  includeOptional?: boolean;
}): Promise<CapabilityExecutionGraphResult> {
  const capabilityResolution = resolveCapabilitiesForObjective({
    objectiveText: `${params.objective.objectiveText} ${params.objective.confirmedGoal} ${params.plan.recommendedPath}`,
    env: params.env ?? {},
    includeOptional: params.includeOptional ?? false,
  });

  const built = buildCapabilityGraph({
    objectiveId: params.objective.id,
    planId: params.plan.id,
    capabilityPlan: capabilityResolution,
  });

  const nodes = built.nodes;
  const packageRun: PackageRunRecord = await params.store.createPackageRun({
    id: nowId('run'),
    tenantId: params.objective.tenantId,
    planId: params.plan.id,
    triggeredBy: params.triggeredBy,
    status: statusFor(nodes) === 'BLOCKED' ? 'BLOCKED' : 'READY',
    connectorUsed: null,
    externalActionTaken: false,
    auditId: nowId('audit'),
  });

  const approval: ApprovalRequestRecord = await params.store.createApprovalRequest({
    id: nowId('approval'),
    tenantId: params.objective.tenantId,
    planId: params.plan.id,
    requestedAction: 'Approve capability-derived graph deployment before any external connector action is performed.',
    reason: 'Solomon resolved required service families, selected provider capabilities, and built the workflow graph. External actions require explicit approval or pre-granted authority.',
    status: 'REQUIRED',
  });

  const graph: ExecutionGraph = {
    id: nowId('graph'),
    tenantId: params.objective.tenantId,
    objectiveId: params.objective.id,
    planId: params.plan.id,
    label: params.plan.recommendedPath,
    status: statusFor(nodes),
    progressPercent: progressFor(nodes),
    nodes,
    approval,
    packageRun,
    artifacts: params.artifacts,
    doctrine: {
      userObjectivePrimary: true,
      buildBeforeDeploy: true,
      externalActionRequiresApproval: true,
      overrideAllowedWithAudit: true,
      numericalEstimatesPolicy: 'UNKNOWN_UNLESS_EVIDENCE_BACKED',
    },
  };

  return {
    graph,
    capabilityResolution,
    capabilityGraphSummary: built.summary,
  };
}
