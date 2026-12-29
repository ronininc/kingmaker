// The brain slot (lib/brain-gateway.mjs): register a local brain, check it loads, bind it to the gateway seat,
// and route the seat's answers to it. Open Jev's reply contract is also exercised over a real local HTTP brain.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  BRAIN_CAPABILITIES, bindBrainToSeat, brainUrl, checkBrain, createBrainGateway, createBrainSeat,
  readBrainSlot, registerBrain, seatBrain, unbindBrainSeat, unregisterBrain,
} from '../lib/brain-gateway.mjs';
import { openJevChoose } from '../lib/open-jev.mjs';

const tempState = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'km-brain-slot-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return join(dir, 'state');
};
const json = (res, body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };

test('a local brain registers with capability tags and an env-var name, never a key value', (t) => {
  const state = tempState(t);
  assert.deepEqual(BRAIN_CAPABILITIES, ['can answer', 'can route', 'can speak', 'can call tools']);
  assert.equal(brainUrl('http://127.0.0.1:11434'), 'http://127.0.0.1:11434/v1');
  assert.equal(brainUrl('http://localhost:8080/v1/'), 'http://localhost:8080/v1');
  assert.equal(brainUrl('http://[::1]:1234/v1'), 'http://[::1]:1234/v1');

  const brain = registerBrain({ state, id: 'local-llama', runtime: 'llama.cpp', url: 'http://127.0.0.1:8080',
    model: ' qwen3:8b ', capabilities: ['can route', 'can answer'], keyEnv: 'LOCAL_BRAIN_KEY', now: () => 1234 });
  assert.equal(brain.url, 'http://127.0.0.1:8080/v1');
  assert.equal(brain.model, 'qwen3:8b');
  assert.deepEqual(brain.capabilities, ['can answer', 'can route'], 'capability order is canonical');
  assert.equal(brain.seat, false);
  assert.equal(brain.registeredAt, 1234);

  const file = join(state, 'brain-slot.json');
  assert.equal(statSync(file).mode & 0o077, 0, 'the slot file is private');
  const stored = readFileSync(file, 'utf8');
  assert.match(stored, /"keyEnv": "LOCAL_BRAIN_KEY"/);
  assert.equal(stored.includes('sk-secret'), false, 'no key value is stored');
  const { seat: _seat, ...storedBrain } = brain;
  assert.deepEqual(readBrainSlot(state).brains['local-llama'], storedBrain);

  for (const bad of [
    { id: 'Bad Name' }, { id: 'x' }, { runtime: 'cloud' }, { url: 'http://192.168.1.5:11434/v1' },
    { url: 'http://user:pass@127.0.0.1:11434/v1' }, { url: 'http://127.0.0.1:11434/api' },
    { model: '' }, { capabilities: [] }, { capabilities: ['can fly'] }, { keyEnv: 'sk-secret-value' },
  ]) assert.throws(() => registerBrain({ state, id: 'ok-id', runtime: 'ollama', url: 'http://127.0.0.1:11434/v1', model: 'm', ...bad }), /brain|runtime|capabilit|keyEnv|address|unchanged|value|letters/i, JSON.stringify(bad));

  bindBrainToSeat({ state, id: 'local-llama' });
  assert.equal(seatBrain(state).id, 'local-llama');
  assert.deepEqual(unregisterBrain({ state, id: 'local-llama' }), { id: 'local-llama', removed: true, seat: null });
  assert.equal(seatBrain(state), null);
  assert.equal(unregisterBrain({ state, id: 'local-llama' }).removed, false);
});

test('only a brain tagged "can answer" may hold the gateway seat', (t) => {
  const state = tempState(t);
  registerBrain({ state, id: 'router-only', runtime: 'mlx', url: 'http://127.0.0.1:9000/v1', model: 'm', capabilities: ['can route'] });
  assert.throws(() => bindBrainToSeat({ state, id: 'router-only' }), /can answer/);
  assert.throws(() => bindBrainToSeat({ state, id: 'missing' }), /no brain called missing/);
  registerBrain({ state, id: 'answerer', runtime: 'openai-compatible', url: 'http://127.0.0.1:9001/v1', model: 'a:3b' });
  assert.equal(bindBrainToSeat({ state, id: 'answerer' }).seat, true);
  assert.equal(seatBrain(state).id, 'answerer');
  assert.deepEqual(unbindBrainSeat({ state }), { seat: null, was: 'answerer' });
  assert.equal(seatBrain(state), null);
});

test('checkBrain reports reachable, model present and a 1-token load probe; it uses the env key but never stores it', async (t) => {
  const state = tempState(t);
  registerBrain({ state, id: 'ollama-one', runtime: 'ollama', url: 'http://127.0.0.1:11434/v1', model: 'qwen3:8b', keyEnv: 'BRAIN_TEST_KEY' });
  const seen = [];
  const fetchImpl = async (url, init = {}) => {
    seen.push({ url: String(url), auth: init.headers?.authorization ?? null, body: init.body ? JSON.parse(init.body) : null });
    if (String(url).endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'qwen3:8b', size: 5e9 }] }), { status: 200 });
    if (String(url).endsWith('/v1/chat/completions')) return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });
    return new Response('no', { status: 404 });
  };
  const good = await checkBrain({ state, id: 'ollama-one', fetchImpl, env: { BRAIN_TEST_KEY: 'token-value' } });
  assert.equal(good.ok, true);
  assert.equal(good.reachable, true);
  assert.equal(good.modelPresent, true);
  assert.equal(good.loaded, true);
  assert.deepEqual(good.capabilities, ['can answer']);
  assert.ok(seen.every((s) => s.auth === 'Bearer token-value'), 'the env key is sent to the brain');
  assert.equal(seen.at(-1).body.max_tokens, 1, 'the load probe is a 1-token completion');
  assert.equal(readFileSync(join(state, 'brain-slot.json'), 'utf8').includes('token-value'), false);

  const noModel = await checkBrain({ state, id: 'ollama-one', fetchImpl: async (url) => new Response(
    JSON.stringify(String(url).endsWith('/api/tags') ? { models: [{ name: 'other:1b' }] } : { choices: [] }), { status: 200 }) });
  assert.equal(noModel.ok, false); assert.equal(noModel.reachable, true); assert.equal(noModel.modelPresent, false);
  assert.match(noModel.reason, /does not list qwen3:8b/);

  const unreachable = await checkBrain({ state, id: 'ollama-one', fetchImpl: async () => { throw Error('ECONNREFUSED'); } });
  assert.equal(unreachable.ok, false); assert.equal(unreachable.reachable, false); assert.match(unreachable.reason, /did not answer/);

  const probeFail = await checkBrain({ state, id: 'ollama-one', fetchImpl: async (url) => new Response(
    JSON.stringify(String(url).endsWith('/api/tags') ? { models: [{ name: 'qwen3:8b' }] } : {}), { status: String(url).endsWith('/api/tags') ? 200 : 503 }) });
  assert.equal(probeFail.ok, false); assert.equal(probeFail.loaded, false); assert.match(probeFail.reason, /HTTP 503/);

  const listedOnly = await checkBrain({ state, id: 'ollama-one', fetchImpl, probe: false });
  assert.equal(listedOnly.ok, true); assert.equal(listedOnly.loaded, null);
  await assert.rejects(checkBrain({ state, id: 'nope' }), /no brain called nope/);
});

test('the gateway routes the kingmaker seat to the bound brain and other model names to the upstream', async (t) => {
  const state = tempState(t);
  const seenBrain = [], seenUp = [];
  const brainServer = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c; seenBrain.push({ url: req.url, body: body ? JSON.parse(body) : null });
    if (req.url === '/v1/models') return json(res, { data: [{ id: 'local:7b' }] });
    return json(res, { choices: [{ message: { role: 'assistant', content: 'Answer from the bound brain.' } }] });
  });
  const upServer = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c; seenUp.push({ url: req.url, body: body ? JSON.parse(body) : null });
    if (req.url === '/v1/models') return json(res, { data: [{ id: 'up-model' }] });
    return json(res, { choices: [{ message: { role: 'assistant', content: 'Answer from upstream.' } }] });
  });
  await new Promise((r) => brainServer.listen(0, '127.0.0.1', r));
  await new Promise((r) => upServer.listen(0, '127.0.0.1', r));
  t.after(() => { brainServer.closeAllConnections(); brainServer.close(); upServer.closeAllConnections(); upServer.close(); });
  const brainUrlHere = `http://127.0.0.1:${brainServer.address().port}/v1`, upUrl = `http://127.0.0.1:${upServer.address().port}/v1`;

  registerBrain({ state, id: 'local-brain', runtime: 'lm-studio', url: brainUrlHere, model: 'local:7b' });
  bindBrainToSeat({ state, id: 'local-brain' });
  const gateway = createBrainGateway({ upstream: upUrl, state }), url = await gateway.listen({ port: 0 });
  t.after(() => gateway.close());
  const chat = (model) => fetch(`${url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, messages: [{ role: 'user', content: 'hello' }] }) });

  const seated = await chat('kingmaker');
  assert.equal(seated.status, 200);
  assert.equal((await seated.json()).choices[0].message.content, 'Answer from the bound brain.');
  assert.equal(seenUp.filter((s) => s.url === '/v1/chat/completions').length, 0, 'the upstream model server was not used for the seat');
  assert.equal(seenBrain.find((s) => s.url === '/v1/chat/completions').body.model, 'local:7b', 'the bound brain model answers');

  const other = await chat('plain-model');
  assert.equal((await other.json()).choices[0].message.content, 'Answer from upstream.');
  assert.equal(seenUp.find((s) => s.url === '/v1/chat/completions').body.model, 'plain-model');

  const list = await (await fetch(`${url}/models`)).json();
  assert.equal(list.data[0].id, 'kingmaker', 'the seat stands first');

  // With no upstream given, the bound brain is the whole gateway.
  const only = createBrainGateway({ state }), onlyUrl = await only.listen({ port: 0 });
  t.after(() => only.close());
  const alone = await fetch(`${onlyUrl}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'kingmaker', messages: [{ role: 'user', content: 'hello' }] }) });
  assert.equal((await alone.json()).choices[0].message.content, 'Answer from the bound brain.');
});

test('a "can route" brain judges its answer through the reply contract; without it, answers pass', async () => {
  const asks = [];
  const brain = { id: 'judge', url: 'http://127.0.0.1:9999/v1', model: 'm:3b', capabilities: ['can answer', 'can route'], keyEnv: null };
  const reply = (letter) => async (url, init) => { const b = JSON.parse(init.body); asks.push({ url: String(url), system: b.messages[0].content }); return new Response(JSON.stringify({ choices: [{ message: { content: letter } }] }), { status: 200 }); };
  assert.equal(await createBrainSeat(brain, { fetchImpl: reply('A') }).finished('question', 'a full answer'), true);
  assert.equal(asks.length, 2, 'the agreement check asks twice');
  assert.ok(asks.every((a) => a.url === 'http://127.0.0.1:9999/v1/chat/completions' && /one letter only/.test(a.system)));
  asks.length = 0;
  assert.equal(await createBrainSeat(brain, { fetchImpl: reply('B') }).finished('question', 'a full answer'), false);
  assert.equal((await createBrainSeat({ ...brain, capabilities: ['can answer'] }, { fetchImpl: reply('B') }).finished('q', 'a')).valueOf(), true);
  assert.equal(asks.length, 2, 'a brain without "can route" is not asked to judge');
  assert.equal(await createBrainSeat({ ...brain, capabilities: ['can answer'] }).finished('q', ''), false, 'an empty answer is never finished');
});

test('Open Jev routes through the brain-neutral reply contract against a local HTTP brain', async (t) => {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = ''; for await (const c of req) body += c; const sent = JSON.parse(body); calls.push(sent);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ message: { content: 'B) Second method' } }));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const endpoint = `http://127.0.0.1:${server.address().port}`;
  const result = await openJevChoose({ request: 'pick a method', candidates: [{ id: 'm1', title: 'First' }, { id: 'm2', title: 'Second' }],
    endpoint, transport: 'reply', model: 'any-local-model' });
  assert.equal(result.decided, true);
  assert.equal(result.id, 'm2');
  assert.equal(result.technique, 'open-jev reply verdict (brain-neutral)');
  assert.equal(result.agreement, '2/2');
  assert.equal(result.confidence, null);
  assert.equal(calls.length, 2, 'two samples at different temperatures');
  assert.notDeepEqual(calls[0].options, calls[1].options);
  assert.equal(calls[0].logprobs, undefined, 'no logprobs are requested on this transport');
});
