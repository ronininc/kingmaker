import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage } from '../storage/db.js';
import { cacheKey } from '../intelligence/evidence-cache.js';
import { normalizeTenantId } from './tenant-context.js';
import { LOCAL_PRIMARY_TENANT } from './tenant-constants.js';

// LEARNED-SEARCH STORE — durable, spine-backed recall of SAFE_LOCAL search results.
//
// The in-memory EvidenceCache forgets on restart and after 6h, so Solomon re-searches the
// SAME task every session — the operator's "it shouldn't have to search every time; when a
// task is requested again it shouldn't forget." This persists (tenantId, normalized-query) →
// search results on the governance SQLite spine so a repeated task RECALLS instead of
// re-searching and survives a restart.
//
// Scope + safety: it caches PUBLIC search snippets only (no tenant PII), is tenant-scoped so
// nothing bleeds across tenants, expires MONTHLY so stale knowledge re-arms on its own, and
// every operation is fail-OPEN — any storage error yields a miss/no-op so the live retrieval
// path is never broken by the cache.

export const LEARNED_SEARCH_TTL_MS = 30 * 24 * 60 * 60 * 1000; // one month; stale knowledge re-arms

function ensure(db: DatabaseSync): void {
  db.prepare(`CREATE TABLE IF NOT EXISTS learned_search (
    tenant_id  TEXT NOT NULL,
    query_key  TEXT NOT NULL,
    query      TEXT NOT NULL,
    results_json TEXT NOT NULL,
    stored_at  INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    PRIMARY KEY (tenant_id, query_key)
  )`).run();
}

export function rememberLearnedSearch<T>(
  tenantId: string,
  query: string,
  results: T,
  now: number = Date.now(),
  ttlMs: number = LEARNED_SEARCH_TTL_MS,
): { stored: boolean } {
  const tenant = normalizeTenantId(tenantId);
  const key = cacheKey(query);
  if (!tenant || !key) return { stored: false };
  try {
    return getGovernanceStorage().transaction('rememberLearnedSearch', (db) => {
      ensure(db);
      db.prepare(
        `INSERT OR REPLACE INTO learned_search (tenant_id, query_key, query, results_json, stored_at, expires_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(tenant, key, query, JSON.stringify(results), now, now + ttlMs);
      return { stored: true };
    });
  } catch {
    return { stored: false }; // fail-open: recall is an enhancement, never a dependency
  }
}

export type RecallResult<T> = { hit: false } | { hit: true; results: T; storedAt: number; ageMs: number };

export function recallLearnedSearch<T>(tenantId: string, query: string, now: number = Date.now()): RecallResult<T> {
  const tenant = normalizeTenantId(tenantId);
  const key = cacheKey(query);
  if (!tenant || !key) return { hit: false };
  try {
    return getGovernanceStorage().transaction('recallLearnedSearch', (db): RecallResult<T> => {
      ensure(db);
      const row = db.prepare(
        `SELECT results_json, stored_at, expires_at FROM learned_search WHERE tenant_id = ? AND query_key = ?`,
      ).get(tenant, key) as { results_json?: string; stored_at?: number; expires_at?: number } | undefined;
      if (!row || typeof row.results_json !== 'string') return { hit: false };
      if (Number(row.expires_at) <= now) return { hit: false }; // expired → re-arm by re-searching
      try {
        return { hit: true, results: JSON.parse(row.results_json) as T, storedAt: Number(row.stored_at), ageMs: now - Number(row.stored_at) };
      } catch {
        return { hit: false };
      }
    });
  } catch {
    return { hit: false };
  }
}

// ── LEARNED ANSWERS ──────────────────────────────────────────────────────────
// The search store above remembers snippet RESULTS; this remembers the full synthesized
// ANSWER (search + page-read + synthesis — the most expensive path), so a repeated question
// recalls the whole grounded answer across restarts instead of re-deriving it. Public-web
// answers are not tenant-specific ("the deepest lake in the world" is the same for everyone
// and carries no tenant data), so they key on the normalized query alone. Same monthly TTL,
// same fail-open contract.

const LEARNED_ANSWER_DDL = `CREATE TABLE IF NOT EXISTS learned_answer (
    tenant_id   TEXT NOT NULL,
    query_key   TEXT NOT NULL,
    query       TEXT NOT NULL,
    answer_json TEXT NOT NULL,
    stored_at   INTEGER NOT NULL,
    expires_at  INTEGER NOT NULL,
    PRIMARY KEY (tenant_id, query_key)
  )`;

function ensureAnswer(db: DatabaseSync): void {
  db.prepare(LEARNED_ANSWER_DDL).run();
  // A grounded QUERY can carry tenant-specific text (customer names, emails, account references), so a
  // global answer row could be recalled by a DIFFERENT tenant submitting the same text. Partition by
  // tenant. Migrate a legacy global (no tenant_id) table by dropping it — it is a regenerable cache, so
  // recompute rather than back-fill rows to an unknown tenant.
  const cols = db.prepare(`PRAGMA table_info(learned_answer)`).all() as Array<{ name?: string }>;
  if (!cols.some((c) => c.name === 'tenant_id')) {
    db.prepare(`DROP TABLE learned_answer`).run();
    db.prepare(LEARNED_ANSWER_DDL).run();
  }
}

// Full ANSWERS are word-order SENSITIVE ("Did Alice hire Bob?" != "Did Bob hire Alice?"), unlike the
// order-INSENSITIVE search cacheKey (which sorts tokens). Normalize case/whitespace/punctuation but
// PRESERVE word order, so inverse questions never collide on one durable answer and get served each
// other's synthesized answer for the 30-day lifetime.
function answerKey(query: string): string {
  return String(query ?? '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}

// The durable answer tier is a fail-open CACHE: an absent/unknown tenant (e.g. a grounding call that
// carries no tenant) must skip caching, never throw. normalizeTenantId throws on an unknown tenant, so
// resolve defensively — null means "no tenant-scoped cache for this call", which is always safe.
function safeTenant(tenantId: string): string | null {
  // The canonical local-first single-operator tenant is ALWAYS a valid cache partition. In
  // local/default mode (guest → 'primary', the flagship's one-operator-per-device posture) there
  // may be no formal tenant row, but Solomon must still RETAIN what it learned under it — otherwise
  // the durable answer store fail-opens to a permanent no-op and the operator's own answers are
  // forgotten every restart. It stays tenant-partitioned: another tenant's key can never collide
  // with 'primary', so recognizing the local default here adds no cross-tenant reach.
  if (String(tenantId ?? '').trim() === LOCAL_PRIMARY_TENANT) return LOCAL_PRIMARY_TENANT;
  try { return normalizeTenantId(tenantId) || null; } catch { return null; }
}

export function rememberLearnedAnswer<T>(
  tenantId: string,
  query: string,
  answer: T,
  now: number = Date.now(),
  ttlMs: number = LEARNED_SEARCH_TTL_MS,
): { stored: boolean } {
  const tenant = safeTenant(tenantId);
  const key = answerKey(query);
  if (!tenant || !key) return { stored: false };
  try {
    return getGovernanceStorage().transaction('rememberLearnedAnswer', (db) => {
      ensureAnswer(db);
      db.prepare(
        `INSERT OR REPLACE INTO learned_answer (tenant_id, query_key, query, answer_json, stored_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(tenant, key, query, JSON.stringify(answer), now, now + ttlMs);
      return { stored: true };
    });
  } catch {
    return { stored: false };
  }
}

export function recallLearnedAnswer<T>(tenantId: string, query: string, now: number = Date.now()): { hit: false } | { hit: true; answer: T; storedAt: number; ageMs: number } {
  const tenant = safeTenant(tenantId);
  const key = answerKey(query);
  if (!tenant || !key) return { hit: false };
  try {
    return getGovernanceStorage().transaction('recallLearnedAnswer', (db): { hit: false } | { hit: true; answer: T; storedAt: number; ageMs: number } => {
      ensureAnswer(db);
      const row = db.prepare(
        `SELECT answer_json, stored_at, expires_at FROM learned_answer WHERE tenant_id = ? AND query_key = ?`,
      ).get(tenant, key) as { answer_json?: string; stored_at?: number; expires_at?: number } | undefined;
      if (!row || typeof row.answer_json !== 'string') return { hit: false };
      if (Number(row.expires_at) <= now) {
        // Past its retention: delete the row so unique synthesized answers cannot accumulate
        // indefinitely or be retained beyond the stated one-month lifetime.
        db.prepare(`DELETE FROM learned_answer WHERE tenant_id = ? AND query_key = ?`).run(tenant, key);
        return { hit: false };
      }
      try {
        return { hit: true, answer: JSON.parse(row.answer_json) as T, storedAt: Number(row.stored_at), ageMs: now - Number(row.stored_at) };
      } catch {
        return { hit: false };
      }
    });
  } catch {
    return { hit: false };
  }
}

// ── FORGET (re-arm) ──────────────────────────────────────────────────────────
// The operator saying "that's wrong, forget it": drop a specific remembered entry so a wrong
// answer/result never comes back on recall. Fail-open — a storage error is a no-op, not a throw.
export function forgetLearnedAnswer(tenantId: string, query: string): { removed: number } {
  const tenant = safeTenant(tenantId);
  const key = answerKey(query);
  if (!tenant || !key) return { removed: 0 };
  try {
    return getGovernanceStorage().transaction('forgetLearnedAnswer', (db) => {
      ensureAnswer(db);
      const info = db.prepare(`DELETE FROM learned_answer WHERE tenant_id = ? AND query_key = ?`).run(tenant, key);
      return { removed: Number(info.changes ?? 0) };
    });
  } catch {
    return { removed: 0 };
  }
}

export function forgetLearnedSearch(tenantId: string, query: string): { removed: number } {
  const tenant = normalizeTenantId(tenantId);
  const key = cacheKey(query);
  if (!tenant || !key) return { removed: 0 };
  try {
    return getGovernanceStorage().transaction('forgetLearnedSearch', (db) => {
      ensure(db);
      const info = db.prepare(`DELETE FROM learned_search WHERE tenant_id = ? AND query_key = ?`).run(tenant, key);
      return { removed: Number(info.changes ?? 0) };
    });
  } catch {
    return { removed: 0 };
  }
}

/** Drop a tenant's expired rows (housekeeping; safe to call opportunistically). */
export function pruneExpiredLearnedSearch(now: number = Date.now()): { removed: number } {
  try {
    return getGovernanceStorage().transaction('pruneExpiredLearnedSearch', (db) => {
      ensure(db);
      ensureAnswer(db);
      const searchInfo = db.prepare(`DELETE FROM learned_search WHERE expires_at <= ?`).run(now);
      // learned_answer shares the one-month lifetime and must be pruned too, or unique synthesized
      // answers accumulate indefinitely despite the advertised expiry.
      const answerInfo = db.prepare(`DELETE FROM learned_answer WHERE expires_at <= ?`).run(now);
      return { removed: Number(searchInfo.changes ?? 0) + Number(answerInfo.changes ?? 0) };
    });
  } catch {
    return { removed: 0 };
  }
}
