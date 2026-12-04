// MODEL TRIALS — the per-device record: every trial run, the duds that are never retried without a new reason,
// and the role adoptions Solomon's model choice reads.
//
// These rows are governed process records (operator doctrine 2026-10-07: Solomon trains on its own governed
// process — the plan, what was tried, what was measured, what was decided, and the operator's word). Each run
// and each adoption is also appended to the hash-chained ledger.
//
// Adoption is the one row here that changes behaviour, so it only exists with an approval receipt: the
// principal who said yes (owner voice or operator typed), the words, and when. Nothing in this module can
// write an adoption without one.

import { getGovernanceStorage, isGovernanceStorageReady } from '../../storage/db.js';
import { appendLedger } from '../../storage/ledger.js';
import { generateId } from '../../utils/ids.js';
import type { ModelTrialRole } from './model-licence-policy.js';
import type { TrialMeasurements } from './trial-bench.js';

export type RunVerdict = 'ADOPTABLE' | 'WORKS' | 'DUD' | 'REFUSED' | 'HELD' | 'ERROR';

export interface TrialRunRecord {
  runId: string;
  campaignId: string | null;
  deviceId: string;
  deviceClass: string;
  deviceLabel: string;
  role: ModelTrialRole;
  /** The Ollama name that ran (sol-hf/… for a candidate, the stock tag for the incumbent), or null if it never ran. */
  model: string | null;
  /** 'hugging-bay' candidate, or 'incumbent' = the model doing this role on this device now. */
  source: 'hugging-bay' | 'incumbent';
  artifactId: string | null;
  repo: string | null;
  filePath: string | null;
  fileSha256: string | null;
  fileBytes: number | null;
  quant: string | null;
  upstreamRepo: string | null;
  revision: string | null;
  upstreamWitness: 'match' | 'mismatch' | 'unavailable' | 'n/a';
  licence: string | null;
  licenceVerdict: string | null;
  licenceReason: string | null;
  licenceWarnings: string[];
  commercialOutputOk: boolean | null;
  ollamaDigest: string | null;
  verdict: RunVerdict;
  reasons: string[];
  measurements: TrialMeasurements | null;
  retryReason: string | null;
  startedAt: string;
  finishedAt: string;
}

export interface DudRecord { deviceId: string; role: ModelTrialRole; dudKey: string; verdict: RunVerdict; reason: string; runId: string; recordedAt: string; retryReasons: string[] }

export interface ApprovalReceipt {
  principal: 'owner_voice' | 'operator_typed';
  words: string;
  approvedAt: string;
  receiptId: string;
}

export interface RoleAdoption {
  adoptionId: string;
  deviceId: string;
  role: ModelTrialRole;
  model: string;
  runId: string | null;
  previousModel: string | null;
  status: 'ACTIVE' | 'REVOKED';
  approval: ApprovalReceipt;
  adoptedAt: string;
  revokedAt: string | null;
}

let schemaReady = false;

function ensureSchema(): void {
  if (schemaReady) return;
  getGovernanceStorage().write('ensureModelTrialSchema', (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS model_trial_runs (
        runId TEXT PRIMARY KEY,
        campaignId TEXT,
        deviceId TEXT NOT NULL,
        role TEXT NOT NULL,
        model TEXT,
        verdict TEXT NOT NULL,
        recordJson TEXT NOT NULL,
        finishedAt TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_model_trial_runs_device ON model_trial_runs(deviceId, role, finishedAt DESC);
      CREATE TABLE IF NOT EXISTS model_trial_duds (
        deviceId TEXT NOT NULL,
        role TEXT NOT NULL,
        dudKey TEXT NOT NULL,
        verdict TEXT NOT NULL,
        reason TEXT NOT NULL,
        runId TEXT NOT NULL,
        recordedAt TEXT NOT NULL,
        retryReasonsJson TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (deviceId, role, dudKey)
      );
      CREATE TABLE IF NOT EXISTS model_role_adoptions (
        adoptionId TEXT PRIMARY KEY,
        deviceId TEXT NOT NULL,
        role TEXT NOT NULL,
        model TEXT NOT NULL,
        runId TEXT,
        previousModel TEXT,
        status TEXT NOT NULL,
        approvalJson TEXT NOT NULL,
        adoptedAt TEXT NOT NULL,
        revokedAt TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_model_role_adoptions_active ON model_role_adoptions(deviceId, role, status);
    `);
  });
  schemaReady = true;
}

export function __resetModelTrialStore(): void { schemaReady = false; adoptionCache = null; }

// ── runs ───────────────────────────────────────────────────────────────────────────────────────────────

export function recordTrialRun(record: Omit<TrialRunRecord, 'runId'> & { runId?: string }): TrialRunRecord {
  ensureSchema();
  const full: TrialRunRecord = { ...record, runId: record.runId ?? generateId('mtr') };
  getGovernanceStorage().write('recordModelTrialRun', (db) => {
    db.prepare('INSERT OR REPLACE INTO model_trial_runs (runId, campaignId, deviceId, role, model, verdict, recordJson, finishedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(full.runId, full.campaignId, full.deviceId, full.role, full.model, full.verdict, JSON.stringify(full), full.finishedAt);
  });
  try {
    appendLedger({
      tenantId: 'model-trials',
      userId: 'solomon-model-trial-lane',
      requestPayload: { event: 'model_trial_run', runId: full.runId, deviceId: full.deviceId, role: full.role, repo: full.repo, model: full.model, sha256: full.fileSha256, retryReason: full.retryReason },
      responsePayload: {
        verdict: full.verdict, reasons: full.reasons.slice(0, 6), licence: full.licence, upstreamWitness: full.upstreamWitness,
        tokensPerSec: full.measurements?.tokensPerSec ?? null, qualityScore: full.measurements?.qualityScore ?? null, ramPeakBytes: full.measurements?.ramPeakBytes ?? null,
      },
      recordType: 'ACTION',
    });
  } catch { /* the run row is already durable; the ledger line is additive */ }
  return full;
}

export function listTrialRuns(filter: { deviceId?: string; role?: ModelTrialRole; campaignId?: string; limit?: number } = {}): TrialRunRecord[] {
  if (!isGovernanceStorageReady()) return [];
  ensureSchema();
  const where: string[] = [];
  const args: string[] = [];
  if (filter.deviceId) { where.push('deviceId = ?'); args.push(filter.deviceId); }
  if (filter.role) { where.push('role = ?'); args.push(filter.role); }
  if (filter.campaignId) { where.push('campaignId = ?'); args.push(filter.campaignId); }
  const sql = `SELECT recordJson FROM model_trial_runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY finishedAt DESC LIMIT ${Math.max(1, Math.min(500, filter.limit ?? 100))}`;
  return getGovernanceStorage().read('listModelTrialRuns', (db) => (db.prepare(sql).all(...args) as Array<{ recordJson: string }>)
    .map((r) => { try { return JSON.parse(r.recordJson) as TrialRunRecord; } catch { return null; } })
    .filter((r): r is TrialRunRecord => !!r));
}

/** The latest measured run of `model` for `role` on this device (used for the incumbent baseline). */
export function latestMeasuredRun(deviceId: string, role: ModelTrialRole, model: string, ollamaDigest: string | null): TrialRunRecord | null {
  return listTrialRuns({ deviceId, role, limit: 200 }).find((r) => r.model === model && r.measurements && (ollamaDigest === null || r.ollamaDigest === ollamaDigest)) ?? null;
}

// ── duds ───────────────────────────────────────────────────────────────────────────────────────────────

/** The key a dud is remembered by: the exact weights when known, else the catalog artifact. */
export function dudKeyFor(input: { artifactId?: string | null; fileSha256?: string | null; model?: string | null }): string {
  if (input.fileSha256) return `sha256:${input.fileSha256}`;
  if (input.artifactId) return `artifact:${input.artifactId}`;
  return `model:${input.model ?? 'unknown'}`;
}

export function rememberDud(d: Omit<DudRecord, 'retryReasons'>): void {
  ensureSchema();
  getGovernanceStorage().write('rememberModelTrialDud', (db) => {
    const prior = db.prepare('SELECT retryReasonsJson FROM model_trial_duds WHERE deviceId = ? AND role = ? AND dudKey = ?').get(d.deviceId, d.role, d.dudKey) as { retryReasonsJson?: string } | undefined;
    db.prepare(`INSERT OR REPLACE INTO model_trial_duds (deviceId, role, dudKey, verdict, reason, runId, recordedAt, retryReasonsJson) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(d.deviceId, d.role, d.dudKey, d.verdict, d.reason.slice(0, 500), d.runId, d.recordedAt, prior?.retryReasonsJson ?? '[]');
  });
}

export function findDud(deviceId: string, role: ModelTrialRole, keys: string[]): DudRecord | null {
  if (!isGovernanceStorageReady() || !keys.length) return null;
  ensureSchema();
  return getGovernanceStorage().read('findModelTrialDud', (db) => {
    for (const key of keys) {
      const row = db.prepare('SELECT * FROM model_trial_duds WHERE deviceId = ? AND role = ? AND dudKey = ?').get(deviceId, role, key) as (Omit<DudRecord, 'retryReasons'> & { retryReasonsJson: string }) | undefined;
      if (row) {
        let retryReasons: string[] = [];
        try { retryReasons = JSON.parse(row.retryReasonsJson) as string[]; } catch { retryReasons = []; }
        return { deviceId: row.deviceId, role: row.role as ModelTrialRole, dudKey: row.dudKey, verdict: row.verdict as RunVerdict, reason: row.reason, runId: row.runId, recordedAt: row.recordedAt, retryReasons };
      }
    }
    return null;
  });
}

/**
 * A remembered dud may be tried again only for a NEW reason: one that is not empty and has not been given for
 * this dud before. The reason is recorded either way, so the next attempt has to bring yet another one.
 */
export function admitDudRetry(dud: DudRecord, reason: string | null | undefined): { allowed: boolean; why: string } {
  const r = String(reason ?? '').trim();
  if (!r) return { allowed: false, why: `it was a dud here on ${dud.recordedAt.slice(0, 10)} (${dud.reason}); it is not retried without a new reason` };
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
  if (dud.retryReasons.some((p) => norm(p) === norm(r))) return { allowed: false, why: `"${r}" was already the reason for a retry; it needs a new one` };
  ensureSchema();
  getGovernanceStorage().write('recordModelTrialDudRetry', (db) => {
    db.prepare('UPDATE model_trial_duds SET retryReasonsJson = ? WHERE deviceId = ? AND role = ? AND dudKey = ?')
      .run(JSON.stringify([...dud.retryReasons, r].slice(-20)), dud.deviceId, dud.role, dud.dudKey);
  });
  return { allowed: true, why: `retrying for a new reason: ${r}` };
}

export function listDuds(deviceId: string, role?: ModelTrialRole): DudRecord[] {
  if (!isGovernanceStorageReady()) return [];
  ensureSchema();
  return getGovernanceStorage().read('listModelTrialDuds', (db) => (db.prepare(`SELECT * FROM model_trial_duds WHERE deviceId = ?${role ? ' AND role = ?' : ''} ORDER BY recordedAt DESC`).all(...(role ? [deviceId, role] : [deviceId])) as Array<Omit<DudRecord, 'retryReasons'> & { retryReasonsJson: string }>)
    .map((row) => ({ deviceId: row.deviceId, role: row.role as ModelTrialRole, dudKey: row.dudKey, verdict: row.verdict as RunVerdict, reason: row.reason, runId: row.runId, recordedAt: row.recordedAt, retryReasons: (() => { try { return JSON.parse(row.retryReasonsJson) as string[]; } catch { return []; } })() })));
}

// ── adoptions ──────────────────────────────────────────────────────────────────────────────────────────

const WORD_PRINCIPALS = new Set(['owner_voice', 'operator_typed']);
let adoptionCache: { at: number; rows: RoleAdoption[] } | null = null;
const ADOPTION_CACHE_MS = 15_000;

function rowToAdoption(row: Record<string, unknown>): RoleAdoption {
  let approval: ApprovalReceipt;
  try { approval = JSON.parse(String(row.approvalJson)) as ApprovalReceipt; } catch { approval = { principal: 'operator_typed', words: '', approvedAt: '', receiptId: '' }; }
  return {
    adoptionId: String(row.adoptionId), deviceId: String(row.deviceId), role: String(row.role) as ModelTrialRole, model: String(row.model),
    runId: row.runId ? String(row.runId) : null, previousModel: row.previousModel ? String(row.previousModel) : null,
    status: row.status === 'REVOKED' ? 'REVOKED' : 'ACTIVE', approval, adoptedAt: String(row.adoptedAt), revokedAt: row.revokedAt ? String(row.revokedAt) : null,
  };
}

/** Make `model` the `role` default on this device. Requires the operator's word (receipt); revokes the prior adoption. */
export function adoptRoleModel(input: { deviceId: string; role: ModelTrialRole; model: string; runId: string | null; previousModel: string | null; approval: ApprovalReceipt }): RoleAdoption {
  if (!WORD_PRINCIPALS.has(input.approval.principal)) throw new Error(`an adoption needs the owner's word (owner voice or typed), not ${String(input.approval.principal)}`);
  if (!input.approval.words.trim() || !input.approval.receiptId || !input.approval.approvedAt) throw new Error('an adoption needs the approval receipt: the words said, when, and the receipt id');
  ensureSchema();
  const now = new Date().toISOString();
  const adoption: RoleAdoption = { adoptionId: generateId('mra'), deviceId: input.deviceId, role: input.role, model: input.model, runId: input.runId, previousModel: input.previousModel, status: 'ACTIVE', approval: input.approval, adoptedAt: now, revokedAt: null };
  getGovernanceStorage().write('adoptModelRole', (db) => {
    db.prepare("UPDATE model_role_adoptions SET status = 'REVOKED', revokedAt = ? WHERE deviceId = ? AND role = ? AND status = 'ACTIVE'").run(now, input.deviceId, input.role);
    db.prepare('INSERT INTO model_role_adoptions (adoptionId, deviceId, role, model, runId, previousModel, status, approvalJson, adoptedAt, revokedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)')
      .run(adoption.adoptionId, adoption.deviceId, adoption.role, adoption.model, adoption.runId, adoption.previousModel, 'ACTIVE', JSON.stringify(adoption.approval), now);
  });
  adoptionCache = null;
  try {
    appendLedger({
      tenantId: 'model-trials',
      userId: 'solomon-model-trial-lane',
      requestPayload: { event: 'model_role_adopted', deviceId: input.deviceId, role: input.role, model: input.model, previousModel: input.previousModel, runId: input.runId },
      responsePayload: { approval: { principal: input.approval.principal, words: input.approval.words.slice(0, 200), approvedAt: input.approval.approvedAt, receiptId: input.approval.receiptId } },
      recordType: 'ACTION',
    });
  } catch { /* the adoption row is durable; the ledger line is additive */ }
  return adoption;
}

export function revokeRoleAdoption(deviceId: string, role: ModelTrialRole): number {
  ensureSchema();
  const now = new Date().toISOString();
  const changed = getGovernanceStorage().write('revokeModelRole', (db) => Number(db.prepare("UPDATE model_role_adoptions SET status = 'REVOKED', revokedAt = ? WHERE deviceId = ? AND role = ? AND status = 'ACTIVE'").run(now, deviceId, role).changes ?? 0));
  adoptionCache = null;
  return changed;
}

export function listAdoptions(deviceId: string): RoleAdoption[] {
  if (!isGovernanceStorageReady()) return [];
  ensureSchema();
  return getGovernanceStorage().read('listModelRoleAdoptions', (db) => (db.prepare('SELECT * FROM model_role_adoptions WHERE deviceId = ? ORDER BY adoptedAt DESC').all(deviceId) as Array<Record<string, unknown>>).map(rowToAdoption));
}

/**
 * The model the operator adopted for `role` on this device, or null. Synchronous and cached (the model choice
 * calls it on hot paths); never throws — no storage, no adoption.
 */
export function activeAdoption(deviceId: string, role: ModelTrialRole): RoleAdoption | null {
  try {
    if (!isGovernanceStorageReady()) return null;
    if (!adoptionCache || Date.now() - adoptionCache.at > ADOPTION_CACHE_MS) {
      ensureSchema();
      const rows = getGovernanceStorage().read('activeModelRoleAdoptions', (db) => (db.prepare("SELECT * FROM model_role_adoptions WHERE status = 'ACTIVE'").all() as Array<Record<string, unknown>>).map(rowToAdoption));
      adoptionCache = { at: Date.now(), rows };
    }
    return adoptionCache.rows.find((a) => a.deviceId === deviceId && a.role === role) ?? null;
  } catch {
    return null;
  }
}
