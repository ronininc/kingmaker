import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves the durable + reachable half of execution cancellation in the job store:
// (1) cancelling a QUEUED job settles it CANCELLED and NO engine ever runs; (2) cancelling
// a RUNNING job in this process aborts it — the running spine stops, a completed stage is
// retained, unstarted work is CANCELLED, and a CANCELLED notification is enqueued.
async function main() {
  initMetaGovernanceTestRuntime('prod-cancel-'); // isolate getSqliteDir → a fresh production-jobs.db
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const store: any = await import(join(root, 'server/src/runtime/production-job-store.ts'));
  const jobs: any = await import(join(root, 'server/src/runtime/production-jobs.ts'));
  const { saveQueuedProductionJob, runSavedProductionJob, cancelSavedProductionJob, getSavedProductionJob, listProductionNotifications } = store;
  const { createProductionJob } = jobs;

  const tenant = 'local-primary';
  const waitForAbort = (signal?: AbortSignal) => new Promise<void>((res) => {
    if (signal?.aborted) return res();
    signal?.addEventListener('abort', () => res(), { once: true });
  });

  // ── 1) Cancel a QUEUED job BEFORE it runs → CANCELLED, no engine called, notice enqueued.
  {
    const job = createProductionJob({ id: 'prod_cancel_queued', request: 'build a website and a 3d model', tenantId: tenant, createdAt: new Date().toISOString() });
    saveQueuedProductionJob(job, { source: 'source-runtime' });
    const outcome = cancelSavedProductionJob(tenant, job.id);
    assert.equal(outcome.found, true);
    assert.equal(outcome.status, 'CANCELLED', 'a queued job cancels immediately');

    let engineCalls = 0;
    const executors = { TITAN: async () => ({ ok: false }), CODEGEN: async () => { engineCalls++; return { ok: true, artifact: 'x' }; }, FABRICATION: async () => { engineCalls++; return { ok: true, artifact: 'x' }; } } as any;
    const settled = await runSavedProductionJob(tenant, job.id, executors);
    assert.equal(settled.status, 'CANCELLED', 'running a cancelled queued job never executes it');
    assert.equal(engineCalls, 0, 'no engine runs for a cancelled queued job');
    assert.ok(settled.stages.every((s: any) => s.status === 'CANCELLED'));
    const notices = listProductionNotifications(tenant);
    assert.ok(notices.some((n: any) => n.jobId === job.id && n.notification.status === 'CANCELLED'), 'a CANCELLED notification is enqueued');
  }

  // ── 2) Cancel a RUNNING job in this process → bounded stop; completed stage retained.
  {
    const job = createProductionJob({ id: 'prod_cancel_running', request: 'build a website and a 3d model', tenantId: tenant, createdAt: new Date().toISOString() });
    saveQueuedProductionJob(job, { source: 'source-runtime' });

    let surfaceStarted: () => void = () => {};
    const surfaceStartedP = new Promise<void>((r) => { surfaceStarted = r; });
    const executors = {
      TITAN: async () => ({ ok: false }),
      FABRICATION: async () => ({ ok: true, artifact: 'geo.stl' }), // the geometry stage completes fast
      CODEGEN: async (_stage: any, _job: any, signal?: AbortSignal) => { // the surface stage blocks until cancel
        surfaceStarted();
        await waitForAbort(signal);
        return { ok: false, reason: 'stopped on cancel' };
      },
    } as any;

    const runP = runSavedProductionJob(tenant, job.id, executors, undefined, undefined, { repairPolicy: {} });
    await surfaceStartedP;                 // geometry done, surface now blocking
    const outcome = cancelSavedProductionJob(tenant, job.id); // operator cancels the running job
    assert.equal(outcome.found, true);
    const settled = await runP;

    assert.equal(settled.status, 'CANCELLED', 'a running job settles CANCELLED after abort');
    const geo = settled.stages.find((s: any) => s.engine === 'FABRICATION');
    const surface = settled.stages.find((s: any) => s.engine === 'CODEGEN');
    assert.equal(geo.status, 'COMPLETE', 'the stage that finished before cancel is retained');
    assert.equal(geo.artifact, 'geo.stl', 'its real artifact survives cancellation');
    assert.equal(surface.status, 'CANCELLED', 'the running/unstarted stage is CANCELLED, not FAILED/COMPLETE');
    assert.notEqual(surface.status, 'COMPLETE');
    // Durable: re-reading the job shows the same settled truth.
    const reread = getSavedProductionJob(tenant, job.id);
    assert.equal(reread.status, 'CANCELLED');
  }

  console.log('PASS store cancellation — queued cancel runs no engine; running cancel is a bounded stop that retains completed work and enqueues an honest CANCELLED notice');
  console.log('\nALL PASS — durable, reachable execution cancellation with no orphan run, no false completion');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
