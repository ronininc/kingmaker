// NATIVE EXTRACTION — the per-run credit ledger for Solomon's paid artifact producers (App Forge builds; the
// same ledger shape serves Lead Engine runs). Ports the run-accounting half of the standalone Python apps that
// the earlier extraction left behind:
//   apps/leadengine/backend/app/routers/runs.py      (_debit_one_credit, idempotent create_run, 429 refund)
//   apps/leadengine/backend/app/jobs/runner.py       (_refund_one_credit, reconcile_pending_runs, eviction)
//   apps/appforge/backend/app/jobs/runner.py         (pending-build caps, _evict_finished_builds)
//   apps/*/backend/app/throttle.py                   (LRU-bounded sliding-window limiter)
// and the tests that pin their semantics (test_run_refund, test_runs_atomic_credit, test_runs_credit,
// test_runner_pending_limit, test_runner_recovery, test_runner_rollback, test_build_eviction,
// test_throttle_eviction).
//
// Invariants (verbatim in intent):
//   • A run is funded by exactly ONE credit, debited ATOMICALLY (a single conditional UPDATE is both the guard
//     and the debit) — two concurrent reservations can never both spend one credit; the balance never goes < 0.
//   • A reservation that is REJECTED (pending cap / no credit) charges nothing and leaves no orphan run row.
//   • An Idempotency-Key retry returns the ORIGINAL run: no second debit, no duplicate run. A key is bound to the
//     request that first used it (its prompt sha256): the same key with a DIFFERENT request is refused
//     (IdempotencyKeyReusedError → 422 IDEMPOTENCY_KEY_REUSED), never answered with the first request's run.
//   • A run that FAILS terminally (exception, empty acquisition, interrupted by restart) is marked 'error' AND
//     refunded — EXACTLY once. The refund is gated by an atomic credit_refunded false→true flip, so the failure
//     path, restart recovery and retries can never double-refund. Admins are unlimited (no debit, no refund).
//   • The pending backlog (queued + running) is capped globally and per subscriber — DURABLY (counted from the
//     ledger rows inside the reservation transaction, so a restart cannot reset the counters).
//   • Finished-run artifacts are evicted beyond a per-subscriber / global retention cap, OLDEST-FIRST; the row
//     is KEPT (history stays honest) and marked evicted so a download reports "gone", never a dangling path.
//   • Every committed run carries a PROVENANCE record (what produced it, from which prompt hash, which lane,
//     which artifact hash) and every credit movement is appended to a hash-chained event log.
//
// Durable in SQLite (node:sqlite, the spine's storage primitive — same pattern as pending-production-store).
// The path is injectable; ':memory:' keeps the proof hermetic.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { getSqliteDir } from '../../utils/runtime-paths.js';

export type RunStatus = 'queued' | 'running' | 'done' | 'error';

export interface RunRow {
  id: string;
  subscriberId: string;
  idempotencyKey: string | null;
  promptSha256: string;
  status: RunStatus;
  stage: string;
  message: string;
  creditDebited: boolean;
  creditRefunded: boolean;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  appName: string | null;
  artifactRef: string | null;
  evicted: boolean;
}

export interface RunProvenance {
  runId: string;
  subscriberId: string;
  product: string;
  promptSha256: string;
  planSource: string;
  planProviderLane: string;
  codegenEngine: string;
  baas: string;
  fileCount: number;
  artifactSha256: string;
  artifactBytes: number;
  publicUrl: string | null;
  steps: string[];
  reservedAt: string;
  finishedAt: string;
  /** Product-specific facts (e.g. Lead Engine: industry, motion, lead count, distress-list hash). Covered
   *  by recordSha256 like every other field. */
  detail?: Record<string, string | number | boolean | null>;
  /** sha256 over the canonical JSON of every field above — tamper evidence for the record. */
  recordSha256?: string;
}

export interface LedgerEvent { seq: number; runId: string | null; subscriberId: string; kind: string; delta: number; at: string; prevHash: string; hash: string }

export class PendingRunLimitError extends Error {
  constructor(readonly scope: 'global' | 'subscriber') {
    super(`pending run limit reached (${scope})`);
    this.name = 'PendingRunLimitError';
  }
}

export class InsufficientCreditError extends Error {
  constructor() {
    super('purchase_required');
    this.name = 'InsufficientCreditError';
  }
}

/** The Idempotency-Key already names a run made from a DIFFERENT request (Stripe-style key reuse refusal). */
export class IdempotencyKeyReusedError extends Error {
  readonly code = 'IDEMPOTENCY_KEY_REUSED';
  constructor(readonly runId: string) {
    super('IDEMPOTENCY_KEY_REUSED: this Idempotency-Key was already used for a different request.');
    this.name = 'IdempotencyKeyReusedError';
  }
}

export interface RunLedgerOptions {
  /** SQLite file. ':memory:' for hermetic proofs. Default: <sqlite dir>/apps/<product>-run-ledger.db. */
  dbPath?: string;
  product?: string;
  maxPendingTotal?: number;
  maxPendingPerSubscriber?: number;
  /** Retention caps for finished-run artifacts; a negative cap disables that dimension. */
  maxFinishedPerSubscriber?: number;
  maxFinishedTotal?: number;
  now?: () => Date;
  /** Delete a finished run's stored artifact (best-effort). Called for each evicted run. */
  evictArtifact?: (run: RunRow) => void;
}

const envInt = (name: string, fallback: number): number => {
  const n = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(n) ? n : fallback;
};

const sha256 = (s: string | Uint8Array): string => createHash('sha256').update(s).digest('hex');

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const obj = value as Record<string, unknown>;
  return `{${Object.keys(obj).sort().filter((k) => obj[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`;
}

interface RawRun {
  id: string; subscriber_id: string; idempotency_key: string | null; prompt_sha256: string; status: RunStatus;
  stage: string; message: string; credit_debited: number; credit_refunded: number; created_at: string;
  started_at: string | null; finished_at: string | null; app_name: string | null; artifact_ref: string | null; evicted: number;
}

function toRow(r: RawRun): RunRow {
  return {
    id: r.id, subscriberId: r.subscriber_id, idempotencyKey: r.idempotency_key, promptSha256: r.prompt_sha256,
    status: r.status, stage: r.stage, message: r.message, creditDebited: r.credit_debited === 1,
    creditRefunded: r.credit_refunded === 1, createdAt: r.created_at, startedAt: r.started_at,
    finishedAt: r.finished_at, appName: r.app_name, artifactRef: r.artifact_ref, evicted: r.evicted === 1,
  };
}

export class RunLedger {
  readonly product: string;
  readonly caps: { pendingTotal: number; pendingPerSubscriber: number; finishedPerSubscriber: number; finishedTotal: number };
  private readonly db: DatabaseSync;
  private readonly now: () => Date;
  private readonly evictArtifact?: (run: RunRow) => void;

  constructor(options: RunLedgerOptions = {}) {
    this.product = options.product ?? 'appforge';
    const P = this.product.toUpperCase();
    this.caps = {
      pendingTotal: options.maxPendingTotal ?? envInt(`${P}_MAX_PENDING_RUNS`, 16),
      pendingPerSubscriber: options.maxPendingPerSubscriber ?? envInt(`${P}_MAX_PENDING_RUNS_PER_SUBSCRIBER`, 3),
      finishedPerSubscriber: options.maxFinishedPerSubscriber ?? envInt(`${P}_MAX_COMPLETED_RUNS_PER_SUBSCRIBER`, 20),
      finishedTotal: options.maxFinishedTotal ?? envInt(`${P}_MAX_COMPLETED_RUNS_TOTAL`, 200),
    };
    this.now = options.now ?? (() => new Date());
    this.evictArtifact = options.evictArtifact;
    let path = options.dbPath;
    if (!path) {
      const dir = join(getSqliteDir(), 'apps'); // the spine's runtime data dir (resolved only when no path is injected)
      mkdirSync(dir, { recursive: true });
      path = join(dir, `${this.product.replace(/[^a-z0-9-]/gi, '')}-run-ledger.db`);
    }
    this.db = new DatabaseSync(path);
    if (path !== ':memory:') { try { chmodSync(path, 0o600); } catch { /* best-effort */ } }
    this.db.exec('PRAGMA busy_timeout=5000;');
    if (path !== ':memory:') this.db.exec('PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS accounts (
        subscriber_id TEXT PRIMARY KEY,
        credits INTEGER NOT NULL DEFAULT 0 CHECK (credits >= 0),
        is_admin INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        subscriber_id TEXT NOT NULL,
        idempotency_key TEXT,
        prompt_sha256 TEXT NOT NULL,
        status TEXT NOT NULL,
        stage TEXT NOT NULL,
        message TEXT NOT NULL DEFAULT '',
        credit_debited INTEGER NOT NULL DEFAULT 0,
        credit_refunded INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        app_name TEXT,
        artifact_ref TEXT,
        evicted INTEGER NOT NULL DEFAULT 0,
        UNIQUE (subscriber_id, idempotency_key)
      );
      CREATE INDEX IF NOT EXISTS runs_status ON runs(status);
      CREATE TABLE IF NOT EXISTS provenance (
        run_id TEXT PRIMARY KEY,
        record_json TEXT NOT NULL,
        record_sha256 TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS ledger_events (
        seq INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT,
        subscriber_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        delta INTEGER NOT NULL,
        at TEXT NOT NULL,
        prev_hash TEXT NOT NULL,
        hash TEXT NOT NULL
      );
    `);
  }

  close(): void { this.db.close(); }

  private iso(): string { return this.now().toISOString(); }

  private tx<R>(fn: () => R): R {
    this.db.exec('BEGIN IMMEDIATE');
    try { const out = fn(); this.db.exec('COMMIT'); return out; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  private appendEvent(runId: string | null, subscriberId: string, kind: string, delta: number): void {
    const last = this.db.prepare('SELECT hash FROM ledger_events ORDER BY seq DESC LIMIT 1').get() as { hash: string } | undefined;
    const prevHash = last?.hash ?? 'GENESIS';
    const at = this.iso();
    const hash = sha256(canonical({ prevHash, runId, subscriberId, kind, delta, at }));
    this.db.prepare('INSERT INTO ledger_events (run_id,subscriber_id,kind,delta,at,prev_hash,hash) VALUES (?,?,?,?,?,?,?)')
      .run(runId, subscriberId, kind, delta, at, prevHash, hash);
  }

  // ── Accounts ──────────────────────────────────────────────────────────────────────────────────────────
  /** Grant purchased credits (e.g. after a verified payment). Negative grants are refused. */
  grantCredits(subscriberId: string, credits: number, opts: { admin?: boolean } = {}): number {
    if (!Number.isInteger(credits) || credits < 0) throw new Error('credits must be a non-negative integer');
    return this.tx(() => {
      this.db.prepare('INSERT INTO accounts (subscriber_id, credits, is_admin) VALUES (?, 0, ?) ON CONFLICT(subscriber_id) DO NOTHING')
        .run(subscriberId, opts.admin ? 1 : 0);
      if (opts.admin !== undefined) this.db.prepare('UPDATE accounts SET is_admin=? WHERE subscriber_id=?').run(opts.admin ? 1 : 0, subscriberId);
      if (credits > 0) {
        this.db.prepare('UPDATE accounts SET credits = credits + ? WHERE subscriber_id=?').run(credits, subscriberId);
        this.appendEvent(null, subscriberId, 'grant', credits);
      }
      return this.balance(subscriberId);
    });
  }

  balance(subscriberId: string): number {
    const row = this.db.prepare('SELECT credits FROM accounts WHERE subscriber_id=?').get(subscriberId) as { credits: number } | undefined;
    return Number(row?.credits ?? 0);
  }

  private isAdmin(subscriberId: string): boolean {
    const row = this.db.prepare('SELECT is_admin FROM accounts WHERE subscriber_id=?').get(subscriberId) as { is_admin: number } | undefined;
    return row?.is_admin === 1;
  }

  // ── Reservation (debit + pending slot + run row, one transaction) ────────────────────────────────────
  pendingCounts(subscriberId?: string): { total: number; subscriber: number } {
    const total = Number((this.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status IN ('queued','running')").get() as { n: number }).n);
    const subscriber = subscriberId
      ? Number((this.db.prepare("SELECT COUNT(*) AS n FROM runs WHERE status IN ('queued','running') AND subscriber_id=?").get(subscriberId) as { n: number }).n)
      : 0;
    return { total, subscriber };
  }

  /**
   * Reserve a run: idempotency lookup → pending-cap check → atomic one-credit debit → queued run row, all in
   * ONE transaction. A rejected reservation (PendingRunLimitError / InsufficientCreditError) changes nothing.
   */
  reserve(input: { subscriberId: string; prompt: string; idempotencyKey?: string | null }): { run: RunRow; reused: boolean } {
    const subscriberId = String(input.subscriberId ?? '').trim();
    if (!subscriberId) throw new Error('FAIL_CLOSED: a run reservation requires a subscriber identity.');
    const key = (input.idempotencyKey ?? '').trim().slice(0, 80) || null;
    return this.tx(() => {
      if (key) {
        const existing = this.db.prepare('SELECT * FROM runs WHERE subscriber_id=? AND idempotency_key=?').get(subscriberId, key) as RawRun | undefined;
        if (existing) {
          // A key replays only the request it was first used for; a different request is refused, not answered.
          if (existing.prompt_sha256 !== sha256(input.prompt ?? '')) throw new IdempotencyKeyReusedError(existing.id);
          return { run: toRow(existing), reused: true };
        }
      }
      const pending = this.pendingCounts(subscriberId);
      if (pending.total >= this.caps.pendingTotal) throw new PendingRunLimitError('global');
      if (pending.subscriber >= this.caps.pendingPerSubscriber) throw new PendingRunLimitError('subscriber');

      const admin = this.isAdmin(subscriberId);
      if (!admin) {
        // The guard and the debit are ONE statement: a second concurrent reservation reading the same lone
        // credit cannot also pass (rowcount 0 → refused), and the CHECK keeps the balance >= 0 regardless.
        const debited = this.db.prepare('UPDATE accounts SET credits = credits - 1 WHERE subscriber_id=? AND credits > 0').run(subscriberId).changes;
        if (debited !== 1) throw new InsufficientCreditError();
      }
      const id = randomUUID();
      const at = this.iso();
      this.db.prepare(`INSERT INTO runs (id, subscriber_id, idempotency_key, prompt_sha256, status, stage, message, credit_debited, created_at)
        VALUES (?,?,?,?,?,?,?,?,?)`).run(id, subscriberId, key, sha256(input.prompt ?? ''), 'queued', 'queued', 'Queued', admin ? 0 : 1, at);
      this.appendEvent(id, subscriberId, admin ? 'reserve_admin' : 'debit', admin ? 0 : -1);
      return { run: this.get(id)!, reused: false };
    });
  }

  /** The run an Idempotency-Key already names for this subscriber (keys are per subscriber), or null. With
   *  `prompt`, the key must have been used for that same request: a different one throws
   *  IdempotencyKeyReusedError instead of handing back another request's run. */
  lookup(subscriberId: string, idempotencyKey: string | null | undefined, prompt?: string): RunRow | null {
    const key = String(idempotencyKey ?? '').trim().slice(0, 80);
    if (!key) return null;
    const row = this.db.prepare('SELECT * FROM runs WHERE subscriber_id=? AND idempotency_key=?').get(String(subscriberId ?? '').trim(), key) as RawRun | undefined;
    if (row && prompt !== undefined && row.prompt_sha256 !== sha256(prompt)) throw new IdempotencyKeyReusedError(row.id);
    return row ? toRow(row) : null;
  }

  /** Mark a subscriber admin (unmetered: reservations are recorded as reserve_admin, never debited). */
  ensureAdmin(subscriberId: string): void {
    const row = this.db.prepare('SELECT is_admin FROM accounts WHERE subscriber_id=?').get(subscriberId) as { is_admin: number } | undefined;
    if (row?.is_admin === 1) return;
    this.grantCredits(subscriberId, 0, { admin: true });
  }

  get(runId: string): RunRow | null {
    const row = this.db.prepare('SELECT * FROM runs WHERE id=?').get(runId) as RawRun | undefined;
    return row ? toRow(row) : null;
  }

  list(subscriberId?: string): RunRow[] {
    const rows = (subscriberId
      ? this.db.prepare('SELECT * FROM runs WHERE subscriber_id=? ORDER BY rowid').all(subscriberId)
      : this.db.prepare('SELECT * FROM runs ORDER BY rowid').all()) as unknown as RawRun[];
    return rows.map(toRow);
  }

  markRunning(runId: string): RunRow {
    const changed = this.db.prepare("UPDATE runs SET status='running', stage='starting', message='Starting…', started_at=? WHERE id=? AND status='queued'")
      .run(this.iso(), runId).changes;
    if (changed !== 1) throw new Error(`FAIL_CLOSED: run ${runId} is not queued.`);
    return this.get(runId)!;
  }

  progress(runId: string, stage: string, message: string): void {
    this.db.prepare("UPDATE runs SET stage=?, message=? WHERE id=? AND status='running'").run(stage, message, runId);
  }

  /** Commit a successful run: 'done' + provenance record, atomically. Then the retention sweep. */
  commit(runId: string, result: { appName: string; artifactRef?: string | null; provenance: Omit<RunProvenance, 'runId' | 'subscriberId' | 'product' | 'promptSha256' | 'reservedAt' | 'finishedAt' | 'recordSha256'> }): RunRow {
    this.tx(() => {
      const run = this.get(runId);
      if (!run || run.status !== 'running') throw new Error(`FAIL_CLOSED: run ${runId} is not running and cannot be committed.`);
      const finishedAt = this.iso();
      this.db.prepare("UPDATE runs SET status='done', stage='done', message=?, finished_at=?, app_name=?, artifact_ref=? WHERE id=?")
        .run(`Built ${result.appName}`, finishedAt, result.appName, result.artifactRef ?? null, runId);
      const record: RunProvenance = {
        ...result.provenance, runId, subscriberId: run.subscriberId, product: this.product,
        promptSha256: run.promptSha256, reservedAt: run.createdAt, finishedAt,
      };
      const recordJson = canonical(record); // throws on an unserializable record → whole commit rolls back
      const recordSha256 = sha256(recordJson);
      this.db.prepare('INSERT INTO provenance (run_id, record_json, record_sha256) VALUES (?,?,?)').run(runId, recordJson, recordSha256);
      this.appendEvent(runId, run.subscriberId, 'commit', 0);
    });
    this.evictFinished();
    return this.get(runId)!;
  }

  /**
   * Terminal failure: mark 'error' and refund the one debited credit — EXACTLY once. Safe to call from the
   * failure path, restart recovery and retries: the credit_refunded flip gates the increment.
   */
  fail(runId: string, reason: string): RunRow | null {
    this.tx(() => {
      const run = this.get(runId);
      if (!run) return;
      if (run.status !== 'done') {
        this.db.prepare("UPDATE runs SET status='error', stage='error', message=?, finished_at=COALESCE(finished_at, ?) WHERE id=?")
          .run(`Run failed: ${reason}`.slice(0, 500), this.iso(), runId);
      }
      this.refundOnce(run);
    });
    this.evictFinished();
    return this.get(runId);
  }

  private refundOnce(run: RunRow): void {
    const marked = this.db.prepare('UPDATE runs SET credit_refunded=1 WHERE id=? AND credit_refunded=0').run(run.id).changes;
    if (marked !== 1) return; // already refunded — never double-refund
    if (run.creditDebited && !this.isAdmin(run.subscriberId)) {
      this.db.prepare('UPDATE accounts SET credits = credits + 1 WHERE subscriber_id=?').run(run.subscriberId);
      this.appendEvent(run.id, run.subscriberId, 'refund', 1);
    } else {
      this.appendEvent(run.id, run.subscriberId, 'refund_noop', 0);
    }
  }

  /**
   * Restart recovery: rows left 'running' were interrupted mid-flight → 'error' + refund (idempotent). Rows
   * still 'queued' never started → returned so the caller can resubmit them.
   */
  reconcile(): { interrupted: string[]; resubmit: Array<{ runId: string; subscriberId: string }> } {
    const interrupted: string[] = [];
    this.tx(() => {
      for (const raw of this.db.prepare("SELECT * FROM runs WHERE status='running'").all() as unknown as RawRun[]) {
        const run = toRow(raw);
        this.db.prepare("UPDATE runs SET status='error', stage='error', message=?, finished_at=? WHERE id=?")
          .run('Run interrupted by a server restart; credit refunded.', this.iso(), run.id);
        this.refundOnce(run);
        interrupted.push(run.id);
      }
    });
    const resubmit = (this.db.prepare("SELECT id, subscriber_id FROM runs WHERE status='queued' ORDER BY rowid").all() as Array<{ id: string; subscriber_id: string }>)
      .map((r) => ({ runId: r.id, subscriberId: r.subscriber_id }));
    return { interrupted, resubmit };
  }

  /**
   * Retention sweep: keep the newest N finished (done|error) runs per subscriber AND globally; evict the rest
   * oldest-first by finished_at. Rows are kept and marked evicted; the artifact is deleted via the seam.
   * Best-effort: an eviction failure never affects the run that triggered it.
   */
  evictFinished(): string[] {
    try {
      const rows = (this.db.prepare("SELECT * FROM runs WHERE finished_at IS NOT NULL AND evicted=0 AND status IN ('done','error') ORDER BY finished_at DESC, rowid DESC").all() as unknown as RawRun[]).map(toRow);
      const toEvict = new Set<string>();
      if (this.caps.finishedTotal >= 0) for (const r of rows.slice(this.caps.finishedTotal)) toEvict.add(r.id);
      if (this.caps.finishedPerSubscriber >= 0) {
        const seen = new Map<string, number>();
        for (const r of rows) {
          const n = (seen.get(r.subscriberId) ?? 0) + 1;
          seen.set(r.subscriberId, n);
          if (n > this.caps.finishedPerSubscriber) toEvict.add(r.id);
        }
      }
      const evicted: string[] = [];
      for (const r of rows) {
        if (!toEvict.has(r.id)) continue;
        try { this.evictArtifact?.(r); } catch { /* best-effort artifact delete */ }
        this.db.prepare("UPDATE runs SET evicted=1, artifact_ref=NULL, stage='evicted', message=? WHERE id=?")
          .run('Artifact evicted (storage cap reached); rebuild to regenerate.', r.id);
        evicted.push(r.id);
      }
      return evicted;
    } catch {
      return [];
    }
  }

  provenance(runId: string): RunProvenance | null {
    const row = this.db.prepare('SELECT record_json, record_sha256 FROM provenance WHERE run_id=?').get(runId) as { record_json: string; record_sha256: string } | undefined;
    if (!row) return null;
    return { ...(JSON.parse(row.record_json) as RunProvenance), recordSha256: row.record_sha256 };
  }

  /** Re-derive the provenance hash; false means the stored record was altered after commit. */
  verifyProvenance(runId: string): boolean {
    const row = this.db.prepare('SELECT record_json, record_sha256 FROM provenance WHERE run_id=?').get(runId) as { record_json: string; record_sha256: string } | undefined;
    return Boolean(row && sha256(row.record_json) === row.record_sha256);
  }

  events(subscriberId?: string): LedgerEvent[] {
    const rows = (subscriberId
      ? this.db.prepare('SELECT * FROM ledger_events WHERE subscriber_id=? ORDER BY seq').all(subscriberId)
      : this.db.prepare('SELECT * FROM ledger_events ORDER BY seq').all()) as Array<Record<string, unknown>>;
    return rows.map((r) => ({ seq: Number(r.seq), runId: (r.run_id as string | null) ?? null, subscriberId: String(r.subscriber_id), kind: String(r.kind), delta: Number(r.delta), at: String(r.at), prevHash: String(r.prev_hash), hash: String(r.hash) }));
  }

  /** Walk the credit-event hash chain; returns the first broken seq or null when intact. */
  verifyEventChain(): number | null {
    let prev = 'GENESIS';
    for (const e of this.events()) {
      const expect = sha256(canonical({ prevHash: prev, runId: e.runId, subscriberId: e.subscriberId, kind: e.kind, delta: e.delta, at: e.at }));
      if (e.prevHash !== prev || e.hash !== expect) return e.seq;
      prev = e.hash;
    }
    return null;
  }

  /** Test/ops hook: raw SQL handle for fault injection in proofs (never used by the spine). */
  get __db(): DatabaseSync { return this.db; }
}

// ── Throttle: LRU-bounded sliding-window limiter (throttle.py) ────────────────────────────────────────────
/**
 * In-process sliding-window rate limiter whose key map is LRU-BOUNDED: every distinct client key creates a
 * bucket, so without a cap IPv6 rotation / distributed probing grows memory forever. Over the cap the
 * least-recently-used bucket is dropped (never the active caller's, which was just touched).
 */
export class SlidingWindowThrottle {
  private readonly hits = new Map<string, number[]>();
  constructor(private readonly maxKeys = envInt('APPFORGE_THROTTLE_MAX_KEYS', 10_000), private readonly clock: () => number = () => performance.now() / 1000) {}

  allow(key: string, limit: number, windowSeconds: number): boolean {
    const now = this.clock();
    let dq = this.hits.get(key);
    if (!dq) dq = [];
    else this.hits.delete(key); // re-insert below → most-recently-used (Map preserves insertion order)
    this.hits.set(key, dq);
    while (dq.length && dq[0] <= now - windowSeconds) dq.shift();
    if (dq.length >= limit) return false;
    dq.push(now);
    if (this.hits.size > this.maxKeys) {
      const lru = this.hits.keys().next().value;
      if (lru !== undefined) this.hits.delete(lru);
    }
    return true;
  }

  has(key: string): boolean { return this.hits.has(key); }
  get size(): number { return this.hits.size; }
  clear(): void { this.hits.clear(); }
}
