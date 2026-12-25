// The order of every answer: the big model writes it, and only then does the small decision model (Jev) look at it. Jev never
// answers in its place and never holds the turn up.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DecisionRouter } from '../lib/decision-router.mjs';
import { checkedTurn, NO_ANSWER } from '../lib/local-turn.mjs';
import { FLOOR_MODELS, FLOOR_ROLES, MODEL_GB } from '../lib/mac-profiles.mjs';
import { AGAIN, JEV_WITHIN_MS } from '../lib/model-seat.mjs';
import { OPEN_JEV_MODEL } from '../lib/open-jev.mjs';
import { answerDecision, createReflexLayer } from '../lib/reflex-layer.mjs';
import { ollamaStandIn, runKingmaker, wholeConsole } from './helpers/whole-console.mjs';

/** One checked turn: `says` is what the big model writes, try after try; `finds` what Jev thinks of the first one. */
async function turn(says, finds, { jev = true } = {}) {
  const calls = [], sent = []; let n = 0;
  const fetchImpl = async (_url, o) => { const b = JSON.parse(o.body), said = says[n++]; calls.push(b.model); sent.push(b.messages); if (said instanceof Error) throw said; return Response.json({ message: { content: said }, done: true }); };
  const look = { finished: async (question, answer, how) => { calls.push(`jev reads "${answer}"`); assert.equal(question, 'Why?'); assert.deepEqual(how, { by: 'big:9b', within: JEV_WITHIN_MS }); return finds; } };
  return { answer: await checkedTurn('big:9b', 'RULES. Why?', { asked: 'Why?', jev: jev ? look : null, fetchImpl }), calls, sent };
}

test('the big model writes first, then Jev looks at it; a good answer goes out as it was written', async () => {
  const t = await turn(['Because of the sun.'], true);
  assert.equal(t.answer, 'Because of the sun.'); assert.deepEqual(t.calls, ['big:9b', 'jev reads "Because of the sun."']);
  assert.deepEqual((await turn(['Because of the sun.'], false, { jev: false })).calls, ['big:9b'], 'where there is no Jev, the big model answers all the same');
});

test('what is no answer goes back to the same big model once, and its second try is what is said, never a word of Jev\'s', async () => {
  const t = await turn(['I will look into that.', 'Because of the sun.'], false);
  assert.equal(t.answer, 'Because of the sun.'); assert.deepEqual(t.calls, ['big:9b', 'jev reads "I will look into that."', 'big:9b']);
  assert.deepEqual(t.sent[1], [...t.sent[0], { role: 'assistant', content: 'I will look into that.' }, { role: 'user', content: AGAIN }]);
  for (const worse of ['', new Error('out of memory')]) assert.equal((await turn(['I will look into that.', worse], false)).answer, 'I will look into that.', 'a second try that brings nothing changes nothing');
  const empty = await turn(['', 'Because of the sun.'], true);
  assert.equal(empty.answer, 'Because of the sun.'); assert.deepEqual(empty.calls, ['big:9b', 'big:9b'], 'an answer without a word needs no Jev'); assert.deepEqual(empty.sent[1].at(-1), { role: 'user', content: AGAIN }); assert.equal(empty.sent[1].length, 3);
  assert.equal((await turn(['', ''], true)).answer, NO_ANSWER);
});

test('a decision goes the same way: the big model decides and says why, then the small one names the listed answer that comes to', async () => {
  const request = { decision: { state: { text: 'Your invoice is ready to view' }, questions: { mail: { options: ['scam', 'legit'] } } } };
  const decide = async (reply, enabled = true) => {
    const order = [], said = [];
    const router = new DecisionRouter({ model: 'laya', baseUrl: 'http://127.0.0.1:1', fetchImpl: async (_url, o) => { const { state } = JSON.parse(o.body); order.push('laya'); assert.deepEqual(state, { situation: request.decision.state, answer: 'Legit: it names my order.' }); return reply(); } });
    const layer = createReflexLayer({ router, enabled, timeoutMs: 60, reasoning: async () => ({ answeredBy: 'big' }) });
    await answerDecision(request, { layer, big: async (brief) => { order.push('big'); assert.match(brief, /Your invoice is ready/); assert.match(brief, /"scam","legit"/); return 'Legit: it names my order.'; }, say: async (line) => { order.push('said'); said.push(line); } });
    return { order: order.join(' '), said };
  };
  const picks = (scam, legit) => async () => ({ ok: true, json: async () => ({ answers: { mail: { probabilities: { scam, legit } } } }) });
  assert.deepEqual(await decide(picks(0.03, 0.97)), { order: 'big said laya said', said: ['Legit: it names my order.', 'In short: mail: legit (0.97).'] });
  const alone = { order: 'big said laya', said: ['Legit: it names my order.'] };
  for (const [what, reply] of [['unsure', picks(0.25, 0.75)], ['lost', picks(0.5, 0.5)], ['confused', async () => ({ ok: true, json: async () => ({ answers: { mail: { answer: 'well, it depends' } } }) })], ['missing', async () => ({ ok: false, status: 404, json: async () => ({}) })], ['late', () => new Promise(() => {})]]) assert.deepEqual(await decide(reply), alone, `${what}: the big answer stands alone`);
  assert.deepEqual(await decide(picks(0.03, 0.97), false), { order: 'big said', said: alone.said }, 'switched off');
});

// The whole console, with stand-ins for Ollama and the closed engine: who is asked what, and in which order. The big one is
// 2.5 GB here, more than the starter writer and little enough for any machine these tests run on.
const BIG = 'huihui_ai/qwen3-abliterated:8b', ROUTER = FLOOR_ROLES.router, models = () => [{ name: BIG, gb: 2.5 }, ...FLOOR_MODELS.map((name) => ({ name, gb: MODEL_GB[name] })), { name: OPEN_JEV_MODEL, gb: 1.4 }, { name: 'laya:latest', gb: 3.1 }];
const order = (calls) => calls.map((c) => `${c.kind} ${c.model}`), short = (calls) => order(calls.filter((c) => c.kind !== 'trust' && c.kind !== 'next'));

test('in the console: the big model answers, then Jev looks at it; a decision model never takes the seat, not even pinned; nobody waits for Jev', { timeout: 170_000 }, async (t) => {
  const ollama = await ollamaStandIn(t, { models: models() }), bar = await wholeConsole(t, ollama);
  const one = await bar.type('write a haiku about rain');
  assert.deepEqual(one.said, [`Written by ${BIG}.`]); assert.deepEqual(order(one.calls), [`answer ${BIG}`, `trust ${OPEN_JEV_MODEL}`, `trust ${OPEN_JEV_MODEL}`, `check ${OPEN_JEV_MODEL}`]);
  assert.match(one.calls.at(-1).text, /MESSAGE:\nwrite a haiku about rain\n\nREPLY:\nWritten by/);

  ollama.answers = (b) => (b.messages.at(-1).content === AGAIN ? 'Rain on the tin roof.' : 'I will write that for you.'); ollama.judge = (q) => (/REPLY:\nI will/.test(q) ? 'B' : 'A');
  const two = await bar.type('write a haiku about snow');
  assert.deepEqual(two.said, ['Rain on the tin roof.']); assert.deepEqual(short(two.calls), [`answer ${BIG}`, `check ${OPEN_JEV_MODEL}`, `answer ${BIG}`]);

  ollama.answers = (b) => `Written by ${b.model}.`;
  const pinned = await bar.type('write a haiku about wind', { pin: 'laya:latest' });
  assert.deepEqual(pinned.said, [`Written by ${BIG}.`]); assert.deepEqual(short(pinned.calls), [`answer ${BIG}`, `check ${OPEN_JEV_MODEL}`]);
  assert.deepEqual((await bar.type('write a haiku about fog', { pin: ROUTER })).said, [`Written by ${ROUTER}.`], 'a model that writes is the owner\'s to pin');

  let free; ollama.judge = () => new Promise((r) => { free = r; }); // Jev hangs
  const late = await bar.type('write a haiku about ice'); free('B');
  assert.deepEqual(late.said, [`Written by ${BIG}.`]); assert.ok(late.ms < JEV_WITHIN_MS + 5000, `the answer took ${late.ms} ms`);

  ollama.models = ollama.models.filter((m) => m.name === BIG || m.name === 'laya:latest');
  assert.deepEqual((await bar.type('write a haiku about sand')).said, [`Written by ${BIG}.`], 'with no Jev at all the big model answers all the same');
});

test('kingmaker say: the same order', async (t) => {
  const ollama = await ollamaStandIn(t, { models: models(), answers: (b) => (b.messages.at(-1).content === AGAIN ? 'Rain on the tin roof.' : 'I will write that for you.'), judge: () => 'B' });
  const { code, out } = await runKingmaker(t, ['say', 'write a haiku about rain'], ollama);
  assert.equal(code, 0); assert.equal(out, 'Rain on the tin roof.'); assert.deepEqual(short(ollama.calls), [`answer ${BIG}`, `check ${OPEN_JEV_MODEL}`, `answer ${BIG}`]);
  ollama.judge = () => new Promise(() => {}); const t0 = Date.now(); // Jev hangs: the answer comes, and the command ends
  assert.deepEqual(await runKingmaker(t, ['say', 'write a haiku about snow'], ollama), { code: 0, out: 'I will write that for you.' }); assert.ok(Date.now() - t0 < JEV_WITHIN_MS + 15_000);
});
