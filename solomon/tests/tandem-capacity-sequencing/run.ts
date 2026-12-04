import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-tandem-cap-')), 'data');

// TANDEM PRODUCERS OBEY THE CAPACITY PLAN.
//
// Observed on the operator's 8 GB M3 (2026-09-22 screen recording): "use codegen and Titan
// to make me a standard website for a tech company" started a code-generation lane and a
// Blender render CONCURRENTLY. The voice pipeline starved first, then the box went to swap
// and froze hard enough that the operator killed the app to protect the hardware.
//
// The capacity planner had already decided this host runs heavy engines ONE AT A TIME
// (apple-silicon-capacity.ts: under 24 GiB → SERIALIZED_HEAVY_ENGINES; the startup log
// prints it every boot). The tandem runtime simply never read that decision — WAVE B
// fanned every producer out with Promise.all.
//
// These checks prove the decision AND the sequencing it produces, deterministically, with
// no engine, no model and no host dependency.

function check(id: string, ok: boolean, detail: string): boolean {
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`);
  return ok;
}

async function main(): Promise<void> {
  const { shouldSerializeProducers, runEnginesRespectingCapacity } =
    await import('../../server/src/runtime/engine-tandem-runtime.js');
  const { buildRuntimeCapacityPlan } = await import('../../server/src/runtime/runtime-capacity-plan.js');

  let pass = 0;
  const planned = 8;
  const GIB = 1024 ** 3;

  // ── The decision ────────────────────────────────────────────────────────────────
  // An unknown plan must be treated as the SMALL box. Under-parallelising costs a few
  // seconds; over-parallelising costs the machine, so the unknown case fails safe.
  if (check('TCS-01', shouldSerializeProducers(null) === true,
    'no capacity plan yet → serialize (fail safe toward the small box)')) pass++;

  const small = buildRuntimeCapacityPlan({ totalMemoryBytes: 8 * GIB, performanceCores: 8, models: [] });
  if (check('TCS-02', small.executionMode === 'SERIALIZED_HEAVY_ENGINES' && shouldSerializeProducers(small) === true,
    `the operator's own 8 GB host serializes producers (mode=${small.executionMode})`)) pass++;

  // The switch is driven by the plan, not hardcoded: a big box still gets concurrency.
  const big = buildRuntimeCapacityPlan({ totalMemoryBytes: 64 * GIB, performanceCores: 16, models: [] });
  if (check('TCS-03', big.executionMode === 'BOUNDED_CONCURRENT' && shouldSerializeProducers(big) === false,
    `a 64 GB host keeps concurrent producers (mode=${big.executionMode})`)) pass++;

  // ── The sequencing that decision produces ───────────────────────────────────────
  // Instrument `run` so it reports the real peak overlap rather than asserting on a flag.
  const makeRunner = () => {
    const state = { live: 0, peak: 0 };
    const run = async (item: number): Promise<string> => {
      state.live += 1;
      state.peak = Math.max(state.peak, state.live);
      await new Promise((r) => setTimeout(r, 12));
      state.live -= 1;
      return `engine-${item}`;
    };
    return { state, run };
  };

  const serial = makeRunner();
  const serialOut = await runEnginesRespectingCapacity([1, 2, 3], serial.run, true);
  if (check('TCS-04', serial.state.peak === 1,
    `serialized: never more than one producer in flight (peak=${serial.state.peak})`)) pass++;
  if (check('TCS-05', JSON.stringify(serialOut) === JSON.stringify(['engine-1', 'engine-2', 'engine-3']),
    'serialized: results still come back in route order')) pass++;

  const concurrent = makeRunner();
  const concurrentOut = await runEnginesRespectingCapacity([1, 2, 3], concurrent.run, false);
  if (check('TCS-06', concurrent.state.peak === 3,
    `concurrent: all three overlap when the plan allows it (peak=${concurrent.state.peak})`)) pass++;
  if (check('TCS-07', JSON.stringify(concurrentOut) === JSON.stringify(['engine-1', 'engine-2', 'engine-3']),
    'concurrent: same result order, so no caller can tell the two modes apart downstream')) pass++;

  // A failing engine must not strand the queue in serialized mode — the tandem's contract is
  // that one engine failing closed never takes the concert down.
  const afterThrow: string[] = [];
  const outcomes = await runEnginesRespectingCapacity(
    [1, 2, 3],
    async (item: number) => {
      if (item === 2) return 'FAILED';
      afterThrow.push(`ran-${item}`);
      return `engine-${item}`;
    },
    true,
  );
  if (check('TCS-08', outcomes.length === 3 && afterThrow.includes('ran-3'),
    'serialized: an engine that fails closed does not strand the ones queued behind it')) pass++;

  console.log(`\n=== TANDEM CAPACITY SEQUENCING: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
