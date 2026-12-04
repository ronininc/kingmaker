#!/usr/bin/env tsx
// ENDURANCE-SOAK — the acceptance gate for "8-hour heavy sessions without failing or degrading".
//
// The definition of a completed Solomon includes: it does not fail or lose performance under
// sustained heavy use. This drives the real engines-in-tandem hot path (route classification →
// full ensemble → 3-box dashboard composition, the work every request does) in a tight loop and
// certifies three things over the run: ZERO errors, no LATENCY DRIFT (the late window is not
// meaningfully slower than the early window), and no gross MEMORY LEAK (heap does not balloon).
//
// Default is a fast smoke that proves the harness + catches gross regressions in CI. To CERTIFY an
// 8-hour session, scale it: SOLOMON_SOAK_ITERS=<big> (or SOLOMON_SOAK_MS=28800000 for 8h wall-clock),
// ideally with `node --expose-gc` so the heap check is exact.

import { performance } from 'node:perf_hooks';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';
import { gatherRuntimeEngineContributions } from '../../server/src/runtime/runtime-engine-ensemble.js';
import { buildTurnDashboard } from '../../server/src/runtime/turn-dashboard.js';

const ITERS = Math.max(500, Number(process.env.SOLOMON_SOAK_ITERS || 4000));
const SOAK_MS = Number(process.env.SOLOMON_SOAK_MS || 0); // if set, run until this wall-clock budget instead
const WINDOW = Math.max(100, Math.floor(ITERS / 10));
const DRIFT_MAX = Number(process.env.SOLOMON_SOAK_DRIFT_MAX || 3);      // late median latency <= early * this
const HEAP_GROWTH_MAX_MB = Number(process.env.SOLOMON_SOAK_HEAP_MB || 96); // gross-leak cap over the whole run

const QUERIES = [
  'build a running NIC dashboard',
  'make me a poster for the grand opening',
  'investigate the latest on tariffs',
  'fabricate an enclosure for this board',
  'what is the deepest lake in the world',
  'sync my shopify inventory',
  'should i raise my prices',
  'build an api script for the ledger',
];

// One representative unit of work: everything the ensemble does on every real request.
function oneIteration(i: number): void {
  const q = QUERIES[i % QUERIES.length];
  const route = inferWorkflowRoute(q, 'UNKNOWN');
  const ensemble = gatherRuntimeEngineContributions(q);
  const dash = buildTurnDashboard(q, i % 3 === 0 ? { designSvg: { svg: '<svg><rect/></svg>' } } : {});
  if (!route || ensemble.contributions.length === 0 || dash.centerBoxes.length !== 3) {
    throw new Error(`degraded output at iteration ${i}`);
  }
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function main(): void {
  console.log('\n=== ENDURANCE-SOAK ===');
  const gc = (globalThis as { gc?: () => void }).gc;

  // Warmup so JIT compilation is not measured as "early" latency.
  for (let i = 0; i < WINDOW; i++) oneIteration(i);

  if (gc) gc();
  const earlyHeap = process.memoryUsage().heapUsed;
  const earlyLat: number[] = [];
  const lateLat: number[] = [];
  let errors = 0;
  let i = 0;
  const startedAt = performance.now();
  const budgetReached = () => (SOAK_MS > 0 ? performance.now() - startedAt >= SOAK_MS : i >= ITERS);
  // With a time budget we don't know the total up front, so keep a trailing buffer for the late window.
  const trailing: number[] = [];

  while (!budgetReached()) {
    const t = performance.now();
    try { oneIteration(i); } catch { errors += 1; }
    const dt = performance.now() - t;
    if (i < WINDOW) earlyLat.push(dt);
    trailing.push(dt);
    if (trailing.length > WINDOW) trailing.shift();
    i += 1;
  }
  lateLat.push(...trailing);
  if (gc) gc();
  const lateHeap = process.memoryUsage().heapUsed;

  const iters = i;
  const earlyMed = median(earlyLat);
  const lateMed = median(lateLat);
  const drift = earlyMed > 0 ? lateMed / earlyMed : 1;
  const heapGrowthMB = (lateHeap - earlyHeap) / 1e6;
  const elapsedS = (performance.now() - startedAt) / 1000;

  const errorsOk = errors === 0;
  const driftOk = drift <= DRIFT_MAX;
  const heapOk = heapGrowthMB <= HEAP_GROWTH_MAX_MB;

  console.log(`  iterations     : ${iters} over ${elapsedS.toFixed(1)}s${gc ? '' : ' (no --expose-gc; heap check is approximate)'}`);
  console.log(`  errors         : ${errors}  ${errorsOk ? 'OK' : 'FAIL'}`);
  console.log(`  latency drift  : early ${earlyMed.toFixed(4)}ms → late ${lateMed.toFixed(4)}ms = ${drift.toFixed(2)}x (max ${DRIFT_MAX}x)  ${driftOk ? 'OK' : 'FAIL'}`);
  console.log(`  heap growth    : ${heapGrowthMB.toFixed(1)}MB (max ${HEAP_GROWTH_MAX_MB}MB)  ${heapOk ? 'OK' : 'FAIL'}`);

  const pass = errorsOk && driftOk && heapOk;
  console.log(`\n=== ENDURANCE-SOAK: ${pass ? 'PASS' : 'FAIL'} (${iters} iters; scale with SOLOMON_SOAK_ITERS / SOLOMON_SOAK_MS to certify 8h) ===`);
  process.exit(pass ? 0 : 1);
}

main();
