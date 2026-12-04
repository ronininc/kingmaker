#!/usr/bin/env tsx
// AN INTERVIEW THAT SURVIVES ACROSS TURNS, AND AN OPERATOR WHO CAN CHANGE THEIR
// MIND MID-SENTENCE.
//
// ES-06 is the one that matters. Interrupting means "you have this wrong", and
// the wrong premise has been shaping every question since it was set — so a
// correction applies to the WHOLE goal, not the next answer.

import assert from 'node:assert/strict';
import { loadEnvironment } from '../../server/src/config/load-env.js';
loadEnvironment();
import {
  detectElicitationIntent, startElicitation, answerCurrent, applyCorrection,
} from '../../server/src/runtime/elicitation-session.js';

const GUIDE = [
  { url: 'https://a.example/guide', extract: 'Every restaurant site must include your opening hours and a phone number. Should have photos. Home, Menu, About and Contact are the standard pages.' },
  { url: 'https://b.example/best', extract: 'Make sure you include reviews. Needs a clear call-to-action. Must be mobile responsive.' },
];
const retrieve = async () => GUIDE;
const ctx = { tenantId: 'primary', userId: 'robbie', retrieve };

async function main(): Promise<void> {
  let passed = 0;

  // ES-01: a BUILD intent starts an interview; a QUESTION does not.
  assert.ok(detectElicitationIntent("we're building a website today"), 'a build request must start a session');
  assert.equal(detectElicitationIntent('how do I build a website?'), null, 'a question wants an answer, not nine questions');
  assert.equal(detectElicitationIntent('what should a website have'), null);
  assert.equal(detectElicitationIntent('the weather is nice'), null);
  const intent = detectElicitationIntent("let's build a website for the restaurant")!;
  assert.equal(intent.deliverable, 'website');
  console.log('PASS ES-01 a build request starts an interview; "how do I build a website?" does not');
  passed += 1;

  // ES-02: it arrives having ALREADY DONE THE READING.
  const { session, opening } = await startElicitation({
    sessionId: 's1', intent, forWhom: 'restaurant', ...ctx,
    connected: { business_name: 'Twin Cafe', contact: '201-555-0100', hours: 'Mon-Sat 7-3', offering: '22 items' },
  });
  assert.match(opening.say, /I already have \d+ of the details/);
  assert.ok(session.researched.pages, 'research should have answered the pages slot without asking');
  assert.match(session.researched.pages!, /Home/);
  console.log(`PASS ES-02 it opens having researched: pages filled as "${session.researched.pages}"`);
  passed += 1;

  // ES-03: it asks the OPERATOR-only things, never what it already holds.
  assert.ok(opening.awaitingSlotId, 'it must be waiting on something');
  assert.equal(opening.awaitingSlotId, 'purpose', 'purpose first — everything follows from it');
  console.log(`PASS ES-03 first question is "${opening.awaitingSlotId}", not anything Clover already answered`);
  passed += 1;

  // ES-04: an answer is recorded against the slot ASKED, not guessed from content.
  const r1 = answerCurrent(session, 'bring in more catering bookings');
  assert.equal(session.answers.purpose, 'bring in more catering bookings');
  assert.notEqual(r1.awaitingSlotId, 'purpose', 'it must move on');
  console.log(`PASS ES-04 the answer landed on the asked slot; next question is "${r1.awaitingSlotId}"`);
  passed += 1;

  // ES-05: it works toward readiness rather than wandering.
  let turn = r1;
  for (let i = 0; i < 8 && turn.awaitingSlotId; i += 1) turn = answerCurrent(session, 'answered');
  assert.equal(turn.readyToBuild, true, 'answering every blocking question must reach readiness');
  assert.match(turn.say, /I can start building/);
  console.log('PASS ES-05 answering the blocking questions reaches "I can start building"');
  passed += 1;

  // ES-06: THE INTERRUPT. A correction re-scopes the WHOLE session.
  const fresh = await startElicitation({ sessionId: 's2', intent, forWhom: 'restaurant', ...ctx });
  answerCurrent(fresh.session, 'sell more dinners');
  const beforeGoal = fresh.session.goal;
  const beforeResearch = { ...fresh.session.researched };
  assert.ok(Object.keys(beforeResearch).length > 0, 'precondition: research was done for the restaurant');

  const corrected = await applyCorrection(
    fresh.session, 'actually this is for the catering side, not the restaurant', ctx);
  assert.ok(corrected.corrected, 'the turn must report itself as a correction');
  assert.notEqual(fresh.session.goal, beforeGoal, 'the GOAL moves, not just the next answer');
  // "catering", not "catering side" — the trailing noun is stripped deliberately,
  // because "catering website essential elements" is a better lookup than
  // "catering side website essential elements". The scope feeds a search query.
  assert.equal(fresh.session.forWhom, 'catering', `re-scoped to "${fresh.session.forWhom}"`);
  assert.ok(corrected.corrected!.dropped.length > 0, 'research done for the old scope must be dropped');
  assert.match(corrected.say, /catering/);
  console.log(`PASS ES-06 an interrupt re-scoped the whole session and dropped ${corrected.corrected!.dropped.length} stale item(s)`);
  passed += 1;

  // ES-07: it KEEPS what the operator said. Making them repeat their answers for
  // changing the subject is how people learn not to correct things.
  assert.equal(fresh.session.answers.purpose, 'sell more dinners',
    'an operator answer whose slot still exists must survive a re-scope');
  console.log('PASS ES-07 operator answers survive the correction where the slot still exists');
  passed += 1;

  // ES-08: the correction is RECORDED, so the operator can see how the goal moved
  // and catch a misread one here rather than in the finished artifact.
  assert.equal(fresh.session.corrections.length, 1);
  assert.equal(fresh.session.corrections[0]!.from, beforeGoal);
  assert.match(fresh.session.corrections[0]!.to, /catering/);
  console.log('PASS ES-08 the correction is logged with what it moved from and to');
  passed += 1;

  // ES-09: a correction that does NOT re-scope still updates the goal without
  // throwing away work.
  const minor = await applyCorrection(fresh.session, 'make it feel more upmarket', ctx);
  assert.equal(minor.corrected!.dropped.length, 0, 'a tone change must not discard research');
  assert.equal(fresh.session.answers.purpose, 'sell more dinners', 'nor answers');
  assert.match(minor.say, /updated the goal/);
  console.log('PASS ES-09 a correction with no change of scope updates the goal and discards nothing');
  passed += 1;

  // ES-10: FAILS SOFT. No research still holds the interview — refusing to talk
  // because a lookup failed would punish the operator for a network problem.
  const offline = await startElicitation({ sessionId: 's3', intent, ...ctx, retrieve: async () => [] });
  assert.ok(offline.opening.awaitingSlotId, 'it must still ask questions with no research');
  assert.equal(Object.keys(offline.session.researched).length, 0);
  console.log('PASS ES-10 with no research it still runs the interview, on the preset alone');
  passed += 1;

  // ES-11: BUILD FIRST (operator decision 2026-09-27). The opening is never a wall ("I need N things
  // … then I can build it"); a name the operator said is recorded as THEIR answer; the builder is
  // handed visible placeholder markers for the rest; and "I've started" is said ONLY when the caller
  // actually dispatched the build.
  const cmd = detectElicitationIntent('Make me a website for a taco shop called Taco Loco')!;
  const declared = await startElicitation({ sessionId: 's4', intent: cmd, ...ctx, retrieve: async () => [] });
  assert.doesNotMatch(declared.opening.say, /I need \d+ things?|then I can build it/);
  assert.doesNotMatch(declared.opening.say, /I've started/, 'no dispatched build → no claim that one is running');
  assert.equal(declared.opening.buildStarted, false);
  assert.equal(declared.session.answers.business_name, 'Taco Loco', 'the name in the request is the operator\'s own answer');
  assert.ok(declared.opening.placeholders?.includes('[TO CONFIRM: hours]'));
  assert.ok(!declared.opening.placeholders?.some((p) => /business name/.test(p)), 'a fact the operator gave is never a placeholder');
  assert.match(String(declared.opening.builderInstruction), /business name: Taco Loco/);
  const started = await startElicitation({ sessionId: 's5', intent: cmd, ...ctx, retrieve: async () => [], buildStarted: true });
  assert.equal(started.opening.buildStarted, true);
  assert.match(started.opening.say, /^I've started building it/);
  assert.equal(started.opening.awaitingSlotId, 'purpose', 'the first question rides alongside the started build');
  // The route: a complete imperative build command is NOT held behind the interview (handled:false →
  // the governed turn builds it); a declaration with nothing to build yet still opens the interview.
  const { isBuildStartCommand } = await import('../../server/src/routes/elicitation.js');
  assert.equal(isBuildStartCommand('Make me a website for a taco shop called Taco Loco'), true);
  assert.equal(isBuildStartCommand('Design a logo for Ronin Inc'), true);
  assert.equal(isBuildStartCommand("we're building a website today"), false);
  assert.equal(isBuildStartCommand('how do I build a website?'), false);
  console.log(`PASS ES-11 build first: no wall, operator's own name kept, placeholders handed to the builder — "${started.opening.say.slice(0, 90)}…"`);
  passed += 1;

  console.log(`elicitation session PASS (${passed}/11)`);
}
main().catch((e) => { console.error(e instanceof Error ? e.stack : e); process.exit(1); });
