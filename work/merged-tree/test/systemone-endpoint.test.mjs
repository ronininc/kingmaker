// test/systemone-endpoint.test.mjs — F-07 D1, the "build" option: the in-tree
// /v1/systemone endpoint (lib/systemone-server.mjs).
//
// Before this build the reflex layer was wired-but-inert: DecisionRouter posts to
// {ollama}/v1/systemone, no in-tree server implemented the route, every decide()
// transport-failed, and the layer lived on its reasoning fallback (pinned as safe
// behavior in test/fast-route-routing.test.mjs). This battery pins the endpoint
// itself:
//   1. it answers IN SHAPE — a real loopback HTTP server, a fake Ollama behind it,
//      answers come back clamped to the declared options and normalized;
//   2. the REAL DecisionRouter, pointed at the endpoint, produces band outcomes
//      (auto-proceed) — the layer can actually answer now;
//   3. the fallback is intact — model absent or Ollama down, the endpoint 503s and
//      the router/layer degrade to reasoning exactly as before, never a hard fail;
//   4. the pure parts: request validation (registry gate, answer-space gate, the
//      64-question cap) and reply parsing (prose-wrapped JSON, dropped garbage).
import assert from 'node:assert/strict';
import test from 'node:test';
import { DecisionRouter } from '../lib/decision-router.mjs';
import { createReflexLayer } from '../lib/reflex-layer.mjs';
import {
  parseSystemOneAnswers, resolveSystemOneRoute, startSystemOneServer,
  systemOneShimEnabled, validateSystemOneRequest,
} from '../lib/systemone-server.mjs';

const QUESTIONS = {
  lane: { options: ['act', 'write', 'image'] },
  awake: { options: ['awake', 'asleep'] },
};

// A fake Ollama: /api/tags names the installed models; /api/generate answers with
// the canned response text (or fails, per `generate`).
function fakeOllama({ installed = ['laya'], generate = null } = {}) {
  return async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith('/api/tags')) {
      return { ok: true, status: 200, json: async () => ({ models: installed.map((name) => ({ name })) }) };
    }
    if (u.endsWith('/api/generate')) {
      if (generate) return generate(JSON.parse(opts.body));
      return {
        ok: true, status: 200,
        json: async () => ({
          response: JSON.stringify({
            answers: {
              lane: { probabilities: { act: 0.97, write: 0.02, image: 0.01 } },
              awake: { probabilities: { awake: 0.4, asleep: 0.2 } }, // unnormalized on purpose
            },
          }),
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
}

async function withServer(deps, fn) {
  const { server, baseUrl } = await startSystemOneServer({ port: 0, ...deps });
  try { return await fn(baseUrl); } finally { await new Promise((r) => server.close(r)); }
}

const post = (baseUrl, body) => fetch(`${baseUrl}/v1/systemone`, {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
});

test('endpoint answers in shape: clamped to the declared options, normalized to sum 1', async () => {
  await withServer({ fetchImpl: fakeOllama() }, async (baseUrl) => {
    const res = await post(baseUrl, { model: 'laya', state: { text: 'hi' }, questions: QUESTIONS });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(Object.keys(body.answers).sort(), ['awake', 'lane']);
    assert.equal(body.answers.lane.probabilities.act, 0.97);
    const awakeSum = Object.values(body.answers.awake.probabilities).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(awakeSum - 1) < 1e-5, `unnormalized reply normalized (sum=${awakeSum})`);
    assert.ok(Math.abs(body.answers.awake.probabilities.awake - 2 / 3) < 1e-5);
  });
});

test('router integration: the real DecisionRouter over the real endpoint auto-proceeds on a confident verdict', async () => {
  await withServer({ fetchImpl: fakeOllama() }, async (baseUrl) => {
    const router = new DecisionRouter({ model: 'laya', baseUrl });
    const outcomes = await router.decide({ state: { text: 'restart the soak' }, questions: QUESTIONS });
    const lane = outcomes.find((o) => o.questionName === 'lane');
    assert.equal(lane.kind, 'auto-proceed');
    assert.equal(lane.answer.probabilities.act, 0.97);
    const awake = outcomes.find((o) => o.questionName === 'awake');
    assert.equal(awake.kind, 'route-to-reasoning'); // top 0.667 sits in the middle band
  });
});

test('fallback intact: model absent -> endpoint 503 -> router transport-failed -> layer reasons', async () => {
  await withServer({ fetchImpl: fakeOllama({ installed: ['some-other-model'] }) }, async (baseUrl) => {
    const res = await post(baseUrl, { model: 'laya', state: {}, questions: QUESTIONS });
    assert.equal(res.status, 503, 'absent model is a transport failure, never a fabricated answer');

    const router = new DecisionRouter({ model: 'laya', baseUrl });
    const outcomes = await router.decide({ state: {}, questions: QUESTIONS });
    assert.ok(outcomes.every((o) => o.kind === 'transport-failed'));
    let via = null;
    const layer = createReflexLayer({
      router,
      reasoning: async (request, ctx) => { via = ctx.via; return { answeredBy: 'reasoning' }; },
    });
    const r = await layer.handle({ state: {}, questions: QUESTIONS });
    assert.equal(r.answeredBy, 'reasoning');
    assert.equal(via, 'reflex-fallback');
  });
});

test('fallback intact: Ollama unreachable -> endpoint 503, router transport-failed', async () => {
  const down = async () => { throw new Error('connect ECONNREFUSED'); };
  await withServer({ fetchImpl: down }, async (baseUrl) => {
    const res = await post(baseUrl, { model: 'laya', state: {}, questions: QUESTIONS });
    assert.equal(res.status, 503);
    const router = new DecisionRouter({ model: 'laya', baseUrl });
    const outcomes = await router.decide({ state: {}, questions: QUESTIONS });
    assert.ok(outcomes.every((o) => o.kind === 'transport-failed'));
  });
});

test('unparseable model output omits that answer instead of inventing one', async () => {
  const garbage = async () => ({
    ok: true, status: 200,
    json: async () => ({ response: JSON.stringify({ answers: { lane: { probabilities: { act: 0.99, write: 0.01 } }, awake: { probabilities: { awake: 'loud', asleep: null } } } }) }),
  });
  await withServer({ fetchImpl: fakeOllama({ generate: garbage }) }, async (baseUrl) => {
    const router = new DecisionRouter({ model: 'laya', baseUrl });
    const outcomes = await router.decide({ state: {}, questions: QUESTIONS });
    assert.equal(outcomes.find((o) => o.questionName === 'lane').kind, 'auto-proceed');
    assert.equal(outcomes.find((o) => o.questionName === 'awake').kind, 'transport-failed');
  });
});

test('validation: registry gate, answer-space gate, question cap, malformed bodies', async () => {
  assert.match(validateSystemOneRequest({ model: 'gpt-whatever', state: {}, questions: QUESTIONS }).error, /not in the licensed decision registry/);
  assert.match(validateSystemOneRequest({ model: 'laya', state: {}, questions: { free: { prompt: 'anything' } } }).error, /no fixed answer space/);
  const many = Object.fromEntries(Array.from({ length: 65 }, (_, i) => [`q${i}`, { options: ['a', 'b'] }]));
  assert.match(validateSystemOneRequest({ model: 'laya', state: {}, questions: many }).error, /cap of 64/);
  assert.equal(validateSystemOneRequest({ model: 'laya', state: {}, questions: QUESTIONS }).error, undefined);

  await withServer({ fetchImpl: fakeOllama() }, async (baseUrl) => {
    const bad = await post(baseUrl, { model: 'gpt-whatever', state: {}, questions: QUESTIONS });
    assert.equal(bad.status, 400);
    const notJson = await fetch(`${baseUrl}/v1/systemone`, { method: 'POST', body: 'nope' });
    assert.equal(notJson.status, 400);
    const wrongPath = await fetch(`${baseUrl}/v1/chat`, { method: 'POST', body: '{}' });
    assert.equal(wrongPath.status, 404);
    const health = await fetch(`${baseUrl}/health`);
    assert.equal(health.status, 200);
  });
});

test('parse: prose-wrapped JSON is recovered; score questions ride the score key', () => {
  const wrapped = 'Here is the scoring you asked for:\n```json\n{"answers":{"lane":{"probabilities":{"act":3,"write":1}}}}\n```\nDone.';
  const answers = parseSystemOneAnswers(wrapped, { lane: { options: ['act', 'write'] } });
  assert.deepEqual(answers, { lane: { probabilities: { act: 0.75, write: 0.25 } } });

  const scored = parseSystemOneAnswers('{"answers":{"risk":{"probabilities":{"score":0.42}}}}', { risk: { kind: 'score' } });
  assert.deepEqual(scored, { risk: { probabilities: { score: 0.42 } } });
  const badScore = parseSystemOneAnswers('{"answers":{"risk":{"probabilities":{"score":7}}}}', { risk: { kind: 'score' } });
  assert.deepEqual(badScore, {});
  assert.deepEqual(parseSystemOneAnswers('total garbage', QUESTIONS), {});
  assert.deepEqual(parseSystemOneAnswers(null, QUESTIONS), {});
});

test('route resolution: default is Ollama direct (shim off); KINGMAKER_SYSTEMONE=local fronts it', () => {
  assert.equal(systemOneShimEnabled({ env: {} }), false);
  assert.equal(systemOneShimEnabled({ env: { KINGMAKER_SYSTEMONE: 'off' } }), false);
  assert.equal(systemOneShimEnabled({ env: { KINGMAKER_SYSTEMONE: 'local' } }), true);
  const direct = resolveSystemOneRoute({ env: {}, ollamaBaseUrl: 'http://127.0.0.1:11434/' });
  assert.deepEqual(direct, { baseUrl: 'http://127.0.0.1:11434', shim: false, ollamaBaseUrl: 'http://127.0.0.1:11434' });
  const shim = resolveSystemOneRoute({ env: { KINGMAKER_SYSTEMONE: 'local' }, ollamaBaseUrl: 'http://127.0.0.1:11434' });
  assert.equal(shim.shim, true);
  assert.equal(shim.baseUrl, 'http://127.0.0.1:11435');
  const custom = resolveSystemOneRoute({ env: { KINGMAKER_SYSTEMONE: 'local', KINGMAKER_SYSTEMONE_PORT: '9999' } });
  assert.equal(custom.baseUrl, 'http://127.0.0.1:9999');
});
