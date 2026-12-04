import type { TaskPriority, OperatingSurface } from '../storage/operating-system.js';
import type { TransformationDomain, TransformationPlan } from './transformation-engine.js';
import { extractRequestSignals, findSignal, type RequestSignal, type RequestSignalKind } from './request-signals.js';

export interface ObjectiveTreeTaskSpec {
  title: string;
  summary: string;
  priority: TaskPriority;
  expectedImpact: string;
  requiresApproval: boolean;
  /** Present only when a literal span of the request produced this task's wording. */
  derivedFrom?: RequestSignal;
}

/** A skeleton task may declare the signal kind that would parameterise it, if the request states one. */
interface SkeletonTaskSpec extends ObjectiveTreeTaskSpec {
  bind?: RequestSignalKind;
}

interface SkeletonObjectiveSpec extends ObjectiveTreeObjectiveSpec {
  tasks: SkeletonTaskSpec[];
}

export interface ObjectiveTreeObjectiveSpec {
  title: string;
  currentState: string;
  targetState: string;
  confidence: number;
  expansionOptions: string[];
  tasks: ObjectiveTreeTaskSpec[];
}

/**
 * States plainly where the tree came from. The objective skeletons below are standard per-domain
 * playbooks, not bespoke plans; this record exists so a reader is never left to assume otherwise.
 */
export interface ObjectiveTreeDerivation {
  /** The domain playbook that supplied the skeleton. */
  templateId: string;
  /** True only when at least one literal request signal changed the tree. */
  parameterisedFromRequest: boolean;
  /** The literal spans of the request that were used. Empty when the request stated none. */
  signalsUsed: RequestSignal[];
  provenancePlain: string;
}

export interface ObjectiveTreeSpec {
  tenantId: string;
  surface: OperatingSurface;
  projectTitle: string;
  projectSummary: string;
  domain: TransformationDomain;
  derivation: ObjectiveTreeDerivation;
  objectives: ObjectiveTreeObjectiveSpec[];
  completionConditions: string[];
  driftWarnings: string[];
}

function bounded(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

function hasAny(text: string, terms: string[]): boolean {
  const q = text.toLowerCase();
  return terms.some((term) => q.includes(term));
}

function task(
  title: string,
  summary: string,
  priority: TaskPriority,
  expectedImpact: string,
  requiresApproval = false,
  bind?: RequestSignalKind,
): SkeletonTaskSpec {
  return { title, summary, priority, expectedImpact, requiresApproval, bind };
}

function objective(input: {
  title: string;
  currentState?: string;
  targetState: string;
  confidence?: number;
  expansionOptions?: string[];
  tasks: SkeletonTaskSpec[];
}): SkeletonObjectiveSpec {
  return {
    title: input.title,
    currentState: input.currentState ?? 'Not yet implemented or measured.',
    targetState: input.targetState,
    confidence: bounded(input.confidence ?? 72),
    expansionOptions: input.expansionOptions ?? [],
    tasks: input.tasks,
  };
}

function codegenObjectives(plan: TransformationPlan): SkeletonObjectiveSpec[] {
  return [
    objective({
      title: 'Define runnable artifact contract',
      targetState: 'The generated program has a clear platform, data model, routes, screens, validation path, and launch command.',
      confidence: plan.confidence,
      expansionOptions: ['Offline mode', 'Audit logs', 'Installer/launcher', 'Export package'],
      tasks: [
        task('Confirm target platform', 'Classify the build as web, desktop, mobile, API, or hybrid.', 'CRITICAL', 'Prevents generation into the wrong runtime.', false, 'PLATFORM'),
        task('Define data entities', 'Create the minimum database/schema entities required for the requested program.', 'CRITICAL', 'Gives CodeGen a deterministic persistence target.', false, 'DATA_STORE'),
        task('Define API contract', 'List routes, request bodies, responses, and fail-closed behavior.', 'HIGH', 'Reduces broken integration between frontend and backend.'),
        task('Define launcher proof', 'Specify the command or executable path used to verify the artifact runs.', 'HIGH', 'Prevents fake completion claims.'),
      ],
    }),
    objective({
      title: 'Generate implementation plan',
      targetState: 'CodeGen can produce files in a deterministic order with validation after each layer.',
      expansionOptions: ['Test suite', 'Seed data', 'Operator documentation'],
      tasks: [
        task('Create file tree', 'Generate a concrete folder and file plan for the artifact.', 'HIGH', 'Turns a vague software request into buildable structure.'),
        task('Create validation checklist', 'Define build, lint, test, and runtime smoke checks.', 'HIGH', 'Lets Solomon prove software exists instead of pretending.'),
        task('Create user-facing instructions', 'Write the operator steps for launching and using the generated program.', 'MEDIUM', 'Improves handoff quality.'),
      ],
    }),
    objective({
      title: 'Prepare governed execution',
      targetState: 'The artifact is ready for approved generation, validation, and delivery.',
      expansionOptions: ['Security scan', 'Rollback path', 'Audit event trail'],
      tasks: [
        task('Run governance gate', 'Check data exposure, permissions, customer impact, and execution authority before generation.', 'CRITICAL', 'Prevents dangerous or unauthorized builds.'),
        task('Request build approval', 'Ask the user/founder to approve code generation before writing files.', 'CRITICAL', 'Preserves human authority over execution.', true),
      ],
    }),
  ];
}

function businessObjectives(plan: TransformationPlan): SkeletonObjectiveSpec[] {
  return [
    objective({
      title: 'Establish business baseline',
      targetState: 'Current revenue, customers, constraints, and success metrics are defined well enough to act.',
      confidence: plan.confidence,
      expansionOptions: ['CRM import', 'Revenue connector', 'Manual baseline entry'],
      tasks: [
        task('Capture current baseline', 'Collect the current numbers needed to judge improvement.', 'CRITICAL', 'Prevents fake success measurement.'),
        task('Define success threshold', 'Set the minimum measurable improvement required for success.', 'CRITICAL', 'Makes outcome verification possible.', false, 'METRIC'),
        task('Identify zero-cost options', 'Find options that improve revenue or reduce loss without spend first.', 'HIGH', 'Preserves cash and honors least-loss doctrine.', false, 'BUDGET'),
      ],
    }),
    objective({
      title: 'Generate revenue options',
      targetState: 'I have compared practical paths and selected the best governed revenue move.',
      expansionOptions: ['Retention', 'Dormant reactivation', 'Referrals', 'Pricing', 'Ad test'],
      tasks: [
        task('Map option families', 'List conventional and synthesis options relevant to the business objective.', 'HIGH', 'Improves odds of finding the non-obvious high-leverage path.'),
        task('Score options', 'Rank options by revenue potential, risk, effort, and time-to-result.', 'HIGH', 'Produces a defendable recommendation.'),
        task('Select recommended path', 'Choose the best path and preserve alternatives.', 'HIGH', 'Moves from brainstorming to action.'),
      ],
    }),
    objective({
      title: 'Execute and measure',
      targetState: 'The selected revenue path is approved, executed, and measured against expected outcome.',
      expansionOptions: ['A/B test', 'Follow-up workflow', 'Outcome dashboard'],
      tasks: [
        task('Prepare execution package', 'Create task sequence, owner, approval gate, and measurement plan.', 'CRITICAL', 'Turns strategy into operating movement.', true),
        task('Record expected outcome', 'Store expected result before action begins.', 'HIGH', 'Creates proof target.'),
        task('Measure actual outcome', 'Compare actual result against expected result after execution.', 'HIGH', 'Creates outcome learning.'),
      ],
    }),
  ];
}

function researchObjectives(plan: TransformationPlan): SkeletonObjectiveSpec[] {
  return [
    objective({
      title: 'Model the physical/problem constraints',
      targetState: 'The system understands the forces, constraints, resources, and definition of success.',
      confidence: plan.confidence,
      expansionOptions: ['Physics constraints', 'Cost constraints', 'Regulatory constraints', 'Resource constraints'],
      tasks: [
        task('Extract constraints', 'Convert the user request into measurable constraints and unknowns.', 'CRITICAL', 'Prevents solving the wrong version of the problem.'),
        task('Separate hard limits from preferences', 'Classify physics, legal, budget, and personal-preference constraints separately.', 'HIGH', 'Improves feasibility scoring.', false, 'OPERATING_CONSTRAINT'),
        task('Define success condition', 'Create a measurable test for whether the solution worked.', 'CRITICAL', 'Required for idea-to-existence verification.', false, 'METRIC'),
      ],
    }),
    objective({
      title: 'Acquire current knowledge',
      targetState: 'Only necessary current context is retrieved and converted into evidence summaries.',
      expansionOptions: plan.knowledgeScopes,
      tasks: [
        task('Create research scope', 'Identify the exact categories Solomon must search or retrieve.', 'HIGH', 'Prevents internet hoarding and context bloat.'),
        task('Collect evidence summaries', 'Retain summaries and citations, not raw bulk content.', 'HIGH', 'Preserves privacy and freshness.'),
        task('Challenge evidence against goal', 'Compare public context against user constraints and project goals.', 'HIGH', 'Prevents trend-chasing.'),
      ],
    }),
    objective({
      title: 'Generate and govern solution families',
      targetState: 'Multiple solution families are ranked, governed, and converted into an execution recommendation.',
      expansionOptions: ['Conventional option', 'Hybrid option', 'Experimental option'],
      tasks: [
        task('Map solution families', 'Generate categories of possible solutions before choosing one.', 'CRITICAL', 'Stops premature lock-in.'),
        task('Score feasibility and risk', 'Rank options by feasibility, risk, energy/cost use, footprint, and implementation path.', 'CRITICAL', 'Creates a defendable verdict.'),
        task('Prepare prototype or execution plan', 'Convert the winning path into tasks and approval gates.', 'HIGH', 'Moves from research to execution.', true),
      ],
    }),
  ];
}

function kingmakerObjectives(plan: TransformationPlan): SkeletonObjectiveSpec[] {
  return [
    objective({
      title: 'Classify protected alteration',
      targetState: 'Kingmaker knows whether the request is safe repair, enhancement, or founder-required alteration.',
      confidence: plan.confidence,
      expansionOptions: ['Auto-approve repair', 'Founder review', 'Reject and suggest alternative'],
      tasks: [
        task('Analyze requested alteration', 'Determine affected codebase, runtime, governance, user data, and product surfaces.', 'CRITICAL', 'Prevents blind self-modification.'),
        task('Classify approval path', 'Choose auto-approve build, prompt founder, escalate founder, block, or request context.', 'CRITICAL', 'Maintains founder authority.'),
        task('Prepare customer-facing response', 'Generate a safe explanation for the requesting user.', 'HIGH', 'Keeps customers informed without exposing internals.'),
      ],
    }),
    objective({
      title: 'Prepare founder decision packet',
      targetState: 'Founder receives affected systems, risk, cost, alternatives, and recommended decision.',
      expansionOptions: ['Approve', 'Reject', 'Request founder meeting', 'Offer safer alternative'],
      tasks: [
        task('Generate impact report', 'Summarize product, codebase, governance, customer, and revenue impact.', 'CRITICAL', 'Turns founder review into a decision, not homework.'),
        task('Recommend decision', 'Produce approve/reject/modify recommendation with reasons.', 'HIGH', 'Compresses founder workload.'),
        task('Queue Founder Review', 'Insert the alteration into the founder queue.', 'CRITICAL', 'Makes the request operationally visible.', true),
      ],
    }),
  ];
}

function generalObjectives(plan: TransformationPlan): SkeletonObjectiveSpec[] {
  return [
    objective({
      title: 'Clarify objective and success condition',
      targetState: 'The vague request has been converted into a measurable objective with missing inputs identified.',
      confidence: plan.confidence,
      expansionOptions: plan.opportunities.map((opportunity) => opportunity.title),
      tasks: [
        task('Define the goal', 'State the requested transformation in plain operational language.', 'CRITICAL', 'Prevents vague execution.', false, 'GOAL'),
        task('Identify missing variables', 'List only the missing inputs that affect execution quality.', 'HIGH', 'Prevents unnecessary interrogation.'),
        task('Recommend first executable move', 'Find the smallest useful action that advances the objective.', 'HIGH', 'Creates movement.'),
      ],
    }),
    objective({
      title: 'Generate adjacent opportunities',
      targetState: 'The system surfaces useful expansions without silently expanding scope.',
      expansionOptions: plan.opportunities.map((opportunity) => opportunity.title),
      tasks: [
        task('Map adjacent opportunities', 'Identify what the user should consider next before they know to ask.', 'HIGH', 'Compresses discovery time.'),
        task('Ask expansion approval', 'Ask whether to include any expansions in the objective.', 'MEDIUM', 'Keeps user in control.', true),
      ],
    }),
  ];
}

const SIGNAL_TASK_PRIORITY: Record<RequestSignalKind, TaskPriority> = {
  DELIVERABLE: 'CRITICAL',
  GOAL: 'CRITICAL',
  PLATFORM: 'HIGH',
  DATA_STORE: 'HIGH',
  BUDGET: 'HIGH',
  DEADLINE: 'HIGH',
  METRIC: 'CRITICAL',
  COMPLIANCE: 'CRITICAL',
  OPERATING_CONSTRAINT: 'HIGH',
};

/**
 * Rewrites a skeleton task when the request already answers it. An unbound task, or a bound task
 * whose signal is absent, is emitted unchanged and without `derivedFrom` — so the presence of
 * `derivedFrom` is a reliable marker that real request text produced the wording.
 */
function parameteriseTask(spec: SkeletonTaskSpec, signals: RequestSignal[]): ObjectiveTreeTaskSpec {
  const { bind, ...base } = spec;
  const signal = bind ? findSignal(signals, bind) : undefined;
  if (!signal) return base;

  return {
    ...base,
    title: `${base.title}: ${signal.value}`,
    summary: `The request states ${bind} = "${signal.value}". ${signal.detail} Confirm this rather than re-asking, and fail closed if the build diverges from it.`,
    derivedFrom: signal,
  };
}

/**
 * The one objective that is not a playbook: one task per fact the request actually stated. No
 * signals means no objective, because an empty requirements list is the truth about a vague request.
 */
function statedRequirementsObjective(signals: RequestSignal[], confidence: number): ObjectiveTreeObjectiveSpec | undefined {
  if (signals.length === 0) return undefined;

  return {
    title: `Lock the ${signals.length} requirement${signals.length === 1 ? '' : 's'} the request states`,
    currentState: `Stated in the request but not yet bound to the plan: ${signals.map((signal) => signal.kind).join(', ')}.`,
    targetState: 'Every requirement the request stated is recorded verbatim and testable against the delivered result.',
    confidence: bounded(confidence),
    expansionOptions: [],
    tasks: signals.map((signal) => ({
      title: `Bind stated ${signal.kind.toLowerCase().replace(/_/g, ' ')}: ${signal.value}`,
      summary: `The request literally says "${signal.value}". ${signal.detail}`,
      priority: SIGNAL_TASK_PRIORITY[signal.kind],
      expectedImpact: 'Ties one delivered check to one thing the operator actually asked for.',
      requiresApproval: false,
      derivedFrom: signal,
    })),
  };
}

function buildDerivation(domain: TransformationDomain, templateId: string, signals: RequestSignal[]): ObjectiveTreeDerivation {
  const domainPlain = domain.toLowerCase().replace(/_/g, ' ');
  const provenancePlain = signals.length === 0
    ? `Standard ${domainPlain} template, unmodified. The request states no deliverable, goal, platform, budget, deadline, metric, or constraint, so nothing below was derived from it — this is the generic playbook, not a plan written for this request.`
    : `Standard ${domainPlain} template, parameterised by ${signals.length} requirement${signals.length === 1 ? '' : 's'} quoted from the request (${signals.map((signal) => `${signal.kind}="${signal.value}"`).join(', ')}). The objective skeleton is the generic playbook; only the tasks marked derivedFrom were written for this request.`;

  return {
    templateId,
    parameterisedFromRequest: signals.length > 0,
    signalsUsed: signals,
    provenancePlain,
  };
}

export function generateObjectiveTree(plan: TransformationPlan): ObjectiveTreeSpec {
  const request = plan.input.trim();
  // The plan carries signals when it came from createTransformationPlan; re-derive for callers that
  // hand-build a plan, so the tree is never silently unparameterised.
  const signals = plan.requestSignals?.length ? plan.requestSignals : extractRequestSignals(request);
  const titleBase = request.length > 80 ? `${request.slice(0, 77)}...` : request;
  const deliverable = findSignal(signals, 'DELIVERABLE');
  const subject = deliverable ? deliverable.value : titleBase;
  const projectTitle = plan.domain === 'CODEGEN'
    ? `Build: ${subject}`
    : plan.domain === 'KINGMAKER_IMPROVEMENT'
      ? `Kingmaker Improvement: ${subject}`
      : plan.domain === 'BUSINESS'
        ? `Business Objective: ${subject}`
        : `Transformation Project: ${subject}`;

  const [templateId, skeleton] = plan.domain === 'CODEGEN'
    ? ['codegen-artifact-contract-v1', codegenObjectives(plan)] as const
    : plan.domain === 'BUSINESS' || plan.domain === 'DECISION_CONSOLE'
      ? ['business-baseline-options-measure-v1', businessObjectives(plan)] as const
      : plan.domain === 'RESEARCH'
        ? ['research-constraints-knowledge-families-v1', researchObjectives(plan)] as const
        : plan.domain === 'KINGMAKER_IMPROVEMENT'
          ? ['kingmaker-protected-alteration-v1', kingmakerObjectives(plan)] as const
          : hasAny(request, ['energy', 'housing', 'lift', 'space', 'propulsion'])
            ? ['research-constraints-knowledge-families-v1', researchObjectives(plan)] as const
            : ['general-clarify-and-expand-v1', generalObjectives(plan)] as const;

  const parameterised: ObjectiveTreeObjectiveSpec[] = skeleton.map((spec) => ({
    ...spec,
    tasks: spec.tasks.map((entry) => parameteriseTask(entry, signals)),
  }));

  const stated = statedRequirementsObjective(signals, plan.confidence);
  const objectives = stated ? [stated, ...parameterised] : parameterised;

  const derivation = buildDerivation(plan.domain, templateId, signals);

  // Testable conditions can only be written from constraints the request actually stated; a request
  // that states none gets the generic four and no invented threshold.
  const derivedCompletion = signals
    .filter((signal) => signal.kind !== 'DELIVERABLE')
    .map((signal) => `Stated ${signal.kind.toLowerCase().replace(/_/g, ' ')} "${signal.value}" is satisfied, or its breach is recorded and approved.`);

  return {
    tenantId: plan.tenantId,
    surface: plan.surface,
    projectTitle,
    projectSummary: deliverable
      ? `Execution tree for "${deliverable.value}", built from the ${templateId} template. Full request: ${request}`
      : `Execution tree built from the ${templateId} template. The request names no deliverable. Full request: ${request}`,
    domain: plan.domain,
    derivation,
    objectives,
    completionConditions: [
      'All critical tasks are completed or explicitly rejected.',
      'Expected outcome is recorded before execution.',
      'Actual outcome is measured after execution.',
      'Founder review is resolved if protected surfaces are touched.',
      ...derivedCompletion,
    ],
    driftWarnings: [
      deliverable
        ? `If new work no longer advances "${deliverable.value}", recommend creating a new project.`
        : 'If new work no longer advances the original objective, recommend creating a new project. The request names no deliverable, so drift is harder to detect here.',
      'If expansion options exceed the original goal, ask user to approve expansion or split the project.',
      'If evidence is weak, continue research before execution.',
    ],
  };
}
