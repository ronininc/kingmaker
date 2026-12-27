import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  FREEBUFF_CHAT_ENDPOINT, FREEBUFF_MODELS_ENDPOINT, cmdHelper, freebuffAssist, freebuffCatalog, freebuffChat,
  freebuffCheck, freebuffConfigured, freebuffKey, freebuffLane, freebuffStatus, parseCheckReply,
} from '../lib/freebuff-helper.mjs';
import { createFreebuffBrain, freebuffBrainMessages } from '../lib/freebuff-brain.mjs';
import { localHelperBase, pickLocalHelperModel } from '../lib/free-helper-lane.mjs';
import { callsFile, recordTo, resetMeter } from '../lib/token-meter.mjs';
import { resolveBrain } from '../lib/claude-brain.mjs';
import { callTool, handleMessage } from '../lib/mcp.mjs';

const KEY = 'fb_fixture_key_do_not_use';
const UUID = '123e4567-e89b-42d3-a456-426614174000';

function chatResponse(content, extra = {}) {
  return new Response(JSON.stringify({ model: 'deepseek-v4.1-flash', choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }], usage: { prompt_tokens: 11, completion_tokens: 7 }, ...extra }), { status: 200, headers: { 'content-type': 'application/json' } });
}

test('key: missing and session tokens are refused; only FREEBUFF_API_KEY is read', () => {
  assert.equal(freebuffConfigured({}), false);
  assert.throws(() => freebuffKey({}), /Developer API key at https:\/\/freebuff\.com\/account\/api/);
  assert.throws(() => freebuffKey({ FREEBUFF_API_KEY: UUID }), /session token/);
  assert.equal(freebuffConfigured({ FREEBUFF_API_KEY: KEY }), true);
  assert.equal(freebuffKey({ FREEBUFF_API_KEY: `  ${KEY}  ` }), KEY);
  const s = freebuffStatus({});
  assert.equal(s.configured, false);
  assert.equal(s.endpoint, 'https://freebuff.com/api/v1/paid');
  assert.equal(s.keyEnv, 'FREEBUFF_API_KEY');
  assert.ok(!JSON.stringify(s).includes(UUID));
});

test('catalog: public GET to the fixed Developer API URL, mapped rows', async () => {
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, init });
    return new Response(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-v4.1-flash', capabilities: { streaming: true, toolCalls: true } }, { id: 'claude-opus-5-5', capabilities: { streaming: false, toolCalls: false } }, { id: '' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const rows = await freebuffCatalog({ fetchImpl, refresh: true });
  assert.deepEqual(rows, [{ id: 'deepseek-v4.1-flash', streaming: true, toolCalls: true }, { id: 'claude-opus-5-5', streaming: false, toolCalls: false }]);
  assert.equal(seen[0].url, FREEBUFF_MODELS_ENDPOINT);
  assert.equal(seen[0].init.method, 'GET');
  assert.equal(seen[0].init.redirect, 'error');
  assert.equal(seen[0].init.headers.authorization, undefined, 'the catalog is public; no key is sent');
});

test('free lane: fb-free- keys use the ad-funded API base and default model', async () => {
  const FREE_KEY = 'fb-free-0000000000000000';
  assert.equal(freebuffLane(FREE_KEY).chat, 'https://api.freebuff.page/v1/chat/completions');
  let seen = null;
  const r = await freebuffChat({ messages: [{ role: 'user', content: 'Hi' }], key: FREE_KEY, env: {}, fetchImpl: async (url, init) => { seen = { url, body: JSON.parse(init.body) }; return chatResponse('Free hello.'); } });
  assert.equal(seen.url, 'https://api.freebuff.page/v1/chat/completions');
  assert.equal(seen.body.model, 'deepseek/deepseek-v4-flash-fast');
  assert.equal(r.text, 'Free hello.');
  const s = freebuffStatus({ FREEBUFF_API_KEY: FREE_KEY });
  assert.equal(s.configured, true);
  assert.equal(s.lane, 'free');
  assert.equal(s.endpoint, 'https://api.freebuff.page/v1');
  assert.equal(s.model, 'deepseek/deepseek-v4-flash-fast');
  let catUrl = null;
  const rows = await freebuffCatalog({ env: { FREEBUFF_API_KEY: FREE_KEY }, refresh: true, fetchImpl: async (url) => { catUrl = url; return new Response(JSON.stringify({ data: [{ id: 'deepseek/deepseek-v4-flash-fast' }] }), { status: 200 }); } });
  assert.equal(catUrl, 'https://api.freebuff.page/v1/models');
  assert.equal(rows[0].id, 'deepseek/deepseek-v4-flash-fast');
});

test('model: FREEBUFF_MODEL sets the request model when no explicit model is given', async () => {
  let sent = null;
  await freebuffChat({ messages: [{ role: 'user', content: 'Hi' }], key: KEY, env: { FREEBUFF_MODEL: 'claude-opus-5-5' }, fetchImpl: async (_url, init) => { sent = JSON.parse(init.body); return chatResponse('ok'); } });
  assert.equal(sent.model, 'claude-opus-5-5');
});

test('brain: long history is trimmed to the transport byte budget', () => {
  const big = Array.from({ length: 12 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'x'.repeat(4000) }));
  const rows = freebuffBrainMessages(big, 'short');
  assert.ok(Buffer.byteLength(JSON.stringify(rows), 'utf8') <= 28000);
  assert.equal(rows.at(-1).content, 'short');
  assert.equal(rows[0].role, 'system');
  assert.ok(rows.length < 14);
});

test('chat: fixed endpoint, bounded non-streamed request, no retry and no secret in errors', async () => {
  let calls = 0;
  const r = await freebuffChat({ messages: [{ role: 'user', content: 'Hi' }], key: KEY, fetchImpl: async (url, init) => {
    calls++;
    assert.equal(url, FREEBUFF_CHAT_ENDPOINT);
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.headers.authorization, `Bearer ${KEY}`);
    assert.deepEqual(JSON.parse(init.body), { model: 'deepseek-v4.1-flash', messages: [{ role: 'user', content: 'Hi' }], max_tokens: 1200, stream: false });
    return chatResponse('Hello.');
  } });
  assert.equal(calls, 1);
  assert.equal(r.text, 'Hello.');
  assert.deepEqual(r.usage, { input: 11, output: 7 });

  let failures = 0;
  await assert.rejects(freebuffChat({ messages: [{ role: 'user', content: 'Hi' }], key: KEY, fetchImpl: async () => { failures++; return new Response('fixture secret body ' + KEY, { status: 402 }); } }),
    (error) => !error.message.includes(KEY) && !error.message.includes('fixture secret body') && /HTTP 402/.test(error.message));
  assert.equal(failures, 1, 'no retry on a provider error');
});

test('check: verdict parsing, advisory flag, and unreadable replies become unclear', async () => {
  assert.deepEqual(parseCheckReply('```json\n{"verdict":"fail","issues":["2+2 is 5"],"suggestions":["fix the sum"]}\n```'), { verdict: 'fail', issues: ['2+2 is 5'], suggestions: ['fix the sum'] });
  assert.equal(parseCheckReply('no idea').verdict, 'unclear');
  assert.equal(parseCheckReply('no idea').raw, 'no idea');

  let sent = null;
  const r = await freebuffCheck({ question: 'What is 2+2?', work: 'The answer is 5.', key: KEY, fetchImpl: async (_url, init) => { sent = JSON.parse(init.body); return chatResponse('{"verdict":"fail","issues":["arithmetic"],"suggestions":["say 4"]}'); } });
  assert.equal(r.verdict, 'fail');
  assert.deepEqual(r.issues, ['arithmetic']);
  assert.equal(r.advisory, true);
  assert.match(r.note, /not proof/);
  assert.equal(sent.messages.length, 2);
  assert.match(sent.messages[1].content, /What is 2\+2\?[\s\S]*The answer is 5\./);
  assert.equal(sent.stream, false);

  await assert.rejects(freebuffCheck({ question: 'q', work: '', key: KEY, fetchImpl: async () => assert.fail('bad input reached network') }), /work must be/);
});

test('assist: returns advice and never claims execution', async () => {
  const r = await freebuffAssist({ task: 'Plan a migration', context: 'two services', key: KEY, fetchImpl: async (_url, init) => {
    const body = JSON.parse(init.body);
    assert.match(body.messages[0].content, /have no tools/);
    assert.match(body.messages[1].content, /Plan a migration[\s\S]*two services/);
    return chatResponse('1. Snapshot. 2. Move. 3. Verify.');
  } });
  assert.equal(r.answer, '1. Snapshot. 2. Move. 3. Verify.');
  assert.equal(r.advisory, true);
});

test('MCP: kingmaker_helper is listed and routes status/models/check/assist', async () => {
  const list = await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, { port: 1 });
  assert.ok(list.result.tools.some((t) => t.name === 'kingmaker_helper'));

  const status = await callTool('kingmaker_helper', { action: 'status' }, { env: {}, fetchImpl: async () => assert.fail('status must not use the network') });
  assert.equal(JSON.parse(status.content[0].text).configured, false);
  assert.equal(status.isError, undefined);

  const checked = await callTool('kingmaker_helper', { action: 'check', question: 'Is 2+2 4?', work: 'Yes.' }, { env: { FREEBUFF_API_KEY: KEY }, fetchImpl: async () => chatResponse('{"verdict":"pass","issues":[],"suggestions":[]}') });
  assert.equal(JSON.parse(checked.content[0].text).verdict, 'pass');
  assert.equal(JSON.parse(checked.content[0].text).advisory, true);

  const bad = await callTool('kingmaker_helper', { action: 'check', question: 'q' }, { env: { FREEBUFF_API_KEY: KEY }, fetchImpl: async () => assert.fail('missing work must not reach the network') });
  assert.equal(bad.isError, true);
  const nope = await callTool('kingmaker_helper', { action: 'delete' }, { env: {} });
  assert.equal(nope.isError, true);
});

test('brain lane: freebuff is selectable, keeps history in memory, resets, and refuses without a key', async () => {
  assert.equal(resolveBrain({}, 'freebuff'), 'freebuff');
  const state = mkdtempSync(join(tmpdir(), 'km-freebuff-'));
  const said = [], sent = [];
  const fetchImpl = async (_url, init) => { sent.push(JSON.parse(init.body)); return chatResponse(sent.length === 1 ? 'Two items are due.' : 'Nothing else.'); };
  const brain = createFreebuffBrain({ paths: { state }, port: 1, env: { FREEBUFF_API_KEY: KEY }, say: async (line) => said.push(line), fetchImpl });
  assert.equal(brain.memoryPath, null);
  assert.equal((await brain.runTurn('what is due')).ok, true);
  assert.equal((await brain.runTurn('and then')).ok, true);
  assert.deepEqual(said, ['Two items are due.', 'Nothing else.']);
  assert.equal(sent[1].messages.length, 4, 'system + previous turn + new line');
  assert.equal(sent[1].messages[1].content, 'what is due');
  assert.equal(sent[1].messages[2].content, 'Two items are due.');
  assert.match(sent[0].messages[0].content, /no tools/i);
  await brain.runTurn('new conversation');
  await brain.runTurn('fresh');
  assert.equal(sent[2].messages.length, 2, 'history cleared');
  assert.deepEqual(JSON.parse(JSON.stringify(said)).slice(-2), ['Fresh conversation.', 'Nothing else.']);

  const mute = createFreebuffBrain({ paths: { state }, port: 1, env: {}, say: async () => {}, fetchImpl: async () => assert.fail('no key must not reach the network') });
  const none = await mute.runTurn('hello');
  assert.equal(none.ok, false);
  assert.equal(none.reason, 'freebuff_not_configured');
  const token = createFreebuffBrain({ paths: { state }, port: 1, env: { FREEBUFF_API_KEY: UUID }, say: async () => {}, fetchImpl: async () => assert.fail('a session token must not reach the network') });
  assert.equal((await token.runTurn('hello')).reason, 'freebuff_session_token');
});

function fakeOllama({ loaded = [], tags = [], content = '{"verdict":"pass","issues":[],"suggestions":[]}', fail = false } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (fail) throw new Error('connect ECONNREFUSED 127.0.0.1:11434');
    if (String(url).endsWith('/api/ps')) return new Response(JSON.stringify({ models: loaded.map((m) => ({ name: m.name, size: m.size })) }), { status: 200 });
    if (String(url).endsWith('/api/tags')) return new Response(JSON.stringify({ models: tags.map((m) => ({ name: m.name, size: m.size })) }), { status: 200 });
    if (String(url).endsWith('/api/chat')) return new Response(JSON.stringify({ message: { role: 'assistant', content }, eval_count: 5, prompt_eval_count: 9 }), { status: 200 });
    throw new Error('unexpected url ' + url);
  };
  return { fetchImpl, calls };
}

test('free lane: no key uses local Ollama for check, loopback only, model selection skips helper models', async () => {
  assert.equal(localHelperBase({ OLLAMA_HOST: 'http://10.0.0.5:11434' }), 'http://127.0.0.1:11434', 'remote host is ignored');
  assert.equal(localHelperBase({ OLLAMA_HOST: 'http://localhost:1234' }), 'http://localhost:1234');
  const rows = [{ tag: 'nomic-embed-text:latest', gb: 0.3 }, { tag: 'open-jev-2b:q4', gb: 1.4 }, { tag: 'qwen3:1.7b', gb: 1.1 }, { tag: 'qwen3.5:2b', gb: 5 }, { tag: 'x:cloud', gb: 0.1 }];
  assert.equal(pickLocalHelperModel(rows, { memGb: 8 }), 'qwen3:1.7b');
  assert.equal(pickLocalHelperModel(rows, { memGb: 8, preferred: 'granite:3b' }), 'granite:3b');
  assert.equal(pickLocalHelperModel(rows, { memGb: 8, loaded: [{ tag: 'qwen3.5:2b', gb: 5 }] }), 'qwen3.5:2b', 'an already loaded model is reused');

  const o = fakeOllama({ tags: [{ name: 'qwen3:1.7b', size: 1.1e9 }, { name: 'nomic-embed-text:latest', size: 0.3e9 }] });
  const r = await freebuffCheck({ question: 'What is 2+2?', work: 'Five.', env: {}, fetchImpl: o.fetchImpl });
  assert.equal(r.lane, 'local');
  assert.equal(r.model, 'qwen3:1.7b');
  assert.equal(r.verdict, 'pass');
  assert.equal(r.advisory, true);
  assert.match(r.note, /Zero-cost local lane/);
  const chat = o.calls.find((c) => c.url.endsWith('/api/chat'));
  assert.ok(chat.url.startsWith('http://127.0.0.1:11434'));
  const body = JSON.parse(chat.init.body);
  assert.equal(body.stream, false);
  assert.equal(body.think, false);
  assert.equal(body.format, 'json');
  assert.equal(body.messages[0].role, 'system');
  assert.match(body.messages[1].content, /What is 2\+2\?[\s\S]*Five\./);

  const loaded = fakeOllama({ loaded: [{ name: 'qwen3.5:2b', size: 2e9 }], content: '{"verdict":"fail","issues":["wrong"]}' });
  const loadedResult = await freebuffCheck({ question: 'q', work: 'w', env: {}, fetchImpl: loaded.fetchImpl });
  assert.equal(loadedResult.verdict, 'fail');
  assert.equal(loadedResult.model, 'qwen3.5:2b');
  assert.ok(!loaded.calls.some((c) => c.url.endsWith('/api/tags')), 'a loaded model is used without reading tags');
});

test('free lane: assist uses local Ollama; a session token also falls back; no lane fails with both fixes named', async () => {
  const assist = fakeOllama({ tags: [{ name: 'qwen3:1.7b', size: 1.1e9 }], content: '1. Snapshot. 2. Move.' });
  const a = await freebuffAssist({ task: 'Plan a migration', context: 'two services', env: {}, fetchImpl: assist.fetchImpl });
  assert.equal(a.lane, 'local');
  assert.equal(a.answer, '1. Snapshot. 2. Move.');
  assert.equal(a.advisory, true);
  const chat = assist.calls.find((c) => c.url.endsWith('/api/chat'));
  assert.equal(JSON.parse(chat.init.body).format, undefined, 'assist asks for plain text');

  const token = fakeOllama({ tags: [{ name: 'qwen3:1.7b', size: 1.1e9 }] });
  const t = await freebuffCheck({ question: 'q', work: 'w', env: { FREEBUFF_API_KEY: UUID }, fetchImpl: token.fetchImpl });
  assert.equal(t.lane, 'local');
  assert.ok(!token.calls.some((c) => c.url.includes('freebuff.com')), 'a session token never reaches Freebuff');

  const expected = 'x'.repeat(11000);
  const big = fakeOllama({ tags: [{ name: 'qwen3:1.7b', size: 1.1e9 }] });
  await freebuffCheck({ question: 'q'.repeat(3000), work: expected, env: {}, fetchImpl: big.fetchImpl });
  const bigChat = JSON.parse(big.calls.find((c) => c.url.endsWith('/api/chat')).init.body);
  assert.ok(bigChat.messages[1].content.length < 6500, 'long text is shortened for the local context');
  assert.match(bigChat.messages[1].content, /\[\.\.\.\]/);

  const down = fakeOllama({ fail: true });
  await assert.rejects(freebuffCheck({ question: 'q', work: 'w', env: {}, fetchImpl: down.fetchImpl }),
    (error) => /zero-cost local lane failed/.test(error.message) && /FREEBUFF_API_KEY/.test(error.message) && /Ollama/.test(error.message));
});

test('MCP: kingmaker_helper check/assist use the local free lane when no Freebuff key is set', async () => {
  const o = fakeOllama({ tags: [{ name: 'qwen3:1.7b', size: 1.1e9 }] });
  const r = await callTool('kingmaker_helper', { action: 'check', question: 'Is 2+2 4?', work: 'Yes.' }, { env: {}, fetchImpl: o.fetchImpl });
  const result = JSON.parse(r.content[0].text);
  assert.equal(result.lane, 'local');
  assert.equal(result.verdict, 'pass');
  assert.equal(r.isError, undefined);
  const a = await callTool('kingmaker_helper', { action: 'assist', task: 'Say hi', model: 'claude-opus-5-5' }, { env: {}, fetchImpl: fakeOllama({ tags: [{ name: 'qwen3:1.7b', size: 1.1e9 }], content: 'Hi.' }).fetchImpl });
  assert.equal(JSON.parse(a.content[0].text).lane, 'local');
});

test('models --table prints a readable list for the lane', async () => {
  const FREE_KEY = 'fb-free-0000000000000000';
  const out = [];
  const rc = await cmdHelper(['models', '--table'], {
    env: { FREEBUFF_API_KEY: FREE_KEY },
    fetchImpl: async () => new Response(JSON.stringify({ data: [{ id: 'deepseek/deepseek-v4-flash-fast', capabilities: { streaming: true, toolCalls: true } }] }), { status: 200 }),
    output: { write: (s) => out.push(s) }, error: { write: () => {} },
  });
  assert.equal(rc, 0);
  const text = out.join('');
  assert.match(text, /Freebuff free API models \(https:\/\/api\.freebuff\.page\/v1\/models\)/);
  assert.match(text, /default: deepseek\/deepseek-v4-flash-fast/);
  assert.match(text, /deepseek\/deepseek-v4-flash-fast  streaming=(yes|no)  toolCalls=(yes|no)/);
  assert.doesNotMatch(text, /^\{/);
});

test('meter: a free-lane call records billing free-api, zero cost and tokens', async () => {
  const FREE_KEY = 'fb-free-0000000000000000';
  const state = mkdtempSync(join(tmpdir(), 'km-free-meter-'));
  recordTo(state);
  try {
    await freebuffChat({ messages: [{ role: 'user', content: 'Hi' }], key: FREE_KEY, env: {}, fetchImpl: async () => chatResponse('ok') });
    const rec = JSON.parse(readFileSync(callsFile(state), 'utf8').trim().split('\n').at(-1));
    assert.equal(rec.provider, 'freebuff');
    assert.equal(rec.billing, 'free-api');
    assert.equal(rec.costUsd, 0);
    assert.equal(rec.prompt, 11);
    assert.equal(rec.generated, 7);
    assert.equal(rec.outcome, 'ok');
  } finally { resetMeter(); }
});

test('gate: zero-cost check gate records verdict, model and lane in a report and never throws', async () => {
  const state = mkdtempSync(join(tmpdir(), 'km-gate-'));
  const report = join(state, 'kingmaker-report.json');
  writeFileSync(report, JSON.stringify({ task: 'demo', outcome: 'done' }));
  const o = fakeOllama({ tags: [{ name: 'qwen3:1.7b', size: 1.1e9 }] });
  const out = [], err = [];
  const rc = await cmdHelper(['gate', '--question', 'Is 2+2 4?', '--work', 'Yes.', '--report', report], {
    env: {}, fetchImpl: o.fetchImpl, output: { write: (s) => out.push(s) }, error: { write: (s) => err.push(s) },
  });
  assert.equal(rc, 0);
  const gate = JSON.parse(out.join(''));
  assert.equal(gate.ran, true);
  assert.equal(gate.advisory, true);
  assert.equal(gate.verdict, 'pass');
  assert.equal(gate.lane, 'local');
  assert.equal(gate.model, 'qwen3:1.7b');
  assert.equal(gate.reportWritten, true);
  const saved = JSON.parse(readFileSync(report, 'utf8'));
  assert.equal(saved.task, 'demo');
  assert.equal(saved.check.verdict, 'pass');
  assert.equal(saved.check.lane, 'local');

  const down = fakeOllama({ fail: true });
  const out2 = [];
  const rc2 = await cmdHelper(['gate', '--question', 'q', '--work', 'w'], {
    env: {}, fetchImpl: down.fetchImpl, output: { write: (s) => out2.push(s) }, error: { write: () => {} },
  });
  assert.equal(rc2, 0, 'a failed gate never blocks the task');
  const gate2 = JSON.parse(out2.join(''));
  assert.equal(gate2.ran, false);
  assert.ok(gate2.error);
  assert.equal(gate2.advisory, true);
});

test('CLI helper status/models/usage without a key or network', async () => {
  const out = [], err = [];
  const io = { env: {}, output: { write: (s) => out.push(s) }, error: { write: (s) => err.push(s) }, fetchImpl: async () => assert.fail('status must not use the network') };
  assert.equal(await cmdHelper(['status'], io), 0);
  assert.equal(JSON.parse(out.join('')).configured, false);
  assert.equal(await cmdHelper(['check', '--question', 'q'], io), 2);
  assert.match(err.join(''), /Usage: kingmaker helper check/);
  assert.equal(await cmdHelper(['bogus'], io), 2);
});

test('free lane: CLI and MCP use the free API base and default model with a fb-free- key', async () => {
  const FREE_KEY = 'fb-free-0000000000000000';
  const FREE_MODEL = 'deepseek/deepseek-v4-flash-fast';
  const seen = [];
  const fetchImpl = async (url, init) => {
    seen.push({ url, body: JSON.parse(init.body) });
    return chatResponse('{"verdict":"pass","issues":[],"suggestions":[]}', { model: FREE_MODEL });
  };
  const out = [];
  const rc = await cmdHelper(['check', '--question', 'Is 2+2 4?', '--work', 'Yes.'], {
    env: { FREEBUFF_API_KEY: FREE_KEY }, fetchImpl, output: { write: (s) => out.push(s) }, error: { write: () => {} },
  });
  assert.equal(rc, 0);
  const cliResult = JSON.parse(out.join(''));
  assert.equal(cliResult.lane, 'freebuff');
  assert.equal(cliResult.model, FREE_MODEL);
  assert.equal(cliResult.verdict, 'pass');

  const mcp = await callTool('kingmaker_helper', { action: 'check', question: 'Is 2+2 4?', work: 'Yes.' }, { env: { FREEBUFF_API_KEY: FREE_KEY }, fetchImpl });
  assert.equal(mcp.isError, undefined);
  const mcpResult = JSON.parse(mcp.content[0].text);
  assert.equal(mcpResult.lane, 'freebuff');
  assert.equal(mcpResult.model, FREE_MODEL);
  assert.equal(mcpResult.verdict, 'pass');

  assert.deepEqual(seen.map((s) => s.url), [
    'https://api.freebuff.page/v1/chat/completions',
    'https://api.freebuff.page/v1/chat/completions',
  ]);
  assert.deepEqual(seen.map((s) => s.body.model), [FREE_MODEL, FREE_MODEL]);
  assert.ok(seen.every((s) => s.url !== FREEBUFF_CHAT_ENDPOINT));
});

test('free lane: a missing model id shows valid ids from /models once and does not retry the chat call', async () => {
  const FREE_KEY = 'fb-free-0000000000000000';
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method ?? 'GET' });
    if (String(url).endsWith('/chat/completions')) return new Response('secret bad model body', { status: 400 });
    if (String(url).endsWith('/models')) return new Response(JSON.stringify({ data: [{ id: 'deepseek/deepseek-v4-flash-fast' }, { id: 'claude/other-free-model' }] }), { status: 200 });
    throw new Error('unexpected url ' + url);
  };
  await assert.rejects(
    freebuffCheck({ question: 'q', work: 'w', key: FREE_KEY, model: 'missing/model', fetchImpl }),
    (error) => error.status === 400 && /missing\/model/.test(error.message) && /deepseek\/deepseek-v4-flash-fast/.test(error.message) && /claude\/other-free-model/.test(error.message) && !/credits/i.test(error.message) && !/secret bad model body/.test(error.message),
  );
  assert.equal(calls.filter((c) => c.url.endsWith('/chat/completions')).length, 1, 'no chat retry');
  assert.equal(calls.filter((c) => c.url.endsWith('/models')).length, 1, 'one model list read');
  assert.equal(calls.length, 2);
});

test('free lane: 429 and 5xx give wait or local-model wording with no credits and no retry', async () => {
  const FREE_KEY = 'fb-free-0000000000000000';
  for (const status of [401, 429, 503]) {
    let calls = 0;
    await assert.rejects(
      freebuffCheck({ question: 'q', work: 'w', key: FREE_KEY, fetchImpl: async () => { calls++; return new Response('secret body', { status }); } }),
      (error) => error.status === status && /free API/i.test(error.message) && !/credits/i.test(error.message),
    );
    assert.equal(calls, 1, 'no retry on ' + status);
  }
  await assert.rejects(
    freebuffCheck({ question: 'q', work: 'w', key: FREE_KEY, fetchImpl: async () => new Response('secret body', { status: 429 }) }),
    (error) => /daily allowance/.test(error.message) && /local Ollama/.test(error.message),
  );
  await assert.rejects(
    freebuffCheck({ question: 'q', work: 'w', key: FREE_KEY, fetchImpl: async () => new Response('secret body', { status: 503 }) }),
    (error) => /unavailable/.test(error.message) && /local Ollama/.test(error.message),
  );
});

test('free lane: errors for fb-free- keys do not mention credits', async () => {
  const FREE_KEY = 'fb-free-0000000000000000';
  let calls = 0;
  await assert.rejects(freebuffCheck({ question: 'q', work: 'w', key: FREE_KEY, fetchImpl: async () => { calls++; return new Response('secret body', { status: 402 }); } }),
    (error) => /HTTP 402/.test(error.message) && /api\.freebuff\.page/.test(error.message) && !/credits/i.test(error.message));
  assert.equal(calls, 1);
  const said = [];
  const brain = createFreebuffBrain({ paths: { state: mkdtempSync(join(tmpdir(), 'km-freebuff-')) }, port: 1, env: { FREEBUFF_API_KEY: FREE_KEY }, say: async (line) => said.push(line), fetchImpl: async () => new Response('secret body', { status: 429 }) });
  const turn = await brain.runTurn('hello');
  assert.equal(turn.ok, false);
  assert.match(said.join(' '), /free API did not answer/);
  assert.doesNotMatch(said.join(' '), /credits/i);
});
