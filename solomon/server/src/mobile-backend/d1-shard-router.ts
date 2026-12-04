import type { D1DatabaseLike } from './d1-store.js';

// Mobile-backend D1 sharding — the 10 GB-per-database bypass.
//
// Cloudflare D1 caps ONE database at 10 GB but grants 50,000 per account and its
// own docs say the fix for "Exceeded maximum DB size" is to shard across
// databases. Here the shard key is the TENANT, because this backend has a HARD
// constraint the commerce-spine nodes don't: every write is one atomic
// `db.batch([...entity, audit, head])` and the governance hash-chain
// (d1_governance_heads / d1_governed_mutation_events) is per-tenant. You cannot
// batch across two D1 databases — so a tenant's entire footprint, INCLUDING its
// governance chain, must live on one shard. Tenant == aggregate root makes that
// exact: routing by tenant keeps every governed batch on a single database, and
// the fat tables (d1_governed_mutation_events, generated_artifacts, decisions)
// shard together with the tenant that owns them.
//
// Assignment is STICKY (shard_routes, in shard 0) — a tenant maps to one shard
// for life; adding a shard only redirects NEW tenants, never migrates existing
// ones. The two tenant-less lookups the store makes (by email / token / entity
// id) fan out across shards instead of routing.

export interface ShardResolver {
  /** Shard 0 — the primary DB that holds the routing registry. */
  primary(): D1DatabaseLike;
  /** Resolve (and stickily assign on first sight) the DB a tenant's data lives in. */
  forTenant(tenantId: string): Promise<D1DatabaseLike>;
  /** Every shard DB — for the tenant-less fan-out reads (login, by-id). */
  all(): D1DatabaseLike[];
}

/** Back-compat: a single database behaves as shard 0 with no registry. This is
 *  what `createD1BackendStore(db)` uses, so existing single-DB deployments are
 *  byte-for-byte unchanged. */
export function singleShardResolver(db: D1DatabaseLike): ShardResolver {
  return { primary: () => db, forTenant: async () => db, all: () => [db] };
}

export interface ShardHandle {
  ix: number;        // 0 = primary (registry lives here)
  binding: string;   // wrangler binding name, e.g. 'DB' | 'DB_1' — for observability
  db: D1DatabaseLike;
}

export interface TenantShardOptions {
  shards: ShardHandle[];        // must include ix 0
  watermarkBytes?: number;      // a shard stops taking NEW tenants at/over this size (default 9 GB)
}

const iso = () => new Date().toISOString();

export class TenantShardResolver implements ShardResolver {
  private readonly byIx = new Map<number, ShardHandle>();
  private readonly cache = new Map<string, number>(); // tenantId -> shard_ix
  private readonly watermark: number;
  private ensured = false;

  constructor(private readonly opts: TenantShardOptions) {
    for (const s of opts.shards) this.byIx.set(s.ix, s);
    if (!this.byIx.has(0)) throw new Error('TenantShardResolver: shard 0 (primary) is required');
    this.watermark = opts.watermarkBytes ?? 9 * 1024 * 1024 * 1024;
  }

  primary(): D1DatabaseLike { return this.byIx.get(0)!.db; }
  all(): D1DatabaseLike[] { return this.opts.shards.map((s) => s.db); }

  private async ensureRegistry(): Promise<void> {
    if (this.ensured) return;
    const db = this.primary();
    await db.batch([
      db.prepare(`CREATE TABLE IF NOT EXISTS shard_catalog (
        shard_ix INTEGER PRIMARY KEY, binding TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'active', approx_bytes INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL)`),
      db.prepare(`CREATE TABLE IF NOT EXISTS shard_routes (
        route_key TEXT PRIMARY KEY, tenant_id TEXT NOT NULL,
        shard_ix INTEGER NOT NULL, created_at TEXT NOT NULL)`),
    ]);
    for (const s of this.opts.shards) {
      await db.prepare(`INSERT OR IGNORE INTO shard_catalog (shard_ix, binding, state, approx_bytes, created_at)
        VALUES (?, ?, 'active', 0, ?)`).bind(s.ix, s.binding, iso()).run();
    }
    this.ensured = true;
  }

  // THE tunable placement policy: least-full active shard under the watermark.
  private async pickWriteShard(): Promise<number> {
    const db = this.primary();
    const { results } = await db
      .prepare(`SELECT shard_ix, approx_bytes FROM shard_catalog WHERE state = 'active' ORDER BY approx_bytes ASC`)
      .all<{ shard_ix: number; approx_bytes: number }>();
    for (const r of results ?? []) {
      if (r.approx_bytes < this.watermark && this.byIx.has(r.shard_ix)) return r.shard_ix;
    }
    return 0; // all shards full (or none registered) → fall back to primary; operator adds a shard
  }

  async forTenant(tenantId: string): Promise<D1DatabaseLike> {
    const key = String(tenantId ?? '').trim();
    if (!key) return this.primary();
    const cached = this.cache.get(key);
    if (cached !== undefined) return this.byIx.get(cached)!.db;

    await this.ensureRegistry();
    const db = this.primary();
    const routeKey = `tenant:${key}`;
    let ix: number;
    const hit = await db.prepare(`SELECT shard_ix FROM shard_routes WHERE route_key = ?`).bind(routeKey).first<{ shard_ix: number }>();
    if (hit) {
      ix = hit.shard_ix;
    } else {
      ix = await this.pickWriteShard();
      await db.prepare(`INSERT OR IGNORE INTO shard_routes (route_key, tenant_id, shard_ix, created_at) VALUES (?, ?, ?, ?)`)
        .bind(routeKey, key, ix, iso()).run();
      // re-read in case a concurrent create won the INSERT OR IGNORE race
      const settled = await db.prepare(`SELECT shard_ix FROM shard_routes WHERE route_key = ?`).bind(routeKey).first<{ shard_ix: number }>();
      ix = settled ? settled.shard_ix : ix;
    }
    if (!this.byIx.has(ix)) ix = 0;
    this.cache.set(key, ix);
    return this.byIx.get(ix)!.db;
  }

  // ── operations ────────────────────────────────────────────────────────────
  /** Register a freshly-provisioned shard so new tenants can flow to it. */
  async addShard(handle: ShardHandle): Promise<void> {
    this.byIx.set(handle.ix, handle);
    this.opts.shards.push(handle);
    this.ensured = false;
    await this.ensureRegistry();
  }
  /** Record a shard's last-observed size (feeds the watermark / write-shard picker). */
  async recordShardBytes(ix: number, bytes: number): Promise<void> {
    await this.ensureRegistry();
    await this.primary().prepare(`UPDATE shard_catalog SET approx_bytes = ? WHERE shard_ix = ?`).bind(bytes, ix).run();
  }
  /** Stop a shard from taking NEW tenants (existing tenants keep using it). */
  async sealShard(ix: number): Promise<void> {
    await this.ensureRegistry();
    await this.primary().prepare(`UPDATE shard_catalog SET state = 'readonly' WHERE shard_ix = ?`).bind(ix).run();
  }
}

export function createTenantShardResolver(opts: TenantShardOptions): TenantShardResolver {
  return new TenantShardResolver(opts);
}
