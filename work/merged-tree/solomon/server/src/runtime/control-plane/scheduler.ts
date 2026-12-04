import type { ScheduleExecutionResult, ScheduledJobRecord } from '../../../../contracts/types.js';
import {
  completeMetaScheduledJob,
  createMetaScheduledJob,
  leaseDueMetaScheduledJobs,
  listMetaScheduledJobs,
} from '../../storage/meta-governance.js';
import { mapScheduledJobRecord } from './shared.js';

function canonicalTimestamp(value: string, field: string): string {
  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) {
    throw new Error(`FAIL_CLOSED: Invalid ${field} timestamp.`);
  }
  return new Date(timestamp).toISOString();
}

function optionalCanonicalTimestamp(value: string | null | undefined, field: string): string | null {
  return value == null ? null : canonicalTimestamp(value, field);
}

export function scheduleDeterministicJob(params: {
  tenantId: string;
  jobType: string;
  workflowId?: string | null;
  scheduleKey: string;
  timezone: string;
  runAt: string;
  nextRunAt?: string | null;
  retryAfter?: string | null;
  dedupeKey: string;
  payload?: Record<string, unknown>;
}): ScheduledJobRecord {
  const runAt = canonicalTimestamp(params.runAt, 'runAt');
  const nextRunAt = optionalCanonicalTimestamp(params.nextRunAt, 'nextRunAt');
  const retryAfter = optionalCanonicalTimestamp(params.retryAfter, 'retryAfter');
  const existing = listMetaScheduledJobs()
    .map(mapScheduledJobRecord)
    .find((job) => job.tenantId === params.tenantId
      && job.scheduleKey === params.scheduleKey
      && job.status !== 'CANCELLED'
      && job.status !== 'COMPLETED');
  if (existing) {
    if (existing.dedupeKey !== params.dedupeKey && existing.dedupeKey !== existing.scheduleKey) {
      throw new Error(`FAIL_CLOSED: Scheduled job key conflict for ${params.scheduleKey}.`);
    }
    return existing;
  }
  return mapScheduledJobRecord(
    createMetaScheduledJob({
      tenantId: params.tenantId,
      jobType: params.jobType,
      workflowId: params.workflowId ?? null,
      scheduleKey: params.scheduleKey,
      timezone: params.timezone,
      runAt,
      nextRunAt,
      retryAfter,
      dedupeKey: params.dedupeKey,
      payload: params.payload ?? {},
    }),
  );
}

export function leaseScheduledJobs(now?: string): ScheduledJobRecord[] {
  return leaseDueMetaScheduledJobs(now === undefined ? undefined : canonicalTimestamp(now, 'now')).map(mapScheduledJobRecord);
}

export function completeScheduledJob(jobId: string, nextRunAt?: string | null): void {
  completeMetaScheduledJob(jobId, optionalCanonicalTimestamp(nextRunAt, 'nextRunAt'));
}

export function runScheduledLeaseCycle(now?: string): ScheduleExecutionResult {
  const leased = leaseScheduledJobs(now);
  for (const job of leased) {
    completeScheduledJob(job.id, job.nextRunAt);
  }
  return {
    leased,
    completedCount: leased.length,
  };
}

export function listScheduledJobs(): ScheduledJobRecord[] {
  return listMetaScheduledJobs().map(mapScheduledJobRecord);
}
