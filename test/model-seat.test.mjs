import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { AGAIN, biggest, createSeat, heft, modelsAt, SEAT } from '../lib/model-seat.mjs';
import { connectSettings, createBrainGateway } from '../lib/brain-gateway.mjs';
import { pickModel } from '../lib/brain-cli.mjs';

const GB = 1e9, HAVE = [{ name: 'open-jev-2b:q4', size: 1.4 * GB }, { name: 'nomic-embed-text:latest', size: 300 * GB }, { name: 'small:1.5b', size: 1 * GB }, { name: 'large:32b', size: 20 * GB }];
const words = (...w) => w.map((x) => `data: ${JSON.stringify({ choices: [{ delta: { content: x } }] })}\n\n`).join(''), END = 'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';
/** A stand-in for Ollama. reply(n, body) answers the big model's nth question; verdict(prompt) is Jev's letter, or all of what comes back. */
async function ollama(t, reply, { verdict = () => 'A', have = HAVE } = {}) {
  const asked = [], judged = [];
  const s = createServer(async (req, res) => {
    let b = ''; for await (const c of req) b += c; const json = (x, type = 'application/json') => { res.setHeader('content-type', type); res.end(typeof x === 'string' ? x : JSON.stringify(x)); };
    if (req.url === '/api/tags') return json({ models: have });
    if (req.url === '/v1/models') return json({ object: 'list', data: have.map((m) => ({ id: m.name })) });
    const body = JSON.parse(b);
    if (req.url === '/api/chat') { const q = body.messages.at(-1).content, l = /Is ice cold/.test(q) ? 'A' : /equal to nine/.test(q) ? 'B' : (judged.push({ model: body.model, q }), await verdict(q)); return json(typeof l === 'string' ? { message: { content: l }, logprobs: [{ top_logprobs: [{ token: l, logprob: -0.01 }] }] } : l); }
    asked.push(body); const r = reply(asked.length, body); json(r, body.stream ? 'text/event-stream' : 'application/json');
  });
  await new Promise((r) => s.listen(0, '127.0.0.1', r)); t.after(() => { s.closeAllConnections(); s.close(); });
  const upstream = `http://127.0.0.1:${s.address().port}/v1`, logs = [], gate = createBrainGateway({ upstream, log: (l) => logs.push(l), seat: createSeat({ url: upstream, memory: 64 * GB, log: (l) => logs.push(l) }) }), url = await gate.listen({ port: 0 }); t.after(() => gate.close());
  return { asked, judged, logs, url, upstream, chat: (body) => fetch(`${url}/chat/completions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: SEAT, messages: [{ role: 'user', content: 'What is a method file?' }], ...body }) }) };
}
const said = (content, more = {}) => ({ choices: [{ message: { role: 'assistant', content, ...more } }] });

test('the size of a model comes from its file, or from its name', () => {
  assert.ok(heft({ name: 'x:70b' }) > heft({ name: 'mixtral-8x7b' }) && heft({ name: 'mixtral-8x7b' }) > heft({ name: 'qwen3-30b-a3b' })); assert.equal(heft({ name: 'gemma:270m' }), 0.27); assert.equal(heft({ name: 'llama-3.1-8b-instruct-q4' }), 8); assert.equal(heft({ name: 'plain' }), 0); assert.equal(heft({ name: 'x:7b', size: 5 }), 5);
});
test('the biggest writer gets the seat, never a sorter or an embedder, and one that does not fit only when nothing does', () => {
  assert.equal(biggest(HAVE), 'large:32b'); assert.equal(biggest(HAVE, { room: 8 * GB }), 'small:1.5b'); assert.equal(biggest(HAVE, { room: 1 }), 'large:32b');
  assert.equal(biggest([{ name: 'a-7b' }, { name: 'b-70b' }, { name: 'open-jev-200b' }]), 'b-70b'); assert.equal(biggest([{ name: 'open-jev-2b' }]), null);
});
test('an agent that asks for the seat gets the biggest model, and Jev looks at the answer afterwards', async (t) => {
  const o = await ollama(t, () => said('A page that says how to do one thing.')), r = await (await o.chat({ tools: [{ type: 'function' }] })).json();
  assert.equal(r.choices[0].message.content, 'A page that says how to do one thing.'); assert.equal(o.asked.length, 1); assert.equal(o.asked[0].model, 'large:32b'); assert.equal(o.asked[0].tools.length, 1);
  assert.equal(o.judged.length, 1); assert.equal(o.judged[0].model, 'open-jev-2b:q4'); assert.match(o.judged[0].q, /What is a method file\?[\s\S]*how to do one thing/);
});
test('an answer Jev finds to be none goes back to the big model once; the better one is what the agent gets', async (t) => {
  const o = await ollama(t, (n) => said(n === 1 ? 'I will look into that.' : 'The real answer.'), { verdict: (q) => /look into/.test(q) ? 'B' : 'A' }), r = await (await o.chat({})).json();
  assert.equal(r.choices[0].message.content, 'The real answer.'); assert.deepEqual(o.asked.map((a) => a.model), ['large:32b', 'large:32b']);
  assert.deepEqual(o.asked[1].messages.slice(-2), [{ role: 'assistant', content: 'I will look into that.' }, { role: 'user', content: AGAIN }]); assert.match(o.logs.join(), /asked again/);
  const never = await ollama(t, (n) => said(n === 1 ? 'I will look into that.' : ''), { verdict: () => 'B' }); assert.equal((await (await never.chat({})).json()).choices[0].message.content, 'I will look into that.'); assert.equal(never.asked.length, 2);
});
test('a tool call is no answer to judge, and passes as it is', async (t) => {
  const o = await ollama(t, () => said(null, { tool_calls: [{ id: '1' }] }), { verdict: () => 'B' }); assert.equal((await (await o.chat({})).json()).choices[0].message.tool_calls[0].id, '1'); assert.equal(o.asked.length, 1); assert.equal(o.judged.length, 0);
});
test('a streamed answer passes piece by piece; one that ends without a word is asked for again in the same stream', async (t) => {
  const o = await ollama(t, () => `: hello\r\n\r\n${words('Hel', 'lo é')}${END}`), text = await (await o.chat({ stream: true })).text(); assert.equal(text, `: hello\r\n\r\n${words('Hel', 'lo é')}${END}`); assert.equal(o.asked.length, 1);
  const think = 'data: {"choices":[{"delta":{"reasoning":"hm"}}]}\n\n', p = await ollama(t, (n) => (n === 1 ? think + END : words('Here it is.') + END)); assert.equal(await (await p.chat({ stream: true })).text(), think + words('Here it is.') + END); assert.equal(p.asked[1].messages.at(-1).content, AGAIN);
  const call = 'data: {"choices":[{"delta":{"tool_calls":[{"index":0}]}}]}\n\n', q = await ollama(t, () => call + END); assert.equal(await (await q.chat({ stream: true })).text(), call + END); assert.equal(q.asked.length, 1);
});
test('a model named by the agent is left alone, whatever it is', async (t) => {
  const o = await ollama(t, () => said('I will look into that.'), { verdict: () => 'B' }); await (await o.chat({ model: 'small:1.5b' })).json(); assert.equal(o.asked.length, 1); assert.equal(o.asked[0].model, 'small:1.5b'); assert.equal(o.judged.length, 0);
});
test('without a Jev, or without room for both, answers are not judged; with no writer at all the agent is told so', async (t) => {
  const none = await ollama(t, () => said('Yes.'), { have: HAVE.slice(3), verdict: () => 'B' }); assert.equal((await (await none.chat({})).json()).choices[0].message.content, 'Yes.'); assert.equal(none.judged.length, 0);
  const o = await ollama(t, () => said('Yes.'), { verdict: () => 'B' }), tight = createSeat({ url: o.upstream, memory: 24 * GB }); assert.equal(await tight.big(), 'large:32b'); assert.equal(await tight.finished('q', 'Yes.'), true); assert.equal(await tight.finished('q', ' '), false); assert.equal(o.judged.length, 0);
  const empty = await ollama(t, () => said('x'), { have: HAVE.slice(0, 2) }), r = await empty.chat({}); assert.equal(r.status, 503); assert.match((await r.json()).error.message, /no model that writes/); assert.equal(empty.asked.length, 0);
});
test('Jev holds nobody up: late, unsure or talking nonsense, the answer stands; three times late in a row and he is left out', async (t) => {
  let wait = 400; const o = await ollama(t, () => said('x'), { verdict: () => new Promise((r) => setTimeout(r, wait, 'B')) }), logs = [], seat = createSeat({ url: o.upstream, memory: 64 * GB, log: (l) => logs.push(l) });
  for (let i = 0; i < 3; i++) { const t0 = Date.now(); assert.equal(await seat.finished('q', 'Yes.', { within: 60 }), true); assert.ok(Date.now() - t0 < 300, 'the answer waited for Jev'); }
  assert.match(logs.join(), /too long/); wait = 0; const before = o.judged.length; assert.equal(await seat.finished('q', 'Yes.', { within: 1000 }), true); assert.equal(o.judged.length, before);
  const quick = createSeat({ url: o.upstream, memory: 64 * GB }); assert.equal(await quick.finished('q', 'Yes.', { within: 5000 }), false, 'in time, he is heard');
  for (const odd of ['C', { message: { content: 'B' }, logprobs: [{ top_logprobs: [{ token: 'B', logprob: Math.log(0.6) }, { token: 'A', logprob: Math.log(0.4) }] }] }, { message: { content: 'A' }, logprobs: [{ top_logprobs: [{ token: 'B', logprob: -0.01 }] }] }, { hello: 1 }, {}]) {
    const p = await ollama(t, () => said('x'), { verdict: () => odd }); assert.equal(await createSeat({ url: p.upstream, memory: 64 * GB }).finished('q', 'Yes.', { within: 5000 }), true); assert.equal(p.judged.length, 1);
  }
});
test('Jev never judges his own words, and is chosen again when a model comes or goes', async (t) => {
  const have = HAVE.slice(2), o = await ollama(t, () => said('x'), { have, verdict: () => 'B' }), seat = createSeat({ url: o.upstream, memory: 64 * GB, keepMs: -1 });
  assert.equal(await seat.finished('q', 'Yes.'), true); assert.equal(o.judged.length, 0);
  have.push({ name: 'open-jev-2b:q4', size: 1.4 * GB }); assert.equal(await seat.finished('q', 'Yes.'), false); assert.equal(o.judged.at(-1).model, 'open-jev-2b:q4');
  assert.equal(await seat.finished('q', 'Yes.', { by: 'open-jev-2b:q4' }), true); assert.equal(o.judged.length, 1);
  have.pop(); assert.equal(await seat.finished('q', 'Yes.'), true); assert.equal(o.judged.length, 1);
});
test('the seat stands first in the list of models, in the printed settings, and in the terminal', async (t) => {
  const o = await ollama(t, () => said('x')); assert.deepEqual((await (await fetch(`${o.url}/models`)).json()).data.map((m) => m.id), [SEAT, ...HAVE.map((m) => m.name)]);
  assert.match(connectSettings('hermes'), /default: "kingmaker" /); assert.match(connectSettings('openai'), /model: kingmaker/); assert.equal(await pickModel(o.upstream, { memory: 64 * GB }), 'large:32b'); assert.equal(await pickModel(o.upstream, { memory: 8 * GB }), 'small:1.5b');
  assert.deepEqual(await modelsAt(o.upstream), HAVE.map(({ name, size }) => ({ name, size })));
});
