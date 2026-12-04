/**
 * Solomon's GENERIC MCP connector: registers any MCP server that speaks the Streamable-HTTP transport as a
 * first-class governed connector.
 *
 * Re-implemented on the protocol-complete MCP client (runtime/mcp/client-session.ts + http-transport.ts):
 * initialize -> notifications/initialized, Mcp-Session-Id + MCP-Protocol-Version, JSON or SSE replies,
 * incrementing JSON-RPC ids, one re-initialize on a 404'd session, a per-request timeout, and DELETE on
 * close. The base implementation sent a bare POST tools/list with a fixed id:1 and no session, so every
 * STATEFUL server (the official SDK's documented default) rejected it with HTTP 400.
 *
 * The exported API is unchanged (ronin-crm-mcp.ts and crm-connector-mcp.ts depend on it). It still carries
 * NO governance policy of its own: callers enforce their outbound channel (the mcp_generic lane in
 * connector-transports.ts asserts 'mcp'; the Ronin CRM caller asserts 'crm'). This class always applies the
 * mode-independent destination screen (non-public IP literals such as 169.254.169.254 are refused; loopback
 * is allowed).
 */
import { McpClientSession } from './mcp/client-session.js';
import { HttpTransport, MCP_HTTP_REQUEST_TIMEOUT_MS } from './mcp/http-transport.js';
import { isMcpError, parseSseBody, type McpErrorCode } from './mcp/jsonrpc.js';
import type { OutboundChannel } from './network-policy.js';

export interface McpServerConfig {
  /** The MCP server's HTTP endpoint. http/https only — no other scheme is a valid egress target. */
  serverUrl: string;
  /** Extra headers forwarded on every JSON-RPC request (e.g. an Authorization bearer token). */
  headers?: Record<string, string>;
}

export interface McpToolDescriptor {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  /** MCP ToolAnnotations as advertised (untrusted hints; the hub classifies raise-only). */
  annotations?: Record<string, unknown>;
  /** Server-defined metadata as listed — the Ronin CRM declares each tool's gate here ('ronin/gate'). */
  _meta?: Record<string, unknown>;
}

export interface McpToolListResult {
  ok: boolean;
  tools: McpToolDescriptor[];
  toolCount: number;
  error: string | null;
  /** Machine-readable failure class (MCP_TIMEOUT, MCP_TRANSPORT_CLOSED, MCP_POLICY_BLOCKED, …). */
  errorCode?: McpErrorCode | null;
}

export interface McpToolCallResult {
  ok: boolean;
  isError: boolean;
  result: unknown;
  error: string | null;
  errorCode?: McpErrorCode | null;
}

export interface GenericMcpConnectorOptions {
  /** Per-request deadline (default 20 s). */
  requestTimeoutMs?: number;
  /** Outbound channel asserted for a non-loopback URL. Default null: the caller enforces its own channel. */
  channel?: OutboundChannel | null;
  env?: NodeJS.ProcessEnv;
}

export function validateMcpServerUrl(serverUrl: string): URL {
  let parsed: URL;
  try { parsed = new URL(String(serverUrl ?? '')); } catch { throw new Error('MCP_SERVER_URL_INVALID'); }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new Error('MCP_SERVER_URL_INVALID');
  return parsed;
}

/** Parse the vaulted connector secret (a JSON blob, same shape as the Twilio/Clover JSON secrets) into a server config. */
export function parseMcpServerConfig(secret: string): McpServerConfig | null {
  let parsed: { serverUrl?: unknown; headers?: unknown };
  try { parsed = JSON.parse(secret) as { serverUrl?: unknown; headers?: unknown }; } catch { return null; }
  const serverUrl = typeof parsed.serverUrl === 'string' ? parsed.serverUrl.trim() : '';
  if (!serverUrl) return null;
  try { validateMcpServerUrl(serverUrl); } catch { return null; }
  const headers = parsed.headers && typeof parsed.headers === 'object' && !Array.isArray(parsed.headers)
    ? Object.fromEntries(Object.entries(parsed.headers as Record<string, unknown>).map(([key, value]) => [key, String(value)]))
    : undefined;
  return { serverUrl, headers };
}

/**
 * The JSON-RPC response carried by a Streamable-HTTP SSE body: the `data:` payload of the frame that
 * answers our request (a response has `result` or `error`; notifications in the same stream do not).
 */
export function jsonRpcEnvelopeFromSse(body: string): { result?: unknown; error?: unknown } | null {
  for (const parsed of parseSseBody(body)) {
    if (parsed && typeof parsed === 'object' && ('result' in parsed || 'error' in parsed)) return parsed as { result?: unknown; error?: unknown };
  }
  return null;
}

/** Legacy error strings: an HTTP status stays `MCP_HTTP_<status>`; everything else is the MCP error code + reason. */
function describe(error: unknown): { error: string; errorCode: McpErrorCode | null } {
  if (isMcpError(error)) {
    if (error.detail.status && (error.code === 'MCP_HTTP_ERROR' || error.code === 'MCP_AUTH_REQUIRED' || error.code === 'MCP_SESSION_EXPIRED')) return { error: `MCP_HTTP_${error.detail.status}`, errorCode: error.code };
    return { error: error.message.slice(0, 500), errorCode: error.code };
  }
  return { error: error instanceof Error ? error.message.slice(0, 500) : String(error), errorCode: null };
}

/**
 * One registered MCP server, reached over Streamable HTTP. The session is opened lazily on the first call and
 * reused (stateful servers keep their session); close() ends it with DELETE. A closed or broken session is
 * replaced transparently on the next call.
 */
export class GenericMcpConnector {
  private readonly config: McpServerConfig;
  private readonly options: GenericMcpConnectorOptions;
  private session: McpClientSession | null = null;

  constructor(config: McpServerConfig, options: GenericMcpConnectorOptions = {}) {
    validateMcpServerUrl(config.serverUrl);
    this.config = config;
    this.options = options;
  }

  private open(): McpClientSession {
    if (this.session && !this.session.closed) return this.session;
    const requestTimeoutMs = this.options.requestTimeoutMs ?? MCP_HTTP_REQUEST_TIMEOUT_MS;
    this.session = new McpClientSession({
      transport: new HttpTransport({
        url: this.config.serverUrl,
        headers: this.config.headers,
        requestTimeoutMs,
        destination: { channel: this.options.channel ?? null, env: this.options.env },
        listenForServerEvents: false,
      }),
      requestTimeoutMs,
      clientInfo: { name: 'solomon-generic-mcp-connector', version: '2.0.0' },
    });
    return this.session;
  }

  async listTools(): Promise<McpToolListResult> {
    try {
      const listing = await this.open().listTools();
      const tools: McpToolDescriptor[] = listing.tools.map((tool) => ({
        name: tool.name,
        ...(tool.title ? { title: tool.title } : {}),
        description: tool.description || undefined,
        inputSchema: tool.inputSchema,
        ...(tool.annotations ? { annotations: { ...tool.annotations } } : {}),
        ...(tool._meta ? { _meta: { ...tool._meta } } : {}),
      }));
      return { ok: true, tools, toolCount: tools.length, error: null, errorCode: null };
    } catch (error) {
      const failure = describe(error);
      return { ok: false, tools: [], toolCount: 0, error: failure.error || 'MCP_TOOLS_LIST_FAILED', errorCode: failure.errorCode };
    }
  }

  async callTool(toolName: string, toolArguments: Record<string, unknown> = {}): Promise<McpToolCallResult> {
    const name = String(toolName ?? '').trim();
    if (!name) throw new Error('MCP_TOOL_NAME_REQUIRED');
    try {
      const called = await this.open().callTool(name, toolArguments);
      return { ok: true, isError: called.isError, result: called.raw, error: null, errorCode: null };
    } catch (error) {
      const failure = describe(error);
      return { ok: false, isError: true, result: null, error: failure.error || 'MCP_TOOL_CALL_FAILED', errorCode: failure.errorCode };
    }
  }

  /** End the server-side session (HTTP DELETE). Safe to call repeatedly; the next call reconnects. */
  async close(): Promise<void> {
    const session = this.session;
    this.session = null;
    if (session) await session.close().catch(() => {});
  }
}
