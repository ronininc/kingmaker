// Console wiring at the freeze (Phase 2 PROVE): the request path is reachable from the
// tree's console surface (lib/bench-cli.mjs cmdTask, the cmdLibrary registration pattern)
// and from ONE tool-calling registry (lib/tool-registry.mjs) — an operator sees the
// SAME/DIFFERENT verdict and the hunt/no-hunt decision, and the brain's tool picker sees
// the identity/run tools beside the socket's. Fixture transports throughout; the live
// console run against the real repo is scripts/task-identity-live-proof.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cmdTask, formatIdentityLine, formatRunLines } from '../lib/bench-cli.mjs';
import { createBrainSocket } from '../lib/brain-socket.mjs';
import { createTaskCorpus } from '../lib/task-identity.mjs';
import { createRequestPath } from '../lib/request-path.mjs';
import { createSubmitter } from '../lib/submit-request.mjs';
import { allKingmakerTools, runKingmakerTool, toolOwner } from '../lib/tool-registry.mjs';
import { pickPrompt } from '../lib/tool-call.mjs';

const LIB = {
  schema: 'kingmaker.brain-library/1',
  classes: [{ class: 24, roles: { writer: 'lib-writer:8b' } }],
  models: [{ tag: 'lib-writer:8b', status: 'pick', kind: 'stock', license: 'mit', weights: null }],
  bigOptions: [],
};
const TASK_TEXT = 'Write a one-paragraph summary of why local-first routing keeps owner data on the machine';

function fixtureSocket() {
  const ollamaFetch = async () => {
    const body = { message: { content: 'console answer' }, prompt_eval_count: 5, eval_count: 2 };
    return { ok: true, status: 200, text: async () => JSON.stringify(body), json: async () => body };
  };
  return createBrainSocket({ library: LIB, rackOptions: { env: {}, meter: () => {} }, installed: ['lib-writer:8b'], fetchImpl: ollamaFetch });
}

test('cmdTask identity: a fresh task reads DIFFERENT with the hunt decision; after a run it reads SAME with no-hunt', async () => {
  const corpus = createTaskCorpus({ file: ':memory:' });
  const lines = [];
  const deps = { library: LIB, profileClass: 24, socket: fixtureSocket(), corpus, hunt: async () => ({ fired: true, pulled: false, reason: 'fixture hunt' }), print: (l) => lines.push(l) };
  const rc1 = await cmdTask({}, ['identity', ...TASK_TEXT.split(' ')], deps);
  assert.equal(rc1, 0);
  assert.match(lines[0], /Task identity: DIFFERENT/);
  assert.match(lines[1], /would fire the production hunter/);

  const rc2 = await cmdTask({}, ['run', ...TASK_TEXT.split(' ')], deps);
  assert.equal(rc2, 0);
  const runOut = lines.slice(2).join('\n');
  assert.match(runOut, /Task identity: DIFFERENT/);
  assert.match(runOut, /Hunt: FIRED/);
  assert.match(runOut, /Served: dispatch/);

  lines.length = 0;
  const rc3 = await cmdTask({}, ['identity', ...TASK_TEXT.split(' ')], deps);
  assert.equal(rc3, 0);
  assert.match(lines[0], /Task identity: SAME via fingerprint/);
  assert.match(lines[1], /no hunt/);

  lines.length = 0;
  const rc4 = await cmdTask({}, ['run', ...TASK_TEXT.split(' ')], deps);
  assert.equal(rc4, 0);
  assert.match(lines.join('\n'), /Hunt: NOT fired — the corpus already holds this task/);
  assert.match(lines.join('\n'), /Served: corpus/);
});

test('format helpers: verdict and hunt lines carry the decision an operator acts on', () => {
  assert.match(formatIdentityLine({ verdict: 'SAME', via: 'similarity', score: 0.9701, fingerprint: 'a'.repeat(64) }), /SAME via similarity \(cosine 0\.9701\)/);
  const fired = formatRunLines({ ok: true, servedFrom: 'dispatch', via: 'lib:x', huntFired: true, hunt: { pulled: true, bytesMoved: 1048576, slug: 's', part: 'p', verification: 'UNVERIFIED' }, identity: { verdict: 'DIFFERENT', fingerprint: 'b'.repeat(64) }, result: { text: 't' } });
  assert.match(fired[1], /FIRED \(production puller\) — pulled 1048576 bytes/);
  const warm = formatRunLines({ ok: true, servedFrom: 'corpus', huntFired: false, identity: { verdict: 'SAME', via: 'fingerprint', fingerprint: 'b'.repeat(64) }, result: { text: 't' } });
  assert.match(warm[1], /NOT fired/);
});

test('the registry: one table holds socket + request-path + submit tools, pickable, routed to their owners', async () => {
  const socket = fixtureSocket();
  const path = createRequestPath({ socket, corpus: createTaskCorpus({ file: ':memory:' }), hunt: async () => ({}) });
  const submitter = createSubmitter({ account: { memberId: 'm1', email: 'owner@example.invalid' }, product: 'kingmaker-test', outboxDir: '/tmp/km-registry-test-outbox' });
  const parts = { socket, path, submitter };
  const tools = allKingmakerTools(parts);
  assert.deepEqual(tools.map((t) => t.function.name), [
    'kingmaker_brains', 'kingmaker_draw', 'kingmaker_task_identity', 'kingmaker_run_task', 'ronin_submit_request',
  ]);
  const prompt = pickPrompt(tools);
  for (const n of ['kingmaker_task_identity', 'kingmaker_run_task']) assert.ok(prompt.includes(n), `the picker sees ${n}`);
  assert.equal(toolOwner('kingmaker_task_identity', parts), 'request-path');
  assert.equal(toolOwner('kingmaker_draw', parts), 'socket');
  assert.equal(toolOwner('nope', parts), null);

  const verdict = await runKingmakerTool(parts, 'kingmaker_task_identity', { task: TASK_TEXT, role: 'writer' });
  assert.equal(verdict.identity.verdict, 'DIFFERENT');
  const ran = await runKingmakerTool(parts, 'kingmaker_run_task', { task: TASK_TEXT, role: 'writer' });
  assert.equal(ran.ok, true);
  const verdict2 = await runKingmakerTool(parts, 'kingmaker_task_identity', { task: TASK_TEXT, role: 'writer' });
  assert.equal(verdict2.identity.verdict, 'SAME');
  const unknown = await runKingmakerTool(parts, 'kingmaker_nope', {});
  assert.equal(unknown.ok, false);
});
