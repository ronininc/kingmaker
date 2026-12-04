// READ-ONLY ADAPTERS: existing work stores → WorkflowRecords, at list time.
//
// Each adapter only READS its store (showcase jobs in memory, saved productions,
// mission sessions opened read-only) and projects a business-level record. A
// failing adapter is reported in the album's `sources`, never thrown.
//
// The shared observed album reads adapters only on source invalidation. A TTL
// cache here could swallow the sole event for a change, leaving stale work forever.

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { listShowcaseJobs, type ShowcaseJob } from './showcase-jobs.js';
import { listSavedProductionJobs } from './production-job-store.js';
import type { ProductionJob } from './production-jobs.js';
import { getSqliteDir } from '../utils/runtime-paths.js';
import {
  deriveSpokenHandle, inferWorkflowKind, registerWorkflowAdapter, sanitizeAlbumLabel,
  type WorkflowRecord, type WorkflowStatus,
} from './workflow-registry.js';

const PER_ADAPTER_LIMIT = 60;

function jobStatus(status: string): WorkflowStatus {
  switch (status) {
    case 'QUEUED': return 'queued';
    case 'RUNNING': return 'running';
    case 'COMPLETE': case 'PARTIAL': return 'done';
    case 'RECOVERY_REQUIRED': return 'waiting-on-you';
    case 'CANCELLED': return 'blocked';
    default: return 'failed';
  }
}

export function showcaseJobToWorkflow(job: ShowcaseJob): WorkflowRecord {
  const merchant = sanitizeAlbumLabel(job.merchantName, 48);
  const title = `${merchant} commercial`;
  return {
    id: `showcase:${job.id}`,
    tenantId: job.tenantId,
    kind: 'media',
    title,
    spokenHandle: deriveSpokenHandle(title),
    status: jobStatus(job.status),
    progress: job.requested > 0 ? Math.min(1, (job.produced + job.failed) / job.requested) : 0,
    startedAt: job.createdAt,
    updatedAt: job.finishedAt ?? job.createdAt,
    sourceRef: { system: 'showcase', id: job.id },
  };
}

export function productionJobToWorkflow(job: ProductionJob): WorkflowRecord {
  const title = sanitizeAlbumLabel(job.request, 64) || 'Production';
  const stages = Array.isArray(job.stages) ? job.stages : [];
  const settled = stages.filter((stage) => !['PENDING', 'RUNNING', 'QUEUED'].includes(String(stage.status).toUpperCase())).length;
  const lastStage = stages.reduce((latest, stage) => {
    const at = stage.finishedAt ?? stage.startedAt ?? '';
    return at > latest ? at : latest;
  }, '');
  return {
    id: `production:${job.id}`,
    tenantId: job.tenantId,
    kind: inferWorkflowKind(job.request),
    title,
    spokenHandle: deriveSpokenHandle(title),
    status: jobStatus(job.status),
    progress: stages.length ? settled / stages.length : 0,
    startedAt: job.createdAt,
    updatedAt: job.finishedAt ?? (lastStage || job.createdAt),
    sourceRef: { system: 'production', id: job.id },
  };
}

// Mission sessions: opened READ-ONLY and only if the store already exists — the
// album never creates the mission database or takes its write lock.
function missionStorePath(): string {
  const configured = String(process.env.SOLOMON_MISSION_RUNTIME_STORE ?? '').trim();
  return configured ? resolve(configured) : join(getSqliteDir(), 'nodes', 'mission-runtime-events.db');
}
let missionDb: { path: string; db: DatabaseSync } | null = null;
function missionConnection(): DatabaseSync | null {
  const path = missionStorePath();
  if (missionDb?.path === path) return missionDb.db;
  if (!existsSync(path)) return null;
  missionDb = { path, db: new DatabaseSync(path, { readOnly: true }) };
  return missionDb.db;
}

function missionStatus(phase: unknown): WorkflowStatus {
  const text = String(phase ?? '').toLowerCase();
  if (/approv|confirm|await|waiting/.test(text)) return 'waiting-on-you';
  if (/block|denied|refus/.test(text)) return 'blocked';
  if (/fail|error/.test(text)) return 'failed';
  if (/done|complete|finished|closed|idle/.test(text)) return 'done';
  if (/queue|pending|plan/.test(text)) return 'queued';
  return 'running';
}

export function missionSessionsToWorkflows(tenantId: string): WorkflowRecord[] {
  const connection = missionConnection();
  if (!connection) return [];
  // json_extract keeps the (potentially large) event logs out of JS memory.
  const rows = connection.prepare(`SELECT sessionId, createdAt, updatedAt,
      json_extract(snapshotJson, '$.state.title') AS title,
      json_extract(snapshotJson, '$.state.missionTitle') AS missionTitle,
      json_extract(snapshotJson, '$.state.goal') AS goal,
      json_extract(snapshotJson, '$.state.currentPhase') AS phase
    FROM mission_runtime_sessions WHERE tenantId=? ORDER BY updatedAt DESC LIMIT ?`)
    .all(tenantId, PER_ADAPTER_LIMIT) as Array<Record<string, string | null>>;
  return rows.map((row) => {
    const title = sanitizeAlbumLabel(row.title ?? row.missionTitle ?? row.goal ?? 'Mission', 64);
    return {
      id: `mission:${row.sessionId}`,
      tenantId,
      kind: inferWorkflowKind(title),
      title,
      spokenHandle: deriveSpokenHandle(title),
      status: missionStatus(row.phase),
      progress: 0,
      startedAt: String(row.createdAt),
      updatedAt: String(row.updatedAt),
      sourceRef: { system: 'mission' as const, id: String(row.sessionId) },
    };
  });
}

let installed = false;
/** Idempotent. Called by the album route on import. */
export function installDefaultWorkflowAdapters(): void {
  if (installed) return;
  installed = true;
  registerWorkflowAdapter('showcase', (tenantId) => listShowcaseJobs(tenantId).slice(0, PER_ADAPTER_LIMIT).map(showcaseJobToWorkflow));
  registerWorkflowAdapter('production', (tenantId) => listSavedProductionJobs(tenantId).slice(0, PER_ADAPTER_LIMIT).map(productionJobToWorkflow));
  registerWorkflowAdapter('mission', missionSessionsToWorkflows);
}

export function __resetWorkflowAdaptersForTests(): void {
  installed = false;
  if (missionDb) { try { missionDb.db.close(); } catch { /* ignore */ } missionDb = null; }
}
