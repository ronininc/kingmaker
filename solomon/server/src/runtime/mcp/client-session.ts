// MCP HUB — the protocol-complete MCP CLIENT session, transport-agnostic (stdio or Streamable HTTP).
//
// Lifecycle: initialize {protocolVersion '2025-06-18', capabilities {}, clientInfo} -> accept the server's
// answer only if it is 2025-06-18, 2025-03-26 or 2024-11-05 -> notifications/initialized.
//
// What this client does, and deliberately does NOT do:
//   • tools/list follows nextCursor for at most 20 pages / 500 tools (then reports truncated: true).
//   • tools/call carries an AbortSignal; on abort or timeout the server is sent notifications/cancelled.
//   • notifications/tools/list_changed -> re-list and hand the new catalog to onToolsChanged.
//   • ping from the server is answered.
//   • Server->client sampling/createMessage, elicitation/create and roots/list are REFUSED with JSON-RPC
//     -32601: an MCP server never borrows Solomon's model, never interrogates the owner through a side
//     channel and never enumerates the owner's filesystem roots. (We also advertise capabilities: {}.)
//   • A 404 on an established HTTP session triggers exactly ONE re-initialize and one retry.
import {
  anySignal, classifyMessage, errorResponse, isMcpError, JSONRPC_METHOD_NOT_FOUND, JsonRpcIdSource, McpError,
  notification, request, successResponse, toMcpError, type JsonRpcMessage, type JsonRpcRequest,
} from './jsonrpc.js';
import type { McpCallToolResult, McpServerInfo, McpToolAnnotations, McpToolListing, McpToolSnapshot, McpTransport } from './types.js';

export const CLIENT_PROTOCOL_VERSION = '2025-06-18';
export const SUPPORTED_PROTOCOL_VERSIONS: readonly string[] = Object.freeze(['2025-06-18', '2025-03-26', '2024-11-05']);
export const MAX_TOOL_PAGES = 20;
export const MAX_TOOLS = 500;
export const DEFAULT_REQUEST_TIMEOUT_MS = 20_000;
/** Server->client requests this client refuses by design (answered -32601). */
export const REFUSED_SERVER_REQUESTS: readonly string[] = Object.freeze(['sampling/createMessage', 'elicitation/create', 'roots/list']);

export interface McpClientSessionOptions {
  transport: McpTransport;
  clientInfo?: { name: string; version: string };
  requestTimeoutMs?: number;
  maxToolPages?: number;
  maxTools?: number;
  /** A notifications/tools/list_changed arrived and the catalog was re-listed. */
  onToolsChanged?: (listing: McpToolListing) => void;
  /** The session can no longer be used (transport closed, child exited). */
  onClosed?: (error: McpError) => void;
}

interface Pending { method: string; resolve(value: unknown): void; reject(error: McpError): void }

const str = (value: unknown, max: number): string => (typeof value === 'string' ? value.slice(0, max) : '');

/** Normalise one advertised tool. Returns null for an entry without a usable name. */
export function normalizeToolSnapshot(raw: unknown): McpToolSnapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const tool = raw as Record<string, unknown>;
  const name = str(tool.name, 128).trim();
  if (!name || !/^[\w.\-/:]+$/.test(name)) return null;
  const schema = tool.inputSchema && typeof tool.inputSchema === 'object' && !Array.isArray(tool.inputSchema)
    ? tool.inputSchema as Record<string, unknown>
    : { type: 'object' };
  let annotations: McpToolAnnotations | null = null;
  if (tool.annotations && typeof tool.annotations === 'object' && !Array.isArray(tool.annotations)) {
    const a = tool.annotations as Record<string, unknown>;
    annotations = {};
    if (typeof a.title === 'string') annotations.title = a.title.slice(0, 200);
    for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'] as const) {
      if (typeof a[key] === 'boolean') annotations[key] = a[key] as boolean;
    }
  }
  let meta: Record<string, unknown> | undefined;
  if (tool._meta && typeof tool._meta === 'object' && !Array.isArray(tool._meta)) {
    try { const text = JSON.stringify(tool._meta); if (text.length <= 4000) meta = JSON.parse(text) as Record<string, unknown>; } catch { /* not JSON-safe: dropped */ }
  }
  return {
    name,
    title: str(tool.title, 200) || null,
    description: str(tool.description, 4000),
    inputSchema: schema,
    annotations,
    ...(meta ? { _meta: meta } : {}),
  };
}

export class McpClientSession {
  private readonly transport: McpTransport;
  private readonly ids = new JsonRpcIdSource();
  private readonly pending = new Map<number | string, Pending>();
  private readonly requestTimeoutMs: number;
  private info: McpServerInfo | null = null;
  private closedError: McpError | null = null;
  private connecting: Promise<McpServerInfo> | null = null;
  private refreshing: Promise<void> | null = null;
  private refreshQueued = false;
  private tools: McpToolListing | null = null;
  /** Counters exposed for diagnostics and tests. */
  readonly stats = { reinitializations: 0, refusedServerRequests: 0, cancellationsSent: 0, listChangedRefreshes: 0 };

  constructor(private readonly options: McpClientSessionOptions) {
    this.transport = options.transport;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.transport.onmessage = (message) => this.onMessage(message);
    this.transport.onclose = (error) => this.onTransportClosed(error);
  }

  get serverInfo(): McpServerInfo | null { return this.info; }
  get closed(): boolean { return this.closedError !== null; }
  get cachedTools(): McpToolListing | null { return this.tools; }
  diagnostics() { return { ...this.transport.diagnostics(), stats: { ...this.stats }, serverInfo: this.info }; }

  /** Start the transport and run the initialize handshake (idempotent). */
  connect(signal?: AbortSignal): Promise<McpServerInfo> {
    if (this.info) return Promise.resolve(this.info);
    if (this.closedError) return Promise.reject(this.closedError);
    if (!this.connecting) {
      this.connecting = (async () => {
        await this.transport.start();
        return this.handshake(signal);
      })().catch(async (error) => {
        this.connecting = null;
        const mcpError = toMcpError(error, 'MCP_TRANSPORT_CLOSED');
        await this.close().catch(() => {});
        throw mcpError;
      });
    }
    return this.connecting;
  }

  private async handshake(signal?: AbortSignal): Promise<McpServerInfo> {
    const result = await this.request('initialize', {
      protocolVersion: CLIENT_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: this.options.clientInfo ?? { name: 'solomon-mcp-hub', version: '1.0.0' },
    }, signal) as Record<string, unknown> | null;
    const version = typeof result?.protocolVersion === 'string' ? result.protocolVersion : '';
    if (!SUPPORTED_PROTOCOL_VERSIONS.includes(version)) {
      throw new McpError('MCP_PROTOCOL', `The server negotiated protocol version "${version.slice(0, 40)}", which this client does not support (${SUPPORTED_PROTOCOL_VERSIONS.join(', ')}).`);
    }
    const serverInfo = result?.serverInfo && typeof result.serverInfo === 'object' ? result.serverInfo as Record<string, unknown> : {};
    this.transport.setProtocolVersion(version);
    await this.transport.send(notification('notifications/initialized'));
    this.info = {
      name: str(serverInfo.name, 200) || 'unknown',
      version: str(serverInfo.version, 100) || 'unknown',
      protocolVersion: version,
      capabilities: result?.capabilities && typeof result.capabilities === 'object' ? result.capabilities as Record<string, unknown> : {},
      instructions: str(result?.instructions, 2000) || null,
    };
    this.transport.startServerEvents?.();
    return this.info;
  }

  /** One JSON-RPC request with a deadline. Abort/timeout sends notifications/cancelled to the server. */
  private request(method: string, params: Record<string, unknown> | undefined, signal?: AbortSignal, timeoutMs?: number): Promise<unknown> {
    if (this.closedError) return Promise.reject(this.closedError);
    const id = this.ids.take();
    const timeout = AbortSignal.timeout(timeoutMs ?? this.requestTimeoutMs);
    const combined = anySignal([timeout, signal]);
    return new Promise<unknown>((resolve, reject) => {
      const settle = () => combined.removeEventListener('abort', onAbort);
      const onAbort = () => {
        if (!this.pending.has(id)) return;
        this.pending.delete(id);
        settle();
        const timedOut = timeout.aborted;
        if (method !== 'initialize') {
          this.stats.cancellationsSent += 1;
          void this.transport.send(notification('notifications/cancelled', { requestId: id, reason: timedOut ? 'timeout' : 'cancelled by the client' })).catch(() => {});
        }
        reject(new McpError(timedOut ? 'MCP_TIMEOUT' : 'MCP_CANCELLED', `${method} ${timedOut ? `timed out after ${timeoutMs ?? this.requestTimeoutMs} ms` : 'was cancelled'}`));
      };
      this.pending.set(id, {
        method,
        resolve: (value) => { settle(); resolve(value); },
        reject: (error) => { settle(); reject(error); },
      });
      if (combined.aborted) { onAbort(); return; }
      combined.addEventListener('abort', onAbort, { once: true });
      this.transport.send(request(id, method, params), { signal: combined }).catch((error) => {
        const entry = this.pending.get(id);
        if (!entry) return; // already settled (answered, or aborted and cancelled above)
        this.pending.delete(id);
        entry.reject(toMcpError(error, 'MCP_TRANSPORT_CLOSED'));
      });
    });
  }

  /** A request made after initialize; transparently survives ONE HTTP session expiry. */
  private async call(method: string, params: Record<string, unknown> | undefined, signal?: AbortSignal): Promise<unknown> {
    await this.connect(signal);
    try {
      return await this.request(method, params, signal);
    } catch (error) {
      if (!isMcpError(error, 'MCP_SESSION_EXPIRED')) throw error;
      this.stats.reinitializations += 1;
      this.transport.resetSession();
      try {
        await this.handshake(signal);
      } catch (reinitError) {
        // The server will not take a new session either: this session is unusable (the pool replaces it).
        await this.close().catch(() => {});
        throw reinitError;
      }
      return this.request(method, params, signal);
    }
  }

  async listTools(signal?: AbortSignal): Promise<McpToolListing> {
    const maxPages = this.options.maxToolPages ?? MAX_TOOL_PAGES;
    const maxTools = this.options.maxTools ?? MAX_TOOLS;
    const tools: McpToolSnapshot[] = [];
    const seenNames = new Set<string>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let pages = 0;
    let truncated = false;
    for (;;) {
      const result = await this.call('tools/list', cursor ? { cursor } : {}, signal) as Record<string, unknown> | null;
      pages += 1;
      const list = Array.isArray(result?.tools) ? result!.tools as unknown[] : [];
      for (const raw of list) {
        const tool = normalizeToolSnapshot(raw);
        if (!tool || seenNames.has(tool.name)) continue;
        if (tools.length >= maxTools) { truncated = true; break; }
        seenNames.add(tool.name);
        tools.push(tool);
      }
      const next = typeof result?.nextCursor === 'string' && result.nextCursor ? result.nextCursor : undefined;
      if (!next) break;
      if (truncated || tools.length >= maxTools || pages >= maxPages || seenCursors.has(next)) { truncated = true; break; }
      seenCursors.add(next);
      cursor = next;
    }
    this.tools = { tools, pages, truncated };
    return this.tools;
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallToolResult> {
    const toolName = String(name ?? '').trim();
    if (!toolName) throw new McpError('MCP_PROTOCOL', 'A tool name is required.');
    const result = await this.call('tools/call', { name: toolName, arguments: args ?? {} }, signal) as Record<string, unknown> | null;
    return {
      isError: result?.isError === true,
      content: Array.isArray(result?.content) ? result!.content as unknown[] : [],
      structuredContent: result?.structuredContent,
      raw: result,
    };
  }

  async ping(signal?: AbortSignal): Promise<void> {
    await this.call('ping', undefined, signal);
  }

  async close(): Promise<void> {
    if (!this.closedError) this.failAll(new McpError('MCP_TRANSPORT_CLOSED', 'the MCP session was closed'));
    await this.transport.close().catch(() => {});
  }

  // ── inbound ────────────────────────────────────────────────────────────────────────────────────
  private onMessage(message: JsonRpcMessage): void {
    const classified = classifyMessage(message);
    if (classified.kind === 'response') {
      const id = classified.message.id;
      if (id === null) return;
      const entry = this.pending.get(id);
      if (!entry) return; // late answer to a cancelled request — dropped
      this.pending.delete(id);
      if ('error' in classified.message) {
        const err = classified.message.error;
        entry.reject(new McpError('MCP_RPC_ERROR', `${entry.method} failed: ${String(err.message ?? '').slice(0, 300)}`, { rpcCode: err.code, data: err.data }));
      } else {
        entry.resolve(classified.message.result);
      }
      return;
    }
    if (classified.kind === 'request') { void this.answerServerRequest(classified.message); return; }
    if (classified.kind === 'notification') {
      if (classified.message.method === 'notifications/tools/list_changed') this.scheduleToolRefresh();
      // notifications/message, /progress, /cancelled (of a server request we never run) are ignored.
    }
  }

  private async answerServerRequest(message: JsonRpcRequest): Promise<void> {
    const reply = message.method === 'ping'
      ? successResponse(message.id, {})
      : errorResponse(message.id, JSONRPC_METHOD_NOT_FOUND, REFUSED_SERVER_REQUESTS.includes(message.method)
        ? `Method not found: ${message.method} is refused by this client (Solomon does not lend its model, prompt its owner, or expose filesystem roots to MCP servers).`
        : `Method not found: ${message.method.slice(0, 100)}`);
    if (message.method !== 'ping') this.stats.refusedServerRequests += 1;
    try { await this.transport.send(reply); } catch { /* the peer is gone */ }
  }

  private scheduleToolRefresh(): void {
    if (this.refreshing) { this.refreshQueued = true; return; }
    this.refreshing = (async () => {
      do {
        this.refreshQueued = false;
        try {
          const listing = await this.listTools();
          this.stats.listChangedRefreshes += 1;
          try { this.options.onToolsChanged?.(listing); } catch { /* observer faults never break the session */ }
        } catch { /* a failed refresh is retried by the next list_changed or the next explicit refresh */ }
      } while (this.refreshQueued && !this.closedError);
    })().finally(() => { this.refreshing = null; });
  }

  /** Resolves once any in-flight list_changed refresh has settled (tests and the hub use it). */
  async settleRefresh(): Promise<void> { while (this.refreshing) await this.refreshing; }

  private onTransportClosed(error: McpError): void {
    if (this.closedError) return;
    this.failAll(error);
    try { this.options.onClosed?.(error); } catch { /* ignore */ }
  }

  private failAll(error: McpError): void {
    this.closedError = error;
    for (const [id, entry] of this.pending) { this.pending.delete(id); entry.reject(error); }
  }
}
