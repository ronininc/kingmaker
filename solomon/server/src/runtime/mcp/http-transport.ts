// MCP HUB — Streamable HTTP transport (MCP 2025-03-26 / 2025-06-18).
//
//   • Every JSON-RPC message is one POST with Accept 'application/json, text/event-stream'. The reply is a
//     JSON body or an SSE stream; SSE is parsed incrementally so a server->client request that arrives
//     mid-stream (e.g. sampling/createMessage) is answered while the tool call is still open.
//   • The Mcp-Session-Id from the initialize response is captured and resent; MCP-Protocol-Version is sent
//     on every request after initialize. 202 is the accepted answer to a notification/response.
//   • 404 on an established session -> MCP_SESSION_EXPIRED (the client session re-initializes ONCE).
//   • 401 -> MCP_AUTH_REQUIRED (MCP OAuth is deferred; only a static header credential is supported).
//   • Each request is bounded by AbortSignal.timeout (20 s default); redirects are never followed (the
//     configured headers may carry a bearer).
//   • DELETE on close ends the server-side session. A best-effort GET stream receives server-initiated
//     notifications (tools/list_changed) when the server offers one.
//   • DESTINATION POLICY: loopback is always allowed (offline-safe local servers). Anything else must pass
//     the URL shape screen (screenUrl), must not be a non-public IP literal (169.254.169.254, 10/8, …),
//     must pass assertOutboundChannelAllowed('mcp', …) (OFFLINE/SAFE_LOCAL block it; TLS required), and
//     must resolve only to public addresses. A refusal is MCP_POLICY_BLOCKED and no byte leaves.
//   • DNS PINNING: the hostname is resolved ONCE when the transport starts; every later request of that
//     transport (POST, the GET stream, DELETE — a session can live minutes) connects ONLY to the validated
//     address through a lookup that answers nothing else, with TLS SNI + certificate identity still checked
//     against the real hostname. Letting fetch() re-resolve per request would be DNS rebinding: public on the
//     screen, 169.254.169.254 / 10.x on the connect (native-web-fetch.ts / pinned-http.ts, same doctrine).
import { request as httpRequest, Agent as HttpAgent } from 'node:http';
import { request as httpsRequest, Agent as HttpsAgent } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import type { PinnedAddress } from '../pinned-http.js';
import { classifyAddress, defaultResolver, screenResolvedAddresses, screenUrl, type Resolver } from '../native-web-fetch.js';
import { assertOutboundChannelAllowed, type OutboundChannel } from '../network-policy.js';
import { anySignal, classifyMessage, McpError, SseParser, type JsonRpcMessage } from './jsonrpc.js';
import type { McpTransport, McpTransportDiagnostics } from './types.js';

export const MCP_HTTP_REQUEST_TIMEOUT_MS = 20_000;

/** Loopback hosts: always allowed, in every network mode (a local MCP server never leaves the machine). */
export function isLoopbackHost(hostname: string): boolean {
  const host = String(hostname ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host === '::1') return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

export interface McpDestinationOptions {
  /** Outbound channel to assert for a non-loopback URL. null = the caller already enforced its own channel. */
  channel?: OutboundChannel | null;
  env?: NodeJS.ProcessEnv;
  resolver?: Resolver;
}

/**
 * Screen an MCP HTTP destination BEFORE any request and return the address every connection must use.
 * Order is deterministic: shape -> non-public IP literal -> channel/mode -> DNS resolution screen.
 * `pinned` is null only for a loopback host (never leaves the machine); otherwise it is the validated public
 * address (the IP literal itself, or the first screened DNS answer). Throws MCP_POLICY_BLOCKED on refusal.
 */
export async function resolveMcpHttpDestination(rawUrl: string, options: McpDestinationOptions = {}): Promise<{ url: URL; pinned: PinnedAddress | null }> {
  let url: URL;
  try { url = new URL(String(rawUrl ?? '').trim()); } catch { throw new McpError('MCP_POLICY_BLOCKED', 'The MCP server URL could not be parsed.'); }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new McpError('MCP_POLICY_BLOCKED', `Scheme "${url.protocol}" is not an MCP HTTP transport.`);
  if (url.username || url.password) throw new McpError('MCP_POLICY_BLOCKED', 'Credentials embedded in the URL are refused; configure them as a sealed header instead.');
  if (isLoopbackHost(url.hostname)) return { url, pinned: null };

  const shape = screenUrl(url.toString());
  if (!shape.ok) throw new McpError('MCP_POLICY_BLOCKED', `${shape.code}: ${shape.reason}`);
  const literal = url.hostname.replace(/^\[|\]$/g, '');
  const literalClass = classifyAddress(literal);
  if (literalClass !== 'NOT_AN_IP' && literalClass !== 'PUBLIC') {
    throw new McpError('MCP_POLICY_BLOCKED', `The MCP server address ${literal} is ${literalClass}; only loopback or public hosts are allowed (cloud metadata and LAN addresses are blocked).`);
  }
  const channel = options.channel === undefined ? 'mcp' : options.channel;
  if (channel) {
    try { assertOutboundChannelAllowed(channel, url.toString(), options.env ?? process.env); }
    catch (error) { throw new McpError('MCP_POLICY_BLOCKED', error instanceof Error ? error.message : String(error)); }
  }
  if (literalClass !== 'NOT_AN_IP') return { url, pinned: { address: literal, family: isIP(literal) || 4 } };
  let addresses: Array<{ address: string; family: number }>;
  try { addresses = await (options.resolver ?? defaultResolver)(url.hostname); }
  catch (error) { throw new McpError('MCP_TRANSPORT_CLOSED', `Could not resolve ${url.hostname}: ${error instanceof Error ? error.message : String(error)}`); }
  const verdict = screenResolvedAddresses(url.hostname, addresses);
  if (!verdict.ok) throw new McpError('MCP_POLICY_BLOCKED', `${verdict.code}: ${verdict.reason}`);
  return { url, pinned: { address: verdict.pinned.address, family: verdict.pinned.family } };
}

/** The screen alone (legacy callers that only need the verdict). Prefer resolveMcpHttpDestination + pinning. */
export async function assertMcpHttpDestinationAllowed(rawUrl: string, options: McpDestinationOptions = {}): Promise<URL> {
  return (await resolveMcpHttpDestination(rawUrl, options)).url;
}

/**
 * A fetch-compatible client whose sockets connect ONLY to `pinned` (the lookup answers nothing else, so the
 * system resolver is never consulted again). TLS SNI and certificate identity use the URL's real hostname.
 * Streams the body (SSE works), never follows redirects, honours the AbortSignal. Fresh single-use agent
 * per request (no pooled socket to a since-changed address).
 */
export function createPinnedFetch(pinned: PinnedAddress): typeof fetch {
  const lookup = ((_hostname: string, options: { all?: boolean } | undefined, callback: (err: NodeJS.ErrnoException | null, address: unknown, family?: number) => void) => {
    if (options && options.all === true) callback(null, [{ address: pinned.address, family: pinned.family }]);
    else callback(null, pinned.address, pinned.family);
  }) as unknown as LookupFunction;
  return (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    const isHttps = url.protocol === 'https:';
    if (!isHttps && url.protocol !== 'http:') throw new TypeError(`pinned fetch: unsupported scheme ${url.protocol}`);
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? {}).forEach((value, key) => { headers[key] = value; });
    const body = init.body === undefined || init.body === null ? undefined : String(init.body);
    if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body));
    const host = url.hostname.replace(/^\[|\]$/g, '');
    const method = String(init.method ?? 'GET').toUpperCase();
    const signal = init.signal ?? undefined;
    return new Promise<Response>((resolve, reject) => {
      if (signal?.aborted) { reject(signal.reason ?? new Error('aborted')); return; }
      const agent = isHttps ? new HttpsAgent({ keepAlive: false, maxSockets: 1 }) : new HttpAgent({ keepAlive: false, maxSockets: 1 });
      const req = (isHttps ? httpsRequest : httpRequest)(url, {
        method, headers, agent, lookup,
        ...(isHttps && isIP(host) === 0 ? { servername: host } : {}),
        rejectUnauthorized: true,
      } as never, (res) => {
        const status = Number(res.statusCode ?? 0);
        const out = new Headers();
        for (const [key, value] of Object.entries(res.headers)) {
          if (value === undefined) continue;
          if (Array.isArray(value)) for (const v of value) out.append(key, v); else out.set(key, String(value));
        }
        const noBody = method === 'HEAD' || status === 204 || status === 205 || status === 304;
        if (noBody) res.resume();
        try {
          resolve(new Response(noBody ? null : (Readable.toWeb(res) as unknown as ReadableStream<Uint8Array>), { status, headers: out }));
        } catch (error) { res.destroy(); reject(error); }
      });
      const onAbort = () => { req.destroy(signal?.reason instanceof Error ? signal.reason : new Error('aborted')); };
      signal?.addEventListener('abort', onAbort, { once: true });
      req.once('close', () => signal?.removeEventListener('abort', onAbort));
      req.once('error', (error) => reject(error));
      if (body !== undefined) req.write(body);
      req.end();
    });
  }) as typeof fetch;
}

export interface HttpTransportOptions {
  url: string;
  /** Extra headers (e.g. Authorization), resolved from the vault at connect time. Never logged. */
  headers?: Record<string, string>;
  requestTimeoutMs?: number;
  /** Destination policy. Default: channel 'mcp'. */
  destination?: McpDestinationOptions;
  /** Open the optional GET stream for server-initiated notifications after initialize (default true). */
  listenForServerEvents?: boolean;
  /** fetch for a LOOPBACK server only (default: global fetch). A non-loopback server always uses a pinned fetch. */
  fetchImpl?: typeof fetch;
  /** Builds the pinned client for a non-loopback server (default createPinnedFetch). Test seam; it is handed ONLY the validated address. */
  pinnedFetchFactory?: (pinned: PinnedAddress, url: URL) => typeof fetch;
}

const FORBIDDEN_HEADER_NAMES = new Set(['host', 'content-length', 'content-type', 'accept', 'mcp-session-id', 'mcp-protocol-version', 'connection', 'transfer-encoding', 'cookie']);

export function sanitizeHeaders(headers: Record<string, string> | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers ?? {})) {
    const key = String(name).trim();
    if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,100}$/.test(key)) continue;
    if (FORBIDDEN_HEADER_NAMES.has(key.toLowerCase())) continue;
    const v = String(value ?? '');
    if (/[\r\n\0]/.test(v)) continue;
    out[key] = v;
  }
  return out;
}

export class HttpTransport implements McpTransport {
  readonly kind = 'http' as const;
  onmessage?: (message: JsonRpcMessage) => void;
  onclose?: (error: McpError) => void;
  private sessionId: string | null = null;
  private protocolVersion: string | null = null;
  private url: URL | null = null;
  private closed = false;
  private closeEmitted = false;
  private invalidFrames = 0;
  private getStream: AbortController | null = null;
  private readonly inflight = new Set<AbortController>();
  private fetchImpl: typeof fetch;
  private readonly headers: Record<string, string>;
  private pinnedAddress: PinnedAddress | null = null;

  constructor(private readonly options: HttpTransportOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.headers = sanitizeHeaders(options.headers);
  }

  async start(): Promise<void> {
    if (this.closed) throw new McpError('MCP_TRANSPORT_CLOSED', 'http transport closed');
    const { url, pinned } = await resolveMcpHttpDestination(this.options.url, this.options.destination ?? {});
    this.url = url;
    this.pinnedAddress = pinned;
    // Every request of this transport now connects only to the screened address (no second DNS answer is ever used).
    if (pinned) this.fetchImpl = (this.options.pinnedFetchFactory ?? createPinnedFetch)(pinned, url);
  }

  /** The address every non-loopback request is pinned to (null for loopback). */
  get pinned(): PinnedAddress | null { return this.pinnedAddress ? { ...this.pinnedAddress } : null; }

  setProtocolVersion(version: string): void {
    this.protocolVersion = version;
  }

  /** Called by the session once notifications/initialized is delivered: open the optional GET stream. */
  startServerEvents(): void {
    if (this.options.listenForServerEvents !== false && this.sessionId && !this.getStream && !this.closed) void this.openServerEventStream();
  }

  resetSession(): void {
    this.sessionId = null;
    this.protocolVersion = null;
    this.getStream?.abort();
    this.getStream = null;
  }

  private baseHeaders(): Record<string, string> {
    return {
      ...this.headers,
      ...(this.sessionId ? { 'mcp-session-id': this.sessionId } : {}),
      ...(this.protocolVersion ? { 'mcp-protocol-version': this.protocolVersion } : {}),
    };
  }

  async send(message: JsonRpcMessage, options: { signal?: AbortSignal } = {}): Promise<void> {
    if (this.closed || !this.url) throw new McpError('MCP_TRANSPORT_CLOSED', 'http transport is not open');
    const isRequest = 'method' in message && 'id' in message && message.id !== undefined;
    const requestId = isRequest ? (message as { id: string | number }).id : null;
    const isInitialize = 'method' in message && message.method === 'initialize';
    const controller = new AbortController();
    this.inflight.add(controller);
    const signal = anySignal([controller.signal, AbortSignal.timeout(this.options.requestTimeoutMs ?? MCP_HTTP_REQUEST_TIMEOUT_MS), options.signal]);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(this.url, {
          method: 'POST',
          headers: { ...this.baseHeaders(), 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
          body: JSON.stringify(message),
          redirect: 'manual',
          signal,
        });
      } catch (error) {
        throw this.fetchError(error, signal);
      }
      if (isInitialize) {
        const sid = response.headers.get('mcp-session-id');
        if (sid && /^[\x21-\x7e]{1,256}$/.test(sid)) this.sessionId = sid;
      }
      if (response.status === 401) { await drain(response); throw new McpError('MCP_AUTH_REQUIRED', 'The MCP server requires authorization (HTTP 401). Configure a bearer header; MCP OAuth is not supported yet.', { status: 401 }); }
      if (response.status === 404 && this.sessionId && !isInitialize) { await drain(response); throw new McpError('MCP_SESSION_EXPIRED', 'The MCP server no longer knows this session (HTTP 404).', { status: 404 }); }
      if (response.status === 202) {
        await drain(response);
        if (isRequest) throw new McpError('MCP_PROTOCOL', 'The server accepted a request with 202 but sent no response.');
        return;
      }
      if (response.status < 200 || response.status >= 300) {
        await drain(response);
        throw new McpError('MCP_HTTP_ERROR', `HTTP ${response.status}`, { status: response.status });
      }
      if (!isRequest) { await drain(response); return; }
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      let answered = false;
      const dispatch = (value: unknown) => {
        for (const item of Array.isArray(value) ? value : [value]) {
          const classified = classifyMessage(item);
          if (classified.kind === 'invalid') { this.invalidFrames += 1; continue; }
          if (classified.kind === 'response' && classified.message.id === requestId) answered = true;
          try { this.onmessage?.(classified.message); } catch { /* handler faults never break the stream */ }
        }
      };
      if (contentType.includes('text/event-stream')) {
        await this.consumeSse(response, dispatch, () => answered, signal);
      } else if (contentType.includes('application/json')) {
        let text: string;
        try { text = await response.text(); } catch (error) { throw this.fetchError(error, signal); }
        let parsed: unknown;
        try { parsed = JSON.parse(text); } catch { throw new McpError('MCP_PROTOCOL', 'The MCP server returned a body that is not JSON.'); }
        dispatch(parsed);
      } else {
        await drain(response);
        throw new McpError('MCP_PROTOCOL', `Unexpected content-type "${contentType || 'none'}" for a JSON-RPC request.`);
      }
      if (!answered) throw new McpError('MCP_PROTOCOL', 'The MCP server closed the response without answering the request.');
    } finally {
      this.inflight.delete(controller);
    }
  }

  private async consumeSse(response: Response, dispatch: (value: unknown) => void, done: () => boolean, signal: AbortSignal): Promise<void> {
    if (!response.body) return;
    const parser = new SseParser();
    const decoder = new TextDecoder();
    const reader = response.body.getReader();
    const handle = (events: ReturnType<SseParser['push']>) => {
      for (const event of events) {
        if (event.event !== 'message' || !event.data) continue;
        try { dispatch(JSON.parse(event.data)); } catch { this.invalidFrames += 1; }
      }
    };
    try {
      for (;;) {
        let chunk: { done: boolean; value?: Uint8Array };
        try { chunk = await reader.read(); } catch (error) { throw this.fetchError(error, signal); }
        if (chunk.done) break;
        if (chunk.value) handle(parser.push(decoder.decode(chunk.value, { stream: true })));
        if (done()) break; // our answer arrived — the server closes the stream after it anyway
      }
      handle(parser.end());
    } finally {
      try { await reader.cancel(); } catch { /* already closed */ }
    }
  }

  private async openServerEventStream(): Promise<void> {
    if (!this.url || this.closed || !this.sessionId) return;
    const controller = new AbortController();
    this.getStream = controller;
    try {
      const response = await this.fetchImpl(this.url, { method: 'GET', headers: { ...this.baseHeaders(), accept: 'text/event-stream' }, redirect: 'manual', signal: controller.signal });
      const contentType = (response.headers.get('content-type') ?? '').toLowerCase();
      if (!response.ok || !contentType.includes('text/event-stream') || !response.body) { await drain(response); return; }
      const dispatch = (value: unknown) => {
        for (const item of Array.isArray(value) ? value : [value]) {
          const classified = classifyMessage(item);
          if (classified.kind === 'invalid') { this.invalidFrames += 1; continue; }
          try { this.onmessage?.(classified.message); } catch { /* ignore */ }
        }
      };
      await this.consumeSse(response, dispatch, () => false, controller.signal);
    } catch {
      // The standalone stream is optional (405 / unsupported / aborted on close). Requests still work.
    } finally {
      if (this.getStream === controller) this.getStream = null;
    }
  }

  private fetchError(error: unknown, signal: AbortSignal): McpError {
    if (error instanceof McpError) return error;
    const reason = signal.aborted ? (signal.reason as { name?: string } | undefined) : undefined;
    if (reason && reason.name === 'TimeoutError') return new McpError('MCP_TIMEOUT', 'The MCP HTTP request timed out.');
    if (signal.aborted) return new McpError('MCP_CANCELLED', 'The MCP HTTP request was aborted.');
    const message = error instanceof Error ? `${error.message}${(error as { cause?: { code?: string } }).cause?.code ? ` (${(error as { cause?: { code?: string } }).cause!.code})` : ''}` : String(error);
    return new McpError('MCP_TRANSPORT_CLOSED', `The MCP server is unreachable: ${message}`);
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.getStream?.abort();
    for (const controller of this.inflight) controller.abort();
    const url = this.url;
    const sessionId = this.sessionId;
    this.sessionId = null;
    if (url && sessionId) {
      try {
        const response = await this.fetchImpl(url, { method: 'DELETE', headers: { ...this.headers, 'mcp-session-id': sessionId, ...(this.protocolVersion ? { 'mcp-protocol-version': this.protocolVersion } : {}) }, redirect: 'manual', signal: AbortSignal.timeout(5_000) });
        await drain(response);
      } catch { /* best effort: the server's idle expiry cleans up */ }
    }
    if (!this.closeEmitted) {
      this.closeEmitted = true;
      try { this.onclose?.(new McpError('MCP_TRANSPORT_CLOSED', 'http transport closed')); } catch { /* ignore */ }
    }
  }

  diagnostics(): McpTransportDiagnostics {
    return { kind: 'http', stderrTail: '', sessionId: this.sessionId, pid: null, invalidFrames: this.invalidFrames };
  }
}

async function drain(response: Response): Promise<void> {
  try { await response.body?.cancel(); } catch { /* ignore */ }
}
