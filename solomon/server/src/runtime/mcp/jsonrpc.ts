// MCP HUB — JSON-RPC 2.0 primitives shared by every MCP transport and the client session.
//
// This file holds ONLY wire mechanics: message shapes, id allocation, newline-delimited framing
// (stdio), Server-Sent-Events framing (Streamable HTTP) and the typed error vocabulary. It carries
// no governance of its own; tiering, review and approval live in classify/registry/mcp-provider.
//
// Error vocabulary (the honest failure states every caller can branch on):
//   MCP_TRANSPORT_CLOSED  the child exited / the stream closed / the session was shut down
//   MCP_TIMEOUT           a request exceeded its deadline (the server was told notifications/cancelled)
//   MCP_AUTH_REQUIRED     the server answered 401 (MCP OAuth is deferred; a static header is the only auth)
//   MCP_PROTOCOL          the peer spoke malformed or unsupported MCP (bad frame, bad version, no response)
//   MCP_POLICY_BLOCKED    the network policy / SSRF screen refused the destination before any byte left
//   MCP_SPAWN_REFUSED     a stdio launch spec was refused (shell -c, metacharacters, bad command)
//   MCP_CANCELLED         the caller aborted the request (kill switch, barge-in)
//   MCP_RPC_ERROR         the server returned a JSON-RPC error object for the request
//   MCP_HTTP_ERROR        a non-2xx HTTP status other than the ones mapped above
//   MCP_SESSION_EXPIRED   HTTP 404 on an established Mcp-Session-Id (the client re-initializes once)
//   MCP_BREAKER_OPEN      the per-server breaker is open after repeated failures; nothing was sent
//   MCP_POOL_BUSY         every live session slot stayed busy past the wait bound (LOCAL congestion; never
//                         counts toward any server's breaker; nothing was sent)

export const MCP_ERROR_CODES = [
  'MCP_TRANSPORT_CLOSED', 'MCP_TIMEOUT', 'MCP_AUTH_REQUIRED', 'MCP_PROTOCOL', 'MCP_POLICY_BLOCKED',
  'MCP_SPAWN_REFUSED', 'MCP_CANCELLED', 'MCP_RPC_ERROR', 'MCP_HTTP_ERROR', 'MCP_SESSION_EXPIRED', 'MCP_BREAKER_OPEN',
  'MCP_POOL_BUSY',
] as const;
export type McpErrorCode = typeof MCP_ERROR_CODES[number];

export interface McpErrorDetail { status?: number; rpcCode?: number; data?: unknown }

export class McpError extends Error {
  readonly code: McpErrorCode;
  readonly detail: McpErrorDetail;
  constructor(code: McpErrorCode, message: string, detail: McpErrorDetail = {}) {
    super(`${code}: ${message}`);
    this.name = 'McpError';
    this.code = code;
    this.detail = detail;
  }
}

export function isMcpError(error: unknown, code?: McpErrorCode): error is McpError {
  return error instanceof McpError && (code === undefined || error.code === code);
}

/** Normalise anything thrown into an McpError without losing an existing code. */
export function toMcpError(error: unknown, fallback: McpErrorCode = 'MCP_PROTOCOL'): McpError {
  if (error instanceof McpError) return error;
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof Error && (error.name === 'TimeoutError')) return new McpError('MCP_TIMEOUT', message);
  if (error instanceof Error && error.name === 'AbortError') return new McpError('MCP_CANCELLED', message);
  return new McpError(fallback, message);
}

// JSON-RPC standard error codes.
export const JSONRPC_PARSE_ERROR = -32700;
export const JSONRPC_INVALID_REQUEST = -32600;
export const JSONRPC_METHOD_NOT_FOUND = -32601;
export const JSONRPC_INVALID_PARAMS = -32602;
export const JSONRPC_INTERNAL_ERROR = -32603;

export type JsonRpcId = string | number;
export interface JsonRpcRequest { jsonrpc: '2.0'; id: JsonRpcId; method: string; params?: Record<string, unknown> }
export interface JsonRpcNotification { jsonrpc: '2.0'; method: string; params?: Record<string, unknown> }
export interface JsonRpcSuccess { jsonrpc: '2.0'; id: JsonRpcId; result: unknown }
export interface JsonRpcErrorObject { code: number; message: string; data?: unknown }
export interface JsonRpcFailure { jsonrpc: '2.0'; id: JsonRpcId | null; error: JsonRpcErrorObject }
export type JsonRpcResponse = JsonRpcSuccess | JsonRpcFailure;
export type JsonRpcMessage = JsonRpcRequest | JsonRpcNotification | JsonRpcResponse;

export type ClassifiedMessage =
  | { kind: 'request'; message: JsonRpcRequest }
  | { kind: 'notification'; message: JsonRpcNotification }
  | { kind: 'response'; message: JsonRpcResponse }
  | { kind: 'invalid'; reason: string };

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isId = (value: unknown): value is JsonRpcId => typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value));

/** Sort an untrusted parsed value into one JSON-RPC message kind (or 'invalid'). Never throws. */
export function classifyMessage(value: unknown): ClassifiedMessage {
  if (!isObject(value) || value.jsonrpc !== '2.0') return { kind: 'invalid', reason: 'not a JSON-RPC 2.0 object' };
  const hasMethod = typeof value.method === 'string' && value.method.length > 0;
  if (hasMethod) {
    if (value.params !== undefined && !isObject(value.params)) return { kind: 'invalid', reason: 'params must be an object' };
    if ('id' in value && value.id !== undefined) {
      if (!isId(value.id)) return { kind: 'invalid', reason: 'bad request id' };
      return { kind: 'request', message: value as unknown as JsonRpcRequest };
    }
    return { kind: 'notification', message: value as unknown as JsonRpcNotification };
  }
  if ('result' in value || 'error' in value) {
    if (value.id !== null && !isId(value.id)) return { kind: 'invalid', reason: 'bad response id' };
    if ('error' in value && (!isObject(value.error) || typeof value.error.code !== 'number')) return { kind: 'invalid', reason: 'bad error object' };
    return { kind: 'response', message: value as unknown as JsonRpcResponse };
  }
  return { kind: 'invalid', reason: 'neither request, notification nor response' };
}

/** Monotonic per-session request ids (never a fixed id:1 — responses are matched by id). */
export class JsonRpcIdSource {
  private next = 1;
  take(): number { const id = this.next; this.next += 1; return id; }
}

export function request(id: JsonRpcId, method: string, params?: Record<string, unknown>): JsonRpcRequest {
  return params === undefined ? { jsonrpc: '2.0', id, method } : { jsonrpc: '2.0', id, method, params };
}
export function notification(method: string, params?: Record<string, unknown>): JsonRpcNotification {
  return params === undefined ? { jsonrpc: '2.0', method } : { jsonrpc: '2.0', method, params };
}
export function errorResponse(id: JsonRpcId | null, code: number, message: string): JsonRpcFailure {
  return { jsonrpc: '2.0', id, error: { code, message } };
}
export function successResponse(id: JsonRpcId, result: unknown): JsonRpcSuccess {
  return { jsonrpc: '2.0', id, result };
}

// ── Newline-delimited JSON (stdio framing) ───────────────────────────────────────────────────────
export const MAX_LINE_BYTES = 8 * 1024 * 1024;

export function encodeLine(message: JsonRpcMessage): string {
  // JSON.stringify never emits a raw newline, so one message is exactly one line.
  return `${JSON.stringify(message)}\n`;
}

/** Incremental decoder: feed chunks, get whole parsed lines back. A line that is not JSON is reported, not thrown. */
export class LineDecoder {
  private buffer = '';
  constructor(private readonly maxLineBytes = MAX_LINE_BYTES) {}
  push(chunk: string): Array<{ ok: true; value: unknown } | { ok: false; reason: string }> {
    this.buffer += chunk;
    const out: Array<{ ok: true; value: unknown } | { ok: false; reason: string }> = [];
    let newline = this.buffer.indexOf('\n');
    while (newline >= 0) {
      const line = this.buffer.slice(0, newline).replace(/\r$/, '').trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line) {
        try { out.push({ ok: true, value: JSON.parse(line) }); }
        catch { out.push({ ok: false, reason: `non-JSON line (${line.length} chars)` }); }
      }
      newline = this.buffer.indexOf('\n');
    }
    if (this.buffer.length > this.maxLineBytes) {
      this.buffer = '';
      out.push({ ok: false, reason: `line exceeded ${this.maxLineBytes} bytes` });
    }
    return out;
  }
}

// ── Server-Sent Events (Streamable HTTP framing) ─────────────────────────────────────────────────
export interface SseEvent { event: string; data: string; id: string | null }

/** Incremental SSE parser (WHATWG event-stream rules, the subset MCP uses: event, data, id, comments). */
export class SseParser {
  private buffer = '';
  private data: string[] = [];
  private event = '';
  private id: string | null = null;
  push(chunk: string): SseEvent[] {
    this.buffer += chunk;
    const out: SseEvent[] = [];
    let match = /\r\n|\r|\n/.exec(this.buffer);
    while (match) {
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      this.line(line, out);
      match = /\r\n|\r|\n/.exec(this.buffer);
    }
    if (this.buffer.length > MAX_LINE_BYTES) { this.buffer = ''; this.data = []; }
    return out;
  }
  /** Flush a trailing event that was not followed by a blank line (stream closed). */
  end(): SseEvent[] {
    const out: SseEvent[] = [];
    if (this.buffer) { this.line(this.buffer, out); this.buffer = ''; }
    this.line('', out);
    return out;
  }
  private line(line: string, out: SseEvent[]): void {
    if (line === '') {
      if (this.data.length) out.push({ event: this.event || 'message', data: this.data.join('\n'), id: this.id });
      this.data = []; this.event = '';
      return;
    }
    if (line.startsWith(':')) return; // comment / keep-alive
    const colon = line.indexOf(':');
    const field = colon < 0 ? line : line.slice(0, colon);
    let value = colon < 0 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') this.data.push(value);
    else if (field === 'event') this.event = value;
    else if (field === 'id') this.id = value;
  }
}

/** Parse a complete SSE body into the JSON payloads of its `message` events (non-JSON frames skipped). */
export function parseSseBody(body: string): unknown[] {
  const parser = new SseParser();
  const events = [...parser.push(body), ...parser.end()];
  const out: unknown[] = [];
  for (const event of events) {
    if (event.event !== 'message' || !event.data) continue;
    try { out.push(JSON.parse(event.data)); } catch { /* keep-alive / non-JSON frame */ }
  }
  return out;
}

/** An AbortSignal that fires on the first of the given signals (undefined entries ignored). */
export function anySignal(signals: Array<AbortSignal | undefined>): AbortSignal {
  const live = signals.filter((s): s is AbortSignal => !!s);
  if (live.length === 1) return live[0];
  return AbortSignal.any(live);
}
