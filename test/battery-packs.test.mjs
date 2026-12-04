// Battery packs (lib/battery-packs.mjs) — FIXTURE-GRADE suite: every provider call is a fake
// fetchImpl; no key on this VM exists for any platform (verified 2026-11-05), so no live draw is
// claimed anywhere. What is proven here is the wiring: request shapes, auth headers, response
// normalization, refusals, egress, metering, and the audit row — against each platform's documented
// API contract. The live smoke path is the same code with a real key in env.
import test from 'node:test';
import assert from 'node:assert/strict';
import { BATTERY_PACKS, createBatteryPack, createBatteryRack } from '../lib/battery-packs.mjs';
import { createEgressPolicy, allowHost } from '../lib/egress-guard.mjs';

const KEY = 'fixture-key-never-real';
const MSGS = [{ role: 'system', content: 'Be terse.' }, { role: 'user', content: 'Say nothing.' }];

const okJson = (json) => ({ ok: true, status: 200, json: async () => json });
const capture = (respond) => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, init }); return respond(url, init); };
  return { calls, fetchImpl };
};
const noMeter = () => {};

test('catalogue: the major platforms, unique ids, key envs named, no key material in descriptors', () => {
  assert.deepEqual(BATTERY_PACKS.map((p) => p.provider), ['anthropic', 'openai', 'xai', 'google', 'mistral', 'deepseek']);
  assert.equal(new Set(BATTERY_PACKS.map((p) => p.id)).size, BATTERY_PACKS.length);
  for (const p of BATTERY_PACKS) {
    assert.ok(p.apiHost && p.defaultModel && p.keyEnvs.length >= 1);
    assert.ok(!JSON.stringify(p).includes('sk-'), 'descriptor carries no key-like material');
  }
});

test('no key in env: refusal is a value, names the env vars, and never fetches', async () => {
  const { calls, fetchImpl } = capture(() => { throw new Error('must not be called'); });
  const pack = createBatteryPack(BATTERY_PACKS[0], { env: {}, fetchImpl, meter: noMeter });
  assert.equal(pack.available(), false);
  const r = await pack.complete({ messages: MSGS });
  assert.equal(r.ok, false);
  assert.match(r.reason, /ANTHROPIC_API_KEY/);
  assert.equal(calls.length, 0);
});

test('anthropic pack: messages shape, x-api-key auth, system extraction, usage mapping, metering', async () => {
  const { calls, fetchImpl } = capture(() => okJson({
    model: 'claude-sonnet-4-5',
    content: [{ type: 'text', text: 'Nothing.' }, { type: 'tool_use', name: 'x' }, { type: 'text', text: '' }],
    usage: { input_tokens: 21, output_tokens: 3 },
  }));
  const metered = [];
  const pack = createBatteryPack(BATTERY_PACKS[0], { env: { ANTHROPIC_API_KEY: KEY }, fetchImpl, meter: (m) => metered.push(m) });
  const r = await pack.complete({ messages: MSGS, maxTokens: 64 });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'Nothing.');
  assert.deepEqual(r.usage, { prompt: 21, generated: 3 });
  const { url, init } = calls[0];
  assert.equal(url, 'https://api.anthropic.com/v1/messages');
  assert.equal(init.headers['x-api-key'], KEY);
  assert.equal(init.headers['anthropic-version'], '2023-06-01');
  const body = JSON.parse(init.body);
  assert.equal(body.system, 'Be terse.');
  assert.deepEqual(body.messages, [{ role: 'user', content: 'Say nothing.' }]);
  assert.equal(body.max_tokens, 64);
  assert.equal(metered.length, 1);
  assert.equal(metered[0].provider, 'anthropic');
  assert.equal(metered[0].kind, 'connector');
});

test('openai-compatible packs (openai, xai, mistral, deepseek): bearer auth + choices parsing', async () => {
  for (const d of BATTERY_PACKS.filter((p) => ['openai', 'xai', 'mistral', 'deepseek'].includes(p.provider))) {
    const { calls, fetchImpl } = capture(() => okJson({
      model: d.defaultModel, choices: [{ message: { content: 'done' } }],
      usage: { prompt_tokens: 9, completion_tokens: 1 },
    }));
    const pack = createBatteryPack(d, { env: { [d.keyEnvs[0]]: KEY }, fetchImpl, meter: noMeter });
    const r = await pack.complete({ messages: [{ role: 'user', content: 'hi' }] });
    assert.equal(r.ok, true, d.id);
    assert.equal(r.text, 'done');
    assert.deepEqual(r.usage, { prompt: 9, generated: 1 });
    assert.equal(calls[0].init.headers.authorization, `Bearer ${KEY}`);
    assert.match(calls[0].url, /\/chat\/completions$/);
    assert.equal(JSON.parse(calls[0].init.body).model, d.defaultModel);
  }
});

test('gemini pack: model in URL, x-goog-api-key, role mapping, usageMetadata', async () => {
  const d = BATTERY_PACKS.find((p) => p.provider === 'google');
  const { calls, fetchImpl } = capture(() => okJson({
    modelVersion: 'gemini-2.5-flash',
    candidates: [{ content: { parts: [{ text: 'ge' }, { text: 'mini' }] } }],
    usageMetadata: { promptTokenCount: 12, candidatesTokenCount: 2 },
  }));
  const pack = createBatteryPack(d, { env: { GOOGLE_API_KEY: KEY }, fetchImpl, meter: noMeter });
  assert.equal(pack.keyEnv(), 'GOOGLE_API_KEY', 'falls back to GOOGLE_API_KEY when GEMINI_API_KEY is absent');
  const r = await pack.complete({ messages: [...MSGS, { role: 'assistant', content: 'prior' }] });
  assert.equal(r.ok, true);
  assert.equal(r.text, 'gemini');
  assert.deepEqual(r.usage, { prompt: 12, generated: 2 });
  assert.match(calls[0].url, /models\/gemini-2\.5-flash:generateContent$/);
  assert.equal(calls[0].init.headers['x-goog-api-key'], KEY);
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.systemInstruction.parts[0].text, 'Be terse.');
  assert.deepEqual(body.contents.map((c) => c.role), ['user', 'model']);
});

test('provider HTTP error and transport failure are refusals with the cause, never throws', async () => {
  const d = BATTERY_PACKS[1];
  const http = createBatteryPack(d, { env: { OPENAI_API_KEY: KEY }, fetchImpl: async () => ({ ok: false, status: 429, json: async () => ({}) }), meter: noMeter });
  const r1 = await http.complete({ messages: MSGS });
  assert.equal(r1.ok, false); assert.match(r1.reason, /429/);
  const boom = createBatteryPack(d, { env: { OPENAI_API_KEY: KEY }, fetchImpl: async () => { throw new Error('socket hang up'); }, meter: noMeter });
  const r2 = await boom.complete({ messages: MSGS });
  assert.equal(r2.ok, false); assert.match(r2.reason, /socket hang up/);
});

test('egress: off-allowlist refused before dispatch; allowlisted host draws', async () => {
  const d = BATTERY_PACKS[1];
  const policy = createEgressPolicy();
  const { calls, fetchImpl } = capture(() => okJson({ choices: [{ message: { content: 'x' } }], usage: {} }));
  const pack = createBatteryPack(d, { env: { OPENAI_API_KEY: KEY }, fetchImpl, egress: policy, meter: noMeter });
  const refused = await pack.complete({ messages: MSGS });
  assert.equal(refused.ok, false);
  assert.match(refused.reason, /egress refused/);
  assert.equal(calls.length, 0);
  allowHost(policy, 'api.openai.com');
  const drawn = await pack.complete({ messages: MSGS });
  assert.equal(drawn.ok, true);
  assert.equal(calls.length, 1);
});

test('audit: intent lands before dispatch, response after; a failing sink stops the call', async () => {
  const d = BATTERY_PACKS[1];
  const rows = [];
  const { calls, fetchImpl } = capture(() => okJson({ choices: [{ message: { content: 'x' } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }));
  const pack = createBatteryPack(d, { env: { OPENAI_API_KEY: KEY }, fetchImpl, audit: async (row) => { rows.push(row); }, meter: noMeter });
  const r = await pack.complete({ messages: MSGS });
  assert.equal(r.ok, true);
  assert.deepEqual(rows.map((row) => row.action), ['battery-intent', 'battery-response']);
  assert.ok(!JSON.stringify(rows).includes(KEY), 'audit never carries the key');
  assert.ok(!JSON.stringify(rows).includes('Say nothing'), 'audit never carries prompt content');

  const stopped = createBatteryPack(d, { env: { OPENAI_API_KEY: KEY }, fetchImpl, audit: async () => { throw new Error('disk full'); }, meter: noMeter });
  const before = calls.length;
  const r2 = await stopped.complete({ messages: MSGS });
  assert.equal(r2.ok, false);
  assert.match(r2.reason, /audit failed/);
  assert.equal(calls.length, before, 'no dispatch after a failed intent audit');
});

test('rack: status is a fuel gauge (env names only), first-fuel draw, named draw, unknown pack', async () => {
  const { fetchImpl } = capture(() => okJson({ choices: [{ message: { content: 'from grok' } }], usage: {} }));
  const rack = createBatteryRack({ env: { XAI_API_KEY: KEY }, fetchImpl, meter: noMeter });
  const status = rack.status();
  assert.equal(status.length, 6);
  assert.deepEqual(status.filter((s) => s.available).map((s) => s.id), ['grok-api']);
  assert.ok(!JSON.stringify(status).includes(KEY), 'status never carries a key value');
  const first = await rack.complete({ messages: MSGS });
  assert.equal(first.ok, true); assert.equal(first.pack, 'grok-api'); assert.equal(first.text, 'from grok');
  const named = await rack.complete('grok-api', { messages: MSGS });
  assert.equal(named.ok, true);
  const dry = await rack.complete('claude-api', { messages: MSGS });
  assert.equal(dry.ok, false); assert.match(dry.reason, /no key/);
  const unknown = await rack.complete('nope', { messages: MSGS });
  assert.equal(unknown.ok, false); assert.match(unknown.reason, /unknown battery pack/);
  const empty = createBatteryRack({ env: {}, fetchImpl, meter: noMeter });
  const none = await empty.complete({ messages: MSGS });
  assert.equal(none.ok, false); assert.match(none.reason, /no battery pack has a key/);
});
