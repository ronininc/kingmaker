import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { request as httpsRequest } from 'node:https';
import { BlockList, isIP } from 'node:net';
import {
  listManagedSecretMetadata,
  readManagedSecret,
  revokeManagedSecret,
  rotateManagedSecret,
  storeManagedSecret,
} from './control-plane/secrets-layer.js';
import { getGovernanceStorage } from '../storage/db.js';

export type OAuthClientAuthentication = 'none' | 'client_secret_basic' | 'client_secret_post';
export type OAuthSessionState = 'AWAITING_CALLBACK' | 'CALLBACK_VALIDATED' | 'TOKEN_VAULTED' | 'DENIED' | 'EXCHANGE_FAILED';

export interface OAuthClientProfile {
  profileId: string;
  tenantId: string;
  adapterId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  clientId: string;
  redirectUri: string;
  clientAuthentication: OAuthClientAuthentication;
  authorizationParameters: Record<string, string>;
  tokenParameters: Record<string, string>;
  clientSecretStored: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface OAuthSessionRecord {
  sessionId: string;
  tenantId: string;
  adapterId: string;
  connectionId: string;
  profileId: string;
  stateDigest: string;
  scopes: string[];
  status: OAuthSessionState;
  createdAt: string;
  expiresAt: string;
  callbackValidatedAt: string | null;
  tokenIssuedAt: string | null;
  accessTokenExpiresAt: string | null;
  refreshMaterialStored: boolean;
  providerTokenEndpointValidated: boolean;
  liveResourceConnectionVerified: false;
  lastFailure: string | null;
}

interface StoreShape {
  profiles: OAuthClientProfile[];
  sessions: OAuthSessionRecord[];
  revision: number;
  baselineProfiles: Map<string, string>;
  baselineSessions: Map<string, string>;
}

export interface OAuthTokenRequest {
  url: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
}

export interface OAuthTokenResponse {
  status: number;
  body: unknown;
  nativeInternetUsed: boolean;
}

export type OAuthTokenTransport = (request: OAuthTokenRequest) => Promise<OAuthTokenResponse>;

type OAuthAddressResolver = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const now = () => new Date().toISOString();
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const adapterPattern = /^[a-z0-9][a-z0-9._-]{1,80}$/;
const connectionPattern = /^[a-z0-9][a-z0-9._-]{0,119}$/;
const RESERVED_AUTHORIZATION_PARAMETERS = new Set(['client_id', 'redirect_uri', 'response_type', 'state', 'scope', 'code_challenge', 'code_challenge_method']);
const RESERVED_TOKEN_PARAMETERS = new Set(['grant_type', 'code', 'redirect_uri', 'client_id', 'client_secret', 'code_verifier', 'refresh_token']);
const SENSITIVE_EXTENSION_KEY = /secret|password|token|assertion|credential|private[._~-]?key|signature|\bjwt\b/i;
const JWT_VALUE = /^[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/;
const PRIVATE_KEY_VALUE = /-----BEGIN(?: [A-Z]+)? PRIVATE KEY-----/i;
const AUTHORIZATION_VALUE = /^(?:bearer|basic)\s+[A-Za-z0-9+/_=-]{16,}$/i;

function normalizedAdapter(value: unknown): string {
  const adapterId = String(value ?? '').trim().toLowerCase();
  if (!adapterPattern.test(adapterId)) throw new Error('INVALID_OPEN_ADAPTER_ID');
  return adapterId;
}

function normalizedConnection(value: unknown): string {
  const connectionId = String(value ?? 'default').trim().toLowerCase() || 'default';
  if (!connectionPattern.test(connectionId)) throw new Error('INVALID_CONNECTOR_CONNECTION_ID');
  return connectionId;
}

function requiredText(value: unknown, field: string, max = 2048): string {
  const result = String(value ?? '').trim();
  if (!result || result.length > max) throw new Error(`${field.toUpperCase()}_REQUIRED`);
  return result;
}

function endpoint(value: unknown, field: string): string {
  const parsed = new URL(requiredText(value, field));
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.hash) throw new Error(`${field.toUpperCase()}_MUST_BE_PUBLIC_HTTPS`);
  const hostname = unbracketedHostname(parsed.hostname);
  if (hostname === 'localhost' || hostname.endsWith('.local') || (isIP(hostname) && !isPublicOAuthAddress(hostname))) throw new Error(`${field.toUpperCase()}_MUST_BE_PUBLIC_HTTPS`);
  return parsed.toString();
}

function redirect(value: unknown): string {
  const parsed = new URL(requiredText(value, 'redirect_uri'));
  const loopback = parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]' || parsed.hostname === 'localhost');
  if (parsed.protocol !== 'https:' && !loopback) throw new Error('REDIRECT_URI_MUST_BE_HTTPS_OR_LOOPBACK');
  if (parsed.username || parsed.password || parsed.hash) throw new Error('INVALID_REDIRECT_URI');
  return parsed.toString();
}

function extensionParameters(value: unknown, reserved: Set<string>): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('OAUTH_EXTENSION_PARAMETERS_MUST_BE_AN_OBJECT');
  const result: Record<string, string> = {};
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
    const key = rawKey.trim();
    const parameterValue = String(rawValue ?? '').trim();
    if (!/^[A-Za-z0-9._~-]{1,80}$/.test(key) || reserved.has(key.toLowerCase())) throw new Error(`OAUTH_RESERVED_OR_INVALID_PARAMETER:${key}`);
    if (
      !parameterValue
      || parameterValue.length > 2048
      || SENSITIVE_EXTENSION_KEY.test(key)
      || JWT_VALUE.test(parameterValue)
      || PRIVATE_KEY_VALUE.test(parameterValue)
      || AUTHORIZATION_VALUE.test(parameterValue)
    ) throw new Error(`OAUTH_UNSAFE_EXTENSION_PARAMETER:${key}`);
    result[key] = parameterValue;
  }
  return result;
}

function safeScopes(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((scope) => String(scope).trim()).filter((scope) => scope && scope.length <= 300))].slice(0, 100);
}

function oauthSessionScope(tenantId: string, sessionId: string): string {
  return `connector-oauth-session/${tenantId}/${sessionId}`;
}

function oauthClientScope(tenantId: string, adapterId: string): string {
  return `connector-oauth-client/${tenantId}/${adapterId}`;
}

function credentialScope(tenantId: string, adapterId: string, connectionId = 'default'): string {
  return connectionId === 'default'
    ? `connector/${tenantId}/${adapterId}`
    : `connector/${tenantId}/${adapterId}/${connectionId}`;
}

function hasActiveSecret(scope: string, secretType: string): boolean {
  return listManagedSecretMetadata(scope).some((item) => item.secretType === secretType && !item.revokedAt);
}

function putSecret(input: { scope: string; secretType: string; clearText: string; actorId: string; metadata: Record<string, unknown> }): void {
  if (hasActiveSecret(input.scope, input.secretType)) {
    rotateManagedSecret({ scope: input.scope, secretType: input.secretType, nextClearText: input.clearText, actorId: input.actorId, metadata: input.metadata });
  } else {
    storeManagedSecret(input);
  }
}

function equalDigest(left: string, right: string): boolean {
  const a = Buffer.from(left, 'hex');
  const b = Buffer.from(right, 'hex');
  return a.length === b.length && timingSafeEqual(a, b);
}

function unbracketedHostname(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
}

const nonPublicAddresses = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as Array<[string, number]>) nonPublicAddresses.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b:1::', 48], ['100::', 64],
  ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as Array<[string, number]>) nonPublicAddresses.addSubnet(network, prefix, 'ipv6');

export function isPublicOAuthAddress(addressValue: string): boolean {
  const address = unbracketedHostname(String(addressValue).trim()).toLowerCase();
  const family = isIP(address);
  if (!family) return false;
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(
      a === 0 || a === 10 || a === 127 || a >= 224
      || (a === 100 && b >= 64 && b <= 127)
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 0 && (c === 0 || c === 2))
      || (a === 192 && b === 88 && c === 99)
      || (a === 192 && b === 168)
      || (a === 198 && (b === 18 || b === 19))
      || (a === 198 && b === 51 && c === 100)
      || (a === 203 && b === 0 && c === 113)
    );
  }
  // Node can represent IPv4 destinations as mapped IPv6. Reject the mapped form
  // outright so it cannot bypass the IPv4 special/private-range table.
  if (/^::ffff:/i.test(address)) return false;
  return !nonPublicAddresses.check(address, 'ipv6');
}

function revokeIfActive(scope: string, secretType: string, reason: string): void {
  if (!hasActiveSecret(scope, secretType)) return;
  revokeManagedSecret({ scope, secretType, actorId: 'connector-oauth-one-time-secret-retirement', reason });
}

export async function resolvePublicOAuthTarget(
  url: string,
  resolver: OAuthAddressResolver = async (hostname) => lookup(hostname, { all: true, verbatim: true }),
): Promise<{ target: URL; hostname: string; address: string; family: 4 | 6 }> {
  const target = new URL(url);
  if (target.protocol !== 'https:' || target.username || target.password || target.hash) throw new Error('OAUTH_TOKEN_ENDPOINT_MUST_BE_PUBLIC_HTTPS');
  const hostname = unbracketedHostname(target.hostname).toLowerCase();
  const literalFamily = isIP(hostname);
  const addresses = literalFamily ? [{ address: hostname, family: literalFamily }] : await resolver(hostname);
  if (!addresses.length || addresses.some((item) => !isPublicOAuthAddress(item.address))) throw new Error('OAUTH_TOKEN_ENDPOINT_PRIVATE_NETWORK_BLOCKED');
  const selected = addresses[0];
  if (selected.family !== 4 && selected.family !== 6) throw new Error('OAUTH_TOKEN_ENDPOINT_ADDRESS_FAMILY_INVALID');
  return { target, hostname, address: selected.address, family: selected.family };
}

export async function nativeTokenTransport(request: OAuthTokenRequest): Promise<OAuthTokenResponse> {
  const resolved = await resolvePublicOAuthTarget(request.url);
  const { target, hostname, address, family } = resolved;
  return new Promise<OAuthTokenResponse>((resolveResponse, rejectResponse) => {
    const outgoing = httpsRequest({
      protocol: 'https:',
      hostname: address,
      family,
      port: target.port ? Number(target.port) : 443,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: { ...request.headers, host: target.host },
      servername: isIP(hostname) ? undefined : hostname,
      rejectUnauthorized: true,
      signal: request.signal,
    }, (response) => {
      const declaredLength = Number(response.headers['content-length'] ?? 0);
      if (declaredLength > 1_000_000) {
        response.destroy(new Error('OAUTH_TOKEN_RESPONSE_TOO_LARGE'));
        return;
      }
      const chunks: Buffer[] = [];
      let total = 0;
      response.on('data', (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.byteLength;
        if (total > 1_000_000) {
          response.destroy(new Error('OAUTH_TOKEN_RESPONSE_TOO_LARGE'));
          return;
        }
        chunks.push(bytes);
      });
      response.on('error', rejectResponse);
      response.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let body: unknown = text;
        try { body = JSON.parse(text); } catch { /* Provider error text is not exposed to callers. */ }
        resolveResponse({ status: response.statusCode ?? 0, body, nativeInternetUsed: true });
      });
    });
    outgoing.on('error', rejectResponse);
    outgoing.end(request.body);
  });
}

function tokenBody(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export class ConnectorOAuthRuntime {
  private readonly transport: OAuthTokenTransport;
  private storageReady = false;

  constructor(transport: OAuthTokenTransport = nativeTokenTransport) {
    this.transport = transport;
  }

  private ensureStorage(): void {
    if (this.storageReady) return;
    getGovernanceStorage().write('connectorOAuth.initialize', (database) => {
      database.exec(`
        CREATE TABLE IF NOT EXISTS connector_oauth_store_meta (
          singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
          revision INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS connector_oauth_profiles (
          profileId TEXT PRIMARY KEY,
          tenantId TEXT NOT NULL,
          adapterId TEXT NOT NULL,
          profileJson TEXT NOT NULL,
          createdAt TEXT NOT NULL,
          updatedAt TEXT NOT NULL,
          UNIQUE (tenantId, adapterId)
        );
        CREATE INDEX IF NOT EXISTS idx_connector_oauth_profiles_tenant
          ON connector_oauth_profiles (tenantId, updatedAt DESC);
        CREATE TABLE IF NOT EXISTS connector_oauth_sessions (
          sessionId TEXT PRIMARY KEY,
          tenantId TEXT NOT NULL,
          adapterId TEXT NOT NULL,
          connectionId TEXT NOT NULL DEFAULT 'default',
          profileId TEXT NOT NULL,
          stateDigest TEXT NOT NULL UNIQUE,
          sessionJson TEXT NOT NULL,
          createdAt TEXT NOT NULL,
          updatedAt TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_connector_oauth_sessions_tenant
          ON connector_oauth_sessions (tenantId, createdAt DESC);
      `);
      try {
        database.exec("ALTER TABLE connector_oauth_sessions ADD COLUMN connectionId TEXT NOT NULL DEFAULT 'default'");
      } catch (error) {
        if (!String(error).includes('duplicate column name')) throw error;
      }
      database.exec(`CREATE INDEX IF NOT EXISTS idx_connector_oauth_sessions_connection
        ON connector_oauth_sessions (tenantId, adapterId, connectionId, createdAt DESC)`);
      database.prepare('INSERT OR IGNORE INTO connector_oauth_store_meta (singleton, revision) VALUES (1, 0)').run();
    });
    this.storageReady = true;
  }

  private parseProfile(row: Record<string, unknown>): OAuthClientProfile {
    try {
      const profile = JSON.parse(String(row.profileJson)) as OAuthClientProfile;
      if (
        !profile || typeof profile !== 'object'
        || profile.profileId !== row.profileId
        || profile.tenantId !== row.tenantId
        || profile.adapterId !== row.adapterId
        || !profile.authorizationParameters || typeof profile.authorizationParameters !== 'object' || Array.isArray(profile.authorizationParameters)
        || !profile.tokenParameters || typeof profile.tokenParameters !== 'object' || Array.isArray(profile.tokenParameters)
      ) throw new Error('profile shape mismatch');
      return profile;
    } catch (error) {
      throw new Error('OAUTH_STORE_CORRUPTED:PROFILE', { cause: error });
    }
  }

  private parseSession(row: Record<string, unknown>): OAuthSessionRecord {
    try {
      const session = JSON.parse(String(row.sessionJson)) as OAuthSessionRecord;
      if (
        !session || typeof session !== 'object'
        || session.sessionId !== row.sessionId
        || session.tenantId !== row.tenantId
        || session.adapterId !== row.adapterId
        || session.profileId !== row.profileId
        || session.stateDigest !== row.stateDigest
        || !Array.isArray(session.scopes)
      ) throw new Error('session shape mismatch');
      const connectionId = normalizedConnection(session.connectionId ?? row.connectionId ?? 'default');
      if (row.connectionId !== undefined && connectionId !== row.connectionId) throw new Error('session connection mismatch');
      return { ...session, connectionId };
    } catch (error) {
      throw new Error('OAUTH_STORE_CORRUPTED:SESSION', { cause: error });
    }
  }

  private read(): StoreShape {
    this.ensureStorage();
    return getGovernanceStorage().read('connector-oauth-read', (database) => {
      const meta = database.prepare('SELECT revision FROM connector_oauth_store_meta WHERE singleton = 1').get() as { revision: number } | undefined;
      if (!meta || !Number.isSafeInteger(meta.revision) || meta.revision < 0) throw new Error('OAUTH_STORE_CORRUPTED:META');
      const profileRows = database.prepare('SELECT profileId, tenantId, adapterId, profileJson FROM connector_oauth_profiles ORDER BY createdAt, profileId').all() as Array<Record<string, unknown>>;
      const sessionRows = database.prepare('SELECT sessionId, tenantId, adapterId, connectionId, profileId, stateDigest, sessionJson FROM connector_oauth_sessions ORDER BY createdAt, sessionId').all() as Array<Record<string, unknown>>;
      const profiles = profileRows.map((row) => this.parseProfile(row));
      const sessions = sessionRows.map((row) => this.parseSession(row));
      return {
        profiles,
        sessions,
        revision: meta.revision,
        baselineProfiles: new Map(profileRows.map((row) => [String(row.profileId), String(row.profileJson)])),
        baselineSessions: new Map(sessionRows.map((row) => [String(row.sessionId), String(row.sessionJson)])),
      };
    });
  }

  private write(store: StoreShape): void {
    this.ensureStorage();
    getGovernanceStorage().transaction('connector-oauth-write', (database) => {
      const meta = database.prepare('SELECT revision FROM connector_oauth_store_meta WHERE singleton = 1').get() as { revision: number } | undefined;
      if (!meta) throw new Error('OAUTH_STORE_CORRUPTED:META');
      const nextProfiles = new Map(store.profiles.map((item) => [item.profileId, JSON.stringify(item)]));
      const nextSessions = new Map(store.sessions.map((item) => [item.sessionId, JSON.stringify(item)]));
      const assertUnchanged = (table: string, idColumn: string, jsonColumn: string, id: string, baseline: string | undefined) => {
        const row = database.prepare(`SELECT ${jsonColumn} AS value FROM ${table} WHERE ${idColumn} = ?`).get(id) as { value: string } | undefined;
        if ((baseline === undefined && row) || (baseline !== undefined && row?.value !== baseline)) throw new Error('OAUTH_STORE_CONCURRENT_MODIFICATION');
      };

      for (const [id, baseline] of store.baselineSessions) {
        if (!nextSessions.has(id)) {
          assertUnchanged('connector_oauth_sessions', 'sessionId', 'sessionJson', id, baseline);
          database.prepare('DELETE FROM connector_oauth_sessions WHERE sessionId = ?').run(id);
        }
      }
      for (const [id, baseline] of store.baselineProfiles) {
        if (!nextProfiles.has(id)) {
          assertUnchanged('connector_oauth_profiles', 'profileId', 'profileJson', id, baseline);
          database.prepare('DELETE FROM connector_oauth_profiles WHERE profileId = ?').run(id);
        }
      }

      const putProfile = database.prepare(`INSERT INTO connector_oauth_profiles (profileId, tenantId, adapterId, profileJson, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(profileId) DO UPDATE SET tenantId=excluded.tenantId, adapterId=excluded.adapterId, profileJson=excluded.profileJson, createdAt=excluded.createdAt, updatedAt=excluded.updatedAt`);
      for (const profile of store.profiles) {
        const encoded = nextProfiles.get(profile.profileId)!;
        const baseline = store.baselineProfiles.get(profile.profileId);
        if (encoded === baseline) continue;
        assertUnchanged('connector_oauth_profiles', 'profileId', 'profileJson', profile.profileId, baseline);
        putProfile.run(profile.profileId, profile.tenantId, profile.adapterId, encoded, profile.createdAt, profile.updatedAt);
      }
      const putSession = database.prepare(`INSERT INTO connector_oauth_sessions (sessionId, tenantId, adapterId, connectionId, profileId, stateDigest, sessionJson, createdAt, updatedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(sessionId) DO UPDATE SET tenantId=excluded.tenantId, adapterId=excluded.adapterId, connectionId=excluded.connectionId, profileId=excluded.profileId, stateDigest=excluded.stateDigest, sessionJson=excluded.sessionJson, createdAt=excluded.createdAt, updatedAt=excluded.updatedAt`);
      for (const session of store.sessions) {
        const encoded = nextSessions.get(session.sessionId)!;
        const baseline = store.baselineSessions.get(session.sessionId);
        if (encoded === baseline) continue;
        assertUnchanged('connector_oauth_sessions', 'sessionId', 'sessionJson', session.sessionId, baseline);
        const updatedAt = session.tokenIssuedAt ?? session.callbackValidatedAt ?? session.createdAt;
        putSession.run(session.sessionId, session.tenantId, session.adapterId, session.connectionId, session.profileId, session.stateDigest, encoded, session.createdAt, updatedAt);
      }
      const nextRevision = meta.revision + 1;
      database.prepare('UPDATE connector_oauth_store_meta SET revision = ? WHERE singleton = 1').run(nextRevision);
      store.revision = nextRevision;
      store.baselineProfiles = nextProfiles;
      store.baselineSessions = nextSessions;
    });
  }

  registerClient(input: {
    tenantId: string;
    adapterId: string;
    authorizationEndpoint: string;
    tokenEndpoint: string;
    clientId: string;
    clientSecret?: string;
    redirectUri: string;
    clientAuthentication?: OAuthClientAuthentication;
    authorizationParameters?: Record<string, unknown>;
    tokenParameters?: Record<string, unknown>;
    operatorConfirmed: boolean;
  }) {
    if (!input.operatorConfirmed) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
    const tenantId = requiredText(input.tenantId, 'tenant_id', 160);
    const adapterId = normalizedAdapter(input.adapterId);
    const clientAuthentication = input.clientAuthentication ?? (input.clientSecret ? 'client_secret_basic' : 'none');
    if (!['none', 'client_secret_basic', 'client_secret_post'].includes(clientAuthentication)) throw new Error('UNSUPPORTED_OAUTH_CLIENT_AUTHENTICATION');
    if (clientAuthentication === 'none' && String(input.clientSecret ?? '').trim()) throw new Error('OAUTH_PUBLIC_CLIENT_MUST_NOT_STORE_CLIENT_SECRET');
    if (clientAuthentication !== 'none' && !String(input.clientSecret ?? '').trim() && !hasActiveSecret(oauthClientScope(tenantId, adapterId), 'client_secret')) throw new Error('OAUTH_CLIENT_SECRET_REQUIRED');
    const timestamp = now();
    const profile: OAuthClientProfile = {
      profileId: randomUUID(), tenantId, adapterId,
      authorizationEndpoint: endpoint(input.authorizationEndpoint, 'authorization_endpoint'),
      tokenEndpoint: endpoint(input.tokenEndpoint, 'token_endpoint'),
      clientId: requiredText(input.clientId, 'client_id', 1000), redirectUri: redirect(input.redirectUri), clientAuthentication,
      authorizationParameters: extensionParameters(input.authorizationParameters, RESERVED_AUTHORIZATION_PARAMETERS),
      tokenParameters: extensionParameters(input.tokenParameters, RESERVED_TOKEN_PARAMETERS),
      clientSecretStored: clientAuthentication !== 'none', createdAt: timestamp, updatedAt: timestamp,
    };
    // Read and validate persisted state before touching the secret vault. A corrupt
    // store must fail visibly without creating an orphaned client-secret version.
    const store = this.read();
    if (String(input.clientSecret ?? '').trim()) {
      putSecret({ scope: oauthClientScope(tenantId, adapterId), secretType: 'client_secret', clearText: String(input.clientSecret), actorId: 'connector-oauth-client-registration', metadata: { tenantId, adapterId, purpose: 'oauth-client-authentication' } });
    }
    const previous = store.profiles.find((item) => item.tenantId === tenantId && item.adapterId === adapterId);
    if (previous) { profile.profileId = previous.profileId; profile.createdAt = previous.createdAt; }
    store.profiles = store.profiles.filter((item) => !(item.tenantId === tenantId && item.adapterId === adapterId));
    store.profiles.push(profile); this.write(store);
    return { ...this.exposeProfile(profile), secretReturned: false as const, externalActionTaken: false as const };
  }

  beginAuthorization(input: { tenantId: string; adapterId: string; connectionId?: string; scopes?: string[]; ttlSeconds?: number }) {
    const tenantId = requiredText(input.tenantId, 'tenant_id', 160); const adapterId = normalizedAdapter(input.adapterId);
    const connectionId = normalizedConnection(input.connectionId);
    const store = this.read(); const profile = store.profiles.find((item) => item.tenantId === tenantId && item.adapterId === adapterId);
    if (!profile) throw new Error('OAUTH_CLIENT_PROFILE_REQUIRED');
    const state = randomBytes(32).toString('base64url'); const verifier = randomBytes(48).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url'); const sessionId = randomUUID(); const timestamp = new Date();
    const ttlSeconds = Math.max(120, Math.min(Number(input.ttlSeconds) || 600, 900));
    const session: OAuthSessionRecord = {
      sessionId, tenantId, adapterId, connectionId, profileId: profile.profileId, stateDigest: digest(state), scopes: safeScopes(input.scopes), status: 'AWAITING_CALLBACK',
      createdAt: timestamp.toISOString(), expiresAt: new Date(timestamp.getTime() + ttlSeconds * 1000).toISOString(), callbackValidatedAt: null,
      tokenIssuedAt: null, accessTokenExpiresAt: null, refreshMaterialStored: false, providerTokenEndpointValidated: false,
      liveResourceConnectionVerified: false, lastFailure: null,
    };
    store.sessions.push(session); this.write(store);
    try {
      storeManagedSecret({ scope: oauthSessionScope(tenantId, sessionId), secretType: 'pkce_verifier', clearText: verifier, actorId: 'connector-oauth-authorization', metadata: { tenantId, adapterId, connectionId, sessionId, purpose: 'oauth-pkce' } });
    } catch (error) {
      const failedStore = this.read();
      const failedSession = failedStore.sessions.find((item) => item.tenantId === tenantId && item.sessionId === sessionId);
      if (failedSession) {
        failedSession.status = 'EXCHANGE_FAILED';
        failedSession.lastFailure = 'PKCE_VERIFIER_VAULT_FAILED';
        this.write(failedStore);
      }
      throw new Error('OAUTH_PKCE_VERIFIER_VAULT_FAILED', { cause:error });
    }
    const url = new URL(profile.authorizationEndpoint);
    for (const [key, value] of Object.entries(profile.authorizationParameters)) url.searchParams.set(key, value);
    url.searchParams.set('response_type', 'code'); url.searchParams.set('client_id', profile.clientId); url.searchParams.set('redirect_uri', profile.redirectUri);
    url.searchParams.set('state', state); url.searchParams.set('code_challenge', challenge); url.searchParams.set('code_challenge_method', 'S256');
    if (session.scopes.length) url.searchParams.set('scope', session.scopes.join(' '));
    return { session: this.exposeSession(session), authorizationUrl: url.toString(), pkceMethod: 'S256' as const, stateReturnedForRedirect: true, verifierReturned: false, externalActionTaken: false, providerConnectionVerified: false };
  }

  handleCallback(input: { tenantId?: string; state: string; code?: string; error?: string }) {
    const tenantId = input.tenantId === undefined ? null : requiredText(input.tenantId, 'tenant_id', 160); const suppliedDigest = digest(requiredText(input.state, 'oauth_state', 4096));
    const store = this.read(); const session = store.sessions.find((item) => (!tenantId || item.tenantId === tenantId) && equalDigest(item.stateDigest, suppliedDigest));
    if (!session) throw new Error('OAUTH_STATE_INVALID');
    if (session.status !== 'AWAITING_CALLBACK') throw new Error('OAUTH_CALLBACK_NOT_ACCEPTABLE');
    if (Date.parse(session.expiresAt) <= Date.now()) { session.status = 'DENIED'; session.lastFailure = 'OAUTH_SESSION_EXPIRED'; this.write(store); revokeIfActive(oauthSessionScope(session.tenantId, session.sessionId), 'pkce_verifier', 'oauth_session_expired'); throw new Error('OAUTH_SESSION_EXPIRED'); }
    if (input.error) { session.status = 'DENIED'; session.lastFailure = `PROVIDER_DENIED:${String(input.error).slice(0, 120)}`; this.write(store); revokeIfActive(oauthSessionScope(session.tenantId, session.sessionId), 'pkce_verifier', 'provider_denied'); return { session: this.exposeSession(session), codeStored: false, externalActionTaken: false }; }
    const code = requiredText(input.code, 'authorization_code', 16_384);
    // Claim the callback state transactionally before writing the code. Competing
    // callbacks then fail the optimistic row check and cannot rotate a valid code.
    session.status = 'CALLBACK_VALIDATED'; session.callbackValidatedAt = now(); session.lastFailure = null; this.write(store);
    try {
      storeManagedSecret({ scope: oauthSessionScope(session.tenantId, session.sessionId), secretType: 'authorization_code', clearText: code, actorId: 'connector-oauth-callback', metadata: { tenantId: session.tenantId, adapterId: session.adapterId, sessionId: session.sessionId, purpose: 'one-time-oauth-exchange' } });
    } catch (error) {
      const failedStore = this.read();
      const failedSession = failedStore.sessions.find((item) => item.tenantId === session.tenantId && item.sessionId === session.sessionId);
      if (failedSession) {
        failedSession.status = 'EXCHANGE_FAILED';
        failedSession.lastFailure = 'AUTHORIZATION_CODE_VAULT_FAILED';
        this.write(failedStore);
      }
      throw new Error('OAUTH_AUTHORIZATION_CODE_VAULT_FAILED', { cause: error });
    }
    return { session: this.exposeSession(session), codeStored: true, codeReturned: false, externalActionTaken: false, providerConnectionVerified: false };
  }

  async exchangeAuthorizationCode(input: { tenantId: string; sessionId: string; operatorConfirmed: boolean }) {
    if (!input.operatorConfirmed) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
    return this.exchange(input.tenantId, input.sessionId, 'authorization_code');
  }

  async refresh(input: { tenantId: string; adapterId: string; connectionId?: string; operatorConfirmed: boolean }) {
    if (!input.operatorConfirmed) throw new Error('OPERATOR_CONFIRMATION_REQUIRED');
    const tenantId = requiredText(input.tenantId, 'tenant_id', 160); const adapterId = normalizedAdapter(input.adapterId);
    const connectionId = normalizedConnection(input.connectionId);
    const store = this.read(); const latest = store.sessions.filter((item) => item.tenantId === tenantId && item.adapterId === adapterId && item.connectionId === connectionId && item.providerTokenEndpointValidated).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (!latest || !hasActiveSecret(credentialScope(tenantId, adapterId, connectionId), 'oauth_refresh_token')) throw new Error('OAUTH_REFRESH_MATERIAL_REQUIRED');
    return this.exchange(tenantId, latest.sessionId, 'refresh_token');
  }

  private async exchange(tenantIdValue: string, sessionIdValue: string, grantType: 'authorization_code' | 'refresh_token') {
    const tenantId = requiredText(tenantIdValue, 'tenant_id', 160); const sessionId = requiredText(sessionIdValue, 'session_id', 160);
    const store = this.read(); const session = store.sessions.find((item) => item.tenantId === tenantId && item.sessionId === sessionId);
    if (!session) throw new Error('OAUTH_SESSION_NOT_FOUND');
    if (grantType === 'authorization_code' && session.status !== 'CALLBACK_VALIDATED') throw new Error('OAUTH_CALLBACK_VALIDATION_REQUIRED');
    const profile = store.profiles.find((item) => item.tenantId === tenantId && item.profileId === session.profileId);
    if (!profile) throw new Error('OAUTH_CLIENT_PROFILE_REQUIRED');
    const scope = oauthSessionScope(tenantId, sessionId); const form = new URLSearchParams(profile.tokenParameters);
    form.set('grant_type', grantType); form.set('client_id', profile.clientId);
    if (grantType === 'authorization_code') {
      form.set('code', readManagedSecret({ scope, secretType: 'authorization_code', actorId: 'connector-oauth-token-exchange' }).clearText);
      form.set('code_verifier', readManagedSecret({ scope, secretType: 'pkce_verifier', actorId: 'connector-oauth-token-exchange' }).clearText);
      form.set('redirect_uri', profile.redirectUri);
    } else {
      form.set('refresh_token', readManagedSecret({ scope: credentialScope(tenantId, session.adapterId, session.connectionId), secretType: 'oauth_refresh_token', actorId: 'connector-oauth-refresh' }).clearText);
    }
    const headers: Record<string, string> = { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' };
    if (profile.clientAuthentication !== 'none') {
      const secret = readManagedSecret({ scope: oauthClientScope(tenantId, session.adapterId), secretType: 'client_secret', actorId: 'connector-oauth-client-authentication' }).clearText;
      if (profile.clientAuthentication === 'client_secret_basic') headers.authorization = `Basic ${Buffer.from(`${profile.clientId}:${secret}`).toString('base64')}`;
      else form.set('client_secret', secret);
    }
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 15_000);
    let response: OAuthTokenResponse;
    try {
      response = await this.transport({ url: profile.tokenEndpoint, headers, body: form.toString(), signal: controller.signal });
    } catch (error) {
      session.status = 'EXCHANGE_FAILED'; session.providerTokenEndpointValidated = false; session.lastFailure = 'TOKEN_ENDPOINT_TRANSPORT_OUTCOME_UNKNOWN'; this.write(store);
      throw new Error('OAUTH_TOKEN_EXCHANGE_OUTCOME_UNKNOWN', { cause: error });
    } finally { clearTimeout(timer); }
    if (response.status < 200 || response.status >= 300) { session.status = 'EXCHANGE_FAILED'; session.lastFailure = `TOKEN_ENDPOINT_HTTP_${response.status}`; this.write(store); return { session: this.exposeSession(session), tokenStored: false, providerTokenEndpointValidated: false, liveResourceConnectionVerified: false, externalActionTaken: true, nativeInternetUsed: response.nativeInternetUsed, providerStatus: response.status }; }
    const body = tokenBody(response.body); const accessToken = typeof body.access_token === 'string' ? body.access_token : '';
    if (!accessToken.trim()) { session.status = 'EXCHANGE_FAILED'; session.lastFailure = 'TOKEN_ENDPOINT_ACCESS_TOKEN_MISSING'; this.write(store); throw new Error('TOKEN_ENDPOINT_ACCESS_TOKEN_MISSING'); }
    const tokenScope = credentialScope(tenantId, session.adapterId, session.connectionId); const issuedAt = now(); const expiresIn = Number(body.expires_in);
    if (typeof body.scope === 'string' && body.scope.trim()) session.scopes = safeScopes(body.scope.split(/\s+/));
    try {
      putSecret({ scope: tokenScope, secretType: 'credential', clearText: accessToken, actorId: 'connector-oauth-token-vault', metadata: { tenantId, adapterId: session.adapterId, connectionId: session.connectionId, source: 'oauth-token-endpoint', issuedAt } });
      const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token : '';
      if (refreshToken.trim()) putSecret({ scope: tokenScope, secretType: 'oauth_refresh_token', clearText: refreshToken, actorId: 'connector-oauth-refresh-vault', metadata: { tenantId, adapterId: session.adapterId, connectionId: session.connectionId, source: 'oauth-token-endpoint', issuedAt } });
    } catch (error) {
      revokeIfActive(tokenScope, 'credential', 'oauth_token_vault_incomplete');
      session.status = 'EXCHANGE_FAILED'; session.providerTokenEndpointValidated = true; session.lastFailure = 'TOKEN_VAULT_FAILED'; this.write(store);
      throw new Error('OAUTH_TOKEN_VAULT_FAILED', { cause: error });
    }
    session.status = 'TOKEN_VAULTED'; session.tokenIssuedAt = issuedAt; session.accessTokenExpiresAt = Number.isFinite(expiresIn) && expiresIn > 0 ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;
    session.refreshMaterialStored = hasActiveSecret(tokenScope, 'oauth_refresh_token'); session.providerTokenEndpointValidated = true; session.lastFailure = null; this.write(store);
    if (grantType === 'authorization_code') {
      revokeIfActive(scope, 'authorization_code', 'authorization_code_exchanged');
      revokeIfActive(scope, 'pkce_verifier', 'pkce_exchange_completed');
    }
    return { session: this.exposeSession(session), credentialReference: `sealed:${tokenScope}:credential`, grantedScopes: session.scopes, tokenStored: true, refreshMaterialStored: session.refreshMaterialStored, tokenReturned: false, providerTokenEndpointValidated: true, liveResourceConnectionVerified: false, externalActionTaken: true, nativeInternetUsed: response.nativeInternetUsed, providerStatus: response.status };
  }

  status(tenantIdValue: string) {
    const tenantId = requiredText(tenantIdValue, 'tenant_id', 160); const store = this.read();
    return {
      tenantId,
      profiles: store.profiles.filter((item) => item.tenantId === tenantId).map((item) => this.exposeProfile(item)),
      sessions: store.sessions.filter((item) => item.tenantId === tenantId).map((item) => this.exposeSession(item)),
      callbackContract: { route: '/api/connector-oauth-callback', bearerSessionRequired: false, stateRequired: true, tokenExchangePerformed: false },
      noRawSecretsReturned: true,
      extensionParameterValuesReturned: false,
      persistence: 'GOVERNED_SQLITE_TRANSACTIONAL' as const,
      readinessDoctrine: 'Token-endpoint success proves token issuance and refresh material only. A provider resource connection remains unverified until a governed health probe succeeds.',
    };
  }

  private exposeProfile(profile: OAuthClientProfile) {
    const { authorizationParameters, tokenParameters, ...safe } = profile;
    return {
      ...safe,
      authorizationParameterNames: Object.keys(authorizationParameters),
      tokenParameterNames: Object.keys(tokenParameters),
      extensionParameterValuesReturned: false as const,
    };
  }

  private exposeSession(session: OAuthSessionRecord) {
    const { stateDigest: _stateDigest, ...safe } = session;
    return { ...safe, refreshReadiness: session.providerTokenEndpointValidated && session.refreshMaterialStored ? 'READY' : 'CONFIG_REQUIRED', stateStoredAsDigestOnly: true, verifierReturned: false, authorizationCodeReturned: false, tokenReturned: false };
  }

  resetForTests(): void {
    const store = this.read();
    store.profiles = [];
    store.sessions = [];
    this.write(store);
  }
}
