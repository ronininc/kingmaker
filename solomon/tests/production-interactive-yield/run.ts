import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves the wiring that lets the operator run a full task load without thrash: a
// BACKGROUND production build (yieldToInteractive) does NOT touch its engine while the
// interactive control plane (a live voice/MCP/conversation turn) is busy — it parks and
// drains the instant the lane goes idle. An idle lane runs immediately (no penalty).
async function main() {
  initMetaGovernanceTestRuntime('prod-yield-');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const store: any = await import(join(root, 'server/src/runtime/production-job-store.ts'));
  const jobs: any = await import(join(root, 'server/src/runtime/production-jobs.ts'));
  const lane: any = await import(join(root, 'server/src/runtime/interactive-lane.ts'));
  const { saveQueuedProductionJob, runSavedProductionJob } = store;
  const { createProductionJob } = jobs;
  const { enterInteractive, __resetInteractiveLaneForTests } = lane;

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const mkExecutors = (onCodegen: () => void) => ({
    TITAN: async () => ({ ok: false, reason: 'n/a' }),
    FABRICATION: async () => ({ ok: false, reason: 'n/a' }),
    CODEGEN: async () => { onCodegen(); return { ok: true, artifact: 'site.html' }; },
  }) as any;

  // 1) Background build parks while the interactive lane is busy, drains when idle.
  {
    __resetInteractiveLaneForTests();
    const exit = enterInteractive();               // a live turn is in flight
    let ran = false;
    const job = createProductionJob({ id: 'prod_yield_busy', request: 'build a website', tenantId: 't', createdAt: new Date().toISOString() });
    saveQueuedProductionJob(job, { source: 'source-runtime' });
    const runP = runSavedProductionJob('t', job.id, mkExecutors(() => { ran = true; }), undefined, undefined, { yieldToInteractive: true, interactiveMaxHoldMs: 10_000 });
    await sleep(60);
    assert.equal(ran, false, 'a background build does NOT run its engine while the interactive lane is busy');
    exit();                                        // operator's turn finishes
    const settled = await runP;
    assert.equal(ran, true, 'the build drains the instant the lane goes idle');
    assert.equal(settled.status, 'COMPLETE');
  }

  // 2) Idle lane → the background build runs immediately (no penalty when nothing is interactive).
  {
    __resetInteractiveLaneForTests();
    let ran = false;
    const job = createProductionJob({ id: 'prod_yield_idle', request: 'build a website', tenantId: 't', createdAt: new Date().toISOString() });
    saveQueuedProductionJob(job, { source: 'source-runtime' });
    const settled = await runSavedProductionJob('t', job.id, mkExecutors(() => { ran = true; }), undefined, undefined, { yieldToInteractive: true, interactiveMaxHoldMs: 10_000 });
    assert.equal(ran, true, 'runs immediately when the lane is idle');
    assert.equal(settled.status, 'COMPLETE');
  }

  console.log('PASS background production yields to the interactive lane — parks while busy, drains when idle, no penalty when idle');
  console.log('\nALL PASS — queued builds fill the gaps around voice/MCP instead of thrashing in tandem');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
