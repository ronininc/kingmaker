// SCHEDULED JOB HANDLERS — an async handler registry on top of the existing scheduler.
//
// scheduler.ts and storage/meta-governance.ts are deliberately untouched: runScheduledLeaseCycle is
// synchronous, completes every leased job without running anything, and tests/scheduling pins that
// behavior. This registry reuses leaseScheduledJobs/completeScheduledJob and adds:
//
//   • a registered job type gets its handler awaited, one job at a time (the 8 GB host runs one heavy job
//     at once). A handler's error is caught, reported and written to the ledger, never thrown out of the cycle.
//   • a registration may carry its own cadence, applied to recurring jobs (nextRunAt set); a one-shot job
//     stays one-shot. completeMetaScheduledJob sets runAt AND nextRunAt to the
//     value it is given, so after the second run a recurring job's runAt equals its nextRunAt and the stored
//     record no longer knows its interval. Completing with job.nextRunAt again would leave it due on every
//     tick. A registered job is therefore completed with the cadence's next time (strictly after now); a
//     recurring job whose registration has no cadence is completed once more only while its stored
//     nextRunAt is still in the future, and otherwise finished and reported (NO_CADENCE) rather than looping.
//   • unregistered job types are completed exactly as runScheduledLeaseCycle completes them, and BEFORE any
//     registered handler is awaited, so they never sit LEASED behind a long Lead Engine run.
//
// Known limit (pre-existing in the scheduler): nothing reclaims a LEASED job after a crash mid-handler; it
// stays LEASED until someone completes it. Slice 1 wires no production tick, so nothing calls
// runScheduledHandlerCycle outside tests.
import type { ScheduleExecutionResult, ScheduledJobRecord } from '../../../../contracts/types.js';
import { appendLedger } from '../../storage/ledger.js';
import { completeScheduledJob, leaseScheduledJobs } from './scheduler.js';

export type ScheduledJobHandler = (job: ScheduledJobRecord) => Promise<void>;

/** The next run strictly after `now`, or null for "do not run again". */
export type ScheduledJobCadence = (job: ScheduledJobRecord, now: string) => string | null;

export interface ScheduledJobRegistration { handler: ScheduledJobHandler; nextRunAt?: ScheduledJobCadence }

const handlers = new Map<string, ScheduledJobRegistration>();

export function registerScheduledJobHandler(jobType: string, h: ScheduledJobHandler | ScheduledJobRegistration): void {
  const key = String(jobType ?? '').trim();
  if (!key) throw new Error('HANDLER_JOB_TYPE_REQUIRED');
  const registration: ScheduledJobRegistration | null = typeof h === 'function' ? { handler: h } : h && typeof h.handler === 'function' ? h : null;
  if (!registration) throw new Error('HANDLER_REQUIRED');
  if (registration.nextRunAt !== undefined && typeof registration.nextRunAt !== 'function') throw new Error('HANDLER_CADENCE_INVALID');
  if (handlers.has(key)) throw new Error('HANDLER_ALREADY_REGISTERED');
  handlers.set(key, registration);
}

/** Test seam. */
export function __clearScheduledJobHandlersForTests(): void { handlers.clear(); }

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function audit(job: ScheduledJobRecord, kind: string, detail: Record<string, unknown>): void {
  try {
    appendLedger({ tenantId: job.tenantId, userId: 'scheduler', recordType: 'DECISION', requestPayload: { kind, jobId: job.id, jobType: job.jobType, ...detail }, responsePayload: { status: 'FAILED' } });
  } catch { /* the failure is still reported in the cycle result */ }
}

/** Where a registered job goes next, or why it cannot recur. A one-shot job (nextRunAt null) stays one-shot. */
function nextFor(registration: ScheduledJobRegistration, job: ScheduledJobRecord, now: string): { next: string | null; problem: string | null } {
  const nowMs = Date.parse(now);
  if (job.nextRunAt === null) return { next: null, problem: null };
  if (registration.nextRunAt) {
    const next = registration.nextRunAt(job, now);
    if (next === null) return { next: null, problem: null };
    const nextMs = Date.parse(String(next));
    if (!Number.isFinite(nextMs) || nextMs <= nowMs) return { next: null, problem: `CADENCE_NOT_IN_FUTURE: ${String(next)}` };
    return { next: new Date(nextMs).toISOString(), problem: null };
  }
  if (Date.parse(job.nextRunAt) > nowMs) return { next: job.nextRunAt, problem: null };
  return { next: null, problem: 'NO_CADENCE: a recurring job needs a registered cadence; finished instead of re-running every tick' };
}

export async function runScheduledHandlerCycle(now?: string): Promise<ScheduleExecutionResult & { handled: string[]; failed: Array<{ jobId: string; error: string }>; skippedUnregistered: string[] }> {
  const leased = leaseScheduledJobs(now);
  const cycleNow = now === undefined ? new Date().toISOString() : new Date(Date.parse(now)).toISOString();
  const handled: string[] = [];
  const failed: Array<{ jobId: string; error: string }> = [];
  const skippedUnregistered: string[] = [];
  let completedCount = 0;
  const complete = (job: ScheduledJobRecord, next: string | null): void => {
    try {
      completeScheduledJob(job.id, next);
      completedCount += 1;
    } catch (error) {
      failed.push({ jobId: job.id, error: `COMPLETE_FAILED: ${message(error)}` });
    }
  };

  // Unregistered kinds first, exactly as runScheduledLeaseCycle would complete them.
  for (const job of leased) {
    if (handlers.has(job.jobType)) continue;
    skippedUnregistered.push(job.id);
    complete(job, job.nextRunAt);
  }

  for (const job of leased) {
    const registration = handlers.get(job.jobType);
    if (!registration) continue;
    try {
      await registration.handler(job);
      handled.push(job.id);
    } catch (error) {
      failed.push({ jobId: job.id, error: message(error) });
      audit(job, 'scheduler.handler-failed', { error: message(error) });
    }
    let next: { next: string | null; problem: string | null };
    try {
      next = nextFor(registration, job, cycleNow);
    } catch (error) {
      next = { next: null, problem: `CADENCE_FAILED: ${message(error)}` };
    }
    if (next.problem) {
      failed.push({ jobId: job.id, error: next.problem });
      audit(job, 'scheduler.cadence-failed', { error: next.problem });
    }
    complete(job, next.next);
  }
  return { leased, completedCount, handled, failed, skippedUnregistered };
}
