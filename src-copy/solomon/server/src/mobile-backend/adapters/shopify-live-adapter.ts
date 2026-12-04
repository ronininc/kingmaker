import {
  preflightAdapterRequest,
  type AdapterExecutionRequest,
  type GovernedExecutionAdapter,
} from '../execution-adapter-framework.js';
import {
  adapterResult,
  boundedInteger,
  containsRawCardData,
  fetchJsonWithTimeout,
  safeString,
} from './commerce-adapter-utils.js';

const SHOPIFY_API_VERSION = '2026-04';

interface ShopifyPayload extends Record<string, unknown> {
  storeId?: string;
  first?: number;
  title?: string;
  descriptionHtml?: string;
  vendor?: string;
  productType?: string;
  tags?: string[];
  productId?: string;
  publicationId?: string;
  restoreStatus?: 'DRAFT' | 'ACTIVE';
  priceMinor?: number;
}

interface ShopifyCredentials {
  domain: string;
  token: string;
  storeId: string;
}

function normalizeDomain(value: unknown): string | null {
  const raw = safeString(value, 253)?.toLowerCase();
  if (!raw || raw.includes('://') || raw.includes('/') || raw.includes('@') || raw.includes(':')) return null;
  const host = raw.endsWith('.myshopify.com') ? raw : `${raw}.myshopify.com`;
  return /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(host) ? host : null;
}

function shopifyCredentials(request: AdapterExecutionRequest<ShopifyPayload>): ShopifyCredentials | null {
  const requestedStoreId = safeString(request.payload?.storeId, 100) || 'store_primary';
  const stores = request.env?.SHOPIFY_STORES;
  if (stores && typeof stores === 'object' && !Array.isArray(stores)) {
    const configured = (stores as Record<string, unknown>)[requestedStoreId];
    if (configured && typeof configured === 'object' && !Array.isArray(configured)) {
      const record = configured as Record<string, unknown>;
      const domain = normalizeDomain(record.domain);
      const token = safeString(record.token, 4_000);
      if (domain && token) return { domain, token, storeId: requestedStoreId };
    }
    return null;
  }
  const domain = normalizeDomain(request.env?.SHOPIFY_STORE_DOMAIN);
  const token = safeString(request.env?.SHOPIFY_ADMIN_TOKEN, 4_000);
  return domain && token ? { domain, token, storeId: requestedStoreId } : null;
}

function digest(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function validatePayload(request: AdapterExecutionRequest<ShopifyPayload>): string | null {
  if (containsRawCardData(request.payload)) return 'Raw payment-card fields are forbidden. Use Shopify-hosted billing or checkout.';
  if (request.capability.method === 'CREATE_PRODUCT' && request.mode !== 'ROLLBACK') {
    if (!safeString(request.payload?.title, 255)) return 'CREATE_PRODUCT requires a non-empty title.';
    if ((request.payload?.descriptionHtml ?? '').toString().length > 100_000) return 'Product description exceeds the bounded adapter limit.';
    if (!Number.isSafeInteger(request.payload?.priceMinor) || Number(request.payload?.priceMinor) < 1) return 'CREATE_PRODUCT requires a positive integer priceMinor.';
  }
  if (request.capability.method === 'PUBLISH_STORE') {
    if (!/^gid:\/\/shopify\/Product\/\d+$/.test(safeString(request.payload?.productId, 200) ?? '')) return 'PUBLISH_STORE requires one Shopify product GID.';
    if (!/^gid:\/\/shopify\/Publication\/\d+$/.test(safeString(request.payload?.publicationId, 200) ?? '')) return 'PUBLISH_STORE requires one explicitly selected Shopify publication GID.';
  }
  if (request.mode === 'ROLLBACK' && !safeString(request.payload?.productId, 200)) return 'Rollback requires the created Shopify productId.';
  return null;
}

function validateRequest(request: AdapterExecutionRequest<ShopifyPayload>) {
  const blocked = preflightAdapterRequest(request);
  if (blocked) return blocked;
  if (!shopifyCredentials(request)) return adapterResult(request, 'CONFIG_REQUIRED', 'Shopify credentials are missing or the requested storeId is not configured.');
  const payloadError = validatePayload(request);
  return payloadError ? adapterResult(request, 'FAILED', payloadError) : null;
}

async function graphql(credentials: ShopifyCredentials, query: string, variables: Record<string, unknown>) {
  return fetchJsonWithTimeout({
    url: `https://${credentials.domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
    init: {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json',
        'X-Shopify-Access-Token': credentials.token,
      },
      body: JSON.stringify({ query, variables }),
    },
    timeoutMs: 20_000,
  });
}

function graphErrors(data: unknown): string[] {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return ['Shopify returned an invalid GraphQL response.'];
  const errors = (data as Record<string, unknown>).errors;
  if (!Array.isArray(errors)) return [];
  return errors.map((item) => item && typeof item === 'object' ? safeString((item as Record<string, unknown>).message) : undefined)
    .filter((item): item is string => Boolean(item));
}

function dataRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const data = (value as Record<string, unknown>).data;
  return data && typeof data === 'object' && !Array.isArray(data) ? data as Record<string, unknown> : {};
}

async function executeRead(request: AdapterExecutionRequest<ShopifyPayload>, verify = false) {
  const validation = validateRequest(request);
  if (validation) return validation;
  const credentials = shopifyCredentials(request) as ShopifyCredentials;
  const first = boundedInteger(request.payload?.first, 20, 1, 50);
  let query: string;
  if (request.capability.method === 'READ_SHOP') {
    query = 'query SolomonShopProbe { shop { id name myshopifyDomain } }';
  } else if (request.capability.method === 'READ_PUBLICATIONS') {
    query = 'query SolomonPublications($first: Int!) { publications(first: $first) { nodes { id autoPublish supportsFuturePublishing } } }';
  } else if (request.capability.method === 'READ_ORDERS') {
    query = `query SolomonOrders($first: Int!) { orders(first: $first, sortKey: CREATED_AT, reverse: true) { nodes { id name displayFinancialStatus displayFulfillmentStatus createdAt totalPriceSet { shopMoney { amount currencyCode } } lineItems(first: 50) { nodes { quantity product { id tags } variant { id } } } } } }`;
  } else {
    query = `query SolomonProducts($first: Int!) { products(first: $first, sortKey: UPDATED_AT, reverse: true) { nodes { id title status updatedAt totalInventory } } }`;
  }
  try {
    const response = await graphql(credentials, query, { first });
    const errors = graphErrors(response.data);
    if (!response.ok || errors.length) {
      return adapterResult(request, 'FAILED', `Shopify read failed${response.ok ? '' : ` with HTTP ${response.status}`}; no successful read is claimed.`, {
        statusCode: response.status,
        errors: errors.slice(0, 5),
      });
    }
    const data = dataRecord(response.data);
    const root = request.capability.method === 'READ_SHOP'
      ? data.shop
      : request.capability.method === 'READ_PUBLICATIONS'
        ? data.publications
        : request.capability.method === 'READ_ORDERS'
          ? data.orders
          : data.products;
    const nodes = root && typeof root === 'object' && !Array.isArray(root) && Array.isArray((root as Record<string, unknown>).nodes)
      ? (root as Record<string, unknown>).nodes as Array<Record<string, unknown>>
      : [];
    const items = nodes.slice(0, 50).map((node) => request.capability.method === 'READ_ORDERS'
      ? { id: node.id, name: node.name, financialStatus: node.displayFinancialStatus, fulfillmentStatus: node.displayFulfillmentStatus, createdAt: node.createdAt, totalPriceSet: node.totalPriceSet, lineItems: node.lineItems }
      : request.capability.method === 'READ_PUBLICATIONS'
        ? { id: node.id, autoPublish: node.autoPublish, supportsFuturePublishing: node.supportsFuturePublishing }
        : { id: node.id, title: node.title, status: node.status, updatedAt: node.updatedAt, totalInventory: node.totalInventory });
    return adapterResult(request, verify ? 'VERIFIED' : 'EXECUTED', 'Shopify returned a successful bounded tenant-targeted read.', {
      storeId: credentials.storeId,
      apiVersion: SHOPIFY_API_VERSION,
      shop: request.capability.method === 'READ_SHOP' ? root : undefined,
      count: request.capability.method === 'READ_SHOP' ? 1 : items.length,
      items,
      customerPiiIncluded: false,
      credentialMaterialIncluded: false,
      observedAt: new Date().toISOString(),
    });
  } catch (error) {
    return adapterResult(request, 'FAILED', `Shopify read failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function executePublishProduct(request: AdapterExecutionRequest<ShopifyPayload>) {
  const validation = validateRequest(request);
  if (validation) return validation;
  const credentials = shopifyCredentials(request) as ShopifyCredentials;
  const productId = safeString(request.payload?.productId, 200) as string;
  const publicationId = safeString(request.payload?.publicationId, 200) as string;
  let mutationAttempted = false;
  try {
    const observed = await graphql(credentials, 'query SolomonProductPublicationState($productId: ID!, $publicationId: ID!) { product(id: $productId) { id title status publishedOnPublication(publicationId: $publicationId) } }', { productId, publicationId });
    const observedErrors = graphErrors(observed.data);
    const product = dataRecord(observed.data).product as Record<string, unknown> | undefined;
    if (!observed.ok || observedErrors.length || !product) {
      return adapterResult(request, 'FAILED', 'Shopify product publication preflight failed; no publish mutation was attempted.', { statusCode: observed.status, errors: observedErrors.slice(0, 5) });
    }
    if (product.status === 'ACTIVE' && product.publishedOnPublication === true) {
      return adapterResult(request, 'EXECUTED', 'The product is already ACTIVE on the selected Shopify publication; the retry performed no mutation.', {
        storeId: credentials.storeId, productId, publicationId, status: 'ACTIVE', published: true, duplicatePrevented: true,
      });
    }
    if (product.status !== 'DRAFT' && product.status !== 'ACTIVE') {
      return adapterResult(request, 'FAILED', `Shopify product status ${String(product.status)} is not eligible for this draft-to-publication workflow; no mutation was attempted.`, { productId, publicationId, observedStatus: product.status });
    }

    const previousStatus = product.status === 'ACTIVE' ? 'ACTIVE' : 'DRAFT';
    let activated = product.status === 'ACTIVE';
    if (!activated) {
      mutationAttempted = true;
      const active = await graphql(credentials, 'mutation SolomonActivateProduct($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id status } userErrors { field message } } }', { product: { id: productId, status: 'ACTIVE' } });
      const activeErrors = graphErrors(active.data);
      const activePayload = dataRecord(active.data).productUpdate as Record<string, unknown> | undefined;
      const activeUserErrors = Array.isArray(activePayload?.userErrors) ? activePayload.userErrors : [];
      if (!active.ok || activeErrors.length || activeUserErrors.length || (activePayload?.product as Record<string, unknown> | undefined)?.status !== 'ACTIVE') {
        return adapterResult(request, 'FAILED', 'Shopify did not activate the approved product; publication was not attempted.', { errors: [...activeErrors, ...activeUserErrors].slice(0, 10) });
      }
      activated = true;
    }

    mutationAttempted = true;
    const published = await graphql(credentials, 'mutation SolomonPublishProduct($productId: ID!, $publicationId: ID!) { publishablePublish(id: $productId, input: { publicationId: $publicationId }) { publishable { publishedOnPublication(publicationId: $publicationId) } userErrors { field message } } }', { productId, publicationId });
    const publishErrors = graphErrors(published.data);
    const publishPayload = dataRecord(published.data).publishablePublish as Record<string, unknown> | undefined;
    const publishUserErrors = Array.isArray(publishPayload?.userErrors) ? publishPayload.userErrors : [];
    const publishedState = (publishPayload?.publishable as Record<string, unknown> | undefined)?.publishedOnPublication === true;
    if (!published.ok || publishErrors.length || publishUserErrors.length || !publishedState) {
      let statusRollbackSucceeded = previousStatus === 'ACTIVE';
      if (previousStatus === 'DRAFT' && activated) {
        const restored = await graphql(credentials, 'mutation SolomonRestoreDraft($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id status } userErrors { field message } } }', { product: { id: productId, status: 'DRAFT' } });
        const restoredPayload = dataRecord(restored.data).productUpdate as Record<string, unknown> | undefined;
        statusRollbackSucceeded = restored.ok && (restoredPayload?.product as Record<string, unknown> | undefined)?.status === 'DRAFT';
      }
      return adapterResult(request, 'FAILED', 'Shopify channel publication failed. Solomon did not claim the product was live and attempted to restore its prior status.', {
        productId, publicationId, errors: [...publishErrors, ...publishUserErrors].slice(0, 10), previousStatus, statusRollbackAttempted: previousStatus === 'DRAFT', statusRollbackSucceeded,
      }, activated);
    }
    return adapterResult(request, 'EXECUTED', 'Shopify made the approved product ACTIVE and published it to the one explicitly selected sales channel.', {
      storeId: credentials.storeId, productId, publicationId, previousStatus, status: 'ACTIVE', published: true,
    }, true);
  } catch (error) {
    return adapterResult(request, 'FAILED', `Shopify product publication failed${mutationAttempted ? ' after a provider mutation was attempted; live state is unknown until re-read' : ''}: ${error instanceof Error ? error.message : String(error)}`, { outcomeUnknown: mutationAttempted, productId, publicationId }, mutationAttempted);
  }
}

async function rollbackPublishedProduct(request: AdapterExecutionRequest<ShopifyPayload>) {
  const validation = validateRequest({ ...request, mode: 'ROLLBACK' });
  if (validation) return validation;
  const credentials = shopifyCredentials(request) as ShopifyCredentials;
  const productId = safeString(request.payload?.productId, 200) as string;
  const publicationId = safeString(request.payload?.publicationId, 200) as string;
  try {
    const unpublished = await graphql(credentials, 'mutation SolomonUnpublishProduct($productId: ID!, $publicationId: ID!) { publishableUnpublish(id: $productId, input: { publicationId: $publicationId }) { publishable { publishedOnPublication(publicationId: $publicationId) } userErrors { field message } } }', { productId, publicationId });
    const unpublishErrors = graphErrors(unpublished.data);
    const unpublishPayload = dataRecord(unpublished.data).publishableUnpublish as Record<string, unknown> | undefined;
    const unpublishUserErrors = Array.isArray(unpublishPayload?.userErrors) ? unpublishPayload.userErrors : [];
    const stillPublished = (unpublishPayload?.publishable as Record<string, unknown> | undefined)?.publishedOnPublication === true;
    if (!unpublished.ok || unpublishErrors.length || unpublishUserErrors.length || stillPublished) {
      return adapterResult(request, 'FAILED', 'Shopify could not unpublish the product from the selected sales channel.', { errors: [...unpublishErrors, ...unpublishUserErrors].slice(0, 10) }, true);
    }
    let restoredStatus = 'ACTIVE';
    if (request.payload?.restoreStatus === 'DRAFT') {
      const restored = await graphql(credentials, 'mutation SolomonRollbackProductStatus($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id status } userErrors { field message } } }', { product: { id: productId, status: 'DRAFT' } });
      const restorePayload = dataRecord(restored.data).productUpdate as Record<string, unknown> | undefined;
      const restoreErrors = graphErrors(restored.data);
      const restoreUserErrors = Array.isArray(restorePayload?.userErrors) ? restorePayload.userErrors : [];
      if (!restored.ok || restoreErrors.length || restoreUserErrors.length || (restorePayload?.product as Record<string, unknown> | undefined)?.status !== 'DRAFT') {
        return adapterResult(request, 'FAILED', 'Shopify unpublished the product, but could not restore its prior DRAFT status.', { productId, publicationId, unpublished: true, errors: [...restoreErrors, ...restoreUserErrors].slice(0, 10) }, true);
      }
      restoredStatus = 'DRAFT';
    }
    return adapterResult(request, 'ROLLED_BACK', 'Shopify removed the product from the selected publication and restored the requested prior status.', { productId, publicationId, published: false, status: restoredStatus }, true);
  } catch (error) {
    return adapterResult(request, 'FAILED', `Shopify product publication rollback failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function executeCreateProduct(request: AdapterExecutionRequest<ShopifyPayload>) {
  const validation = validateRequest(request);
  if (validation) return validation;
  const credentials = shopifyCredentials(request) as ShopifyCredentials;
  const marker = `solomon_idem_${digest(`${request.tenantId}:${credentials.storeId}:${request.idempotencyKey}`)}`;
  try {
    const existing = await graphql(credentials, 'query SolomonIdempotency($query: String!) { products(first: 1, query: $query) { nodes { id title status } } }', { query: `tag:${marker}` });
    const existingErrors = graphErrors(existing.data);
    if (!existing.ok || existingErrors.length) return adapterResult(request, 'FAILED', 'Shopify idempotency lookup failed; product creation was not attempted.', { statusCode: existing.status, errors: existingErrors.slice(0, 5) });
    const existingNodes = ((dataRecord(existing.data).products as Record<string, unknown> | undefined)?.nodes ?? []) as Array<Record<string, unknown>>;
    if (existingNodes.length) {
      return adapterResult(request, 'EXECUTED', 'The idempotency marker already exists; Shopify product creation was not repeated.', {
        storeId: credentials.storeId,
        product: existingNodes[0],
        duplicatePrevented: true,
      }, false);
    }

    const tags = Array.isArray(request.payload?.tags)
      ? request.payload?.tags.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean).slice(0, 50)
      : [];
    tags.push(marker);
    const product = {
      title: safeString(request.payload?.title, 255),
      descriptionHtml: safeString(request.payload?.descriptionHtml, 100_000) ?? '',
      vendor: safeString(request.payload?.vendor, 255),
      productType: safeString(request.payload?.productType, 255),
      tags,
      status: 'DRAFT',
    };
    const created = await graphql(credentials, `mutation SolomonCreateProduct($product: ProductCreateInput!) { productCreate(product: $product) { product { id title status variants(first: 1) { nodes { id price } } } userErrors { field message } } }`, { product });
    const errors = graphErrors(created.data);
    const payload = dataRecord(created.data).productCreate as Record<string, unknown> | undefined;
    const userErrors = Array.isArray(payload?.userErrors) ? payload?.userErrors : [];
    if (!created.ok || errors.length || userErrors.length || !payload?.product) {
      return adapterResult(request, 'FAILED', 'Shopify did not create the draft product.', { statusCode: created.status, errors: [...errors, ...userErrors].slice(0, 10) });
    }
    const createdProduct = payload.product as Record<string, unknown>;
    const variants = createdProduct.variants && typeof createdProduct.variants === 'object' && !Array.isArray(createdProduct.variants)
      ? (createdProduct.variants as Record<string, unknown>).nodes
      : [];
    const variantId = Array.isArray(variants) && variants[0] && typeof variants[0] === 'object'
      ? safeString((variants[0] as Record<string, unknown>).id, 200)
      : undefined;
    if (!variantId) {
      const rollback = await graphql(credentials, 'mutation SolomonDeleteIncompleteProduct($input: ProductDeleteInput!) { productDelete(input: $input) { deletedProductId userErrors { field message } } }', { input: { id: createdProduct.id } });
      return adapterResult(request, 'FAILED', 'Shopify created a product but returned no default variant for pricing; Solomon attempted to remove the incomplete draft.', {
        productId: createdProduct.id, incompleteDraftRollbackAttempted: true, incompleteDraftRollbackHttpOk: rollback.ok,
      }, true);
    }
    const price = (Number(request.payload?.priceMinor) / 100).toFixed(2);
    const priced = await graphql(credentials, `mutation SolomonPriceDraft($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { product { id } productVariants { id price } userErrors { field message } } }`, {
      productId: createdProduct.id,
      variants: [{ id: variantId, price }],
    });
    const priceErrors = graphErrors(priced.data);
    const pricedPayload = dataRecord(priced.data).productVariantsBulkUpdate as Record<string, unknown> | undefined;
    const priceUserErrors = Array.isArray(pricedPayload?.userErrors) ? pricedPayload.userErrors : [];
    if (!priced.ok || priceErrors.length || priceUserErrors.length || !Array.isArray(pricedPayload?.productVariants) || !pricedPayload.productVariants.length) {
      const rollback = await graphql(credentials, 'mutation SolomonDeleteUnpricedProduct($input: ProductDeleteInput!) { productDelete(input: $input) { deletedProductId userErrors { field message } } }', { input: { id: createdProduct.id } });
      return adapterResult(request, 'FAILED', 'Shopify draft pricing failed; Solomon attempted to remove the incomplete draft and did not claim a usable product.', {
        productId: createdProduct.id, errors: [...priceErrors, ...priceUserErrors].slice(0, 10),
        incompleteDraftRollbackAttempted: true, incompleteDraftRollbackHttpOk: rollback.ok,
      }, true);
    }
    return adapterResult(request, 'EXECUTED', 'Shopify created an approved priced DRAFT product. It was not published.', {
      storeId: credentials.storeId,
      product: createdProduct,
      variant: pricedPayload.productVariants[0],
      price,
      status: 'DRAFT',
      idempotencyMarker: marker,
    }, true);
  } catch (error) {
    return adapterResult(request, 'FAILED', `Shopify product creation failed: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export const shopifyLiveAdapter: GovernedExecutionAdapter<ShopifyPayload> = {
  family: 'ECOMMERCE',
  provider: 'SHOPIFY',
  methods: ['READ_SHOP', 'READ_PRODUCTS', 'READ_ORDERS', 'READ_PUBLICATIONS', 'CREATE_PRODUCT', 'PUBLISH_STORE'],
  validate(request) {
    const validation = validateRequest({ ...request, mode: 'VALIDATE' });
    return validation ?? adapterResult(request, 'VALID', 'Shopify request is valid for staging.');
  },
  stage(request) {
    const validation = validateRequest({ ...request, mode: 'STAGE' });
    return validation ?? adapterResult(request, 'STAGED', 'Shopify action staged. No provider call was performed.');
  },
  execute(request) {
    if (request.capability.method === 'CREATE_PRODUCT') return executeCreateProduct({ ...request, mode: 'EXECUTE' });
    if (request.capability.method === 'PUBLISH_STORE') return executePublishProduct({ ...request, mode: 'EXECUTE' });
    return executeRead({ ...request, mode: 'EXECUTE' });
  },
  async rollback(request) {
    if (request.capability.method === 'PUBLISH_STORE') return rollbackPublishedProduct({ ...request, mode: 'ROLLBACK' });
    const validation = validateRequest({ ...request, mode: 'ROLLBACK' });
    if (validation) return validation;
    const credentials = shopifyCredentials(request) as ShopifyCredentials;
    try {
      const deleted = await graphql(credentials, 'mutation SolomonDeleteProduct($input: ProductDeleteInput!) { productDelete(input: $input) { deletedProductId userErrors { field message } } }', { input: { id: safeString(request.payload?.productId, 200) } });
      const errors = graphErrors(deleted.data);
      const payload = dataRecord(deleted.data).productDelete as Record<string, unknown> | undefined;
      const userErrors = Array.isArray(payload?.userErrors) ? payload?.userErrors : [];
      if (!deleted.ok || errors.length || userErrors.length || !payload?.deletedProductId) return adapterResult(request, 'FAILED', 'Shopify product rollback failed.', { errors: [...errors, ...userErrors].slice(0, 10) });
      return adapterResult(request, 'ROLLED_BACK', 'Shopify deleted the specified product as an approved rollback.', { deletedProductId: payload.deletedProductId }, true);
    } catch (error) {
      return adapterResult(request, 'FAILED', `Shopify rollback failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
  verify(request) {
    return executeRead({ ...request, mode: 'VERIFY' }, true);
  },
};
