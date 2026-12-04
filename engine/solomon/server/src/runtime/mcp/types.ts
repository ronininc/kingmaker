// MCP HUB — shared shapes for the transports, the client session, the registry and the provider.
import type { JsonRpcMessage, McpError } from './jsonrpc.js';

/** One MCP transport (stdio child or Streamable HTTP). Message-oriented: responses arrive via onmessage. */
export interface McpTransport {
  readonly kind: 'stdio' | 'http';
  onmessage?: (message: JsonRpcMessage) => void;
  /** Fired once when the transport can no longer carry messages (child exit, stream closed, close()). */
  onclose?: (error: McpError) => void;
  start(): Promise<void>;
  /** Deliver one message. For a REQUEST the matching response arrives through onmessage, never as a return value. */
  send(message: JsonRpcMessage, options?: { signal?: AbortSignal }): Promise<void>;
  close(): Promise<void>;
  /** Called by the session after a successful initialize (HTTP sends MCP-Protocol-Version from then on). */
  setProtocolVersion(version: string): void;
  /** HTTP: forget the Mcp-Session-Id before a re-initialize. stdio: no-op. */
  resetSession(): void;
  /** Optional: begin listening for server-initiated messages once the session is initialized. */
  startServerEvents?(): void;
  diagnostics(): McpTransportDiagnostics;
}

export interface McpTransportDiagnostics {
  kind: 'stdio' | 'http';
  /** Last bytes the child wrote to stderr (stdio only; bounded ring buffer). */
  stderrTail: string;
  sessionId: string | null;
  pid: number | null;
  invalidFrames: number;
}

/** The MCP ToolAnnotations hints. They are UNTRUSTED claims by the server — they can only ever raise a tier. */
export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

/** A tool exactly as the server advertised it (normalised, bounded). Descriptions are third-party DATA. */
export interface McpToolSnapshot {
  name: string;
  title: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: McpToolAnnotations | null;
  /** The server's own per-tool metadata, bounded (third-party DATA, like the description). The Ronin CRM declares each
   *  tool's gate here ('ronin/gate'); the hub's risk classification never reads it. */
  _meta?: Record<string, unknown>;
}

export interface McpServerInfo {
  name: string;
  version: string;
  protocolVersion: string;
  capabilities: Record<string, unknown>;
  instructions: string | null;
}

export interface McpCallToolResult {
  isError: boolean;
  content: unknown[];
  structuredContent: unknown;
  raw: unknown;
}

export interface McpToolListing {
  tools: McpToolSnapshot[];
  pages: number;
  truncated: boolean;
}

// ── Registry records ────────────────────────────────────────────────────────────────────────────
export type McpTransportKind = 'stdio' | 'http';
/** 'changed': a stdio launch line no longer is what the owner confirmed (re-checked at every spawn); never started again until re-added. */
export type McpServerStatus = 'added' | 'connected' | 'auth_required' | 'policy_blocked' | 'error' | 'disabled' | 'changed';
export type McpReviewState = 'new' | 'approved' | 'changed';

/** Non-secret launch/endpoint configuration (persisted as config_json). Secrets live only in the vault. */
export interface McpHttpServerConfig { url: string; headerNames: string[] }
export interface McpStdioServerConfig {
  command: string;
  args: string[];
  cwd: string | null;
  /** Env var names whose VALUES are sealed in this server's vault credential. */
  secretEnvKeys: string[];
  /** Env var name -> 'vault:<credentialId>' reference to an existing vault credential (a pointer, not a secret). */
  envRefs: Record<string, string>;
  /** What the owner confirmed the line to be: 'recognised:<kind>:<target>' or 'unrecognised' (launch-shape.ts). */
  launchShape?: string;
}
export type McpServerConfigJson = McpHttpServerConfig | McpStdioServerConfig;

export interface McpServerRecord {
  tenantId: string;
  serverId: string;
  label: string;
  transport: McpTransportKind;
  config: McpServerConfigJson;
  secretRef: string | null;
  status: McpServerStatus;
  serverInfo: McpServerInfo | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface McpToolRecord {
  tenantId: string;
  serverId: string;
  name: string;
  toolHash: string;
  approvedHash: string | null;
  snapshot: McpToolSnapshot;
  /** Effective tier: the classified tier, raised by an operator override when one is set. */
  tier: import('../control-surface/contracts.js').RiskTier;
  baseTier: import('../control-surface/contracts.js').RiskTier;
  tierOverride: import('../control-surface/contracts.js').RiskTier | null;
  reasons: string[];
  reviewState: McpReviewState;
  enabled: boolean;
  reviewedBy: string | null;
  reviewedAt: string | null;
  updatedAt: string;
}

/** Secrets for one server, resolved from the vault at connect time only. Never persisted in SQLite rows. */
export interface McpServerSecrets { headers: Record<string, string>; env: Record<string, string> }
