import type { AuthorityEvaluation } from './authority-engine.js';
import type { ServiceCapability } from './service-capability-registry.js';
import type { ProviderStateRecord } from './schema.js';

export type AdapterExecutionMode = 'VALIDATE' | 'STAGE' | 'EXECUTE' | 'ROLLBACK' | 'VERIFY';
export type AdapterExecutionStatus = 'VALID' | 'STAGED' | 'EXECUTED' | 'ROLLED_BACK' | 'VERIFIED' | 'CONFIG_REQUIRED' | 'AUTHORITY_REQUIRED' | 'APPROVAL_REQUIRED' | 'BLOCKED' | 'FAILED';

export interface AdapterExecutionRequest<TPayload = Record<string, unknown>> {
  tenantId: string;
  userId: string;
  /**
   * Caller-selected retry identity. External execution is refused without one so
   * a timeout/retry cannot silently perform the same provider mutation twice.
   */
  idempotencyKey?: string;
  capability: ServiceCapability;
  providerState?: ProviderStateRecord;
  authority: AuthorityEvaluation;
  approved?: boolean;
  mode: AdapterExecutionMode;
  payload?: TPayload;
  env?: Record<string, unknown>;
}

export interface AdapterExecutionResult<TProof = Record<string, unknown>> {
  id: string;
  tenantId: string;
  family: ServiceCapability['family'];
  provider: ServiceCapability['provider'];
  method: string;
  mode: AdapterExecutionMode;
  status: AdapterExecutionStatus;
  externalActionTaken: boolean;
  truthfulState: string;
  proof?: TProof;
  rollbackAvailable: boolean;
  createdAt: string;
}

export interface GovernedExecutionAdapter<TPayload = Record<string, unknown>, TProof = Record<string, unknown>> {
  family: ServiceCapability['family'];
  provider: ServiceCapability['provider'];
  methods: string[];
  validate(request: AdapterExecutionRequest<TPayload>): AdapterExecutionResult<TProof>;
  stage(request: AdapterExecutionRequest<TPayload>): AdapterExecutionResult<TProof>;
  execute(request: AdapterExecutionRequest<TPayload>): Promise<AdapterExecutionResult<TProof>>;
  rollback?(request: AdapterExecutionRequest<TPayload>): Promise<AdapterExecutionResult<TProof>>;
  verify?(request: AdapterExecutionRequest<TPayload>): Promise<AdapterExecutionResult<TProof>>;
}

function nowId(prefix: string): string {
  const entropy = Math.random().toString(36).slice(2, 10);
  return `${prefix}_${Date.now().toString(36)}_${entropy}`;
}

function baseResult<TProof>(request: AdapterExecutionRequest, status: AdapterExecutionStatus, truthfulState: string, proof?: TProof): AdapterExecutionResult<TProof> {
  return {
    id: nowId('adapter_result'),
    tenantId: request.tenantId,
    family: request.capability.family,
    provider: request.capability.provider,
    method: request.capability.method,
    mode: request.mode,
    status,
    externalActionTaken: request.capability.externalAction && status === 'EXECUTED',
    truthfulState,
    proof,
    rollbackAvailable: request.capability.externalAction && status === 'EXECUTED',
    createdAt: new Date().toISOString(),
  };
}

export function preflightAdapterRequest(request: AdapterExecutionRequest): AdapterExecutionResult | null {
  const mutationMode = request.mode === 'EXECUTE' || request.mode === 'ROLLBACK';
  if (!request.tenantId.trim() || !request.userId.trim()) {
    return baseResult(request, 'BLOCKED', 'Tenant and user scope are required for governed adapter execution.');
  }

  if (!request.providerState || request.providerState.status === 'CONFIG_REQUIRED' || request.providerState.status === 'DISCONNECTED') {
    return baseResult(request, 'CONFIG_REQUIRED', 'Provider is not connected or lacks required configuration.');
  }

  if (request.providerState.tenantId !== request.tenantId) {
    return baseResult(request, 'BLOCKED', 'Provider state belongs to a different tenant. Cross-tenant adapter execution is refused.');
  }

  if (request.providerState.family !== request.capability.family || request.providerState.provider !== request.capability.provider) {
    return baseResult(request, 'BLOCKED', 'Provider state does not match the requested capability family and provider.');
  }

  if (request.providerState.status === 'EXPIRED' || request.providerState.status === 'ERROR') {
    return baseResult(request, 'CONFIG_REQUIRED', `Provider state is ${request.providerState.status.toLowerCase()}; reconnect or repair it before execution.`);
  }

  if (request.providerState.quotaStatus === 'EXHAUSTED') {
    return baseResult(request, 'BLOCKED', 'Provider quota is exhausted. No adapter action was attempted.');
  }

  if (request.providerState.status === 'MANUAL_ONLY') {
    return baseResult(request, 'BLOCKED', 'Provider is manual-only. I can prepare instructions but cannot mark external execution complete.');
  }

  if (request.authority.decision === 'BLOCK') {
    return baseResult(request, 'BLOCKED', request.authority.reason || 'Authority engine blocked this action.');
  }

  if (request.authority.decision === 'REQUIRE_APPROVAL' && mutationMode) {
    if (!request.approved) {
      return baseResult(request, 'APPROVAL_REQUIRED', request.authority.reason || 'Explicit approval is required before execution.');
    }

    return baseResult(
      request,
      'AUTHORITY_REQUIRED',
      request.authority.reason || 'Approval was present, but the required authority grant was not. Approval cannot elevate authority.',
    );
  }

  if (request.capability.approvalRequired && mutationMode && !request.approved) {
    return baseResult(request, 'APPROVAL_REQUIRED', 'This capability requires explicit approval before execution.');
  }

  if (request.capability.externalAction && mutationMode && !request.authority.externalActionAllowed) {
    return baseResult(request, 'AUTHORITY_REQUIRED', 'Authority evaluation does not permit an external action.');
  }

  if (request.capability.externalAction && mutationMode && !request.idempotencyKey?.trim()) {
    return baseResult(request, 'BLOCKED', 'External execution requires a non-empty idempotency key so retries cannot duplicate provider mutations.');
  }

  if (mutationMode && request.capability.externalAction && !request.providerState.scopes.includes('WRITE') && !request.providerState.scopes.includes('DEPLOY') && !request.providerState.scopes.includes('ADMIN')) {
    return baseResult(request, 'AUTHORITY_REQUIRED', 'Provider state lacks write/deploy/admin scope for execution.');
  }

  if (!mutationMode && !request.providerState.scopes.includes('READ') && !request.providerState.scopes.includes('WRITE') && !request.providerState.scopes.includes('DEPLOY') && !request.providerState.scopes.includes('ADMIN')) {
    return baseResult(request, 'AUTHORITY_REQUIRED', 'Provider state lacks a scope suitable for validation, staging, or verification.');
  }

  return null;
}

export function createStagingOnlyAdapter(params: {
  family: ServiceCapability['family'];
  provider: ServiceCapability['provider'];
  methods: string[];
}): GovernedExecutionAdapter {
  return {
    family: params.family,
    provider: params.provider,
    methods: params.methods,
    validate(request) {
      const blocked = preflightAdapterRequest({ ...request, mode: 'VALIDATE' });
      return blocked ?? baseResult(request, 'VALID', 'Payload and provider state are valid for staging.');
    },
    stage(request) {
      const blocked = preflightAdapterRequest({ ...request, mode: 'STAGE' });
      return blocked ?? baseResult(request, 'STAGED', 'Action staged. No external side effect was performed.');
    },
    async execute(request) {
      const blocked = preflightAdapterRequest({ ...request, mode: 'EXECUTE' });
      return blocked ?? baseResult(request, 'BLOCKED', 'Live execution adapter is not implemented yet. Action remains staged.');
    },
    async rollback(request) {
      return baseResult({ ...request, mode: 'ROLLBACK' }, 'BLOCKED', 'Rollback adapter is not implemented yet.');
    },
    async verify(request) {
      return baseResult({ ...request, mode: 'VERIFY' }, 'BLOCKED', 'Verification adapter is not implemented yet.');
    },
  };
}

export function findAdapter(params: {
  adapters: GovernedExecutionAdapter[];
  capability: ServiceCapability;
}): GovernedExecutionAdapter | undefined {
  return params.adapters.find((adapter) => adapter.family === params.capability.family
    && adapter.provider === params.capability.provider
    && adapter.methods.includes(params.capability.method));
}
