// Live capability probes — the REAL network-backed replacements for the former
// github/stripe/google-workspace demo fixtures in the connector-capability
// readiness panel.
//
// Doctrine (identical to capability-readiness.ts):
//   - configuration is NOT readiness. `is*Configured` only reports whether a
//     credential is sealed in the governed vault; it NEVER asserts the credential
//     works. Only a live probe that reaches the provider can do that.
//   - every probe here makes a REAL HTTPS call to the provider using the sealed
//     credential. A 2xx is VERIFIED; a 401/403 is BLOCKED (auth/scope — the
//     honest opposite of ready); a network/timeout failure is ERROR. A fixture
//     could never produce any of these, which is exactly why the demo entries had
//     to go: they could only ever fake an all-clear.
//
// The `fetch` implementation and clock are injectable so the classifier is fully
// unit-testable with no network. Connector keys are sealed in the operator's
// dedicated credentials vault; keys sealed earlier in the governed secrets layer
// are still read from there.

import type { ProbeOutcome } from './capability-readiness.js';
import {
  listManagedSecretMetadata,
  readManagedSecret,
} from '../runtime/control-plane/secrets-layer.js';
import {
  getGoogleWorkspaceVaultStatus,
  readGoogleWorkspaceAccessToken,
  GOOGLE_SERVICE_REQUIRED_SCOPES,
} from '../runtime/google-workspace-readonly-auth.js';
import { resolveCloverEnvironment, isCloverEnvironmentError } from './clover-environment.js';
import {
  getCredentialForInjection,
  listCredentialMetadata,
  storeCredential,
  type VaultCredentialMetadata,
} from '../storage/credentials-vault.js';
import {
  RONIN_CRM_DEFAULT_SERVER_URL,
  RONIN_CRM_VAULT_SERVICE,
  noteRoninCrmConnectionChanged,
  policedCaller,
  resolveRoninCrmConfig,
  roninCrmOwnerTenant,
  type McpToolCaller,
} from '../runtime/ronin-crm-mcp.js';
import type { McpServerConfig } from '../runtime/generic-mcp-connector.js';

export type FetchImpl = typeof fetch;

export interface ProbeDeps {
  fetchImpl?: FetchImpl;
  now?: () => number;
  googleAccessToken?: typeof readGoogleWorkspaceAccessToken;
}

// --- credential scopes (aligned with the OAuth runtime's credentialScope) ----
export const githubCredentialScope = (tenantId: string): string => `connector/${tenantId}/github`;
export const stripeCredentialScope = (tenantId: string): string => `connector/${tenantId}/stripe`;
export const cloverCredentialScope = (tenantId: string): string => `connector/${tenantId}/clover`;

const CREDENTIAL_SECRET_TYPE = 'credential';

/**
 * True only when an un-revoked `credential` secret is sealed for the scope. A
 * vault read that fails (e.g. storage not yet initialized) fails CLOSED to
 * "not configured" — the panel must never crash, and must never imply a
 * connector is configured when the vault can't confirm it.
 */
function hasActiveCredential(scope: string): boolean {
  try {
    return listManagedSecretMetadata(scope).some(
      (record) => record.scope === scope && record.secretType === CREDENTIAL_SECRET_TYPE && !record.revokedAt,
    );
  } catch {
    return false;
  }
}

// --- the operator's credential vault (where connector keys now live) --------
// Connector API keys are sealed in the DEDICATED credentials vault (its own AES
// key, isolated SQLite — see storage/credentials-vault.ts), one row per
// (provider, tenant). Keys sealed before the move stay readable from the legacy
// secrets-layer scope, so nothing already connected goes dark; every new seal
// lands in the vault.

export type VaultConnectorProvider = 'github' | 'stripe' | 'clover' | typeof RONIN_CRM_VAULT_SERVICE | `crm-mcp:${string}` | 'ronin-approver-mcp' | 'ronin-seeker-mcp' | 'ronin-local-capital';
const VAULT_API_KEY_USERNAME = 'api-key';

function vaultConnectorCredential(provider: VaultConnectorProvider, tenantId: string): VaultCredentialMetadata | null {
  try {
    return listCredentialMetadata(provider).find((meta) => meta.account === tenantId && !meta.revokedAt) ?? null;
  } catch {
    return null;
  }
}

/** The last four characters — the only part of a key ever displayed or spoken. */
export function keyFingerprintLast4(secret: string): string {
  return secret.trim().slice(-4);
}

/**
 * Seal a connector secret into the credentials vault. Returns METADATA only.
 * The fingerprint (last 4 + when) is the one piece of the key metadata may hold.
 */
export function sealConnectorSecretInVault(params: {
  provider: VaultConnectorProvider;
  tenantId: string;
  secret: string;
  displayName: string;
  metadata?: Record<string, unknown>;
  /** The key the operator sees the last 4 of, when the sealed secret wraps it (a JSON config). Default: the secret. */
  fingerprintOf?: string;
}): VaultCredentialMetadata {
  const secret = params.secret.trim();
  const metadata = {
    ...(params.metadata ?? {}),
    tenantId: params.tenantId,
    connector: params.provider,
    purpose: 'connector-transport',
    fingerprint: { last4: keyFingerprintLast4(params.fingerprintOf ?? secret), sealedAt: new Date().toISOString() },
  };
  const fingerprintSource = params.fingerprintOf?.trim();
  if (JSON.stringify(metadata).includes(secret) || (fingerprintSource && JSON.stringify(metadata).includes(fingerprintSource))) {
    throw new Error('FAIL_CLOSED: connector metadata must not contain secret material.');
  }
  return storeCredential({
    service: params.provider,
    account: params.tenantId,
    displayName: params.displayName,
    username: VAULT_API_KEY_USERNAME,
    secret,
    secretKind: 'api_key',
    metadata,
  });
}

/** Fingerprint of the sealed key for (provider, tenant), or null. Never the key. */
export function connectorKeyFingerprint(provider: VaultConnectorProvider, tenantId: string): { last4: string; sealedAt: string } | null {
  const fp = vaultConnectorCredential(provider, tenantId)?.metadata?.fingerprint as { last4?: unknown; sealedAt?: unknown } | undefined;
  return fp && typeof fp.last4 === 'string' && typeof fp.sealedAt === 'string' ? { last4: fp.last4, sealedAt: fp.sealedAt } : null;
}

/**
 * Release a connector secret to a probe/transport, vault first, legacy scope
 * second. The value goes straight into an Authorization header — it is never
 * returned in a response, logged, or placed in a turn. `access` names the
 * caller in the vault/secrets audit trail.
 */
export function readConnectorSecret(
  provider: VaultConnectorProvider,
  tenantId: string,
  legacyScope: string,
  access: { actorId: string; purpose: string } = { actorId: 'capability-readiness-probe', purpose: 'connector-live-probe' },
): string {
  if (vaultConnectorCredential(provider, tenantId)) {
    return getCredentialForInjection({ service: provider, account: tenantId, actorId: access.actorId, purpose: access.purpose }).secret;
  }
  return readManagedSecret({ scope: legacyScope, secretType: CREDENTIAL_SECRET_TYPE, actorId: access.actorId }).clearText;
}

/** Strip any occurrence of the secret from provider/transport error text. */
function redactSecret(text: string, secret: string): string {
  const value = secret.trim();
  return value ? text.split(value).join('[redacted]') : text;
}

function redactOptional(text: string | null, secret: string): string | null {
  return text === null ? null : redactSecret(text, secret);
}

export function isGithubConfigured(tenantId: string): boolean {
  return !!vaultConnectorCredential('github', tenantId) || hasActiveCredential(githubCredentialScope(tenantId));
}

export function isStripeConfigured(tenantId: string): boolean {
  return !!vaultConnectorCredential('stripe', tenantId) || hasActiveCredential(stripeCredentialScope(tenantId));
}

export function isGoogleWorkspaceConfigured(tenantId: string): boolean {
  return isGoogleServiceConfigured(tenantId, 'gmail');
}

export function isGoogleServiceConfigured(tenantId: string, serviceId: 'gmail' | 'google_drive' | 'google_calendar'): boolean {
  try {
    return getGoogleWorkspaceVaultStatus(tenantId, GOOGLE_SERVICE_REQUIRED_SCOPES[serviceId]).configured;
  } catch {
    return false;
  }
}

export function isCloverConfigured(tenantId: string): boolean {
  return !!vaultConnectorCredential('clover', tenantId) || hasActiveCredential(cloverCredentialScope(tenantId));
}

// --- credential validation + sealing (paste-error guards) --------------------
// Bounded, whitespace-free, provider-prefixed. We reject obviously-wrong input
// early so the operator gets "that isn't a GitHub token" instead of a 401 later.

export interface CredentialShape {
  ok: boolean;
  reason?: string;
}

export function validateGithubToken(token: string): CredentialShape {
  const value = token.trim();
  if (!value) return { ok: false, reason: 'A GitHub token is required.' };
  if (/\s/.test(value)) return { ok: false, reason: 'The token must not contain whitespace.' };
  if (value.length < 20 || value.length > 255) return { ok: false, reason: 'The token length looks wrong (expected 20–255 characters).' };
  if (!/^(ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]+$/.test(value)) {
    return { ok: false, reason: 'That does not look like a GitHub token (expected a ghp_… or github_pat_… value).' };
  }
  return { ok: true };
}

export function validateStripeKey(key: string): CredentialShape {
  const value = key.trim();
  if (!value) return { ok: false, reason: 'A Stripe secret key is required.' };
  if (/\s/.test(value)) return { ok: false, reason: 'The key must not contain whitespace.' };
  if (value.length < 20 || value.length > 255) return { ok: false, reason: 'The key length looks wrong (expected 20–255 characters).' };
  // Accept secret (sk_) and restricted (rk_) keys, live or test. Reject publishable (pk_) keys.
  if (/^pk_/.test(value)) return { ok: false, reason: 'That is a publishable key (pk_…). A secret key (sk_… or rk_…) is required.' };
  if (!/^(sk|rk)_(live|test)_[A-Za-z0-9]+$/.test(value)) {
    return { ok: false, reason: 'That does not look like a Stripe secret key (expected sk_live_… / sk_test_… or rk_…).' };
  }
  return { ok: true };
}

export function storeGithubCredential(params: { tenantId: string; token: string; actorId: string }): VaultCredentialMetadata {
  const shape = validateGithubToken(params.token);
  if (!shape.ok) throw new Error(shape.reason ?? 'INVALID_GITHUB_TOKEN');
  return sealConnectorSecretInVault({ provider: 'github', tenantId: params.tenantId, secret: params.token, displayName: 'GitHub', metadata: { sealedBy: params.actorId } });
}

export function storeStripeCredential(params: { tenantId: string; apiKey: string; actorId: string }): VaultCredentialMetadata {
  const shape = validateStripeKey(params.apiKey);
  if (!shape.ok) throw new Error(shape.reason ?? 'INVALID_STRIPE_KEY');
  const mode = /_live_/.test(params.apiKey) ? 'live' : 'test';
  return sealConnectorSecretInVault({ provider: 'stripe', tenantId: params.tenantId, secret: params.apiKey, displayName: 'Stripe', metadata: { sealedBy: params.actorId, mode } });
}

// Clover needs THREE fields, not one: an API token (secret), a merchant id, and
// the environment (sandbox/production). They are sealed together as one JSON
// credential. The environment is validated through the same fail-closed resolver
// every other Clover call uses, so a sandbox token can never reach production.
export interface CloverCredential {
  apiToken: string;
  merchantId: string;
  environment: string;
}

export function validateCloverCredential(input: Partial<CloverCredential>): CredentialShape {
  const apiToken = String(input.apiToken ?? '').trim();
  const merchantId = String(input.merchantId ?? '').trim();
  const environment = String(input.environment ?? '').trim();
  if (!apiToken) return { ok: false, reason: 'A Clover API token is required.' };
  if (/\s/.test(apiToken) || apiToken.length < 10 || apiToken.length > 255) return { ok: false, reason: 'The Clover API token looks wrong (10–255 characters, no whitespace).' };
  if (!merchantId) return { ok: false, reason: 'A Clover merchant ID is required.' };
  if (!/^[A-Za-z0-9]{4,64}$/.test(merchantId)) return { ok: false, reason: 'The Clover merchant ID looks wrong (4–64 letters/digits).' };
  const resolved = resolveCloverEnvironment({ environment });
  if (isCloverEnvironmentError(resolved)) return { ok: false, reason: resolved.error };
  return { ok: true };
}

export function storeCloverCredential(params: { tenantId: string; apiToken: string; merchantId: string; environment: string; actorId: string }): void {
  const shape = validateCloverCredential(params);
  if (!shape.ok) throw new Error(shape.reason ?? 'INVALID_CLOVER_CREDENTIAL');
  const credential: CloverCredential = {
    apiToken: params.apiToken.trim(),
    merchantId: params.merchantId.trim(),
    environment: params.environment.trim(),
  };
  // Only non-secret fields go in metadata; the token stays inside the sealed secret.
  sealConnectorSecretInVault({
    provider: 'clover',
    tenantId: params.tenantId,
    secret: JSON.stringify(credential),
    displayName: 'Clover',
    metadata: { sealedBy: params.actorId, merchantId: credential.merchantId, environment: credential.environment },
  });
}

// --- Ronin CRM (the operator's own CRM over its MCP) ----------------------------
// The CRM admin (Connections → Solomon & Kingmaker → "Issue Solomon token") mints a
// bearer `ronin_solomon_` + 64 hex (worker/opportunity-markets.ts issueMcpToken). The same slot also takes the
// CRM's Kingmaker master key, `ronin_admin_` + 64 hex (ronininc-crm #190, role kingmaker-admin): one key for
// everything. With the master key here, the seat slots below are optional (runtime/ronin-seats.ts falls back to it). The
// API-key handoff seals it here as the JSON config the MCP client reads
// ({"serverUrl", "headers": {"Authorization": "Bearer …"}}) under service
// "ronin-crm-mcp", one row per tenant. The owner never edits .env; RONIN_CRM_MCP_TOKEN
// stays only as a headless/dev override.
//
// Each Kingmaker seat token has its OWN vault slot (runtime/ronin-seats.ts): ronin_seeker_ (Seeker, /mcp/seeker),
// ronin_approver_ (the delegated approver) and ronin_local_ (Kingmaker local). None of them is accepted here, and
// a Kingmaker oversight (ronin_king_), Muse or connector token is refused: it is not scoped for this MCP.

const RONIN_CRM_TOKEN_SHAPE = /^ronin_(?:solomon|admin)_[0-9a-f]{64}$/i;
/** The CRM's Kingmaker master key (ronininc-crm #190): opens every CRM MCP as the owner. */
export const RONIN_CRM_MASTER_TOKEN_SHAPE = /^ronin_admin_[0-9a-f]{64}$/i;
export type RoninCrmTokenKind = 'master' | 'solomon';
export function roninCrmTokenKind(token: string): RoninCrmTokenKind {
  return RONIN_CRM_MASTER_TOKEN_SHAPE.test(String(token ?? '').trim()) ? 'master' : 'solomon';
}

export function validateRoninCrmToken(token: string): CredentialShape {
  const value = token.trim();
  if (!value) return { ok: false, reason: 'A CRM key is required (the Kingmaker master key or a Solomon token).' };
  if (/\s/.test(value)) return { ok: false, reason: 'The token must not contain whitespace.' };
  if (/^ronin_(?:king|muse|mcp)_/.test(value)) return { ok: false, reason: 'That is a Kingmaker oversight, Muse or connector token. On Connections issue the Kingmaker master key (or press "Issue Solomon token") and copy that one.' };
  const seat = /^ronin_(seeker|approver|local)_/.exec(value)?.[1];
  if (seat) return { ok: false, reason: `That is a ${seat === 'seeker' ? 'Seeker' : seat === 'approver' ? 'Kingmaker approver' : 'Kingmaker local'} token; it has its own slot (type :key ronin-${seat}). This slot takes the Kingmaker master key (or a Solomon token).` };
  if (!RONIN_CRM_TOKEN_SHAPE.test(value)) {
    return { ok: false, reason: 'That does not look like a CRM key (expected ronin_admin_ or ronin_solomon_ followed by 64 hex characters).' };
  }
  return { ok: true };
}

// The vault lookup itself (metadata presence, the audited cached release, the startup wiring) lives in ONE place,
// runtime/ronin-crm-vault-reader.ts; re-exported here so the key-handoff/probe callers keep their imports.
import { isRoninCrmVaultConfigured, readRoninCrmVaultSecret, wireRoninCrmVaultReader } from '../runtime/ronin-crm-vault-reader.js';
export { isRoninCrmVaultConfigured, readRoninCrmVaultSecret, wireRoninCrmVaultReader };

/** Configured for this tenant: the owner tenant with a sealed token (or the dev env override). */
export function isRoninCrmConfiguredFor(tenantId: string, env: NodeJS.ProcessEnv = process.env): boolean {
  if (tenantId !== roninCrmOwnerTenant(env)) return false;
  return !!(env.RONIN_CRM_MCP_TOKEN ?? '').trim() || isRoninCrmVaultConfigured(tenantId);
}

/** The exact JSON the MCP client parses (parseMcpServerConfig). */
export function roninCrmVaultSecret(token: string): string {
  return JSON.stringify({ serverUrl: RONIN_CRM_DEFAULT_SERVER_URL, headers: { Authorization: `Bearer ${token.trim()}` } });
}

export function storeRoninCrmCredential(params: { tenantId: string; token: string; actorId: string }): VaultCredentialMetadata {
  const shape = validateRoninCrmToken(params.token);
  if (!shape.ok) throw new Error(shape.reason ?? 'INVALID_RONIN_CRM_TOKEN');
  // Only the owner tenant's turns ever reach the CRM, so only the owner tenant may key it.
  if (params.tenantId !== roninCrmOwnerTenant()) throw new Error('RONIN_CRM_OWNER_TENANT_ONLY');
  const meta = sealConnectorSecretInVault({
    provider: RONIN_CRM_VAULT_SERVICE,
    tenantId: params.tenantId,
    secret: roninCrmVaultSecret(params.token),
    displayName: 'Ronin CRM',
    fingerprintOf: params.token,
    // tokenKind (never the token) lets the seats know, from metadata alone, that this key also covers them.
    metadata: { sealedBy: params.actorId, serverUrl: RONIN_CRM_DEFAULT_SERVER_URL, tokenKind: roninCrmTokenKind(params.token) },
  });
  // The next turn builds its CRM client from this token and re-warms the contact names from it.
  noteRoninCrmConnectionChanged();
  return meta;
}

// --- HTTP outcome classification ---------------------------------------------
// One place decides how an HTTP status maps to a probe verdict, so github, stripe
// and google stay consistent: 2xx→ok, 401→auth blocked, 403→scope blocked,
// 429/5xx→degraded-or-error, everything else→error.

function classifyHttpStatus(status: number, providerError: string | null): ProbeOutcome {
  if (status >= 200 && status < 300) {
    return { verdict: 'ok', latencyMs: 0, dimension: 'transport' };
  }
  if (status === 401) {
    return { verdict: 'blocked', latencyMs: 0, dimension: 'auth', error: providerError ?? 'authentication rejected (401)' };
  }
  if (status === 403) {
    return { verdict: 'blocked', latencyMs: 0, dimension: 'scope', error: providerError ?? 'insufficient scope / forbidden (403)' };
  }
  if (status === 429) {
    return { verdict: 'degraded', latencyMs: 0, dimension: 'transport', error: providerError ?? 'rate limited (429)' };
  }
  return { verdict: 'error', latencyMs: 0, dimension: 'transport', error: providerError ?? `unexpected HTTP ${status}` };
}

async function readProviderError(response: Response): Promise<string | null> {
  try {
    const text = await response.text();
    if (!text) return null;
    // Surface the provider's own message when it is JSON, else a bounded snippet.
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      const message =
        (json.message as string | undefined) ??
        ((json.error as Record<string, unknown> | undefined)?.message as string | undefined) ??
        (typeof json.error === 'string' ? json.error : undefined);
      if (message) return String(message).slice(0, 200);
    } catch {
      /* not JSON */
    }
    return text.slice(0, 200);
  } catch {
    return null;
  }
}

async function checkedProviderBody(response: Response, accepts: (body: Record<string, unknown>) => boolean): Promise<boolean> {
  try {
    const text = await response.text();
    if (text.length > 100_000) return false;
    const body = JSON.parse(text);
    return body !== null && typeof body === 'object' && !Array.isArray(body) && accepts(body);
  } catch { return false; }
}
const invalidBody = (latencyMs: number): ProbeOutcome => ({
  verdict: 'error', latencyMs, dimension: 'transport', error: 'PROVIDER_RESPONSE_INVALID: HTTP success did not contain the expected provider data.',
});

// --- the probes --------------------------------------------------------------

/** Real GitHub read probe: GET https://api.github.com/user with the sealed token. */
export async function probeGithubRead(tenantId: string, deps: ProbeDeps = {}): Promise<ProbeOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const started = now();
  let token: string;
  try {
    token = readConnectorSecret('github', tenantId, githubCredentialScope(tenantId));
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'auth', error: error instanceof Error ? error.message : 'GITHUB_CREDENTIAL_UNREADABLE' };
  }
  try {
    const response = await fetchImpl('https://api.github.com/user', {
      method: 'GET',
      redirect: 'error', signal: AbortSignal.timeout(7_000),
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Solomon-Connector-Readiness',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    const latencyMs = now() - started;
    if (response.status >= 200 && response.status < 300) {
      if (!await checkedProviderBody(response, b => Number.isInteger(b.id) && Number(b.id) > 0 && typeof b.login === 'string' && b.login.length > 0)) return invalidBody(now() - started);
      return { verdict: 'ok', latencyMs: now() - started, dimension: 'transport', scopesVerified: ['github.user.read'] };
    }
    return { ...classifyHttpStatus(response.status, redactOptional(await readProviderError(response), token)), latencyMs };
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'transport', error: redactSecret(error instanceof Error ? error.message : 'GITHUB_PROBE_FAILED', token) };
  }
}

/** Real Stripe read probe: GET https://api.stripe.com/v1/account with the sealed key. */
export async function probeStripeRead(tenantId: string, deps: ProbeDeps = {}): Promise<ProbeOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const started = now();
  let key: string;
  try {
    key = readConnectorSecret('stripe', tenantId, stripeCredentialScope(tenantId));
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'auth', error: error instanceof Error ? error.message : 'STRIPE_CREDENTIAL_UNREADABLE' };
  }
  try {
    const response = await fetchImpl('https://api.stripe.com/v1/account', {
      method: 'GET',
      redirect: 'error', signal: AbortSignal.timeout(7_000),
      headers: {
        Authorization: `Bearer ${key}`,
        'Stripe-Version': '2024-06-20',
        'User-Agent': 'Solomon-Connector-Readiness',
      },
    });
    const latencyMs = now() - started;
    if (response.status >= 200 && response.status < 300) {
      if (!await checkedProviderBody(response, b => typeof b.id === 'string' && b.id.startsWith('acct_'))) return invalidBody(now() - started);
      return { verdict: 'ok', latencyMs, dimension: 'transport', scopesVerified: ['account.read'] };
    }
    return { ...classifyHttpStatus(response.status, redactOptional(await readProviderError(response), key)), latencyMs };
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'transport', error: redactSecret(error instanceof Error ? error.message : 'STRIPE_PROBE_FAILED', key) };
  }
}

/**
 * Stripe write probe. Transport/auth is proven by the same account read; the
 * WRITE PATH is only proven when a governed dry-run is explicitly requested.
 * Until then the capability stays WRITE_GATED_UNPROVEN even when reachable —
 * Solomon never executes a real Stripe write to "prove" readiness.
 */
export async function probeStripeWrite(tenantId: string, governedDryRun: boolean, deps: ProbeDeps = {}): Promise<ProbeOutcome> {
  const read = await probeStripeRead(tenantId, deps);
  if (read.verdict !== 'ok') return read;
  // A safe governed dry-run for Stripe is not yet implemented (creating and
  // reversing a live object is unsafe on a real account), so writeProven stays
  // false. Auth is proven; the write path is honestly not.
  return { verdict: 'ok', latencyMs: read.latencyMs, dimension: 'transport', writeProven: false, scopesVerified: governedDryRun ? ['account.read', 'write.dryrun.unsupported'] : ['account.read'] };
}

/**
 * Real Clover menu read probe: GET {base}/v3/merchants/{merchantId}/items?limit=1
 * with the sealed API token. The base host is resolved fail-closed from the
 * sealed environment (sandbox vs production), so this can never send merchant
 * traffic to an arbitrary or wrong-environment host.
 */
export async function probeCloverMenuRead(tenantId: string, deps: ProbeDeps = {}): Promise<ProbeOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const started = now();
  let credential: CloverCredential;
  try {
    const raw = readConnectorSecret('clover', tenantId, cloverCredentialScope(tenantId));
    credential = JSON.parse(raw) as CloverCredential;
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'auth', error: error instanceof Error ? error.message : 'CLOVER_CREDENTIAL_UNREADABLE' };
  }
  const resolved = resolveCloverEnvironment({ environment: credential.environment });
  if (isCloverEnvironmentError(resolved)) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'auth', error: resolved.error };
  }
  try {
    const response = await fetchImpl(`${resolved.base}/merchants/${encodeURIComponent(credential.merchantId)}/items?limit=1`, {
      method: 'GET',
      redirect: 'error', signal: AbortSignal.timeout(7_000),
      headers: { Authorization: `Bearer ${credential.apiToken}`, Accept: 'application/json', 'User-Agent': 'Solomon-Connector-Readiness' },
    });
    const latencyMs = now() - started;
    if (response.status >= 200 && response.status < 300) {
      if (!await checkedProviderBody(response, b => Array.isArray(b.elements))) return invalidBody(now() - started);
      return { verdict: 'ok', latencyMs, dimension: 'transport', scopesVerified: [`clover.${resolved.environment}.items.read`] };
    }
    return { ...classifyHttpStatus(response.status, redactOptional(await readProviderError(response), credential.apiToken)), latencyMs };
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'transport', error: redactSecret(error instanceof Error ? error.message : 'CLOVER_PROBE_FAILED', credential.apiToken) };
  }
}

export interface RoninCrmProbeDeps {
  now?: () => number;
  env?: NodeJS.ProcessEnv;
  /** Injectable MCP caller (tests); defaults to the 'crm'-channel-policed client. */
  caller?: (config: McpServerConfig) => McpToolCaller;
}

/** The CRM's situation_report as its MCP returns it: structuredContent, or JSON in the first text block. */
function situationReportShape(result: unknown): boolean {
  const r = result as { structuredContent?: unknown; content?: Array<{ type?: string; text?: string }> } | null;
  let body: unknown = r?.structuredContent;
  if (body === undefined) {
    const text = r?.content?.find((c) => c?.type === 'text' && typeof c.text === 'string')?.text;
    try { body = text === undefined ? undefined : JSON.parse(text); } catch { body = undefined; }
  }
  return !!body && typeof body === 'object' && Array.isArray((body as { contacts_by_status?: unknown }).contacts_by_status);
}

/**
 * Real Ronin CRM read probe: one MCP `situation_report` (aggregate counts only — no
 * contact data) against ronininc.org/mcp/solomon with the sealed token. 401 → BLOCKED(auth),
 * 403 or a CRM-side denial → BLOCKED(scope), anything else that fails → ERROR.
 */
export async function probeRoninCrmRead(tenantId: string, deps: RoninCrmProbeDeps = {}): Promise<ProbeOutcome> {
  const now = deps.now ?? Date.now;
  const env = deps.env ?? process.env;
  const started = now();
  if (tenantId !== roninCrmOwnerTenant(env)) return { verdict: 'blocked', latencyMs: 0, dimension: 'auth', error: 'RONIN_CRM_OWNER_TENANT_ONLY' };
  const config = resolveRoninCrmConfig(env, () => readRoninCrmVaultSecret(tenantId, 'connector-live-probe'));
  if (!config) return { verdict: 'error', latencyMs: now() - started, dimension: 'auth', error: 'RONIN_CRM_CREDENTIAL_UNREADABLE' };
  const bearer = String(config.headers?.Authorization ?? '').replace(/^Bearer\s+/i, '');
  try {
    const called = await (deps.caller ?? ((c: McpServerConfig) => policedCaller(c, env)))(config).callTool('situation_report', {});
    const latencyMs = now() - started;
    if (!called.ok) {
      const status = /^MCP_HTTP_(\d{3})$/.exec(called.error ?? '')?.[1];
      if (status) return { ...classifyHttpStatus(Number(status), null), latencyMs };
      return { verdict: 'error', latencyMs, dimension: 'transport', error: redactSecret(called.error ?? 'RONIN_CRM_PROBE_FAILED', bearer) };
    }
    if (called.isError) return { verdict: 'blocked', latencyMs, dimension: 'scope', error: 'The CRM refused the read (the token lacks crm:read).' };
    if (!situationReportShape(called.result)) return invalidBody(latencyMs);
    return { verdict: 'ok', latencyMs, dimension: 'transport', scopesVerified: ['crm:read'] };
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'transport', error: redactSecret(error instanceof Error ? error.message : 'RONIN_CRM_PROBE_FAILED', bearer) };
  }
}

/**
 * Real Google Workspace read probe. Reads a live (auto-refreshing) OAuth access
 * token from the vault, then calls the Gmail profile endpoint. A missing/expired
 * grant surfaces honestly as an error; a 401/403 is auth/scope blocked.
 */
export async function probeGoogleWorkspaceRead(tenantId: string, deps: ProbeDeps = {}): Promise<ProbeOutcome> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const now = deps.now ?? Date.now;
  const started = now();
  let token: string;
  try {
    token = await (deps.googleAccessToken ?? readGoogleWorkspaceAccessToken)({ tenantId, serviceId: 'gmail', actorId: 'capability-readiness-probe' });
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'auth', error: error instanceof Error ? error.message : 'GOOGLE_TOKEN_UNAVAILABLE' };
  }
  try {
    const response = await fetchImpl('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
      method: 'GET',
      redirect: 'error', signal: AbortSignal.timeout(7_000),
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': 'Solomon-Connector-Readiness' },
    });
    const latencyMs = now() - started;
    if (response.status >= 200 && response.status < 300) {
      if (!await checkedProviderBody(response, b => typeof b.emailAddress === 'string' && b.emailAddress.includes('@') && typeof b.historyId === 'string')) return invalidBody(now() - started);
      return { verdict: 'ok', latencyMs: now() - started, dimension: 'transport', scopesVerified: ['gmail.profile.read'] };
    }
    return { ...classifyHttpStatus(response.status, await readProviderError(response)), latencyMs };
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'transport', error: error instanceof Error ? error.message : 'GOOGLE_PROBE_FAILED' };
  }
}

/** Separate live proofs: a successful Gmail request says nothing about Drive or Calendar access. */
export async function probeGoogleServiceRead(tenantId: string, serviceId: 'google_drive' | 'google_calendar', deps: ProbeDeps = {}): Promise<ProbeOutcome> {
  const now = deps.now ?? Date.now;
  const started = now();
  let token: string;
  try {
    token = await (deps.googleAccessToken ?? readGoogleWorkspaceAccessToken)({ tenantId, serviceId, actorId: 'capability-readiness-probe' });
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'auth', error: error instanceof Error ? error.message : 'GOOGLE_TOKEN_UNAVAILABLE' };
  }
  const drive = serviceId === 'google_drive';
  const url = drive
    ? 'https://www.googleapis.com/drive/v3/files?pageSize=1&fields=files(id,name,mimeType)'
    : `https://www.googleapis.com/calendar/v3/calendars/primary/events?maxResults=1&singleEvents=true&timeMin=${encodeURIComponent(new Date().toISOString())}&fields=items(id,status,start,end)`;
  try {
    const response = await (deps.fetchImpl ?? fetch)(url, {
      method: 'GET', redirect: 'error', signal: AbortSignal.timeout(7_000),
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', 'User-Agent': 'Solomon-Connector-Readiness' },
    });
    if (response.status < 200 || response.status >= 300) return { ...classifyHttpStatus(response.status, await readProviderError(response)), latencyMs: now() - started };
    if (!await checkedProviderBody(response, body => Array.isArray(body[drive ? 'files' : 'items']))) return invalidBody(now() - started);
    return { verdict: 'ok', latencyMs: now() - started, dimension: 'transport', scopesVerified: [drive ? 'drive.files.list' : 'calendar.events.list'] };
  } catch (error) {
    return { verdict: 'error', latencyMs: now() - started, dimension: 'transport', error: error instanceof Error ? error.message : 'GOOGLE_PROBE_FAILED' };
  }
}
