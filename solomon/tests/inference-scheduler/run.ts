#!/usr/bin/env tsx
// INFERENCE SCHEDULER — the priority admission queue in front of the single local Ollama instance.
// The invariant this proves: with the single instance already busy, a LIVE voice inference that
// arrives AFTER a background inference is already queued is still admitted FIRST when the slot frees
// — the voice-lag fix. Also: only one inference holds the instance at a time, FIFO holds within a
// lane, a failing inference never wedges the queue, and an idle instance runs immediately.

import assert from 'node:assert/strict';
import {
  runScheduledInference,
  acquireInferenceSlot,
  inferenceSchedulerState,
  __resetInferenceScheduler,
} from '../../server/src/runtime/inference-scheduler.ts';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, label); console.log(`PASS ${label}`); passed += 1; }
const tick = () => new Promise<void>((r) => setImmediate(r));

async function main(): Promise<void> {
  // ── SCHED-01: an idle instance runs immediately (no-op scheduler). ────────────────────────────
  __resetInferenceScheduler();
  let ran = false;
  await runScheduledInference('background', async () => { ran = true; });
  check('SCHED-01 idle instance runs an inference immediately', ran === true);
  check('SCHED-01b slot released after completion (nothing active/queued)',
    inferenceSchedulerState().active === 0 && inferenceSchedulerState().backgroundQueued === 0);

  // ── SCHED-02: THE CORE INVARIANT — a queued background call yields to a later-arriving live call.
  __resetInferenceScheduler();
  const order: string[] = [];

  // Occupy the single slot with a first (background) inference we hold open.
  let releaseBlocker!: () => void;
  const blockerDone = runScheduledInference('background', () =>
    new Promise<void>((resolve) => { releaseBlocker = () => { order.push('blocker'); resolve(); }; }));
  await tick(); // let the blocker acquire the only slot

  check('SCHED-02a the instance is busy with exactly one inference',
    inferenceSchedulerState().active === 1);

  // Now, WHILE the instance is busy: a background inference is queued FIRST...
  const bgDone = runScheduledInference('background', async () => { order.push('background'); });
  await tick();
  // ...then a live-voice inference arrives LATER.
  const liveDone = runScheduledInference('live', async () => { order.push('live'); });
  await tick();

  check('SCHED-02b both are waiting behind the busy instance',
    inferenceSchedulerState().liveQueued === 1 && inferenceSchedulerState().backgroundQueued === 1);

  // Free the instance. The later live call must be admitted before the earlier-queued background call.
  releaseBlocker();
  await Promise.all([blockerDone, bgDone, liveDone]);

  check('SCHED-02c the later live inference was admitted BEFORE the earlier-queued background one',
    order[0] === 'blocker' && order[1] === 'live' && order[2] === 'background');
  check('SCHED-02d queue fully drained afterwards',
    inferenceSchedulerState().active === 0 && inferenceSchedulerState().liveQueued === 0 && inferenceSchedulerState().backgroundQueued === 0);

  // ── SCHED-03: FIFO holds WITHIN a lane. ──────────────────────────────────────────────────────
  __resetInferenceScheduler();
  const laneOrder: string[] = [];
  let releaseHold!: () => void;
  const holdDone = acquireInferenceSlot('live').then((release) => {
    releaseHold = release; // hold the single slot
  });
  await holdDone;
  const a = runScheduledInference('live', async () => { laneOrder.push('a'); });
  const b = runScheduledInference('live', async () => { laneOrder.push('b'); });
  const c = runScheduledInference('live', async () => { laneOrder.push('c'); });
  await tick();
  releaseHold();
  await Promise.all([a, b, c]);
  check('SCHED-03 FIFO within the live lane (a,b,c)',
    laneOrder.join(',') === 'a,b,c');

  // ── SCHED-04: a THROWING inference releases its slot (never wedges the queue). ────────────────
  __resetInferenceScheduler();
  let sawError = false;
  try { await runScheduledInference('live', async () => { throw new Error('boom'); }); }
  catch { sawError = true; }
  let recovered = false;
  await runScheduledInference('live', async () => { recovered = true; });
  check('SCHED-04 a failed inference frees the slot; the next one still runs',
    sawError === true && recovered === true && inferenceSchedulerState().active === 0);

  // ── SCHED-05: only ONE inference holds the instance at a time. ────────────────────────────────
  __resetInferenceScheduler();
  let concurrent = 0;
  let maxConcurrent = 0;
  const body = async () => {
    concurrent += 1; maxConcurrent = Math.max(maxConcurrent, concurrent);
    await tick();
    concurrent -= 1;
  };
  await Promise.all([
    runScheduledInference('live', body),
    runScheduledInference('background', body),
    runScheduledInference('live', body),
  ]);
  check('SCHED-05 at most one inference runs concurrently', maxConcurrent === 1);

  console.log(`\ninference-scheduler ${passed}/${passed}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
