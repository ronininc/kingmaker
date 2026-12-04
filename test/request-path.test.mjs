// Request path (lib/request-path.mjs) — FIXTURE-GRADE suite: the socket is the real
// lib/brain-socket.mjs code over a synthetic library with a fake Ollama transport, and the
// hunter is an instrumented seam (its pull internals are proven separately against the
// real repo by scripts/streaming-puller-proof.mjs; here what is proven is the GATE: the
// seam fires on DIFFERENT and never on SAME). What is proven on the real routing code:
// identity is consulted before any hunt/dispatch, a fingerprint repeat is served warm
// from the corpus with zero hunts and zero dispatches, a rephrasing re-executes the
// filed method locally with no hunt, a new task takes the fresh path (hunt → dispatch →
// corpus write-back), failures are never filed, and the tools are registered + runnable.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrainSocket } from '../lib/brain-socket.mjs';
import { createTaskCorpus } from '../lib/task-identity.mjs';
import { createRequestPath, requestPathTools, runRequestPathTool } from '../lib/request-path.mjs';
import { pickPrompt, fitsSchema } from '../lib/tool-call.mjs';

const SHA = 'b'.repeat(64);
const LIB = {
  schema: 'kingmaker.brain-library/1',
  classes: [{ class: 24, roles: { router: 'lib-router:1b', writer: 'lib-writer:8b', coder: 'lib-writer:8b', vision: 'lib-vision:4b', reasoning: 'lib-writer:8b' } }],
  models: [
    { tag: 'lib-router:1b', status: 'pick', kind: 'abliterated', license: 'apache-2.0', weights: { release: 'model-lib-router-1b', sha256: SHA } },
    { tag: 'lib-writer:8b', status: 'pick', kind: 'abliterated', license: 'apache-2.0', weights: null },
    { tag: 'lib-vision:4b', status: 'pick', kind: 'stock', license: 'mit', weights: null },
  ],
  bigOptions: [],
};

const TASK = { text: 'Write a one-paragraph summary of why local-first routing keeps owner data on the machine', role: 'writer' };
const REPHRASE = { text: 'Write a one paragraph summary of why local first routing keeps the owner data on their machine', role: 'writer' };
const NEW_TASK = { text: 'Write a haiku about desert rain falling over Phoenix at night', role: 'writer' };

/** A wired path with counting seams: how many hunts fired, how many socket dispatches ran. */
function wiredPath({ answer = 'a drawn answer' } = {}) {
  const counts = { hunts: 0, dispatches: 0 };
  const ollamaFetch = async () => {
    counts.dispatches += 1;
    return { ok: true, status: 200, text: async () => JSON.stringify({ message: { content: answer }, prompt_eval_count: 7, eval_count: 3 }), json: async () => ({ message: { content: answer }, prompt_eval_count: 7, eval_count: 3 }) };
  };
  const socket = createBrainSocket({ library: LIB, rackOptions: { env: {}, meter: () => {} }, installed: ['lib-writer:8b'], fetchImpl: ollamaFetch });
  const hunt = async (task, identity) => { counts.hunts += 1; return { preparedFor: identity.fingerprint, portions: 2 }; };
  const path = createRequestPath({ socket, corpus: createTaskCorpus({ file: ':memory:' }), hunt });
  return { path, counts };
}

test('a new task takes the fresh path: hunt fires, socket dispatches, outcome is filed', async () => {
  const { path, counts } = wiredPath();
  const r = await path.run(TASK);
  assert.equal(r.ok, true);
  assert.equal(r.servedFrom, 'dispatch');
  assert.equal(r.identity.verdict, 'DIFFERENT');
  assert.equal(r.huntFired, true);
  assert.deepEqual(counts, { hunts: 1, dispatches: 1 });
  assert.equal(r.result.text, 'a drawn answer');
  assert.equal(r.filedAs, r.identity.fingerprint);
  assert.equal(path.corpus.size(), 1);
});

test('a repeat task is served warm from the corpus: no hunt, no dispatch', async () => {
  const { path, counts } = wiredPath();
  await path.run(TASK);
  const warm = await path.run(TASK);
  assert.equal(warm.ok, true);
  assert.equal(warm.servedFrom, 'corpus');
  assert.equal(warm.identity.verdict, 'SAME');
  assert.equal(warm.identity.via, 'fingerprint');
  assert.equal(warm.huntFired, false);
  assert.equal(warm.result.text, 'a drawn answer');
  assert.deepEqual(counts, { hunts: 1, dispatches: 1 }); // unchanged by the warm serve
  assert.equal(path.corpus.lookup(TASK).entry.hits, 1);
});

test('a rephrasing re-executes the filed method locally — fresh answer, still no hunt', async () => {
  const { path, counts } = wiredPath({ answer: 'first answer' });
  const first = await path.run(TASK);
  assert.equal(first.result.text, 'first answer');
  const again = await path.run(REPHRASE);
  assert.equal(again.ok, true);
  assert.equal(again.servedFrom, 'corpus-method');
  assert.equal(again.identity.verdict, 'SAME');
  assert.equal(again.identity.via, 'similarity');
  assert.ok(again.identity.score >= 0.9 && again.identity.score < 1);
  assert.equal(again.via, 'lib:lib-writer:8b'); // pinned to the filed method's brain
  assert.equal(again.huntFired, false);
  assert.deepEqual(counts, { hunts: 1, dispatches: 2 }); // one fresh execution, zero new hunts
});

test('a genuinely new task after a filed one hunts again — identity discriminates', async () => {
  const { path, counts } = wiredPath();
  await path.run(TASK);
  const fresh = await path.run(NEW_TASK);
  assert.equal(fresh.identity.verdict, 'DIFFERENT');
  assert.equal(fresh.servedFrom, 'dispatch');
  assert.deepEqual(counts, { hunts: 2, dispatches: 2 });
  assert.equal(path.corpus.size(), 2);
});

test('a failed dispatch is never filed into the corpus', async () => {
  const socket = createBrainSocket({ library: LIB, rackOptions: { env: {}, meter: () => {} } }); // nothing installed
  const path = createRequestPath({ socket, corpus: createTaskCorpus({ file: ':memory:' }), hunt: async () => ({}) });
  const r = await path.run(TASK);
  assert.equal(r.ok, false);
  assert.equal(path.corpus.size(), 0);
});

test('without a hunter wired, a new task still dispatches — and the envelope says no hunt fired', async () => {
  const ollamaFetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ message: { content: 'x' }, prompt_eval_count: 1, eval_count: 1 }), json: async () => ({ message: { content: 'x' }, prompt_eval_count: 1, eval_count: 1 }) });
  const socket = createBrainSocket({ library: LIB, rackOptions: { env: {}, meter: () => {} }, installed: ['lib-writer:8b'], fetchImpl: ollamaFetch });
  const path = createRequestPath({ socket, corpus: createTaskCorpus({ file: ':memory:' }) });
  const r = await path.run(TASK);
  assert.equal(r.ok, true);
  assert.equal(r.huntFired, false);
  assert.equal(path.corpus.size(), 1);
});

test('the tools are registered in the tool-calling layer and run behind the schema check', async () => {
  const { path, counts } = wiredPath();
  const tools = requestPathTools();
  assert.deepEqual(tools.map((t) => t.function.name), ['kingmaker_task_identity', 'kingmaker_run_task']);
  assert.ok(pickPrompt(tools).includes('kingmaker_task_identity'));
  assert.equal(fitsSchema({ task: 'x' }, tools[0].function.parameters), true);
  assert.equal(fitsSchema({}, tools[0].function.parameters), false);

  const before = await runRequestPathTool(path, 'kingmaker_task_identity', { task: TASK.text, role: 'writer' });
  assert.equal(before.identity.verdict, 'DIFFERENT');
  assert.deepEqual(counts, { hunts: 0, dispatches: 0 }); // the identity tool is read-only

  const ran = await runRequestPathTool(path, 'kingmaker_run_task', { task: TASK.text, role: 'writer' });
  assert.equal(ran.ok, true);
  assert.equal(ran.servedFrom, 'dispatch');

  const after = await runRequestPathTool(path, 'kingmaker_task_identity', { task: TASK.text, role: 'writer' });
  assert.equal(after.identity.verdict, 'SAME');

  const refused = await runRequestPathTool(path, 'kingmaker_run_task', {});
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /do not fit the registered schema/);
});
