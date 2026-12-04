#!/usr/bin/env tsx
// MEMORY-PRESSURE GUARDRAIL — the reactive anti-swap watcher (8GB condensation plan).
// Invariants proved here (deterministically, with injected samples + handlers — no live host):
//   • REAL pressure (OS signal, low available RAM or measured paging) fires the reclaim path
//     AND heavy-job deferral;
//   • a healthy sample is a strict no-op (never reclaims, never defers) — no predictive totalmem sizing;
//   • the heavy-job deferral gate is bounded (awaitHeavyJobClearance returns immediately with no
//     deferral engaged, so existing heavy lanes are unaffected under no pressure);
//   • the reaction reuses INJECTABLE reclaim/defer seams so the wiring is verifiable.

import assert from 'node:assert/strict';
import {
  isUnderMemoryPressure,
  reactToMemorySample,
  defaultPressureHandlers,
  DEFAULT_THRESHOLDS,
  engageHeavyJobDeferral,
  heavyJobsDeferred,
  awaitHeavyJobClearance,
  __resetMemoryPressureGuardrail,
  createPressureEpisodeTracker,
  parseDarwinPressureLevel,
  parseDarwinSwapCounters,
  parseDarwinAvailableBytes,
  readMemorySample,
  stopMemoryPressureMonitor,
  pagingRate,
  type MemorySample,
  type PressureHandlers,
} from '../../server/src/runtime/memory-pressure-guardrail.ts';

let passed = 0;
function check(label: string, cond: boolean): void { assert.ok(cond, label); console.log(`PASS ${label}`); passed += 1; }

const GiB = 1024 * 1024 * 1024;
const MiB = 1024 * 1024;

const healthy: MemorySample = { freeBytes: 3 * GiB, totalBytes: 8 * GiB, swapUsedBytes: 0, swapTotalBytes: 2 * GiB };
const lowRam: MemorySample = { freeBytes: 200 * MiB, totalBytes: 8 * GiB, swapUsedBytes: 0, swapTotalBytes: 2 * GiB };
const retainedSwap: MemorySample = { freeBytes: 3 * GiB, totalBytes: 8 * GiB, swapUsedBytes: 700 * MiB, swapTotalBytes: 2 * GiB };
const swapping: MemorySample = { ...retainedSwap, swapActivityBytesPerSecond: 16 * MiB };

function spyHandlers(): { handlers: PressureHandlers; released: () => number; deferred: () => number } {
  let releases = 0;
  let defers = 0;
  return {
    handlers: {
      releaseResidency: async () => { releases += 1; },
      deferHeavyJobs: () => { defers += 1; },
    },
    released: () => releases,
    deferred: () => defers,
  };
}

async function main(): Promise<void> {
  __resetMemoryPressureGuardrail();

  // ── MPG-01: the pure decision. ────────────────────────────────────────────────────────────────
  check('MPG-01a a healthy sample is NOT under pressure', isUnderMemoryPressure(healthy, DEFAULT_THRESHOLDS) === false);
  check('MPG-01b low free RAM IS pressure', isUnderMemoryPressure(lowRam, DEFAULT_THRESHOLDS) === true);
  check('MPG-01c measured paging IS pressure', isUnderMemoryPressure(swapping, DEFAULT_THRESHOLDS) === true);
  check('MPG-01d retained swap alone is NOT pressure', !isUnderMemoryPressure(retainedSwap));
  check('MPG-01e normal OS pressure overrides low raw free memory', !isUnderMemoryPressure({ ...lowRam, pressureLevel: 'normal' }));
  check('MPG-01f warning/critical signal remains authoritative', ['warning', 'critical'].every(pressureLevel => isUnderMemoryPressure({ ...healthy, pressureLevel: pressureLevel as MemorySample['pressureLevel'] })));
  check('MPG-01g available cache memory prevents a false free-RAM alarm', !isUnderMemoryPressure({ ...lowRam, availableBytes: 2 * GiB }));
  check('MPG-01h unreadable OS pressure preserves low-memory fallback', isUnderMemoryPressure({ ...lowRam, pressureLevel: 'unknown' }));
  check('MPG-01i Darwin sysctl flags are not internal enum ordinals', parseDarwinPressureLevel('1\n') === 'normal' && parseDarwinPressureLevel('2') === 'warning' && parseDarwinPressureLevel('4') === 'critical' && parseDarwinPressureLevel('0') === 'unknown' && parseDarwinPressureLevel('') === 'unknown');
  check('MPG-01j vm_stat respects the reported page size', parseDarwinSwapCounters('page size of 16384 bytes\nSwapins: 3.\nSwapouts: 7.') === 163840 && parseDarwinSwapCounters('truncated') === null);
  check('MPG-01k paging uses counter delta/time, not lifetime counters', pagingRate({ bytes: 100 * GiB, time: 1000 }, { bytes: 100 * GiB + 2 * MiB, time: 3000 }) === MiB);
  check('MPG-01l first/reset/stale samples are unknown, never fabricated rates', pagingRate(null, { bytes: 100, time: 1 }) === null && pagingRate({ bytes: 200, time: 1 }, { bytes: 100, time: 2 }) === null && pagingRate({ bytes: 0, time: 1 }, { bytes: 100, time: 90000 }) === null);
  const episode = createPressureEpisodeTracker(3);
  assert.deepEqual(episode(true), { active: true, entered: true });
  assert.deepEqual(episode(true), { active: true, entered: false });
  assert.deepEqual(episode(false), { active: true, entered: false });
  assert.deepEqual(episode(true), { active: true, entered: false });
  episode(false); episode(false);
  assert.deepEqual(episode(false), { active: false, entered: false });
  assert.deepEqual(episode(true), { active: true, entered: true });
  check('MPG-01m hysteresis requires consecutive recovery and prevents repeat eviction', true);

  // ── MPG-02: THE CORE INVARIANT — a pressure sample fires reclaim + defer. ──────────────────────
  {
    const spy = spyHandlers();
    const r = await reactToMemorySample(lowRam, spy.handlers, DEFAULT_THRESHOLDS);
    check('MPG-02a low-RAM pressure fires the reclaim path', spy.released() === 1 && r.released === true);
    check('MPG-02b low-RAM pressure fires heavy-job deferral', spy.deferred() === 1 && r.deferred === true);
    check('MPG-02c reaction reports pressure=true', r.pressure === true);
  }
  {
    const spy = spyHandlers();
    const r = await reactToMemorySample(swapping, spy.handlers, DEFAULT_THRESHOLDS);
    check('MPG-02d active-swap pressure ALSO fires reclaim + defer', spy.released() === 1 && spy.deferred() === 1 && r.pressure === true);
  }

  // ── MPG-03: a healthy sample is a strict no-op. ────────────────────────────────────────────────
  {
    const spy = spyHandlers();
    const r = await reactToMemorySample(healthy, spy.handlers, DEFAULT_THRESHOLDS);
    check('MPG-03 a healthy sample reclaims nothing and defers nothing',
      spy.released() === 0 && spy.deferred() === 0 && r.pressure === false && r.released === false && r.deferred === false);
  }

  // ── MPG-04: the bounded deferral gate. ─────────────────────────────────────────────────────────
  __resetMemoryPressureGuardrail();
  check('MPG-04a no deferral engaged → heavy jobs are NOT deferred', heavyJobsDeferred() === false);
  {
    const t0 = Date.now();
    const clearance = await awaitHeavyJobClearance();
    check('MPG-04b with no pressure, clearance is immediate (existing lanes unaffected)',
      clearance.cleared === true && Date.now() - t0 < 200);
  }
  engageHeavyJobDeferral(300);
  check('MPG-04c engaging the gate defers heavy jobs', heavyJobsDeferred() === true);
  {
    const t0 = Date.now();
    const clearance = await awaitHeavyJobClearance(5000, 50);
    const elapsed = Date.now() - t0;
    check('MPG-04d awaitHeavyJobClearance waits for the window, then clears',
      clearance.cleared === true && heavyJobsDeferred() === false && elapsed >= 250 && elapsed < 3000);
  }
  {
    // The wait is BOUNDED — it can never block a lane indefinitely even while deferral stays engaged.
    engageHeavyJobDeferral(60_000);
    const t0 = Date.now();
    const clearance = await awaitHeavyJobClearance(400, 50);
    check('MPG-04e the clearance wait is bounded by maxWaitMs (never a deadlock)',
      Date.now() - t0 < 1500 && clearance.cleared === false);
  }

  // ── MPG-05: COLD-START RE-WARM (item a). ───────────────────────────────────────────────────────
  // After a pressure eviction unloads EVERY resident model (the pinned fast qwen3:0.6b tier
  // included), the reaction must SCHEDULE a background re-warm of that tier — so it does not
  // cold-load on the NEXT turn's critical path — and it must schedule it AFTER the release, so it
  // re-warms what eviction just freed.
  __resetMemoryPressureGuardrail();
  {
    const order: string[] = [];
    let reWarms = 0;
    const handlers: PressureHandlers = {
      releaseResidency: async () => { order.push('release'); },
      deferHeavyJobs: () => { order.push('defer'); },
      reWarmFastTier: () => { order.push('rewarm'); reWarms += 1; },
    };
    const r = await reactToMemorySample(lowRam, handlers, DEFAULT_THRESHOLDS);
    check('MPG-05a pressure schedules a background re-warm of the pinned fast tier',
      reWarms === 1 && r.reWarmed === true);
    check('MPG-05b the re-warm is scheduled AFTER the residency release (re-warms what eviction freed)',
      order.indexOf('rewarm') > order.indexOf('release') && order.indexOf('release') >= 0);
  }
  {
    // A healthy sample must NOT re-warm — the re-warm rides ONLY on a real pressure eviction.
    let reWarms = 0;
    const handlers: PressureHandlers = {
      releaseResidency: async () => {},
      deferHeavyJobs: () => {},
      reWarmFastTier: () => { reWarms += 1; },
    };
    const r = await reactToMemorySample(healthy, handlers, DEFAULT_THRESHOLDS);
    check('MPG-05c a healthy sample never re-warms (no eviction happened)',
      reWarms === 0 && r.reWarmed === false);
  }
  check('MPG-05d the DEFAULT handler set wires a fast-tier re-warm (runtime path, not just a seam)',
    typeof defaultPressureHandlers().reWarmFastTier === 'function');

  // ── MPG-06: page-cache-aware available memory on macOS, from the vm_stat output already read. ──────
  {
    const vm = 'Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free:      4000.\nPages active:   120000.\nPages inactive:  60000.\nPages speculative: 2000.\nSwapins: 5.\nSwapouts: 7.\n';
    check('MPG-06a macOS available = (free + inactive) × page size', parseDarwinAvailableBytes(vm) === (4000 + 60000) * 16384);
    check('MPG-06b missing counters yield null, never a guessed zero', parseDarwinAvailableBytes('Pages free: 4000.') === null);
    const withAvailable: MemorySample = { ...lowRam, availableBytes: 3 * GiB, pressureLevel: 'unknown' };
    check('MPG-06c with no OS pressure level, a healthy available figure outweighs a tiny free list', !isUnderMemoryPressure(withAvailable));
    check('MPG-06d a known OS level still wins over the available figure', isUnderMemoryPressure({ ...withAvailable, pressureLevel: 'warning' }));
  }

  // ── MPG-07: an observe-only read (the 8 GB floor-model guard) never turns a few-ms window into a rate. ─
  if (process.platform === 'linux') {
    stopMemoryPressureMonitor(); // clears the paging baseline
    const noBaseline = await readMemorySample({ observeOnly: true });
    check('MPG-07a observe-only with no baseline yields no paging rate', noBaseline.swapActivityBytesPerSecond === null);
    const base = await readMemorySample();
    const quick = await readMemorySample({ observeOnly: true });
    check('MPG-07b observe-only right after a baseline yields no rate (window < 1 s is noise, not evidence)', quick.swapActivityBytesPerSecond === null);
    if (base.swapActivityBytesPerSecond === null) {
      await new Promise((r) => setTimeout(r, 1100));
      const later = await readMemorySample({ observeOnly: true });
      const laterAgain = await readMemorySample({ observeOnly: true });
      // /proc/vmstat paging counters exist on this host only when both reads produced a number.
      if (typeof later.swapActivityBytesPerSecond === 'number') {
        check('MPG-07c observe-only reads do not move the baseline: a second read still measures the same ≥1 s window',
          typeof laterAgain.swapActivityBytesPerSecond === 'number');
      } else {
        console.log('SKIP MPG-07c this host exposes no paging counters');
      }
    }
    stopMemoryPressureMonitor();
  } else {
    console.log('SKIP MPG-07 observe-only paging window: needs /proc/vmstat (linux)');
  }

  __resetMemoryPressureGuardrail();
  console.log(`\nmemory-pressure-guardrail ${passed}/${passed}`);
}

main().catch((err) => { console.error(err); process.exit(1); });
