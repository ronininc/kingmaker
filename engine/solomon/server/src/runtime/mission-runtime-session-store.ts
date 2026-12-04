import { randomUUID } from 'node:crypto';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { openIsolatedGovernanceStorage, type IsolatedGovernanceStorage } from '../storage/db.js';
import { sha256 } from '../utils/hashing.js';
import { getSqliteDir } from '../utils/runtime-paths.js';

export interface MissionRuntimeSessionSnapshot {
  sessionId: string;
  tenantId: string;
  createdAt: string;
  updatedAt: string;
  state: Record<string, any>;
  eventLog: any[];
  narrationQueue: string[];
  persistence?: {
    mode: 'DURABLE_SQLITE';
    revision: number;
    approvalEpoch: number;
    restoredFromStorage: boolean;
    approvalReplayPrevented: true;
    freshApprovalRequiredAfterRestart: boolean;
  };
}

type SessionRow = {
  tenantId: string;
  sessionId: string;
  snapshotJson: string;
  revision: number;
  approvalEpoch: number;
  ownerInstanceId: string;
  createdAt: string;
  updatedAt: string;
  lastRestoredAt: string | null;
};

type ApprovalRow = {
  operation: string;
  requestDigest: string;
  status: string;
  resultJson: string | null;
};

export interface ApprovalReservation {
  allowed: boolean;
  reason: 'RESERVED' | 'MISSION_SESSION_NOT_FOUND' | 'APPROVAL_EPOCH_STALE' | 'APPROVAL_ALREADY_CONSUMED' | 'APPROVAL_ID_REUSED_FOR_DIFFERENT_REQUEST';
  priorStatus?: string;
  result?: unknown;
}

function now(): string { return new Date().toISOString(); }
function requiredId(value: unknown, label: string, max = 200): string {
  const normalized = String(value ?? '').trim();
  if (!normalized || normalized.length > max) throw new Error(`MISSION_${label}_INVALID`);
  return normalized;
}

function defaultStorePath(): string {
  const configured = String(process.env.SOLOMON_MISSION_RUNTIME_STORE ?? '').trim();
  return configured ? resolve(configured) : join(getSqliteDir(), 'nodes', 'mission-runtime-events.db');
}

/**
 * Durable, tenant-scoped storage for the mission-runtime-events surface.
 *
 * Every state mutation and approval transition is committed with a local
 * hash-chained governance receipt in the same isolated SQLite transaction.
 * Approval receipts are written before approved work begins, so a crash may
 * leave an UNKNOWN outcome but can never authorize replay after restart.
 */
export class MissionRuntimeSessionStore {
  readonly path: string;
  readonly instanceId: string;
  private readonly storage: IsolatedGovernanceStorage;

  constructor(path = defaultStorePath(), instanceId = randomUUID()) {
    this.path = resolve(path);
    this.instanceId = requiredId(instanceId, 'INSTANCE_ID');
    this.storage = openIsolatedGovernanceStorage(this.path);
    try {
      this.storage.mutate({
        tenantId: 'system',
        userId: 'mission-runtime-bootstrap',
        mutationType: 'MISSION_RUNTIME_SCHEMA_INITIALIZED',
        entityType: 'mission_runtime_store',
        entityId: sha256(this.path),
        operation: 'missionRuntime.initializeSchema',
        payload: { schemaVersion: 2, pathIncluded: false },
      }, (db) => {
        db.exec(`
        CREATE TABLE IF NOT EXISTS mission_runtime_sessions (
          tenantId TEXT NOT NULL,
          sessionId TEXT NOT NULL,
          snapshotJson TEXT NOT NULL,
          revision INTEGER NOT NULL DEFAULT 1,
          approvalEpoch INTEGER NOT NULL DEFAULT 0,
          ownerInstanceId TEXT NOT NULL,
          createdAt TEXT NOT NULL,
          updatedAt TEXT NOT NULL,
          lastRestoredAt TEXT,
          PRIMARY KEY (tenantId, sessionId)
        );
        CREATE INDEX IF NOT EXISTS idx_mission_runtime_sessions_tenant_updated
          ON mission_runtime_sessions(tenantId, updatedAt DESC);
        CREATE TABLE IF NOT EXISTS mission_runtime_approval_receipts (
          tenantId TEXT NOT NULL,
          sessionId TEXT NOT NULL,
          approvalId TEXT NOT NULL,
          approvalEpoch INTEGER NOT NULL,
          operation TEXT NOT NULL,
          requestDigest TEXT NOT NULL,
          status TEXT NOT NULL,
          resultJson TEXT,
          reservedAt TEXT NOT NULL,
          completedAt TEXT,
          PRIMARY KEY (tenantId, sessionId, approvalId),
          FOREIGN KEY (tenantId, sessionId)
            REFERENCES mission_runtime_sessions(tenantId, sessionId) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_mission_runtime_approval_session
          ON mission_runtime_approval_receipts(tenantId, sessionId, reservedAt);
        `);
        const collision = db.prepare(`SELECT sessionId FROM mission_runtime_sessions
          GROUP BY sessionId HAVING COUNT(DISTINCT tenantId) > 1 LIMIT 1`).get() as { sessionId: string } | undefined;
        if (collision) throw new Error(`TENANT_ENTITY_ID_COLLISION: mission session ${collision.sessionId} belongs to multiple tenants`);
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_mission_runtime_session_identity ON mission_runtime_sessions(sessionId)');
      });
    } catch (error) {
      this.storage.close();
      throw error;
    }
  }

  close(): void { this.storage.close(); }

  create(snapshot: MissionRuntimeSessionSnapshot): MissionRuntimeSessionSnapshot {
    const tenantId = requiredId(snapshot.tenantId, 'TENANT_ID');
    const sessionId = requiredId(snapshot.sessionId, 'SESSION_ID');
    const stored = this.decorate({ ...snapshot, tenantId, sessionId }, 1, 0, false, false);
    return this.storage.mutate({
      tenantId,
      userId: 'mission-runtime',
      mutationType: 'MISSION_RUNTIME_SESSION_CREATED',
      entityType: 'mission_runtime_session',
      entityId: sessionId,
      operation: 'missionRuntime.createSession',
      payload: { snapshotDigest: sha256(stored), rawSnapshotIncluded: false },
    }, (db) => {
      const identity = db.prepare('SELECT tenantId FROM mission_runtime_sessions WHERE sessionId = ?').get(sessionId) as { tenantId: string } | undefined;
      if (identity?.tenantId !== undefined) {
        if (identity.tenantId !== tenantId) throw new Error('TENANT_ENTITY_ID_COLLISION: mission session id belongs to another tenant');
        throw new Error('MISSION_SESSION_ALREADY_EXISTS');
      }
      db.prepare(`INSERT INTO mission_runtime_sessions
        (tenantId, sessionId, snapshotJson, revision, approvalEpoch, ownerInstanceId, createdAt, updatedAt, lastRestoredAt)
        VALUES (?, ?, ?, 1, 0, ?, ?, ?, NULL)`).run(
          tenantId, sessionId, JSON.stringify(stored), this.instanceId, stored.createdAt, stored.updatedAt,
        );
      return stored;
    }).result;
  }

  get(tenantValue: string, sessionValue: string): MissionRuntimeSessionSnapshot | null {
    const tenantId = requiredId(tenantValue, 'TENANT_ID');
    const sessionId = requiredId(sessionValue, 'SESSION_ID');
    const row = this.storage.read('missionRuntime.getSession', (db) => this.readRowInDb(db, tenantId, sessionId));
    if (!row) return null;
    return row.ownerInstanceId === this.instanceId ? this.deserialize(row) : this.restoreAfterRestart(row);
  }

  update(
    tenantValue: string,
    sessionValue: string,
    mutate: (snapshot: MissionRuntimeSessionSnapshot) => MissionRuntimeSessionSnapshot,
  ): MissionRuntimeSessionSnapshot | null {
    const tenantId = requiredId(tenantValue, 'TENANT_ID');
    const sessionId = requiredId(sessionValue, 'SESSION_ID');
    return this.storage.mutate({
      tenantId,
      userId: 'mission-runtime',
      mutationType: 'MISSION_RUNTIME_SESSION_UPDATE_EVALUATED',
      entityType: 'mission_runtime_session',
      entityId: sessionId,
      operation: 'missionRuntime.updateSession',
      payload: { rawSnapshotIncluded: false, restartRecoveryEnforced: true },
    }, (db) => {
      let row = this.readRowInDb(db, tenantId, sessionId);
      if (!row) return null;
      if (row.ownerInstanceId !== this.instanceId) row = this.restoreAfterRestartInTransaction(row);
      const current = this.deserialize(row);
      const updatedAt = now();
      const nextRevision = row.revision + 1;
      const mutated = mutate({ ...current, tenantId, sessionId, updatedAt });
      if (!mutated || typeof mutated !== 'object') throw new Error('MISSION_SESSION_MUTATION_INVALID');
      const stored = this.decorate({ ...mutated, tenantId, sessionId, createdAt: current.createdAt, updatedAt }, nextRevision, row.approvalEpoch, false, false);
      const result = db.prepare(`UPDATE mission_runtime_sessions
        SET snapshotJson=?, revision=?, ownerInstanceId=?, updatedAt=?
        WHERE tenantId=? AND sessionId=? AND revision=?`).run(
          JSON.stringify(stored), nextRevision, this.instanceId, updatedAt, tenantId, sessionId, row.revision,
        );
      if (result.changes !== 1) throw new Error('MISSION_SESSION_CONCURRENT_MUTATION');
      return stored;
    }).result;
  }

  /** Atomically consumes a one-time approval before any approved work begins. */
  reserveApproval(input: {
    tenantId: string;
    sessionId: string;
    approvalId: string;
    approvalEpoch: number;
    operation: string;
    requestDigest: string;
  }): ApprovalReservation {
    const tenantId = requiredId(input.tenantId, 'TENANT_ID');
    const sessionId = requiredId(input.sessionId, 'SESSION_ID');
    const approvalId = requiredId(input.approvalId, 'APPROVAL_ID');
    const operation = requiredId(input.operation, 'APPROVAL_OPERATION', 500);
    const requestDigest = requiredId(input.requestDigest, 'APPROVAL_REQUEST_DIGEST', 500);
    return this.storage.mutate({
      tenantId,
      userId: 'mission-runtime-approval-gate',
      mutationType: 'MISSION_RUNTIME_APPROVAL_RESERVATION_EVALUATED',
      entityType: 'mission_runtime_approval',
      entityId: approvalId,
      operation: 'missionRuntime.reserveApproval',
      payload: { sessionId, approvalEpoch: input.approvalEpoch, operationDigest: sha256(operation), requestDigest: sha256(requestDigest) },
    }, (db) => {
      let session = this.readRowInDb(db, tenantId, sessionId);
      if (!session) return { allowed: false, reason: 'MISSION_SESSION_NOT_FOUND' };
      if (session.ownerInstanceId !== this.instanceId) session = this.restoreAfterRestartInTransaction(session);
      if (!Number.isInteger(input.approvalEpoch) || input.approvalEpoch !== session.approvalEpoch) {
        return { allowed: false, reason: 'APPROVAL_EPOCH_STALE', priorStatus: `CURRENT_EPOCH_${session.approvalEpoch}` };
      }
      const existing = db.prepare(`SELECT operation,requestDigest,status,resultJson
        FROM mission_runtime_approval_receipts WHERE tenantId=? AND sessionId=? AND approvalId=?`).get(
          tenantId, sessionId, approvalId,
        ) as ApprovalRow | undefined;
      if (existing) {
        const sameRequest = existing.operation === operation && existing.requestDigest === requestDigest;
        return {
          allowed: false,
          reason: sameRequest ? 'APPROVAL_ALREADY_CONSUMED' : 'APPROVAL_ID_REUSED_FOR_DIFFERENT_REQUEST',
          priorStatus: existing.status,
          result: existing.resultJson ? JSON.parse(existing.resultJson) : undefined,
        };
      }
      db.prepare(`INSERT INTO mission_runtime_approval_receipts
        (tenantId,sessionId,approvalId,approvalEpoch,operation,requestDigest,status,resultJson,reservedAt,completedAt)
        VALUES (?,?,?,?,?,?,'RESERVED',NULL,?,NULL)`).run(
          tenantId, sessionId, approvalId, session.approvalEpoch, operation, requestDigest, now(),
        );
      return { allowed: true, reason: 'RESERVED' };
    }).result as ApprovalReservation;
  }

  completeApproval(input: {
    tenantId: string;
    sessionId: string;
    approvalId: string;
    status: 'COMPLETED' | 'FAILED' | 'NO_EFFECT';
    result?: unknown;
  }): void {
    const tenantId = requiredId(input.tenantId, 'TENANT_ID');
    const sessionId = requiredId(input.sessionId, 'SESSION_ID');
    const approvalId = requiredId(input.approvalId, 'APPROVAL_ID');
    const resultJson = input.result === undefined ? null : JSON.stringify(input.result);
    this.storage.mutate({
      tenantId,
      userId: 'mission-runtime-approval-gate',
      mutationType: 'MISSION_RUNTIME_APPROVAL_COMPLETED',
      entityType: 'mission_runtime_approval',
      entityId: approvalId,
      operation: 'missionRuntime.completeApproval',
      payload: { sessionId, status: input.status, resultDigest: resultJson === null ? null : sha256(input.result), rawResultIncluded: false },
    }, (db) => {
      const updated = db.prepare(`UPDATE mission_runtime_approval_receipts
        SET status=?, resultJson=?, completedAt=?
        WHERE tenantId=? AND sessionId=? AND approvalId=? AND status='RESERVED'`).run(
          input.status, resultJson, now(), tenantId, sessionId, approvalId,
        );
      if (updated.changes !== 1) throw new Error('MISSION_APPROVAL_RESERVATION_REQUIRED');
    });
  }

  private readRowInDb(db: DatabaseSync, tenantId: string, sessionId: string): SessionRow | null {
    return (db.prepare(`SELECT tenantId,sessionId,snapshotJson,revision,approvalEpoch,ownerInstanceId,createdAt,updatedAt,lastRestoredAt
      FROM mission_runtime_sessions WHERE tenantId=? AND sessionId=?`).get(tenantId, sessionId) as SessionRow | undefined) ?? null;
  }

  private deserialize(row: SessionRow): MissionRuntimeSessionSnapshot {
    return this.decorate(JSON.parse(row.snapshotJson) as MissionRuntimeSessionSnapshot, row.revision, row.approvalEpoch, false, false);
  }

  private decorate(
    snapshot: MissionRuntimeSessionSnapshot,
    revision: number,
    approvalEpoch: number,
    restoredFromStorage: boolean,
    freshApprovalRequiredAfterRestart: boolean,
  ): MissionRuntimeSessionSnapshot {
    return {
      ...snapshot,
      persistence: {
        mode: 'DURABLE_SQLITE', revision, approvalEpoch, restoredFromStorage,
        approvalReplayPrevented: true, freshApprovalRequiredAfterRestart,
      },
    };
  }

  private restoreAfterRestart(row: SessionRow): MissionRuntimeSessionSnapshot {
    return this.storage.mutate({
      tenantId: row.tenantId,
      userId: 'mission-runtime-recovery',
      mutationType: 'MISSION_RUNTIME_SESSION_RESTORE_EVALUATED',
      entityType: 'mission_runtime_session',
      entityId: row.sessionId,
      operation: 'missionRuntime.restoreSession',
      payload: { priorRevision: row.revision, rawSnapshotIncluded: false, freshApprovalRequired: true },
    }, (db) => {
      const latest = this.readRowInDb(db, row.tenantId, row.sessionId);
      if (!latest) throw new Error('MISSION_SESSION_NOT_FOUND_DURING_RESTORE');
      const requiresRestore = latest.ownerInstanceId !== this.instanceId;
      const restored = requiresRestore ? this.restoreAfterRestartInTransaction(latest) : latest;
      return this.decorate(JSON.parse(restored.snapshotJson), restored.revision, restored.approvalEpoch, requiresRestore, requiresRestore);
    }).result;
  }

  private restoreAfterRestartInTransaction(row: SessionRow): SessionRow {
    return this.storage.mutate({
      tenantId: row.tenantId,
      userId: 'mission-runtime-recovery',
      mutationType: 'MISSION_RUNTIME_RECOVERY_APPLIED',
      entityType: 'mission_runtime_session',
      entityId: row.sessionId,
      operation: 'missionRuntime.applyRestartRecovery',
      payload: { priorRevision: row.revision, priorApprovalEpoch: row.approvalEpoch, rawSnapshotIncluded: false },
    }, (db) => {
      const restoredAt = now();
      const snapshot = JSON.parse(row.snapshotJson) as MissionRuntimeSessionSnapshot;
      const wasExecuting = snapshot.state?.currentPhase === 'executing_confirmed_action';
      const recoveryEntry = {
        eventId: `mission_restart_recovered-${restoredAt}`,
        type: 'voice_recovery_recorded',
        phase: 'waiting_for_approval',
        summary: 'Mission restored from durable storage. Prior approvals remain consumed; unfinished actions require fresh operator confirmation.',
        spokenNarration: 'I restored this mission safely. I will not repeat an approved action; unfinished work needs fresh confirmation.',
        auditRequired: true,
        externalSideEffect: false,
      };
      const nextRevision = row.revision + 1;
      const nextApprovalEpoch = row.approvalEpoch + 1;
      const restored = this.decorate({
        ...snapshot,
        updatedAt: restoredAt,
        state: {
          ...snapshot.state,
          currentPhase: wasExecuting ? 'waiting_for_approval' : snapshot.state?.currentPhase,
          resumeSafety: {
            restoredFromDurableStorage: true,
            unfinishedExecutionWasStopped: wasExecuting,
            priorApprovalsRemainConsumed: true,
            freshOperatorConfirmationRequired: true,
            actionExecutedDuringRestore: false,
          },
        },
        eventLog: [...(snapshot.eventLog ?? []), recoveryEntry],
        narrationQueue: [...(snapshot.narrationQueue ?? []), recoveryEntry.spokenNarration],
      }, nextRevision, nextApprovalEpoch, true, true);
      const updated = db.prepare(`UPDATE mission_runtime_sessions SET
        snapshotJson=?,revision=?,approvalEpoch=?,ownerInstanceId=?,updatedAt=?,lastRestoredAt=?
        WHERE tenantId=? AND sessionId=? AND revision=?`).run(
          JSON.stringify(restored), nextRevision, nextApprovalEpoch, this.instanceId,
          restoredAt, restoredAt, row.tenantId, row.sessionId, row.revision,
        );
      if (updated.changes !== 1) throw new Error('MISSION_SESSION_CONCURRENT_RESTORE');
      return { ...row, snapshotJson: JSON.stringify(restored), revision: nextRevision,
        approvalEpoch: nextApprovalEpoch, ownerInstanceId: this.instanceId,
        updatedAt: restoredAt, lastRestoredAt: restoredAt };
    }).result;
  }
}

let singleton: MissionRuntimeSessionStore | null = null;
export function getMissionRuntimeSessionStore(): MissionRuntimeSessionStore {
  if (!singleton) singleton = new MissionRuntimeSessionStore();
  return singleton;
}
