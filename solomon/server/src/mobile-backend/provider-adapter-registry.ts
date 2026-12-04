import { createStagingOnlyAdapter, findAdapter, type AdapterExecutionRequest, type AdapterExecutionResult, type GovernedExecutionAdapter } from './execution-adapter-framework.js';
import type { ServiceCapability, ServiceFamily, ServiceProvider } from './service-capability-registry.js';
import { githubLiveAdapter } from './adapters/github-live-adapter.js';
import { localCrmAdapter } from './adapters/local-crm-adapter.js';
import { shopifyLiveAdapter } from './adapters/shopify-live-adapter.js';
import { supplierLiveAdapters } from './adapters/supplier-live-adapters.js';
import { customWebsiteAdapter } from './adapters/custom-website-adapter.js';

type NormalizedAdapterRequest = AdapterExecutionRequest<Record<string, unknown>>;
type NormalizedAdapterResult = AdapterExecutionResult<Record<string, unknown>>;

const DEFAULT_ADAPTERS: GovernedExecutionAdapter<any, any>[] = [
  createStagingOnlyAdapter({ family: 'EMAIL', provider: 'GMAIL', methods: ['CREATE_DRAFT', 'SEND_EMAIL', 'SEARCH_THREADS'] }),
  createStagingOnlyAdapter({ family: 'EMAIL', provider: 'OUTLOOK', methods: ['CREATE_DRAFT', 'SEND_EMAIL', 'SEARCH_THREADS'] }),
  createStagingOnlyAdapter({ family: 'CALENDAR', provider: 'GOOGLE', methods: ['CREATE_EVENT', 'UPDATE_EVENT', 'CREATE_MEETING_LINK'] }),
  createStagingOnlyAdapter({ family: 'CONTACTS', provider: 'GOOGLE', methods: ['RESOLVE_CONTACT'] }),
  createStagingOnlyAdapter({ family: 'SMS', provider: 'TWILIO', methods: ['SEND_SMS'] }),
  localCrmAdapter,
  createStagingOnlyAdapter({ family: 'PAYMENTS', provider: 'STRIPE', methods: ['CREATE_PAYMENT_LINK'] }),
  createStagingOnlyAdapter({ family: 'PAYMENTS', provider: 'SQUARE', methods: ['CREATE_INVOICE'] }),
  createStagingOnlyAdapter({ family: 'WEBSITE', provider: 'GENERIC', methods: ['CREATE_PAGE', 'INSERT_LINK', 'ROLLBACK_PAGE'] }),
  customWebsiteAdapter,
  shopifyLiveAdapter,
  createStagingOnlyAdapter({ family: 'ECOMMERCE', provider: 'SHOPIFY', methods: ['CREATE_COLLECTION', 'PUBLISH_STORE'] }),
  ...supplierLiveAdapters,
  createStagingOnlyAdapter({ family: 'ECOMMERCE', provider: 'SANMAR', methods: ['READ_CATALOG', 'READ_INVENTORY'] }),
  createStagingOnlyAdapter({ family: 'ECOMMERCE', provider: 'ALIBABA', methods: ['SEARCH_PRODUCTS'] }),
  githubLiveAdapter,
  createStagingOnlyAdapter({ family: 'DEVOPS', provider: 'CLOUDFLARE', methods: ['DEPLOY_WORKER'] }),
  createStagingOnlyAdapter({ family: 'DEVOPS', provider: 'VERCEL', methods: ['DEPLOY_APP'] }),
  createStagingOnlyAdapter({ family: 'FILES', provider: 'GOOGLE_DRIVE', methods: ['READ_FILE'] }),
  createStagingOnlyAdapter({ family: 'DOCUMENTS', provider: 'GOOGLE_DOCS', methods: ['CREATE_DOCUMENT'] }),
  createStagingOnlyAdapter({ family: 'ANALYTICS', provider: 'GOOGLE_ANALYTICS', methods: ['READ_REPORT'] }),
  createStagingOnlyAdapter({ family: 'CUSTOM_API', provider: 'CUSTOM', methods: ['CALL_ENDPOINT'] }),
  createStagingOnlyAdapter({ family: 'WEBHOOK', provider: 'ZAPIER', methods: ['TRIGGER_ZAP'] }),
  createStagingOnlyAdapter({ family: 'WEBHOOK', provider: 'MAKE', methods: ['TRIGGER_SCENARIO'] }),
  createStagingOnlyAdapter({ family: 'MANUAL', provider: 'GENERIC', methods: ['PREPARE_MANUAL_ACTION'] }),
];

export interface ProviderAdapterSummary {
  family: ServiceFamily;
  provider: ServiceProvider;
  methods: string[];
  executionClass: ProviderAdapterExecutionClass;
  executableMethods: string[];
  verificationMethods: string[];
}

export type ProviderAdapterExecutionClass = 'LOCAL_COMPUTE' | 'LIVE_CALLABLE' | 'STAGING_ONLY';

export interface ProviderAdapterRegistration {
  family: ServiceFamily;
  provider: ServiceProvider;
  registered: boolean;
  callable: boolean;
  executionClass: ProviderAdapterExecutionClass | 'MISSING';
  executableMethods: string[];
}

export interface ProviderProbeReceipt {
  tenantId: string;
  family: ServiceFamily;
  provider: ServiceProvider;
  status: 'SUCCEEDED' | 'FAILED';
  checkedAt: string;
}

export const DEFAULT_PROVIDER_PROBE_TTL_MS = 5 * 60 * 1000;

function adapterSummary(adapter: GovernedExecutionAdapter<any, any>): ProviderAdapterSummary {
  const localCompute = adapter === localCrmAdapter;
  const liveCallable = adapter === shopifyLiveAdapter || adapter === customWebsiteAdapter || supplierLiveAdapters.includes(adapter);
  const executableMethods = localCompute
    ? ['SEGMENT_CUSTOMERS', 'FILTER_BY_CONSENT']
    : liveCallable
      ? [...adapter.methods]
      : [];
  return {
    family: adapter.family,
    provider: adapter.provider,
    methods: [...adapter.methods],
    executionClass: localCompute ? 'LOCAL_COMPUTE' : liveCallable ? 'LIVE_CALLABLE' : 'STAGING_ONLY',
    executableMethods,
    verificationMethods: [...executableMethods],
  };
}

export function listProviderAdapters(): ProviderAdapterSummary[] {
  return DEFAULT_ADAPTERS.map(adapterSummary);
}

export function getProviderAdapterRegistration(
  family: ServiceFamily,
  provider: ServiceProvider,
): ProviderAdapterRegistration {
  const matches = listProviderAdapters().filter((adapter) => adapter.family === family && adapter.provider === provider);
  if (matches.length === 0) {
    return {
      family,
      provider,
      registered: false,
      callable: false,
      executionClass: 'MISSING',
      executableMethods: [],
    };
  }

  const callable = matches.find((adapter) => adapter.executionClass !== 'STAGING_ONLY' && adapter.executableMethods.length > 0);
  return {
    family,
    provider,
    registered: true,
    callable: Boolean(callable),
    executionClass: callable?.executionClass ?? 'STAGING_ONLY',
    executableMethods: callable ? [...callable.executableMethods] : [],
  };
}

export function isFreshSuccessfulProviderProbe(params: {
  receipt?: ProviderProbeReceipt;
  tenantId: string;
  family: ServiceFamily;
  provider: ServiceProvider;
  nowMs?: number;
  ttlMs?: number;
}): boolean {
  const { receipt } = params;
  if (!receipt || receipt.status !== 'SUCCEEDED') return false;
  if (receipt.tenantId !== params.tenantId || receipt.family !== params.family || receipt.provider !== params.provider) return false;

  const checkedAtMs = Date.parse(receipt.checkedAt);
  const nowMs = params.nowMs ?? Date.now();
  const ttlMs = params.ttlMs ?? DEFAULT_PROVIDER_PROBE_TTL_MS;
  if (!Number.isFinite(checkedAtMs) || !Number.isFinite(nowMs) || !Number.isFinite(ttlMs) || ttlMs <= 0) return false;

  const ageMs = nowMs - checkedAtMs;
  return ageMs >= 0 && ageMs <= ttlMs;
}

export function getProviderAdapter(capability: ServiceCapability): GovernedExecutionAdapter | undefined {
  return findAdapter({ adapters: DEFAULT_ADAPTERS, capability });
}

export async function runProviderAdapter(request: NormalizedAdapterRequest): Promise<NormalizedAdapterResult> {
  const adapter = getProviderAdapter(request.capability);
  if (!adapter) {
    return {
      id: `adapter_missing_${Date.now().toString(36)}`,
      tenantId: request.tenantId,
      family: request.capability.family,
      provider: request.capability.provider,
      method: request.capability.method,
      mode: request.mode,
      status: 'BLOCKED',
      externalActionTaken: false,
      truthfulState: 'No provider adapter is registered for this capability.',
      rollbackAvailable: false,
      createdAt: new Date().toISOString(),
    };
  }

  if (request.mode === 'VALIDATE') return adapter.validate(request);
  if (request.mode === 'STAGE') return adapter.stage(request);
  if (request.mode === 'ROLLBACK') {
    if (!adapter.rollback) {
      return {
        id: `adapter_no_rollback_${Date.now().toString(36)}`,
        tenantId: request.tenantId,
        family: request.capability.family,
        provider: request.capability.provider,
        method: request.capability.method,
        mode: request.mode,
        status: 'BLOCKED',
        externalActionTaken: false,
        truthfulState: 'Rollback is not available for this provider adapter.',
        rollbackAvailable: false,
        createdAt: new Date().toISOString(),
      };
    }
    return adapter.rollback(request);
  }
  if (request.mode === 'VERIFY') {
    if (!adapter.verify) {
      return {
        id: `adapter_no_verify_${Date.now().toString(36)}`,
        tenantId: request.tenantId,
        family: request.capability.family,
        provider: request.capability.provider,
        method: request.capability.method,
        mode: request.mode,
        status: 'BLOCKED',
        externalActionTaken: false,
        truthfulState: 'Verification is not available for this provider adapter.',
        rollbackAvailable: false,
        createdAt: new Date().toISOString(),
      };
    }
    return adapter.verify(request);
  }

  return adapter.execute(request);
}
