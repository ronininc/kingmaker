// PROPOSAL STORE (WP1): the durable state behind the broker — proposals, single-use approvals and the
// per-tenant arming switch. Tables are created lazily with getDb().exec and keyed by tenant_id (and
// user_id). A PENDING proposal never survives a restart: at boot every PENDING row is marked EXPIRED
// and every unused (MINTED) approval is VOIDed, so a "yes" after a restart can never commit something
// the operator heard before it.

import type { DatabaseSync } from 'node:sqlite';
import { getDb } from '../../../storage/db.js';
import type { ActionProposal, EffectVerdict, ProposalStatus } from '../contracts.js';
import type { MoneyProposalState } from './money-policy.js';

export interface StoredProposal extends ActionProposal {
  verdict: EffectVerdict;
  resolvedAt?: string | null;
  resolution?: { status: ProposalStatus; reason: string | null; verified: boolean | null; detail: string | null } | null;
  /** Present only on a money-tier proposal (SOLOMON_MONEY_POLICY=spoken-second-confirm). */
  money?: MoneyProposalState;
}

export type ApprovalStatus = 'MINTED' | 'CONSUMED' | 'VOID';
export interface StoredApproval {
  approvalId: string;
  tenantId: string;
  userId: string;
  proposalId: string | null;
  toolId: string;
  argsHash: string;
  actionClass: string;
  verdict: EffectVerdict;
  /** 'money_confirmed': minted only by the yes + matching spoken second confirmation of a money proposal. */
  reason: 'read' | 'direct_command' | 'graduated' | 'confirmed' | 'money_confirmed';
  status: ApprovalStatus;
  createdAt: string;
  expiresAt: string;
  consumedAt: string | null;
  /** A money approval's bound facts, and when an actuator claimed its one press. */
  money?: { amountMinor: number; currency: string | null; payee: string } | null;
  pressClaimedAt?: string | null;
}

export interface ArmingRow { tenantId: string; armed: boolean; userId: string | null; reason: string | null; updatedAt: string | null }

const ensured = new WeakSet<object>();

function db(): DatabaseSync {
  const handle = getDb();
  if (!ensured.has(handle)) {
    handle.exec(`
      CREATE TABLE IF NOT EXISTS cs_proposals (
        proposal_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        conversation_id TEXT,
        origin TEXT NOT NULL,
        risk_tier TEXT NOT NULL,
        status TEXT NOT NULL,
        json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cs_proposals_tenant_status ON cs_proposals(tenant_id, status);
      CREATE TABLE IF NOT EXISTS cs_approvals (
        approval_id TEXT PRIMARY KEY,
        tenant_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        proposal_id TEXT,
        tool_id TEXT NOT NULL,
        args_hash TEXT NOT NULL,
        status TEXT NOT NULL,
        json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cs_approvals_tenant_status ON cs_approvals(tenant_id, status);
      CREATE TABLE IF NOT EXISTS cs_arming (
        tenant_id TEXT PRIMARY KEY,
        user_id TEXT,
        armed INTEGER NOT NULL,
        json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    ensured.add(handle);
  }
  return handle;
}

function parse<T>(json: unknown): T | null {
  try { return JSON.parse(String(json)) as T; } catch { return null; }
}

export class ProposalStore {
  constructor(private readonly nowIso: () => string = () => new Date().toISOString()) {}

  // ── proposals ──
  insertProposal(p: StoredProposal): void {
    const now = this.nowIso();
    db().prepare(`
      INSERT INTO cs_proposals (proposal_id, tenant_id, user_id, conversation_id, origin, risk_tier, status, json, created_at, expires_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(p.proposalId, p.tenantId, p.userId, p.conversationId, p.origin, p.riskTier, p.status, JSON.stringify(p), p.createdAt, p.expiresAt, now);
  }

  getProposal(tenantId: string, proposalId: string): StoredProposal | null {
    const row = db().prepare('SELECT json FROM cs_proposals WHERE tenant_id = ? AND proposal_id = ?').get(tenantId, proposalId) as { json: string } | undefined;
    return row ? parse<StoredProposal>(row.json) : null;
  }

  /** Transition a proposal. `from` guards the transition (compare-and-set): false when the row was not in it. */
  transition(tenantId: string, proposalId: string, to: ProposalStatus, opts: { from?: ProposalStatus[]; reason?: string | null; verified?: boolean | null; detail?: string | null } = {}): StoredProposal | null {
    const current = this.getProposal(tenantId, proposalId);
    if (!current) return null;
    if (opts.from && !opts.from.includes(current.status)) return null;
    const now = this.nowIso();
    const terminal = to !== 'PENDING' && to !== 'CONFIRMED';
    const next: StoredProposal = {
      ...current,
      status: to,
      resolvedAt: terminal ? now : current.resolvedAt ?? null,
      resolution: terminal || to === 'CONFIRMED'
        ? { status: to, reason: opts.reason ?? null, verified: opts.verified ?? null, detail: opts.detail ?? null }
        : current.resolution ?? null,
    };
    const result = db().prepare('UPDATE cs_proposals SET status = ?, json = ?, updated_at = ? WHERE tenant_id = ? AND proposal_id = ? AND status = ?')
      .run(to, JSON.stringify(next), now, tenantId, proposalId, current.status) as { changes: number | bigint };
    return Number(result.changes) === 1 ? next : null;
  }

  /** Compare-and-set a PENDING money proposal from one stage to the next (and move its expiry). Null when the
   *  row is no longer PENDING or no longer in `fromStage` — the caller then resolves nothing. */
  updatePendingMoney(tenantId: string, proposalId: string, fromStage: MoneyProposalState['stage'], money: MoneyProposalState, expiresAt: string): StoredProposal | null {
    const handle = db();
    const row = handle.prepare('SELECT json FROM cs_proposals WHERE tenant_id = ? AND proposal_id = ? AND status = ?').get(tenantId, proposalId, 'PENDING') as { json: string } | undefined;
    const current = row ? parse<StoredProposal>(row.json) : null;
    if (!row || !current || current.money?.stage !== fromStage) return null;
    const next: StoredProposal = { ...current, money, expiresAt };
    const result = handle.prepare("UPDATE cs_proposals SET json = ?, expires_at = ?, updated_at = ? WHERE tenant_id = ? AND proposal_id = ? AND status = 'PENDING' AND json = ?")
      .run(JSON.stringify(next), expiresAt, this.nowIso(), tenantId, proposalId, row.json) as { changes: number | bigint };
    return Number(result.changes) === 1 ? next : null;
  }

  listByStatus(tenantId: string, status: ProposalStatus, filter: { userId?: string; conversationId?: string | null } = {}): StoredProposal[] {
    const rows = db().prepare('SELECT json FROM cs_proposals WHERE tenant_id = ? AND status = ? ORDER BY created_at DESC, rowid DESC').all(tenantId, status) as Array<{ json: string }>;
    return rows.map((r) => parse<StoredProposal>(r.json)).filter((p): p is StoredProposal => !!p)
      .filter((p) => (filter.userId === undefined || p.userId === filter.userId))
      .filter((p) => (filter.conversationId === undefined || p.conversationId === filter.conversationId));
  }

  listRecent(tenantId: string, limit = 50): StoredProposal[] {
    const rows = db().prepare('SELECT json FROM cs_proposals WHERE tenant_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(tenantId, limit) as Array<{ json: string }>;
    return rows.map((r) => parse<StoredProposal>(r.json)).filter((p): p is StoredProposal => !!p);
  }

  pendingTenants(): string[] {
    const rows = db().prepare("SELECT DISTINCT tenant_id FROM cs_proposals WHERE status = 'PENDING'").all() as Array<{ tenant_id: string }>;
    return rows.map((r) => r.tenant_id);
  }

  // ── approvals ──
  insertApproval(a: StoredApproval): void {
    const now = this.nowIso();
    db().prepare(`
      INSERT INTO cs_approvals (approval_id, tenant_id, user_id, proposal_id, tool_id, args_hash, status, json, created_at, expires_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(a.approvalId, a.tenantId, a.userId, a.proposalId, a.toolId, a.argsHash, a.status, JSON.stringify(a), a.createdAt, a.expiresAt, now);
  }

  getApproval(approvalId: string): StoredApproval | null {
    const row = db().prepare('SELECT json FROM cs_approvals WHERE approval_id = ?').get(approvalId) as { json: string } | undefined;
    return row ? parse<StoredApproval>(row.json) : null;
  }

  /** Compare-and-set MINTED → CONSUMED|VOID. True only for the one caller that flipped it. */
  settleApproval(approvalId: string, to: 'CONSUMED' | 'VOID'): boolean {
    const current = this.getApproval(approvalId);
    if (!current || current.status !== 'MINTED') return false;
    const now = this.nowIso();
    const next: StoredApproval = { ...current, status: to, consumedAt: to === 'CONSUMED' ? now : current.consumedAt };
    const result = db().prepare("UPDATE cs_approvals SET status = ?, json = ?, updated_at = ? WHERE approval_id = ? AND status = 'MINTED'")
      .run(to, JSON.stringify(next), now, approvalId) as { changes: number | bigint };
    return Number(result.changes) === 1;
  }

  /** A CONSUMED money approval authorizes ONE press by an actuator: true exactly once (compare-and-set). */
  claimMoneyPress(approvalId: string, at: string): boolean {
    const handle = db();
    const row = handle.prepare("SELECT json FROM cs_approvals WHERE approval_id = ? AND status = 'CONSUMED'").get(approvalId) as { json: string } | undefined;
    const current = row ? parse<StoredApproval>(row.json) : null;
    if (!row || !current || current.reason !== 'money_confirmed' || current.pressClaimedAt) return false;
    const next: StoredApproval = { ...current, pressClaimedAt: at };
    const result = handle.prepare("UPDATE cs_approvals SET json = ?, updated_at = ? WHERE approval_id = ? AND status = 'CONSUMED' AND json = ?")
      .run(JSON.stringify(next), at, approvalId, row.json) as { changes: number | bigint };
    return Number(result.changes) === 1;
  }

  voidMintedApprovals(tenantId: string): number {
    const rows = db().prepare("SELECT approval_id FROM cs_approvals WHERE tenant_id = ? AND status = 'MINTED'").all(tenantId) as Array<{ approval_id: string }>;
    let n = 0;
    for (const row of rows) if (this.settleApproval(row.approval_id, 'VOID')) n += 1;
    return n;
  }

  // ── arming ──
  getArming(tenantId: string): ArmingRow {
    const row = db().prepare('SELECT armed, user_id, json, updated_at FROM cs_arming WHERE tenant_id = ?').get(tenantId) as { armed: number; user_id: string | null; json: string; updated_at: string } | undefined;
    if (!row) return { tenantId, armed: true, userId: null, reason: null, updatedAt: null }; // default ARMED
    const extra = parse<{ reason?: string }>(row.json) ?? {};
    return { tenantId, armed: Number(row.armed) === 1, userId: row.user_id, reason: extra.reason ?? null, updatedAt: row.updated_at };
  }

  setArming(tenantId: string, armed: boolean, userId: string, reason: string): ArmingRow {
    const now = this.nowIso();
    db().prepare(`
      INSERT INTO cs_arming (tenant_id, user_id, armed, json, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(tenant_id) DO UPDATE SET user_id = excluded.user_id, armed = excluded.armed, json = excluded.json, updated_at = excluded.updated_at
    `).run(tenantId, userId, armed ? 1 : 0, JSON.stringify({ reason }), now);
    return { tenantId, armed, userId, reason, updatedAt: now };
  }

  // ── boot ──
  /** At boot, nothing PENDING survives and no unused approval stays valid. */
  expireAtBoot(): { expiredProposals: number; voidedApprovals: number; tenants: string[] } {
    const handle = db();
    const pending = handle.prepare("SELECT tenant_id, proposal_id FROM cs_proposals WHERE status IN ('PENDING', 'CONFIRMED')").all() as Array<{ tenant_id: string; proposal_id: string }>;
    const tenants = new Set<string>();
    let expired = 0;
    for (const row of pending) {
      const p = this.getProposal(row.tenant_id, row.proposal_id);
      if (!p) continue;
      // A CONFIRMED row at boot was mid-execution when the process died: its outcome is unknown, so it is
      // FAILED (honest), not EXECUTED. A PENDING row simply EXPIRES.
      const to: ProposalStatus = p.status === 'CONFIRMED' ? 'FAILED' : 'EXPIRED';
      if (this.transition(row.tenant_id, row.proposal_id, to, { from: [p.status], reason: 'process_restart', detail: 'The backend restarted before this was resolved.' })) {
        expired += 1;
        tenants.add(row.tenant_id);
      }
    }
    const minted = handle.prepare("SELECT approval_id FROM cs_approvals WHERE status = 'MINTED'").all() as Array<{ approval_id: string }>;
    let voided = 0;
    for (const row of minted) if (this.settleApproval(row.approval_id, 'VOID')) voided += 1;
    return { expiredProposals: expired, voidedApprovals: voided, tenants: [...tenants] };
  }
}
