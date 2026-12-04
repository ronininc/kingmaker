// MCP HUB — the persisted, tenant-scoped server + tool registry.
//
// Tables (created lazily, keyed by tenant_id):
//   cs_mcp_servers  one row per connected server. config_json is NON-SECRET launch/endpoint config; every
//                   secret (HTTP header values, stdio env values) is sealed in the credentials vault and the
//                   row only holds secret_ref = 'vault:<credentialId>'.
//   cs_mcp_tools    one row per advertised tool: the snapshot, its sha256 tool_hash, the classified tier,
//                   review_state 'new' | 'approved' | 'changed' and the enabled flag.
// Review discipline (defends against tool poisoning / rug-pulls):
//   • a NEW tool starts review_state 'new' and DISABLED;
//   • operator review (operator_typed, enforced by the route) approves + enables AT THE HASH THE OPERATOR SAW
//     (a definition that changed since the table was rendered is refused, never approved unseen);
//     "enable all read-only" approves every never-approved ('new') READ-tier tool, never a 'changed' one;
//   • ANY change to name/description/inputSchema/annotations changes tool_hash -> 'changed' + DISABLED;
//   • a tier override may only RAISE the tier; PROHIBITED tools can never be enabled.
// Every mutation writes a ledger row: mcp.server_added, mcp.server_removed, mcp.tools_changed, mcp.tool_reviewed.
import { randomBytes } from 'node:crypto';
import { getDb, withGovernedMutation } from '../../storage/db.js';
import { appendLedger } from '../../storage/ledger.js';
import { getCredentialForInjection, listCredentialMetadata, revokeCredential, storeCredential, type VaultCredentialMetadata } from '../../storage/credentials-vault.js';
import { maxTier, RISK_ORDER, type PrincipalKind, type RiskTier } from '../control-surface/contracts.js';
import { classifyMcpTool, mcpToolHash } from './classify.js';
import type {
  McpReviewState, McpServerConfigJson, McpServerInfo, McpServerRecord, McpServerSecrets, McpServerStatus,
  McpToolRecord, McpToolSnapshot, McpTransportKind,
} from './types.js';

const RISK_TIERS: RiskTier[] = ['READ', 'GREEN', 'YELLOW', 'RED', 'PROHIBITED'];
export const isRiskTier = (value: unknown): value is RiskTier => RISK_TIERS.includes(value as RiskTier);

// ── Vault adapter (injectable for tests; the default is the operator's credentials vault) ────────────
export interface McpSecretVault {
  /** Seal this server's secrets; returns the reference stored in secret_ref. */
  seal(input: { tenantId: string; serverId: string; secrets: McpServerSecrets }): string;
  /** Unseal this server's secrets for a connect (audited). */
  open(input: { tenantId: string; serverId: string; secretRef: string; purpose: string }): McpServerSecrets;
  /** Resolve a 'vault:<credentialId>' reference to its secret (tenant-scoped), or null. */
  resolveReference(input: { tenantId: string; reference: string; purpose: string }): string | null;
  /** What the owner is shown for a reference on the confirmation card — or why it may not be used (fail closed). */
  describeReference(input: { tenantId: string; reference: string }): { ok: true; displayName: string; service: string } | { ok: false; reason: string };
  destroy(input: { secretRef: string; reason: string }): void;
}

const vaultService = (tenantId: string, serverId: string) => `mcp-server:${tenantId}:${serverId}`;

/**
 * May a stdio server of this tenant be handed this vault credential through a 'vault:<id>' env reference?
 * FAIL CLOSED: the credential must carry THIS tenant as its owner (no owner metadata = refused, never "anyone's"),
 * must be an API key or token (never a saved site password / login), and must not be another MCP server's
 * sealed secrets blob.
 */
export function mcpReferenceableCredential(meta: VaultCredentialMetadata | undefined, tenantId: string): { ok: true } | { ok: false; reason: string } {
  if (!meta || meta.revokedAt) return { ok: false, reason: 'no such active vault credential' };
  const owner = typeof meta.metadata?.tenantId === 'string' ? meta.metadata.tenantId : null;
  if (!owner) return { ok: false, reason: 'the credential has no owning workspace recorded, so it cannot be handed to an MCP server' };
  if (owner !== tenantId) return { ok: false, reason: 'the credential belongs to another workspace' };
  if (meta.secretKind !== 'api_key' && meta.secretKind !== 'token') return { ok: false, reason: `a ${meta.secretKind || 'password'} credential (site login) is never handed to an MCP server; only API keys / tokens are` };
  if (meta.loginUrl) return { ok: false, reason: 'a site-login credential is never handed to an MCP server' };
  if (meta.metadata?.kind === 'mcp-server-secrets' || String(meta.service).startsWith('mcp-server:')) return { ok: false, reason: 'another MCP server\'s sealed secrets cannot be referenced' };
  return { ok: true };
}
const vaultIdOf = (reference: string): string | null => (/^vault:([A-Za-z0-9_.:-]{1,200})$/.exec(String(reference ?? ''))?.[1] ?? null);

export const credentialsVaultForMcp: McpSecretVault = {
  seal({ tenantId, serverId, secrets }) {
    const meta = storeCredential({
      service: vaultService(tenantId, serverId),
      account: 'default',
      displayName: `MCP server ${serverId}`,
      username: serverId,
      secret: JSON.stringify({ headers: secrets.headers ?? {}, env: secrets.env ?? {} }),
      secretKind: 'token',
      metadata: { tenantId, serverId, kind: 'mcp-server-secrets' },
    });
    return `vault:${meta.id}`;
  },
  open({ tenantId, serverId, secretRef, purpose }) {
    const id = vaultIdOf(secretRef);
    const meta = id ? listCredentialMetadata().find((m) => m.id === id && !m.revokedAt) : undefined;
    if (!meta || meta.service !== vaultService(tenantId, serverId)) throw new Error('FAIL_CLOSED: this MCP server\'s sealed credentials are missing or belong to another server.');
    const released = getCredentialForInjection({ service: meta.service, account: meta.account, actorId: 'mcp-hub', purpose });
    const parsed = JSON.parse(released.secret) as Partial<McpServerSecrets>;
    return { headers: { ...(parsed.headers ?? {}) }, env: { ...(parsed.env ?? {}) } };
  },
  resolveReference({ tenantId, reference, purpose }) {
    const id = vaultIdOf(reference);
    if (!id) return null;
    const meta = listCredentialMetadata().find((m) => m.id === id && !m.revokedAt);
    if (!mcpReferenceableCredential(meta, tenantId).ok) return null; // unowned / other tenant / password: fail closed
    try { return getCredentialForInjection({ service: meta!.service, account: meta!.account, actorId: 'mcp-hub', purpose }).secret; }
    catch { return null; }
  },
  describeReference({ tenantId, reference }) {
    const id = vaultIdOf(reference);
    if (!id) return { ok: false, reason: 'not a vault:<id> reference' };
    const meta = listCredentialMetadata().find((m) => m.id === id && !m.revokedAt);
    const verdict = mcpReferenceableCredential(meta, tenantId);
    if (!verdict.ok) return verdict;
    return { ok: true, displayName: String(meta!.displayName || meta!.service).slice(0, 80), service: meta!.service };
  },
  destroy({ secretRef, reason }) {
    const id = vaultIdOf(secretRef);
    if (!id) return;
    try { revokeCredential(id, reason); } catch { /* already revoked */ }
  },
};

// ── Rows ──────────────────────────────────────────────────────────────────────────────────────────
interface ServerRow {
  tenant_id: string; server_id: string; label: string; transport: string; config_json: string; secret_ref: string | null;
  status: string; server_info: string | null; last_error: string | null; created_at: string; updated_at: string;
}
interface ToolRow {
  tenant_id: string; server_id: string; name: string; tool_hash: string; approved_hash: string | null; snapshot_json: string;
  tier: string; base_tier: string; tier_override: string | null; reasons_json: string; review_state: string; enabled: number;
  reviewed_by: string | null; reviewed_at: string | null; updated_at: string;
}

function parseJson<T>(text: string | null, fallback: T): T {
  if (!text) return fallback;
  try { return JSON.parse(text) as T; } catch { return fallback; }
}

function serverFromRow(row: ServerRow): McpServerRecord {
  return {
    tenantId: row.tenant_id,
    serverId: row.server_id,
    label: row.label,
    transport: row.transport as McpTransportKind,
    config: parseJson<McpServerConfigJson>(row.config_json, { url: '', headerNames: [] }),
    secretRef: row.secret_ref,
    status: row.status as McpServerStatus,
    serverInfo: parseJson<McpServerInfo | null>(row.server_info, null),
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toolFromRow(row: ToolRow): McpToolRecord {
  return {
    tenantId: row.tenant_id,
    serverId: row.server_id,
    name: row.name,
    toolHash: row.tool_hash,
    approvedHash: row.approved_hash,
    snapshot: parseJson<McpToolSnapshot>(row.snapshot_json, { name: row.name, title: null, description: '', inputSchema: { type: 'object' }, annotations: null }),
    tier: (isRiskTier(row.tier) ? row.tier : 'YELLOW'),
    baseTier: (isRiskTier(row.base_tier) ? row.base_tier : 'YELLOW'),
    tierOverride: isRiskTier(row.tier_override) ? row.tier_override : null,
    reasons: parseJson<string[]>(row.reasons_json, []),
    reviewState: row.review_state as McpReviewState,
    enabled: row.enabled === 1,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    updatedAt: row.updated_at,
  };
}

/** A tool may run only when it was reviewed at exactly its current hash and is enabled. */
export function isToolRunnable(tool: McpToolRecord | null | undefined): boolean {
  return !!tool && tool.enabled && tool.reviewState === 'approved' && tool.approvedHash === tool.toolHash && tool.tier !== 'PROHIBITED';
}

export function mcpToolId(serverId: string, name: string): string { return `mcp:${serverId}:${name}`; }
export function parseMcpToolId(toolId: string): { serverId: string; name: string } | null {
  const match = /^mcp:([A-Za-z0-9_-]{1,64}):(.+)$/.exec(String(toolId ?? ''));
  return match ? { serverId: match[1], name: match[2] } : null;
}

export interface McpLedgerWriter { (entry: { tenantId: string; userId: string; kind: string; data: Record<string, unknown>; status?: string }): void }

export const defaultMcpLedger: McpLedgerWriter = ({ tenantId, userId, kind, data, status }) => {
  appendLedger({
    tenantId,
    userId,
    recordType: 'ACTION',
    requestPayload: { kind, ...data },
    responsePayload: { status: status ?? 'OK' },
  });
};

export interface McpRegistryOptions { vault?: McpSecretVault; ledger?: McpLedgerWriter; now?: () => string }

export class McpRegistry {
  private schemaReady = false;
  readonly vault: McpSecretVault;
  private readonly ledger: McpLedgerWriter;
  private readonly now: () => string;

  constructor(options: McpRegistryOptions = {}) {
    this.vault = options.vault ?? credentialsVaultForMcp;
    this.ledger = options.ledger ?? defaultMcpLedger;
    this.now = options.now ?? (() => new Date().toISOString());
  }

  ensureSchema(): void {
    if (this.schemaReady) return;
    getDb().exec(`
      CREATE TABLE IF NOT EXISTS cs_mcp_servers (
        tenant_id TEXT NOT NULL,
        server_id TEXT NOT NULL,
        label TEXT NOT NULL,
        transport TEXT NOT NULL CHECK (transport IN ('stdio', 'http')),
        config_json TEXT NOT NULL,
        secret_ref TEXT,
        status TEXT NOT NULL,
        server_info TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, server_id)
      );
      CREATE TABLE IF NOT EXISTS cs_mcp_tools (
        tenant_id TEXT NOT NULL,
        server_id TEXT NOT NULL,
        name TEXT NOT NULL,
        tool_hash TEXT NOT NULL,
        approved_hash TEXT,
        snapshot_json TEXT NOT NULL,
        tier TEXT NOT NULL,
        base_tier TEXT NOT NULL,
        tier_override TEXT,
        reasons_json TEXT NOT NULL DEFAULT '[]',
        review_state TEXT NOT NULL CHECK (review_state IN ('new', 'approved', 'changed')),
        enabled INTEGER NOT NULL DEFAULT 0,
        reviewed_by TEXT,
        reviewed_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (tenant_id, server_id, name)
      );
      CREATE INDEX IF NOT EXISTS ix_cs_mcp_tools_server ON cs_mcp_tools (tenant_id, server_id);
    `);
    this.schemaReady = true;
  }

  /**
   * Run fn inside ONE governed SQLite transaction (sync, audit-chained), so a registry row and its ledger
   * entry land together or not at all. The payload is a non-secret summary.
   */
  private atomically<T>(meta: { tenantId: string; userId: string; mutationType: string; entityId: string; payload: Record<string, unknown> }, fn: () => T): T {
    return withGovernedMutation({
      tenantId: meta.tenantId,
      userId: meta.userId,
      mutationType: meta.mutationType,
      entityType: 'mcp_registry',
      entityId: meta.entityId,
      operation: `mcpRegistry.${meta.mutationType}`,
      payload: meta.payload,
    }, () => fn()).result;
  }

  addServer(input: {
    tenantId: string; userId: string; label: string; transport: McpTransportKind; config: McpServerConfigJson;
    secrets?: McpServerSecrets | null; principalKind: PrincipalKind | 'system'; approvalId?: string | null; serverId?: string;
  }): McpServerRecord {
    this.ensureSchema();
    const serverId = input.serverId ?? `mcp_${randomBytes(6).toString('hex')}`;
    const label = String(input.label ?? '').trim().slice(0, 80) || serverId;
    const hasSecrets = !!input.secrets && (Object.keys(input.secrets.headers ?? {}).length > 0 || Object.keys(input.secrets.env ?? {}).length > 0);
    const secretRef = hasSecrets ? this.vault.seal({ tenantId: input.tenantId, serverId, secrets: input.secrets! }) : null;
    const at = this.now();
    try {
      this.atomically({ tenantId: input.tenantId, userId: input.userId, mutationType: 'MCP_SERVER_ADDED', entityId: serverId, payload: { serverId, transport: input.transport } }, () => {
        getDb().prepare(`INSERT INTO cs_mcp_servers (tenant_id, server_id, label, transport, config_json, secret_ref, status, server_info, last_error, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, 'added', NULL, NULL, ?, ?)`).run(input.tenantId, serverId, label, input.transport, JSON.stringify(input.config), secretRef, at, at);
        this.ledger({
          tenantId: input.tenantId, userId: input.userId, kind: 'mcp.server_added',
          data: { serverId, label, transport: input.transport, principalKind: input.principalKind, approvalId: input.approvalId ?? null, secretsSealed: hasSecrets, configSummary: summarizeConfig(input.transport, input.config) },
        });
      });
    } catch (error) {
      if (secretRef) this.vault.destroy({ secretRef, reason: 'mcp server add rolled back' });
      throw error;
    }
    return this.getServer(input.tenantId, serverId)!;
  }

  getServer(tenantId: string, serverId: string): McpServerRecord | null {
    this.ensureSchema();
    const row = getDb().prepare('SELECT * FROM cs_mcp_servers WHERE tenant_id = ? AND server_id = ?').get(tenantId, serverId) as ServerRow | undefined;
    return row ? serverFromRow(row) : null;
  }

  listServers(tenantId: string): McpServerRecord[] {
    this.ensureSchema();
    return (getDb().prepare('SELECT * FROM cs_mcp_servers WHERE tenant_id = ? ORDER BY created_at ASC').all(tenantId) as unknown as ServerRow[]).map(serverFromRow);
  }

  /** Every server of every tenant — ONLY for provider registration at boot (each provider stays tenant-bound). */
  listAllServers(): McpServerRecord[] {
    this.ensureSchema();
    return (getDb().prepare('SELECT * FROM cs_mcp_servers ORDER BY created_at ASC').all() as unknown as ServerRow[]).map(serverFromRow);
  }

  updateServerStatus(tenantId: string, serverId: string, status: McpServerStatus, extra: { serverInfo?: McpServerInfo | null; lastError?: string | null } = {}): void {
    this.ensureSchema();
    const current = this.getServer(tenantId, serverId);
    if (!current) return;
    getDb().prepare('UPDATE cs_mcp_servers SET status = ?, server_info = ?, last_error = ?, updated_at = ? WHERE tenant_id = ? AND server_id = ?').run(
      status,
      extra.serverInfo === undefined ? (current.serverInfo ? JSON.stringify(current.serverInfo) : null) : (extra.serverInfo ? JSON.stringify(extra.serverInfo) : null),
      extra.lastError === undefined ? current.lastError : (extra.lastError ? String(extra.lastError).slice(0, 500) : null),
      this.now(), tenantId, serverId,
    );
  }

  /**
   * A stdio server's launch line is no longer what the owner confirmed (launch-shape re-check at spawn): status
   * 'changed' (sticky — it is never started again until removed and re-added), atomically with a ledger row.
   */
  markLaunchChanged(input: { tenantId: string; serverId: string; confirmed: string; now: string; reason: string }): void {
    this.ensureSchema();
    const server = this.getServer(input.tenantId, input.serverId);
    if (!server) return;
    const lastError = `The launch line is no longer what was confirmed (confirmed as ${input.confirmed}; now ${input.now}${input.reason ? `: ${input.reason}` : ''}). It will not be started again; remove it and add it again to review it.`.slice(0, 500);
    this.atomically({ tenantId: input.tenantId, userId: 'system', mutationType: 'MCP_SERVER_LAUNCH_CHANGED', entityId: input.serverId, payload: { serverId: input.serverId, confirmed: input.confirmed, now: input.now } }, () => {
      getDb().prepare("UPDATE cs_mcp_servers SET status = 'changed', last_error = ?, updated_at = ? WHERE tenant_id = ? AND server_id = ?").run(lastError, this.now(), input.tenantId, input.serverId);
      this.ledger({ tenantId: input.tenantId, userId: 'system', kind: 'mcp.server_launch_changed', status: 'REFUSED', data: { serverId: input.serverId, label: server.label, confirmed: input.confirmed, now: input.now, reason: input.reason.slice(0, 300) } });
    });
  }

  removeServer(input: { tenantId: string; serverId: string; userId: string; principalKind: PrincipalKind | 'system' }): boolean {
    this.ensureSchema();
    const server = this.getServer(input.tenantId, input.serverId);
    if (!server) return false;
    this.atomically({ tenantId: input.tenantId, userId: input.userId, mutationType: 'MCP_SERVER_REMOVED', entityId: input.serverId, payload: { serverId: input.serverId } }, () => {
      const db = getDb();
      db.prepare('DELETE FROM cs_mcp_tools WHERE tenant_id = ? AND server_id = ?').run(input.tenantId, input.serverId);
      db.prepare('DELETE FROM cs_mcp_servers WHERE tenant_id = ? AND server_id = ?').run(input.tenantId, input.serverId);
      this.ledger({ tenantId: input.tenantId, userId: input.userId, kind: 'mcp.server_removed', data: { serverId: input.serverId, label: server.label, transport: server.transport, principalKind: input.principalKind, vaultCleanup: !!server.secretRef } });
    });
    if (server.secretRef) this.vault.destroy({ secretRef: server.secretRef, reason: `mcp server ${input.serverId} removed` });
    return true;
  }

  listTools(tenantId: string, serverId?: string): McpToolRecord[] {
    this.ensureSchema();
    const rows = serverId
      ? getDb().prepare('SELECT * FROM cs_mcp_tools WHERE tenant_id = ? AND server_id = ? ORDER BY name ASC').all(tenantId, serverId)
      : getDb().prepare('SELECT * FROM cs_mcp_tools WHERE tenant_id = ? ORDER BY server_id ASC, name ASC').all(tenantId);
    return (rows as unknown as ToolRow[]).map(toolFromRow);
  }

  getTool(tenantId: string, serverId: string, name: string): McpToolRecord | null {
    this.ensureSchema();
    const row = getDb().prepare('SELECT * FROM cs_mcp_tools WHERE tenant_id = ? AND server_id = ? AND name = ?').get(tenantId, serverId, name) as ToolRow | undefined;
    return row ? toolFromRow(row) : null;
  }

  /**
   * Reconcile the live catalog with the registry. New -> 'new'+disabled; hash change -> 'changed'+disabled;
   * vanished -> removed. Returns what changed (names only) and ledgers mcp.tools_changed when anything did.
   */
  syncTools(input: { tenantId: string; serverId: string; userId?: string; tools: McpToolSnapshot[]; reason: string }): { added: string[]; changed: string[]; removed: string[]; unchanged: number } {
    this.ensureSchema();
    if (!this.getServer(input.tenantId, input.serverId)) return { added: [], changed: [], removed: [], unchanged: 0 };
    const existing = new Map(this.listTools(input.tenantId, input.serverId).map((t) => [t.name, t]));
    const added: string[] = []; const changed: string[] = []; const removed: string[] = [];
    let unchanged = 0;
    const at = this.now();
    this.atomically({ tenantId: input.tenantId, userId: input.userId ?? 'mcp-hub', mutationType: 'MCP_TOOLS_SYNCED', entityId: input.serverId, payload: { serverId: input.serverId, count: input.tools.length, reason: input.reason } }, () => {
      const db = getDb();
      const seen = new Set<string>();
      for (const snapshot of input.tools) {
        if (seen.has(snapshot.name)) continue;
        seen.add(snapshot.name);
        const hash = mcpToolHash(snapshot);
        const cls = classifyMcpTool(snapshot);
        const prior = existing.get(snapshot.name);
        if (!prior) {
          db.prepare(`INSERT INTO cs_mcp_tools (tenant_id, server_id, name, tool_hash, approved_hash, snapshot_json, tier, base_tier, tier_override, reasons_json, review_state, enabled, reviewed_by, reviewed_at, updated_at)
            VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, 'new', 0, NULL, NULL, ?)`).run(input.tenantId, input.serverId, snapshot.name, hash, JSON.stringify(snapshot), cls.tier, cls.tier, JSON.stringify(cls.reasons), at);
          added.push(snapshot.name);
          continue;
        }
        const tier = prior.tierOverride ? maxTier(cls.tier, prior.tierOverride) : cls.tier;
        if (prior.toolHash !== hash) {
          db.prepare(`UPDATE cs_mcp_tools SET tool_hash = ?, snapshot_json = ?, tier = ?, base_tier = ?, reasons_json = ?, review_state = 'changed', enabled = 0, updated_at = ?
            WHERE tenant_id = ? AND server_id = ? AND name = ?`).run(hash, JSON.stringify(snapshot), tier, cls.tier, JSON.stringify(cls.reasons), at, input.tenantId, input.serverId, snapshot.name);
          changed.push(snapshot.name);
        } else {
          if (prior.baseTier !== cls.tier || prior.tier !== tier) {
            db.prepare('UPDATE cs_mcp_tools SET tier = ?, base_tier = ?, reasons_json = ?, updated_at = ? WHERE tenant_id = ? AND server_id = ? AND name = ?')
              .run(tier, cls.tier, JSON.stringify(cls.reasons), at, input.tenantId, input.serverId, snapshot.name);
          }
          unchanged += 1;
        }
      }
      for (const name of existing.keys()) {
        if (seen.has(name)) continue;
        db.prepare('DELETE FROM cs_mcp_tools WHERE tenant_id = ? AND server_id = ? AND name = ?').run(input.tenantId, input.serverId, name);
        removed.push(name);
      }
      if (added.length || changed.length || removed.length) {
        this.ledger({
          tenantId: input.tenantId, userId: input.userId ?? 'mcp-hub', kind: 'mcp.tools_changed',
          data: { serverId: input.serverId, reason: input.reason, added: added.slice(0, 100), changed: changed.slice(0, 100), removed: removed.slice(0, 100), counts: { added: added.length, changed: changed.length, removed: removed.length } },
        });
      }
    });
    return { added, changed, removed, unchanged };
  }

  /**
   * Operator review. enable=true approves the tool at the hash the operator SAW (ref.toolHash, required) and
   * enables it — refused when the live definition changed since (a rug-pull between table render and click
   * must never be approved unseen); enable=false disables it (the review state is kept; no hash needed).
   * A tierOverride may only RAISE the tier. PROHIBITED is never enabled.
   * The caller (route) MUST have established an operator_typed principal.
   */
  reviewTools(input: {
    tenantId: string; userId: string; principalKind: PrincipalKind | 'system';
    tools: Array<{ serverId: string; name: string; toolHash?: string | null }>; enable: boolean; tierOverride?: RiskTier | null;
  }): { reviewed: McpToolRecord[]; refused: Array<{ toolId: string; reason: string }> } {
    this.ensureSchema();
    const reviewed: McpToolRecord[] = [];
    const refused: Array<{ toolId: string; reason: string }> = [];
    const at = this.now();
    this.atomically({ tenantId: input.tenantId, userId: input.userId, mutationType: 'MCP_TOOLS_REVIEWED', entityId: input.tools.map((t) => t.serverId).filter((v, i, a) => a.indexOf(v) === i).join(',').slice(0, 200) || 'none', payload: { count: input.tools.length, enable: input.enable, tierOverride: input.tierOverride ?? null } }, () => {
      const db = getDb();
      for (const ref of input.tools) {
        const toolId = mcpToolId(ref.serverId, ref.name);
        const tool = this.getTool(input.tenantId, ref.serverId, ref.name);
        if (!tool) { refused.push({ toolId, reason: 'not found for this tenant' }); continue; }
        let override = tool.tierOverride;
        if (input.tierOverride) {
          if (!isRiskTier(input.tierOverride)) { refused.push({ toolId, reason: 'unknown tier' }); continue; }
          if (RISK_ORDER[input.tierOverride] < RISK_ORDER[tool.baseTier]) { refused.push({ toolId, reason: `a tier override may only raise the tier (classified ${tool.baseTier})` }); continue; }
          override = input.tierOverride;
        }
        const tier = override ? maxTier(tool.baseTier, override) : tool.baseTier;
        if (input.enable && tier === 'PROHIBITED') { refused.push({ toolId, reason: 'PROHIBITED tools are never enabled (Solomon prepares, the owner performs)' }); continue; }
        if (input.enable) {
          const seen = typeof ref.toolHash === 'string' ? ref.toolHash.trim() : '';
          if (!seen) { refused.push({ toolId, reason: 'the tool definition hash you reviewed is required to enable it (toolHash)' }); continue; }
          if (seen !== tool.toolHash) { refused.push({ toolId, reason: 'changed since you looked; re-review' }); continue; }
          // Bound to the hash the operator saw AND guarded on it in the same statement: never approve a definition unseen.
          const updated = db.prepare(`UPDATE cs_mcp_tools SET review_state = 'approved', approved_hash = ?, enabled = 1, tier = ?, tier_override = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ?
            WHERE tenant_id = ? AND server_id = ? AND name = ? AND tool_hash = ?`).run(seen, tier, override, input.userId, at, at, input.tenantId, ref.serverId, ref.name, seen) as { changes?: number | bigint };
          if (Number(updated.changes ?? 0) !== 1) { refused.push({ toolId, reason: 'changed since you looked; re-review' }); continue; }
        } else {
          db.prepare('UPDATE cs_mcp_tools SET enabled = 0, tier = ?, tier_override = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE tenant_id = ? AND server_id = ? AND name = ?')
            .run(tier, override, input.userId, at, at, input.tenantId, ref.serverId, ref.name);
        }
        const after = this.getTool(input.tenantId, ref.serverId, ref.name)!;
        reviewed.push(after);
        this.ledger({
          tenantId: input.tenantId, userId: input.userId, kind: 'mcp.tool_reviewed',
          data: { toolId, serverId: ref.serverId, name: ref.name, toolHash: after.toolHash, enabled: after.enabled, reviewState: after.reviewState, tier: after.tier, tierOverride: after.tierOverride, principalKind: input.principalKind },
        });
      }
    });
    return { reviewed, refused };
  }

  /**
   * Approve + enable every READ-tier tool of one server that is 'new' (or approved and unchanged but switched
   * off), each at the hash it was classified READ at. A 'changed' tool is NEVER bulk-approved: its new
   * definition must be reviewed one by one.
   */
  enableAllReadOnly(input: { tenantId: string; userId: string; principalKind: PrincipalKind | 'system'; serverId: string }): { reviewed: McpToolRecord[]; refused: Array<{ toolId: string; reason: string }> } {
    const pending = this.listTools(input.tenantId, input.serverId).filter((t) => t.tier === 'READ' && !isToolRunnable(t));
    const changed = pending.filter((t) => t.reviewState === 'changed');
    const fresh = pending.filter((t) => t.reviewState === 'new' || (t.reviewState === 'approved' && t.approvedHash === t.toolHash));
    const refusedChanged = changed.map((t) => ({ toolId: mcpToolId(t.serverId, t.name), reason: 'its definition changed since it was approved; review it individually' }));
    if (!fresh.length) return { reviewed: [], refused: refusedChanged };
    const result = this.reviewTools({ tenantId: input.tenantId, userId: input.userId, principalKind: input.principalKind, enable: true, tools: fresh.map((t) => ({ serverId: t.serverId, name: t.name, toolHash: t.toolHash })) });
    return { reviewed: result.reviewed, refused: [...refusedChanged, ...result.refused] };
  }

  /** Unseal a server's secrets for a connect (vault-audited). Empty when the server has none. */
  openSecrets(server: McpServerRecord, purpose: string): McpServerSecrets {
    if (!server.secretRef) return { headers: {}, env: {} };
    return this.vault.open({ tenantId: server.tenantId, serverId: server.serverId, secretRef: server.secretRef, purpose });
  }
}

function summarizeConfig(transport: McpTransportKind, config: McpServerConfigJson): Record<string, unknown> {
  if (transport === 'http') {
    const c = config as { url?: string; headerNames?: string[] };
    let origin = '';
    try { origin = new URL(String(c.url ?? '')).origin; } catch { origin = 'invalid'; }
    return { origin, headerNames: (c.headerNames ?? []).slice(0, 20) };
  }
  const c = config as { command?: string; args?: string[]; secretEnvKeys?: string[]; envRefs?: Record<string, string> };
  return { command: String(c.command ?? '').split(/[\\/]/).pop(), argCount: (c.args ?? []).length, envKeys: [...(c.secretEnvKeys ?? []), ...Object.keys(c.envRefs ?? {})].slice(0, 30) };
}
