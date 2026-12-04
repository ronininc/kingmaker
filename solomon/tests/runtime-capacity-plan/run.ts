import assert from 'node:assert/strict';
import { totalmem, cpus } from 'node:os';
import {
  buildRuntimeCapacityPlan,
  modelCandidatesFromStatus,
  computeRuntimeCapacityPlan,
  summarizeCapacityPlan,
} from '../../server/src/runtime/runtime-capacity-plan.js';
import {
  setLocalGenerationThreads,
  getLocalGenerationThreads,
  hostElasticGenerationOptions,
} from '../../server/src/runtime/ollama-local-provider.js';

// Item 2 proof — the previously DEAD apple-silicon capacity planner is now consulted at
// live runtime startup, built from real host facts + live Ollama models, and its values
// (execution mode, residency ceiling, selected model) drive the runtime. No markers: we
// run the real wiring functions and assert the elastic behaviour on faked hardware.

const GIB = 1024 ** 3;
const MODELS = modelCandidatesFromStatus(
  ['qwen3:0.6b', 'qwen2.5:14b', 'llama3.1:70b'],
  { 'qwen3:0.6b': 0.5 * GIB, 'qwen2.5:14b': 9 * GIB, 'llama3.1:70b': 40 * GIB },
);

// ── Execution mode flips with host memory (SERIALIZED <-> BOUNDED_CONCURRENT @ 24GB) ──
const small = buildRuntimeCapacityPlan({ totalMemoryBytes: 8 * GIB, performanceCores: 4, models: MODELS });
const big = buildRuntimeCapacityPlan({ totalMemoryBytes: 64 * GIB, performanceCores: 20, models: MODELS });

assert.equal(small.executionMode, 'SERIALIZED_HEAVY_ENGINES', `8GB must serialize heavy engines, got ${small.executionMode}`);
assert.equal(big.executionMode, 'BOUNDED_CONCURRENT', `64GB must allow bounded concurrency, got ${big.executionMode}`);

// ── Residency ceiling scales with the host ────────────────────────────────────────────
assert.ok(big.maxResidentModelBytes > small.maxResidentModelBytes, 'residency ceiling must grow with host memory');

// ── Model sizing comes from the plan: largest model that fits the ceiling ────────────
assert.equal(small.selectedModel, 'qwen3:0.6b', `8GB plan must size down to the small model, got ${small.selectedModel}`);
assert.equal(big.selectedModel, 'llama3.1:70b', `64GB plan must size up to the largest fitting model, got ${big.selectedModel}`);

// ── llama threads follow the host's cores ─────────────────────────────────────────────
assert.equal(small.llamaThreads, 4, `threads must follow cores, got ${small.llamaThreads}`);
assert.equal(big.llamaThreads, 20, `threads must follow cores, got ${big.llamaThreads}`);

// ── The plan DRIVES a real runtime value: num_thread on local generation ─────────────
setLocalGenerationThreads(big.llamaThreads);
assert.equal(getLocalGenerationThreads(), 20, 'plan.llamaThreads must be pushed into the generation lane');
const opts = hostElasticGenerationOptions({ temperature: 0.2 });
assert.equal(opts.num_thread, 20, `num_thread must be present in generation options, got ${JSON.stringify(opts)}`);
assert.equal(opts.temperature, 0.2, 'caller options must be preserved');
// Unset restores Ollama's own heuristic (no num_thread forced).
setLocalGenerationThreads(undefined);
assert.equal(hostElasticGenerationOptions().num_thread, undefined, 'unset threads must not force num_thread');

// A genuinely tiny host is clamped to the 4GiB floor so the plan still builds (small path preserved).
const tiny = buildRuntimeCapacityPlan({ totalMemoryBytes: 1 * GIB, performanceCores: 1, models: MODELS });
assert.equal(tiny.executionMode, 'SERIALIZED_HEAVY_ENGINES', 'tiny host serializes');

// ── REAL runtime log: compute the plan from THIS host + live Ollama (absent here) ────
async function main() {
  const live = await computeRuntimeCapacityPlan();
  const summary = summarizeCapacityPlan(live);
  assert.equal(summary.totalMemoryGb, Number((Math.max(4 * GIB, totalmem()) / GIB).toFixed(1)), 'live plan reads real host memory');
  assert.ok(summary.llamaThreads >= 1 && summary.llamaThreads <= cpus().length, 'live plan reads real core count');

  console.log('RUNTIME_CAPACITY_PLAN PASS');
  console.log(`  8GB/4c  → mode=${small.executionMode} ceiling=${(small.maxResidentModelBytes / GIB).toFixed(2)}GB model=${small.selectedModel} threads=${small.llamaThreads}`);
  console.log(`  64GB/20c→ mode=${big.executionMode} ceiling=${(big.maxResidentModelBytes / GIB).toFixed(2)}GB model=${big.selectedModel} threads=${big.llamaThreads}`);
  console.log(`  LIVE host plan (real os.totalmem/os.cpus, Ollama ${live.selectedModel ? 'present' : 'absent'}): ${JSON.stringify(summary)}`);
}

main().catch((error) => { console.error(error); process.exit(1); });
