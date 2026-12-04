// OUTBOUND STORE — the local tables behind "autonomous except the send" (architecture §3).
//
// Tables (created lazily with getDb().exec, the goal-store pattern; every row carries tenant_id):
//   ob_suppressions  PK(tenant, scope, key, reason). There is no removal path: nothing is ever
//                    un-suppressed automatically.
//   ob_events        one row per outbound fact (STAGED … PAID). UNIQUE(tenant, source, provider_event_id)
//                    makes provider ingestion idempotent.
//   ob_batches       frozen outreach batches. One live batch per (tenant, prepared_for), enforced by a
//                    partial unique index.
//   ob_drafts        reply drafts (BOOKING_REPLY) waiting for the next batch freeze.
//   ob_tests         pre-declared segment tests. The declaration is immutable once written.
//   ob_control       ARMED / STOPPED / TRIPPED. A missing row reads as STOPPED (fail closed).
//   ob_config        the owner's outbound settings (slice 2), one row per version: a change inserts version + 1
//                    and the highest version is current (config.ts).
//   ob_job_reclaims  a daily run that died mid-way (its job left LEASED) and the tick rescheduled (job-health.ts).
//   Slice 3 (dispatch through the CRM, dispatch-store.ts):
//   ob_dispatch            one row per approved item, key (tenant, batch, item): the dispatch state machine.
//   ob_dispatch_batches    one row per approved batch: its CRM submission and its halt.
//   ob_crm_sync            per tenant: the CRM event cursor, the suppression keyset cursor, when each pull last
//                          succeeded, the last CRM lane readout and the dispatch hold the board shows.
//   ob_suppression_outbox  local suppressions waiting to be pushed to the CRM (add-only, acked when the CRM has them).
//
// APPEND-ONLY: these modules never remove a row. The only UPDATEs are status columns (batch status,
// control state, draft status, test status, dispatch state, submission and halt stamps, outbox ack) and the
// sync cursors, each guarded on the value it moves from.
//
// No module under runtime/outbound/ opens a socket. Every external dependency (lead finding, email
// verification, the CRM's readouts, the CRM dispatch lane) is an injected seam or lives outside this folder.
import { randomBytes } from 'node:crypto';
import { getDb, getGovernanceStorage } from '../../storage/db.js';
import { appendLedger } from '../../storage/ledger.js';
import { notifyOutboundChanged } from './events.js';

let clock: () => Date = () => new Date();
/** Test seam: pin the outbound clock (every outbound module reads time through outboundNow()). */
export function __setOutboundClock(fn: (() => Date) | null): void { clock = fn ?? (() => new Date()); }
export function outboundNow(): string { return clock().toISOString(); }

let ensuredFor: unknown = null;
/** Idempotent per db handle. */
export function ensureOutboundTables(): void {
  const db = getDb();
  if (ensuredFor === db) return;
  db.exec(`
    CREATE TABLE IF NOT EXISTS ob_suppressions (
      tenant_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      key TEXT NOT NULL,
      reason TEXT NOT NULL,
      source TEXT NOT NULL,
      evidence_ref TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, scope, key, reason)
    );
    CREATE TABLE IF NOT EXISTS ob_events (
      event_id TEXT PRIMARY KEY,
      tenant_id TEXT NOT NULL,
      kind TEXT NOT NULL,
      touch_id TEXT,
      contact_key TEXT,
      address TEXT,
      segment_id TEXT,
      campaign_id TEXT,
      mailbox_id TEXT,
      batch_id TEXT,
      source TEXT NOT NULL,
      provider_event_id TEXT,
      provider_message_id TEXT,
      reply_disposition TEXT,
      revenue_cents INTEGER,
      currency TEXT,
      approval_id TEXT,
      occurred_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      UNIQUE (tenant_id, source, provider_event_id)
    );
    CREATE INDEX IF NOT EXISTS idx_ob_events_kind ON ob_events (tenant_id, kind, occurred_at);
    CREATE INDEX IF NOT EXISTS idx_ob_events_touch ON ob_events (tenant_id, touch_id);
    CREATE INDEX IF NOT EXISTS idx_ob_events_address ON ob_events (tenant_id, address);
    CREATE INDEX IF NOT EXISTS idx_ob_events_segment ON ob_events (tenant_id, segment_id, campaign_id);
    CREATE TABLE IF NOT EXISTS ob_batches (
      tenant_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      prepared_for TEXT NOT NULL,
      status TEXT NOT NULL,
      manifest_hash TEXT NOT NULL,
      batch_json TEXT NOT NULL,
      approved_by TEXT,
      approved_at TEXT,
      expires_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, batch_id)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_ob_batches_live ON ob_batches (tenant_id, prepared_for)
      WHERE status IN ('STAGED', 'BLOCKED_COMPLIANCE', 'APPROVED');
    CREATE TABLE IF NOT EXISTS ob_drafts (
      tenant_id TEXT NOT NULL,
      draft_id TEXT NOT NULL,
      item_json TEXT NOT NULL,
      status TEXT NOT NULL,
      source_reply_id TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, draft_id)
    );
    CREATE TABLE IF NOT EXISTS ob_tests (
      tenant_id TEXT NOT NULL,
      segment_id TEXT NOT NULL,
      campaign_id TEXT NOT NULL,
      decl_json TEXT NOT NULL,
      declaration_hash TEXT NOT NULL,
      status TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, segment_id, campaign_id)
    );
    CREATE TABLE IF NOT EXISTS ob_control (
      tenant_id TEXT PRIMARY KEY,
      state TEXT NOT NULL,
      reason TEXT NOT NULL,
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      armed_at TEXT
    );
    CREATE TABLE IF NOT EXISTS ob_config (
      tenant_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      config_json TEXT NOT NULL,
      config_hash TEXT NOT NULL,
      changed_by TEXT NOT NULL,
      changed_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, version)
    );
    CREATE TABLE IF NOT EXISTS ob_job_reclaims (
      tenant_id TEXT NOT NULL,
      job_id TEXT NOT NULL,
      leased_at TEXT NOT NULL,
      reclaimed_at TEXT NOT NULL,
      next_run_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, job_id, reclaimed_at)
    );
    CREATE TABLE IF NOT EXISTS ob_dispatch (
      tenant_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      item_id TEXT NOT NULL,
      position INTEGER NOT NULL,
      state TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0,
      replays INTEGER NOT NULL DEFAULT 0,
      not_before TEXT,
      code TEXT,
      detail TEXT,
      provider_message_id TEXT,
      thread_id TEXT,
      mailbox_id TEXT,
      requested_at TEXT,
      updated_at TEXT NOT NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, batch_id, item_id)
    );
    CREATE INDEX IF NOT EXISTS idx_ob_dispatch_state ON ob_dispatch (tenant_id, state, updated_at);
    CREATE TABLE IF NOT EXISTS ob_dispatch_batches (
      tenant_id TEXT NOT NULL,
      batch_id TEXT NOT NULL,
      manifest_hash TEXT NOT NULL,
      submit_state TEXT NOT NULL,
      submit_code TEXT,
      submitted_at TEXT,
      halt_sent_at TEXT,
      halt_acked_at TEXT,
      created_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, batch_id)
    );
    CREATE TABLE IF NOT EXISTS ob_crm_sync (
      tenant_id TEXT PRIMARY KEY,
      events_seq INTEGER NOT NULL DEFAULT 0,
      events_ok_at TEXT,
      events_held_id TEXT,
      events_held_reason TEXT,
      events_held_seq INTEGER,
      events_held_kind TEXT,
      readout_failures INTEGER NOT NULL DEFAULT 0,
      readout_failing_since TEXT,
      supp_after TEXT,
      supp_ok_at TEXT,
      lane_enabled INTEGER,
      lane_checked_at TEXT,
      hold_reason TEXT,
      hold_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ob_suppression_outbox (
      outbox_id INTEGER PRIMARY KEY AUTOINCREMENT,
      tenant_id TEXT NOT NULL,
      scope TEXT NOT NULL,
      key TEXT NOT NULL,
      reason TEXT NOT NULL,
      source TEXT NOT NULL,
      created_at TEXT NOT NULL,
      acked_at TEXT,
      UNIQUE (tenant_id, scope, key, reason)
    );
  `);
  // Columns added after a table first shipped (slice 3 review rework): a database created earlier gains them here.
  for (const [table, column, decl] of LATE_COLUMNS) {
    const has = (db.prepare(`PRAGMA table_info(${table})`).all() as Row[]).some((c) => String(c.name) === column);
    if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${decl}`);
  }
  ensuredFor = db;
}

/** [table, column, declaration] for every column added to an existing outbound table. */
const LATE_COLUMNS: ReadonlyArray<readonly [string, string, string]> = [
  ['ob_dispatch', 'replays', 'INTEGER NOT NULL DEFAULT 0'],
  ['ob_dispatch', 'not_before', 'TEXT'],
  ['ob_crm_sync', 'events_held_seq', 'INTEGER'],
  ['ob_crm_sync', 'events_held_kind', 'TEXT'],
  ['ob_crm_sync', 'readout_failures', 'INTEGER NOT NULL DEFAULT 0'],
  ['ob_crm_sync', 'readout_failing_since', 'TEXT'],
  ['ob_dispatch', 'detail', 'TEXT'],
];

/** Test seam. */
export function __resetOutboundEnsure(): void { ensuredFor = null; }

// ── shared helpers ───────────────────────────────────────────────────────────────────────────────
export type Row = Record<string, unknown>;

export function outboundId(prefix: string): string { return `${prefix}_${randomBytes(8).toString('hex')}`; }

export function requireTenant(tenantId: string): void {
  if (!String(tenantId ?? '').trim()) throw new Error('FAIL_CLOSED: outbound needs a tenant.');
}

export function str(value: unknown): string | null { return value == null ? null : String(value); }

/** One header-safe line: every control character (CR, LF, NUL …) and line separator becomes a space, runs
 *  of whitespace collapse to one. The freeze applies it to subjects and the sender identity; the reply
 *  router applies it to the footer it strips, so both sides compare the same text. */
export function headerSafe(value: unknown): string {
  return String(value ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parseJson<T>(raw: unknown, fallback: T): T {
  try { return JSON.parse(String(raw ?? '')) as T; } catch { return fallback; }
}

/**
 * One governed transaction. Errors thrown inside come back wrapped as FAIL_CLOSED, so callers validate
 * first and use guarded writes inside, returning a sentinel when a guard loses a race.
 */
export function outboundTransaction<T>(operation: string, fn: () => T): T {
  ensureOutboundTables();
  return getGovernanceStorage().transaction(operation, () => fn());
}

/**
 * Ledger row for an outbound decision or action. Never carries message bodies, only ids and counts. Every
 * outbound state change passes through here, so it is also the one place that tells the live snapshot
 * stream (events.ts) something changed; the push itself waits for the next tick, after the commit.
 */
export function outboundLedger(input: { tenantId: string; userId: string; recordType: 'DECISION' | 'ACTION'; kind: string; detail: Record<string, unknown>; status?: string }): void {
  appendLedger({
    tenantId: input.tenantId,
    userId: input.userId || 'outbound-runtime',
    recordType: input.recordType,
    requestPayload: { kind: input.kind, ...input.detail },
    responsePayload: { status: input.status ?? 'OK' },
  });
  notifyOutboundChanged(input.tenantId);
}

// ── the business day ─────────────────────────────────────────────────────────────────────────────
// Local days are zone-aware and live in local-time.ts (the tenant's IANA zone from config.ts, never a fixed
// offset and never a hard-coded place).
