import assert from 'node:assert/strict';
import { buildAttackOrder } from '../../server/src/runtime/attack-order-engine.js';
import type { OperatingState } from '../../server/src/storage/operating-system.js';

const tasks = Array.from({ length: 150 }, (_, index) => ({
  taskId: `task-${index}`,
  projectId: 'project-1',
  objectiveId: null,
  title: `Task ${index}`,
  summary: 'Execute customer launch proof',
  expectedImpact: 'Customer launch',
  priority: 'HIGH' as const,
  status: 'ACTIVE' as const,
  requiresApproval: false,
}));

const state = {
  tenantId: 'tenant-attack-order-limit',
  projects: [],
  objectives: [],
  founderReviews: [],
  tasks,
} as unknown as OperatingState;

assert.equal(buildAttackOrder(state, -5).topItems.length, 1, 'negative limits clamp to one item');
assert.equal(buildAttackOrder(state, 2.9).topItems.length, 2, 'fractional limits truncate to an integer');
assert.equal(buildAttackOrder(state, Number.NaN).topItems.length, 12, 'NaN uses the documented default');
assert.equal(buildAttackOrder(state, Number.POSITIVE_INFINITY).topItems.length, 12, 'infinite limits use the default');
assert.equal(buildAttackOrder(state, 10_000).topItems.length, 100, 'large limits cannot bypass the maximum');
assert.deepEqual(
  buildAttackOrder(state, 3).topItems.map((item) => item.rank),
  [1, 2, 3],
  'normalized limits preserve contiguous ranks',
);

console.log('attack-order limit normalization: 6/6');
