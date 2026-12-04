import type { WebsiteTargetRecord } from './schema.js';

export const MAX_WEBSITE_TARGETS = 10;
export const MAX_COMMERCE_STORE_TARGETS = 9;
export const MAX_PERSONAL_SITE_TARGETS = 1;
export const PERSONAL_SITE_HOSTNAME = 'ronininc.org';

export type WebsiteTargetKind = 'COMMERCE_STORE' | 'PERSONAL_SITE';

const ENV_KEY = /^[A-Z][A-Z0-9_]{2,127}$/;
const HEADER_NAME = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,80}$/;

function isPrivateIpv4(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part) || Number(part) > 255)) return false;
  const [a, b] = parts.map(Number);
  return a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

export function normalizePublicHttpsUrl(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 2_048) throw new Error('A bounded HTTPS target URL is required.');
  const url = new URL(value.trim());
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== 'https:') throw new Error('Website targets must use HTTPS.');
  if (url.username || url.password) throw new Error('Credentials must not be embedded in a website target URL.');
  if (url.search || url.hash) throw new Error('Website target URLs must not contain query credentials or fragments.');
  if (url.port && url.port !== '443') throw new Error('Website targets may use only the standard HTTPS port.');
  if (!hostname || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname === '[::1]' || isPrivateIpv4(hostname)) {
    throw new Error('Loopback, link-local, and private-network website targets are refused.');
  }
  url.hostname = hostname;
  url.hash = '';
  return url.toString();
}

export function websiteTargetKind(target: Pick<WebsiteTargetRecord, 'url'>): WebsiteTargetKind {
  const hostname = new URL(target.url).hostname.toLowerCase().replace(/^www\./, '');
  return hostname === PERSONAL_SITE_HOSTNAME ? 'PERSONAL_SITE' : 'COMMERCE_STORE';
}

export function websiteTargetTopology(targets: WebsiteTargetRecord[]) {
  const personalSites = targets.filter((target) => websiteTargetKind(target) === 'PERSONAL_SITE');
  const commerceStores = targets.filter((target) => websiteTargetKind(target) === 'COMMERCE_STORE');
  return {
    model: 'NINE_COMMERCE_STORES_PLUS_RONININC',
    totalCapacity: MAX_WEBSITE_TARGETS,
    commerceStoreCapacity: MAX_COMMERCE_STORE_TARGETS,
    personalSiteCapacity: MAX_PERSONAL_SITE_TARGETS,
    personalSiteHostname: PERSONAL_SITE_HOSTNAME,
    commerceStoresConfigured: commerceStores.length,
    personalSitesConfigured: personalSites.length,
    commerceStoreSlotsRemaining: Math.max(0, MAX_COMMERCE_STORE_TARGETS - commerceStores.length),
    personalSiteSlotsRemaining: Math.max(0, MAX_PERSONAL_SITE_TARGETS - personalSites.length),
  };
}

export function assertWebsiteTargetTopology(targets: WebsiteTargetRecord[]): void {
  const topology = websiteTargetTopology(targets);
  if (topology.commerceStoresConfigured > MAX_COMMERCE_STORE_TARGETS) {
    throw new Error(`Website topology permits at most ${MAX_COMMERCE_STORE_TARGETS} commerce stores.`);
  }
  if (topology.personalSitesConfigured > MAX_PERSONAL_SITE_TARGETS) {
    throw new Error(`Website topology permits exactly one personal-site slot for ${PERSONAL_SITE_HOSTNAME}.`);
  }
}

export function normalizeWebsiteTarget(input: {
  id: unknown;
  tenantId: string;
  label: unknown;
  url: unknown;
  updateMethod?: unknown;
  authMode?: unknown;
  credentialEnvKey?: unknown;
  authHeaderName?: unknown;
  status?: unknown;
}): Omit<WebsiteTargetRecord, 'createdAt' | 'updatedAt'> {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  const label = typeof input.label === 'string' ? input.label.trim() : '';
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,79}$/.test(id)) throw new Error('Website target id must be 2-80 safe characters.');
  if (!label || label.length > 120) throw new Error('Website target label must be 1-120 characters.');
  const updateMethod = ['POST', 'PUT', 'PATCH'].includes(String(input.updateMethod ?? 'POST').toUpperCase())
    ? String(input.updateMethod ?? 'POST').toUpperCase() as WebsiteTargetRecord['updateMethod']
    : null;
  if (!updateMethod) throw new Error('Website target updateMethod must be POST, PUT, or PATCH.');
  const authMode = ['NONE', 'BEARER_ENV', 'HEADER_ENV'].includes(String(input.authMode ?? 'NONE').toUpperCase())
    ? String(input.authMode ?? 'NONE').toUpperCase() as WebsiteTargetRecord['authMode']
    : null;
  if (!authMode) throw new Error('Website target authMode must be NONE, BEARER_ENV, or HEADER_ENV.');
  const credentialEnvKey = typeof input.credentialEnvKey === 'string' ? input.credentialEnvKey.trim() : undefined;
  if (authMode !== 'NONE' && (!credentialEnvKey || !ENV_KEY.test(credentialEnvKey))) {
    throw new Error('Authenticated website targets require a safe credentialEnvKey reference; secret values are never stored here.');
  }
  const authHeaderName = typeof input.authHeaderName === 'string' ? input.authHeaderName.trim() : undefined;
  if (authMode === 'HEADER_ENV' && (!authHeaderName || !HEADER_NAME.test(authHeaderName))) {
    throw new Error('HEADER_ENV targets require a valid authHeaderName.');
  }
  return {
    id,
    tenantId: input.tenantId,
    label,
    url: normalizePublicHttpsUrl(input.url),
    updateMethod,
    authMode,
    credentialEnvKey: authMode === 'NONE' ? undefined : credentialEnvKey,
    authHeaderName: authMode === 'HEADER_ENV' ? authHeaderName : undefined,
    status: String(input.status ?? 'ENABLED').toUpperCase() === 'DISABLED' ? 'DISABLED' : 'ENABLED',
  };
}

export function websiteSetupInstructions(target: Pick<WebsiteTargetRecord, 'id' | 'label' | 'url' | 'updateMethod' | 'authMode' | 'credentialEnvKey' | 'authHeaderName'>): string[] {
  return [
    `Configure ${target.label} to accept ${target.updateMethod} JSON at ${target.url}.`,
    'Validate X-Solomon-Tenant, X-Solomon-Target, and X-Solomon-Idempotency-Key before applying a change.',
    target.authMode === 'NONE'
      ? 'No shared credential is configured. Add provider-side request authentication before production use.'
      : `Store the credential in the Solomon runtime secret named ${target.credentialEnvKey}; never paste it into a task or target URL.`,
    target.authMode === 'HEADER_ENV' ? `Validate the secret from the ${target.authHeaderName} header.` : 'Use the configured bearer token when authentication is enabled.',
    'Return a 2xx response with a deployment or revision identifier, then expose a read-only verification URL or revision endpoint.',
    'Come back to Solomon, run Verify Website, stage the requested feature/service change, review the generated diff/package, and approve the external update.',
  ];
}
