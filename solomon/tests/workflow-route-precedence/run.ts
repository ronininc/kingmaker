#!/usr/bin/env tsx
// WORKFLOW-ROUTE-PRECEDENCE — the DETERMINISTIC regex router is authoritative for concrete routes.
//
// chooseWorkflowRoute is the precedence between them. The local semantic planner is a small, fast,
// FALLIBLE 0.6b classifier; trusting it to OVERRIDE a concrete regex decision sent clear questions
// to the wrong engine ("best game controller" → crm, "tell me about Oregon" → conversation). So the
// planner may ONLY RESCUE a regex GIVE-UP (unknown/conversation) by supplying a concrete route; it
// can never override or downgrade a concrete regex route. An explicit route with no score still
// rescues a give-up (backward compatibility). (When a genuinely strong planner exists — e.g. NIM —
// a future revision can let it override; the local 0.6b one has not earned that.)

import assert from 'node:assert/strict';
import { chooseWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';

let passed = 0;
function check(label: string, cond: boolean): void {
  assert.ok(cond, `FAIL ${label}`);
  console.log(`PASS ${label}`);
  passed += 1;
}

function main(): void {
  // No plan → the regex route stands.
  check('WRP-01 no semantic route → regex route', chooseWorkflowRoute('question') === 'question');

  // The regex router is AUTHORITATIVE for a concrete route: even a confident plan cannot override it.
  check('WRP-02 a confident plan does NOT override a concrete regex route', chooseWorkflowRoute('question', 'codegen', 0.9) === 'question');

  // The rescue: the regex gave up (unknown/conversation) but a moderate plan understood it.
  check('WRP-03 a moderate plan RESCUES a regex give-up (unknown)', chooseWorkflowRoute('unknown', 'decision', 0.4) === 'decision');
  check('WRP-04 a moderate plan RESCUES a regex give-up (conversation)', chooseWorkflowRoute('conversation', 'crm', 0.4) === 'crm');

  // But a moderate plan does NOT override a CONCRETE regex route (the regex found a real pattern).
  check('WRP-05 a moderate plan does NOT override a concrete regex route', chooseWorkflowRoute('codegen', 'question', 0.4) === 'codegen');

  // Below the rescue bar, even a give-up regex stands (the plan is too uncertain to trust).
  check('WRP-06 a low-confidence plan cannot rescue a give-up', chooseWorkflowRoute('unknown', 'decision', 0.2) === 'unknown');

  // In the rescue band, a give-up plan cannot rescue a give-up regex (nothing gained).
  check('WRP-07 a moderate give-up plan does not rescue a give-up regex', chooseWorkflowRoute('unknown', 'conversation', 0.4) === 'unknown');

  // Explicit override with no score is honored (backward compatibility).
  check('WRP-08 an explicit route with no confidence is honored', chooseWorkflowRoute('unknown', 'research') === 'research');

  // Even a high-confidence plan cannot displace a concrete regex route — the regex stands.
  check('WRP-09 a concrete regex route stands against a confident plan', chooseWorkflowRoute('crm', 'codegen', 0.55) === 'crm');

  console.log(`\nworkflow-route-precedence ${passed}/9`);
  if (passed !== 9) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== WORKFLOW-ROUTE-PRECEDENCE: PASS ===');
}

main();
