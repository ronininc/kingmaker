import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { prewarmModel, runBackgroundStages, startupModelWarmEnabled, startupStagePlan } from '../lib/model-warm.mjs';

const gib = 2 ** 30;
const plan = (totalBytes, setting) => startupStagePlan({
  warmModels: startupModelWarmEnabled(totalBytes, setting),
  reflexModel: 'decision-fixture',
  brainModels: ['chat-fixture', 'chat-fixture'],
  chromeSync: false,
});

test('8 GiB and unknown memory never schedule a model load at startup', () => {
  for (const totalBytes of [undefined, NaN, Infinity, 0, 4 * gib, 8 * gib]) {
    for (const setting of [undefined, '0', '1']) {
      assert.deepEqual(plan(totalBytes, setting).map(s => s.id), ['rules-check', 'hands-warm']);
    }
  }
});

test('larger hardware preserves warm-up unless explicitly disabled', () => {
  assert.deepEqual(plan(16 * gib).map(s => s.id),
    ['rules-check', 'hands-warm', 'reflex-warm', 'brain-warm:chat-fixture']);
  assert.deepEqual(plan(16 * gib, '0').map(s => s.id), ['rules-check', 'hands-warm']);
  assert.deepEqual(startupStagePlan().map(s => s.id), ['rules-check', 'hands-warm', 'chrome-sync']);
});

test('executing the 8 GiB plan sends zero startup POSTs to a shared model service', async () => {
  const requests = [];
  const fetchImpl = async (url, init) => {
    requests.push({url, model: JSON.parse(init.body).model});
    return new Response('{}');
  };
  const run = async (totalBytes) => {
    const tasks = plan(totalBytes).filter(s => s.mode === 'background').map(s => ({
      id: s.id, run: () => prewarmModel({model: s.model, fetchImpl}),
    }));
    return runBackgroundStages(tasks).outcomes;
  };
  await run(8 * gib);
  assert.deepEqual(requests, []);
  await run(16 * gib);
  assert.deepEqual(requests.map(r => r.model), ['decision-fixture', 'chat-fixture']);
});

test('the shipped CLI reads real machine RAM, not installed model availability, to decide', async () => {
  const cli = await readFile(new URL('../lib/cli.mjs', import.meta.url), 'utf8');
  assert.match(cli, /warmModels: startupModelWarmEnabled\(totalmem\(\), process\.env\.KINGMAKER_STARTUP_MODEL_WARM\)/);
  assert.match(cli, /runBackgroundStages\(stagePlan\.filter/);
});
