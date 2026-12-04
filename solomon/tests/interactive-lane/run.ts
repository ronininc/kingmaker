import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Proves the interactive-lane priority signal that lets background heavy work YIELD to the
// voice/MCP control plane on the 8GB box: quiet resolves immediately when idle, a busy
// waiter releases the moment the lane goes idle, a starvation bound (maxHoldMs) lets a
// parked build run during a long busy stretch, nesting is reference-counted, and an aborted
// wait resolves cleanly. Deterministic — the max-hold path uses an injected scheduler.
async function main() {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
  const lane: any = await import(join(root, 'server/src/runtime/interactive-lane.ts'));
  const { enterInteractive, interactiveBusy, waitForInteractiveQuiet, __resetInteractiveLaneForTests } = lane;

  // A controllable fake scheduler for the max-hold path.
  const mkSched = () => {
    let t = 0; const timers: Array<{ at: number; fn: () => void; cancelled: boolean }> = [];
    return {
      now: () => t,
      setTimeout: (fn: () => void, ms: number) => { const e = { at: t + ms, fn, cancelled: false }; timers.push(e); return { cancel: () => { e.cancelled = true; } }; },
      advance: (ms: number) => { t += ms; for (const e of timers) if (!e.cancelled && e.at <= t) { e.cancelled = true; e.fn(); } },
    };
  };

  // 1) Idle → resolves immediately as 'idle'.
  __resetInteractiveLaneForTests();
  assert.deepEqual(await waitForInteractiveQuiet({ maxHoldMs: 1000 }), { waited: 0, reason: 'idle' });

  // 2) Busy → parks; releasing the interactive op resolves it as 'idle'.
  __resetInteractiveLaneForTests();
  const exit = enterInteractive();
  assert.equal(interactiveBusy(), true);
  let settled: any = null;
  const p = waitForInteractiveQuiet({ maxHoldMs: 10_000 }).then((r) => { settled = r; });
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(settled, null, 'stays parked while the lane is busy');
  exit();                              // operator's op finishes
  await p;
  assert.equal(settled.reason, 'idle', 'drains the instant the lane goes idle');

  // 3) Starvation bound: continuously busy → resolves 'max-hold' at the deadline.
  __resetInteractiveLaneForTests();
  const sched = mkSched();
  const hold = enterInteractive(); // never exits during this case
  let held: any = null;
  const hp = waitForInteractiveQuiet({ maxHoldMs: 45_000, scheduler: sched as any }).then((r) => { held = r; });
  sched.advance(44_999); await new Promise((r) => setTimeout(r, 0));
  assert.equal(held, null, 'still parked before the bound');
  sched.advance(1); await hp;
  assert.equal(held.reason, 'max-hold', 'a parked build runs at the starvation bound even while busy');
  assert.equal(held.waited, 45_000);
  hold();

  // 4) Nesting: two enters, one exit still busy; second exit releases the waiter.
  __resetInteractiveLaneForTests();
  const a = enterInteractive(); const b = enterInteractive();
  let nested: any = null;
  const np = waitForInteractiveQuiet({ maxHoldMs: 10_000 }).then((r) => { nested = r; });
  a(); await new Promise((r) => setTimeout(r, 10));
  assert.equal(nested, null, 'still busy after one of two exits');
  b(); await np;
  assert.equal(nested.reason, 'idle');

  // 5) Aborted wait resolves cleanly as 'aborted'.
  __resetInteractiveLaneForTests();
  const on = enterInteractive();
  const ac = new AbortController();
  const ap = waitForInteractiveQuiet({ maxHoldMs: 10_000, signal: ac.signal });
  ac.abort();
  assert.equal((await ap).reason, 'aborted');
  on();

  // 6) maxHoldMs<=0 while busy → proceed immediately (opt-out of yielding).
  __resetInteractiveLaneForTests();
  const busy = enterInteractive();
  assert.equal((await waitForInteractiveQuiet({ maxHoldMs: 0 })).reason, 'max-hold');
  busy();

  console.log('PASS interactive-lane — idle/park/idle, starvation bound, nesting, abort, no-yield opt-out');
  console.log('\nALL PASS — background heavy work can yield to the voice/MCP control plane deterministically');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
