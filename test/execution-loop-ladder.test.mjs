// The execution loop through the task ladder (lib/execution-loop.mjs): the local method conduction is the first
// lane; a caller-supplied higher lane runs only when the local conduction fails the oracle (not completed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMethodConductor } from '../lib/method-conductor.mjs';
import { conductionOracle, createExecutionLoop } from '../lib/execution-loop.mjs';

async function fixture(t, steps, { reasoner = async () => 'Measured brief' } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'km-loop-ladder-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const spec = { id: 'proof', title: 'Proof media', domain: 'media', inputs: { prompt: 'Make a reel' }, steps };
  const readText = async (url) => String(url).endsWith('index.json')
    ? JSON.stringify({ schema: 'kingmaker.methods/1', methods: [{ id: 'proof', title: 'Proof', domain: 'media', file: 'proof.md', quality: { tier: 'draft', score: 1 } }] })
    : '```kingmaker-method\n' + JSON.stringify(spec) + '\n```';
  const conductor = createMethodConductor({ indexUrl: 'file:///fixture/index.json', readText, toolProvider: null });
  const loop = createExecutionLoop({
    conductor, ...(reasoner ? { reasoner } : {}), remote: false, sandboxPosture: false,
    reader: { readForSession: async () => ({ text: '', parts: [], stats: { partFilesRead: [] } }) },
    beforeWeights: async () => ({ model: 'fixture-model', genTokS: 10, loadS: 0 }),
  });
  return { root, loop };
}

const completedConduction = { status: 'completed', method: { id: 'solomon-method', version: '1.0', sha256: 'a'.repeat(64) }, trace: [], declared: [], outputs: { answer: 'from higher lane' } };

test('the execution oracle passes only a completed conduction', () => {
  assert.equal(conductionOracle({ result: { conduction: { status: 'completed' } } }).pass, true);
  assert.equal(conductionOracle({ result: { conduction: { status: 'incomplete' } } }).pass, false);
  assert.equal(conductionOracle({ result: {} }).pass, false);
  assert.equal(conductionOracle({ result: null }).pass, false);
});

test('a completed local conduction ends the ladder: a higher lane handler is never called', async (t) => {
  const { root, loop } = await fixture(t, [{ id: 'think', type: 'reason', into: 'answer' }]);
  let higher = 0;
  const r = await loop.run('proof media', {
    workDir: root, methodHint: 'proof', capacityOverride: 'sequential',
    laneHandlers: { solomon: async () => { higher++; return { conduction: completedConduction }; } },
  });
  assert.equal(higher, 0);
  assert.equal(r.conduction.status, 'completed');
  const ladder = r.trace.find((x) => x.phase === 'lane-ladder');
  assert.equal(ladder.result.lane, 'local-model');
  assert.deepEqual(ladder.result.attempts.map((a) => [a.lane, a.state]), [['local-model', 'pass']]);
});

test('an incomplete local conduction escalates to the higher lane, and without a handler the local result stands', async (t) => {
  const { root, loop } = await fixture(t, [{ id: 'think', type: 'reason', into: 'answer' }], { reasoner: null });
  const noHandler = await loop.run('proof media', { workDir: root, methodHint: 'proof', capacityOverride: 'sequential' });
  assert.equal(noHandler.conduction.status, 'incomplete', 'existing behavior is kept when no higher lane is wired');
  assert.equal(noHandler.trace.find((x) => x.phase === 'lane-ladder').result.lane, null);

  const escalated = await loop.run('proof media', {
    workDir: root, methodHint: 'proof', capacityOverride: 'sequential',
    laneHandlers: { solomon: async () => ({ conduction: completedConduction }) },
  });
  assert.equal(escalated.conduction, completedConduction);
  const ladder = escalated.trace.find((x) => x.phase === 'lane-ladder');
  assert.equal(ladder.status, 'escalated');
  assert.equal(ladder.result.lane, 'solomon');
  assert.deepEqual(ladder.result.attempts.map((a) => [a.lane, a.state]), [['local-model', 'fail'], ['solomon', 'pass']]);
});
