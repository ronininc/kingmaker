import {
  createOperatingObjective,
  createOperatingProject,
  createOperatingTask,
  findOrCreateDefaultProject,
  type OperatingSurface,
  type TaskPriority,
} from '../storage/operating-system.js';
import { extractRequestSignals, findSignal, type RequestSignal } from './request-signals.js';
import { classifyKingmakerRiskClass, type KingmakerRiskClass, type KingmakerRoute } from './kingmaker-risk-classifier.js';
import { appendLedger } from '../storage/ledger.js';
import { enterKingmakerLifecycle } from './kingmaker-lifecycle-join.js';

export type TransformationDomain =
  | 'BUSINESS'
  | 'CODEGEN'
  | 'DECISION_CONSOLE'
  | 'KINGMAKER_IMPROVEMENT'
  | 'RESEARCH'
  | 'GENERAL';

export type TransformationVerdict = 'EXECUTE_READY' | 'NEEDS_RESEARCH' | 'NEEDS_USER_INPUT' | 'FOUNDER_REVIEW' | 'BLOCKED';

export interface TransformationOpportunity {
  title: string;
  reason: string;
  priority: TaskPriority;
}

export interface TransformationPlan {
  tenantId: string;
  surface: OperatingSurface;
  input: string;
  domain: TransformationDomain;
  verdict: TransformationVerdict;
  /** GREEN/YELLOW/RED per SOLOMON_NORTH_STAR_LOCK.md's Founder Escalation Law. Gates routing below. */
  riskClass: KingmakerRiskClass;
  riskClassRoute: KingmakerRoute;
  riskClassReasons: string[];
  confidence: number;
  problemModel: string;
  recommendedPath: string;
  missingInputs: string[];
  knowledgeScopes: string[];
  /** Literal facts lifted out of the request. Empty means the request stated none — not that none apply. */
  requestSignals: RequestSignal[];
  opportunities: TransformationOpportunity[];
  executionTasks: Array<{
    title: string;
    summary: string;
    priority: TaskPriority;
    expectedImpact: string;
    requiresApproval: boolean;
  }>;
  governanceNotes: string[];
  askToExecute: string;
}

export interface TransformationMaterialization {
  plan: TransformationPlan;
  projectId: string;
  objectiveId: string;
  taskIds: string[];
  founderReviewId?: string;
  /** The Kingmaker lifecycle this request entered (kingmaker-lifecycle-join.ts). */
  lifecycleId?: string;
  /** GREEN: the build program enqueued directly into the build queue. */
  buildProgramId?: string;
  /** YELLOW: the research/scope/estimate brief awaiting a distinct approver. */
  scopeBriefId?: string;
}

function boundedConfidence(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function includesAny(text: string, terms: string[]): boolean {
  return terms.some((term) => text.includes(term));
}

export function classifyTransformationDomain(input: string): TransformationDomain {
  const q = input.toLowerCase();
  if (includesAny(q, ['code', 'program', 'app', 'software', 'script', 'frontend', 'backend', 'api', 'database', 'codagen'])) return 'CODEGEN';
  if (includesAny(q, ['kingmaker', 'solomon improvement', 'improve solomon', 'alter solomon', 'runtime change'])) return 'KINGMAKER_IMPROVEMENT';
  if (includesAny(q, ['decision console', 'verdict', 'approve', 'reject', 'risk', 'governance'])) return 'DECISION_CONSOLE';
  if (includesAny(q, ['revenue', 'customer', 'merchant', 'sales', 'lead', 'crm', 'operations', 'business'])) return 'BUSINESS';
  if (includesAny(q, ['research', 'find solutions', 'look up', 'current state', 'relevant knowledge'])) return 'RESEARCH';
  return 'GENERAL';
}

function inferKnowledgeScopes(input: string, domain: TransformationDomain): string[] {
  const q = input.toLowerCase();
  const scopes = new Set<string>();

  if (domain === 'CODEGEN') {
    scopes.add('existing software patterns');
    scopes.add('target stack constraints');
    scopes.add('security and authentication expectations');
  }
  if (domain === 'KINGMAKER_IMPROVEMENT') {
    scopes.add('current Ronin product goals');
    scopes.add('Solomon codebase impact');
    scopes.add('founder approval boundaries');
  }
  if (domain === 'DECISION_CONSOLE') {
    scopes.add('risk classes');
    scopes.add('approval boundaries');
    scopes.add('decision evidence requirements');
  }
  if (domain === 'BUSINESS') {
    scopes.add('customer economics');
    scopes.add('operational constraints');
    scopes.add('measurable outcome benchmarks');
  }
  if (domain === 'RESEARCH' || domain === 'GENERAL') {
    scopes.add('current public knowledge');
    scopes.add('available solution categories');
    scopes.add('implementation constraints');
  }

  if (includesAny(q, ['energy', 'generation', 'battery', 'solar', 'power'])) scopes.add('energy systems');
  if (includesAny(q, ['housing', 'space', 'density', 'shelter'])) scopes.add('housing and spatial efficiency');
  if (includesAny(q, ['lift', 'aero', 'flight', 'propulsion'])) scopes.add('lift, propulsion, and aerodynamics');
  if (includesAny(q, ['cost', 'cheap', 'budget'])) scopes.add('cost constraints');
  if (includesAny(q, ['law', 'legal', 'regulation', 'permit'])) scopes.add('regulatory constraints');

  return Array.from(scopes);
}

function inferMissingInputs(input: string, domain: TransformationDomain): string[] {
  const q = input.toLowerCase();
  const missing: string[] = [];

  if (!includesAny(q, ['budget', '$', 'cost'])) missing.push('budget range');
  if (!includesAny(q, ['timeline', 'deadline', 'by '])) missing.push('timeline');
  if (!includesAny(q, ['available', 'existing', 'current'])) missing.push('current available resources');

  if (domain === 'CODEGEN') {
    if (!includesAny(q, ['web', 'desktop', 'mobile', 'api'])) missing.push('target platform');
    if (!includesAny(q, ['sqlite', 'postgres', 'database'])) missing.push('data storage requirement');
  }
  if (domain === 'BUSINESS') {
    if (!includesAny(q, ['revenue', 'profit', 'margin'])) missing.push('current baseline metrics');
  }
  if (domain === 'RESEARCH' || domain === 'GENERAL') {
    missing.push('success criteria');
  }

  return Array.from(new Set(missing)).slice(0, 6);
}

function discoverOpportunities(input: string, domain: TransformationDomain): TransformationOpportunity[] {
  const q = input.toLowerCase();
  const opportunities: TransformationOpportunity[] = [];

  if (domain === 'CODEGEN') {
    opportunities.push({ title: 'Add audit logs', reason: 'Generated software becomes safer when important actions are replayable.', priority: 'HIGH' });
    opportunities.push({ title: 'Add validation tests', reason: 'CodeGen output should prove it runs before claiming completion.', priority: 'HIGH' });
    opportunities.push({ title: 'Add launcher path', reason: 'Generated programs should be testable directly after creation.', priority: 'MEDIUM' });
  }

  if (domain === 'KINGMAKER_IMPROVEMENT') {
    opportunities.push({ title: 'Impact report before build', reason: 'Kingmaker should summarize codebase, product, user, and governance impact before alteration.', priority: 'CRITICAL' });
    opportunities.push({ title: 'Auto-approve safe repair path', reason: 'Routine fixes should not consume founder review time when no private or governance surface is touched.', priority: 'HIGH' });
  }

  if (domain === 'DECISION_CONSOLE') {
    opportunities.push({ title: 'Show evidence gaps', reason: 'The console should separate strong decisions from weak evidence before action.', priority: 'HIGH' });
    opportunities.push({ title: 'Offer better options', reason: 'A rejection should produce safer alternatives rather than a dead end.', priority: 'HIGH' });
  }

  if (includesAny(q, ['energy', 'housing', 'lift', 'space'])) {
    opportunities.push({ title: 'Map solution families before selecting one', reason: 'Energy, lift, and housing constraints cross disciplines and need option-space discovery before execution.', priority: 'CRITICAL' });
    opportunities.push({ title: 'Separate physics constraints from business constraints', reason: 'A technically possible solution can still fail on cost, regulation, or footprint.', priority: 'HIGH' });
  }

  if (opportunities.length === 0) {
    opportunities.push({ title: 'Define measurable success condition', reason: 'Execution cannot be verified until success is measurable.', priority: 'HIGH' });
    opportunities.push({ title: 'Generate adjacent options', reason: 'The user may have underspecified the best path and should see high-value expansions.', priority: 'MEDIUM' });
  }

  return opportunities.slice(0, 5);
}

function buildExecutionTasks(
  domain: TransformationDomain,
  opportunities: TransformationOpportunity[],
  signals: RequestSignal[],
): TransformationPlan['executionTasks'] {
  const stated = signals.map((signal) => `${signal.kind}="${signal.value}"`).join(', ');

  const base: TransformationPlan['executionTasks'] = [
    {
      title: 'Model the problem state',
      // The generic wording is the honest wording when the request stated nothing to quote back.
      summary: stated
        ? `Convert the user input into constraints, goal, success conditions, and missing variables. The request already states: ${stated}. Treat these as fixed and model only what is still open.`
        : 'Convert the user input into constraints, goal, success conditions, and missing variables. The request states no deliverable, platform, budget, deadline, or metric — every one of those is still open.',
      priority: 'CRITICAL',
      expectedImpact: 'Prevents the system from solving the wrong problem.',
      requiresApproval: false,
    },
    {
      title: 'Acquire current context',
      summary: 'Search or retrieve only the context required by the problem and retain evidence summaries instead of raw bulk data.',
      priority: 'HIGH',
      expectedImpact: 'Keeps the plan grounded in current reality without turning the internet into permanent memory.',
      requiresApproval: false,
    },
    {
      title: 'Generate solution options',
      summary: 'Produce multiple viable paths, including conventional options and high-upside synthesis options.',
      priority: 'HIGH',
      expectedImpact: 'Improves the chance that Solomon finds a better path than the obvious answer.',
      requiresApproval: false,
    },
    {
      title: 'Run governance gate',
      summary: 'Check safety, authority, privacy, cost, feasibility, and execution boundaries before asking to proceed.',
      priority: 'CRITICAL',
      expectedImpact: 'Prevents unauthorized or high-risk execution.',
      requiresApproval: false,
    },
    {
      title: 'Prepare execution package',
      summary: 'Create the project, objective, tasks, evidence references, and approval prompt required to move from idea to execution.',
      priority: 'CRITICAL',
      expectedImpact: 'Turns the idea into an actionable operating package.',
      requiresApproval: true,
    },
  ];

  if (domain === 'CODEGEN') {
    base.push({
      title: 'Generate runnable artifact plan',
      summary: 'Create files, tests, launcher expectations, and proof requirements before claiming code completion.',
      priority: 'HIGH',
      expectedImpact: 'Moves CodeGen from text output to runnable software.',
      requiresApproval: true,
    });
  }

  if (domain === 'KINGMAKER_IMPROVEMENT') {
    base.push({
      title: 'Queue Kingmaker alteration review',
      summary: 'Classify whether the requested improvement is a safe repair, enhancement, or founder-required alteration.',
      priority: 'CRITICAL',
      expectedImpact: 'Lets Kingmaker improve Solomon without bypassing founder control.',
      requiresApproval: true,
    });
  }

  // A stated hard constraint gets its own verifiable task; an unstated one gets nothing, so an
  // execution package can never imply a limit the operator never set.
  const HARD_CONSTRAINT_KINDS: RequestSignal['kind'][] = ['BUDGET', 'DEADLINE', 'METRIC', 'COMPLIANCE', 'OPERATING_CONSTRAINT'];
  for (const signal of signals.filter((candidate) => HARD_CONSTRAINT_KINDS.includes(candidate.kind))) {
    base.push({
      title: `Hold stated constraint: ${signal.value}`,
      summary: `${signal.detail} Verify the selected path against "${signal.value}" before execution and reject it if the path breaks the constraint.`,
      priority: signal.kind === 'COMPLIANCE' ? 'CRITICAL' : 'HIGH',
      expectedImpact: 'Stops the plan drifting past a limit the request actually set.',
      requiresApproval: false,
    });
  }

  for (const opportunity of opportunities.slice(0, 2)) {
    base.push({
      title: `Evaluate expansion: ${opportunity.title}`,
      summary: opportunity.reason,
      priority: opportunity.priority,
      expectedImpact: 'Captures the giant-leap adjacent idea before the user has to ask for it manually.',
      requiresApproval: false,
    });
  }

  return base;
}

function buildProblemModel(domain: TransformationDomain, signals: RequestSignal[]): string {
  const domainPlain = domain.toLowerCase().replace(/_/g, ' ');
  const deliverable = findSignal(signals, 'DELIVERABLE');
  const goal = findSignal(signals, 'GOAL');

  const subject = deliverable
    ? `"${deliverable.value}"`
    : `the request (no deliverable is named in it)`;
  const purpose = goal ? ` The stated purpose is "${goal.value}".` : '';

  return `Transform ${subject} into a governed ${domainPlain} project with measurable success conditions.${purpose}`;
}

export function createTransformationPlan(input: {
  tenantId?: string;
  surface?: OperatingSurface;
  request: string;
}): TransformationPlan {
  const request = input.request.trim();
  if (!request) throw new Error('FAIL_CLOSED: Transformation request is required.');

  const tenantId = input.tenantId?.trim();
  if (!tenantId) throw new Error('FAIL_CLOSED: tenantId is required for transformation planning.');
  const surface = input.surface ?? 'SOLOMON_CUSTOMER';
  const domain = classifyTransformationDomain(request);
  const missingInputs = inferMissingInputs(request, domain);
  const knowledgeScopes = inferKnowledgeScopes(request, domain);
  const opportunities = discoverOpportunities(request, domain);
  const requestSignals = extractRequestSignals(request);
  const confidence = boundedConfidence(72 + Math.min(15, knowledgeScopes.length * 2) - Math.min(12, missingInputs.length * 2));

  // Real runtime risk-class assignment (SOLOMON_NORTH_STAR_LOCK.md Kingmaker Queue contract):
  // every incoming item is classified GREEN/YELLOW/RED and that class gates routing below.
  const riskClassification = classifyKingmakerRiskClass({ domain, requestText: request });
  const highRisk = riskClassification.riskClass === 'RED';
  const verdict: TransformationVerdict = highRisk
    ? 'FOUNDER_REVIEW'
    : missingInputs.length >= 5
      ? 'NEEDS_USER_INPUT'
      : knowledgeScopes.length >= 3
        ? 'NEEDS_RESEARCH'
        : 'EXECUTE_READY';

  // Audited: the classification decision is written to the governed, append-only ledger.
  // Best-effort — a ledger fault must not block a governed classification decision from
  // returning; it is additive evidence, not a gate on the decision itself.
  try {
    appendLedger({
      tenantId,
      userId: 'kingmaker-risk-classifier',
      requestPayload: { event: 'kingmaker_risk_classified', domain, requestPreview: request.slice(0, 200) },
      responsePayload: {
        riskClass: riskClassification.riskClass,
        route: riskClassification.route,
        reasons: riskClassification.reasons,
      },
      recordType: 'DECISION',
    });
  } catch { /* audit is additive; never blocks the governed decision it records */ }

  const executionTasks = buildExecutionTasks(domain, opportunities, requestSignals).map((task) =>
    riskClassification.riskClass === 'GREEN' ? task : { ...task, requiresApproval: true },
  );

  return {
    tenantId,
    surface,
    input: request,
    domain,
    verdict,
    riskClass: riskClassification.riskClass,
    riskClassRoute: riskClassification.route,
    riskClassReasons: riskClassification.reasons,
    confidence,
    problemModel: buildProblemModel(domain, requestSignals),
    recommendedPath: verdict === 'FOUNDER_REVIEW'
      ? 'Park alteration-sensitive work for founder review, then build if approved.'
      : 'Acquire targeted context, generate options, select the best governed path, then ask the user to execute.',
    missingInputs,
    knowledgeScopes,
    requestSignals,
    opportunities,
    executionTasks,
    governanceNotes: [
      'No raw internet hoarding; retain evidence summaries and citations only.',
      'No execution without user approval.',
      'High-risk, private-data, governance, or Solomon alteration surfaces escalate before build.',
      'The system should surface adjacent opportunities without silently expanding scope.',
    ],
    askToExecute: 'I can turn this into a governed project with objectives, tasks, research scope, and an execution package. Would you like me to proceed?',
  };
}

export interface MaterializeTransformationOptions {
  /**
   * The authenticated operator who asked for (and approved) this materialization. Recorded as the Kingmaker
   * lifecycle's requester, so decideScopeBrief's distinct-approver rule binds THEM: the operator who asked cannot
   * also approve their own YELLOW brief. Absent → the engine's own system identity (the pre-existing behaviour
   * for callers that have no authenticated operator to name).
   */
  requesterUserId?: string;
}

export function materializeTransformationPlan(plan: TransformationPlan, options: MaterializeTransformationOptions = {}): TransformationMaterialization {
  const project = findOrCreateDefaultProject({ tenantId: plan.tenantId, surface: plan.surface });
  const objective = createOperatingObjective({
    tenantId: plan.tenantId,
    projectId: project.projectId,
    title: `Transform request: ${plan.domain.toLowerCase().replace(/_/g, ' ')}`,
    currentState: 'User has expressed an idea or problem requiring transformation into execution.',
    targetState: 'A governed execution package exists and is ready for approval or research.',
    confidence: plan.confidence,
    expansionOptions: plan.opportunities.map((opportunity) => opportunity.title),
  });

  // RED never reaches the build queue: no operating tasks are created for it, so it cannot be
  // picked up by the execution pipeline (operating-pipeline-runtime.ts) downstream. It gets a
  // Founder Review item below and nothing else. GREEN and YELLOW both get tasks — YELLOW's are
  // forced requiresApproval above, so they can be researched/scoped/briefed but not autonomously
  // built until a human approves them into the build queue.
  const taskIds = plan.riskClass === 'RED'
    ? []
    : plan.executionTasks.map((task) => createOperatingTask({
      tenantId: plan.tenantId,
      projectId: project.projectId,
      objectiveId: objective.objectiveId,
      title: task.title,
      summary: task.summary,
      priority: task.priority,
      expectedImpact: task.expectedImpact,
      requiresApproval: task.requiresApproval,
    }).taskId);

  // The request enters the ONE governed Kingmaker lifecycle (kingmaker-lifecycle-join.ts):
  //   RED    → a PARKED founder-review item (Founder Review Pending) — nothing built, estimated, committed
  //   YELLOW → a research/scope/estimate brief that waits for a DISTINCT approver before the build queue
  //   GREEN  → a build program written straight into the build queue
  const entered = enterKingmakerLifecycle({
    tenantId: plan.tenantId,
    title: `Transform request: ${plan.domain.toLowerCase().replace(/_/g, ' ')}`,
    requestPlain: plan.input,
    requesterUserId: String(options.requesterUserId ?? '').trim() || 'system-transformation-engine',
    domain: plan.domain,
    founderReviewCopy: {
      requestClass: plan.domain,
      customerFacingPlain: 'This request requires founder review before I can alter or expand protected capability.',
      kingmakerFacingPlain: 'Transformation request requires founder review before build or protected alteration.',
    },
  });
  if (entered.riskClass !== plan.riskClass) {
    // Same deterministic classifier, same input: a disagreement means drift and must not route silently.
    throw new Error(`FAIL_CLOSED: lifecycle risk class ${entered.riskClass} disagrees with plan risk class ${plan.riskClass}.`);
  }

  return {
    plan,
    projectId: project.projectId,
    objectiveId: objective.objectiveId,
    taskIds,
    founderReviewId: entered.founderReviewId,
    lifecycleId: entered.lifecycle.lifecycleId,
    buildProgramId: entered.program?.programId,
    scopeBriefId: entered.brief?.briefId,
  };
}
