import {
  preflightAdapterRequest,
  type AdapterExecutionRequest,
  type GovernedExecutionAdapter,
} from '../execution-adapter-framework.js';
import type { ServiceProvider } from '../service-capability-registry.js';
import {
  adapterResult,
  boundedInteger,
  containsRawCardData,
  fetchJsonWithTimeout,
  safeString,
  summarizeProviderData,
} from './commerce-adapter-utils.js';

type SupplierPayload = Record<string, unknown> & {
  keyword?: string;
  productId?: string;
  variantId?: string;
  shopId?: string | number;
  page?: number;
  limit?: number;
};

interface ReadRequestSpec {
  url: string;
  headers: Record<string, string>;
}

interface SupplierAdapterDefinition {
  provider: ServiceProvider;
  methods: string[];
  credentials(request: AdapterExecutionRequest<SupplierPayload>): Record<string, string> | null;
  request(request: AdapterExecutionRequest<SupplierPayload>, credentials: Record<string, string>): ReadRequestSpec | string;
}

function stringEnv(request: AdapterExecutionRequest<SupplierPayload>, key: string): string | undefined {
  return safeString(request.env?.[key], 4_000);
}

function validateRequest(request: AdapterExecutionRequest<SupplierPayload>, definition: SupplierAdapterDefinition) {
  const blocked = preflightAdapterRequest(request);
  if (blocked) return blocked;
  if (containsRawCardData(request.payload)) {
    return adapterResult(request, 'BLOCKED', 'Raw payment-card fields are forbidden. Use the provider-hosted billing or payment portal.');
  }
  const credentials = definition.credentials(request);
  if (!credentials) return adapterResult(request, 'CONFIG_REQUIRED', `${definition.provider} credentials are not available to the runtime.`);
  const spec = definition.request(request, credentials);
  if (typeof spec === 'string') return adapterResult(request, 'FAILED', spec);
  return null;
}

async function executeRead(request: AdapterExecutionRequest<SupplierPayload>, definition: SupplierAdapterDefinition, verification = false) {
  const validation = validateRequest(request, definition);
  if (validation) return validation;
  const credentials = definition.credentials(request) as Record<string, string>;
  const spec = definition.request(request, credentials) as ReadRequestSpec;
  try {
    const response = await fetchJsonWithTimeout({
      url: spec.url,
      init: { method: 'GET', headers: spec.headers },
    });
    const requestUrl = new URL(spec.url);
    if (!response.ok) {
      return adapterResult(request, 'FAILED', `${definition.provider} returned HTTP ${response.status}; no successful provider read is claimed.`, {
        statusCode: response.status,
        endpoint: `${requestUrl.origin}${requestUrl.pathname}`,
      });
    }
    const summary = summarizeProviderData(response.data);
    return adapterResult(request, verification ? 'VERIFIED' : 'EXECUTED', `${definition.provider} returned a successful bounded read.`, {
      statusCode: response.status,
      endpoint: `${requestUrl.origin}${requestUrl.pathname}`,
      observedAt: new Date().toISOString(),
      ...summary,
      rawResponseIncluded: false,
      customerPiiIncluded: false,
      credentialMaterialIncluded: false,
    });
  } catch (error) {
    return adapterResult(request, 'FAILED', `${definition.provider} read failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function createSupplierReadAdapter(definition: SupplierAdapterDefinition): GovernedExecutionAdapter<SupplierPayload> {
  return {
    family: 'ECOMMERCE',
    provider: definition.provider,
    methods: definition.methods,
    validate(request) {
      const invalid = validateRequest({ ...request, mode: 'VALIDATE' }, definition);
      return invalid ?? adapterResult(request, 'VALID', `${definition.provider} request is valid for a bounded read.`);
    },
    stage(request) {
      const invalid = validateRequest({ ...request, mode: 'STAGE' }, definition);
      return invalid ?? adapterResult(request, 'STAGED', `${definition.provider} read staged. No provider call was performed.`);
    },
    execute(request) {
      return executeRead({ ...request, mode: 'EXECUTE' }, definition);
    },
    rollback(request) {
      return Promise.resolve(adapterResult(request, 'BLOCKED', 'Read-only supplier operations have no rollback action.'));
    },
    verify(request) {
      return executeRead({ ...request, mode: 'VERIFY' }, definition, true);
    },
  };
}

const cjDefinition: SupplierAdapterDefinition = {
  provider: 'CJ_DROPSHIPPING',
  methods: ['SEARCH_PRODUCTS', 'READ_PRODUCT', 'READ_INVENTORY'],
  credentials(request) {
    const token = stringEnv(request, 'CJ_ACCESS_TOKEN');
    return token ? { token } : null;
  },
  request(request, credentials) {
    const payload = request.payload ?? {};
    const base = 'https://developers.cjdropshipping.com/api2.0/v1';
    const headers = { 'CJ-Access-Token': credentials.token, accept: 'application/json' };
    if (request.capability.method === 'SEARCH_PRODUCTS') {
      const keyword = safeString(payload.keyword);
      if (!keyword) return 'SEARCH_PRODUCTS requires keyword.';
      const url = new URL(`${base}/product/listV2`);
      url.searchParams.set('page', String(boundedInteger(payload.page, 1, 1, 1_000)));
      url.searchParams.set('size', String(boundedInteger(payload.limit, 20, 1, 100)));
      url.searchParams.set('keyWord', keyword);
      return { url: url.toString(), headers };
    }
    if (request.capability.method === 'READ_PRODUCT') {
      const productId = safeString(payload.productId);
      if (!productId) return 'READ_PRODUCT requires productId.';
      const url = new URL(`${base}/product/query`);
      url.searchParams.set('pid', productId);
      return { url: url.toString(), headers };
    }
    const variantId = safeString(payload.variantId);
    if (!variantId) return 'READ_INVENTORY requires variantId.';
    const url = new URL(`${base}/product/stock/queryByVid`);
    url.searchParams.set('vid', variantId);
    return { url: url.toString(), headers };
  },
};

const printfulDefinition: SupplierAdapterDefinition = {
  provider: 'PRINTFUL',
  methods: ['READ_CATALOG', 'READ_ORDERS'],
  credentials(request) {
    const token = stringEnv(request, 'PRINTFUL_ACCESS_TOKEN');
    const storeId = stringEnv(request, 'PRINTFUL_STORE_ID');
    return token ? { token, ...(storeId ? { storeId } : {}) } : null;
  },
  request(request, credentials) {
    const payload = request.payload ?? {};
    const url = new URL(request.capability.method === 'READ_ORDERS'
      ? 'https://api.printful.com/orders'
      : 'https://api.printful.com/products');
    url.searchParams.set('limit', String(boundedInteger(payload.limit, 20, 1, 100)));
    const headers: Record<string, string> = { authorization: `Bearer ${credentials.token}`, accept: 'application/json' };
    if (credentials.storeId) headers['X-PF-Store-Id'] = credentials.storeId;
    return { url: url.toString(), headers };
  },
};

const printifyDefinition: SupplierAdapterDefinition = {
  provider: 'PRINTIFY',
  methods: ['READ_SHOPS', 'READ_CATALOG', 'READ_PRODUCTS', 'READ_ORDERS'],
  credentials(request) {
    const token = stringEnv(request, 'PRINTIFY_ACCESS_TOKEN');
    return token ? { token } : null;
  },
  request(request, credentials) {
    const payload = request.payload ?? {};
    const headers = { authorization: `Bearer ${credentials.token}`, accept: 'application/json' };
    if (request.capability.method === 'READ_SHOPS') return { url: 'https://api.printify.com/v1/shops.json', headers };
    if (request.capability.method === 'READ_CATALOG') return { url: 'https://api.printify.com/v1/catalog/blueprints.json', headers };
    const shopId = safeString(String(payload.shopId ?? ''), 80);
    if (!shopId || !/^\d+$/.test(shopId)) return `${request.capability.method} requires a numeric shopId.`;
    const resource = request.capability.method === 'READ_ORDERS' ? 'orders' : 'products';
    const url = new URL(`https://api.printify.com/v1/shops/${shopId}/${resource}.json`);
    url.searchParams.set('limit', String(boundedInteger(payload.limit, 20, 1, 50)));
    return { url: url.toString(), headers };
  },
};

export const supplierLiveAdapters: GovernedExecutionAdapter<SupplierPayload>[] = [
  createSupplierReadAdapter(cjDefinition),
  createSupplierReadAdapter(printfulDefinition),
  createSupplierReadAdapter(printifyDefinition),
];
