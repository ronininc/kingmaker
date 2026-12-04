import type {
  BackendStore,
  DecisionConfidence,
  DecisionRecord,
  EvidenceStatus,
  GeneratedArtifactRecord,
  ObjectiveRecord,
  PlanPackageRecord,
  PlanTaskRecord,
  ProviderStateRecord,
} from './schema.js';
import { defaultOwnerAuthority, evaluateAuthority } from './authority-engine.js';
import { listProviderAdapters, runProviderAdapter } from './provider-adapter-registry.js';
import { listServiceCapabilities, type ServiceCapability } from './service-capability-registry.js';
import type { AdapterExecutionMode } from './execution-adapter-framework.js';
import type { ConnectorActionSpec } from './connector-registry.js';
import { buildProviderStateRegistry } from './provider-state-registry.js';
import { buildDropshippingMission, isDropshippingMission } from './dropshipping-mission.js';
import { assertWebsiteTargetTopology, MAX_WEBSITE_TARGETS, normalizeWebsiteTarget, websiteSetupInstructions, websiteTargetKind, websiteTargetTopology } from './website-targets.js';
import { buildWebsiteUpdatePlan, matchWebsiteTarget } from './website-update-plan.js';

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
  objectiveId?: string;
  storeId?: string;
  region?: string;
  currency?: string;
}

interface ProviderActionBody {
  capabilityId?: string;
  mode?: AdapterExecutionMode;
  approved?: boolean;
  approvalId?: string;
  idempotencyKey?: string;
  payload?: Record<string, unknown>;
}

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ ok: status < 400, data }), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
    },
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
  return scopedValueFrom(request, 'x-solomon-tenant', request.headers.get('x-tenant-id') ?? fallback, 'tenantId');
}

function userIdFrom(request: Request, fallback?: string): string {
  return scopedValueFrom(request, 'x-solomon-user', fallback, 'userId');
}

function text(value: unknown, fallback: string): string {
  const candidate = typeof value === 'string' ? value.trim() : '';
  return candidate || fallback;
}

function moneyBoundary(value: unknown): string {
  if (typeof value === 'number' && Number.isFinite(value)) return `$${value}`;
  return text(value, 'No approved spend until objective package is confirmed.');
}

const ADAPTER_EXECUTION_MODES = new Set<AdapterExecutionMode>(['VALIDATE', 'STAGE', 'EXECUTE', 'ROLLBACK', 'VERIFY']);

function nativeCrmProviderState(tenantId: string): ProviderStateRecord {
  const timestamp = new Date().toISOString();
  return {
    id: `${tenantId}:CRM:GENERIC`,
    tenantId,
    family: 'CRM',
    provider: 'GENERIC',
    status: 'CONNECTED',
    preferred: true,
    scopes: ['READ', 'WRITE'],
    environment: 'production',
    quotaStatus: 'OK',
    healthMessage: 'Solomon native tenant-scoped CRM computation is available locally.',
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

function serviceActionSpec(capability: ServiceCapability, providerState?: ProviderStateRecord): ConnectorActionSpec {
  const connected = providerState?.status === 'CONNECTED';
  const manualOnly = providerState?.status === 'MANUAL_ONLY' || capability.mode === 'MANUAL_ONLY';
  const availability = manualOnly ? 'MANUAL_ONLY' : connected ? 'AVAILABLE' : 'CONFIG_REQUIRED';
  const canRead = Boolean(providerState?.scopes.includes('READ'));
  const canExecute = connected && (capability.externalAction
    ? Boolean(providerState?.scopes.some((scope) => scope === 'WRITE' || scope === 'DEPLOY' || scope === 'ADMIN' || scope === 'SPEND'))
    : true);
  return {
    nodeId: `provider_action:${capability.id}`,
    connectorKind: capability.family === 'CRM' ? 'crm' : capability.mode === 'MANUAL_ONLY' ? 'manual' : 'approval_gate',
    actionLabel: capability.label,
    status: availability === 'AVAILABLE' ? capability.approvalRequired ? 'NEEDS_APPROVAL' : 'READY' : manualOnly ? 'STAGED' : 'BLOCKED',
    authorityRequired: capability.authorityRequired,
    approvalRequired: capability.approvalRequired,
    externalAction: capability.externalAction,
    capability: {
      kind: capability.family === 'CRM' ? 'crm' : capability.mode === 'MANUAL_ONLY' ? 'manual' : 'approval_gate',
      displayName: capability.label,
      availability,
      canRead,
      canStage: true,
      canExecute,
      requiresApproval: capability.approvalRequired,
      envKeys: capability.requiredEnv ?? [],
      manualFallback: 'Stage exact instructions and required proof without claiming provider execution.',
    },
    payloadShape: {},
    truthfulState: connected
      ? `${capability.label} provider state is connected; adapter-level validation still applies.`
      : manualOnly
        ? `${capability.label} is manual-only and cannot be represented as provider execution.`
        : `${capability.label} provider is not connected.`,
  };
}

async function providerStateFor(store: BackendStore, tenantId: string, capability: ServiceCapability, env: Record<string, unknown>): Promise<ProviderStateRecord | undefined> {
  if (capability.family === 'CRM' && capability.provider === 'GENERIC') return nativeCrmProviderState(tenantId);
  const stored = await store.listProviderStates(tenantId, capability.family);
  return stored.find((state) => state.provider === capability.provider && state.preferred)
    ?? stored.find((state) => state.provider === capability.provider)
    ?? buildProviderStateRegistry({ tenantId, env }).find((state) => state.family === capability.family && state.provider === capability.provider) as ProviderStateRecord | undefined;
}

async function hasStoredCapabilityApproval(params: {
  store: BackendStore;
  tenantId: string;
  userId: string;
  capabilityId: string;
  idempotencyKey?: string;
  approvalId?: string;
}): Promise<boolean> {
  const approvalId = params.approvalId?.trim();
  if (!approvalId) return false;
  const idempotencyKey = params.idempotencyKey?.trim();
  const expectedAction = idempotencyKey ? `${params.capabilityId}:${idempotencyKey}` : params.capabilityId;
  const approvals = await params.store.listApprovalRequests(params.tenantId);
  return approvals.some((approval) => approval.id === approvalId
    && approval.status === 'APPROVED'
    && approval.decidedBy === params.userId
    && approval.requestedAction === expectedAction);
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
    budgetBoundary: moneyBoundary(params.body.budgetBoundary ?? params.body.budgetLimit),
    timeHorizon: text(params.body.timeHorizon, 'Not specified'),
    successMetric: text(params.body.successMetric, 'Measurable improvement tied to the stated objective.'),
    authorityScope: text(params.body.authorityScope, 'Prepare package only. External action requires explicit approval.'),
    status: 'CONFIRMED',
  };
}

function pathForObjective(objective: ObjectiveRecord): Pick<PlanPackageRecord,
  'recommendedPath' | 'noActionPath' | 'zeroCostPath' | 'lowCostPath' | 'requestedActionPath' | 'selectedPathRationale'
> {
  const lower = objective.objectiveText.toLowerCase();
  if (isDropshippingMission(lower)) {
    return {
      recommendedPath: 'Evidence-First Dropshipping Operator',
      noActionPath: 'Do not publish products or spend money until current demand, supplier, fulfillment, policy, and unit-economics evidence exists.',
      zeroCostPath: 'Use current first-party trend sources, public supplier catalogs, draft products, organic creative tests, and provider sandboxes before paid acquisition.',
      lowCostPath: 'Launch a tightly capped test only after draft catalog, supplier SLA, contribution margin, compliance, tracking, and stop conditions are approved.',
      requestedActionPath: 'Research, source, build, publish, fulfill, monitor, and adapt the selected store through tenant/store-scoped connectors and provider receipts.',
      selectedPathRationale: 'Fresh multi-source evidence and draft-first execution reduce false winner claims, duplicate provider actions, fulfillment failures, and uncontrolled spend.',
    };
  }
  if (/revenue|sales|customer|retention|reactivation/.test(lower)) {
    return {
      recommendedPath: 'Customer Reactivation Campaign',
      noActionPath: 'Take no action and continue measuring baseline revenue, retention, and customer response signals.',
      zeroCostPath: 'Use existing CRM customers for manual follow-up, retention messaging, and dormant lead reactivation before paid acquisition.',
      lowCostPath: 'Create a low-spend retargeting or SMS/email campaign only after CRM follow-up gaps are packaged.',
      requestedActionPath: 'Honor requested campaign direction only after cost, evidence, and approval checks are recorded.',
      selectedPathRationale: 'Existing customer reactivation is the minimum-cost path likely to improve revenue before new capital spend.',
    };
  }
  if (/deploy|build|app|backend|workflow|code/.test(lower)) {
    return {
      recommendedPath: 'Backend-first implementation package',
      noActionPath: 'Pause implementation and preserve current runtime state.',
      zeroCostPath: 'Use existing repository code and tests before buying tools or adding paid infrastructure.',
      lowCostPath: 'Add only the smallest required managed service after local proof fails or durability requires it.',
      requestedActionPath: 'Build the requested system component after objective, dependencies, and rollback path are recorded.',
      selectedPathRationale: 'Backend-first work reduces architecture theater and creates auditable operational capability.',
    };
  }
  return {
    recommendedPath: 'Governed objective package',
    noActionPath: 'Take no action until the objective is clarified.',
    zeroCostPath: 'Use existing records, staff process, and available tools before spending money.',
    lowCostPath: 'Use a constrained pilot with a fixed success metric.',
    requestedActionPath: 'Proceed with the requested path only after authority and evidence gaps are logged.',
    selectedPathRationale: 'The safest general path is to package the objective, expose assumptions, and require approval before external action.',
  };
}

async function buildPlanPackage(store: BackendStore, objective: ObjectiveRecord): Promise<{
  plan: PlanPackageRecord;
  tasks: PlanTaskRecord[];
  artifacts: GeneratedArtifactRecord[];
}> {
  const paths = pathForObjective(objective);
  const commerceMission = isDropshippingMission(objective.objectiveText)
    ? buildDropshippingMission({ tenantId: objective.tenantId, storeId: objective.merchantId || 'store_primary', objective: objective.confirmedGoal })
    : null;
  const plan = await store.createPlanPackage({
    id: nowId('plan'),
    tenantId: objective.tenantId,
    objectiveId: objective.id,
    buildLevel: 'DEPLOYMENT_PACKAGE',
    readinessState: 'PACKAGED',
    approvalStatus: 'REQUIRED',
    ...paths,
  });

  const taskInputs: Array<Omit<PlanTaskRecord, 'createdAt' | 'updatedAt'>> = commerceMission
    ? commerceMission.phases.map((phase) => ({
      id: nowId('task'),
      tenantId: objective.tenantId,
      planId: plan.id,
      label: phase.phase.split('_').map((part) => part[0] + part.slice(1).toLowerCase()).join(' '),
      description: `${phase.goal} Required proof: ${phase.completionEvidence.join('; ')}.`,
      status: phase.approvalRequired ? 'WAITING_FOR_APPROVAL' as const : 'READY' as const,
      requiresApproval: phase.approvalRequired,
      connectorRequired: phase.phase === 'REFRESH_MARKET_EVIDENCE'
        ? 'supplier_sourcing'
        : phase.phase === 'BUILD_DRAFT_CATALOG'
          ? 'shopify'
          : phase.approvalRequired
            ? 'approval_gate'
            : 'catalog_builder',
    }))
    : [
    {
      id: nowId('task'),
      tenantId: objective.tenantId,
      planId: plan.id,
      label: 'Confirm objective boundaries',
      description: `Goal: ${objective.confirmedGoal}. Scope: ${objective.scopeBoundary}.`,
      status: 'READY',
      requiresApproval: false,
      connectorRequired: null,
    },
    {
      id: nowId('task'),
      tenantId: objective.tenantId,
      planId: plan.id,
      label: 'Assemble operational package',
      description: 'Create the strategy, audience, messaging, workflow, tracking, risk review, and deployment checklist artifacts.',
      status: 'READY',
      requiresApproval: false,
      connectorRequired: null,
    },
    {
      id: nowId('task'),
      tenantId: objective.tenantId,
      planId: plan.id,
      label: 'Request external-action approval',
      description: 'Any customer-facing, financial, destructive, or externally visible action requires explicit approval before use.',
      status: 'WAITING_FOR_APPROVAL',
      requiresApproval: true,
      connectorRequired: 'approval_gate',
    },
    ];

  const tasks = [] as PlanTaskRecord[];
  for (const task of taskInputs) tasks.push(await store.createPlanTask(task));

  const artifactInputs: Array<Omit<GeneratedArtifactRecord, 'createdAt' | 'updatedAt'>> = [
    {
      id: nowId('artifact'),
      tenantId: objective.tenantId,
      planId: plan.id,
      artifactType: 'STRATEGY',
      title: `${paths.recommendedPath} Strategy`,
      content: `Objective: ${objective.confirmedGoal}\nRecommended path: ${paths.recommendedPath}\nRationale: ${paths.selectedPathRationale}`,
      readinessState: 'BUILT',
      requiresReview: true,
    },
    {
      id: nowId('artifact'),
      tenantId: objective.tenantId,
      planId: plan.id,
      artifactType: 'RISK_REVIEW',
      title: 'Governance and Risk Review',
      content: `Budget boundary: ${objective.budgetBoundary}\nAuthority: ${objective.authorityScope}\nEvidence status: insufficient until CRM, files, internet, or manual proof is attached.`,
      readinessState: 'BUILT',
      requiresReview: true,
    },
    {
      id: nowId('artifact'),
      tenantId: objective.tenantId,
      planId: plan.id,
      artifactType: 'DEPLOYMENT_CHECKLIST',
      title: 'Deployment Readiness Checklist',
      content: 'Confirm owner, success metric, audience, approval authority, connector availability, and outcome replay date before external launch.',
      readinessState: 'PACKAGED',
      requiresReview: true,
    },
    ...(commerceMission ? [{
      id: nowId('artifact'),
      tenantId: objective.tenantId,
      planId: plan.id,
      artifactType: 'TRACKING_PLAN' as const,
      title: 'Dropshipping Evidence and Operations Contract',
      content: JSON.stringify({
        storeId: commerceMission.storeId,
        evidenceFreshUntil: commerceMission.evidenceFreshUntil,
        selectedProduct: commerceMission.selectedProduct,
        profitGuaranteed: commerceMission.profitGuaranteed,
        cardBoundary: commerceMission.cardBoundary,
        supplierLanes: commerceMission.supplierLanes,
        operatingRules: commerceMission.operatingRules,
        sourceUrls: commerceMission.strategySources.map((source) => source.url),
      }, null, 2),
      readinessState: 'BUILT' as const,
      requiresReview: true,
    }] : []),
  ];

  const artifacts = [] as GeneratedArtifactRecord[];
  for (const artifact of artifactInputs) artifacts.push(await store.createGeneratedArtifact(artifact));

  await store.createApprovalRequest({
    id: nowId('approval'),
    tenantId: objective.tenantId,
    planId: plan.id,
    requestedAction: 'Approve package for external deployment when ready.',
    reason: 'Solomon may prepare the package without approval, but external action requires explicit user authority.',
    status: 'REQUIRED',
  });

  return { plan, tasks, artifacts };
}

function makeDecision(params: { prompt: string; tenantId: string; userId: string; objectiveId?: string; planId?: string }): Omit<DecisionRecord, 'createdAt'> {
  const { prompt, tenantId, userId, objectiveId, planId } = params;
  const cleanPrompt = prompt.trim() || 'Operational request';
  const lower = cleanPrompt.toLowerCase();
  const isRevenue = /revenue|sales|merchant|charge|price|customer/.test(lower);
  const isRisk = /risk|legal|contract|liability|approval|permission/.test(lower);
  const isBuild = /build|deploy|code|workflow|app|backend|frontend/.test(lower);

  let confidence: DecisionConfidence = 'UNKNOWN';
  let evidenceStatus: EvidenceStatus = 'INSUFFICIENT_EVIDENCE';
  let verdict = 'Proceed with governed objective packaging inside current capability limits.';
  let requiredAction = 'Convert the request into a confirmed objective, plan package, and approval-gated next step.';
  let keyRisk = 'The main risk is claiming completion before package readiness, authority, persistence, or evidence exists.';
  let nextExecutableStep = 'Confirm the objective and generate the smallest complete operational package.';

  if (isRevenue) {
    verdict = 'Prioritize merchant revenue path with customer reactivation before paid acquisition.';
    requiredAction = 'Create an objective package with no-action, zero-cost, low-cost, and requested-action paths.';
    keyRisk = 'Free validation without conversion boundaries becomes unpaid support with better lighting.';
    nextExecutableStep = 'Create the revenue objective package and request approval before external deployment.';
  }

  if (isRisk) {
    verdict = 'Slow down and require explicit authority before any external or irreversible action.';
    requiredAction = 'List verified facts, missing facts, required permission, and safest reversible move.';
    keyRisk = 'Risk-sensitive execution without explicit authority can create legal, operational, or financial exposure.';
    nextExecutableStep = 'Write the change-mind condition and require confirmation before external action.';
  }

  if (isBuild) {
    verdict = 'Build path approved for backend-first package creation. External deployment remains approval-gated.';
    requiredAction = 'Implement one backend route end-to-end with truthful readiness states and audit record creation.';
    keyRisk = 'Architecture theater can consume the launch window while producing nothing chargeable. Classic trap. Ugly hat.';
    nextExecutableStep = 'Create the objective package, persist it, and expose readiness state.';
  }

  if (isDropshippingMission(cleanPrompt)) {
    verdict = 'Start the evidence-first dropshipping operator: refresh current demand, qualify suppliers, prove contribution margin, build drafts, then request approval before publishing, ordering, messaging, or spending.';
    requiredAction = 'Run fresh multi-source product research, supplier/inventory checks, unit-economics and compliance gates, then create tenant/store-scoped draft catalog and launch packages.';
    keyRisk = 'A trending signal is not proof of profit. Inventory, fulfillment, fees, returns, policy restrictions, conversion, and acquisition cost can erase margin.';
    nextExecutableStep = 'Connect at least one live supplier catalog and the target store, then refresh current market evidence; no product is selected until those receipts exist.';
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
    changeMindCondition: 'Change this decision if verified evidence, user authority, backend state, or merchant data contradicts the premise.',
    nextExecutableStep,
    source: 'governance',
  };
}

async function ensureSeedData(store: BackendStore, tenantId: string, userId: string): Promise<void> {
  await store.createTenant({
    id: tenantId,
    name: 'Solomon Mobile Runtime',
    slug: tenantId,
    ownerUserId: userId,
    planId: 'merchant_validation_90',
    subscriptionStatus: 'trial',
  });

  await store.createUser({
    id: userId,
    tenantId,
    email: 'operator@ronininc.local',
    displayName: 'Solomon Operator',
    role: 'owner',
  });

  await store.upsertMerchantProfile({
    id: 'merchant_primary',
    tenantId,
    merchantName: 'Primary Merchant Runtime',
    businessType: 'merchant-services',
    monthlyRevenue: null,
    primaryWorkflowNeed: 'Decision console and merchant scaling workflow',
    decisionOwner: 'Account owner',
    successMetric: 'One activated workflow with measurable outcome',
    onboardingStatus: 'ready',
  });

  await store.upsertWorkflow({
    id: 'workflow_decision_console',
    tenantId,
    merchantId: 'merchant_primary',
    label: 'Decision Console',
    status: 'LIVE',
    description: 'Governed question intake and structured response generation.',
  });

  await store.upsertWorkflow({
    id: 'workflow_crm',
    tenantId,
    merchantId: 'merchant_primary',
    label: 'Merchant CRM',
    status: 'READY',
    description: 'Customer and lead records persisted through backend store.',
  });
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
    return json({
      status: 'operational',
      service: 'solomon-mobile-backend',
      tenantId,
      runtimeEdition: 'PAID_CORE',
      backendMode: 'MOBILE_BACKEND_STORE',
      doctrine: 'GOVERNED_OBJECTIVE_OPERATOR',
    });
  }

  if (url.pathname === '/api/auth/status') {
    return json({
      authenticated: true,
      bootstrapRequired: false,
      runtimeSurface: 'Business',
      account: { id: userId, tenantId, role: 'owner', accountStatus: 'ACTIVE', defaultTenantId: tenantId, displayName: 'Solomon Operator' },
    });
  }

  if (url.pathname === '/api/service-capabilities') {
    const includeOptional = url.searchParams.get('includeOptional') === 'true';
    const capabilities = listServiceCapabilities({ includeOptional });
    const storedProviderStates = await store.listProviderStates(tenantId);
    const runtimeProviderStates = buildProviderStateRegistry({ tenantId, env }) as ProviderStateRecord[];
    const providerStates = [...storedProviderStates];
    for (const state of runtimeProviderStates) {
      if (!providerStates.some((candidate) => candidate.family === state.family && candidate.provider === state.provider)) providerStates.push(state);
    }
    const nativeCrm = nativeCrmProviderState(tenantId);
    return json({
      capabilities,
      adapters: listProviderAdapters(),
      providerStates: [nativeCrm, ...providerStates.filter((state) => state.id !== nativeCrm.id)],
      doctrine: {
        tenantScoped: true,
        explicitApprovalForExternalActions: true,
        idempotencyKeyRequiredForExternalExecution: true,
        unimplementedTransportsRemainBlocked: true,
      },
    });
  }

  if (url.pathname === '/api/dropshipping/mission') {
    if (request.method !== 'POST') return json({ status: 'METHOD_NOT_ALLOWED', allowed: ['POST'] }, 405);
    const body = await readBody<Record<string, unknown>>(request);
    return json(buildDropshippingMission({
      tenantId,
      storeId: typeof body.storeId === 'string' ? body.storeId : undefined,
      objective: text(body.objective ?? body.prompt, 'Build and operate a governed dropshipping store.'),
      region: typeof body.region === 'string' ? body.region : undefined,
      currency: typeof body.currency === 'string' ? body.currency : undefined,
      budgetMinor: typeof body.budgetMinor === 'number' ? body.budgetMinor : undefined,
    }), 201);
  }

  if (url.pathname === '/api/website-targets') {
    if (request.method === 'GET') {
      const targets = await store.listWebsiteTargets(tenantId);
      return json({ targets: targets.map((target) => ({ ...target, kind: websiteTargetKind(target) })), limit: MAX_WEBSITE_TARGETS, remaining: Math.max(0, MAX_WEBSITE_TARGETS - targets.length), topology: websiteTargetTopology(targets) });
    }
    if (request.method === 'DELETE') {
      const body = await readBody<Record<string, unknown>>(request);
      const id = typeof body.id === 'string' ? body.id.trim() : '';
      if (!id) return json({ status: 'TARGET_ID_REQUIRED' }, 400);
      return json({ deleted: await store.deleteWebsiteTarget(tenantId, id), id });
    }
    if (request.method !== 'POST') return json({ status: 'METHOD_NOT_ALLOWED', allowed: ['GET', 'POST', 'DELETE'] }, 405);
    const body = await readBody<Record<string, unknown>>(request);
    let target;
    try {
      target = normalizeWebsiteTarget({
        id: body.id,
        tenantId,
        label: body.label,
        url: body.url,
        updateMethod: body.updateMethod,
        authMode: body.authMode,
        credentialEnvKey: body.credentialEnvKey,
        authHeaderName: body.authHeaderName,
        status: body.status,
      });
    } catch (error) {
      return json({ status: 'INVALID_WEBSITE_TARGET', message: error instanceof Error ? error.message : String(error) }, 400);
    }
    const existing = await store.listWebsiteTargets(tenantId);
    const sameId = existing.find((candidate) => candidate.id === target.id);
    if (!sameId && existing.length >= MAX_WEBSITE_TARGETS) return json({ status: 'WEBSITE_TARGET_LIMIT', limit: MAX_WEBSITE_TARGETS }, 409);
    if (existing.some((candidate) => candidate.id !== target.id && candidate.url === target.url)) return json({ status: 'WEBSITE_TARGET_DUPLICATE_URL', url: target.url }, 409);
    try {
      assertWebsiteTargetTopology([...existing.filter((candidate) => candidate.id !== target.id), { ...target, createdAt: sameId?.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString() }]);
    } catch (error) {
      return json({ status: 'WEBSITE_TARGET_TOPOLOGY_LIMIT', message: error instanceof Error ? error.message : String(error) }, 409);
    }
    const saved = await store.upsertWebsiteTarget(target);
    return json({ target: { ...saved, kind: websiteTargetKind(saved) }, setupInstructions: websiteSetupInstructions(saved), secretStored: false }, sameId ? 200 : 201);
  }

  if (url.pathname === '/api/provider-probes') {
    if (request.method !== 'POST') return json({ status: 'METHOD_NOT_ALLOWED', allowed: ['POST'] }, 405);
    const body = await readBody<Record<string, unknown>>(request);
    const capabilityId = typeof body.capabilityId === 'string' ? body.capabilityId.trim() : '';
    const capability = listServiceCapabilities({ includeOptional: true }).find((item) => item.id === capabilityId);
    if (!capability || capability.externalAction || !/^(?:READ|SEARCH)_/.test(capability.method)) {
      return json({ status: 'READ_ONLY_PROBE_CAPABILITY_REQUIRED', capabilityId }, 400);
    }
    const candidate = buildProviderStateRegistry({ tenantId, env }).find((state) => state.family === capability.family && state.provider === capability.provider);
    if (!candidate || candidate.status === 'CONFIG_REQUIRED') return json({ status: 'PROVIDER_CONFIG_REQUIRED', capabilityId }, 409);
    const timestamp = new Date().toISOString();
    const provisional: ProviderStateRecord = {
      ...candidate,
      status: 'CONNECTED',
      lastVerifiedAt: timestamp,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    const authority = evaluateAuthority({
      action: serviceActionSpec(capability, provisional),
      tenantId,
      userId,
      grants: defaultOwnerAuthority(tenantId, userId),
      approved: false,
    });
    const result = await runProviderAdapter({
      tenantId,
      userId,
      capability,
      providerState: provisional,
      authority,
      mode: 'EXECUTE',
      payload: body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload as Record<string, unknown> : {},
      env,
    });
    if (result.status !== 'EXECUTED' && result.status !== 'VERIFIED') return json({ status: 'PROBE_FAILED', result }, 502);
    const saved = await store.upsertProviderState({
      id: `${tenantId}:${capability.family}:${capability.provider}`,
      tenantId,
      family: capability.family,
      provider: capability.provider,
      status: 'CONNECTED',
      preferred: candidate.preferred,
      scopes: candidate.scopes,
      defaultTarget: candidate.defaultTarget,
      environment: candidate.environment,
      quotaStatus: 'OK',
      lastVerifiedAt: timestamp,
      healthMessage: `${capability.provider} passed a live tenant-scoped read probe through ${capability.id}.`,
    });
    return json({ state: saved, result }, 200);
  }

  if (url.pathname === '/api/provider-actions') {
    if (request.method !== 'POST') return json({ status: 'METHOD_NOT_ALLOWED', allowed: ['POST'] }, 405);
    const body = await readBody<ProviderActionBody>(request);
    const capabilityId = typeof body.capabilityId === 'string' ? body.capabilityId.trim() : '';
    const capability = listServiceCapabilities({ includeOptional: true }).find((item) => item.id === capabilityId);
    if (!capability) return json({ status: 'UNKNOWN_CAPABILITY', capabilityId }, 404);

    const mode = body.mode && ADAPTER_EXECUTION_MODES.has(body.mode) ? body.mode : 'VALIDATE';
    let providerState = await providerStateFor(store, tenantId, capability, env);
    const approvalEvidenceValidated = capability.externalAction || capability.approvalRequired
      ? body.approved === true && await hasStoredCapabilityApproval({
        store,
        tenantId,
        userId,
        capabilityId: capability.id,
        idempotencyKey: body.idempotencyKey,
        approvalId: body.approvalId,
      })
      : false;
    const approved = capability.externalAction || capability.approvalRequired
      ? approvalEvidenceValidated
      : body.approved === true;
    let authority = evaluateAuthority({
      action: serviceActionSpec(capability, providerState),
      tenantId,
      userId,
      grants: defaultOwnerAuthority(tenantId, userId),
      approved,
    });
    let payload = body.payload && typeof body.payload === 'object' && !Array.isArray(body.payload) ? body.payload : {};

    if (capability.family === 'WEBSITE' && capability.provider === 'CUSTOM_URL') {
      const targetId = typeof payload.targetId === 'string' ? payload.targetId.trim() : '';
      const target = (await store.listWebsiteTargets(tenantId)).find((candidate) => candidate.id === targetId);
      if (!target || target.status !== 'ENABLED') return json({ status: 'WEBSITE_TARGET_NOT_ENABLED', targetId }, 404);
      payload = {
        ...payload,
        registeredTarget: true,
        targetId: target.id,
        targetUrl: target.url,
        updateMethod: target.updateMethod,
        authMode: target.authMode,
        credentialEnvKey: target.credentialEnvKey,
        authHeaderName: target.authHeaderName,
      };
      const timestamp = new Date().toISOString();
      providerState = {
        id: `${tenantId}:WEBSITE:CUSTOM_URL:${target.id}`,
        tenantId,
        family: 'WEBSITE',
        provider: 'CUSTOM_URL',
        status: target.authMode === 'NONE' || (target.credentialEnvKey && env[target.credentialEnvKey]) ? 'CONNECTED' : 'CONFIG_REQUIRED',
        preferred: false,
        scopes: ['READ', 'WRITE', 'DEPLOY'],
        defaultTarget: target.id,
        environment: 'production',
        quotaStatus: 'UNKNOWN',
        lastVerifiedAt: undefined,
        healthMessage: 'Website target is tenant-scoped and registered; adapter validation and live verification still apply.',
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      authority = evaluateAuthority({
        action: serviceActionSpec(capability, providerState),
        tenantId,
        userId,
        grants: defaultOwnerAuthority(tenantId, userId),
        approved,
      });
    }

    // CRM records come only from the authenticated tenant's store. Caller-supplied
    // records are deliberately discarded so a forged payload cannot cross scope.
    if (capability.family === 'CRM' && capability.provider === 'GENERIC') {
      const merchantId = typeof payload.merchantId === 'string' ? payload.merchantId.trim() || undefined : undefined;
      const records = await store.listCrmCustomers(tenantId, merchantId);
      payload = {
        ...payload,
        records: records.map((record) => ({
          id: record.id,
          status: record.status,
          tags: [],
          // Consent is not present in the current CRM schema. The consent adapter
          // therefore treats it as UNKNOWN and refuses to select the customer.
          consent: { email: null, sms: null },
        })),
      };
    }

    const result = await runProviderAdapter({
      tenantId,
      userId,
      idempotencyKey: typeof body.idempotencyKey === 'string' ? body.idempotencyKey : undefined,
      capability,
      providerState,
      authority,
      approved,
      mode,
      payload,
      env,
    });
    return json({
      result,
      authority,
      capability: {
        id: capability.id,
        family: capability.family,
        provider: capability.provider,
        method: capability.method,
        externalAction: capability.externalAction,
        approvalRequired: capability.approvalRequired,
      },
      approvalEvidenceValidated,
    });
  }

  if (url.pathname === '/api/merchant/profile') {
    if (request.method === 'POST') {
      const body = await readBody<Record<string, unknown>>(request);
      const profile = await store.upsertMerchantProfile({
        id: String(body.id ?? 'merchant_primary'),
        tenantId,
        merchantName: String(body.merchantName ?? body.name ?? 'Primary Merchant Runtime'),
        businessType: String(body.businessType ?? 'merchant-services'),
        monthlyRevenue: typeof body.monthlyRevenue === 'number' ? body.monthlyRevenue : null,
        primaryWorkflowNeed: String(body.primaryWorkflowNeed ?? 'Decision console and merchant scaling workflow'),
        decisionOwner: String(body.decisionOwner ?? 'Account owner'),
        successMetric: String(body.successMetric ?? 'One activated workflow with measurable outcome'),
        onboardingStatus: 'ready',
      });
      return json(profile);
    }
    return json(await store.getMerchantProfile(tenantId));
  }

  if (url.pathname === '/api/crm/customers') {
    if (request.method === 'POST') {
      const body = await readBody<Record<string, unknown>>(request);
      const customer = await store.createCrmCustomer({
        id: String(body.id ?? nowId('customer')),
        tenantId,
        merchantId: String(body.merchantId ?? 'merchant_primary'),
        name: String(body.name ?? 'Unnamed Customer'),
        email: body.email ? String(body.email) : undefined,
        phone: body.phone ? String(body.phone) : undefined,
        status: String(body.status ?? 'lead') as 'lead' | 'active' | 'follow_up' | 'lost',
        notes: body.notes ? String(body.notes) : undefined,
      });
      return json(customer, 201);
    }
    return json(await store.listCrmCustomers(tenantId));
  }

  if (url.pathname === '/api/workflows') {
    if (request.method === 'POST') {
      const body = await readBody<Record<string, unknown>>(request);
      const workflow = await store.upsertWorkflow({
        id: String(body.id ?? nowId('workflow')),
        tenantId,
        merchantId: body.merchantId ? String(body.merchantId) : 'merchant_primary',
        label: String(body.label ?? 'Untitled Workflow'),
        status: String(body.status ?? 'READY') as 'LIVE' | 'READY' | 'STAGED' | 'GATED' | 'BLOCKED',
        description: String(body.description ?? 'Merchant workflow created through Solomon backend.'),
      });
      return json(workflow, 201);
    }
    return json(await store.listWorkflows(tenantId));
  }

  if (url.pathname === '/api/objectives') {
    if (request.method === 'POST') {
      const body = await readBody<Record<string, unknown>>(request);
      const objective = await store.createObjective(makeObjective({ tenantId, userId, merchantId: body.merchantId ? String(body.merchantId) : undefined, body }));
      return json(objective, 201);
    }
    return json(await store.listObjectives(tenantId, Number(url.searchParams.get('limit') ?? 25)));
  }

  if (url.pathname === '/api/plans') {
    if (request.method === 'POST') {
      const body = await readBody<Record<string, unknown>>(request);
      const objectiveId = text(body.objectiveId, '');
      const objective = objectiveId ? await store.getObjective(objectiveId) : null;
      if (!objective) return json({ status: 'OBJECTIVE_REQUIRED', message: 'Create or provide a valid objective before building a plan package.' }, 400);
      return json(await buildPlanPackage(store, objective), 201);
    }
    return json(await store.listPlanPackages(tenantId, url.searchParams.get('objectiveId') ?? undefined));
  }

  if (url.pathname === '/api/evidence') {
    return json(await store.listEvidence(tenantId, url.searchParams.get('objectiveId') ?? undefined));
  }

  if (url.pathname === '/api/decisions') {
    return json(await store.listDecisions(tenantId, Number(url.searchParams.get('limit') ?? 25)));
  }

  if (url.pathname === '/api/ask' || url.pathname === '/api/evaluate' || url.pathname === '/api/conversation/turn') {
    const body = await readBody<AskRequestBody>(request);
    const prompt = body.prompt ?? body.query ?? body.message ?? 'Operational request';
    const registeredTargets = await store.listWebsiteTargets(tenantId);
    const matchedWebsiteTarget = matchWebsiteTarget(prompt, registeredTargets);
    const websiteUpdatePlan = matchedWebsiteTarget && /\b(?:add|alter|change|connect|create|edit|include|publish|update)\b/i.test(prompt)
      ? buildWebsiteUpdatePlan({ tenantId, target: matchedWebsiteTarget, changeRequest: prompt })
      : null;
    const commerceMission = isDropshippingMission(prompt)
      ? buildDropshippingMission({
        tenantId,
        storeId: body.storeId ?? body.merchantId,
        objective: prompt,
        region: body.region,
        currency: body.currency,
      })
      : null;
    const objective = await store.createObjective(makeObjective({
      tenantId,
      userId,
      merchantId: body.storeId ?? body.merchantId,
      body: { objectiveText: prompt, merchantId: body.storeId ?? body.merchantId },
      fallbackPrompt: prompt,
    }));
    const packageResult = await buildPlanPackage(store, objective);
    const draft = makeDecision({ prompt, tenantId, userId, objectiveId: objective.id, planId: packageResult.plan.id });
    const decision = await store.createDecision({
      ...draft,
      tenantId,
      userId,
      merchantId: body.merchantId ?? 'merchant_primary',
      objectiveId: objective.id,
      planId: packageResult.plan.id,
    });
    await store.createEvidence({
      id: nowId('evidence'),
      tenantId,
      objectiveId: objective.id,
      decisionId: decision.id,
      sourceKind: 'MANUAL',
      sourceRef: 'runtime-intake',
      claim: 'Objective intake exists, but CRM/internet/file proof has not been attached to this decision yet.',
      evidenceStatus: decision.evidenceStatus,
      freshness: 'UNKNOWN',
      proofId: decision.id,
    });
    if (commerceMission) {
      for (const source of commerceMission.strategySources) {
        await store.createEvidence({
          id: nowId('evidence'),
          tenantId,
          objectiveId: objective.id,
          decisionId: decision.id,
          sourceKind: 'INTERNET',
          sourceRef: source.url,
          claim: `Fresh ${source.category.toLowerCase()} evidence must be acquired from this primary source before product selection; this record is a research requirement, not retrieved proof.`,
          evidenceStatus: 'INSUFFICIENT_EVIDENCE',
          freshness: 'UNKNOWN',
          proofId: undefined,
        });
      }
    }

    return json({
      answer: decision.verdict,
      objective,
      plan: packageResult.plan,
      tasks: packageResult.tasks,
      artifacts: packageResult.artifacts,
      commerceMission,
      websiteUpdatePlan,
      decision,
      outputContract: {
        verdict: decision.verdict,
        confidence: decision.confidence,
        evidenceStatus: decision.evidenceStatus,
        requiredAction: decision.requiredAction,
        keyRisk: decision.keyRisk,
        changeMindCondition: decision.changeMindCondition,
        nextExecutableStep: decision.nextExecutableStep,
        readinessState: packageResult.plan.readinessState,
        approvalStatus: packageResult.plan.approvalStatus,
      },
    }, 201);
  }

  return json({ status: 'not_found', path: url.pathname }, 404);
}
