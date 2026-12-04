import assert from 'node:assert/strict';

// Heavy-slot RE-ENTRANCY: the fix for the silent exit-0 deadlock. The canonical media round-trip holds the
// single heavy slot (outer) and then its Blender/Godot leaves re-acquire the SAME slot (inner). A
// non-reentrant slot queued the inner acquire behind its own outer holder → self-deadlock, and because the
// waiter is a handle-less Promise the event loop drained and Node exited 0 silently. The fix: a nested
// acquire on the same async path passes through re-entrantly; genuinely concurrent jobs still serialize.
//
// Every scenario is wrapped in a hard timeout so a REGRESSION (the deadlock returning) FAILS the test
// instead of hanging or silently exiting 0 — the timer keeps the loop alive precisely so the deadlock
// cannot masquerade as a clean exit.

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`TIMED OUT (${label}) after ${ms}ms — heavy-slot deadlock regressed`)), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

// freeMb=100 with a 2200MB estimate is comfortably Tier-2 (needs the slot); freeMb huge is Tier-1.
const TIER2 = { estimatedRamMb: 2200, freeMb: 100 } as const;

async function main() {
  const m = await import('../../server/src/runtime/heavy-slot-manager.js');
  const { runRenderJobUnderHeavySlot, acquireHeavySlot, heavySlotState, __resetHeavySlotManager, isTier2HeavyJob } = m;

  assert.equal(isTier2HeavyJob(TIER2.estimatedRamMb, TIER2.freeMb), true, 'sanity: the test inputs are genuinely Tier-2');

  // ── 1: THE BUG — a Tier-2 render whose job nests ANOTHER Tier-2 render must NOT deadlock ──────────
  __resetHeavySlotManager();
  let innerRan = false;
  const outer = await withTimeout(runRenderJobUnderHeavySlot({
    kind: 'render', ...TIER2, owner: 'conductor',
    job: async () => {
      // We hold the slot here — this is the canonical-media round-trip. A leaf (Blender/Godot) re-acquiring
      // the SAME slot must pass through, never queue behind us.
      const inner = await runRenderJobUnderHeavySlot({
        kind: 'render', ...TIER2, owner: 'blender-leaf',
        job: async () => { innerRan = true; return 'leaf-done'; },
      });
      return inner.result;
    },
  }), 5000, 'nested Tier-2 render (the deadlock scenario)');
  assert.equal(innerRan, true, 'the nested leaf render ran — no deadlock');
  assert.equal(outer.result, 'leaf-done');
  assert.ok(heavySlotState().reentrantPassThroughs >= 1, 'the nested acquire was recorded as a re-entrant pass-through');

  // ── 2: a DIRECT nested acquireHeavySlot within a held render also passes through ──────────────────
  __resetHeavySlotManager();
  let directRan = false;
  await withTimeout(runRenderJobUnderHeavySlot({
    kind: 'render', ...TIER2, owner: 'conductor2',
    job: async () => {
      const rel = await acquireHeavySlot('render', { owner: 'nested-direct' }); // must not deadlock
      directRan = true;
      rel();
    },
  }), 5000, 'nested direct acquireHeavySlot');
  assert.equal(directRan, true, 'a direct nested acquire passed through');

  // ── 3: genuinely CONCURRENT (non-nested) jobs still serialize — re-entrancy did NOT break the lock ─
  __resetHeavySlotManager();
  const order: string[] = [];
  const A = runRenderJobUnderHeavySlot({ kind: 'render', ...TIER2, owner: 'A',
    job: async () => { order.push('A:start'); await delay(40); order.push('A:end'); return 'A'; } });
  const B = runRenderJobUnderHeavySlot({ kind: 'render', ...TIER2, owner: 'B',
    job: async () => { order.push('B:start'); await delay(5); order.push('B:end'); return 'B'; } });
  await withTimeout(Promise.all([A, B]), 5000, 'two concurrent renders');
  assert.deepEqual(order, ['A:start', 'A:end', 'B:start', 'B:end'], 'concurrent jobs still serialize through the one slot (B waits for A)');
  assert.equal(heavySlotState().reentrantPassThroughs, 0, 'concurrent (non-nested) jobs are NOT re-entrant pass-throughs');

  // ── 4: a Tier-1 (light) outer holds nothing — a nested Tier-2 does a REAL acquire, not a pass-through ─
  __resetHeavySlotManager();
  let t1Inner = false;
  await withTimeout(runRenderJobUnderHeavySlot({
    kind: 'render', estimatedRamMb: 10, freeMb: 1_000_000, owner: 'light-outer', // Tier-1: never touches the slot
    job: async () => {
      const inner = await runRenderJobUnderHeavySlot({ kind: 'render', ...TIER2, job: async () => { t1Inner = true; return 'ok'; } });
      return inner.result;
    },
  }), 5000, 'Tier-1 outer, Tier-2 inner');
  assert.equal(t1Inner, true);
  assert.equal(heavySlotState().reentrantPassThroughs, 0, 'no pass-through when the outer never held the slot');

  console.log('heavy-slot-reentrancy: nested Tier-2 render no longer deadlocks, direct nested acquire passes through, concurrent jobs still serialize, Tier-1 outer nests a REAL acquire — all passed');
}

main().catch((error) => { console.error(error); process.exit(1); });
