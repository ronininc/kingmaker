import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const runtimeRoot = mkdtempSync(join(tmpdir(), 'solomon-live-control-'));
process.env.SOLOMON_RUNTIME_ROOT = runtimeRoot;
process.env.SOLOMON_DATA_DIR = join(runtimeRoot, 'data');

async function main(): Promise<void> {
  const runtime = await import('../../server/src/runtime/live-task-control.js');
  const created = runtime.createLiveTaskControl({
    tenantId:'tenant-a', taskId:'mission-1', lane:'titan',
    objective:'Create a cinematic product video with a clear call to action.',
  });
  const originalDigest = created.originalObjectiveDigest;
  const signal = runtime.armLiveTaskAbortSignal('tenant-a', 'mission-1');
  const revised = runtime.applyLiveDirection({
    tenantId:'tenant-a', taskId:'mission-1', expectedRevision:0,
    instruction:'Make the lighting warmer and keep the product centered.',
  });
  assert.equal(revised.state, 'REVISION_PENDING');
  assert.equal(signal.aborted, false, 'a revision waits for the next atomic checkpoint');
  assert.equal(revised.originalObjectiveDigest, originalDigest);
  assert.match(runtime.effectiveLiveTaskObjective(revised), /Revision 1: Make the lighting warmer/);
  assert.throws(() => runtime.applyLiveDirection({ tenantId:'tenant-a', taskId:'mission-1', expectedRevision:0, instruction:'stale edit' }), /STALE_REVISION/);

  const applied = runtime.markLiveTaskCheckpoint({ tenantId:'tenant-a', taskId:'mission-1', lane:'titan', stage:'shot 2', appliedRevision:1, state:'RUNNING' });
  assert.equal(applied.appliedRevision, 1);
  const paused = runtime.applyLiveDirection({ tenantId:'tenant-a', taskId:'mission-1', instruction:'pause here' });
  assert.equal(paused.state, 'PAUSED');
  assert.equal(signal.aborted, true, 'pause interrupts the active subprocess');
  const resumed = runtime.applyLiveDirection({ tenantId:'tenant-a', taskId:'mission-1', instruction:'continue from here' });
  assert.equal(resumed.state, 'RUNNING');
  const stopped = runtime.applyLiveDirection({ tenantId:'tenant-a', taskId:'mission-1', instruction:'stop the build' });
  assert.equal(stopped.state, 'STOP_REQUESTED');
  assert.equal(stopped.updates.length, 4);
  assert.equal(new Set(stopped.updates.map((entry) => entry.digest)).size, 4);
  assert.equal(runtime.getLiveTaskControl('tenant-b', 'mission-1'), null, 'tenant storage is isolated');
  assert.throws(() => runtime.createLiveTaskControl({ tenantId:'tenant-a', taskId:'mission-1', objective:'Replace the goal.', lane:'codegen' }), /IMMUTABLE/);
  console.log('LIVE_TASK_CONTROL_PASS');
}

void main().finally(() => rmSync(runtimeRoot, { recursive:true, force:true }));
