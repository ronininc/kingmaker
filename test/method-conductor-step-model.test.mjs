// Per-step model selection: a reason step may name `model`; omitted keeps the conduction default.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createMethodConductor } from '../lib/method-conductor.mjs';
import { createExecutionLoop } from '../lib/execution-loop.mjs';

const JEV = 'zefancai/open-jev-2b:merged-abliterated';
const QWEN = 'qwen-reasoner:fixture';

async function libraryWith(steps, inputs = { prompt: 'triage then report', model: 'default-brain:1' }) {
  const dir = await mkdtemp(join(tmpdir(), 'km-step-model-'));
  const spec = { id: 'step-model', version: '1.0', title: 'Step model', domain: 'scan', inputs, steps };
  await writeFile(join(dir, 'step.method.md'), `# Step model\n\n\`\`\`kingmaker-method\n${JSON.stringify(spec, null, 2)}\n\`\`\`\n`);
  await writeFile(join(dir, 'index.json'), JSON.stringify({ schema: 'kingmaker.methods/1', methods: [{ id: 'step-model', title: 'Step model', domain: 'scan', file: 'step.method.md', quality: { tier: 'vetted', score: 1 } }] }));
  return pathToFileURL(join(dir, 'index.json'));
}

test('a reason step without model keeps inputs.model (single-model default)', async () => {
  const calls = [];
  const conductor = createMethodConductor({
    indexUrl: await libraryWith([{ n: 1, id: 'solve', type: 'reason', into: 'answer', preamble: 'Answer.', prompt: '{{inputs.prompt}}' }]),
    toolProvider: null,
  });
  const workDir = await mkdtemp(join(tmpdir(), 'km-step-model-work-'));
  const result = await conductor.conduct('step-model', {
    workDir,
    reasoner: async (call) => { calls.push(call); return 'ok'; },
  });
  assert.equal(result.status, 'completed');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, 'default-brain:1');
  assert.equal(calls[0].stepModel, null);
  assert.equal(result.trace[0].result.model, 'default-brain:1');
});

test('reason steps can hand off from Open Jev triage to the Qwen reasoning model', async () => {
  const calls = [];
  const conductor = createMethodConductor({
    indexUrl: await libraryWith([
      { n: 1, id: 'triage', type: 'reason', model: JEV, into: 'triage', preamble: 'Score and format the schema.', prompt: '{{inputs.prompt}}' },
      { n: 2, id: 'report', type: 'reason', model: QWEN, into: 'answer', preamble: 'Write the per-bug report.', prompt: '{{triage}}' },
    ]),
    toolProvider: null,
  });
  const workDir = await mkdtemp(join(tmpdir(), 'km-step-model-work-'));
  const result = await conductor.conduct('step-model', {
    workDir,
    reasoner: async (call) => { calls.push({ model: call.model, stepModel: call.stepModel, prompt: call.prompt }); return call.stepModel === JEV ? '{"score":1}' : 'bug report'; },
  });
  assert.equal(result.status, 'completed', result.reason);
  assert.deepEqual(calls.map((c) => c.model), [JEV, QWEN]);
  assert.deepEqual(calls.map((c) => c.stepModel), [JEV, QWEN]);
  assert.equal(result.outputs.answer, 'bug report');
  assert.equal(result.trace[0].result.stepModel, JEV);
  assert.equal(result.trace[1].result.stepModel, QWEN);
});

test('an invalid step model is refused', async () => {
  const conductor = createMethodConductor({
    indexUrl: await libraryWith([{ n: 1, id: 'solve', type: 'reason', model: 'bad model; rm', into: 'answer', prompt: 'x' }]),
    toolProvider: null,
  });
  const workDir = await mkdtemp(join(tmpdir(), 'km-step-model-bad-'));
  const result = await conductor.conduct('step-model', { workDir, reasoner: async () => 'nope' });
  assert.equal(result.status, 'failed');
  assert.match(result.reason, /invalid model override/);
});

test('execution loop keeps a step model override and otherwise uses the weights pick', async () => {
  const seen = [];
  const indexUrl = await libraryWith([
    { n: 1, id: 'triage', type: 'reason', model: JEV, into: 'triage', preamble: 'Triage.', prompt: '{{inputs.prompt}}' },
    { n: 2, id: 'report', type: 'reason', into: 'answer', preamble: 'Report.', prompt: '{{triage}}' },
  ]);
  const conductor = createMethodConductor({ indexUrl, toolProvider: null });
  const loop = createExecutionLoop({
    conductor,
    remote: false,
    sandboxPosture: false,
    reader: { readForSession: async () => ({ text: '', parts: [], stats: { partFilesRead: [] } }) },
    beforeWeights: async () => ({ model: QWEN, genTokS: 10, loadS: 0 }),
    reasoner: async ({ model, stepModel }) => { seen.push({ model, stepModel: stepModel ?? null }); return stepModel === JEV ? 'triaged' : 'reported'; },
  });
  const workDir = await mkdtemp(join(tmpdir(), 'km-step-model-loop-'));
  const run = await loop.run('step-model scan', { workDir, methodHint: 'step-model', capacityOverride: 'sequential' });
  assert.equal(run.refused, false, JSON.stringify({ reason: run.reason, coverage: run.coverage }));
  assert.equal(run.conduction.status, 'completed', run.conduction.reason);
  assert.deepEqual(seen, [{ model: JEV, stepModel: JEV }, { model: QWEN, stepModel: null }]);
});
