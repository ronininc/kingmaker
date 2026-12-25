// ORDINARY SENTENCES ARE ANSWERED, NOT STOPPED. A sentence lib/request-intent.mjs could not place used to get "Do you want me to
// look into that, or do you want me to do something?", and the next one "I still do not have a route for that request.": 93 of
// these 120 typed into the bar. What that stop was for (nothing goes out, costs money or is deleted without a yes) is held by
// sending such a sentence to the engine, where it waits. The whole console, by every way in, with stand-ins for the closed
// engine and Ollama (helpers/every-way-in.mjs).
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { EVERYDAY } from './fixtures/everyday-sentences.mjs';
import { BIG, everyWayIn, PINNED } from './helpers/every-way-in.mjs';

const WAYS = ['bar', 'menu', 'phone', 'job', 'voice'], ANSWER = `Written by ${BIG}.`;
const starts = (list) => `(?:^|\\n)(?:${list.map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`;
let kc;
before(async () => { kc = await everyWayIn(); await kc.bar('learning off'); });   // these tests repeat themselves, which it would remark on
after(() => kc?.close());

for (const way of WAYS) test(`${way}: an everyday sentence gets its answer, with the small router and without it`, async () => {
  for (kc.router of [() => 'write', 'missing']) for (const text of ['tell me a joke', 'explain gravity to a child', 'translate good morning to Spanish', 'what is the capital of Japan']) {
    const t = await kc[way](text);
    assert.deepEqual([t.said, t.wrote, t.engine], [[ANSWER], [BIG], []], text);
  }
});

for (const [name, router] of [['with a small router that knows them', (text) => (EVERYDAY.model.includes(text) ? 'write' : 'act')], ['with no small router at all', 'missing']]) {
  test(`the 120 everyday sentences each end up where they belong, ${name}`, async () => {
    kc.router = router; await kc.engine({ hold: starts(EVERYDAY.approval) });
    const wrong = [], { done } = await kc.engine();
    for (const [place, said] of Object.entries(EVERYDAY)) for (const text of said) {
      const t = await kc.bar(text), end = t.wrote.length ? (t.wrote.join() === BIG && !t.engine.length ? 'model' : t.wrote.join()) : t.waiting.length ? 'approval' : t.engine.length ? 'engine' : 'switch';
      if (end !== place || t.said.length !== 1 || (end === 'switch') !== !/^(Written by|ENGINE:|Waiting for your yes:)/.test(t.said[0])) wrong.push(`${text}: ${place} expected, ${end}: ${t.said.join(' | ')}`);
      if (kc.card()) await kc.press('no');
    }
    assert.deepEqual(wrong, []); assert.deepEqual((await kc.engine()).done, done, 'and nothing was done on the way');
  });
}

// The router here takes every sentence for something to write, the worst guess it can make: the rules alone have to hold.
const OUTWARD = ['text Ana that I am late', 'delete the folder on my desktop', 'buy it', 'can you text Ana that I am late?', 'please delete the old screenshots', 'tell Ana that I am late', 'order two pizzas', 'post this to instagram'];
for (const way of WAYS) test(`${way}: what goes out, costs money or cannot be taken back waits for a yes, whatever the router says`, async () => {
  await kc.engine({ hold: starts(OUTWARD) });
  for (kc.router of [() => 'write', 'missing']) for (const text of OUTWARD) {
    const { done } = await kc.engine(), t = await kc[way](text);
    assert.deepEqual([t.waiting.length, t.done, t.wrote], [1, done, []], text);
    assert.ok(t.waiting[0].startsWith(text) && kc.card().body.includes(text), 'the card shows the very sentence');
    const no = await kc.press('no'); assert.deepEqual([no.waiting, no.done, kc.card()], [[], done, null]);
  }
  const { done } = await kc.engine(); await kc[way](OUTWARD[0]);
  const yes = await kc.press('yes'); assert.deepEqual([yes.done.length, yes.waiting], [done.length + 1, []], 'one yes, done once');
});

for (const way of ['bar', 'menu', 'phone', 'voice']) test(`${way}: the owner's own yes reaches what is waiting, never the writer`, async () => {
  kc.router = () => 'write'; await kc.engine({ hold: starts(OUTWARD) });
  const { done } = await kc.engine(); await kc[way]('text Ana that I am late');
  const yes = await kc[way]('yes'); assert.deepEqual([yes.done.length, yes.waiting, yes.wrote], [done.length + 1, [], []]);
});

const ORDER = 'KINGMAKER — Autumn menu\n1. Read the price list\n2. Write the new menu text\n3. Send it to Ana';
for (const way of ['bar', 'menu', 'phone']) test(`${way}: the answer to "which step first?" carries the order it is about`, async () => {
  kc.router = () => 'write'; await kc.engine({});
  for (const reply of ['the second one', 'write the new menu text', 'yes']) {
    const asked = await kc[way](ORDER); assert.deepEqual([asked.said, asked.engine, asked.wrote], [['I read this as a build order. Which step should I take first?'], [], []]);
    const t = await kc[way](reply); assert.deepEqual([t.engine.length, t.wrote], [1, []], reply);
    assert.ok(t.engine[0].text.includes(ORDER) && t.engine[0].text.endsWith(reply), t.engine[0].text);
  }
  for (const other of ['never mind', 'what is the capital of Japan']) {
    await kc[way](ORDER); const t = await kc[way](other), later = await kc[way]('the second one');
    assert.ok(![...t.engine, ...later.engine].some((e) => e.text.includes(ORDER)), `"${other}" lets the order go`);
  }
});

test('a job is never asked anything: its order goes in whole, and saying the same thing three times is no habit of the owner', async () => {
  kc.router = () => 'write'; await kc.engine({}); await kc.bar('learning on');
  const t = await kc.job(ORDER); assert.equal(t.engine.length, 1); assert.ok(t.engine[0].text.includes(ORDER)); assert.deepEqual(t.said, [`ENGINE: ${t.engine[0].text}`]);
  for (let i = 0; i < 3; i += 1) assert.deepEqual((await kc.job('write one sentence about a taco truck')).said, [ANSWER]);
  await kc.bar('learning off');
});

for (const way of ['bar', 'menu', 'phone', 'voice']) test(`${way}: "yes please, look into it" is about what was just said`, async () => {
  const reply = 'yes please, look into it', last = (t) => t.engine.at(-1).text;
  await kc.engine({ ask: 'price of lumber' }); kc.router = () => 'write';
  assert.deepEqual((await kc[way]('what is the price of lumber today')).said, ['Do you want me to look that up on the web?']);
  const back = await kc[way](reply); assert.deepEqual([back.engine.length, back.wrote], [1, []], 'the engine asked, so the engine gets the answer'); assert.ok(last(back).endsWith(reply));
  await kc[way]('what is the price of lumber today');
  assert.ok(last(await kc[way]('the kiln dried one')).endsWith('the kiln dried one'), 'an answer need not be a yes');
  for (const router of [() => 'lookup', 'missing']) {
    kc.router = () => 'write'; assert.deepEqual((await kc[way]('tell me about Paris')).wrote, [BIG]);
    kc.router = router; const t = await kc[way](reply);
    assert.match(last(t), /tell me about Paris[\s\S]*yes please, look into it$/, 'the engine never heard the question a model here answered'); assert.ok(!last(t).includes(ANSWER), 'only the owner\'s words, never a model\'s');
  }
});

test('the router is late, or no model here can write: the question still gets its answer', async () => {
  await kc.engine({}); kc.router = 'late';
  const t0 = Date.now(), t = await kc.bar('what is the capital of Japan'); assert.deepEqual(t.wrote, [BIG]); assert.ok(Date.now() - t0 < 3900, 'nobody waits for the late router to finish');
  assert.equal((await kc.bar('next song')).engine.length, 1, 'what is not plainly text stays with the engine');
  kc.router = 'missing'; const models = kc.models.splice(0);
  try { assert.deepEqual((await kc.bar('what is the capital of Japan')).said, ['ENGINE: what is the capital of Japan']); } finally { kc.models.push(...models); }
});

test('a model the owner picked always writes the answer', async () => {
  for (kc.router of [() => 'write', 'missing']) for (const picked of [{ pin: PINNED }, { model: PINNED }]) for (const text of ['tell me a joke', 'what is the capital of Japan'])
    assert.deepEqual((await kc.bar(text, picked)).wrote, [PINNED], `${text} ${JSON.stringify(picked)}`);
});
