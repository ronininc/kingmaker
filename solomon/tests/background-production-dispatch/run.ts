import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

// Proves the comms→build bridge's commit step: a confirmed website/CRM build is ACCEPTED
// into the durable background lane and returns immediately (non-blocking), runs its engine
// in the background, and YIELDS to the interactive control plane (parks while a live turn
// is busy, drains when idle). This is what lets the operator queue builds off lead
// correspondence without blocking the conversation or thrashing the 8GB box.
async function main() {
  initMetaGovernanceTestRuntime('bg-dispatch-');
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const disp: any = await import(join(root, 'server/src/runtime/background-production-dispatch.ts'));
  const store: any = await import(join(root, 'server/src/runtime/production-job-store.ts'));
  const lane: any = await import(join(root, 'server/src/runtime/interactive-lane.ts'));
  const { enqueueBackgroundProductionJob } = disp;
  const { getSavedProductionJob } = store;
  const { enterInteractive, __resetInteractiveLaneForTests } = lane;

  const mkExecutors = (onCodegen: () => void) => ({
    TITAN: async () => ({ ok: false, reason: 'n/a' }),
    FABRICATION: async () => ({ ok: false, reason: 'n/a' }),
    CODEGEN: async () => { onCodegen(); return { ok: true, artifact: 'site.html' }; },
  });

  // 1) Idle: enqueue returns a job id immediately, accepts the job, runs it in the background.
  {
    __resetInteractiveLaneForTests();
    let ran = false;
    let resolveSettled: () => void = () => {};
    const settled = new Promise<void>((r) => { resolveSettled = r; });
    const { jobId } = enqueueBackgroundProductionJob('t', 'build a website', { executors: mkExecutors(() => { ran = true; }), onSettled: () => resolveSettled() });
    assert.ok(typeof jobId === 'string' && jobId.startsWith('prod_'), 'returns a job id immediately');
    const immediate = getSavedProductionJob('t', jobId);
    assert.ok(immediate && ['QUEUED', 'RUNNING'].includes(immediate.status), 'the build is accepted at once (not blocking the caller)');
    await settled;
    assert.equal(ran, true, 'the engine ran in the background');
    assert.equal(getSavedProductionJob('t', jobId).status, 'COMPLETE');
  }

  // 2) Busy: the dispatched build parks (yields) while a live turn is busy, drains when idle.
  {
    __resetInteractiveLaneForTests();
    const exitTurn = enterInteractive();            // a live conversation/voice/MCP turn
    let ran = false;
    let resolveSettled: () => void = () => {};
    const settled = new Promise<void>((r) => { resolveSettled = r; });
    const { jobId } = enqueueBackgroundProductionJob('t', 'build a website', { executors: mkExecutors(() => { ran = true; }), interactiveMaxHoldMs: 10_000, onSettled: () => resolveSettled() });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(ran, false, 'a queued build does not touch its engine while the operator is mid-turn');
    exitTurn();                                     // the turn finishes
    await settled;
    assert.equal(ran, true, 'it drains the instant the interactive lane goes idle');
    assert.equal(getSavedProductionJob('t', jobId).status, 'COMPLETE');
  }

  console.log('PASS comms→build bridge commit — enqueue returns immediately, runs in the background, yields to the interactive lane');
  console.log('\nALL PASS — confirmed builds queue off conversation without blocking it or thrashing the box');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
