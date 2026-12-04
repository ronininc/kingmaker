import { execFile } from 'node:child_process';
import type { ConnectorAdapterId, ConnectorCredentialStatus, ConnectorProposal } from './connector-orchestration-runtime.js';
import { listManagedSecretMetadata, readManagedSecret } from './control-plane/secrets-layer.js';
import { assertNoBiometricEgress } from './egress-firewall.js';
import type { OutboundChannel } from './network-policy.js';
import { authorizeCloverWrite, type CloverWriteOperation, type WriteAuthorization } from '../connectors/clover-write-lane.js';
import { resolveCloverEnvironment, isCloverEnvironmentError } from '../connectors/clover-environment.js';
import type { CloverReadOnlySnapshot } from '../connectors/clover-readonly-connector.js';
import { parseCloverItemsToSnapshot } from '../connectors/clover-snapshot-runtime.js';
import { DEFAULT_POLICY, defaultResolver, defaultTransport, screenResolvedAddresses, screenUrl, type Resolver, type Transport } from './native-web-fetch.js';
import { GenericMcpConnector, parseMcpServerConfig } from './generic-mcp-connector.js';
import { assertMcpHttpDestinationAllowed } from './mcp/http-transport.js';

// ── Governed-write resilience bounds: TIMEOUT + CIRCUIT BREAKER ─────────────────
//
// Every governed connector WRITE/READ leaves through executeConnectorTransport().
// Two strictly ADDITIVE bounds harden that funnel without changing what any write
// does, and without removing or loosening any existing safeguard:
//
//   • TIMEOUT — each provider fetch below is capped with AbortSignal.timeout (the
//     idiom already used across the runtime). A hung or black-holed provider now
//     aborts and fails CLOSED after the deadline instead of holding a governed
//     write open indefinitely. (The http_read lane is already bounded by
//     DEFAULT_POLICY.timeoutMs through its SSRF-pinned transport and is unchanged.)
//   • CIRCUIT BREAKER — repeated TRANSPORT-LEVEL failures (a thrown network error or
//     a timeout abort) for one (tenant, adapter) trip a breaker that SHORT-CIRCUITS
//     further writes for a cooldown and returns a fail-closed result WITHOUT touching
//     the provider. It counts ONLY thrown/timed-out transport errors — never a
//     provider's own HTTP verdict, and never a governance BLOCKED refusal (those are
//     correct outcomes the caller must still see) — and any EXECUTED write resets it.
//     It is a pause/cap only: it can never cause a write to happen, only defer one.
export const CONNECTOR_TRANSPORT_TIMEOUT_MS = 30_000;
const CONNECTOR_BREAKER_THRESHOLD = 5;         // consecutive transport failures before the breaker opens
const CONNECTOR_BREAKER_COOLDOWN_MS = 30_000;  // how long it stays open before a half-open trial

// The active timeout is the production default; a test seam may shorten it so the
// bound is provable without a 30s wait. The runtime never calls the setter.
let _transportTimeoutMs = CONNECTOR_TRANSPORT_TIMEOUT_MS;
export function __setConnectorTransportTimeoutForTests(ms: number | null): void {
  _transportTimeoutMs = ms && ms > 0 ? ms : CONNECTOR_TRANSPORT_TIMEOUT_MS;
}

/** Bounded provider fetch: never overrides a caller-supplied signal, otherwise caps the request. */
async function timedFetch(url: string | URL, init: RequestInit = {}, timeoutMs = _transportTimeoutMs): Promise<Response> {
  if (init.signal) return fetch(url, init);
  return fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
}

interface ConnectorBreakerEntry { failures: number; openUntil: number; }
const _connectorBreakers = new Map<string, ConnectorBreakerEntry>();
const breakerKey = (tenantId: string, adapterId: string): string => `${tenantId}::${adapterId}`;

/** Whether the breaker for (tenant, adapter) is currently open (governed writes short-circuited). */
export function connectorBreakerOpen(tenantId: string, adapterId: string, now: number = Date.now()): boolean {
  const entry = _connectorBreakers.get(breakerKey(tenantId, adapterId));
  return !!entry && entry.openUntil > now;
}
/** Milliseconds until an open breaker will allow a half-open trial (0 when closed). */
export function connectorBreakerCooldownRemaining(tenantId: string, adapterId: string, now: number = Date.now()): number {
  const entry = _connectorBreakers.get(breakerKey(tenantId, adapterId));
  return entry && entry.openUntil > now ? entry.openUntil - now : 0;
}
function recordConnectorTransportFailure(tenantId: string, adapterId: string, now: number = Date.now()): void {
  const key = breakerKey(tenantId, adapterId);
  const entry = _connectorBreakers.get(key) ?? { failures: 0, openUntil: 0 };
  entry.failures += 1;
  if (entry.failures >= CONNECTOR_BREAKER_THRESHOLD) entry.openUntil = now + CONNECTOR_BREAKER_COOLDOWN_MS;
  _connectorBreakers.set(key, entry);
}
function recordConnectorTransportSuccess(tenantId: string, adapterId: string): void {
  _connectorBreakers.delete(breakerKey(tenantId, adapterId));
}
/** Test-only reset of every connector transport breaker. Never used by the runtime. */
export function __resetConnectorTransportBreakers(): void { _connectorBreakers.clear(); }

export interface ConnectorTransportResult {
  providerTransportExecuted: boolean;
  state: 'EXECUTED' | 'CONFIG_REQUIRED' | 'FAILED' | 'BLOCKED';
  output: Record<string, unknown> | null;
  summary: string;
  rollbackHint: string;
  nativeInternetUsed: boolean;
  secretStored: false;
}

const fail = (state: ConnectorTransportResult['state'], summary: string): ConnectorTransportResult => ({
  providerTransportExecuted: false,
  state,
  output: null,
  summary,
  rollbackHint: 'No provider mutation was performed; operator can repair configuration and retry from the audited proposal.',
  nativeInternetUsed: false,
  secretStored: false,
});

function envSecret(secretReference: string | null): string | null {
  if (!secretReference?.startsWith('env:')) return null;
  return process.env[secretReference.slice(4)] ?? null;
}

function sealedReference(secretReference: string | null): { scope: string; secretType: string } | null {
  if (!secretReference?.startsWith('sealed:')) return null;
  const separator = secretReference.lastIndexOf(':');
  if (separator <= 'sealed:'.length) return null;
  return { scope: secretReference.slice('sealed:'.length, separator), secretType: secretReference.slice(separator + 1) };
}

// True only if the registered secret reference actually resolves to a non-empty
// value at execution time. Readiness must use this so a typo'd/missing env ref
// is reported CONFIG_REQUIRED instead of READY (readiness must match execution).
export function isSecretReferenceResolvable(secretReference: string | null): boolean {
  if (envSecret(secretReference)) return true;
  const sealed = sealedReference(secretReference);
  if (!sealed) return false;
  try {
    return listManagedSecretMetadata(sealed.scope)
      .some((record) => record.scope === sealed.scope && record.secretType === sealed.secretType && !record.revokedAt);
  } catch {
    // Readiness is a read surface. If governed storage is unavailable, fail closed to
    // CONFIG_REQUIRED rather than throwing away the entire readiness board.
    return false;
  }
}


function resolveSecret(secretReference: string | null, actorId: string): string | null {
  const fromEnvironment = envSecret(secretReference);
  if (fromEnvironment) return fromEnvironment;
  const sealed = sealedReference(secretReference);
  if (!sealed) return null;
  return readManagedSecret({ ...sealed, actorId }).clearText;
}

function parseJsonSecret<T>(value: string): T | null {
  try { return JSON.parse(value) as T; } catch { return null; }
}

function rawEmail(payload: Record<string, unknown>): string {
  const to = String(payload.to ?? '');
  const subject = String(payload.subject ?? 'Solomon governed draft');
  const body = String(payload.body ?? payload.text ?? '');
  const from = payload.from ? `From: ${String(payload.from)}\r\n` : '';
  return Buffer.from(`${from}To: ${to}\r\nSubject: ${subject}\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}`).toString('base64url');
}

async function postJson(url: string, headers: Record<string, string>, body: unknown): Promise<ConnectorTransportResult> {
  const response = await timedFetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const text = await response.text();
  return {
    providerTransportExecuted: response.ok,
    state: response.ok ? 'EXECUTED' : 'FAILED',
    output: { status: response.status, body: text.slice(0, 2000) },
    summary: response.ok ? 'Provider transport accepted the native-network request.' : `Provider transport failed with HTTP ${response.status}.`,
    rollbackHint: 'Use provider audit console plus Solomon rollback plan before assuming the mutation is reversible.',
    nativeInternetUsed: true,
    secretStored: false,
  };
}

async function providerJson(input: { url: string; method: 'POST' | 'PATCH' | 'PUT' | 'DELETE'; token: string; body?: unknown; successSummary: string; rollbackHint: string }): Promise<ConnectorTransportResult> {
  const response = await timedFetch(input.url, {
    method: input.method,
    headers: { authorization: `Bearer ${input.token}`, accept: 'application/json', ...(input.body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: input.body === undefined ? undefined : JSON.stringify(input.body),
  });
  const text = await response.text();
  return {
    providerTransportExecuted: true,
    state: response.ok ? 'EXECUTED' : 'FAILED',
    output: { status: response.status, body: text.slice(0, 2000) },
    summary: response.ok ? input.successSummary : `Provider rejected the governed mutation with HTTP ${response.status}.`,
    rollbackHint: input.rollbackHint,
    nativeInternetUsed: true,
    secretStored: false,
  };
}

function payloadText(payload: Record<string, unknown>, key: string): string {
  const result = String(payload[key] ?? '').trim();
  if (!result) throw new Error(`CONNECTOR_PAYLOAD_REQUIRED:${key}`);
  return result;
}

// ── LIVE HTTP/REST READ TRANSPORT ─────────────────────────────────────────────
//
// The first lane in this funnel that PULLS from an arbitrary provider rather than
// pushing to a fixed one. The URL is caller-supplied and therefore attacker-
// influenceable, so it carries the full SSRF defence from native-web-fetch.ts:
// resolve the host ourselves, refuse any address that is not PUBLIC, and PIN the
// socket to the exact validated address so a DNS rebind cannot swing it to loopback
// after the check. Unlike the inbound-only research fetcher this one DOES send the
// operator's bearer credential — so it deliberately does NOT follow redirects: a 3xx
// to another host would leak that credential across origins. A redirect is reported,
// never chased.
//
// The resolver/transport are injectable ONLY so a test can stand in a fake provider
// with no socket. Production always uses the real pinned transport — that pin is the
// whole security property and is never swapped at runtime.
interface HttpReadDependencies { resolver: Resolver; transport: Transport; }
let httpReadDependencies: HttpReadDependencies = { resolver: defaultResolver, transport: defaultTransport };
export function __setHttpReadTransportForTests(deps: Partial<HttpReadDependencies>): void { httpReadDependencies = { ...httpReadDependencies, ...deps }; }
export function __resetHttpReadTransportForTests(): void { httpReadDependencies = { resolver: defaultResolver, transport: defaultTransport }; }

interface HttpReadCredential { token: string; allowedHosts?: string[]; }

function parseHttpReadSecret(secret: string): HttpReadCredential | null {
  const trimmed = secret.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith('{')) {
    const parsed = parseJsonSecret<{ token?: string; bearer?: string; apiKey?: string; allowedHosts?: unknown }>(trimmed);
    const token = String(parsed?.token ?? parsed?.bearer ?? parsed?.apiKey ?? '').trim();
    if (!token) return null;
    const allowedHosts = Array.isArray(parsed?.allowedHosts)
      ? parsed!.allowedHosts.map((host) => String(host).trim().toLowerCase()).filter(Boolean)
      : undefined;
    return { token, allowedHosts };
  }
  return { token: trimmed };
}

/** True when an http_read secretReference resolves to a credential WITH a non-empty allowedHosts binding.
 *  governedHttpRead refuses an unbound bearer, so an unbound http_read credential is not invocable and must
 *  never surface as a configured/LIVE lane in readiness — that would advertise a connector that can't run. */
export function isHttpReadCredentialHostBound(secretReference: string | null, actorId = 'connector-readiness'): boolean {
  const secret = resolveSecret(secretReference, actorId);
  if (!secret) return false;
  const parsed = parseHttpReadSecret(secret);
  return !!parsed && Array.isArray(parsed.allowedHosts) && parsed.allowedHosts.length > 0;
}

async function governedHttpRead(payload: Record<string, unknown>, secret: string): Promise<ConnectorTransportResult> {
  const credential = parseHttpReadSecret(secret);
  if (!credential) return fail('CONFIG_REQUIRED', 'HTTP read credential must be a bearer token (or JSON with a "token"); no request was issued.');
  const rawUrl = String(payload.url ?? '').trim();
  if (!rawUrl) return fail('BLOCKED', 'HTTP read requires an explicit "url" in the approved proposal payload; no request was issued.');

  // 1. Shape screen (scheme/port/no-userinfo), before any DNS. Pure, side-effect free.
  const screened = screenUrl(rawUrl);
  if (!screened.ok) return fail('BLOCKED', `HTTP read refused the target URL (${screened.code}): ${screened.reason}`);
  const url = screened.url;

  // Optional query parameters append to the already-screened URL (never spliced into
  // the host), so they cannot be used to re-point the request at another origin.
  if (payload.query && typeof payload.query === 'object') {
    for (const [key, value] of Object.entries(payload.query as Record<string, unknown>)) {
      if (value !== undefined && value !== null) url.searchParams.append(key, String(value));
    }
  }

  // 2. Resolve + classify + PIN FIRST. Every encoding trick collapses at the resolved IP; a non-PUBLIC
  //    address is Solomon itself or the local network and is refused — including a loopback/private LITERAL
  //    host, which is an SSRF verdict independent of any credential binding.
  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await httpReadDependencies.resolver(url.hostname);
  } catch (error) {
    return fail('FAILED', `HTTP read could not resolve "${url.hostname}": ${error instanceof Error ? error.message : String(error)}`);
  }
  const addressVerdict = screenResolvedAddresses(url.hostname, addresses);
  if (!addressVerdict.ok) return fail('BLOCKED', `HTTP read refused the target address (${addressVerdict.code}): ${addressVerdict.reason}`);

  // 3. THEN REQUIRE a non-empty host binding. The SSRF screen only proves the destination is public, not
  //    that it is the provider the bearer belongs to; an http_read credential with no allowedHosts (plain
  //    token form, or JSON that omits it) must never be sendable to an arbitrary approved URL, so an unbound
  //    bearer cannot be leaked to any public host that controls payload.url. (Both gates precede the fetch,
  //    so the bearer never leaves regardless of order.)
  if (!Array.isArray(credential.allowedHosts) || credential.allowedHosts.length === 0) {
    return fail('BLOCKED', "This http_read credential has no allowed-hosts binding; an unbound bearer could be sent to any public host. Enroll the provider host(s) on the credential before using it.");
  }
  if (!credential.allowedHosts.includes(url.hostname.toLowerCase())) {
    return fail('BLOCKED', `HTTP read target host "${url.hostname}" is not in the credential's allowed-hosts list; the bearer is only valid for the enrolled hosts.`);
  }

  // 3. Fetch, pinned to the validated address.
  let response;
  try {
    response = await httpReadDependencies.transport({
      url,
      pinnedAddress: addressVerdict.pinned.address,
      pinnedFamily: addressVerdict.pinned.family,
      headers: {
        authorization: `Bearer ${credential.token}`,
        accept: 'application/json, text/plain, text/*;q=0.9, */*;q=0.1',
        'user-agent': DEFAULT_POLICY.userAgent,
        // identity encoding sidesteps decompression bombs entirely.
        'accept-encoding': 'identity',
      },
      policy: DEFAULT_POLICY,
    });
  } catch (error) {
    return fail('FAILED', `HTTP read transport failed for ${url.toString()}: ${error instanceof Error ? error.message : String(error)}`);
  }

  // A credentialed read never chases a redirect: following a 3xx would carry the
  // bearer to whatever host the provider named, across origins.
  if (response.status >= 300 && response.status < 400) {
    return { providerTransportExecuted: false, state: 'FAILED', output: { status: response.status, location: response.headers['location'] ?? null }, summary: `HTTP read received a ${response.status} redirect; the governed read does not follow redirects, so the bearer is never sent to the redirect target.`, rollbackHint: 'Reads make no change; nothing to roll back.', nativeInternetUsed: true, secretStored: false };
  }

  const ok = response.status >= 200 && response.status < 300;
  return {
    providerTransportExecuted: ok,
    state: ok ? 'EXECUTED' : 'FAILED',
    output: { status: response.status, contentType: response.headers['content-type'] ?? '', body: response.body.slice(0, DEFAULT_POLICY.maxBytes), truncated: response.truncated, resolvedIp: addressVerdict.pinned.address, byteLength: response.byteLength },
    summary: ok ? `Governed HTTP read returned HTTP ${response.status} from ${url.hostname} over an SSRF-pinned connection.` : `Governed HTTP read failed with HTTP ${response.status} from ${url.hostname}.`,
    rollbackHint: 'Reads make no change; nothing to roll back.',
    nativeInternetUsed: true,
    secretStored: false,
  };
}

// Cloudflare KV values can be up to 25MiB on the provider side, but a governed
// connector write is bounded far tighter: this transport exists for small,
// reviewable operational values (feature flags, routing config, small
// documents) — not as a bulk object-storage upload path. A caller that needs
// to move large payloads belongs on the R2 object transport, not this one.
const CLOUDFLARE_KV_WRITE_VALUE_MAX_CHARS = 10_000;

async function cloudflareRead(url: string, token: string, successSummary: string): Promise<ConnectorTransportResult> {
  const response = await timedFetch(url, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json' } });
  const text = await response.text();
  return {
    providerTransportExecuted: response.ok,
    state: response.ok ? 'EXECUTED' : 'FAILED',
    output: { status: response.status, body: text.slice(0, 4000) },
    summary: response.ok ? successSummary : `Cloudflare read failed with HTTP ${response.status}.`,
    rollbackHint: 'Reads make no change; nothing to roll back.',
    nativeInternetUsed: true,
    secretStored: false,
  };
}

async function cloudflareWriteKvValue(url: string, token: string, value: string): Promise<ConnectorTransportResult> {
  const response = await timedFetch(url, { method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'text/plain' }, body: value });
  const text = await response.text();
  return {
    providerTransportExecuted: response.ok,
    state: response.ok ? 'EXECUTED' : 'FAILED',
    output: { status: response.status, body: text.slice(0, 4000) },
    summary: response.ok ? 'Cloudflare KV accepted the governed value write.' : `Cloudflare KV write failed with HTTP ${response.status}.`,
    rollbackHint: 'Restore the prior value from the target-state receipt, or delete the newly written key if it did not previously exist.',
    nativeInternetUsed: true,
    secretStored: false,
  };
}

/**
 * Create a NEW Google Doc in the operator's account: documents.create with the exact title, then —
 * only when body text was proposed — one batchUpdate insertText at index 1 (the start of the empty
 * body). Two provider calls, one governed operation: if the create succeeds but the text insert is
 * rejected, the result is FAILED but still carries the created documentId/URL, so the operator can
 * see (or delete) the empty doc rather than it being silently orphaned.
 */
async function createGoogleDocument(payload: Record<string, unknown>, token: string): Promise<ConnectorTransportResult> {
  const title = payloadText(payload, 'title').slice(0, 250);
  const bodyText = String(payload.body ?? payload.text ?? '').trim().slice(0, 50_000);
  const headers = { authorization: `Bearer ${token}`, accept: 'application/json', 'content-type': 'application/json' };
  const created = await timedFetch('https://docs.googleapis.com/v1/documents', { method: 'POST', headers, body: JSON.stringify({ title }) });
  const createdText = await created.text();
  if (!created.ok) {
    return { providerTransportExecuted: true, state: 'FAILED', output: { status: created.status, body: createdText.slice(0, 2000) }, summary: `Google Docs rejected the document create with HTTP ${created.status}.`, rollbackHint: 'No document was created; nothing to roll back.', nativeInternetUsed: true, secretStored: false };
  }
  let documentId = '';
  try { documentId = String((JSON.parse(createdText) as { documentId?: unknown }).documentId ?? '').trim(); } catch { /* handled below */ }
  if (!documentId) {
    return { providerTransportExecuted: true, state: 'FAILED', output: { status: created.status, body: createdText.slice(0, 2000) }, summary: 'Google Docs answered the create without a documentId; the result cannot be verified.', rollbackHint: 'Check Google Drive for an untitled/new document and delete it if present.', nativeInternetUsed: true, secretStored: false };
  }
  const documentUrl = `https://docs.google.com/document/d/${encodeURIComponent(documentId)}/edit`;
  const rollbackHint = `Delete the newly created document ${documentId} (Google Drive trash) to undo.`;
  if (!bodyText) {
    return { providerTransportExecuted: true, state: 'EXECUTED', output: { status: created.status, documentId, documentUrl, title, textInserted: false }, summary: `Google Docs created "${title}".`, rollbackHint, nativeInternetUsed: true, secretStored: false };
  }
  const inserted = await timedFetch(`https://docs.googleapis.com/v1/documents/${encodeURIComponent(documentId)}:batchUpdate`, {
    method: 'POST', headers, body: JSON.stringify({ requests: [{ insertText: { location: { index: 1 }, text: bodyText } }] }),
  });
  const insertedText = await inserted.text();
  return {
    providerTransportExecuted: true,
    state: inserted.ok ? 'EXECUTED' : 'FAILED',
    output: { status: inserted.status, documentId, documentUrl, title, textInserted: inserted.ok, ...(inserted.ok ? {} : { body: insertedText.slice(0, 2000) }) },
    summary: inserted.ok ? `Google Docs created "${title}" with the proposed text.` : `Google Docs created "${title}" but rejected the text insert with HTTP ${inserted.status}; the document exists and is empty.`,
    rollbackHint,
    nativeInternetUsed: true,
    secretStored: false,
  };
}

async function executeGoogleWorkspaceMutation(proposal: ConnectorProposal, token: string): Promise<ConnectorTransportResult> {
  const payload = proposal.payload;
  const operation = `${proposal.providerServiceId}.${proposal.providerActionId}`;
  const encoded = (value: string) => encodeURIComponent(value);
  if (operation === 'gmail.sendMessage') {
    const message = payload.raw ? payload : { raw: rawEmail(payload) };
    return providerJson({ url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send', method: 'POST', token, body: message, successSummary: 'Gmail accepted the authenticated, authorized message.', rollbackHint: 'Email cannot be recalled reliably; send an audited corrective message if necessary.' });
  }
  if (operation === 'gmail.bulkModifyMessages') {
    return providerJson({ url: 'https://gmail.googleapis.com/gmail/v1/users/me/messages/batchModify', method: 'POST', token, body: { ids: Array.isArray(payload.messageIds) ? payload.messageIds.slice(0, 1000) : [], addLabelIds: payload.addLabelIds ?? [], removeLabelIds: payload.removeLabelIds ?? [] }, successSummary: 'Gmail accepted the bounded batch modification.', rollbackHint: 'Reverse the exact label diff using the proposal target-state receipt.' });
  }
  if (operation.startsWith('google_calendar.')) {
    const calendarId = encoded(String(payload.calendarId ?? 'primary'));
    const eventId = proposal.providerActionId === 'createEvent' ? '' : `/${encoded(payloadText(payload, 'eventId'))}`;
    const method = proposal.providerActionId === 'createEvent' ? 'POST' : proposal.providerActionId === 'updateEvent' ? 'PATCH' : 'DELETE';
    return providerJson({ url: `https://www.googleapis.com/calendar/v3/calendars/${calendarId}/events${eventId}`, method, token, body: method === 'DELETE' ? undefined : (payload.event ?? payload.body ?? {}), successSummary: `Google Calendar accepted ${proposal.providerActionId}.`, rollbackHint: proposal.providerActionId === 'deleteEvent' ? 'Recreate the event from the immutable target-state receipt.' : 'Restore the prior event snapshot or delete the newly created event.' });
  }
  if (operation.startsWith('google_contacts.')) {
    const resourceName = payloadText(payload, 'resourceName').split('/').map(encoded).join('/');
    const deleting = proposal.providerActionId === 'deleteContact';
    const fields = encoded(String(payload.updatePersonFields ?? 'names,emailAddresses,phoneNumbers,organizations'));
    return providerJson({ url: deleting ? `https://people.googleapis.com/v1/${resourceName}:deleteContact` : `https://people.googleapis.com/v1/${resourceName}:updateContact?updatePersonFields=${fields}`, method: deleting ? 'DELETE' : 'PATCH', token, body: deleting ? undefined : (payload.person ?? payload.body ?? {}), successSummary: `Google Contacts accepted ${proposal.providerActionId}.`, rollbackHint: 'Restore the contact from the immutable target-state receipt.' });
  }
  if (operation.startsWith('google_drive.')) {
    if (proposal.providerActionId === 'bulkModifyFiles') return fail('BLOCKED', 'The bulk Drive transport needs an explicit bounded operation list; no generic endpoint or arbitrary URL is permitted.');
    const creating = proposal.providerActionId === 'createFile';
    const deleting = proposal.providerActionId === 'deleteFile';
    const fileId = creating ? '' : `/${encoded(payloadText(payload, 'fileId'))}`;
    return providerJson({ url: `https://www.googleapis.com/drive/v3/files${fileId}`, method: creating ? 'POST' : deleting ? 'DELETE' : 'PATCH', token, body: deleting ? undefined : (payload.metadata ?? payload.body ?? {}), successSummary: `Google Drive accepted ${proposal.providerActionId}.`, rollbackHint: deleting ? 'Restore from the retained source or provider trash when available.' : 'Restore the prior metadata/content snapshot or delete the newly created file.' });
  }
  if (operation === 'google_docs.createDocument') return createGoogleDocument(payload, token);
  if (operation === 'google_docs.updateDocument') {
    return providerJson({ url: `https://docs.googleapis.com/v1/documents/${encoded(payloadText(payload, 'documentId'))}:batchUpdate`, method: 'POST', token, body: { requests: Array.isArray(payload.requests) ? payload.requests.slice(0, 100) : [] }, successSummary: 'Google Docs accepted the bounded batch update.', rollbackHint: 'Apply the inverse request set generated from the retained document revision.' });
  }
  if (operation === 'google_sheets.updateValues') {
    const spreadsheetId = encoded(payloadText(payload, 'spreadsheetId'));
    const range = encoded(payloadText(payload, 'range'));
    const valueInputOption = encoded(String(payload.valueInputOption ?? 'USER_ENTERED'));
    return providerJson({ url: `https://sheets.googleapis.com/v4/spreadsheets/${spreadsheetId}/values/${range}?valueInputOption=${valueInputOption}`, method: 'PUT', token, body: { range: payload.range, majorDimension: payload.majorDimension ?? 'ROWS', values: Array.isArray(payload.values) ? payload.values.slice(0, 1000) : [] }, successSummary: 'Google Sheets accepted the exact bounded range update.', rollbackHint: 'Restore the prior cell range from the immutable target-state receipt.' });
  }
  if (operation === 'google_chat.sendMessage') {
    const parent = payloadText(payload, 'parent').split('/').map(encoded).join('/');
    return providerJson({ url: `https://chat.googleapis.com/v1/${parent}/messages`, method: 'POST', token, body: { text: String(payload.text ?? proposal.naturalLanguageRequest) }, successSummary: 'Google Chat accepted the authenticated, authorized message.', rollbackHint: 'Delete the message where the granted scope supports it or post an audited correction.' });
  }
  return fail('BLOCKED', `No exact Google Workspace transport is registered for ${operation}; arbitrary provider routing is forbidden.`);
}

function runAllowlistedCommand(commandId: string, payload: Record<string, unknown>): Promise<ConnectorTransportResult> {
  const text = String(payload.text ?? '').slice(0, 500);
  const commands: Record<string, string[]> = {
    'node-version': ['--version'],
    pwd: ['-e', 'console.log(process.cwd())'],
    'list-workspace': ['-e', "console.log(require('node:fs').readdirSync(process.cwd()).slice(0, 50).join('\\n'))"],
    echo: ['-e', 'console.log(process.argv.slice(1).join(" "))', text],
  };
  const args = commands[commandId];
  if (!args) return Promise.resolve(fail('BLOCKED', 'OS command is not allowlisted; arbitrary terminal control remains blocked until a governed command policy approves it.'));
  return new Promise((resolve) => {
    execFile(process.execPath, args, { timeout: 8000, windowsHide: true, maxBuffer: 1024 * 64 }, (error, stdout, stderr) => {
      resolve({
        providerTransportExecuted: !error,
        state: error ? 'FAILED' : 'EXECUTED',
        output: { commandId, stdout: String(stdout).trim(), stderr: String(stderr).trim() },
        summary: error ? 'Allowlisted OS command failed locally.' : 'Allowlisted OS command executed locally after proposal approval and operator confirmation.',
        rollbackHint: 'This allowlisted command is read-only or non-persistent; no rollback mutation is required.',
        nativeInternetUsed: false,
        secretStored: false,
      });
    });
  });
}

export async function executeConnectorTransport(input: { adapterId: ConnectorAdapterId; proposal: ConnectorProposal; credential: ConnectorCredentialStatus | null }): Promise<ConnectorTransportResult> {
  // The biometric egress guard runs FIRST and unconditionally — a biometric payload
  // is refused (thrown) before anything else, breaker or not.
  const egressChannel: OutboundChannel = input.adapterId === 'clover' ? 'crm' : 'rest';
  assertNoBiometricEgress(egressChannel, input.proposal, { reason: `connector transport: ${input.adapterId}` });

  const tenantId = String(input.proposal.tenantId ?? '');
  // BREAKER OPEN → fail closed, do not touch the provider.
  if (connectorBreakerOpen(tenantId, input.adapterId)) {
    const seconds = Math.ceil(connectorBreakerCooldownRemaining(tenantId, input.adapterId) / 1000);
    return {
      providerTransportExecuted: false,
      state: 'FAILED',
      output: { breakerOpen: true, cooldownSeconds: seconds },
      summary: `Connector "${input.adapterId}" is in a cooldown after repeated transport failures; this governed write was NOT sent (fail-closed). Retry in ~${seconds}s.`,
      rollbackHint: 'No provider mutation was attempted while the breaker is open; nothing to roll back.',
      nativeInternetUsed: false,
      secretStored: false,
    };
  }

  // Dispatch under the breaker: only a THROWN/timed-out transport error counts as a
  // breaker failure (and is normalized to a fail-closed FAILED result); a provider's
  // own HTTP verdict and any governance BLOCKED refusal pass through untouched, and
  // an EXECUTED write resets the breaker.
  try {
    const result = await dispatchConnectorTransport(input);
    if (result.state === 'EXECUTED') recordConnectorTransportSuccess(tenantId, input.adapterId);
    return result;
  } catch (error) {
    recordConnectorTransportFailure(tenantId, input.adapterId);
    return fail('FAILED', `Connector "${input.adapterId}" transport error (fail-closed): ${error instanceof Error ? error.message : String(error)}`);
  }
}

async function dispatchConnectorTransport(input: { adapterId: ConnectorAdapterId; proposal: ConnectorProposal; credential: ConnectorCredentialStatus | null }): Promise<ConnectorTransportResult> {
  // BIOMETRIC EGRESS is guarded at the FUNNEL, by executeConnectorTransport above —
  // it runs assertNoBiometricEgress unconditionally before this dispatch and before
  // any credential is resolved, so a voiceprint can never leave through Gmail, Clover,
  // Twilio or the generic REST adapter. (The guard had ZERO call sites before it was
  // wired here; the research lanes only got it for free through assertResearchEgressClean.)
  // A voiceprint is irrevocable PII — approving Clover for menu writes is not consent
  // to send a customer's biometric to Clover — so it has no egress lane on any channel.

  if (input.adapterId === 'os_terminal') return runAllowlistedCommand(String(input.proposal.payload.commandId ?? 'node-version'), input.proposal.payload);
  const secret = resolveSecret(input.credential?.secretReference ?? null, `connector-transport:${input.proposal.tenantId}:${input.adapterId}`);
  if (!secret) return fail('CONFIG_REQUIRED', 'Credential secret reference is not resolvable from governed storage; no provider write executed.');

  // Live HTTP/REST READ. Read-only, so it takes no write/execute branch; the biometric
  // egress guard above already ran on the outbound proposal BEFORE this secret resolved.
  if (input.adapterId === 'http_read') return governedHttpRead(input.proposal.payload, secret);

  if ((input.adapterId === 'gmail' || input.adapterId === 'google_chat') && input.proposal.providerServiceId && input.proposal.providerActionId) {
    try { return await executeGoogleWorkspaceMutation(input.proposal, secret); }
    catch (error) { return fail('BLOCKED', error instanceof Error ? error.message : 'GOOGLE_WORKSPACE_MUTATION_INVALID'); }
  }

  if (input.adapterId === 'gmail') {
    const token = secret;
    const payload = input.proposal.payload.raw ? input.proposal.payload : { message: { raw: rawEmail(input.proposal.payload) } };
    const path = input.proposal.actionKind === 'draft' ? 'drafts' : 'messages/send';
    return postJson(`https://gmail.googleapis.com/gmail/v1/users/me/${path}`, { authorization: `Bearer ${token}` }, payload);
  }

  if (input.adapterId === 'google_chat') {
    const webhookUrl = secret;
    return postJson(webhookUrl, {}, { text: String(input.proposal.payload.text ?? input.proposal.naturalLanguageRequest) });
  }

  if (input.adapterId === 'sms_twilio') {
    const cfg = parseJsonSecret<{ accountSid: string; authToken: string; from: string }>(secret);
    if (!cfg?.accountSid || !cfg.authToken || !cfg.from) return fail('CONFIG_REQUIRED', 'Twilio env secret must be JSON with accountSid, authToken, and from; no SMS sent.');
    if (input.proposal.providerActionId === 'bulkSendMessages') return fail('BLOCKED', 'Bulk SMS requires a separately reviewed bounded-recipient campaign transport; the single-message connector will not fan out implicitly.');
    const params = new URLSearchParams({ From: cfg.from, To: String(input.proposal.payload.to ?? ''), Body: String(input.proposal.payload.body ?? '') });
    const response = await timedFetch(`https://api.twilio.com/2010-04-01/Accounts/${cfg.accountSid}/Messages.json`, { method: 'POST', headers: { authorization: `Basic ${Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString('base64')}`, 'content-type': 'application/x-www-form-urlencoded' }, body: params });
    return { providerTransportExecuted: response.ok, state: response.ok ? 'EXECUTED' : 'FAILED', output: { status: response.status, body: (await response.text()).slice(0, 2000) }, summary: response.ok ? 'Twilio accepted the native-network SMS request.' : `Twilio failed with HTTP ${response.status}.`, rollbackHint: 'SMS cannot be recalled; audit and follow-up correction are the rollback path.', nativeInternetUsed: true, secretStored: false };
  }

  if (input.adapterId === 'clover') {
    const cfg = parseJsonSecret<{ token: string; merchantId: string; baseUrl?: string; environment?: string }>(secret);
    if (!cfg?.token || !cfg.merchantId) return fail('CONFIG_REQUIRED', 'Clover env secret must be JSON with token and merchantId; no Clover read/apply executed.');
    // FAIL-CLOSED Clover base resolution via the shared resolver (clover-environment.ts): no silent
    // production default, a sandbox credential can NEVER reach production, and only recognized Clover
    // hosts are allowed. `base` is the versioned API root (…/v3) used for reads, refunds, and writes below.
    const cloverEnv = resolveCloverEnvironment({ baseUrl: cfg.baseUrl, environment: cfg.environment });
    if (isCloverEnvironmentError(cloverEnv)) return fail('CONFIG_REQUIRED', `${cloverEnv.code}: ${cloverEnv.error}`);
    const base = cloverEnv.base;
    if (input.proposal.providerActionId === 'refundPayment') {
      const paymentId = encodeURIComponent(payloadText(input.proposal.payload, 'paymentId'));
      const body = input.proposal.payload.amount === undefined ? {} : { amount: Number(input.proposal.payload.amount) };
      return providerJson({ url: `${base}/merchants/${encodeURIComponent(cfg.merchantId)}/payments/${paymentId}/refunds`, method: 'POST', token: cfg.token, body, successSummary: 'Clover accepted the explicitly authorized refund.', rollbackHint: 'Refunds are financially irreversible; use the audited receipt and a new governed corrective transaction if required.' });
    }
    if (input.proposal.providerActionId === 'bulkModifyInventory') return fail('BLOCKED', 'Bulk Clover inventory modification requires a validated item-by-item target list and snapshot diff; the generic connector will not invent provider operations.');
    // READS return the current item list and change nothing.
    if (input.proposal.actionKind === 'read') {
      const response = await timedFetch(`${base}/merchants/${cfg.merchantId}/items`, { method: 'GET', headers: { authorization: `Bearer ${cfg.token}` } });
      return { providerTransportExecuted: response.ok, state: response.ok ? 'EXECUTED' : 'FAILED', output: { status: response.status, body: (await response.text()).slice(0, 2000) }, summary: response.ok ? 'Clover returned the current item list.' : `Clover read failed with HTTP ${response.status}.`, rollbackHint: 'Reads make no change; nothing to roll back.', nativeInternetUsed: true, secretStored: false };
    }

    // EVERY WRITE GOES THROUGH THE GOVERNED WRITE LANE. The old path took
    // payload.endpoint / payload.body verbatim — no typed operation, no snapshot,
    // no item bound and no authenticated approver — so any caller who could build a
    // proposal could reprice a whole register. That opening is closed here: a
    // Clover write is only ever the typed, snapshot-verified, <=25-item, separately
    // approved set of operations that authorizeCloverWrite() returns a plan for.
    const writePayload = input.proposal.payload as { operations?: unknown; authorization?: WriteAuthorization; snapshot?: CloverReadOnlySnapshot };
    const decision = authorizeCloverWrite({
      operations: Array.isArray(writePayload.operations) ? writePayload.operations as CloverWriteOperation[] : [],
      authorization: writePayload.authorization,
      snapshot: writePayload.snapshot,
    });
    if (!decision.authorized) return fail('BLOCKED', `Clover write refused by the governed write lane (${decision.code}): ${decision.reason}`);
    // The stored snapshot is the targeting receipt, not proof that the register
    // is unchanged now. Re-read immediately before mutation and authorize the
    // exact same operations against that provider state.
    const preflight = await timedFetch(`${base}/merchants/${cfg.merchantId}/items`, { method: 'GET', headers: { authorization: `Bearer ${cfg.token}` } });
    const preflightBody = await preflight.text();
    if (!preflight.ok) return { providerTransportExecuted:false,state:'FAILED',output:{status:preflight.status},summary:`Clover preflight read failed with HTTP ${preflight.status}; nothing was changed.`,rollbackHint:'No write was sent, so no rollback is needed.',nativeInternetUsed:true,secretStored:false };
    const liveSnapshot = parseCloverItemsToSnapshot(preflightBody, { merchantId:cfg.merchantId, merchantName:writePayload.snapshot?.merchantName });
    const liveDecision = authorizeCloverWrite({
      operations: decision.plan.operations,
      authorization: writePayload.authorization,
      snapshot: liveSnapshot,
    });
    if (!liveDecision.authorized) return fail('BLOCKED', `Clover changed after the stored read (${liveDecision.code}): ${liveDecision.reason}`);
    const plan = liveDecision.plan;

    // Governed, bounded, live execution — reached only with the authenticated
    // operator confirmation already bound to the approved proposal, a verified
    // current snapshot, exact connector scope, <=25 items, and a rollback plan.
    const applied: Array<{ endpoint: string; status: number; ok: boolean }> = [];
    for (const item of plan.proposals) {
      const response = await timedFetch(`${base}/merchants/${cfg.merchantId}/${item.endpoint}`, { method: 'POST', headers: { authorization: `Bearer ${cfg.token}`, 'content-type': 'application/json' }, body: JSON.stringify(item.body) });
      applied.push({ endpoint: item.endpoint, status: response.status, ok: response.ok });
      if (!response.ok) return { providerTransportExecuted: false, state: 'FAILED', output: { applied, failedAt: item.endpoint, rollback: plan.rollback }, summary: `Clover rejected ${item.endpoint} (HTTP ${response.status}); remaining changes were NOT sent. Apply the prepared rollback for what did land.`, rollbackHint: `Per-item rollback prepared: ${JSON.stringify(plan.rollback)}`, nativeInternetUsed: true, secretStored: false };
    }
    return { providerTransportExecuted: true, state: 'EXECUTED', output: { applied, appliedCount: plan.operations.length, rollback: plan.rollback }, summary: `Clover applied ${plan.operations.length} governed change(s). ${plan.summary}`, rollbackHint: `Per-item rollback prepared: ${JSON.stringify(plan.rollback)}`, nativeInternetUsed: true, secretStored: false };
  }

  if (input.adapterId === 'mcp_generic') {
    const cfg = parseMcpServerConfig(secret);
    if (!cfg) return fail('CONFIG_REQUIRED', 'MCP env secret must be JSON with a valid http(s) serverUrl; no MCP call executed.');
    // NETWORK POLICY — the 'mcp' outbound channel, exactly like every other channel: a loopback MCP server is
    // always allowed (offline-safe), OFFLINE / SAFE_LOCAL block a remote one, STANDARD needs the channel
    // approved + TLS, and a non-public address (169.254.169.254, LAN) is refused. Nothing leaves before this.
    try { await assertMcpHttpDestinationAllowed(cfg.serverUrl, { channel: 'mcp' }); }
    catch (error) { return fail('BLOCKED', `MCP server refused by the network policy (no request was sent): ${error instanceof Error ? error.message : String(error)}`); }
    // TIMEOUT — the same transport bound as every provider fetch in this funnel. DNS PINNING — the connector's
    // HttpTransport re-runs the destination screen at start and pins every request to the address IT validated
    // (no request re-resolves the hostname), so this pre-screen is a fast refusal, not the only check.
    const connector = new GenericMcpConnector(cfg, { requestTimeoutMs: _transportTimeoutMs, channel: null });
    // BREAKER — a transport-level MCP failure (unreachable, closed, timed out) is THROWN so the funnel counts it;
    // a server's own verdict (HTTP status, JSON-RPC error, isError) is returned as FAILED and never counted.
    const transportFailure = (code: string | null | undefined, error: string | null) => {
      if (code === 'MCP_TRANSPORT_CLOSED' || code === 'MCP_TIMEOUT' || code === 'MCP_CANCELLED') throw new Error(`MCP transport failure (${code}): ${error ?? 'no detail'}`);
    };
    try {
      if (input.proposal.providerActionId === 'listTools') {
        const listing = await connector.listTools();
        if (!listing.ok) {
          if (listing.errorCode === 'MCP_POLICY_BLOCKED') return fail('BLOCKED', `MCP server refused by the network policy: ${listing.error}`);
          transportFailure(listing.errorCode, listing.error);
          return { providerTransportExecuted: true, state: 'FAILED', output: { error: listing.error, errorCode: listing.errorCode ?? null }, summary: `MCP server rejected tools/list: ${listing.error}`, rollbackHint: 'Reads make no change; nothing to roll back.', nativeInternetUsed: true, secretStored: false };
        }
        return { providerTransportExecuted: true, state: 'EXECUTED', output: { tools: listing.tools, toolCount: listing.toolCount }, summary: `MCP server advertised ${listing.toolCount} tool(s).`, rollbackHint: 'Reads make no change; nothing to roll back.', nativeInternetUsed: true, secretStored: false };
      }
      if (input.proposal.providerActionId === 'callTool') {
        let toolName: string;
        try { toolName = payloadText(input.proposal.payload, 'toolName'); }
        catch (error) { return fail('BLOCKED', error instanceof Error ? error.message : 'MCP_CONNECTOR_INVALID'); }
        const toolArguments = input.proposal.payload.toolArguments && typeof input.proposal.payload.toolArguments === 'object' && !Array.isArray(input.proposal.payload.toolArguments)
          ? input.proposal.payload.toolArguments as Record<string, unknown>
          : {};
        const called = await connector.callTool(toolName, toolArguments);
        if (!called.ok && called.errorCode === 'MCP_POLICY_BLOCKED') return fail('BLOCKED', `MCP server refused by the network policy: ${called.error}`);
        if (!called.ok) transportFailure(called.errorCode, called.error);
        if (!called.ok || called.isError) return { providerTransportExecuted: true, state: 'FAILED', output: { toolName, error: called.error, errorCode: called.errorCode ?? null, result: called.result }, summary: `MCP tool "${toolName}" failed: ${called.error ?? 'the tool reported isError'}.`, rollbackHint: 'Tool-specific: consult the MCP server audit log and, if the tool mutated state, issue a compensating governed tool call.', nativeInternetUsed: true, secretStored: false };
        return { providerTransportExecuted: true, state: 'EXECUTED', output: { toolName, result: called.result }, summary: `MCP server executed governed tool "${toolName}".`, rollbackHint: 'Tool-specific: consult the MCP server audit log and, if the tool mutated state, issue a compensating governed tool call.', nativeInternetUsed: true, secretStored: false };
      }
      return fail('BLOCKED', `No exact MCP transport is registered for providerActionId "${input.proposal.providerActionId}"; arbitrary tool routing is forbidden.`);
    } finally {
      await connector.close();
    }
  }

  if (input.adapterId === 'cloudflare') {
    const cfg = parseJsonSecret<{ apiToken: string; accountId: string }>(secret);
    if (!cfg?.apiToken || !cfg.accountId) return fail('CONFIG_REQUIRED', 'Cloudflare env secret must be JSON with apiToken and accountId; no Cloudflare read/write executed.');
    const accountId = encodeURIComponent(cfg.accountId);
    const base = 'https://api.cloudflare.com/client/v4';

    // READS list D1 databases, KV namespaces or R2 buckets and change nothing.
    if (input.proposal.providerActionId === 'listD1Databases') return cloudflareRead(`${base}/accounts/${accountId}/d1/database`, cfg.apiToken, 'Cloudflare returned the current D1 database list.');
    if (input.proposal.providerActionId === 'listKvNamespaces') return cloudflareRead(`${base}/accounts/${accountId}/storage/kv/namespaces`, cfg.apiToken, 'Cloudflare returned the current KV namespace list.');
    if (input.proposal.providerActionId === 'listR2Buckets') return cloudflareRead(`${base}/accounts/${accountId}/r2/buckets`, cfg.apiToken, 'Cloudflare returned the current R2 bucket list.');

    // GOVERNED WRITE: a single, typed, bounded KV key/value write. Reached only
    // through the same propose -> approve -> execute gate as every other
    // adapter — this transport never invents an endpoint or accepts an
    // arbitrary verbatim endpoint/body pair.
    if (input.proposal.providerActionId === 'writeKvValue') {
      const namespaceId = encodeURIComponent(payloadText(input.proposal.payload, 'namespaceId'));
      const key = encodeURIComponent(payloadText(input.proposal.payload, 'key'));
      const value = payloadText(input.proposal.payload, 'value');
      if (value.length > CLOUDFLARE_KV_WRITE_VALUE_MAX_CHARS) return fail('BLOCKED', `Cloudflare KV value exceeds the governed write bound (${CLOUDFLARE_KV_WRITE_VALUE_MAX_CHARS} characters); nothing was written.`);
      return cloudflareWriteKvValue(`${base}/accounts/${accountId}/storage/kv/namespaces/${namespaceId}/values/${key}`, cfg.apiToken, value);
    }

    return fail('BLOCKED', `No exact Cloudflare transport is registered for ${input.proposal.providerActionId}; arbitrary provider routing is forbidden.`);
  }

  return fail('BLOCKED', 'No validated transport registered for adapter.');
}
