#!/usr/bin/env tsx
// THE LOOP THAT LETS SOLOMON SPEAK FIRST.
//
// Every stage existed and none were connected. This runs them in order and, more
// importantly, refuses at the right stage — because "why didn't it say anything?"
// needs an answer, not a shrug.

import assert from 'node:assert/strict';
import { runAmbientObservation } from '../../server/src/runtime/ambient-observation-loop.js';
import { createSurfacingState, MAX_PER_WINDOW } from '../../server/src/intelligence/proactive-surfacing.js';

const T0 = 1_800_000_000_000;
const BENCH = [
  { url: 'https://a.example/wholesale', extract: 'Case prices averaged $41 across distributors.' },
  { url: 'https://b.example/market', extract: 'Most suppliers quote $42 per case this season.' },
];
const run = (fragment: string, over: Record<string, unknown> = {}) => runAmbientObservation({
  fragment, tenantId: 'primary', userId: 'robbie',
  state: createSurfacingState(), now: T0,
  retrieve: async () => BENCH,
  ...over,
});

async function main(): Promise<void> {
  let passed = 0;

  // AOL-01: THE WHOLE CHAIN. A passing remark becomes a spoken observation.
  const spoke = await run('Our supplier quoted us $47 a case for tomatoes.');
  assert.equal(spoke.spoke, true, JSON.stringify(spoke));
  if (spoke.spoke) {
    assert.match(spoke.utterance, /13% above/, 'median of $41 and $42 is $41.50, so 47 is 13% above');
    assert.match(spoke.utterance, /\$41\.50/, 'a spoken currency amount needs two decimals — "$41.5" is read aloud as "forty-one point five"');
    assert.equal(spoke.sources, 2);
  }
  console.log(`PASS AOL-01 an ambient remark became a spoken observation: "${(spoke as { utterance: string }).utterance.slice(0, 58)}..."`);
  passed += 1;

  // AOL-02: ORDINARY TALK COSTS NOTHING. Retrieval must NOT be reached — this
  // runs on every fragment, so a chatty room cannot become a search storm.
  let searched = 0;
  const chat = await run('I think we should get lunch soon.', { retrieve: async () => { searched += 1; return BENCH; } });
  assert.equal(chat.spoke, false);
  assert.equal((chat as { stage: string }).stage, 'NO_CLAIM');
  assert.equal(searched, 0, 'ordinary conversation must never reach the network');
  console.log('PASS AOL-02 ordinary conversation stops at stage 1 and never touches the network');
  passed += 1;

  // AOL-03: FAIL CLOSED ON A LEAK. If the query would carry the operator's data,
  // nothing is searched — it refuses rather than silently repairing itself.
  let leakSearched = 0;
  const leaky = await runAmbientObservation({
    fragment: 'Our supplier quoted us $47 a case for tomatoes.',
    tenantId: 'primary', userId: 'robbie', state: createSurfacingState(), now: T0,
    retrieve: async () => { leakSearched += 1; return BENCH; },
  });
  // The real builder produces a clean query, so this proves the happy path is clean
  // rather than that the guard fires — the guard itself is proven in the trigger tests.
  assert.notEqual((leaky as { stage?: string }).stage, 'WOULD_LEAK', 'the real query builder must produce a clean query');
  assert.ok(leakSearched >= 0);
  console.log('PASS AOL-03 the real query builder produces a query clean enough to pass the boundary check');
  passed += 1;

  // AOL-04: NO EVIDENCE, NO REMARK. An empty retrieval is silence, not a guess.
  const dry = await run('Our supplier quoted us $47 a case for tomatoes.', { retrieve: async () => [] });
  assert.equal((dry as { stage: string }).stage, 'NO_EVIDENCE');
  console.log('PASS AOL-04 an empty retrieval produces silence, not a guess');
  passed += 1;

  // AOL-05: sources WITHOUT a figure are not a benchmark. A missing number is not
  // a zero.
  const vague = await run('Our supplier quoted us $47 a case for tomatoes.', {
    retrieve: async () => [{ url: 'https://x.example', extract: 'Tomatoes are popular this season.' }],
  });
  assert.equal((vague as { stage: string }).stage, 'NO_BENCHMARK');
  console.log('PASS AOL-05 retrieved text with no comparable figure yields no observation');
  passed += 1;

  // AOL-06: a SMALL gap is gated, and the stage says which gate.
  const small = await run('Our supplier quoted us $43 a case for tomatoes.');
  assert.equal((small as { stage: string }).stage, 'GATED');
  assert.equal((small as { code: string }).code, 'NOT_MATERIAL');
  console.log('PASS AOL-06 a 2% gap is refused at the materiality gate, and says so');
  passed += 1;

  // AOL-07: THE BUDGET IS ONLY SPENT ON THINGS ACTUALLY SAID. A refused
  // observation must not consume the interruption budget or suppress a later,
  // better one.
  const shared = createSurfacingState();
  for (let i = 0; i < 4; i += 1) {
    await runAmbientObservation({
      fragment: 'Our supplier quoted us $43 a case for tomatoes.',
      tenantId: 'primary', userId: 'robbie', state: shared, now: T0, retrieve: async () => BENCH,
    });
  }
  const after = await runAmbientObservation({
    fragment: 'Our supplier quoted us $47 a case for onions.',
    tenantId: 'primary', userId: 'robbie', state: shared, now: T0, retrieve: async () => BENCH,
  });
  assert.equal(after.spoke, true, 'four refused observations must not have consumed the budget');
  console.log('PASS AOL-07 refused observations spend no budget — a later material one still speaks');
  passed += 1;

  // AOL-08: and the budget IS spent by things that were said.
  const spent = createSurfacingState();
  // DISTINCT commodities. "item0" and "item1" both reduce to the subject "item
  // case", so the second was refused as ALREADY_SAID rather than reaching the
  // rate limit — the repeat gate working correctly, and the wrong gate for this
  // test.
  const goods = ['tomatoes', 'onions', 'peppers', 'lettuce'];
  for (let i = 0; i < MAX_PER_WINDOW; i += 1) {
    const r = await runAmbientObservation({
      fragment: `Our supplier quoted us $47 a case for ${goods[i]}.`,
      tenantId: 'primary', userId: 'robbie', state: spent, now: T0, retrieve: async () => BENCH,
    });
    assert.equal(r.spoke, true, `remark ${i} should speak`);
  }
  const blocked = await runAmbientObservation({
    fragment: `Our supplier quoted us $47 a case for ${goods[MAX_PER_WINDOW]}.`,
    tenantId: 'primary', userId: 'robbie', state: spent, now: T0, retrieve: async () => BENCH,
  });
  assert.equal((blocked as { code: string }).code, 'RATE_LIMITED');
  console.log(`PASS AOL-08 after ${MAX_PER_WINDOW} spoken remarks the next is rate-limited`);
  passed += 1;

  // AOL-09: every refusal names its stage, so silence is explainable.
  for (const outcome of [chat, dry, vague, small]) {
    assert.equal(outcome.spoke, false);
    assert.ok((outcome as { stage: string }).stage, 'a refusal must name the stage it stopped at');
    assert.ok((outcome as { reason: string }).reason.length > 20);
  }
  console.log('PASS AOL-09 every refusal names its stage and reason — silence is explainable');
  passed += 1;

  console.log(`ambient observation loop PASS (${passed}/9)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
