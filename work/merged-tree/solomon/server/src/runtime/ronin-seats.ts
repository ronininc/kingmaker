// RONIN SEATS — the three Kingmaker seats on the operator's CRM (ronininc.org), each with its OWN token and vault slot.
//
//   approver  ronin_approver_  role kingmaker-approver (station:delegate copy_desk:approve)   /mcp/solomon
//             list_pending_approvals / approve_item / reject_item (ronininc-crm #173 trades, #177 belt delegation)
//   seeker    ronin_seeker_    seeker:read seeker:dock seeker:propose                         /mcp/seeker
//             team_status; POST /api/seeker/dock {label}, /api/seeker/undock, GET /api/seeker/status (#176)
//   local     ronin_local_     capital:read capital:propose (Kingmaker local)                 /mcp/capital
//             get_kronos_forecasts; POST /api/capital/heartbeat/kingmaker-local (#176)
//
// A token is accepted ONLY for its own seat (prefix + 64 hex, the CRM's issueMcpToken shape) and sealed under that
// seat's vault service as the JSON MCP config {"serverUrl","headers":{"Authorization":"Bearer …"}}. ronin_king_ (the
// oversight diode), ronin_solomon_ (the operator CRM token, its own slot "ronin-crm-mcp"), ronin_muse_, ronin_mcp_,
// ronin_review_ (New Bot) and ronin_capital_ (the CRM's Grok bot) are refused here. Nothing in this file can change a
// cap, a setting, or who is delegated: the CRM has no such tool for these tokens, and this client has no such call.
//
// ONE KEY: the CRM's Kingmaker master key (ronin_admin_ + 64 hex, ronininc-crm #190, role kingmaker-admin) goes in the
// "ronin-crm" slot (:key ronin-crm), not here. A seat with no token of its own falls back to it, re-pointed at the
// seat's own path on the origin the master key was sealed for. A seat's own token, when sealed, always wins. A
// Solomon token (ronin_solomon_) in that slot never stands in for a seat: it is not scoped for them.
// From ronininc-crm #346 on, the CRM serves every seat to the master key: /mcp/solomon with the approval tools
// (list_pending_approvals, approve_item), /mcp/seeker, /mcp/capital, and /mcp/desk as the kingmaker desk. On an older
// CRM the approval tools are missing for it; the approver says so once and stops (an approver token still works).
//
// WHICH CRM: the seats live on this device's HOME CRM (home-crm.ts): Ronin by default, or any CRM that implements the
// same seat contract (same paths, same token shapes). A token is sealed for the home CRM's origin at seal time, and
// is only ever sent to the origin it was sealed for: switching the home CRM later never re-points a sealed token.

import { getCredentialForInjection, listCredentialMetadata, type VaultCredentialMetadata } from '../storage/credentials-vault.js';
import { GenericMcpConnector, parseMcpServerConfig, type McpServerConfig } from './generic-mcp-connector.js';
import { assertOutboundChannelAllowed } from './network-policy.js';
import { roninCrmOwnerTenant, type McpToolCaller } from './ronin-crm-mcp.js';
import { sealConnectorSecretInVault } from '../connectors/live-capability-probes.js';
import { homeCrm } from './home-crm.js';
import { bindCrmConfigToLock, lockedCrmUrl } from './crm-transport-lock.js';
import { readRoninCrmVaultSecret, roninCrmVaultTokenKind } from './ronin-crm-vault-reader.js';

export type RoninSeatId = 'approver' | 'seeker' | 'local';

export const RONIN_SEAT_ORIGIN = 'https://www.ronininc.org';

export interface RoninSeat {
  id: RoninSeatId;
  prefix: string;
  /** The credentials-vault service (one slot per seat). */
  vaultService: 'ronin-approver-mcp' | 'ronin-seeker-mcp' | 'ronin-local-capital';
  label: string;
  keyNoun: string;
  serverUrl: string;
  /** What the CRM's Connections card calls the button that mints it. */
  mintButton: string;
}

export const RONIN_SEATS: Readonly<Record<RoninSeatId, RoninSeat>> = Object.freeze({
  approver: {
    id: 'approver', prefix: 'ronin_approver_', vaultService: 'ronin-approver-mcp', label: 'Kingmaker approver',
    keyNoun: 'Kingmaker approver token', serverUrl: `${RONIN_SEAT_ORIGIN}/mcp/solomon`, mintButton: 'Issue Kingmaker approver token',
  },
  seeker: {
    id: 'seeker', prefix: 'ronin_seeker_', vaultService: 'ronin-seeker-mcp', label: 'Seeker',
    keyNoun: 'Seeker token', serverUrl: `${RONIN_SEAT_ORIGIN}/mcp/seeker`, mintButton: 'Issue a Seeker token',
  },
  local: {
    id: 'local', prefix: 'ronin_local_', vaultService: 'ronin-local-capital', label: 'Kingmaker local',
    keyNoun: 'Kingmaker local token', serverUrl: `${RONIN_SEAT_ORIGIN}/mcp/capital`, mintButton: 'Issue a Kingmaker local token',
  },
});

/** Ronin's seat URLs (kept for importers); live calls use the functions below. */
export const SEEKER_DOCK_URL = `${RONIN_SEAT_ORIGIN}/api/seeker/dock`;
export const SEEKER_UNDOCK_URL = `${RONIN_SEAT_ORIGIN}/api/seeker/undock`;
export const SEEKER_STATUS_URL = `${RONIN_SEAT_ORIGIN}/api/seeker/status`;
export const CAPITAL_HEARTBEAT_URL = `${RONIN_SEAT_ORIGIN}/api/capital/heartbeat/kingmaker-local`;

const SEAT_PATH: Readonly<Record<RoninSeatId, string>> = Object.freeze({ approver: '/mcp/solomon', seeker: '/mcp/seeker', local: '/mcp/capital' });

/** Where this device's seats live: the home CRM's origin (any Ronin host → the Ronin origin), or null with no CRM. */
export function seatOrigin(env: NodeJS.ProcessEnv = process.env): string | null {
  const locked = lockedCrmUrl('/', env);
  if (locked !== undefined) return locked === null ? null : new URL(locked).origin;
  const h = homeCrm(env);
  if (h.none) return null;
  return h.isRonin ? RONIN_SEAT_ORIGIN : h.origin;
}

/** A seat's MCP endpoint on the home CRM: what a new token is sealed for. Null with no CRM. */
export function homeSeatServerUrl(seat: RoninSeatId, env: NodeJS.ProcessEnv = process.env): string | null {
  const origin = seatOrigin(env);
  return origin ? `${origin}${SEAT_PATH[seat]}` : null;
}

/** The origin a seat's live calls go to: the one its token was sealed for; a seat not sealed yet, seatOrigin(env). */
export function sealedSeatOrigin(seat: RoninSeatId, env: NodeJS.ProcessEnv = process.env): string | null {
  const sealed = seatServerUrl(seat, env);
  if (!sealed) return seatOrigin(env);
  try { return new URL(sealed).origin; } catch { return null; }
}

const onSeat = (seat: RoninSeatId, path: string, env: NodeJS.ProcessEnv): string | null => {
  const origin = sealedSeatOrigin(seat, env);
  return origin ? `${origin}${path}` : null;
};
export const seekerDockUrl = (env: NodeJS.ProcessEnv = process.env): string | null => onSeat('seeker', '/api/seeker/dock', env);
export const seekerUndockUrl = (env: NodeJS.ProcessEnv = process.env): string | null => onSeat('seeker', '/api/seeker/undock', env);
export const seekerStatusUrl = (env: NodeJS.ProcessEnv = process.env): string | null => onSeat('seeker', '/api/seeker/status', env);
export const capitalHeartbeatUrl = (env: NodeJS.ProcessEnv = process.env): string | null => onSeat('local', '/api/capital/heartbeat/kingmaker-local', env);

/** True only when `url` is on exactly the origin (scheme, host, port) of the sealed `sealedUrl`. */
function onSealedOrigin(url: string, sealedUrl: string): boolean {
  try {
    const a = new URL(url);
    return /^https?:$/.test(a.protocol) && a.origin === new URL(sealedUrl).origin;
  } catch { return false; }
}

const OTHER_TOKEN = /^ronin_(king|solomon|admin|muse|mcp|review|capital|approver|seeker|local)_/i;
const OTHER_NAME: Record<string, string> = {
  king: 'a Kingmaker oversight (ronin_king_) token, which can never approve or dock',
  admin: 'the Kingmaker master key, which covers every seat (type :key ronin-crm for that one)',
  solomon: 'the Solomon CRM token (type :key ronin-crm for that one)',
  muse: 'a Muse token', mcp: 'a connector token', review: "New Bot's reviewer token", capital: "the CRM Grok bot's capital token",
  approver: 'the Kingmaker approver token (:key ronin-approver)', seeker: 'a Seeker token (:key ronin-seeker)', local: 'a Kingmaker local token (:key ronin-local)',
};

export interface SeatShape { ok: boolean; reason?: string }

/** Only this seat's own token: its prefix + 64 hex. A rejection never echoes the value. */
export function validateSeatToken(seat: RoninSeatId, token: string): SeatShape {
  const s = RONIN_SEATS[seat];
  const value = String(token ?? '').trim();
  if (!value) return { ok: false, reason: `A ${s.keyNoun} is required.` };
  if (/\s/.test(value)) return { ok: false, reason: 'The token must not contain whitespace.' };
  const other = OTHER_TOKEN.exec(value)?.[1]?.toLowerCase();
  if (other && `ronin_${other}_` !== s.prefix) return { ok: false, reason: `That is ${OTHER_NAME[other]}, not a ${s.keyNoun}. In Connections press ${s.mintButton} and copy that one.` };
  if (!new RegExp(`^${s.prefix}[0-9a-f]{64}$`, 'i').test(value)) return { ok: false, reason: `That does not look like a ${s.keyNoun} (expected ${s.prefix} followed by 64 hex characters).` };
  return { ok: true };
}

/** The endpoint a token is sealed for now (the home CRM's); refuses when this device has no CRM. */
function sealServerUrl(seat: RoninSeatId, env: NodeJS.ProcessEnv): string {
  const url = homeSeatServerUrl(seat, env);
  if (!url) throw new Error(`No CRM is connected on this device, so a ${RONIN_SEATS[seat].keyNoun} has nowhere to go. Connect your CRM first ("connect my CRM at crm.example.com"), then add the token.`);
  return url;
}

const configJson = (serverUrl: string, token: string): string => JSON.stringify({ serverUrl, headers: { Authorization: `Bearer ${token.trim()}` } });
/** The exact JSON the MCP client parses. */
export function seatVaultSecret(seat: RoninSeatId, token: string, env: NodeJS.ProcessEnv = process.env): string {
  return configJson(sealServerUrl(seat, env), token);
}

/** Seal a seat token into its own vault slot. Owner tenant only (only the owner's CRM has these seats). */
export function storeSeatCredential(params: { seat: RoninSeatId; tenantId: string; token: string; actorId: string }, env: NodeJS.ProcessEnv = process.env): VaultCredentialMetadata {
  const shape = validateSeatToken(params.seat, params.token);
  if (!shape.ok) throw new Error(shape.reason ?? 'INVALID_SEAT_TOKEN');
  if (params.tenantId !== roninCrmOwnerTenant()) throw new Error('RONIN_SEAT_OWNER_TENANT_ONLY');
  const s = RONIN_SEATS[params.seat];
  const serverUrl = sealServerUrl(params.seat, env);
  const meta = sealConnectorSecretInVault({
    provider: s.vaultService, tenantId: params.tenantId, secret: configJson(serverUrl, params.token),
    displayName: `Ronin CRM · ${s.label}`, fingerprintOf: params.token, metadata: { sealedBy: params.actorId, serverUrl, seat: s.id },
  });
  released.clear();
  for (const l of changeListeners) { try { l(params.seat); } catch { /* a listener never breaks a seal */ } }
  return meta;
}

// ── Reading a seat (metadata first, the audited plaintext lane only when one is sealed) ─────────────────────────────

function liveSeatCredential(seat: RoninSeatId, tenantId: string): VaultCredentialMetadata | null {
  try { return listCredentialMetadata(RONIN_SEATS[seat].vaultService).find((m) => m.account === tenantId && !m.revokedAt) ?? null; } catch { return null; }
}
const released = new Map<string, string>();
type SeatSecrets = Partial<Record<RoninSeatId | 'crm', string | null>>;
let testSecrets: SeatSecrets | null = null;
/** Test hook: the sealed config JSON per seat, and 'crm' for the ronin-crm slot (null = not sealed), instead of the vault. */
export function __setSeatSecretsForTests(secrets: SeatSecrets | null): void { testSecrets = secrets; released.clear(); }

/** The CRM's Kingmaker master key prefix (ronininc-crm #190). It lives in the ronin-crm slot and covers every seat. */
export const MASTER_TOKEN_PREFIX = 'ronin_admin_';
const MASTER_TOKEN_SHAPE = /^ronin_admin_[0-9a-f]{64}$/i;
const bearerOf = (config: McpServerConfig): string => String(config.headers?.Authorization ?? '').replace(/^Bearer\s+/i, '');

function ownSeatSealed(seat: RoninSeatId, tenantId: string): boolean {
  if (testSecrets) return !!testSecrets[seat];
  return tenantId === roninCrmOwnerTenant() && liveSeatCredential(seat, tenantId) !== null;
}
function masterKeySealed(tenantId: string): boolean {
  if (testSecrets) {
    const config = testSecrets.crm ? parseMcpServerConfig(testSecrets.crm) : null;
    return !!config && MASTER_TOKEN_SHAPE.test(bearerOf(config));
  }
  return tenantId === roninCrmOwnerTenant() && roninCrmVaultTokenKind(tenantId) === 'master';
}

export type SeatSource = 'own' | 'master';
/** Where a seat's token comes from: its own slot, the master key in the ronin-crm slot, or nowhere (null). Metadata only. */
export function seatSource(seat: RoninSeatId, tenantId: string = roninCrmOwnerTenant()): SeatSource | null {
  if (ownSeatSealed(seat, tenantId)) return 'own';
  return masterKeySealed(tenantId) ? 'master' : null;
}

export function isSeatConfigured(seat: RoninSeatId, tenantId: string = roninCrmOwnerTenant()): boolean {
  return seatSource(seat, tenantId) !== null;
}

/** The master key's config re-pointed at this seat's path, on the origin it was sealed for (never another). */
function masterSeatConfig(seat: RoninSeatId, tenantId: string, purpose = 'connector-transport'): McpServerConfig | null {
  if (!masterKeySealed(tenantId)) return null;
  const raw = testSecrets ? testSecrets.crm ?? null : readRoninCrmVaultSecret(tenantId, purpose);
  const config = raw ? parseMcpServerConfig(raw) : null;
  if (!config || !MASTER_TOKEN_SHAPE.test(bearerOf(config))) return null;
  let origin: string;
  try { origin = new URL(config.serverUrl).origin; } catch { return null; }
  return { ...config, serverUrl: `${origin}${SEAT_PATH[seat]}` };
}

/** The ronin-crm slot changed (the master key was added or replaced): every seat may now be live. */
export function noteCrmKeyChangedForSeats(): void {
  released.clear();
  for (const seat of Object.keys(RONIN_SEATS) as RoninSeatId[]) {
    for (const l of changeListeners) { try { l(seat); } catch { /* a listener never breaks a seal */ } }
  }
}

/** The sealed config JSON (audited once per credential version and purpose), or null. Never logged. */
export function readSeatSecret(seat: RoninSeatId, tenantId: string = roninCrmOwnerTenant(), purpose = 'connector-transport'): string | null {
  if (testSecrets) return testSecrets[seat] ?? null;
  if (tenantId !== roninCrmOwnerTenant()) return null;
  const live = liveSeatCredential(seat, tenantId);
  if (!live) return null;
  const key = `${live.id}:${live.updatedAt}:${purpose}`;
  const hit = released.get(key);
  if (hit !== undefined) return hit;
  try {
    const secret = getCredentialForInjection({ service: live.service, account: tenantId, actorId: `ronin-seat-${seat}`, purpose }).secret;
    for (const k of released.keys()) if (k.startsWith(`${live.id}:`)) released.delete(k);
    released.set(key, secret);
    return secret;
  } catch { return null; }
}

/** The seat's MCP config, only when the sealed token is still this seat's shape (a stray value is never used). With no
 *  token of its own, the master key from the ronin-crm slot, re-pointed at this seat's path. Either way bound to the lock. */
export function seatConfig(seat: RoninSeatId, tenantId?: string, env: NodeJS.ProcessEnv = process.env): McpServerConfig | null {
  const tenant = tenantId ?? roninCrmOwnerTenant();
  if (!ownSeatSealed(seat, tenant)) {
    const master = masterSeatConfig(seat, tenant);
    return master ? bindCrmConfigToLock(master, SEAT_PATH[seat], env) : null;
  }
  const raw = readSeatSecret(seat, tenantId);
  const config = raw ? parseMcpServerConfig(raw) : null;
  if (!config) return null;
  return validateSeatToken(seat, bearerOf(config)).ok ? bindCrmConfigToLock(config, SEAT_PATH[seat], env) : null;
}

const changeListeners = new Set<(seat: RoninSeatId) => void>();
export function onSeatChanged(listener: (seat: RoninSeatId) => void): () => void { changeListeners.add(listener); return () => changeListeners.delete(listener); }

// ── Transport ───────────────────────────────────────────────────────────────────────────────────────────────────────

let testCallers: Partial<Record<RoninSeatId, McpToolCaller>> | null = null;
let testFetch: typeof fetch | null = null;
/** Test hook: fake MCP callers per seat and a fake fetch for the dock / heartbeat calls. */
export function __setSeatTransportForTests(callers: Partial<Record<RoninSeatId, McpToolCaller>> | null, fetchImpl: typeof fetch | null = null): void { testCallers = callers; testFetch = fetchImpl; }

/** An MCP caller for the seat (the network policy's 'crm' channel checked on every call), or null when not sealed. */
/** The seat's caller pointed at another endpoint on the same CRM (same bearer, same network policy). Only on the
 *  origin the token was sealed for: any other origin gets no caller. */
export function seatCallerAt(seat: RoninSeatId, serverUrl: string, env: NodeJS.ProcessEnv = process.env): McpToolCaller | null {
  if (testCallers) return isSeatConfigured(seat) ? testCallers[seat] ?? null : null;
  const config = seatConfig(seat, undefined, env);
  if (!config) return null;
  if (serverUrl === config.serverUrl) return seatCaller(seat, env);
  if (!onSealedOrigin(serverUrl, config.serverUrl)) return null;
  const at = { ...config, serverUrl };
  const client = new GenericMcpConnector(at);
  return {
    callTool: async (tool, args) => { assertOutboundChannelAllowed('crm', at.serverUrl, env); return client.callTool(tool, args); },
    listTools: async () => { assertOutboundChannelAllowed('crm', at.serverUrl, env); return client.listTools(); },
  };
}

let testServerUrls: Partial<Record<RoninSeatId, string>> | null = null;
export function __setSeatServerUrlForTests(urls: Partial<Record<RoninSeatId, string>> | null): void { testServerUrls = urls; }
/** The MCP endpoint a seat's caller talks to (the sealed config's serverUrl), or null when the seat is not set. */
export function seatServerUrl(seat: RoninSeatId, env: NodeJS.ProcessEnv = process.env): string | null {
  if (testCallers) return isSeatConfigured(seat) ? testServerUrls?.[seat] ?? RONIN_SEATS[seat].serverUrl : null;
  return seatConfig(seat, undefined, env)?.serverUrl ?? null;
}

export function seatCaller(seat: RoninSeatId, env: NodeJS.ProcessEnv = process.env): McpToolCaller | null {
  if (testCallers) return isSeatConfigured(seat) ? testCallers[seat] ?? null : null;
  const config = seatConfig(seat, undefined, env);
  if (!config) return null;
  const client = new GenericMcpConnector(config);
  return {
    callTool: async (tool, args) => { assertOutboundChannelAllowed('crm', config.serverUrl, env); return client.callTool(tool, args); },
    listTools: async () => { assertOutboundChannelAllowed('crm', config.serverUrl, env); return client.listTools(); },
  };
}

export interface SeatHttpResult { ok: boolean; status: number; json: unknown; error?: string }

/** One bearer HTTP call for a seat (dock, undock, status, heartbeat). Never follows a redirect; never logs the token.
 *  The token goes only to the origin its config was sealed for (never one taken from the URL being called). */
export async function seatHttp(seat: RoninSeatId, url: string | null, init: { method: 'GET' | 'POST'; body?: unknown; timeoutMs?: number } , env: NodeJS.ProcessEnv = process.env): Promise<SeatHttpResult> {
  const config = testCallers ? { serverUrl: testServerUrls?.[seat] ?? RONIN_SEATS[seat].serverUrl, headers: { Authorization: 'Bearer test' } } : seatConfig(seat, undefined, env);
  if (!config || (testCallers && !isSeatConfigured(seat))) return { ok: false, status: 0, json: null, error: 'SEAT_NOT_CONFIGURED' };
  if (!url || !onSealedOrigin(url, config.serverUrl)) return { ok: false, status: 0, json: null, error: 'SEAT_URL_NOT_ALLOWED' };
  try {
    if (!testFetch) assertOutboundChannelAllowed('crm', url, env);
    const r = await (testFetch ?? fetch)(url, {
      method: init.method,
      headers: { Authorization: String(config.headers?.Authorization ?? ''), ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      redirect: 'manual',
      signal: AbortSignal.timeout(init.timeoutMs ?? 15_000),
    });
    const json = await r.json().catch(() => null);
    return { ok: r.ok, status: r.status, json };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, status: 0, json: null, error: message.replace(/ronin_[a-z]+_[0-9a-f]{8,}/gi, '[token]').slice(0, 160) };
  }
}

// ── Live probes (the key handoff's "connect and test"): each one READS, never approves, docks or beats ─────────────

export interface SeatProbeOutcome { verdict: 'ok' | 'blocked' | 'error'; latencyMs: number; dimension: 'transport' | 'auth' | 'scope'; error?: string; scopesVerified?: string[] }

const httpVerdict = (status: number, latencyMs: number): SeatProbeOutcome =>
  status === 401 ? { verdict: 'blocked', latencyMs, dimension: 'auth', error: 'authentication rejected (401)' }
    : status === 403 ? { verdict: 'blocked', latencyMs, dimension: 'scope', error: 'insufficient scope / forbidden (403)' }
      : { verdict: 'error', latencyMs, dimension: 'transport', error: `unexpected HTTP ${status}` };

/** approver: tools/list carries list_pending_approvals + approve_item. seeker: GET /api/seeker/status. local: get_kronos_forecasts. */
export async function probeSeat(seat: RoninSeatId, tenantId: string): Promise<SeatProbeOutcome> {
  const started = Date.now();
  const ms = () => Date.now() - started;
  if (tenantId !== roninCrmOwnerTenant()) return { verdict: 'blocked', latencyMs: 0, dimension: 'auth', error: 'RONIN_SEAT_OWNER_TENANT_ONLY' };
  try {
    if (seat === 'seeker') {
      const r = await seatHttp('seeker', seekerStatusUrl(), { method: 'GET' });
      if (r.ok) return { verdict: 'ok', latencyMs: ms(), dimension: 'transport', scopesVerified: ['seeker:read'] };
      return r.status ? httpVerdict(r.status, ms()) : { verdict: 'error', latencyMs: ms(), dimension: 'transport', error: r.error ?? 'SEEKER_PROBE_FAILED' };
    }
    const caller = seatCaller(seat);
    if (!caller) return { verdict: 'error', latencyMs: ms(), dimension: 'auth', error: 'RONIN_SEAT_CREDENTIAL_UNREADABLE' };
    if (seat === 'approver') {
      const listed = caller.listTools ? await caller.listTools() : null;
      if (!listed?.ok) {
        const status = /^MCP_HTTP_(\d{3})$/.exec(listed?.error ?? '')?.[1];
        return status ? httpVerdict(Number(status), ms()) : { verdict: 'error', latencyMs: ms(), dimension: 'transport', error: 'APPROVER_TOOLS_LIST_FAILED' };
      }
      const names = new Set(listed.tools.map((t) => t.name));
      return names.has('list_pending_approvals') && names.has('approve_item')
        ? { verdict: 'ok', latencyMs: ms(), dimension: 'transport', scopesVerified: ['station:delegate', 'copy_desk:approve'] }
        : { verdict: 'blocked', latencyMs: ms(), dimension: 'scope', error: 'The CRM does not offer the approver tools to this token.' };
    }
    const called = await caller.callTool('get_kronos_forecasts', {});
    if (!called.ok) {
      const status = /^MCP_HTTP_(\d{3})$/.exec(called.error ?? '')?.[1];
      return status ? httpVerdict(Number(status), ms()) : { verdict: 'error', latencyMs: ms(), dimension: 'transport', error: 'CAPITAL_PROBE_FAILED' };
    }
    if (called.isError) return { verdict: 'blocked', latencyMs: ms(), dimension: 'scope', error: 'The CRM refused the read (the token lacks capital:read).' };
    return { verdict: 'ok', latencyMs: ms(), dimension: 'transport', scopesVerified: ['capital:read'] };
  } catch {
    return { verdict: 'error', latencyMs: ms(), dimension: 'transport', error: 'RONIN_SEAT_PROBE_FAILED' };
  }
}
