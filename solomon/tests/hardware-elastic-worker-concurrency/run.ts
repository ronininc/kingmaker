import assert from 'node:assert/strict';
import { cpus, totalmem } from 'node:os';
import { deriveWorkerMaxConcurrentJobs } from '../../server/src/worker/worker-capacity.js';

// Item 4 proof — the worker's maxConcurrentJobs is derived from cpus()/RAM instead of
// the hardcoded default 1. A multi-core host with adequate RAM must resolve to > 1; an
// 8GB box stays at 1; SOLOMON_WORKER_MAX_JOBS overrides. Faked hardware, real function.

const GIB = 1024 ** 3;
const derive = (coreCount: number, gb: number, override?: string) =>
  deriveWorkerMaxConcurrentJobs({ cpuCores: coreCount, totalMemoryBytes: gb * GIB, override });

// Small box stays serialized (unchanged).
assert.equal(derive(4, 8), 1, `8GB/4core must stay at 1, got ${derive(4, 8)}`);
assert.equal(derive(1, 4), 1, `tiny host must stay at 1, got ${derive(1, 4)}`);

// Multi-core hosts with adequate RAM scale ABOVE 1 — the core requirement of item 4.
assert.equal(derive(8, 16), 2, `16GB/8core → 2, got ${derive(8, 16)}`);
assert.equal(derive(16, 32), 5, `32GB/16core → 5, got ${derive(16, 32)}`);
assert.equal(derive(32, 64), 10, `64GB/32core → 10, got ${derive(32, 64)}`);
assert.ok(derive(16, 32) > 1, 'a multi-core host must derive concurrency > 1');

// Cap so a huge box does not spawn unbounded heavy jobs.
assert.equal(derive(128, 512), 16, `huge box is capped at 16, got ${derive(128, 512)}`);

// Bound by the SCARCER of cores/RAM — lots of cores but little RAM stays low.
assert.equal(derive(64, 12), 2, `64 cores but only 12GB → RAM-bound 2, got ${derive(64, 12)}`);

// Explicit override always wins.
assert.equal(derive(4, 8, '7'), 7, 'SOLOMON_WORKER_MAX_JOBS override must win');
assert.equal(derive(64, 256, '1'), 1, 'override can also force serialization');

// REAL host derivation (this sandbox's actual cpus()/totalmem()).
const real = deriveWorkerMaxConcurrentJobs({ cpuCores: cpus().length, totalMemoryBytes: totalmem(), override: undefined });
assert.ok(Number.isInteger(real) && real >= 1, 'real host derivation must be a positive integer');

console.log('HARDWARE_ELASTIC_WORKER_CONCURRENCY PASS');
console.log(`  8GB/4c→${derive(4, 8)} | 16GB/8c→${derive(8, 16)} | 32GB/16c→${derive(16, 32)} | 64GB/32c→${derive(32, 64)} | 512GB/128c→${derive(128, 512)}`);
console.log(`  REAL host (${cpus().length} cores, ${(totalmem() / GIB).toFixed(1)}GiB) → maxConcurrentJobs=${real}`);
