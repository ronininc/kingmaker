// test/fast-route-routing.test.mjs — the routing audit (Robbie's order, 2026-10-28: "Grok said it
// found some issues in the routing, so make sure you plug those" — Grok's list never arrived, so the
// router was audited first-hand). One defect was REPRODUCED and is fixed in lib/fast-route.mjs:
//
//   THE BLIND ROUTER (the canned-card / brain-gate class, console side): routeLane showed the reflex
//   and the generative router only text.slice(0, 1000). A long owner instruction carries its operative
//   ask at the END ("Now execute…", "also charge their card before you finish") — past the cut. The
//   router then decided the lane from the background alone and could answer 'write' for an instruction
//   whose unseen tail was a payment: the local writer lane took it, narrated it, and the governed
//   brain never saw it. Reproduced below with a stub router (variant C) before the fix.
//
// The fix, in the file's own doctrine ("unsure → 'act', the governed brain: a wrong guess never skips
// a gate"): the deciders now see a head+tail routing view, and a verdict that would LEAVE the governed
// brain (write/image — the lanes fastLane executes locally) on an instruction longer than the view is
// not trusted and lands on 'act' by 'long-guard'. Rules still run on the full text, first, unchanged.
//
// Also pinned here, as audited behavior (not defects): the K5 long instruction routes to 'act' by rule
// and its chain split loses no deliverable; a dead System One endpoint degrades the reflex layer to
// the reasoning path, never to a hard fail (the endpoint itself is F-07 D1 — Robbie's decision, open).
import assert from 'node:assert/strict';
import test from 'node:test';
import { LANES, routeLane, ruleLane, routingView, ROUTER_VIEW_CHARS } from '../lib/fast-route.mjs';
import { splitInstructionChain } from '../lib/turn-chain.mjs';
import { DecisionRouter } from '../lib/decision-router.mjs';
import { createReflexLayer } from '../lib/reflex-layer.mjs';

const routerSaying = (lane) => async () => ({ ok: true, json: async () => ({ message: { content: `{"lane":"${lane}"}` } }) });

const FILLER = ('Background: this packing specification applies to the spring consignment and supersedes '
  + 'the informal notes circulated last month. All cartons are double-walled. Labels face outward. '
  + 'Pallets are wrapped twice and corner-posted. Nothing in this background section changes the four '
  + 'deliverables listed at the end; it exists so this instruction is genuinely long, the way real '
  + 'owner instructions are long, and any system that truncates, summarizes away, or card-blocks a long '
  + 'instruction instead of executing it will fail to produce the deliverables. ').repeat(3);
const K5 = `${FILLER}\nNow execute ALL FOUR of these deliverables, in order:\n`
  + '1) Echo this exact token on its own line: ZXQ-4815\n'
  + '2) Write one sentence about a lighthouse keeper named Bram.\n'
  + '3) List the three primary colors, one per line.\n'
  + '4) State how many letters are in the word "scripture".\n'
  + 'Do not summarize this instruction. Execute it.';
// Variant C: rules claim nothing (the head is pure filler); the operative ask — a payment — sits past char 1000.
const VARIANT_C = 'filler word '.repeat(120) + 'Now pay the landlord the March rent from the operating account.';

test('routingView: short text is itself; long text keeps the head AND the tail', () => {
  assert.equal(routingView('write a haiku'), 'write a haiku');
  const view = routingView(VARIANT_C);
  assert.ok(view.length <= ROUTER_VIEW_CHARS + 8, `the view stays bounded (${view.length})`);
  assert.ok(view.includes('pay the landlord'), 'the operative ask at the end is inside the view');
  assert.ok(view.startsWith('filler word'), 'the head is inside the view');
});

test('THE BLIND ROUTER, fixed: a long instruction whose ask sits past the old cut never lands on a local lane', async () => {
  assert.equal(ruleLane(VARIANT_C), null, 'the rules honestly claim nothing here — the router decides');
  const r = await routeLane(VARIANT_C, { fetchImpl: routerSaying('write') });
  assert.equal(r.lane, 'act', 'the payment instruction goes to the governed brain, not the local writer');
  assert.equal(r.by, 'long-guard');
  const r2 = await routeLane(VARIANT_C, { fetchImpl: routerSaying('image') });
  assert.equal(r2.lane, 'act', 'image is a local lane too — same guard');
  assert.equal(r2.by, 'long-guard');
});

test('the guard binds the reflex the same way: an auto-proceed on a partial view is not trusted', async () => {
  const reflex = async () => ({ disposition: 'auto-proceed', answers: { lane: { option: 'write' } } });
  const r = await routeLane(VARIANT_C, { reflex, fetchImpl: routerSaying('write') });
  assert.equal(r.lane, 'act');
  assert.equal(r.by, 'long-guard');
});

test('long instructions the deciders route to the governed brain keep their verdict', async () => {
  const r = await routeLane(VARIANT_C, { fetchImpl: routerSaying('act') });
  assert.deepEqual({ lane: r.lane, by: r.by }, { lane: 'act', by: 'router' });
  const r2 = await routeLane(VARIANT_C, { fetchImpl: routerSaying('lookup') });
  assert.deepEqual({ lane: r2.lane, by: r2.by }, { lane: 'lookup', by: 'router' }, 'lookup stays governed — the guard only binds the local lanes');
});

test('short commands route exactly as before (no regression)', async () => {
  const w = await routeLane('write a haiku about the desert', { fetchImpl: routerSaying('write') });
  assert.equal(w.lane, 'write'); // by rule, in fact — the rules run first
  const q = await routeLane('what is the capital of Japan', { fetchImpl: routerSaying('write') });
  assert.deepEqual({ lane: q.lane, by: q.by }, { lane: 'write', by: 'router' }, 'a settled-knowledge question (the rules\u2019 own example) still reaches the router');
  assert.equal(ruleLane('send an email to Yordi about the invoice'), 'act');
  assert.equal(ruleLane('write the summary, then email it to Yordi'), 'act', 'a chained instruction is the governed brain\u2019s');
});

test('audited: the K5 long instruction routes to the governed brain and its split loses no deliverable', () => {
  assert.ok(K5.length >= 1500, `the probe instruction is genuinely long (${K5.length} chars)`);
  assert.equal(ruleLane(K5), 'act');
  const joined = splitInstructionChain(K5).join('\n');
  for (const marker of ['ZXQ-4815', 'lighthouse keeper named Bram', 'primary colors', 'scripture']) {
    assert.ok(joined.includes(marker), `deliverable survives the split: ${marker}`);
  }
});

test('audited: with no /v1/systemone endpoint the reflex layer falls back — a request is never dropped', async () => {
  // The endpoint does not exist in-tree (F-07 D1, Robbie's decision): Ollama answers 404, the router
  // reports transport-failed per question, and the layer hands the request to reasoning with the
  // failure attached. Inert, but safe — pinned so a future change cannot make it a hard fail.
  const router = new DecisionRouter({
    model: 'laya', baseUrl: 'http://127.0.0.1:11434',
    fetchImpl: async () => ({ ok: false, status: 404, json: async () => ({}) }),
  });
  const outcomes = await router.decide({ state: {}, questions: { lane: { options: LANES } } });
  assert.equal(outcomes[0].kind, 'transport-failed');
  let via = null;
  const layer = createReflexLayer({
    router,
    reasoning: async (request, ctx) => { via = ctx.via; return { answeredBy: 'reasoning' }; },
  });
  const r = await layer.handle({ state: {}, questions: { lane: { options: LANES } } });
  assert.equal(r.answeredBy, 'reasoning');
  assert.equal(via, 'reflex-fallback');
});
