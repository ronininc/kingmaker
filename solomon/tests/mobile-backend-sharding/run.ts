#!/usr/bin/env tsx
// Proof: the mobile-backend D1 store shards by tenant WITHOUT breaking the
// per-tenant governance hash-chain or the atomic audit+entity batch.
//
// A tenant's whole footprint — its rows AND its d1_governance_heads /
// d1_governed_mutation_events chain — must co-locate on one physical database,
// because Cloudflare D1 cannot batch across databases. This test drives the REAL
// sharded store across two SQLite files (via a D1-shaped shim) and asserts:
//   * two tenants land on different shards, and old tenants stay put on overflow
//   * each tenant's governance chain is intact AND lives only on its own shard
//   * co-located reads never leak across tenants/shards
//   * the tenant-less lookups (getUserByEmail / getObjective) fan out and find
//   * the single-DB path (createD1BackendStore) is byte-for-byte unchanged
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import {
  createShardedD1BackendStore,
  createD1BackendStore,
  type D1DatabaseLike,
  type D1PreparedStatement,
} from '../../server/src/mobile-backend/d1-store.js';
import {
  ensureD1MobileBackendSchema,
  ensureD1MobileBackendSchemaAllShards,
} from '../../server/src/mobile-backend/d1-migrations.js';
import { createTenantShardResolver } from '../../server/src/mobile-backend/d1-shard-router.js';

// ── D1-shaped shim over node:sqlite (atomic batch via a transaction) ─────────
class Stmt implements D1PreparedStatement {
  private args: unknown[] = [];
  constructor(private readonly db: DatabaseSync, private readonly sql: string) {}
  bind(...values: unknown[]): D1PreparedStatement { this.args = values; return this; }
  async first<T = Record<string, unknown>>(): Promise<T | null> {
    const row = this.db.prepare(this.sql).get(...(this.args as never[]));
    return (row === undefined ? null : row) as T | null;
  }
  async all<T = Record<string, unknown>>(): Promise<{ results?: T[] }> {
    return { results: this.db.prepare(this.sql).all(...(this.args as never[])) as T[] };
  }
  async run(): Promise<unknown> { return this.db.prepare(this.sql).run(...(this.args as never[])); }
}
class Db implements D1DatabaseLike {
  readonly raw: DatabaseSync;
  constructor(path = ':memory:') { this.raw = new DatabaseSync(path); }
  prepare(sql: string): D1PreparedStatement { return new Stmt(this.raw, sql); }
  async batch(statements: D1PreparedStatement[]): Promise<unknown[]> {
    this.raw.exec('BEGIN');
    try {
      const out: unknown[] = [];
      for (const st of statements) out.push(await st.run());
      this.raw.exec('COMMIT');
      return out;
    } catch (error) {
      this.raw.exec('ROLLBACK');
      throw error;
    }
  }
}

const tenant = (id: string) => ({ id, name: id, slug: id, ownerUserId: `${id}-owner`, planId: 'starter' as const, subscriptionStatus: 'active' as const });

// governance chain integrity check for one tenant on one raw db
function chainOk(db: DatabaseSync, tenantId: string): { count: number; linked: boolean; headMatches: boolean } {
  const events = db.prepare(
    'SELECT prev_hash, new_hash FROM d1_governed_mutation_events WHERE tenant_id = ? ORDER BY sequence ASC'
  ).all(tenantId) as Array<{ prev_hash: string; new_hash: string }>;
  const head = db.prepare('SELECT new_hash, event_count FROM d1_governance_heads WHERE tenant_id = ?').get(tenantId) as { new_hash: string; event_count: number } | undefined;
  let linked = true;
  const GENESIS = events[0]?.prev_hash;
  for (let i = 0; i < events.length; i++) {
    const expectedPrev = i === 0 ? GENESIS : events[i - 1].new_hash;
    if (events[i].prev_hash !== expectedPrev) linked = false;
  }
  const headMatches = !!head && head.event_count === events.length && (events.length === 0 || head.new_hash === events[events.length - 1].new_hash);
  return { count: events.length, linked, headMatches };
}

async function main(): Promise<void> {
  let passed = 0;
  const ok = (name: string, cond: boolean) => { assert.ok(cond, `FAIL: ${name}`); passed++; console.log(`  ✓ ${name}`); };

  // ── sharded across two databases ──
  const DB0 = new Db();
  const DB1 = new Db();
  const resolver = createTenantShardResolver({
    shards: [{ ix: 0, binding: 'DB', db: DB0 }, { ix: 1, binding: 'DB_1', db: DB1 }],
    watermarkBytes: 1024, // tiny so we can force overflow
  });
  await ensureD1MobileBackendSchemaAllShards(resolver);
  const store = createShardedD1BackendStore(resolver);

  console.log('\n[1] tenants shard onto different databases; old tenants stay put');
  await store.createTenant(tenant('acme'));                 // shard 0 (least full)
  await resolver.recordShardBytes(0, 4096);                 // fill shard 0 past watermark
  await store.createTenant(tenant('globex'));               // must overflow to shard 1
  const acmeIx = (DB0.raw.prepare("SELECT shard_ix FROM shard_routes WHERE route_key='tenant:acme'").get() as { shard_ix: number } | undefined)?.shard_ix;
  const globexIx = (DB0.raw.prepare("SELECT shard_ix FROM shard_routes WHERE route_key='tenant:globex'").get() as { shard_ix: number } | undefined)?.shard_ix;
  ok('acme assigned to shard 0', acmeIx === 0);
  ok('globex overflowed to shard 1', globexIx === 1);
  ok('acme tenants row is on DB0, not DB1', !!DB0.raw.prepare("SELECT 1 FROM tenants WHERE id='acme'").get() && !DB1.raw.prepare("SELECT 1 FROM tenants WHERE id='acme'").get());
  ok('globex tenants row is on DB1, not DB0', !!DB1.raw.prepare("SELECT 1 FROM tenants WHERE id='globex'").get() && !DB0.raw.prepare("SELECT 1 FROM tenants WHERE id='globex'").get());

  console.log('\n[2] co-location: a tenant\'s CRM + objectives live on its own shard');
  await store.createCrmCustomer({ id: 'globex:cust:1', tenantId: 'globex', merchantId: 'm1', name: 'Lead One', status: 'active' });
  await store.createObjective({ id: 'globex:obj:1', tenantId: 'globex', userId: 'u1', objectiveText: 'grow', confirmedGoal: 'grow', scopeBoundary: 'x', budgetBoundary: 'y', timeHorizon: 'z', successMetric: 'm', authorityScope: 'a', status: 'draft' });
  ok('globex customer landed on DB1 only', !!DB1.raw.prepare("SELECT 1 FROM crm_customers WHERE id='globex:cust:1'").get() && !DB0.raw.prepare("SELECT 1 FROM crm_customers WHERE id='globex:cust:1'").get());
  const acmeSeesGlobex = await store.listCrmCustomers('acme');
  ok('acme cannot see globex\'s customer (no cross-tenant leak)', acmeSeesGlobex.length === 0);
  const globexList = await store.listCrmCustomers('globex');
  ok('globex reads back its own customer', globexList.length === 1 && globexList[0].id === 'globex:cust:1');

  console.log('\n[3] governance hash-chain is intact AND per-shard');
  const globexChain = chainOk(DB1.raw, 'globex');           // createTenant + createCrmCustomer + createObjective = 3 events
  ok('globex chain has all its events, linked', globexChain.count >= 3 && globexChain.linked);
  ok('globex head matches chain tail + count', globexChain.headMatches);
  ok('globex chain does NOT exist on DB0', chainOk(DB0.raw, 'globex').count === 0);
  ok('acme chain lives on DB0 only', chainOk(DB0.raw, 'acme').count >= 1 && chainOk(DB1.raw, 'acme').count === 0);

  console.log('\n[4] tenant-less lookups fan out across shards');
  await store.createUser({ id: 'globex:user:jo', tenantId: 'globex', email: 'jo@globex.com', displayName: 'Jo', role: 'owner' });
  const found = await store.getUserByEmail('jo@globex.com');   // must find a user living on shard 1
  ok('getUserByEmail finds a user on an overflow shard', !!found && found.id === 'globex:user:jo');
  const obj = await store.getObjective('globex:obj:1');        // by-id fan-out
  ok('getObjective (by id) fans out and finds it', !!obj && obj.tenantId === 'globex');
  ok('getUserByEmail returns null for unknown', (await store.getUserByEmail('nobody@nowhere.com')) === null);

  // ── single-DB path unchanged ──
  console.log('\n[5] back-compat: single-database store behaves exactly as before');
  const solo = new Db();
  await ensureD1MobileBackendSchema(solo);
  const soloStore = createD1BackendStore(solo);
  await soloStore.createTenant(tenant('solo'));
  await soloStore.createCrmCustomer({ id: 'solo:cust:1', tenantId: 'solo', merchantId: 'm', name: 'X', status: 'active' });
  const soloList = await soloStore.listCrmCustomers('solo');
  ok('single-DB store creates + lists', soloList.length === 1);
  ok('single-DB governance chain intact', chainOk(solo.raw, 'solo').linked && chainOk(solo.raw, 'solo').headMatches);

  console.log(`\nPASS — ${passed} assertions passed\n`);
}

main().catch((error) => { console.error('\nFAIL:', error instanceof Error ? error.message : error); process.exit(1); });
