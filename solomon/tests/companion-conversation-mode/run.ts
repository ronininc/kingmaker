#!/usr/bin/env tsx
/**
 * LONG-FORM NO-TASK COMPANION MODE — accept + route + colloquial KB-grounded reply.
 *
 * Proves the companion path is FIRST-CLASS:
 *   1. A no-task conversational turn is CLASSIFIED as companion (invite / reflection /
 *      opinion / topic-chat / about-Solomon), while genuine commands and factual
 *      questions are NOT.
 *   2. inferWorkflowRoute ROUTES a no-task companion turn to the companion path
 *      ('conversation') — including a reflective turn that carries an incidental
 *      "today" that would otherwise be swept into web research — WITHOUT moving any
 *      existing task/question/research route (the regression that matters).
 *   3. composeCompanionReply produces a warm, colloquial reply that requires NO task
 *      and NO confirmation, grounds in the LOCAL knowledge base when hits are provided
 *      (weaving a real title + extract), and NEVER fabricates a source when none are.
 *
 * The KB search is injected, so the whole classify → route → compose loop runs with
 * no vector store.
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/companion-conversation-mode/run.ts
 */
import assert from 'node:assert/strict';
import {
  classifyCompanionTurn,
  isCompanionNoTaskTurn,
  composeCompanionReply,
  routeCompanionTurn,
  type CompanionKnowledgeHit,
} from '../../server/src/runtime/companion-conversation.ts';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.ts';

let passed = 0;
function ok(name: string): void { passed += 1; console.log(`  ok  ${name}`); }

async function main(): Promise<void> {
  // ── 1) Classification: companion turns in, tasks/questions out ────────────────
  const companionTurns: Array<[string, string]> = [
    ["let's just talk for a while", 'companion-invite'],
    ['keep me company', 'companion-invite'],
    ["i've been thinking about the harvest", 'topic-chat'],
    ["let's talk about my grandfather's farm", 'topic-chat'],
    ['i had a rough day', 'reflection'],
    ["i'm feeling a bit lonely today", 'reflection'],
    ['what do you think about jazz', 'opinion'],
    ['tell me about yourself', 'about-solomon'],
  ];
  for (const [said, kind] of companionTurns) {
    const c = classifyCompanionTurn(said);
    assert.equal(c.isCompanion, true, `should be companion: "${said}"`);
    assert.equal(c.kind, kind, `wrong kind for "${said}": got ${c.kind}`);
  }
  ok('CCM-01 clear no-task conversational turns are classified as companion, by kind');

  // Not companion: real commands and factual questions must be left alone.
  const notCompanion = [
    'build a website for the shop',
    'look up the latest news',
    'add a lead to the crm',
    'what is 2 plus 2',
    'what is the tallest mountain in Japan',
    'should i raise prices',
  ];
  for (const said of notCompanion) {
    assert.equal(isCompanionNoTaskTurn(said), false, `must NOT be companion: "${said}"`);
  }
  ok('CCM-02 commands and factual questions are not misclassified as companion');

  // A bare greeting is companion but deliberately NOT claimed by the router hook
  // (so it never steals the comms morning-briefing trigger).
  const hi = classifyCompanionTurn('good morning');
  assert.equal(hi.isCompanion, true);
  assert.equal(hi.kind, 'greeting');
  assert.equal(isCompanionNoTaskTurn('good morning'), false, 'bare greetings are excluded from the router hook');
  ok('CCM-03 a bare greeting is companion but excluded from the router hook (comms trigger preserved)');

  // ── 2) Routing: companion → companion path; existing routes unchanged ─────────
  const companionRouted = [
    "let's just talk for a while",
    "i've been thinking about the harvest",
    'i had a rough day',
    'i\'m feeling a bit lonely today',   // carries "today" — must NOT become research
    'what do you think about jazz',
  ];
  for (const said of companionRouted) {
    assert.equal(inferWorkflowRoute(said, 'UNKNOWN'), 'conversation', `companion turn must route to the companion path: "${said}"`);
  }
  ok('CCM-04 no-task companion turns (even with an incidental "today") route to the companion path');

  // The exact regression that matters: the neighbouring lanes are untouched.
  const unchanged: Array<[string, string]> = [
    ['look up the latest news', 'research'],
    ['what is 2 plus 2', 'question'],
    ['build a website for the shop', 'codegen'],
    ['add a lead to the crm', 'crm'],
    ['should i raise prices', 'decision'],
    ['what is the tallest mountain in Japan', 'question'],
  ];
  for (const [said, want] of unchanged) {
    assert.equal(inferWorkflowRoute(said, 'UNKNOWN'), want, `route moved for "${said}"`);
  }
  ok('CCM-05 research, question, codegen, crm and decision routes are unchanged (no regression)');

  // routeCompanionTurn is the one-call decision helper.
  const decision = routeCompanionTurn("let's just chat");
  assert.equal(decision.route, 'conversation');
  assert.equal(decision.companion, true);
  assert.equal(decision.longForm, true);
  ok('CCM-06 routeCompanionTurn returns the companion path with long-form set');

  // ── 3) Colloquial reply — no task, KB-grounded when hits exist, never fabricated ─
  const kb: CompanionKnowledgeHit[] = [
    { title: 'Autumn harvest notes', text: 'The back field came in heavy this year; the rains held off just long enough.', url: 'local://library/harvest-notes' },
    { title: 'Grandfather on dry farming', text: 'He always said patience beat irrigation on that soil.', url: 'local://library/grandfather' },
  ];
  const grounded = await composeCompanionReply({
    transcript: "i've been thinking about the harvest",
    knowledgeSearch: () => kb,
    speakerName: 'Sam',
  });
  assert.equal(grounded.path, 'companion');
  assert.equal(grounded.requiresTask, false, 'a companion reply requires no task');
  assert.equal(grounded.requiresConfirmation, false, 'a companion reply requires no confirmation');
  assert.equal(grounded.usedKnowledgeBase, true, 'the reply must ground in the local KB when hits are returned');
  assert.ok(grounded.spokenText.includes('Autumn harvest notes'), 'the real KB title must be woven into the reply');
  assert.ok(grounded.spokenText.includes('back field came in heavy'), 'the real KB extract must be woven in, not invented');
  assert.ok(grounded.spokenText.includes('Sam'), 'the recognized speaker is addressed by name (personalize-only)');
  assert.deepEqual(grounded.groundedFrom.map((g) => g.url), ['local://library/harvest-notes', 'local://library/grandfather']);
  assert.match(grounded.disclosure, /nothing left the machine/i);
  ok('CCM-07 a companion reply is colloquial, task-free, and grounded in the local KB (real title+extract+url, never fabricated)');

  // No KB hits → still a warm reply, and NO fabricated source.
  const ungrounded = await composeCompanionReply({ transcript: "let's just talk", knowledgeSearch: () => [] });
  assert.equal(ungrounded.usedKnowledgeBase, false);
  assert.equal(ungrounded.groundedFrom.length, 0, 'no source may be fabricated when the KB returns nothing');
  assert.ok(ungrounded.spokenText.length > 0, 'an ungrounded companion turn is still answered warmly');
  assert.equal(ungrounded.requiresTask, false);
  ok('CCM-08 with no KB hits the companion still converses and fabricates no source');

  // A broken KB search must not crash the companion path.
  const resilient = await composeCompanionReply({ transcript: 'i had a rough day', knowledgeSearch: () => { throw new Error('kb down'); } });
  assert.equal(resilient.usedKnowledgeBase, false);
  assert.ok(resilient.spokenText.length > 0);
  ok('CCM-09 a failing KB search degrades to an ungrounded reply, never a crash');

  console.log(`\ncompanion-conversation-mode PASS (${passed}/9)`);
}

main().catch((error) => { console.error(error instanceof Error ? error.stack : error); process.exit(1); });
