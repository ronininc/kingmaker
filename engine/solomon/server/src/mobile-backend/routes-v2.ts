import { actionSpecsForGraph, listConnectorCapabilities } from './connector-registry.js';
import { dispatchExecutionGraph } from './execution-dispatcher.js';
import { compileEvidenceForObjective } from './evidence-engine.js';
import { compileObjectivePackage } from './objective-compiler.js';
import { compileOutcome, outcomeReplaySummary } from './outcome-engine.js';
import { createExecutionGraph } from './execution-graph.js';
import type { BackendStore, DecisionConfidence, DecisionRecord, EvidenceStatus, ObjectiveRecord } from './schema.js';

export interface MobileBackendContext {
  store: BackendStore;
  tenantId?: string;
  userId?: string;
  env?: Record<string, unknown>;
}

interface AskRequestBody {
  prompt?: string;
  query?: string;
  message?: string;
  merchantId?: string;
  approvedNodeIds?: string[];
  approvedBy?: string;
}

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ ok: status < 400, data }), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  });
}

async function readBody<T>(request: Request): Promise<T> {
  return request.json().catch(() => ({})) as Promise<T>;
}

function scopedValueFrom(request: Request, header: string, fallback: string | undefined, field: 'tenantId' | 'userId'): string {
  const headerValue = request.headers.get(header)?.trim();
  const fallbackValue = fallback?.trim();
  const value = headerValue || fallbackValue;
  if (!value) throw new Error(`FAIL_CLOSED: ${field} is required for mobile backend runtime.`);
  return value;
}

function tenantIdFrom(request: Request, fallback?: string): string {
  return scopedValueFrom(request, 'x-solomon-tenant', fallback, 'tenantId');
}

function userIdFrom(request: Request, fallback?: string): string {
  return scopedValueFrom(request, 'x-solomon-user', fallback, 'userId');
}

function text(value: unknown, fallback: string): string {
  const candidate = typeof value === 'string' ? value.trim() : '';
  return candidate || fallback;
}

function makeObjective(params: {
  tenantId: string;
  userId: string;
  merchantId?: string;
  body: Record<string, unknown>;
  fallbackPrompt?: string;
}): Omit<ObjectiveRecord, 'createdAt' | 'updatedAt'> {
  const objectiveText = text(params.body.objectiveText ?? params.body.objective ?? params.body.prompt ?? params.fallbackPrompt, 'Operational objective');
  return {
    id: text(params.body.id, nowId('objective')),
    tenantId: params.tenantId,
    userId: params.userId,
    merchantId: params.merchantId ?? (params.body.merchantId ? String(params.body.merchantId) : 'merchant_primary'),
    objectiveText,
    confirmedGoal: text(params.body.confirmedGoal, objectiveText),
    scopeBoundary: text(params.body.scopeBoundary, 'Build the smallest complete operational package required to pursue the objective.'),
    budgetBoundary: text(params.body.budgetBoundary ?? params.body.budgetLimit, 'No approved spend until objective package is confirmed.'),
    timeHorizon: text(params.body.timeHorizon, 'Not specified'),
    successMetric: text(params.body.successMetric, 'UNKNOWN until user or business data defines a measurable success metric.'),
    authorityScope: text(params.body.authorityScope, 'Build and stage only. External action requires explicit approval.'),
    status: 'CONFIRMED',
  };
}

function makeDecision(params: { prompt: string; tenantId: string; userId: string; objectiveId?: string; planId?: string }): Omit<DecisionRecord, 'createdAt'> {
  const { prompt, tenantId, userId, objectiveId, planId } = params;
  const cleanPrompt = prompt.trim() || 'Operational request';
  const lower = cleanPrompt.toLowerCase();
  const isRevenue = /revenue|sales|merchant|charge|price|customer|retention|reactivation/.test(lower);
  const isScheduling = /call|meeting|schedule|calendar|invite|gmail|email|sms|instagram/.test(lower);
  const isStore = /shopify|store|merch|catalog|beanie|shirt|trucker|sweat|mma|drop\s*ship|wholesale|supplier|trending product|print on demand/.test(lower);

  let confidence: DecisionConfidence = 'UNKNOWN';
  let evidenceStatus: EvidenceStatus = 'INSUFFICIENT_EVIDENCE';
  let verdict = 'Proceed with governed objective packaging and execution graph staging.';
  let requiredAction = 'Create objective, plan package, execution graph, connector action specs, evidence record, dispatch preview, outcome replay, and approval gate.';
  let keyRisk = 'The main risk is mistaking staged workflow packages for completed external execution.';
  let nextExecutableStep = 'Review dispatch and outcome replay, then approve any external-action nodes before deployment.';

  if (isRevenue) {
    verdict = 'Prioritize minimum-cost revenue path before paid acquisition.';
    requiredAction = 'Build a revenue package with no-action, zero-cost, low-cost, and requested-action paths.';
    keyRisk = 'Revenue claims without CRM or historical proof must remain UNKNOWN, not dressed up in spreadsheet cosplay.';
    nextExecutableStep = 'Review the customer reactivation graph and attach CRM evidence before external launch.';
  }

  if (isScheduling) {
    verdict = 'Build a scheduling execution graph with contact resolution, calendar creation, meeting link, invite, SMS, and Instagram handoff nodes.';
    requiredAction = 'Resolve contacts, stage calendar/Gmail/SMS/Instagram actions, then request approval for outbound actions.';
    keyRisk = 'Outbound communication without verified recipient, consent, or connector availability must not be falsely marked complete.';
    nextExecutableStep = 'Review dispatch preview and approve outbound invite/call nodes.';
  }

  if (isStore) {
    verdict = 'Build a merch-store execution graph with sourcing, catalog, Shopify, website attachment, and consent-filtered email campaign nodes.';
    requiredAction = 'Stage the store and catalog package, then request approval before publishing or emailing customers.';
    keyRisk = 'Supplier prices, product quality, and customer consent must be verified before deployment.';
    nextExecutableStep = 'Review staged Shopify/catalog dispatch and approve deployment nodes.';
  }

  return {
    id: nowId('decision'),
    tenantId,
    userId,
    objectiveId,
    planId,
    prompt: cleanPrompt,
    verdict,
    confidence,
    evidenceStatus,
    requiredAction,
    keyRisk,
    changeMindCondition: 'Change this decision if verified evidence, authority, connector state, CRM data, dispatch result, outcome replay, or user approval contradicts the premise.',
    nextExecutableStep,
    source: 'governance',
  };
}

async function ensureSeedData(store: BackendStore, tenantId: string, userId: string): Promise<void> {
  await store.createTenant({ id: tenantId, name: 'Solomon Mobile Runtime', slug: tenantId, ownerUserId: userId, planId: 'merchant_validation_90', subscriptionStatus: 'trial' });
  await store.createUser({ id: userId, tenantId, email: 'operator@ronininc.local', displayName: 'Solomon Operator', role: 'owner' });
  await store.upsertMerchantProfile({
    id: 'merchant_primary',
    tenantId,
    merchantName: 'Primary Merchant Runtime',
    businessType: 'merchant-services',
    monthlyRevenue: null,
    primaryWorkflowNeed: 'Objective compiler and execution graph runtime',
    decisionOwner: 'Account owner',
    successMetric: 'One approved objective package with measurable execution graph',
    onboardingStatus: 'ready',
  });
  await store.upsertWorkflow({ id: 'workflow_objective_compiler', tenantId, merchantId: 'merchant_primary', label: 'Objective Compiler', status: 'LIVE', description: 'Turns user objectives into governed plan packages.' });
  await store.upsertWorkflow({ id: 'workflow_execution_graph', tenantId, merchantId: 'merchant_primary', label: 'Execution Graph', status: 'READY', description: 'Stages connector-aware workflow nodes with approval gates.' });
}

async function buildObjectiveGraph(store: BackendStore, tenantId: string, userId: string, body: Record<string, unknown>, prompt: string, merchantId?: string, env: Record<string, unknown> = {}, approvedNodeIds: string[] = [], approvedBy?: string) {
  const objective = await store.createObjective(makeObjective({ tenantId, userId, merchantId, body: { ...body, objectiveText: prompt, merchantId }, fallbackPrompt: prompt }));
  const compiled = await compileObjectivePackage(store, objective);
  const graph = await createExecutionGraph({
    store,
    objective,
    plan: compiled.plan,
    tasks: compiled.tasks,
    artifacts: compiled.artifacts,
    triggeredBy: userId,
  });
  const connectorActions = actionSpecsForGraph(graph.nodes, env);
  const evidenceCompilation = await compileEvidenceForObjective({ store, objective, plan: compiled.plan });
  const dispatchResults = dispatchExecutionGraph({ nodes: graph.nodes, tenantId, userId, env, approvedNodeIds, approvedBy, mode: 'DRY_RUN' });
  const outcome = compileOutcome({ tenantId, objectiveId: objective.id, planId: compiled.plan.id, graphId: graph.id, dispatchResults, evidenceCompilation });
  const draft = makeDecision({ prompt, tenantId, userId, objectiveId: objective.id, planId: compiled.plan.id });
  const decision = await store.createDecision({ ...draft, tenantId, userId, merchantId: merchantId ?? 'merchant_primary', objectiveId: objective.id, planId: compiled.plan.id });
  await store.createEvidence({
    id: nowId('evidence'),
    tenantId,
    objectiveId: objective.id,
    decisionId: decision.id,
    sourceKind: 'MANUAL',
    sourceRef: 'runtime-intake',
    claim: 'Objective, package, execution graph, connector action specs, evidence compilation, dispatch preview, outcome replay, and approval gate exist.',
    evidenceStatus: decision.evidenceStatus,
    freshness: 'UNKNOWN',
    proofId: decision.id,
  });
  return { objective, compiled, graph, connectorActions, evidenceCompilation, dispatchResults, outcome, outcomeReplay: outcomeReplaySummary(outcome), decision };
}

export async function handleMobileBackendRequest(request: Request, context: MobileBackendContext): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/')) return null;

  let tenantId: string;
  let userId: string;
  try {
    tenantId = tenantIdFrom(request, context.tenantId);
    userId = userIdFrom(request, context.userId);
  } catch (error) {
    return json({ status: 'TENANT_OR_USER_REQUIRED', message: (error as Error).message }, 400);
  }
  const { store } = context;
  const env = context.env ?? {};
  await ensureSeedData(store, tenantId, userId);

  if (url.pathname === '/api/health') {
    return json({ status: 'operational', service: 'solomon-mobile-backend', tenantId, runtimeEdition: 'PAID_CORE', doctrine: 'GOVERNED_OBJECTIVE_EXECUTION_GRAPH' });
  }

  if (url.pathname === '/api/auth/status') {
    return json({ authenticated: true, bootstrapRequired: false, runtimeSurface: 'Business', account: { id: userId, tenantId, role: 'owner', accountStatus: 'ACTIVE', defaultTenantId: tenantId, displayName: 'Solomon Operator' } });
  }

  if (url.pathname === '/api/connectors') {
    return json({ capabilities: listConnectorCapabilities(env) });
  }

  if (url.pathname === '/api/merchant/profile') {
    return json(await store.getMerchantProfile(tenantId));
  }

  if (url.pathname === '/api/crm/customers') {
    if (request.method === 'POST') {
      const body = await readBody<Record<string, unknown>>(request);
      return json(await store.createCrmCustomer({ id: String(body.id ?? nowId('customer')), tenantId, merchantId: String(body.merchantId ?? 'merchant_primary'), name: String(body.name ?? 'Unnamed Customer'), email: body.email ? String(body.email) : undefined, phone: body.phone ? String(body.phone) : undefined, status: String(body.status ?? 'lead') as 'lead' | 'active' | 'follow_up' | 'lost', notes: body.notes ? String(body.notes) : undefined }), 201);
    }
    return json(await store.listCrmCustomers(tenantId));
  }

  if (url.pathname === '/api/workflows') return json(await store.listWorkflows(tenantId));
  if (url.pathname === '/api/objectives') return json(await store.listObjectives(tenantId, Number(url.searchParams.get('limit') ?? 25)));
  if (url.pathname === '/api/plans') return json(await store.listPlanPackages(tenantId, url.searchParams.get('objectiveId') ?? undefined));
  if (url.pathname === '/api/evidence') return json(await store.listEvidence(tenantId, url.searchParams.get('objectiveId') ?? undefined));
  if (url.pathname === '/api/decisions') return json(await store.listDecisions(tenantId, Number(url.searchParams.get('limit') ?? 25)));

  if (url.pathname === '/api/execution-graph' || url.pathname === '/api/ask' || url.pathname === '/api/evaluate' || url.pathname === '/api/conversation/turn') {
    const body = await readBody<AskRequestBody & Record<string, unknown>>(request);
    const prompt = body.prompt ?? body.query ?? body.message ?? 'Operational request';
    const result = await buildObjectiveGraph(store, tenantId, userId, body, prompt, body.merchantId, env, Array.isArray(body.approvedNodeIds) ? body.approvedNodeIds : [], typeof body.approvedBy === 'string' ? body.approvedBy : undefined);
    return json({
      answer: result.decision.verdict,
      objective: result.objective,
      plan: result.compiled.plan,
      tasks: result.compiled.tasks,
      artifacts: result.compiled.artifacts,
      approvals: result.compiled.approvals,
      graph: result.graph,
      connectorActions: result.connectorActions,
      evidenceCompilation: result.evidenceCompilation,
      dispatchResults: result.dispatchResults,
      outcome: result.outcome,
      outcomeReplay: result.outcomeReplay,
      decision: result.decision,
      outputContract: {
        verdict: result.decision.verdict,
        confidence: result.decision.confidence,
        evidenceStatus: result.evidenceCompilation.status,
        requiredAction: result.decision.requiredAction,
        keyRisk: result.decision.keyRisk,
        changeMindCondition: result.decision.changeMindCondition,
        nextExecutableStep: result.decision.nextExecutableStep,
        readinessState: result.compiled.plan.readinessState,
        approvalStatus: result.compiled.plan.approvalStatus,
        progressPercent: result.graph.progressPercent,
        graphStatus: result.graph.status,
        connectorActionCount: result.connectorActions.length,
        blockedConnectorCount: result.connectorActions.filter((action) => action.status === 'BLOCKED').length,
        approvalRequiredCount: result.connectorActions.filter((action) => action.approvalRequired).length,
        dispatchCount: result.dispatchResults.length,
        outcomeStatus: result.outcome.status,
        replayVerdict: result.outcome.replayVerdict,
        evidenceGapCount: result.evidenceCompilation.gaps.length,
      },
    }, 201);
  }

  return json({ status: 'not_found', path: url.pathname }, 404);
}
