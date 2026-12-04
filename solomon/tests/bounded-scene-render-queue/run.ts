#!/usr/bin/env tsx
/**
 * BOUNDED SCENE-RENDER QUEUE (Codex 3827306715)
 *
 * createBoundedConcurrency (governed-conversation-service) fronts heavy fire-and-forget scene renders
 * launched from the guest-reachable /api/conversation/turn route. It capped only the number RUNNING and
 * appended every excess task to an UNBOUNDED in-memory queue — so a caller repeatedly submitting "render
 * a scene" could enqueue thousands of minute-long GPU jobs, each retaining its closure and keeping the
 * renderer busy for hours after the requests returned. The fix bounds the PENDING queue too: when both
 * the running slots and the queue are full, run() REFUSES (ConcurrencyBusyError) and atCapacity reports
 * it up front so the turn returns a busy/retry response instead of accepting unlimited work.
 *
 *   BQ-01  within the bound, tasks run/queue as before (nothing regressed)
 *   BQ-02  at capacity (all slots + full queue), run() rejects with ConcurrencyBusyError and does NOT enqueue
 *   BQ-03  a refused task never grows the queue (the retained-closure leak is closed)
 *   BQ-04  freeing a slot drains the queue and re-opens capacity (nothing accepted was dropped)
 *
 * GATE SENSITIVITY: remove the isAtCapacity guard in run() (always push) and BQ-02/BQ-03 flip — the 4th
 * task is accepted and the queue grows without bound.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/bounded-scene-render-queue/run.ts
 */
import assert from 'node:assert/strict';
import { createBoundedConcurrency, ConcurrencyBusyError } from '../../server/src/runtime/governed-conversation-service.js';

const tick = () => new Promise<void>((r) => setImmediate(r));

async function main(): Promise<void> {
  let passed = 0;
  const check = (label: string, cond: boolean): void => { assert.ok(cond, `FAIL ${label}`); console.log(`PASS ${label}`); passed += 1; };

  // max 1 RUNNING, up to 2 WAITING → 3 accepted total; the 4th is refused.
  const limiter = createBoundedConcurrency(1, 2);
  const releases: Array<() => void> = [];
  const hang = () => new Promise<void>((resolve) => { releases.push(resolve); });

  const p1 = limiter.run(hang); // starts immediately → active 1
  const p2 = limiter.run(hang); // queued (waiting 1)
  const p3 = limiter.run(hang); // queued (waiting 2) → now at capacity
  await tick();
  check('BQ-01 within the bound: 1 active, 2 queued', limiter.active === 1 && limiter.queued === 2);
  check('BQ-01b atCapacity is reported once slots + queue are full', limiter.atCapacity === true);

  // BQ-02: the 4th run is REFUSED with ConcurrencyBusyError — and it refuses FAST (synchronously),
  // not by silently enqueueing. Raced against a timeout so the pre-fix behaviour (task 4 enqueued and
  // never settling because it waits behind the hanging active task) fails cleanly instead of hanging.
  let busyErr: unknown = null;
  const settledInTime = await Promise.race([
    limiter.run(hang).then(() => 'accepted', (e) => { busyErr = e; return 'rejected'; }),
    new Promise<string>((r) => setTimeout(() => r('pending'), 200)),
  ]);
  check('BQ-02 a run beyond capacity rejects (fast) with ConcurrencyBusyError',
    settledInTime === 'rejected' && busyErr instanceof ConcurrencyBusyError && (busyErr as ConcurrencyBusyError).code === 'CONCURRENCY_LIMIT_BUSY');

  // BQ-03: the refused task did NOT enqueue (no retained-closure growth).
  check('BQ-03 a refused task never grows the queue', limiter.queued === 2);

  // BQ-04: freeing the running slot drains the queue and re-opens capacity.
  releases.shift()!();      // resolve p1's task
  await p1;
  await tick();             // let finally→pump start the next queued task
  check('BQ-04 freeing a slot drains the queue', limiter.queued === 1 && limiter.active === 1);
  check('BQ-04b capacity re-opens after draining', limiter.atCapacity === false);
  // A fresh render is accepted again now that there is queue room.
  const p6 = limiter.run(hang).catch(() => {});
  await tick();
  check('BQ-04c a new render is accepted after room frees up', limiter.queued === 2);

  // Drain everything so no unsettled promise keeps the process alive.
  releases.forEach((r) => r());
  await Promise.allSettled([p2, p3, p6]);

  console.log(`\nBOUNDED_SCENE_RENDER_QUEUE PASS (${passed}/6)`);
  if (passed !== 6) process.exit(1);
  process.exit(0);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
