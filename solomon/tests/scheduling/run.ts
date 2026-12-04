#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime, bootstrapMetaGovernanceStorage } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('solomon-scheduling-');

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON SCHEDULING VALIDATION');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { scheduleDeterministicJob, listScheduledJobs, runScheduledLeaseCycle } = await import('../../server/src/runtime/control-plane/scheduler.js');

  const job = scheduleDeterministicJob({
    tenantId: 'primary',
    jobType: 'reminder',
    scheduleKey: 'customer-followup',
    timezone: 'America/Phoenix',
    runAt: '2026-04-23T00:00:00.000Z',
    dedupeKey: 'followup-1',
    payload: { customerId: 'cust-1' },
  });
  const deduped = scheduleDeterministicJob({
    tenantId: 'primary',
    jobType: 'reminder',
    scheduleKey: 'customer-followup',
    timezone: 'America/Phoenix',
    runAt: '2026-04-23T00:00:00.000Z',
    dedupeKey: 'followup-1',
    payload: { customerId: 'cust-1' },
  });

  harness.check(
    'SCH-01 scheduled jobs persist and dedupe by key',
    job.id === deduped.id && listScheduledJobs().length === 1,
    `${job.id}/${deduped.id}`,
  );

  const otherTenantJob = scheduleDeterministicJob({
    tenantId: 'tenant-b',
    jobType: 'reminder',
    scheduleKey: 'customer-followup',
    timezone: 'America/Phoenix',
    runAt: '2026-04-24T00:00:00.000Z',
    dedupeKey: 'followup-1',
    payload: { customerId: 'cust-b' },
  });
  harness.check(
    'SCH-01B schedule keys dedupe only within their tenant',
    otherTenantJob.id !== job.id
      && otherTenantJob.tenantId === 'tenant-b'
      && listScheduledJobs().length === 2,
    `${job.tenantId}/${job.id} vs ${otherTenantJob.tenantId}/${otherTenantJob.id}`,
  );

  const leaseCycle = runScheduledLeaseCycle('2026-04-23T00:00:01.000Z');
  harness.check(
    'SCH-02 due jobs lease and complete without duplicate execution',
    leaseCycle.leased.length === 1 && leaseCycle.completedCount === 1,
    `leased=${leaseCycle.leased.length} completed=${leaseCycle.completedCount}`,
  );

  const recurring = scheduleDeterministicJob({
    tenantId: 'primary',
    jobType: 'daily-summary',
    scheduleKey: 'daily-summary',
    timezone: 'America/Phoenix',
    runAt: '2026-04-23T00:00:00.000Z',
    nextRunAt: '2026-04-24T00:00:00.000Z',
    dedupeKey: 'daily-summary',
  });
  const firstRecurringCycle = runScheduledLeaseCycle('2026-04-23T00:00:01.000Z');
  const prematureRecurringCycle = runScheduledLeaseCycle('2026-04-23T00:00:02.000Z');
  const nextRecurringCycle = runScheduledLeaseCycle('2026-04-24T00:00:01.000Z');
  harness.check(
    'SCH-03 recurring jobs advance runAt and do not execute again before the next occurrence',
    firstRecurringCycle.leased.some((item) => item.id === recurring.id)
      && prematureRecurringCycle.leased.every((item) => item.id !== recurring.id)
      && nextRecurringCycle.leased.some((item) => item.id === recurring.id),
    `first=${firstRecurringCycle.leased.length} premature=${prematureRecurringCycle.leased.length} next=${nextRecurringCycle.leased.length}`,
  );

  const offsetJob = scheduleDeterministicJob({
    tenantId: 'primary',
    jobType: 'offset-reminder',
    scheduleKey: 'offset-reminder',
    timezone: 'America/Phoenix',
    runAt: '2026-04-25T01:00:00-07:00',
    dedupeKey: 'offset-reminder-1',
  });
  const beforeOffsetInstant = runScheduledLeaseCycle('2026-04-25T07:59:59.000Z');
  const afterOffsetInstant = runScheduledLeaseCycle('2026-04-25T08:00:01.000Z');
  harness.check(
    'SCH-04 offset timestamps canonicalize before due-time comparison',
    offsetJob.runAt === '2026-04-25T08:00:00.000Z'
      && beforeOffsetInstant.leased.every((item) => item.id !== offsetJob.id)
      && afterOffsetInstant.leased.some((item) => item.id === offsetJob.id),
    `stored=${offsetJob.runAt} before=${beforeOffsetInstant.leased.length} after=${afterOffsetInstant.leased.length}`,
  );

  let rejectedInvalidTimestamp = false;
  try {
    scheduleDeterministicJob({
      tenantId: 'primary',
      jobType: 'invalid-reminder',
      scheduleKey: 'invalid-reminder',
      timezone: 'America/Phoenix',
      runAt: 'not-a-timestamp',
      dedupeKey: 'invalid-reminder-1',
    });
  } catch (error) {
    rejectedInvalidTimestamp = String(error).includes('Invalid runAt timestamp');
  }
  harness.check(
    'SCH-05 malformed timestamps fail closed before persistence',
    rejectedInvalidTimestamp && !listScheduledJobs().some((item) => item.scheduleKey === 'invalid-reminder'),
    `rejected=${rejectedInvalidTimestamp}`,
  );

  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
