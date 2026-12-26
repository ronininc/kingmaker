// Tenant-agnostic CRM connector. Kingmaker talks to whichever client CRM this
// install is configured for. Ronin Inc's own CRM stays the default when no
// client CRM is set. Tokens come from the Keychain or a named environment
// secret; they are never written into connectors.json, never logged, and never
// hardcoded.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const RONIN_CRM_ORIGIN = 'https://www.ronininc.org';
export const RONIN_CRM_TENANT = 'ronininc';
export const CRM_CONNECTOR_SCHEMA = 'kingmaker.crm-connector/1';
export const CRM_KEYCHAIN = Object.freeze({
  service: 'com.ronininc.kingmaker.crm',
  account: 'client-crm',
});

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);
const ENV_NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export const crmConnectorPath = (state) => join(state, 'crm-connector.json');

function clip(value, n) {
  return String(value ?? '').trim().slice(0, n);
}

/** Parse a CRM base URL into a strict origin. HTTPS only, except loopback HTTP for a local CRM. */
export function parseCrmOrigin(baseUrl) {
  let url;
  try { url = new URL(String(baseUrl ?? '')); } catch { return null; }
  if (url.username || url.password || url.search || url.hash) return null;
  const host = url.hostname.toLowerCase();
  const loopback = LOOPBACK.has(host);
  if (url.protocol === 'https:') return url.origin;
  if (url.protocol === 'http:' && loopback) return url.origin;
  return null;
}

function allowedOriginOf(config) {
  const explicit = parseCrmOrigin(config?.origin || config?.allowedOrigin || '');
  const fromBase = parseCrmOrigin(config?.baseUrl || '');
  if (explicit && fromBase && explicit !== fromBase) return null;
  return explicit || fromBase;
}

function readStateConfig(state, read = readFileSync) {
  if (!state) return null;
  try {
    const raw = JSON.parse(read(crmConnectorPath(state), 'utf8'));
    return raw && typeof raw === 'object' ? raw : null;
  } catch {
    return null;
  }
}

function tokenRefFrom(raw, env) {
  const envName = clip(raw?.tokenRef?.env || raw?.tokenEnv || env.KINGMAKER_CRM_TOKEN_ENV, 64);
  if (envName && ENV_NAME.test(envName)) return { env: envName };
  const account = clip(raw?.tokenRef?.keychain?.account || raw?.keychainAccount || env.KINGMAKER_CRM_KEYCHAIN_ACCOUNT || CRM_KEYCHAIN.account, 80);
  const service = clip(raw?.tokenRef?.keychain?.service || CRM_KEYCHAIN.service, 120);
  return { keychain: { service: service || CRM_KEYCHAIN.service, account: account || CRM_KEYCHAIN.account } };
}

/**
 * Resolve the CRM this install uses. No client CRM configured → Ronin Inc.
 * A client CRM needs an explicit baseUrl whose origin matches the allowlisted
 * origin. Anything else is refused (no open SSRF).
 */
export function resolveCrmConnector({ env = process.env, state = null, read = readFileSync } = {}) {
  const file = readStateConfig(state, read);
  const envBase = clip(env.KINGMAKER_CRM_BASE_URL, 500);
  const envOrigin = clip(env.KINGMAKER_CRM_ORIGIN, 500);
  const envTenant = clip(env.KINGMAKER_CRM_TENANT_ID, 80);
  const configured = Boolean(envBase || file?.baseUrl);
  if (!configured) {
    return Object.freeze({
      schema: CRM_CONNECTOR_SCHEMA,
      source: 'default',
      label: 'Ronin Inc CRM',
      baseUrl: RONIN_CRM_ORIGIN,
      origin: RONIN_CRM_ORIGIN,
      tenantId: RONIN_CRM_TENANT,
      tokenRef: tokenRefFrom(file, env),
      mcpUrl: `${RONIN_CRM_ORIGIN}/mcp/solomon`,
    });
  }
  const baseUrl = envBase || clip(file?.baseUrl, 500);
  const origin = allowedOriginOf({
    baseUrl,
    origin: envOrigin || file?.origin || file?.allowedOrigin || baseUrl,
  });
  const parsed = parseCrmOrigin(baseUrl);
  if (!origin || !parsed || parsed !== origin) {
    const err = new Error('CRM_CONNECTOR_ORIGIN');
    err.code = 'CRM_CONNECTOR_ORIGIN';
    throw err;
  }
  const tenantId = envTenant || clip(file?.tenantId, 80) || 'client';
  const label = clip(file?.label, 80) || 'Client CRM';
  return Object.freeze({
    schema: CRM_CONNECTOR_SCHEMA,
    source: envBase ? 'env' : 'state',
    label,
    baseUrl: origin,
    origin,
    tenantId,
    tokenRef: tokenRefFrom(file, env),
    mcpUrl: `${origin}/mcp/solomon`,
  });
}

/** True when `url` is on the configured (or default Ronin Inc) CRM origin. */
export function isAllowedCrmUrl(url, connector = resolveCrmConnector()) {
  try {
    const parsed = new URL(String(url));
    if (parsed.username || parsed.password) return false;
    return parsed.origin === connector.origin;
  } catch {
    return false;
  }
}

/** Require `baseUrl` to be exactly the allowlisted origin. Throws CRM_CONNECTOR_ORIGIN otherwise. */
export function assertAllowedCrmOrigin(baseUrl, { allowedOrigin, env = process.env, state = null } = {}) {
  const origin = parseCrmOrigin(baseUrl);
  const allowed = parseCrmOrigin(allowedOrigin) || resolveCrmConnector({ env, state }).origin;
  if (!origin || origin !== allowed || String(baseUrl).replace(/\/$/, '') !== origin) {
    const err = new Error('CRM_CONNECTOR_ORIGIN');
    err.code = 'CRM_CONNECTOR_ORIGIN';
    throw err;
  }
  return origin;
}

/** Official Keychain / secret-tool read. No shell. Missing items return empty. */
export function readCrmKeychainSecret({
  platform = process.platform,
  exec = spawnSync,
  env = process.env,
  service = CRM_KEYCHAIN.service,
  account = CRM_KEYCHAIN.account,
} = {}) {
  if (typeof exec !== 'function') return { status: -1, stdout: '' };
  let bin, args, childEnv = {};
  if (platform === 'darwin') {
    bin = '/usr/bin/security';
    args = ['find-generic-password', '-s', service, '-a', account, '-w'];
  } else if (platform === 'linux') {
    bin = '/usr/bin/secret-tool';
    args = ['lookup', 'service', service, 'account', account];
    childEnv = {
      DBUS_SESSION_BUS_ADDRESS: String(env.DBUS_SESSION_BUS_ADDRESS || ''),
      DISPLAY: String(env.DISPLAY || ''),
    };
  } else {
    return { status: -1, stdout: '' };
  }
  const out = exec(bin, args, {
    encoding: 'utf8',
    timeout: 10_000,
    windowsHide: true,
    env: childEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: out?.error ? -1 : out?.status, stdout: String(out?.stdout ?? '') };
}

/**
 * Bearer for the configured CRM. Prefers the named env secret, then the
 * Keychain. The value is returned to the caller only; this module never logs it.
 */
export function resolveCrmBearer({
  connector = resolveCrmConnector(),
  env = process.env,
  readKeychain = readCrmKeychainSecret,
} = {}) {
  const ref = connector?.tokenRef || {};
  if (ref.env) {
    const value = String(env[ref.env] ?? '').trim();
    return value.length >= 16 ? value : null;
  }
  if (ref.keychain) {
    const result = readKeychain({
      service: ref.keychain.service,
      account: ref.keychain.account,
      env,
    });
    const value = result?.status === 0 ? String(result.stdout ?? '').trim() : '';
    return value.length >= 16 ? value : null;
  }
  return null;
}

/** connectors.json MCP entry for the configured CRM. Never includes a token. */
export function crmMcpConnectorSpec(connector = resolveCrmConnector()) {
  return Object.freeze({
    kind: 'mcp',
    name: 'client-crm',
    url: connector.mcpUrl,
    crm: Object.freeze({
      schema: CRM_CONNECTOR_SCHEMA,
      baseUrl: connector.baseUrl,
      origin: connector.origin,
      tenantId: connector.tenantId,
      tokenRef: connector.tokenRef,
    }),
  });
}

/** Public view of a CRM connector: origins and refs only, never a bearer. */
export function crmConnectorView(connector = resolveCrmConnector()) {
  return {
    schema: connector.schema,
    source: connector.source,
    label: connector.label,
    baseUrl: connector.baseUrl,
    origin: connector.origin,
    tenantId: connector.tenantId,
    tokenRef: connector.tokenRef,
    mcpUrl: connector.mcpUrl,
  };
}
