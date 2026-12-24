import assert from 'node:assert/strict';
import test from 'node:test';
import { answerInSeat, bigModelEnv, rankAnswerModels, seatContext, sizedModels } from '../lib/answer-model.mjs';
import { ruleLane } from '../lib/fast-route.mjs';
import { localModelTurn } from '../lib/local-turn.mjs';

const G = 1e9;
const rows = sizedModels([
  { name: 'huihui_ai/granite4.1-abliterated:3b', size: 2.1 * G }, { name: 'huihui_ai/qwen3-abliterated:1.7b', size: 1.1 * G },
  { name: 'huihui_ai/qwen3-abliterated:14b', size: 9 * G }, { name: 'gemma4:12b', size: 7.4 * G }, { name: 'huihui_ai/qwen2.5-coder-abliterate:7b', size: 4.7 * G },
  { name: 'nomic-embed-text:latest', size: 12 * G }, { name: 'qwen3-vl:14b', size: 9.5 * G }, { name: 'gpt-oss:120b-cloud', size: 13 * G }, { name: 'big:70b', size: 40 * G },
]);

test('the biggest model that fits answers; models that cannot write never do', () => {
  assert.equal(rankAnswerModels(rows, { memGb: 24 })[0].tag, 'huihui_ai/qwen3-abliterated:14b');
  assert.equal(rankAnswerModels(rows, { memGb: 64 })[0].tag, 'big:70b');
  const all = rankAnswerModels(rows, { memGb: 128 }).map((m) => m.tag).join();
  assert.doesNotMatch(all, /embed|vl|cloud/);
  assert.equal(rankAnswerModels(rows, { memGb: 8 })[0].tag, 'huihui_ai/granite4.1-abliterated:3b', 'an 8 GB computer keeps the small one');
  assert.equal(rankAnswerModels(rows, { memGb: 24, kind: 'code' })[0].tag, 'huihui_ai/qwen2.5-coder-abliterate:7b', 'a coder at least half as big writes the code');
  assert.equal(rankAnswerModels(sizedModels([{ name: 'a:20b', size: 10 * G }, { name: 'b-abliterated:12b', size: 7 * G }]), { memGb: 32 })[0].tag, 'b-abliterated:12b');
});

test('the engine plans and codes with the big model too; the owner\'s settings and the decision model stay', () => {
  const env = bigModelEnv(rows, { memGb: 24, env: { SOLOMON_DRAFT_MODEL: 'mine:1b' } });
  assert.equal(env.SOLOMON_AGENT_PLANNER_MODEL, 'huihui_ai/qwen3-abliterated:14b');
  assert.equal(env.SOLOMON_BUILD_MODEL, 'huihui_ai/qwen2.5-coder-abliterate:7b');
  assert.ok(!('SOLOMON_DRAFT_MODEL' in env) && !('SOLOMON_OLLAMA_DECISION_MODEL' in env));
  assert.deepEqual(bigModelEnv(rows, { memGb: 8, env: {} }), {}, 'nothing changes on a small computer');
  assert.deepEqual(bigModelEnv(rows, { memGb: 24, env: { KINGMAKER_BIG_MODEL: '0' } }), {});
});

test('a load refused for memory goes to the next biggest, then the floor; other failures are not hidden', async () => {
  const tried = []; const refused = () => { const e = new Error('no room'); e.refused = true; return e; };
  const seat = (run, over = {}) => answerInSeat({ list: async () => rows, floor: 'huihui_ai/granite4.1-abliterated:3b', memGb: 24, env: {}, run, ...over });
  assert.equal(await seat(async (m, { gb }) => { tried.push(m); if (gb > 5) throw refused(); return m; }), 'huihui_ai/qwen2.5-coder-abliterate:7b');
  assert.deepEqual(tried.slice(0, 2), ['huihui_ai/qwen3-abliterated:14b', 'gemma4:12b']);
  await assert.rejects(seat(async () => { throw new Error('broken'); }), /broken/);
  assert.equal(await seat(async (m) => m, { pin: 'x' }), 'huihui_ai/granite4.1-abliterated:3b', 'with a pin, the caller\'s model answers');
  assert.equal(await seat(async (m) => m, { list: async () => { throw new Error('down'); } }), 'huihui_ai/granite4.1-abliterated:3b');
});

test('a big model reads more, unless the owner set a number', () => {
  assert.equal(seatContext(4096, { gb: 9, memGb: 24 }), 16384); assert.equal(seatContext(4096, { gb: 4.7, memGb: 16 }), 8192);
  assert.equal(seatContext(4096, { gb: 2.1, memGb: 24 }), 4096); assert.equal(seatContext(6144, { gb: 9, memGb: 24 }), 6144);
});

test('building a website, app or game goes to the brain that can build it', () => {
  for (const t of ['build me a website', 'Make a simple website for my taco shop', 'create a landing page with a logo and three sections', 'design a modern portfolio site', 'can you build a dashboard that shows sales',
    'write me a one page website for Ronin', 'I need a website for my barber shop', 'code a snake game', 'make an app that tracks workouts', 'please make me a clean, dark, one-page web page']) assert.equal(ruleLane(t), 'act', t);
  for (const t of ['make a logo for my website', 'design a banner for the app', 'create a website logo', 'draw a picture of a video game']) assert.equal(ruleLane(t), 'image', t);
  for (const t of ['write a story about a website', 'write a summary of my app idea', 'write a list of website ideas', 'write a paragraph for my site']) assert.equal(ruleLane(t), 'write', t);
  for (const t of ['make dinner plans', 'what is a website']) assert.notEqual(ruleLane(t), 'act', t);
});

test('the answer is shown as it is written, without the model\'s thinking', async () => {
  const enc = new TextEncoder(), out = ['{"message":{"content":"<think>hm"}}\n{"message":{"content":"m</think>One\\n"}}\n{"mess', 'age":{"content":"Two é"}}\n{"message":{"content":""},"done":true,"eval_count":3}'];
  let sent; const seen = [];
  const fetchImpl = async (_u, o) => { sent = JSON.parse(o.body); return new Response(new ReadableStream({ start(c) { out.forEach((x) => c.enqueue(enc.encode(x))); c.close(); } })); };
  assert.equal(await localModelTurn('m', 'hi', { fetchImpl, onText: (t) => seen.push(t) }), 'One\nTwo é');
  assert.equal(sent.stream, true); assert.deepEqual(seen, ['', 'One', 'One\nTwo é']);
  const cut = async () => new Response('{"message":{"content":"half"}}\n');
  await assert.rejects(localModelTurn('m', 'hi', { fetchImpl: cut, onText: () => {} }), /before it finished/);
});
