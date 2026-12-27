import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openJevChoose, openJevPick, parseChoiceLetter } from '../lib/open-jev.mjs';

const candidates = [{ id: 'm1', title: 'First method' }, { id: 'm2', title: 'Second method' }];

test('parseChoiceLetter reads one allowed letter in common reply shapes', () => {
  assert.equal(parseChoiceLetter('B', 'ABC'), 'B');
  assert.equal(parseChoiceLetter('b)', 'ABC'), 'B');
  assert.equal(parseChoiceLetter('Answer: C', 'ABC'), 'C');
  assert.equal(parseChoiceLetter('The answer is B', 'ABC'), 'B');
  assert.equal(parseChoiceLetter('none of these', 'ABC'), 'C');
  assert.equal(parseChoiceLetter('D', 'ABC'), null);
  assert.equal(parseChoiceLetter('I cannot tell', 'ABC'), null);
  assert.equal(parseChoiceLetter('', 'ABC'), null);
});

test('logprob transport keeps the verdict/probability agreement and confidence floor', async () => {
  const ok = await openJevChoose({ request: 'render a taco', candidates, fetchImpl: async () => new Response(JSON.stringify({
    message: { content: 'A' }, logprobs: [{ top_logprobs: [{ token: 'A', logprob: -0.02 }, { token: 'B', logprob: -4 }, { token: 'C', logprob: -6 }] }],
  }), { status: 200 }) });
  assert.equal(ok.decided, true); assert.equal(ok.id, 'm1'); assert.equal(ok.technique, 'open-jev logprob verdict (ronininc-crm runner technique)'); assert.ok(ok.confidence > 0.6);

  const disagree = await openJevChoose({ request: 'render a taco', candidates, fetchImpl: async () => new Response(JSON.stringify({
    message: { content: 'B' }, logprobs: [{ top_logprobs: [{ token: 'A', logprob: -0.02 }, { token: 'B', logprob: -4 }] }],
  }), { status: 200 }) });
  assert.equal(disagree.decided, false); assert.match(disagree.reason, /disagreed/);

  const unsure = await openJevChoose({ request: 'render a taco', candidates, fetchImpl: async () => new Response(JSON.stringify({
    message: { content: 'A' }, logprobs: [{ top_logprobs: [{ token: 'A', logprob: -0.6 }, { token: 'B', logprob: -0.7 }] }],
  }), { status: 200 }) });
  assert.equal(unsure.decided, false); assert.match(unsure.reason, /unsure/);
});

test('any brain adapter inherits the routing through the reply contract', async () => {
  let calls = 0;
  const r = await openJevChoose({ request: 'render a taco', candidates, ask: async () => { calls += 1; return 'b) Second method'; } });
  assert.equal(r.decided, true); assert.equal(r.id, 'm2'); assert.equal(r.confidence, null); assert.equal(r.agreement, '2/2');
  assert.equal(r.technique, 'open-jev reply verdict (brain-neutral)');
  assert.equal(r.confidenceFloorApplied, false);
  assert.equal(calls, 2);
});

test('reply contract refuses when the two samples disagree or no letter is given', async () => {
  let n = 0;
  const disagree = await openJevChoose({ request: 'x', candidates, ask: async () => (++n === 1 ? 'A' : 'B') });
  assert.equal(disagree.decided, false); assert.match(disagree.reason, /samples disagreed/);
  const junk = await openJevChoose({ request: 'x', candidates, ask: async () => 'I cannot tell', agreementCheck: false });
  assert.equal(junk.decided, false); assert.match(junk.reason, /not one allowed option letter/);
  const none = await openJevChoose({ request: 'x', candidates, ask: async () => 'none of these', agreementCheck: false });
  assert.equal(none.decided, true); assert.equal(none.none, true);
});

test('default transport makes ONE call and no silent reply fallback (existing callers stay at one brain call)', async () => {
  let calls = 0;
  const choose = await openJevChoose({ request: 'x', candidates, fetchImpl: async (_url, init) => {
    calls += 1; assert.equal(JSON.parse(init.body).logprobs, true);
    return new Response(JSON.stringify({ message: { content: 'A' }, logprobs: [] }), { status: 200 });
  } });
  assert.equal(choose.decided, false); assert.match(choose.reason, /no usable option-letter probabilities/); assert.equal(calls, 1);

  calls = 0;
  const pick = await openJevPick({ system: 's', prompt: 'p', letters: 'AB', fetchImpl: async () => { calls += 1; return new Response(JSON.stringify({ message: { content: 'A' } }), { status: 200 }); } });
  assert.equal(pick.decided, false); assert.equal(calls, 1);

  calls = 0;
  const httpFail = await openJevChoose({ request: 'x', candidates, fetchImpl: async () => { calls += 1; return new Response('no', { status: 500 }); } });
  assert.equal(httpFail.decided, false); assert.match(httpFail.reason, /HTTP 500/); assert.equal(calls, 1);
});

test('transport auto (explicit opt-in) falls back to the reply contract when the model gives no logprobs', async () => {
  let n = 0;
  const askResult = await openJevPick({ system: 's', prompt: 'p', letters: 'AB', ask: async ({ user }) => { assert.ok(user.length > 0); n += 1; return 'A'; } });
  assert.equal(askResult.decided, true); assert.equal(askResult.letter, 'A'); assert.equal(askResult.technique, 'open-jev reply verdict (brain-neutral)'); assert.equal(n, 2);

  const calls = [];
  const viaOllama = await openJevChoose({ request: 'x', candidates, transport: 'auto', fetchImpl: async (_url, init) => {
    const sent = JSON.parse(init.body); calls.push(Boolean(sent.logprobs));
    if (sent.logprobs) return new Response(JSON.stringify({ message: { content: 'A' }, logprobs: [] }), { status: 200 });
    return new Response(JSON.stringify({ message: { content: 'A' } }), { status: 200 });
  } });
  assert.equal(viaOllama.decided, true); assert.equal(viaOllama.id, 'm1'); assert.equal(viaOllama.technique, 'open-jev reply verdict (brain-neutral)');
  assert.deepEqual(calls, [true, false, false]);
});

test('non-local endpoint is refused unless the caller supplies a brain adapter', async () => {
  const refused = await openJevChoose({ request: 'x', candidates, endpoint: 'http://example.com:11434' });
  assert.equal(refused.decided, false); assert.match(refused.reason, /non-local/);
  const picked = await openJevPick({ system: 's', prompt: 'p', endpoint: 'http://example.com:11434' });
  assert.equal(picked.decided, false); assert.match(picked.reason, /non-local/);
  const adapted = await openJevPick({ system: 's', prompt: 'p', endpoint: 'http://example.com:11434', ask: async () => 'B', agreementCheck: false });
  assert.equal(adapted.decided, true); assert.equal(adapted.letter, 'B');
});
