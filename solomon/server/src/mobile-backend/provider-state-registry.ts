import type { ServiceFamily, ServiceProvider } from './service-capability-registry.js';
import {
  getProviderAdapterRegistration,
  isFreshSuccessfulProviderProbe,
  type ProviderProbeReceipt,
} from './provider-adapter-registry.js';

export type ProviderConnectionStatus =
  | 'CONNECTED'
  | 'CONFIGURED_UNVERIFIED'
  | 'STAGING_ONLY'
  | 'DISCONNECTED'
  | 'CONFIG_REQUIRED'
  | 'EXPIRED'
  | 'ERROR'
  | 'MANUAL_ONLY';
export type ProviderPermissionScope = 'READ' | 'WRITE' | 'DEPLOY' | 'SPEND' | 'ADMIN';

export interface ProviderStateRecord {
  id: string;
  tenantId: string;
  family: ServiceFamily;
  provider: ServiceProvider;
  status: ProviderConnectionStatus;
  preferred: boolean;
  scopes: ProviderPermissionScope[];
  defaultTarget?: string;
  environment?: 'production' | 'staging' | 'development' | 'manual';
  quotaStatus?: 'UNKNOWN' | 'OK' | 'LIMITED' | 'EXHAUSTED';
  lastVerifiedAt?: string;
  healthMessage: string;
}

export interface ProviderStateInput {
  tenantId: string;
  env?: Record<string, unknown>;
  probeReceipts?: ProviderProbeReceipt[];
  nowMs?: number;
  probeTtlMs?: number;
}

interface ExternalProviderDefinition {
  family: ServiceFamily;
  provider: ServiceProvider;
  preferred: boolean;
  scopes: ProviderPermissionScope[];
  envKeys: string[];
  environment: 'production' | 'staging' | 'development';
  defaultTargetKey?: string;
}

const EXTERNAL_PROVIDERS: ExternalProviderDefinition[] = [
  { family: 'EMAIL', provider: 'GMAIL', preferred: true, scopes: ['READ', 'WRITE'], envKeys: ['GMAIL_ACCESS'], environment: 'production' },
  { family: 'CALENDAR', provider: 'GOOGLE', preferred: true, scopes: ['READ', 'WRITE'], envKeys: ['GOOGLE_CALENDAR_ACCESS'], environment: 'production' },
  { family: 'CONTACTS', provider: 'GOOGLE', preferred: true, scopes: ['READ'], envKeys: ['GOOGLE_CONTACTS_ACCESS'], environment: 'production' },
  { family: 'SMS', provider: 'TWILIO', preferred: true, scopes: ['WRITE'], envKeys: ['SMS_PROVIDER', 'SMS_API_KEY'], environment: 'production' },
  { family: 'ECOMMERCE', provider: 'SHOPIFY', preferred: true, scopes: ['READ', 'WRITE', 'DEPLOY'], envKeys: ['SHOPIFY_STORE_DOMAIN', 'SHOPIFY_ADMIN_TOKEN'], environment: 'production', defaultTargetKey: 'SHOPIFY_STORE_DOMAIN' },
  { family: 'ECOMMERCE', provider: 'CJ_DROPSHIPPING', preferred: false, scopes: ['READ', 'WRITE'], envKeys: ['CJ_ACCESS_TOKEN'], environment: 'production' },
  { family: 'ECOMMERCE', provider: 'PRINTFUL', preferred: false, scopes: ['READ', 'WRITE'], envKeys: ['PRINTFUL_ACCESS_TOKEN'], environment: 'production', defaultTargetKey: 'PRINTFUL_STORE_ID' },
  { family: 'ECOMMERCE', provider: 'PRINTIFY', preferred: false, scopes: ['READ', 'WRITE'], envKeys: ['PRINTIFY_ACCESS_TOKEN'], environment: 'production' },
  { family: 'ECOMMERCE', provider: 'SANMAR', preferred: false, scopes: ['READ', 'WRITE'], envKeys: ['SANMAR_API_USERNAME', 'SANMAR_API_PASSWORD'], environment: 'production' },
  { family: 'ECOMMERCE', provider: 'ALIBABA', preferred: false, scopes: ['READ', 'WRITE'], envKeys: ['ALIBABA_APP_KEY', 'ALIBABA_APP_SECRET', 'ALIBABA_ACCESS_TOKEN'], environment: 'production' },
  { family: 'WEBSITE', provider: 'GENERIC', preferred: true, scopes: ['READ', 'WRITE', 'DEPLOY'], envKeys: ['WEBSITE_DEPLOY_ACCESS'], environment: 'production', defaultTargetKey: 'WEBSITE_TARGET' },
  { family: 'PAYMENTS', provider: 'STRIPE', preferred: true, scopes: ['READ', 'WRITE', 'SPEND'], envKeys: ['STRIPE_ACCESS'], environment: 'production' },
  { family: 'DEVOPS', provider: 'GITHUB', preferred: true, scopes: ['READ', 'WRITE', 'DEPLOY'], envKeys: ['GITHUB_ACCESS'], environment: 'development', defaultTargetKey: 'GITHUB_DEFAULT_REPO' },
  { family: 'DEVOPS', provider: 'CLOUDFLARE', preferred: false, scopes: ['READ', 'WRITE', 'DEPLOY'], envKeys: ['CLOUDFLARE_ACCESS'], environment: 'production', defaultTargetKey: 'CLOUDFLARE_DEFAULT_PROJECT' },
  { family: 'DEVOPS', provider: 'VERCEL', preferred: false, scopes: ['READ', 'WRITE', 'DEPLOY'], envKeys: ['VERCEL_ACCESS'], environment: 'production', defaultTargetKey: 'VERCEL_DEFAULT_PROJECT' },
  { family: 'WEBHOOK', provider: 'ZAPIER', preferred: false, scopes: ['WRITE'], envKeys: ['ZAPIER_WEBHOOK_ACCESS'], environment: 'production' },
];

function has(env: Record<string, unknown>, key: string): boolean {
  return Boolean(env[key]);
}

function provider(input: Omit<ProviderStateRecord, 'id'>): ProviderStateRecord {
  return {
    ...input,
    id: `${input.tenantId}:${input.family}:${input.provider}`,
  };
}

function externalProviderState(
  definition: ExternalProviderDefinition,
  input: ProviderStateInput,
  env: Record<string, unknown>,
): ProviderStateRecord {
  const configured = definition.envKeys.length > 0 && definition.envKeys.every((key) => has(env, key));
  const registration = getProviderAdapterRegistration(definition.family, definition.provider);
  const receipt = input.probeReceipts?.find((candidate) =>
    candidate.tenantId === input.tenantId
      && candidate.family === definition.family
      && candidate.provider === definition.provider,
  );
  const probeFresh = registration.callable && isFreshSuccessfulProviderProbe({
    receipt,
    tenantId: input.tenantId,
    family: definition.family,
    provider: definition.provider,
    nowMs: input.nowMs,
    ttlMs: input.probeTtlMs,
  });

  let status: ProviderConnectionStatus;
  let healthMessage: string;
  if (!configured) {
    status = 'CONFIG_REQUIRED';
    healthMessage = `${definition.provider} credentials are missing.`;
  } else if (registration.executionClass === 'STAGING_ONLY') {
    status = 'STAGING_ONLY';
    healthMessage = `${definition.provider} credentials are present, but its registered adapter can only stage work; no external execution is available.`;
  } else if (!registration.callable) {
    status = 'CONFIGURED_UNVERIFIED';
    healthMessage = `${definition.provider} configuration is present, but no callable adapter is registered.`;
  } else if (!probeFresh) {
    status = 'CONFIGURED_UNVERIFIED';
    healthMessage = `${definition.provider} configuration and a callable adapter are present, but no fresh successful tenant-scoped probe proves readiness.`;
  } else {
    status = 'CONNECTED';
    healthMessage = `${definition.provider} has a registered callable adapter and a fresh successful tenant-scoped probe.`;
  }

  const rawTarget = definition.defaultTargetKey ? env[definition.defaultTargetKey] : undefined;
  return provider({
    tenantId: input.tenantId,
    family: definition.family,
    provider: definition.provider,
    status,
    preferred: definition.preferred,
    scopes: definition.scopes,
    defaultTarget: typeof rawTarget === 'string' ? rawTarget : undefined,
    environment: definition.environment,
    quotaStatus: 'UNKNOWN',
    lastVerifiedAt: status === 'CONNECTED' ? receipt?.checkedAt : undefined,
    healthMessage,
  });
}

export function buildProviderStateRegistry(input: ProviderStateInput): ProviderStateRecord[] {
  const env = input.env ?? {};
  const tenantId = input.tenantId;

  return [
    provider({
      tenantId,
      family: 'CRM',
      provider: 'GENERIC',
      status: 'CONNECTED',
      preferred: true,
      scopes: ['READ', 'WRITE'],
      environment: 'production',
      quotaStatus: 'OK',
      healthMessage: 'Solomon native tenant-scoped CRM computation is registered and available locally; no external connection is claimed.',
    }),
    ...EXTERNAL_PROVIDERS.map((definition) => externalProviderState(definition, input, env)),
    provider({
      tenantId,
      family: 'MANUAL',
      provider: 'GENERIC',
      status: 'MANUAL_ONLY',
      preferred: true,
      scopes: ['READ', 'WRITE'],
      environment: 'manual',
      quotaStatus: 'UNKNOWN',
      healthMessage: 'Manual fallback is always available but cannot be represented as completed external execution.',
    }),
  ];
}

export function findProviderState(params: {
  registry: ProviderStateRecord[];
  family: ServiceFamily;
  provider?: ServiceProvider;
}): ProviderStateRecord | undefined {
  const candidates = params.registry.filter((item) => item.family === params.family && (!params.provider || item.provider === params.provider));
  return candidates.find((item) => item.preferred && item.status === 'CONNECTED')
    ?? candidates.find((item) => item.status === 'CONNECTED')
    ?? candidates.find((item) => item.preferred)
    ?? candidates[0];
}

export function providerStateSummary(registry: ProviderStateRecord[]): string {
  const connected = registry.filter((item) => item.status === 'CONNECTED').length;
  const configuredUnverified = registry.filter((item) => item.status === 'CONFIGURED_UNVERIFIED').length;
  const stagingOnly = registry.filter((item) => item.status === 'STAGING_ONLY').length;
  const configRequired = registry.filter((item) => item.status === 'CONFIG_REQUIRED').length;
  const manualOnly = registry.filter((item) => item.status === 'MANUAL_ONLY').length;
  return `Providers: ${registry.length}. Connected: ${connected}. Configured unverified: ${configuredUnverified}. Staging-only: ${stagingOnly}. Config required: ${configRequired}. Manual-only: ${manualOnly}.`;
}
