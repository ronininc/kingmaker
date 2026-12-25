// The small decision model's router (lib/decision-router.mjs): what it refuses. How sure it has to be, and what happens when it
// does not answer, is in tests/reflex-layer.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { DECISION_MODEL_REGISTRY, DecisionRouter } from '../lib/decision-router.mjs';

let sent = 0;
const router = (more = {}) => new DecisionRouter({ baseUrl: 'http://127.0.0.1:1', model: DecisionRouter.pickDecisionModel().name, fetchImpl: async () => { sent += 1; throw new Error('nothing listens here'); }, ...more });

test('only a model on the licensed list decides, and a licence that forbids business use never gets on it', () => {
  assert.throws(() => router({ model: 'not-on-the-list' }), /not in the licensed registry/);
  const entry = { name: 'new-on-the-list', downloadSize: '900GB' }, before = [...DECISION_MODEL_REGISTRY];
  try {
    assert.throws(() => DecisionRouter.registerModel({ ...entry, license: 'cc-by-nc-4.0' }), /not permissive/);
    assert.throws(() => router({ model: entry.name }), /not in the licensed registry/);
    DecisionRouter.registerModel({ ...entry, license: 'mit' });
    assert.equal(router({ model: entry.name }).config.model, entry.name);
    assert.throws(() => DecisionRouter.registerModel({ ...entry, license: 'mit' }), /already registered/);
  } finally { DECISION_MODEL_REGISTRY.splice(0, Infinity, ...before); }
});

test('limits that contradict each other, or more questions than one call takes, stop before anything is sent', async () => {
  assert.throws(() => router({ calibration: { escalateThreshold: 0.9, autoProceedThreshold: 0.9 } }), /escalateThreshold must be below/);
  assert.throws(() => router({ calibration: { maxQuestionsPerCall: 65 } }), /caps at 64/);
  const ask = (n) => router().decide({ state: 's', questions: Object.fromEntries(Array.from({ length: n }, (_, i) => [`q${i}`, { type: 'noul', instructions: 'x', condition: 'y' }])) });
  await assert.rejects(ask(65), /65 questions exceeds/);
  assert.deepEqual(await ask(0), []);
  assert.equal(sent, 0);
  assert.equal((await ask(64)).length, 64); assert.equal(sent, 1);
});
