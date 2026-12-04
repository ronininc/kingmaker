import assert from 'node:assert/strict';
import { buildAppleSiliconCapacityPlan } from '../../server/src/runtime/apple-silicon-capacity.js';

const gib = 1024 ** 3;
const plan = buildAppleSiliconCapacityPlan({
  totalMemoryBytes: 8 * gib,
  performanceCores: 4,
  models: [
    { name: 'qwen3:0.6b', sizeBytes: 522_653_767 },
    { name: 'qwen2.5-coder:1.5b', sizeBytes: 986_046_856 },
    { name: 'qwen2.5-coder:14b-q4', sizeBytes: 9 * gib },
    { name: 'qwen2.5-coder:32b-q4', sizeBytes: 19 * gib },
  ],
});
assert.equal(plan.executionMode, 'SERIALIZED_HEAVY_ENGINES');
assert.equal(plan.llamaThreads, 4);
assert.equal(plan.mlockAllowed, false);
assert.equal(plan.selectedModel, 'qwen2.5-coder:1.5b');
assert.deepEqual(plan.heavyEngineMutex, ['LOCAL_MODEL', 'BLENDER', 'GODOT_IMPORT']);
assert.deepEqual(plan.rejectedModels.map((entry) => entry.name), ['qwen2.5-coder:14b-q4', 'qwen2.5-coder:32b-q4']);
console.log('APPLE_SILICON_CAPACITY PASS · M3 8GB selects the Apache-2.0 1.5B coder (largest commercial-safe model that fits) and serializes model/Blender/Godot heavy nodes');
