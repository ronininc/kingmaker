// ToolCatalog (WP2) — the ONE universal tool list the planners see: the union of every registered
// ToolProvider's listTools(), cached 5 s per tenant.
//
//  - A provider that throws (or hangs past its deadline) is dropped and logged; the others still list.
//  - PROHIBITED and disabled tools are hidden from planners (list()/search()). get() still describes them so
//    the ToolGate can recompute and refuse; consumers must honour `enabled` and the tier.
//  - cs_tool_overrides(tenant_id, tool_id, enabled) lets the operator enable/disable a tool for a tenant. An
//    override NEVER changes a tier (the descriptor's floor is the provider's; the EffectModel only raises), and it can
//    only NARROW: a tool its provider reports disabled (unreviewed MCP, mac/browser off in settings) stays disabled.
//  - An MCP provider may only publish ids under its own `mcp:<serverId>:` namespace, so a third-party server
//    cannot shadow a built-in tool id; a first-registered provider wins any other collision.
//  - invalidate() runs on every `catalog.changed` event of a tenant the catalog has listed.
import {
  CS_KEYS, RISK_ORDER, getControlService, listToolProviders,
  type ControlEventBus, type ToolCatalog, type ToolDescriptor, type ToolProvider,
} from '../contracts.js';
import { appendAuditEvent, getDb } from '../../../storage/db.js';
import { logger } from '../../../utils/logging.js';
import { rankTools } from './retrieval.js';

export const CATALOG_CACHE_MS = 5_000;
export const PROVIDER_LIST_TIMEOUT_MS = 4_000;

interface CacheEntry { at: number; tools: ToolDescriptor[] }

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} timed out after ${ms} ms`)), ms);
    t.unref?.();
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/** Provider id a tool id belongs to when no listing has been seen yet: 'mac.x'→'mac', 'mcp:gh:x'→'mcp:gh', 'reminders.x'→'goals'. */
export function inferProviderId(toolId: string): string {
  if (toolId.startsWith('mcp:')) return toolId.split(':').slice(0, 2).join(':');
  const head = toolId.split('.')[0] ?? toolId;
  return head === 'reminders' ? 'goals' : head;
}

function sanitizeDescriptor(raw: unknown, provider: ToolProvider): ToolDescriptor | null {
  if (!raw || typeof raw !== 'object') return null;
  const d = raw as Partial<ToolDescriptor>;
  if (typeof d.toolId !== 'string' || !d.toolId.trim() || d.toolId.length > 200) return null;
  if (!d.riskTier || !(d.riskTier in RISK_ORDER)) return null;
  if (!d.inputSchema || typeof d.inputSchema !== 'object' || Array.isArray(d.inputSchema)) return null;
  const isMcp = provider.source === 'mcp' || provider.providerId.startsWith('mcp:');
  if (isMcp && !d.toolId.startsWith(`${provider.providerId}:`)) return null;
  if (!isMcp && d.toolId.startsWith('mcp:')) return null;
  const words = (xs: unknown): string[] => (Array.isArray(xs) ? xs.filter((x): x is string => typeof x === 'string').map((x) => x.toLowerCase().trim()).filter(Boolean).slice(0, 40) : []);
  return {
    toolId: d.toolId,
    providerId: provider.providerId,
    source: provider.source,
    title: String(d.title ?? d.toolId).slice(0, 120),
    description: String(d.description ?? '').slice(0, 2_000),
    inputSchema: d.inputSchema,
    riskTier: d.riskTier,
    actionClass: String(d.actionClass ?? d.toolId),
    reversible: !!d.reversible,
    externalWrite: !!d.externalWrite,
    movesMoney: !!d.movesMoney,
    touchesPrivateData: !!d.touchesPrivateData,
    untrustedDescription: isMcp ? true : !!d.untrustedDescription,
    enabled: d.enabled !== false,
    keywords: words(d.keywords),
    verbs: words(d.verbs),
    latencyClass: d.latencyClass ?? 'fast',
  };
}

export class ControlToolCatalog implements ToolCatalog {
  private cache = new Map<string, CacheEntry>();
  private owner = new Map<string, string>();
  private subscriptions = new Map<string, { bus: ControlEventBus; unsubscribe: () => void }>();
  private tableReady = false;

  constructor(private opts: { now?: () => number; ttlMs?: number; providerTimeoutMs?: number } = {}) {}

  private now(): number { return this.opts.now?.() ?? Date.now(); }

  private ensureTable(): void {
    if (this.tableReady) return;
    getDb().exec(`CREATE TABLE IF NOT EXISTS cs_tool_overrides (
      tenant_id TEXT NOT NULL,
      tool_id TEXT NOT NULL,
      enabled INTEGER NOT NULL,
      updated_at TEXT NOT NULL,
      updated_by TEXT,
      PRIMARY KEY (tenant_id, tool_id)
    )`);
    this.tableReady = true;
  }

  /** Operator overrides for a tenant; null when they cannot be read (callers then fail closed). */
  private overrides(tenantId: string): Map<string, boolean> | null {
    try {
      this.ensureTable();
      const rows = getDb().prepare('SELECT tool_id, enabled FROM cs_tool_overrides WHERE tenant_id = ?').all(tenantId) as Array<{ tool_id: string; enabled: number }>;
      return new Map(rows.map((r) => [r.tool_id, r.enabled === 1]));
    } catch (error) {
      logger.warn('control-surface.catalog', 'tool overrides unreadable — every tool is treated as disabled (fail closed)', { error: error instanceof Error ? error.message : String(error) });
      return null;
    }
  }

  /** Enable or disable one tool for a tenant (never changes its tier). Audited. */
  setOverride(input: { tenantId: string; toolId: string; enabled: boolean; actor: string; principalKind: string }): void {
    this.ensureTable();
    getDb().prepare(`INSERT INTO cs_tool_overrides (tenant_id, tool_id, enabled, updated_at, updated_by) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id, tool_id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(input.tenantId, input.toolId, input.enabled ? 1 : 0, new Date().toISOString(), input.actor);
    appendAuditEvent({
      tenantId: input.tenantId, userId: input.actor, mutationType: 'control_surface.tool_override', entityType: 'cs_tool', entityId: input.toolId,
      payload: { toolId: input.toolId, enabled: input.enabled, principalKind: input.principalKind },
    });
    this.invalidate(input.tenantId);
    getControlService<ControlEventBus>(CS_KEYS.events)?.publish({ type: 'catalog.changed', tenantId: input.tenantId, at: new Date().toISOString(), data: { toolId: input.toolId, enabled: input.enabled, source: 'override' } });
  }

  private subscribe(tenantId: string): void {
    const bus = getControlService<ControlEventBus>(CS_KEYS.events);
    const existing = this.subscriptions.get(tenantId);
    if (!bus || existing?.bus === bus) return;
    existing?.unsubscribe();
    const unsubscribe = bus.subscribe(tenantId, (event) => { if (event.type === 'catalog.changed') this.cache.delete(tenantId); });
    this.subscriptions.set(tenantId, { bus, unsubscribe });
  }

  private async raw(tenantId: string): Promise<ToolDescriptor[]> {
    this.subscribe(tenantId);
    const hit = this.cache.get(tenantId);
    if (hit && this.now() - hit.at < (this.opts.ttlMs ?? CATALOG_CACHE_MS)) return hit.tools;
    const providers = listToolProviders();
    const listed = await Promise.all(providers.map(async (provider) => {
      try {
        const tools = await withTimeout(Promise.resolve().then(() => provider.listTools({ tenantId })), this.opts.providerTimeoutMs ?? PROVIDER_LIST_TIMEOUT_MS, `provider ${provider.providerId}`);
        return { provider, tools: Array.isArray(tools) ? tools : [] };
      } catch (error) {
        logger.warn('control-surface.catalog', `provider ${provider.providerId} dropped from the catalog`, { error: error instanceof Error ? error.message : String(error) });
        return { provider, tools: [] as ToolDescriptor[] };
      }
    }));
    const seen = new Set<string>();
    const tools: ToolDescriptor[] = [];
    for (const { provider, tools: raw } of listed) {
      for (const r of raw) {
        const d = sanitizeDescriptor(r, provider);
        if (!d) { logger.warn('control-surface.catalog', `invalid tool descriptor from ${provider.providerId} ignored`); continue; }
        if (seen.has(d.toolId)) { logger.warn('control-surface.catalog', `duplicate tool id ${d.toolId} from ${provider.providerId} ignored (first provider wins)`); continue; }
        seen.add(d.toolId);
        this.owner.set(d.toolId, provider.providerId);
        tools.push(d);
      }
    }
    this.cache.set(tenantId, { at: this.now(), tools });
    return tools;
  }

  private async effective(tenantId: string): Promise<ToolDescriptor[]> {
    const tools = await this.raw(tenantId);
    const overrides = this.overrides(tenantId);
    // An override can only NARROW: effective = provider.enabled && (override ?? true). The provider's own disabled
    // state (an MCP tool not yet reviewed, or marked for re-review; mac/browser not enabled in settings) always wins,
    // so no operator override can re-enable what the provider's own gate has switched off.
    return tools.map((d) => ({ ...d, enabled: overrides === null ? false : d.enabled && (overrides.get(d.toolId) ?? true) }));
  }

  /** The provider's OWN enabled state for a tool (before any tenant override); null when the tool is not listed. */
  async providerEnabled(tenantId: string, toolId: string): Promise<boolean | null> {
    const d = (await this.raw(tenantId)).find((x) => x.toolId === toolId);
    return d ? d.enabled : null;
  }

  async list(tenantId: string, opts: { includeDisabled?: boolean } = {}): Promise<ToolDescriptor[]> {
    const tools = await this.effective(tenantId);
    return opts.includeDisabled ? tools : tools.filter((d) => d.enabled && d.riskTier !== 'PROHIBITED');
  }

  async get(tenantId: string, toolId: string): Promise<ToolDescriptor | null> {
    return (await this.effective(tenantId)).find((d) => d.toolId === toolId) ?? null;
  }

  async search(tenantId: string, text: string, k: number, opts: { goalKeywords?: string[] } = {}): Promise<Array<{ descriptor: ToolDescriptor; score: number }>> {
    return rankTools(await this.list(tenantId), text, k, opts).map((r) => ({ descriptor: r.descriptor, score: r.score }));
  }

  providerFor(toolId: string): ToolProvider | null {
    const id = this.owner.get(toolId) ?? inferProviderId(toolId);
    return listToolProviders().find((p) => p.providerId === id) ?? null;
  }

  invalidate(tenantId?: string): void {
    if (tenantId) this.cache.delete(tenantId); else this.cache.clear();
  }
}
