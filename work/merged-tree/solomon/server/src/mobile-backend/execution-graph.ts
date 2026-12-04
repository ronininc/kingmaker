import type {
  ApprovalRequestRecord,
  BackendStore,
  GeneratedArtifactRecord,
  ObjectiveRecord,
  PackageRunRecord,
  PlanPackageRecord,
  PlanTaskRecord,
} from './schema.js';

export type ConnectorKind =
  | 'approval_gate'
  | 'calendar'
  | 'contacts'
  | 'gmail'
  | 'sms'
  | 'instagram'
  | 'shopify'
  | 'supplier_sourcing'
  | 'catalog_builder'
  | 'website'
  | 'crm'
  | 'repository'
  | 'database'
  | 'manual';

export type ExecutionNodeStatus = 'WAITING' | 'READY' | 'RUNNING' | 'COMPLETE' | 'FAILED' | 'BLOCKED' | 'NEEDS_APPROVAL';
export type AuthorityLevel = 'OBSERVE' | 'DRAFT' | 'BUILD' | 'DEPLOY' | 'SPEND' | 'AUTONOMOUS_BUDGET';

export interface ExecutionGraphNode {
  id: string;
  planId: string;
  label: string;
  description: string;
  connectorKind: ConnectorKind;
  authorityRequired: AuthorityLevel;
  status: ExecutionNodeStatus;
  dependsOn: string[];
  externalAction: boolean;
  approvalRequired: boolean;
  proofRequired: boolean;
}

export interface ExecutionGraph {
  id: string;
  tenantId: string;
  objectiveId: string;
  planId: string;
  label: string;
  status: 'DRAFT' | 'READY_FOR_REVIEW' | 'WAITING_FOR_APPROVAL' | 'APPROVED' | 'RUNNING' | 'COMPLETE' | 'BLOCKED';
  progressPercent: number;
  nodes: ExecutionGraphNode[];
  approval: ApprovalRequestRecord;
  packageRun: PackageRunRecord;
  artifacts: GeneratedArtifactRecord[];
  doctrine: {
    userObjectivePrimary: true;
    buildBeforeDeploy: true;
    externalActionRequiresApproval: true;
    overrideAllowedWithAudit: true;
    numericalEstimatesPolicy: 'UNKNOWN_UNLESS_EVIDENCE_BACKED';
  };
}

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function includesAny(text: string, terms: string[]): boolean {
  const lower = text.toLowerCase();
  return terms.some((term) => lower.includes(term));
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

function node(params: Omit<ExecutionGraphNode, 'id' | 'status'> & { status?: ExecutionNodeStatus }): ExecutionGraphNode {
  return {
    id: nowId('node'),
    status: params.status ?? (params.approvalRequired ? 'NEEDS_APPROVAL' : 'READY'),
    ...params,
  };
}

function schedulingNodes(plan: PlanPackageRecord): ExecutionGraphNode[] {
  const findContact = node({
    planId: plan.id,
    label: 'Resolve attendees and contact channels',
    description: 'Find Yordi, Hector, and any required attendees through contacts, CRM, or manual records before messaging.',
    connectorKind: 'contacts',
    authorityRequired: 'OBSERVE',
    dependsOn: [],
    externalAction: false,
    approvalRequired: false,
    proofRequired: true,
  });
  const calendar = node({
    planId: plan.id,
    label: 'Create calendar event and meeting link',
    description: 'Create a calendar event at the requested time and generate the meeting link.',
    connectorKind: 'calendar',
    authorityRequired: 'BUILD',
    dependsOn: [findContact.id],
    externalAction: false,
    approvalRequired: false,
    proofRequired: true,
  });
  const email = node({
    planId: plan.id,
    label: 'Prepare and send email invite',
    description: 'Draft and send Hector the meeting invitation after attendee and time verification.',
    connectorKind: 'gmail',
    authorityRequired: 'DEPLOY',
    dependsOn: [calendar.id],
    externalAction: true,
    approvalRequired: true,
    proofRequired: true,
  });
  const sms = node({
    planId: plan.id,
    label: 'Prepare SMS notification',
    description: 'Prepare SMS reminder for attendees when a verified phone number and consent path exists.',
    connectorKind: 'sms',
    authorityRequired: 'DEPLOY',
    dependsOn: [calendar.id],
    externalAction: true,
    approvalRequired: true,
    proofRequired: true,
  });
  const instagram = node({
    planId: plan.id,
    label: 'Prepare Instagram call action',
    description: 'Instagram call requires an available Instagram connector or manual handoff. If unavailable, mark blocked instead of pretending.',
    connectorKind: 'instagram',
    authorityRequired: 'DEPLOY',
    dependsOn: [findContact.id],
    externalAction: true,
    approvalRequired: true,
    proofRequired: true,
  });
  return [findContact, calendar, email, sms, instagram];
}

function merchStoreNodes(plan: PlanPackageRecord): ExecutionGraphNode[] {
  const trends = node({
    planId: plan.id,
    label: 'Refresh current market and creative evidence',
    description: 'Acquire current, cited, regional signals from multiple independent primary sources. A single trend or reputation signal cannot produce a winner claim.',
    connectorKind: 'supplier_sourcing',
    authorityRequired: 'OBSERVE',
    dependsOn: [],
    externalAction: false,
    approvalRequired: false,
    proofRequired: true,
  });
  const source = node({
    planId: plan.id,
    label: 'Source wholesale product options',
    description: 'Find premium-quality wholesale beanies, shirts, trucker hats, sweats, MMA gear, and related merch at lowest practical cost.',
    connectorKind: 'supplier_sourcing',
    authorityRequired: 'OBSERVE',
    dependsOn: [trends.id],
    externalAction: false,
    approvalRequired: false,
    proofRequired: true,
  });
  const catalog = node({
    planId: plan.id,
    label: 'Build product catalog with markup',
    description: 'Create catalog records with base cost, 20% markup, product notes, image requirements, and proof of pricing source. Unsupported costs remain UNKNOWN.',
    connectorKind: 'catalog_builder',
    authorityRequired: 'BUILD',
    dependsOn: [source.id],
    externalAction: false,
    approvalRequired: false,
    proofRequired: true,
  });
  const shopify = node({
    planId: plan.id,
    label: 'Prepare Shopify store structure',
    description: 'Create store structure, product pages, collections, policies, and checkout readiness package for review.',
    connectorKind: 'shopify',
    authorityRequired: 'BUILD',
    dependsOn: [catalog.id],
    externalAction: false,
    approvalRequired: false,
    proofRequired: true,
  });
  const website = node({
    planId: plan.id,
    label: 'Prepare company site attachment',
    description: 'Prepare site linkage or embedded store path without publishing until approved.',
    connectorKind: 'website',
    authorityRequired: 'BUILD',
    dependsOn: [shopify.id],
    externalAction: false,
    approvalRequired: false,
    proofRequired: true,
  });
  const email = node({
    planId: plan.id,
    label: 'Build consent-filtered email catalog campaign',
    description: 'Draft a catalog announcement only for contacts with consent. Sending requires explicit approval.',
    connectorKind: 'gmail',
    authorityRequired: 'DEPLOY',
    dependsOn: [catalog.id, shopify.id],
    externalAction: true,
    approvalRequired: true,
    proofRequired: true,
  });
  const deploy = node({
    planId: plan.id,
    label: 'Deploy store and campaign after approval',
    description: 'Deploy store and send email campaign only after review approval. If dependencies are sequential, complete prerequisite tasks first.',
    connectorKind: 'approval_gate',
    authorityRequired: 'DEPLOY',
    dependsOn: [website.id, email.id],
    externalAction: true,
    approvalRequired: true,
    proofRequired: true,
  });
  return [trends, source, catalog, shopify, website, email, deploy];
}

function defaultNodes(plan: PlanPackageRecord, tasks: PlanTaskRecord[]): ExecutionGraphNode[] {
  return tasks.map((task, index) => node({
    planId: plan.id,
    label: task.label,
    description: task.description,
    connectorKind: (task.connectorRequired ?? 'manual') as ConnectorKind,
    authorityRequired: task.requiresApproval ? 'DEPLOY' : 'BUILD',
    dependsOn: index === 0 ? [] : [`task:${tasks[index - 1]?.id}`],
    externalAction: task.requiresApproval,
    approvalRequired: task.requiresApproval,
    proofRequired: true,
    status: task.requiresApproval ? 'NEEDS_APPROVAL' : 'READY',
  }));
}

function inferNodes(objective: ObjectiveRecord, plan: PlanPackageRecord, tasks: PlanTaskRecord[]): ExecutionGraphNode[] {
  const text = `${objective.objectiveText} ${objective.confirmedGoal} ${plan.recommendedPath}`;
  if (includesAny(text, ['call', 'meeting', 'schedule', 'calendar', 'invite', 'gmail', 'email invite', 'instagram'])) return schedulingNodes(plan);
  if (includesAny(text, ['shopify', 'merch', 'beanie', 'trucker', 'shirt', 'sweat', 'mma gear', 'catalog', 'store', 'dropship', 'drop ship', 'wholesale', 'supplier', 'trending product', 'print on demand'])) return merchStoreNodes(plan);
  return defaultNodes(plan, tasks);
}

export async function createExecutionGraph(params: {
  store: BackendStore;
  objective: ObjectiveRecord;
  plan: PlanPackageRecord;
  tasks: PlanTaskRecord[];
  artifacts: GeneratedArtifactRecord[];
  triggeredBy: string;
}): Promise<ExecutionGraph> {
  const nodes = inferNodes(params.objective, params.plan, params.tasks);
  const packageRun = await params.store.createPackageRun({
    id: nowId('run'),
    tenantId: params.objective.tenantId,
    planId: params.plan.id,
    triggeredBy: params.triggeredBy,
    status: statusFor(nodes) === 'BLOCKED' ? 'BLOCKED' : 'READY',
    connectorUsed: null,
    externalActionTaken: false,
    auditId: nowId('audit'),
  });
  const approval = await params.store.createApprovalRequest({
    id: nowId('approval'),
    tenantId: params.objective.tenantId,
    planId: params.plan.id,
    requestedAction: 'Approve graph deployment before any external connector action is performed.',
    reason: 'Solomon may build and stage the workflow graph. External actions require explicit approval or pre-granted authority.',
    status: 'REQUIRED',
  });

  return {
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
}
