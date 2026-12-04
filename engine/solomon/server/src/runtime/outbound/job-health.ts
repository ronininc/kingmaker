// OUTBOUND JOB HEALTH — a morning run that died mid-way never strands the loop silently (slice 2 rework, M4).
//
// The scheduler leases a job, awaits its handler and completes it. A process that crashes during the handler
// leaves the job LEASED, and a LEASED job is never leased again, so without help no 05:45 would ever run again
// and nobody would know. The daily job is idempotent (a second run the same day is ALREADY_STAGED), so the tick
// reclaims an outbound job LEASED for longer than OUTBOUND_JOB_STUCK_AFTER_MS: it completes it with its next
// 05:45 and records the reclaim here (append-only) with a ledger DECISION outbound.daily-job.reclaimed.
//
// The snapshot reports the problem to the owner (outboundJobHealth): while a job is still stuck, and after a
// reclaim until the rescheduled run has happened (the job's runAt moves past the reclaim's next run).
import { listScheduledJobs } from '../control-plane/scheduler.js';
import { getDb } from '../../storage/db.js';
import { OUTBOUND_DAILY_JOB_TYPE } from './daily-job.js';
import { ensureOutboundTables, outboundLedger, outboundTransaction, requireTenant, type Row } from './store.js';

export const OUTBOUND_JOB_STUCK_AFTER_MS = 2 * 3_600_000;

export interface OutboundJobStuck { jobId: string; since: string; reclaimedAt: string | null }

/** Append the reclaim and its ledger row. The caller (the tick) has already rescheduled the job. */
export function recordOutboundJobReclaimed(i: { tenantId: string; jobId: string; leasedAt: string; reclaimedAt: string; nextRunAt: string }): void {
  requireTenant(i.tenantId);
  outboundTransaction('outbound.daily-job.reclaim', () => {
    getDb().prepare('INSERT INTO ob_job_reclaims (tenant_id, job_id, leased_at, reclaimed_at, next_run_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
      .run(i.tenantId, i.jobId, i.leasedAt, i.reclaimedAt, i.nextRunAt);
    outboundLedger({ tenantId: i.tenantId, userId: 'outbound-runtime', recordType: 'DECISION', kind: 'outbound.daily-job.reclaimed',
      detail: { jobId: i.jobId, leasedAt: i.leasedAt, nextRunAt: i.nextRunAt, why: `LEASED for over ${OUTBOUND_JOB_STUCK_AFTER_MS / 3_600_000} h: the run died before it finished` } });
  });
}

/** Is this tenant's daily run stuck (LEASED too long), or was it lost and is its rescheduled run still to come? */
export function outboundJobHealth(tenantId: string, now: string): OutboundJobStuck | null {
  requireTenant(tenantId);
  ensureOutboundTables();
  const nowMs = Date.parse(now);
  let jobs: ReturnType<typeof listScheduledJobs> = [];
  try { jobs = listScheduledJobs().filter((j) => j.tenantId === tenantId && j.jobType === OUTBOUND_DAILY_JOB_TYPE); } catch { jobs = []; }
  const leased = jobs.find((j) => {
    const since = Date.parse(String(j.leasedAt ?? ''));
    return j.status === 'LEASED' && Number.isFinite(since) && nowMs - since >= OUTBOUND_JOB_STUCK_AFTER_MS;
  });
  if (leased) return { jobId: leased.id, since: String(leased.leasedAt), reclaimedAt: null };
  const last = getDb().prepare('SELECT job_id, leased_at, reclaimed_at, next_run_at FROM ob_job_reclaims WHERE tenant_id = ? ORDER BY reclaimed_at DESC, rowid DESC LIMIT 1')
    .get(tenantId) as Row | undefined;
  if (!last) return null;
  const job = jobs.find((j) => j.id === String(last.job_id));
  // The rescheduled run has happened once the job's next run has moved past it (or the job is gone).
  if (!job || Date.parse(job.runAt) > Date.parse(String(last.next_run_at))) return null;
  return { jobId: String(last.job_id), since: String(last.leased_at), reclaimedAt: String(last.reclaimed_at) };
}
