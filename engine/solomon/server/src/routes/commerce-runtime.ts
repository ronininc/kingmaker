import { Router, type Request, type Response } from 'express';
import { buildDropshippingMission } from '../mobile-backend/dropshipping-mission.js';
import {
  assertWebsiteTargetTopology,
  MAX_WEBSITE_TARGETS,
  normalizeWebsiteTarget,
  websiteSetupInstructions,
  websiteTargetKind,
  websiteTargetTopology,
} from '../mobile-backend/website-targets.js';
import { buildWebsiteUpdatePlan, matchWebsiteTarget } from '../mobile-backend/website-update-plan.js';
import { requireBoundTenantIdFromRequest, sendTenantAccessDenied } from '../runtime/tenant-context.js';
import { runCommerceMarketResearch } from '../runtime/commerce-market-research.js';
import { createGovernedTranslationDraft } from '../runtime/governed-translation.js';
import { buildJustInTimePurchaseProposal, qualifySupplierQuotes } from '../runtime/commerce-supplier-operations.js';
import { buildAlibabaPurchaseHandoff, buildAlibabaSourcingHandoff, getAlibabaDropshippingReadiness } from '../runtime/alibaba-dropshipping-operator.js';
import { assessDropshippingReadiness, DROPSHIPPING_SUCCESS_SKILLS, planDropshippingVoiceCommand } from '../runtime/dropshipping-success-system.js';
import { shopifyLiveAdapter } from '../mobile-backend/adapters/shopify-live-adapter.js';
import { defaultOwnerAuthority, evaluateAuthority } from '../mobile-backend/authority-engine.js';
import { listServiceCapabilities, type ServiceCapability } from '../mobile-backend/service-capability-registry.js';
import type { ConnectorActionSpec } from '../mobile-backend/connector-registry.js';
import type { ProviderStateRecord } from '../mobile-backend/schema.js';
import { deleteWebsiteTarget, getLatestCommerceResearchRun, listWebsiteTargets, recordCommerceOperation, saveCommerceResearchRun, upsertWebsiteTarget } from '../storage/website-targets.js';
import { getSealedSecret, revokeSealedSecret, storeSealedSecret } from '../storage/sealed-storage.js';
import { PRIMARY_OWNER_EMAIL } from '../storage/auth-accounts.js';
import { performGovernedInternetAcquisition } from '../runtime/internet-governance.js';
import { isDirectLocalPeer } from '../runtime/local-peer.js';
import {
  draftProductViaShopifyLoginPortal,
  openShopifyLoginPortal,
  shopifyLoginPortalSessionState,
  type ShopifyLoginPortalDraft,
} from '../connectors/shopify-login-portal-connector.js';

export const commerceRuntimeRouter = Router();

function tenant(req: Request, res: Response, includeBody = false): string {
  return requireBoundTenantIdFromRequest(req, res, {
    includeBody,
    includeQuery: !includeBody,
    guestTenantId: 'primary',
  });
}

function actor(res: Response): string {
  return typeof res.locals?.authSession?.account?.id === 'string'
    ? res.locals.authSession.account.id
    : 'local-operator';
}

function requireAuthenticatedCommerceOperator(res: Response): string | null {
  const account = res.locals?.authSession?.account as { id?: unknown; role?: unknown } | undefined;
  const id = typeof account?.id === 'string' ? account.id : '';
  const role = typeof account?.role === 'string' ? account.role.toUpperCase() : '';
  if (!id) {
    res.status(401).json({ ok: false, data: { status: 'AUTHENTICATION_REQUIRED', message: 'An authenticated Solomon operator session is required for external commerce mutations.' } });
    return null;
  }
  if (!['ROOT', 'OWNER', 'ADMIN', 'OPERATOR'].includes(role)) {
    res.status(403).json({ ok: false, data: { status: 'COMMERCE_OPERATOR_ROLE_REQUIRED', message: 'This account is not authorized to approve external commerce mutations.' } });
    return null;
  }
  return id;
}

function fail(res: Response, error: unknown): Response {
  if (sendTenantAccessDenied(res, error)) return res;
  const message = error instanceof Error ? error.message : String(error);
  const conflict = /limit|at most|exactly one|UNIQUE constraint/i.test(message);
  return res.status(conflict ? 409 : 400).json({ ok: false, data: { status: conflict ? 'WEBSITE_TARGET_LIMIT' : 'INVALID_REQUEST', message } });
}

// Mirrors the MEASURED-working governed discovery endpoint the Decision engine uses
// through acquireNativeInternetForApprovedInquiry (server/src/runtime/
// governed-inquiry-pipeline.ts). runCommerceMarketResearch builds html.duckduckgo.com
// discovery URLs, which bot-block a keyless server-side fetch (measured live: the
// acquisition reaches the discovery branch but "no question-relevant publisher source"
// survives). The MediaWiki search API answers the same keyless fetch, and
// performGovernedInternetAcquisition then expands it into cited publisher pages under
// the unchanged relevance + two-independent-source + fail-closed gates. This is the
// same transport and the same working discovery target — not a new stack.
function governedResearchDiscoveryUrl(query: string): string {
  const raw = String(query)
    .replace(/[?!.,;:]+/g, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const compressed = raw
    .replace(/\b(?:what|who|where|when|why|how|is|are|was|were|be|being|been|do|does|did|doing|current|latest|the|a|an|in|on|about|for|to)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const srsearch = (compressed.length >= 8 ? compressed : raw).slice(0, 180);
  const params = new URLSearchParams({
    action: 'query',
    list: 'search',
    srsearch,
    srlimit: '5',
    format: 'json',
    origin: '*',
  });
  return `https://en.wikipedia.org/w/api.php?${params.toString()}`;
}

const SHOPIFY_SECRET_TYPE = 'shopify-admin-credential';
const REQUIRED_SHOPIFY_SCOPES = ['read_products', 'write_products', 'read_orders', 'read_publications', 'write_publications'] as const;

function shopifySecretScope(tenantId: string): string {
  return `commerce/${tenantId}/shopify`;
}

interface SealedShopifyCredential {
  domain: string;
  token: string;
  secretId: string;
  authMode: 'CLIENT_CREDENTIALS' | 'LEGACY_ACCESS_TOKEN';
  clientId?: string;
  clientSecret?: string;
  expiresAt?: string;
  scopes?: string[];
  liveTestedAt?: string;
}

function sealedShopifyCredential(tenantId: string): SealedShopifyCredential | null {
  const sealed = getSealedSecret({ scope: shopifySecretScope(tenantId), secretType: SHOPIFY_SECRET_TYPE });
  if (!sealed) return null;
  let value: unknown;
  try { value = JSON.parse(sealed.clearText); } catch { throw new Error('FAIL_CLOSED: The sealed Shopify credential is not valid JSON.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('FAIL_CLOSED: The sealed Shopify credential has an invalid shape.');
  const domain = typeof (value as Record<string, unknown>).domain === 'string' ? String((value as Record<string, unknown>).domain) : '';
  const token = typeof (value as Record<string, unknown>).token === 'string' ? String((value as Record<string, unknown>).token) : '';
  if (!domain || !token) throw new Error('FAIL_CLOSED: The sealed Shopify credential is incomplete.');
  const clientId = typeof (value as Record<string, unknown>).clientId === 'string' ? String((value as Record<string, unknown>).clientId) : undefined;
  const clientSecret = typeof (value as Record<string, unknown>).clientSecret === 'string' ? String((value as Record<string, unknown>).clientSecret) : undefined;
  const authMode = clientId && clientSecret ? 'CLIENT_CREDENTIALS' : 'LEGACY_ACCESS_TOKEN';
  return {
    domain, token, secretId: sealed.record.id, authMode, clientId, clientSecret,
    expiresAt: typeof (value as Record<string, unknown>).expiresAt === 'string' ? String((value as Record<string, unknown>).expiresAt) : undefined,
    scopes: Array.isArray((value as Record<string, unknown>).scopes) ? (value as Record<string, unknown>).scopes as string[] : undefined,
    liveTestedAt: typeof (value as Record<string, unknown>).liveTestedAt === 'string' ? String((value as Record<string, unknown>).liveTestedAt) : undefined,
  };
}

function shopifyEnvironment(tenantId: string): Record<string, unknown> {
  if (tenantId !== 'primary') return {};
  const sealed = sealedShopifyCredential(tenantId);
  return sealed
    ? { ...process.env, SHOPIFY_STORE_DOMAIN: sealed.domain, SHOPIFY_ADMIN_TOKEN: sealed.token }
    : process.env;
}

async function exchangeShopifyClientCredentials(input: { domain: string; clientId: string; clientSecret: string }): Promise<{ token: string; expiresAt: string; scopes: string[] }> {
  const response = await fetch(`https://${input.domain}/admin/oauth/access_token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: input.clientId, client_secret: input.clientSecret }),
    signal: AbortSignal.timeout(20_000),
  });
  let data: Record<string, unknown> = {};
  try { data = await response.json() as Record<string, unknown>; } catch { /* handled below */ }
  const token = typeof data.access_token === 'string' ? data.access_token.trim() : '';
  const expiresIn = typeof data.expires_in === 'number' && Number.isFinite(data.expires_in) ? Math.max(60, Math.floor(data.expires_in)) : 86_399;
  if (!response.ok || !token) throw new Error(`Shopify client-credential exchange failed with HTTP ${response.status}; no credential was stored.`);
  return {
    token,
    expiresAt: new Date(Date.now() + expiresIn * 1_000).toISOString(),
    scopes: typeof data.scope === 'string' ? data.scope.split(',').map((scope) => scope.trim()).filter(Boolean) : [],
  };
}

function missingShopifyScopes(scopes: string[]): string[] {
  const granted = new Set(scopes);
  return REQUIRED_SHOPIFY_SCOPES.filter((scope) => !granted.has(scope));
}

async function shopifyExecutionEnvironment(tenantId: string, actorId: string): Promise<Record<string, unknown>> {
  if (tenantId !== 'primary') return {};
  const credential = sealedShopifyCredential(tenantId);
  if (!credential) return process.env;
  if (credential.authMode !== 'CLIENT_CREDENTIALS' || !credential.clientId || !credential.clientSecret) return shopifyEnvironment(tenantId);
  const refreshAt = credential.expiresAt ? Date.parse(credential.expiresAt) - 5 * 60 * 1_000 : 0;
  if (Number.isFinite(refreshAt) && Date.now() < refreshAt) return shopifyEnvironment(tenantId);
  const refreshed = await exchangeShopifyClientCredentials({ domain: credential.domain, clientId: credential.clientId, clientSecret: credential.clientSecret });
  const missingScopes = missingShopifyScopes(refreshed.scopes);
  if (missingScopes.length) throw new Error(`Shopify token refresh omitted required scopes: ${missingScopes.join(', ')}. Solomon did not replace the previous credential.`);
  const sealed = storeSealedSecret({
    scope: shopifySecretScope(tenantId), secretType: SHOPIFY_SECRET_TYPE,
    clearText: JSON.stringify({
      domain: credential.domain, clientId: credential.clientId, clientSecret: credential.clientSecret,
      token: refreshed.token, expiresAt: refreshed.expiresAt, scopes: refreshed.scopes, liveTestedAt: credential.liveTestedAt,
    }),
    metadata: { provider: 'SHOPIFY', domain: credential.domain, tenantId, authMode: 'CLIENT_CREDENTIALS', expiresAt: refreshed.expiresAt, scopes: refreshed.scopes, refreshedBy: actorId },
  });
  recordCommerceOperation({
    tenantId, actorId, operationType: 'shopify.credential-refreshed', status: 'REFRESHED',
    record: { domain: credential.domain, credentialReference: sealed.id, expiresAt: refreshed.expiresAt, scopes: refreshed.scopes, credentialMaterialIncluded: false, externalMutationPerformed: false },
  });
  return { ...process.env, SHOPIFY_STORE_DOMAIN: credential.domain, SHOPIFY_ADMIN_TOKEN: refreshed.token };
}

function normalizeShopifyDomain(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const raw = value.trim().toLowerCase();
  if (!raw || raw.length > 253 || raw.includes('://') || raw.includes('/') || raw.includes('@') || raw.includes(':')) return null;
  const host = raw.endsWith('.myshopify.com') ? raw : `${raw}.myshopify.com`;
  return /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/.test(host) ? host : null;
}

function requireLocalOwner(req: Request, res: Response): string | null {
  const account = res.locals?.authSession?.account as { id?: unknown; role?: unknown; email?: unknown } | undefined;
  const id = typeof account?.id === 'string' ? account.id : '';
  const role = typeof account?.role === 'string' ? account.role.toUpperCase() : '';
  const email = typeof account?.email === 'string' ? account.email.trim().toLowerCase() : '';
  if (!id) {
    res.status(401).json({ ok: false, data: { status: 'AUTHENTICATION_REQUIRED', message: 'An authenticated local owner session is required.' } });
    return null;
  }
  if (role !== 'ROOT' || (PRIMARY_OWNER_EMAIL && email !== PRIMARY_OWNER_EMAIL)) {
    res.status(403).json({ ok: false, data: { status: 'PRIMARY_OWNER_REQUIRED', message: 'Only the signed-in ROOT account bound to the configured primary-owner email can manage Shopify credentials.' } });
    return null;
  }
  if (!isDirectLocalPeer(req)) {
    res.status(403).json({ ok: false, data: { status: 'LOCAL_OWNER_REQUIRED', message: 'Shopify credential management is restricted to a loopback owner session.' } });
    return null;
  }
  return id;
}

function shopifyCapability(method: 'READ_SHOP' | 'READ_ORDERS' | 'READ_PUBLICATIONS' | 'CREATE_PRODUCT' | 'PUBLISH_STORE'): ServiceCapability {
  const capability = listServiceCapabilities({ includeOptional: true }).find((item) =>
    item.family === 'ECOMMERCE' && item.provider === 'SHOPIFY' && item.method === method,
  );
  if (!capability) throw new Error(`Shopify ${method} capability is not registered.`);
  return capability;
}

function shopifyProviderState(tenantId: string, env: Record<string, unknown>): ProviderStateRecord | null {
  const configured = typeof env.SHOPIFY_STORE_DOMAIN === 'string' && env.SHOPIFY_STORE_DOMAIN.trim().length > 0
    && typeof env.SHOPIFY_ADMIN_TOKEN === 'string' && env.SHOPIFY_ADMIN_TOKEN.trim().length > 0;
  if (!configured) return null;
  const timestamp = new Date().toISOString();
  return {
    // Adapter preflight's legacy state type has no CONFIGURED_UNVERIFIED value.
    // This provisional CONNECTED value never leaves the route: a fresh READ_SHOP
    // must succeed in the same request before the state is used for a mutation.
    id: `${tenantId}:ECOMMERCE:SHOPIFY`, tenantId, family: 'ECOMMERCE', provider: 'SHOPIFY', status: 'CONNECTED',
    preferred: true, scopes: ['READ', 'WRITE', 'DEPLOY'], environment: 'production', quotaStatus: 'UNKNOWN',
    healthMessage: 'Shopify credentials are present. Every live call must still pass a fresh read, approval, adapter, and audit gate.',
    createdAt: timestamp, updatedAt: timestamp,
  };
}

function shopifyActionSpec(capability: ServiceCapability, state: ProviderStateRecord): ConnectorActionSpec {
  return {
    nodeId: `commerce:${capability.id}`,
    connectorKind: 'shopify',
    actionLabel: capability.label,
    status: capability.approvalRequired ? 'NEEDS_APPROVAL' : 'READY',
    authorityRequired: capability.authorityRequired,
    approvalRequired: capability.approvalRequired,
    externalAction: capability.externalAction,
    capability: {
      kind: 'shopify', displayName: 'Shopify', availability: 'AVAILABLE', canRead: true, canStage: true,
      canExecute: true, requiresApproval: capability.approvalRequired, envKeys: capability.requiredEnv ?? [],
      manualFallback: 'Create a bounded product draft for manual entry in Shopify.',
    },
    payloadShape: {},
    truthfulState: state.healthMessage,
  };
}

commerceRuntimeRouter.get('/website-targets', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const targets = listWebsiteTargets(tenantId);
    res.json({
      ok: true,
      data: {
        targets: targets.map((target) => ({ ...target, kind: websiteTargetKind(target) })),
        limit: MAX_WEBSITE_TARGETS,
        remaining: Math.max(0, MAX_WEBSITE_TARGETS - targets.length),
        topology: websiteTargetTopology(targets),
      },
    });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.post('/website-targets', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const target = normalizeWebsiteTarget({
      id: req.body?.id,
      tenantId,
      label: req.body?.label,
      url: req.body?.url,
      updateMethod: req.body?.updateMethod,
      authMode: req.body?.authMode,
      credentialEnvKey: req.body?.credentialEnvKey,
      authHeaderName: req.body?.authHeaderName,
      status: req.body?.status,
    });
    const existing = listWebsiteTargets(tenantId);
    const sameId = existing.find((candidate) => candidate.id === target.id);
    if (!sameId && existing.length >= MAX_WEBSITE_TARGETS) throw new Error(`Website target limit is ${MAX_WEBSITE_TARGETS}.`);
    if (existing.some((candidate) => candidate.id !== target.id && candidate.url === target.url)) throw new Error('Website target URL is already registered for this tenant.');
    assertWebsiteTargetTopology([
      ...existing.filter((candidate) => candidate.id !== target.id),
      { ...target, createdAt: sameId?.createdAt ?? new Date().toISOString(), updatedAt: new Date().toISOString() },
    ]);
    const saved = upsertWebsiteTarget(target, actor(res));
    res.status(sameId ? 200 : 201).json({
      ok: true,
      data: {
        target: { ...saved.target, kind: websiteTargetKind(saved.target) },
        setupInstructions: websiteSetupInstructions(saved.target),
        secretStored: false,
        auditEventId: saved.auditEventId,
      },
    });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.delete('/website-targets', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const id = typeof req.body?.id === 'string' ? req.body.id.trim() : '';
    if (!id) throw new Error('Website target id is required.');
    res.json({ ok: true, data: { id, ...deleteWebsiteTarget(tenantId, id, actor(res)) } });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.post('/dropshipping/mission', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    res.status(201).json({
      ok: true,
      data: buildDropshippingMission({
        tenantId,
        storeId: typeof req.body?.storeId === 'string' ? req.body.storeId : undefined,
        objective: typeof req.body?.objective === 'string' ? req.body.objective : String(req.body?.prompt ?? 'Build and operate a governed dropshipping store.'),
        region: typeof req.body?.region === 'string' ? req.body.region : undefined,
        currency: typeof req.body?.currency === 'string' ? req.body.currency : undefined,
        budgetMinor: typeof req.body?.budgetMinor === 'number' ? req.body.budgetMinor : undefined,
      }),
    });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.get('/commerce/dropshipping/skills', (req, res) => {
  try {
    tenant(req, res);
    res.json({
      ok: true,
      data: {
        skills: DROPSHIPPING_SUCCESS_SKILLS,
        criticalSkillCount: DROPSHIPPING_SUCCESS_SKILLS.filter((skill) => skill.criticalBeforeLaunch).length,
        profitGuaranteed: false,
        truthBoundary: 'I can automate research, calculation, monitoring, and bounded provider actions. Credentials, professional determinations, provider approvals, samples, and explicit external mutations remain real completion evidence, never assumed state.',
      },
    });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/dropshipping/readiness', (req, res) => {
  try {
    tenant(req, res, true);
    res.json({ ok: true, data: assessDropshippingReadiness({ storeId: req.body?.storeId, completedEvidenceKeys: req.body?.completedEvidenceKeys }) });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/dropshipping/orchestrate', (req, res) => {
  try {
    tenant(req, res, true);
    res.json({
      ok: true,
      data: {
        ...planDropshippingVoiceCommand(req.body?.command),
        commandAccepted: true,
        executionBoundary: 'This route selects the governed commerce operation. The selected operation still enforces its own authentication, approval, provider, and receipt gates.',
      },
    });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.get('/commerce/alibaba/readiness', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    res.json({ ok: true, data: getAlibabaDropshippingReadiness({ tenantId, env: process.env }) });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.get('/commerce/shopify/readiness', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const env = shopifyEnvironment(tenantId);
    const state = shopifyProviderState(tenantId, env);
    const sealed = tenantId === 'primary' ? sealedShopifyCredential(tenantId) : null;
    res.json({
      ok: true,
      data: {
        provider: 'SHOPIFY',
        state: sealed?.liveTestedAt ? 'CONNECTED_LIVE_PROBED' : state ? 'CONFIGURED_REQUIRES_LIVE_PROBE' : 'CONFIG_REQUIRED',
        ownershipMode: tenantId === 'primary' ? 'PRIVATE_PRIMARY_OWNER_RUNTIME' : 'TENANT_CONNECTOR_POLICY',
        credentialSource: sealed ? 'SEALED_LOCAL_STORAGE' : state ? 'RUNTIME_ENVIRONMENT' : 'NOT_CONFIGURED',
        authMode: sealed?.authMode ?? (state ? 'RUNTIME_ACCESS_TOKEN' : 'NOT_CONFIGURED'),
        accessTokenExpiresAt: sealed?.expiresAt ?? null,
        tokenRefreshManaged: sealed?.authMode === 'CLIENT_CREDENTIALS',
        domain: sealed?.domain ?? (typeof env.SHOPIFY_STORE_DOMAIN === 'string' ? env.SHOPIFY_STORE_DOMAIN : null),
        liveTestedAt: sealed?.liveTestedAt ?? null,
        grantedShopifyScopes: sealed?.scopes ?? [],
        draftProductCallable: Boolean(state),
        publicationCallable: Boolean(state),
        requiredShopifyScopes: [...REQUIRED_SHOPIFY_SCOPES],
        requirements: [
          { key: 'SHOPIFY_STORE_DOMAIN', configured: typeof env.SHOPIFY_STORE_DOMAIN === 'string' && env.SHOPIFY_STORE_DOMAIN.trim().length > 0 },
          { key: 'SHOPIFY_CLIENT_CREDENTIALS_OR_LEGACY_TOKEN', configured: Boolean(state) },
        ],
        setupUrl: 'https://admin.shopify.com/',
        liveMutationPerformed: false,
        summary: state
          ? 'Shopify commerce is configured for the private primary-owner runtime. I will prove the shop read on every mutation, create products as DRAFT, and require a second explicit approval plus a selected publication before making one live.'
          : 'Connect the Shopify store from this local owner session. The credential is live-tested and encrypted locally; no live store access is claimed until that succeeds.',
      },
    });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/shopify/configure', async (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const userId = requireLocalOwner(req, res);
    if (!userId) return;
    if (tenantId !== 'primary') {
      return res.status(403).json({ ok: false, data: { status: 'PRIMARY_OWNER_RUNTIME_ONLY', message: 'Private Shopify credential management is scoped to the primary owner tenant.' } });
    }
    if (req.body?.operatorConfirmed !== true) {
      return res.status(403).json({ ok: false, data: { status: 'OPERATOR_APPROVAL_REQUIRED', message: 'Explicit approval is required before live-testing and encrypting a Shopify Admin API credential.' } });
    }
    const domain = normalizeShopifyDomain(req.body?.domain);
    const clientId = typeof req.body?.clientId === 'string' ? req.body.clientId.trim() : '';
    const clientSecret = typeof req.body?.clientSecret === 'string' ? req.body.clientSecret.trim() : '';
    const legacyToken = typeof req.body?.accessToken === 'string' ? req.body.accessToken.trim() : typeof req.body?.token === 'string' ? req.body.token.trim() : '';
    if (!domain) throw new Error('Enter the store as its myshopify.com domain or short Shopify store name.');
    if (Boolean(clientId) !== Boolean(clientSecret)) throw new Error('Both Shopify Client ID and Client secret are required for the managed 2026 connection.');
    if (clientId && legacyToken) throw new Error('Choose either managed Client ID/Client secret authentication or a legacy access token, not both.');
    if (![clientId, clientSecret, legacyToken].every((value) => value.length <= 4_000 && !/\s/.test(value))) throw new Error('Shopify credential fields contain invalid whitespace or exceed the bounded length.');
    if (!clientId && legacyToken.length < 16) throw new Error('Enter the Dev Dashboard Client ID and Client secret, or a valid legacy Admin API access token.');
    if (clientId && (clientId.length < 8 || clientSecret.length < 16)) throw new Error('The Shopify Client ID or Client secret is invalid.');
    const authMode = clientId ? 'CLIENT_CREDENTIALS' as const : 'LEGACY_ACCESS_TOKEN' as const;
    const exchanged = clientId
      ? await exchangeShopifyClientCredentials({ domain, clientId, clientSecret })
      : { token: legacyToken, expiresAt: undefined, scopes: [] as string[] };
    const missingScopes = authMode === 'CLIENT_CREDENTIALS' ? missingShopifyScopes(exchanged.scopes) : [];
    if (missingScopes.length) {
      return res.status(409).json({
        ok: false,
        data: {
          status: 'SHOPIFY_SCOPES_REQUIRED',
          message: `Release and reinstall the Dev Dashboard app with these missing scopes: ${missingScopes.join(', ')}. Nothing was stored.`,
          missingScopes,
          credentialStored: false,
        },
      });
    }
    const env = { ...process.env, SHOPIFY_STORE_DOMAIN: domain, SHOPIFY_ADMIN_TOKEN: exchanged.token };
    const providerState = shopifyProviderState(tenantId, env) as ProviderStateRecord;
    const capability = shopifyCapability('READ_SHOP');
    const authority = evaluateAuthority({
      action: shopifyActionSpec(capability, providerState), tenantId, userId,
      grants: defaultOwnerAuthority(tenantId, userId), approved: false,
    });
    const probe = await shopifyLiveAdapter.execute({
      tenantId, userId, capability, providerState, authority, approved: false, mode: 'EXECUTE',
      payload: { storeId: 'store_primary' }, env,
    });
    if (probe.status !== 'EXECUTED') {
      return res.status(502).json({
        ok: false,
        data: { status: 'SHOPIFY_LIVE_PROBE_FAILED', message: 'Shopify did not accept the store connection. Nothing was stored.', probe },
      });
    }
    const liveTestedAt = new Date().toISOString();
    const sealed = storeSealedSecret({
      scope: shopifySecretScope(tenantId), secretType: SHOPIFY_SECRET_TYPE,
      clearText: JSON.stringify({
        domain, token: exchanged.token,
        ...(authMode === 'CLIENT_CREDENTIALS' ? { clientId, clientSecret, expiresAt: exchanged.expiresAt, scopes: exchanged.scopes } : {}),
        liveTestedAt,
      }),
      metadata: { provider: 'SHOPIFY', domain, tenantId, authMode, expiresAt: exchanged.expiresAt ?? null, scopes: exchanged.scopes, configuredBy: userId, liveTestedAt: new Date().toISOString() },
    });
    const audit = recordCommerceOperation({
      tenantId, actorId: userId, operationType: 'shopify.credential-configured', status: 'CONNECTED',
      record: { domain, authMode, expiresAt: exchanged.expiresAt ?? null, scopes: exchanged.scopes, credentialReference: sealed.id, liveProbeResultId: probe.id, credentialMaterialIncluded: false, externalMutationPerformed: false },
    });
    return res.status(201).json({
      ok: true,
      data: {
        status: 'CONNECTED', domain, authMode, accessTokenExpiresAt: exchanged.expiresAt ?? null, tokenRefreshManaged: authMode === 'CLIENT_CREDENTIALS', credentialSource: 'SEALED_LOCAL_STORAGE', credentialReference: sealed.id, liveTestedAt,
        liveProbe: { id: probe.id, status: probe.status, truthfulState: probe.truthfulState },
        auditEventId: audit.auditEventId, credentialMaterialReturned: false, tokenReturned: false,
      },
    });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/shopify/disconnect', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const userId = requireLocalOwner(req, res);
    if (!userId) return;
    if (tenantId !== 'primary') {
      return res.status(403).json({ ok: false, data: { status: 'PRIMARY_OWNER_RUNTIME_ONLY', message: 'Private Shopify credential management is scoped to the primary owner tenant.' } });
    }
    if (req.body?.operatorConfirmed !== true) {
      return res.status(403).json({ ok: false, data: { status: 'OPERATOR_APPROVAL_REQUIRED', message: 'Explicit approval is required before revoking the local Shopify credential.' } });
    }
    const sealed = getSealedSecret({ scope: shopifySecretScope(tenantId), secretType: SHOPIFY_SECRET_TYPE });
    if (!sealed) return res.status(404).json({ ok: false, data: { status: 'SHOPIFY_CONFIG_NOT_FOUND', message: 'No sealed local Shopify credential is configured.' } });
    revokeSealedSecret(sealed.record.id, `Revoked by ${userId}`);
    const audit = recordCommerceOperation({
      tenantId, actorId: userId, operationType: 'shopify.credential-revoked', status: 'REVOKED',
      record: { credentialReference: sealed.record.id, credentialMaterialIncluded: false },
    });
    return res.json({ ok: true, data: { status: 'REVOKED', auditEventId: audit.auditEventId } });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.get('/commerce/shopify/orders', async (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const userId = requireAuthenticatedCommerceOperator(res);
    if (!userId) return;
    const env = await shopifyExecutionEnvironment(tenantId, userId);
    const providerState = shopifyProviderState(tenantId, env);
    if (!providerState) {
      return res.status(409).json({ ok: false, data: { status: 'SHOPIFY_CONFIG_REQUIRED', message: 'Configure the Shopify store domain and Admin API token before reading orders.' } });
    }
    const capability = shopifyCapability('READ_ORDERS');
    const authority = evaluateAuthority({
      action: shopifyActionSpec(capability, providerState), tenantId, userId,
      grants: defaultOwnerAuthority(tenantId, userId), approved: false,
    });
    const result = await shopifyLiveAdapter.execute({
      tenantId, userId, capability, providerState, authority, approved: false, mode: 'EXECUTE',
      payload: {
        storeId: typeof req.query.storeId === 'string' ? req.query.storeId : undefined,
        first: typeof req.query.first === 'string' ? Number(req.query.first) : 25,
      },
      env,
    });
    const audit = recordCommerceOperation({
      tenantId, actorId: userId, operationType: 'shopify.orders-read', status: result.status,
      record: {
        storeId: typeof req.query.storeId === 'string' ? req.query.storeId : 'store_primary',
        providerResultId: result.id, externalActionTaken: false,
        orderCount: result.proof && typeof result.proof === 'object' ? Number((result.proof as Record<string, unknown>).count ?? 0) : 0,
        customerPiiIncluded: false,
      },
    });
    return res.status(result.status === 'EXECUTED' ? 200 : 502).json({ ok: result.status === 'EXECUTED', data: { result, auditEventId: audit.auditEventId } });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.get('/commerce/shopify/publications', async (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const userId = requireAuthenticatedCommerceOperator(res);
    if (!userId) return;
    const env = await shopifyExecutionEnvironment(tenantId, userId);
    const providerState = shopifyProviderState(tenantId, env);
    if (!providerState) {
      return res.status(409).json({ ok: false, data: { status: 'SHOPIFY_CONFIG_REQUIRED', message: 'Configure the Shopify store domain and Admin API token before reading sales channels.' } });
    }
    const capability = shopifyCapability('READ_PUBLICATIONS');
    const authority = evaluateAuthority({
      action: shopifyActionSpec(capability, providerState), tenantId, userId,
      grants: defaultOwnerAuthority(tenantId, userId), approved: false,
    });
    const result = await shopifyLiveAdapter.execute({
      tenantId, userId, capability, providerState, authority, approved: false, mode: 'EXECUTE',
      payload: {
        storeId: typeof req.query.storeId === 'string' ? req.query.storeId : undefined,
        first: 25,
      },
      env,
    });
    const audit = recordCommerceOperation({
      tenantId, actorId: userId, operationType: 'shopify.publications-read', status: result.status,
      record: {
        storeId: typeof req.query.storeId === 'string' ? req.query.storeId : 'store_primary',
        providerResultId: result.id, externalActionTaken: false,
        publicationCount: result.proof && typeof result.proof === 'object' ? Number((result.proof as Record<string, unknown>).count ?? 0) : 0,
      },
    });
    return res.status(result.status === 'EXECUTED' ? 200 : 502).json({ ok: result.status === 'EXECUTED', data: { result, auditEventId: audit.auditEventId } });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/shopify/draft-product', async (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const userId = requireAuthenticatedCommerceOperator(res);
    if (!userId) return;

    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
    const title = typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const priceMinor = Number(req.body?.priceMinor);
    const storeId = typeof req.body?.storeId === 'string' ? req.body.storeId : 'store_primary';

    // Resolve the governed write lanes. PRIMARY (operator requirement): a governed
    // login-portal browser session with full admin write access — the operator logs
    // into their own Shopify admin once and I drive it. FALLBACK (optional,
    // "just in case"): a sealed Admin API token driving the GraphQL adapter. The
    // login-portal session is preferred whenever it is live; the API path is never
    // mandatory.
    const portalState = shopifyLoginPortalSessionState(tenantId);
    const apiFallbackAvailable = Boolean(shopifyProviderState(tenantId, shopifyEnvironment(tenantId)));
    const writeLane = portalState.status === 'LIVE' ? 'LOGIN_PORTAL' : apiFallbackAvailable ? 'API_FALLBACK' : 'NONE';

    // PROPOSE step: without operatorConfirmed nothing is created. Return the bounded
    // draft proposal plus the governed write lane that will run on confirmation.
    if (req.body?.operatorConfirmed !== true) {
      return res.status(200).json({
        ok: true,
        data: {
          status: 'DRAFT_PROPOSAL_PENDING_CONFIRMATION',
          executed: false,
          proposal: {
            storeId,
            title,
            priceMinor: Number.isFinite(priceMinor) ? priceMinor : null,
            vendor: typeof req.body?.vendor === 'string' ? req.body.vendor : null,
            productType: typeof req.body?.productType === 'string' ? req.body.productType : null,
            descriptionHtmlProvided: typeof req.body?.descriptionHtml === 'string' && req.body.descriptionHtml.length > 0,
            status: 'DRAFT',
          },
          writeLane,
          loginPortal: portalState,
          apiFallbackAvailable,
          operatorActionRequired: writeLane === 'NONE'
            ? 'No governed write lane is ready. Open the Shopify login portal and sign into your admin once (POST /api/commerce/shopify/login-portal/open with operatorConfirmed:true), or seal an Admin API token, then resend with operatorConfirmed:true.'
            : 'Resend with operatorConfirmed:true and an idempotencyKey to execute the draft through the resolved governed write lane.',
        },
      });
    }

    if (!idempotencyKey) throw new Error('A non-empty idempotency key is required.');

    // ── PRIMARY LANE: governed login-portal browser session ──
    if (portalState.status === 'LIVE') {
      if (!title) throw new Error('A non-empty product title is required.');
      if (!Number.isSafeInteger(priceMinor) || priceMinor < 1) throw new Error('A positive integer priceMinor is required.');
      const draft: ShopifyLoginPortalDraft = {
        title,
        descriptionHtml: typeof req.body?.descriptionHtml === 'string' ? req.body.descriptionHtml : undefined,
        vendor: typeof req.body?.vendor === 'string' ? req.body.vendor : undefined,
        productType: typeof req.body?.productType === 'string' ? req.body.productType : undefined,
        priceMajor: (priceMinor / 100).toFixed(2),
      };
      const result = await draftProductViaShopifyLoginPortal({ tenantId, draft });
      const audit = recordCommerceOperation({
        tenantId, actorId: userId, operationType: 'shopify.draft-product', status: result.status,
        record: {
          storeId, idempotencyKey, title, writeMechanism: 'LOGIN_PORTAL',
          externalActionTaken: result.externalActionTaken, providerResultId: null,
          productId: result.productId, productAdminUrl: result.productAdminUrl,
        },
      });
      return res.status(result.ok ? 201 : 502).json({ ok: result.ok, data: { writeLane: 'LOGIN_PORTAL', result, auditEventId: audit.auditEventId } });
    }

    // ── FALLBACK LANE: sealed Admin API token (only when no live portal session) ──
    if (apiFallbackAvailable) {
      const env = await shopifyExecutionEnvironment(tenantId, userId);
      const providerState = shopifyProviderState(tenantId, env);
      if (!providerState) {
        return res.status(409).json({ ok: false, data: { status: 'SHOPIFY_WRITE_SESSION_REQUIRED', message: 'The Shopify Admin API token is no longer usable and no login-portal session is live. Sign into the governed login portal or re-seal a token. No product was created.', loginPortal: portalState } });
      }
      const readCapability = shopifyCapability('READ_SHOP');
      const readAuthority = evaluateAuthority({
        action: shopifyActionSpec(readCapability, providerState), tenantId, userId,
        grants: defaultOwnerAuthority(tenantId, userId), approved: false,
      });
      const probe = await shopifyLiveAdapter.execute({
        tenantId, userId, capability: readCapability, providerState, authority: readAuthority,
        approved: false, mode: 'EXECUTE', payload: { storeId: req.body?.storeId }, env,
      });
      if (probe.status !== 'EXECUTED') {
        return res.status(502).json({ ok: false, data: { status: 'SHOPIFY_LIVE_PROBE_FAILED', probe } });
      }
      const verifiedProviderState: ProviderStateRecord = {
        ...providerState,
        status: 'CONNECTED',
        lastVerifiedAt: new Date().toISOString(),
        healthMessage: 'Shopify passed a fresh tenant-scoped shop read in this exact draft-creation request.',
      };
      const createCapability = shopifyCapability('CREATE_PRODUCT');
      const authority = evaluateAuthority({
        action: shopifyActionSpec(createCapability, verifiedProviderState), tenantId, userId,
        grants: defaultOwnerAuthority(tenantId, userId), approved: true,
      });
      const result = await shopifyLiveAdapter.execute({
        tenantId, userId, idempotencyKey, capability: createCapability, providerState: verifiedProviderState, authority,
        approved: true, mode: 'EXECUTE', payload: {
          storeId: req.body?.storeId,
          title: req.body?.title,
          descriptionHtml: req.body?.descriptionHtml,
          vendor: req.body?.vendor,
          productType: req.body?.productType,
          tags: req.body?.tags,
          priceMinor: req.body?.priceMinor,
        }, env,
      });
      const audit = recordCommerceOperation({
        tenantId, actorId: userId, operationType: 'shopify.draft-product', status: result.status,
        record: {
          storeId, idempotencyKey, title: req.body?.title, writeMechanism: 'API_FALLBACK',
          externalActionTaken: result.externalActionTaken, providerResultId: result.id,
          productId: result.proof && typeof result.proof === 'object' ? (result.proof as Record<string, any>).product?.id ?? null : null,
        },
      });
      return res.status(result.status === 'EXECUTED' ? 201 : 502).json({ ok: result.status === 'EXECUTED', data: { writeLane: 'API_FALLBACK', probe, result, auditEventId: audit.auditEventId } });
    }

    // ── Neither lane available: fail closed. No fake write. ──
    // Status kept as SHOPIFY_CONFIG_REQUIRED for backward compatibility; the body now
    // also names the primary login-portal remedy alongside the optional API token.
    return res.status(409).json({
      ok: false,
      data: {
        status: 'SHOPIFY_CONFIG_REQUIRED',
        message: 'No governed Shopify write lane is available. Sign into your Shopify admin once through the governed login portal (POST /api/commerce/shopify/login-portal/open with operatorConfirmed:true), or seal an Admin API token as the optional fallback. No product was created.',
        loginPortal: portalState,
        apiFallbackAvailable: false,
      },
    });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.get('/commerce/shopify/login-portal/status', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const state = shopifyLoginPortalSessionState(tenantId);
    res.json({
      ok: true,
      data: {
        ...state,
        writeLanePriority: 'LOGIN_PORTAL_PRIMARY_API_FALLBACK',
        howTo: 'Open the governed login portal (POST /api/commerce/shopify/login-portal/open with operatorConfirmed:true) and sign into your Shopify admin. Solomon persists the authenticated browser session and never handles your password.',
      },
    });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/shopify/login-portal/open', async (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const userId = requireLocalOwner(req, res);
    if (!userId) return;
    if (tenantId !== 'primary') {
      return res.status(403).json({ ok: false, data: { status: 'PRIMARY_OWNER_RUNTIME_ONLY', message: 'The governed Shopify login portal is scoped to the primary owner runtime.' } });
    }
    if (req.body?.operatorConfirmed !== true) {
      return res.status(403).json({ ok: false, data: { status: 'OPERATOR_APPROVAL_REQUIRED', message: 'Explicit approval is required before opening a governed Shopify admin login browser session.' } });
    }
    const sealed = sealedShopifyCredential(tenantId);
    const domain = normalizeShopifyDomain(req.body?.domain) ?? sealed?.domain ?? null;
    if (!domain) throw new Error('Provide your Shopify store as its myshopify.com domain (or short store name) to open the login portal.');
    const state = await openShopifyLoginPortal({
      tenantId,
      domain,
      waitMs: typeof req.body?.waitMs === 'number' ? req.body.waitMs : undefined,
    });
    const audit = recordCommerceOperation({
      tenantId, actorId: userId, operationType: 'shopify.credential-configured', status: `LOGIN_PORTAL_${state.status}`,
      record: {
        mechanism: 'LOGIN_PORTAL_SESSION', domain, sessionEstablished: state.status === 'LIVE',
        credentialMaterialIncluded: false, passwordHandledBySolomon: false, externalMutationPerformed: false,
      },
    });
    return res.status(state.status === 'LIVE' ? 200 : 409).json({ ok: state.status === 'LIVE', data: { ...state, auditEventId: audit.auditEventId } });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/shopify/publish-product', async (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const userId = requireAuthenticatedCommerceOperator(res);
    if (!userId) return;
    if (req.body?.operatorConfirmed !== true) {
      return res.status(403).json({ ok: false, data: { status: 'OPERATOR_APPROVAL_REQUIRED', message: 'A separate explicit approval is required before publishing a Shopify product.' } });
    }
    const idempotencyKey = typeof req.body?.idempotencyKey === 'string' ? req.body.idempotencyKey.trim() : '';
    if (!idempotencyKey) throw new Error('A non-empty publication idempotency key is required.');
    const env = await shopifyExecutionEnvironment(tenantId, userId);
    const providerState = shopifyProviderState(tenantId, env);
    if (!providerState) {
      return res.status(409).json({ ok: false, data: { status: 'SHOPIFY_CONFIG_REQUIRED', message: 'Configure the Shopify store domain and Admin API token before publishing a product.' } });
    }
    const readCapability = shopifyCapability('READ_SHOP');
    const readAuthority = evaluateAuthority({
      action: shopifyActionSpec(readCapability, providerState), tenantId, userId,
      grants: defaultOwnerAuthority(tenantId, userId), approved: false,
    });
    const probe = await shopifyLiveAdapter.execute({
      tenantId, userId, capability: readCapability, providerState, authority: readAuthority,
      approved: false, mode: 'EXECUTE', payload: { storeId: req.body?.storeId }, env,
    });
    if (probe.status !== 'EXECUTED') {
      return res.status(502).json({ ok: false, data: { status: 'SHOPIFY_LIVE_PROBE_FAILED', probe } });
    }
    const verifiedProviderState: ProviderStateRecord = {
      ...providerState,
      status: 'CONNECTED',
      lastVerifiedAt: new Date().toISOString(),
      healthMessage: 'Shopify passed a fresh tenant-scoped shop read in this exact publication request.',
    };
    const publishCapability = shopifyCapability('PUBLISH_STORE');
    const authority = evaluateAuthority({
      action: shopifyActionSpec(publishCapability, verifiedProviderState), tenantId, userId,
      grants: defaultOwnerAuthority(tenantId, userId), approved: true,
    });
    const result = await shopifyLiveAdapter.execute({
      tenantId, userId, idempotencyKey, capability: publishCapability, providerState: verifiedProviderState, authority,
      approved: true, mode: 'EXECUTE', payload: {
        storeId: req.body?.storeId,
        productId: req.body?.productId,
        publicationId: req.body?.publicationId,
      }, env,
    });
    const audit = recordCommerceOperation({
      tenantId, actorId: userId, operationType: 'shopify.product-publish', status: result.status,
      record: {
        storeId: req.body?.storeId ?? 'store_primary', idempotencyKey,
        productId: req.body?.productId, publicationId: req.body?.publicationId,
        externalActionTaken: result.externalActionTaken, providerResultId: result.id,
        published: result.proof && typeof result.proof === 'object' ? (result.proof as Record<string, unknown>).published === true : false,
      },
    });
    return res.status(result.status === 'EXECUTED' ? 200 : 502).json({ ok: result.status === 'EXECUTED', data: { probe, result, auditEventId: audit.auditEventId } });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/alibaba/sourcing-handoff', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const quote = req.body?.quote && typeof req.body.quote === 'object' ? req.body.quote : {};
    const handoff = buildAlibabaSourcingHandoff({
      tenantId,
      storeId: typeof req.body?.storeId === 'string' && req.body.storeId.trim() ? req.body.storeId.trim() : 'store_primary',
      productUrl: req.body?.productUrl,
      quote,
    });
    const audit = recordCommerceOperation({
      tenantId,
      actorId: actor(res),
      operationType: 'alibaba.sourcing-handoff',
      status: handoff.status,
      record: {
        storeId: handoff.storeId,
        quoteId: handoff.quote.quoteId,
        productUrl: handoff.productUrl,
        externalActionTaken: false,
        credentialsCaptured: false,
        cardDataCaptured: false,
      },
    });
    res.status(201).json({ ok: true, data: { ...handoff, auditEventId: audit.auditEventId } });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/alibaba/purchase-handoff', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const order = req.body?.order && typeof req.body.order === 'object' ? req.body.order : {};
    const quote = req.body?.quote && typeof req.body.quote === 'object' ? req.body.quote : {};
    const proposal = buildJustInTimePurchaseProposal({
      order,
      quote,
      operatorApprovedSupplier: req.body?.operatorApprovedSupplier === true,
      operatorApprovedPurchase: req.body?.operatorApprovedPurchase === true,
    });
    if (proposal.status === 'BLOCKED') {
      const audit = recordCommerceOperation({
        tenantId, actorId: actor(res), operationType: 'alibaba.purchase-handoff', status: proposal.status,
        record: { orderId: proposal.orderId, storeId: proposal.storeId, quoteId: proposal.quoteId, externalPurchaseExecuted: false, reasons: proposal.reasons },
      });
      return res.status(409).json({ ok: false, data: { ...proposal, auditEventId: audit.auditEventId } });
    }
    const handoff = buildAlibabaPurchaseHandoff({
      tenantId,
      order,
      quote,
      productUrl: req.body?.productUrl,
      proposalStatus: proposal.status,
    });
    const audit = recordCommerceOperation({
      tenantId,
      actorId: actor(res),
      operationType: 'alibaba.purchase-handoff',
      status: handoff.status,
      record: {
        orderId: handoff.orderId,
        storeId: handoff.storeId,
        quoteId: handoff.quoteId,
        productUrl: handoff.productUrl,
        quantity: handoff.quantity,
        externalPurchaseExecuted: false,
        cardDataAcceptedBySolomon: false,
        idempotencyReference: handoff.idempotencyReference,
      },
    });
    return res.status(201).json({ ok: true, data: { proposal, handoff: { ...handoff, auditEventId: audit.auditEventId } } });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/website-update-plan', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const changeRequest = typeof req.body?.changeRequest === 'string' ? req.body.changeRequest : String(req.body?.prompt ?? '');
    const targets = listWebsiteTargets(tenantId);
    const targetId = typeof req.body?.targetId === 'string' ? req.body.targetId : '';
    const target = targets.find((candidate) => candidate.id === targetId) ?? matchWebsiteTarget(changeRequest, targets);
    if (!target) throw new Error('No registered website target matches this request. Add the store or ronininc.org in Settings first.');
    res.json({
      ok: true,
      data: buildWebsiteUpdatePlan({
        tenantId,
        target,
        changeRequest,
        services: Array.isArray(req.body?.services) ? req.body.services.map(String) : undefined,
      }),
    });
  } catch (error) {
    fail(res, error);
  }
});

commerceRuntimeRouter.get('/commerce/research/latest', (req, res) => {
  try {
    const tenantId = tenant(req, res);
    const storeId = typeof req.query?.storeId === 'string' && req.query.storeId.trim() ? req.query.storeId.trim() : undefined;
    const run = getLatestCommerceResearchRun(tenantId, storeId);
    if (!run) return res.status(404).json({ ok: false, data: { status: 'NO_COMMERCE_RESEARCH', message: 'No governed commerce research run has been recorded for this store.' } });
    return res.json({ ok: true, data: run });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/research/refresh', async (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const objective = typeof req.body?.objective === 'string' ? req.body.objective : String(req.body?.prompt ?? '');
    const run = await runCommerceMarketResearch({
      tenantId,
      userId: actor(res),
      storeId: typeof req.body?.storeId === 'string' ? req.body.storeId : undefined,
      objective,
      region: typeof req.body?.region === 'string' ? req.body.region : undefined,
      operatorApproved: req.body?.operatorConfirmed === true,
    }, {
      // Route research acquisition through the SAME governed grounding transport the
      // Decision engine grounds on. Only the discovery TARGET is corrected (bot-blocked
      // DuckDuckGo -> the working native-search endpoint); the governed acquisition's
      // publisher fetch, question-relevance gate, two-independent-source validation and
      // fail-closed behavior all stay inside runCommerceMarketResearch, unchanged. When
      // the lane genuinely reaches nothing, research still returns INSUFFICIENT_EVIDENCE
      // and never fabricates a product.
      acquire: (opts) => {
        let discoveryQuery = '';
        try { discoveryQuery = new URL(String(opts.url)).searchParams.get('q') ?? ''; } catch { /* fall through */ }
        return performGovernedInternetAcquisition({
          ...opts,
          url: governedResearchDiscoveryUrl(discoveryQuery || objective),
        });
      },
    });
    const saved = saveCommerceResearchRun(run, actor(res));
    return res.status(run.status === 'INSUFFICIENT_EVIDENCE' ? 422 : 201).json({
      ok: run.status !== 'INSUFFICIENT_EVIDENCE',
      data: { ...saved.run, auditEventId: saved.auditEventId },
    });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/translation/draft', async (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const draft = await createGovernedTranslationDraft({
      text: String(req.body?.text ?? ''),
      sourceLanguage: req.body?.sourceLanguage,
      targetLanguage: req.body?.targetLanguage,
      purpose: typeof req.body?.purpose === 'string' ? req.body.purpose : 'supplier contract review',
    });
    const audit = recordCommerceOperation({
      tenantId,
      actorId: actor(res),
      operationType: 'translation.draft',
      status: draft.status,
      id: draft.id,
      record: {
        sourceLanguage: draft.sourceLanguage,
        targetLanguage: draft.targetLanguage,
        sourceTextHash: draft.sourceTextHash,
        numericTokensPreserved: draft.numericTokensPreserved,
        bindingContractCreated: false,
        externalMessageSent: false,
      },
    });
    return res.status(draft.status === 'DRAFT_FOR_OPERATOR_REVIEW' ? 201 : 422).json({ ok: draft.status === 'DRAFT_FOR_OPERATOR_REVIEW', data: { ...draft, auditEventId: audit.auditEventId } });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/suppliers/qualify', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const order = req.body?.order && typeof req.body.order === 'object' ? req.body.order : {};
    const quotes = Array.isArray(req.body?.quotes) ? req.body.quotes : [];
    const qualification = qualifySupplierQuotes({ order, quotes, requirePaidOrder: false });
    const audit = recordCommerceOperation({
      tenantId,
      actorId: actor(res),
      operationType: 'supplier.qualification',
      status: qualification.status,
      record: {
        orderId: qualification.orderId,
        storeId: qualification.storeId,
        eligibleQuoteIds: qualification.eligibleQuotes.map((quote) => quote.quoteId),
        rejectedQuoteIds: qualification.rejectedQuotes.map((quote) => quote.quoteId),
        selectedQuoteId: null,
        purchaseExecuted: false,
      },
    });
    return res.json({ ok: true, data: { ...qualification, auditEventId: audit.auditEventId } });
  } catch (error) {
    return fail(res, error);
  }
});

commerceRuntimeRouter.post('/commerce/orders/purchase-proposal', (req, res) => {
  try {
    const tenantId = tenant(req, res, true);
    const proposal = buildJustInTimePurchaseProposal({
      order: req.body?.order && typeof req.body.order === 'object' ? req.body.order : {},
      quote: req.body?.quote && typeof req.body.quote === 'object' ? req.body.quote : {},
      operatorApprovedSupplier: req.body?.operatorApprovedSupplier === true,
      operatorApprovedPurchase: req.body?.operatorApprovedPurchase === true,
    });
    const audit = recordCommerceOperation({
      tenantId,
      actorId: actor(res),
      operationType: 'purchase.proposal',
      status: proposal.status,
      record: {
        orderId: proposal.orderId,
        storeId: proposal.storeId,
        quoteId: proposal.quoteId,
        marginBps: proposal.marginBps,
        externalPurchaseExecuted: false,
        reasons: proposal.reasons,
      },
    });
    return res.status(proposal.status === 'BLOCKED' ? 409 : 201).json({ ok: proposal.status !== 'BLOCKED', data: { ...proposal, auditEventId: audit.auditEventId } });
  } catch (error) {
    return fail(res, error);
  }
});
