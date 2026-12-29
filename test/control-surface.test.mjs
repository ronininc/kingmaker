import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CONTROL_SURFACES, controlSurfaceFor, stackOrderFor, verifyTwinRouting } from '../lib/twin-routing.mjs';

test('the designated control surface follows the entry surface (Solomon or Kingmaker)', () => {
  assert.deepEqual([...CONTROL_SURFACES], ['solomon', 'kingmaker']);
  assert.deepEqual(stackOrderFor('solomon'), ['solomon', 'kingmaker', 'hermes', 'openbot']);
  assert.deepEqual(stackOrderFor('kingmaker'), ['kingmaker', 'hermes', 'openbot']);
  assert.deepEqual(controlSurfaceFor('solomon'), { entry: 'solomon', designated: 'solomon', finisher: 'solomon-gradient', order: ['solomon', 'kingmaker', 'hermes', 'openbot'] });
  assert.deepEqual(controlSurfaceFor('kingmaker'), { entry: 'kingmaker', designated: 'kingmaker', finisher: 'kingmaker-finish', order: ['kingmaker', 'hermes', 'openbot'] });
  assert.throws(() => controlSurfaceFor('openbot'), /UNKNOWN_CONTROL_SURFACE/);
  assert.throws(() => stackOrderFor(''), /UNKNOWN_CONTROL_SURFACE/);
});

test('a trace is refused when the finisher does not match the entry surface', () => {
  const base = { events: [], tenant: 'tenant-1', orderId: 'order-1234', artifactSha: 'a'.repeat(64), authenticate: () => true, approveOpenBot: () => true };
  assert.throws(() => verifyTwinRouting({ ...base, entry: 'solomon', finisher: 'kingmaker-finish' }), /CONTROL_SURFACE_MISMATCH/);
  assert.throws(() => verifyTwinRouting({ ...base, entry: 'kingmaker', finisher: 'solomon-gradient' }), /CONTROL_SURFACE_MISMATCH/);
  assert.throws(() => verifyTwinRouting({ ...base, entry: 'hermes' }), /CONTROL_SURFACE_MISMATCH/);
  // Matching entry and finisher passes the surface check and reaches the trace walk (no events: next is issue-hermes).
  assert.equal(verifyTwinRouting({ ...base, entry: 'kingmaker', finisher: 'kingmaker-finish' }).next, 'issue-hermes');
  assert.equal(verifyTwinRouting({ ...base, entry: 'solomon', finisher: 'solomon-gradient' }).next, 'issue-hermes');
  // No entry given: old callers keep their behavior.
  assert.equal(verifyTwinRouting({ ...base, finisher: 'kingmaker-finish' }).next, 'issue-hermes');
});
