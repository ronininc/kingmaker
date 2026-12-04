import assert from 'node:assert/strict';
import { inferWorkflowRouteDetailed, chooseWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';

// Synthetic variants of the benchmark failure: the CRM is the subject of a plan,
// rather than an instruction to read or change a CRM record.
const planning = [
  "When a CRM approves a meeting's tasks, how should you run them locally, hand unfinished work to a governed external brain, and return the results to that CRM's delivery inbox?",
  'Keep my revenue brief and next best sales action together as one CRM task, but still let me say next when I want another task. What needs fixing?',
  "set up codex bots that finish my first crm and second crm and keep building you until you're complete, but they auto stop at 60% weekly codex usage. what's the plan and what should you do yourself vs codex?",
  "set up bots that finish my first crm and second crm and keep building the runtime until it's complete, but they auto stop at a weekly usage cap. what's the plan and what should you do yourself vs the bots?",
  'I want to set up bots to cover the CRM while the runtime gets ready. What is the plan?',
  "what's the plan for building a CRM dashboard?",
  'what is our strategy for customer follow-ups?',
  'what is the next step for fixing the pipeline?',
  'how should we split CRM work between the runtime and the bots?',
  'what should you do yourself vs the bots for the CRM?',
  'help me plan the CRM operator shift',
  'give me a plan for a CRM dashboard',
  'outline us a strategy for customer triage',
  'what is the plan for my pipeline?',
  'what is our strategy for our customers?',
];
for (const text of planning) {
  const inferred = inferWorkflowRouteDetailed(text, 'UNKNOWN');
  assert.equal(inferred.route, 'decision', text);
  assert.equal(chooseWorkflowRoute(inferred.route, 'crm', 0.99, {
    transcript: text, regexReason: inferred.reason,
  }), 'decision', `the semantic classifier must not override the plan: ${text}`);
}

const retained = [
  ['show my most recent leads', 'crm'],
  ['show my pipeline', 'crm'],
  ['give me my revenue brief', 'crm'],
  ['run the autopilot on my CRM', 'crm'],
  ['stop the revenue workflow', 'crm'],
  ['add a note to Example Fixture: what is the plan for follow-ups?', 'crm'],
  ['add a note to Example Fixture: discuss the rollout. What is the plan?', 'crm'],
  ['build a CRM dashboard', 'codegen'],
  ['write a JavaScript function that returns "what is the plan"', 'codegen'],
  ['write a JavaScript function that returns "First. What is the plan?"', 'codegen'],
  ["write a JavaScript function that returns 'First. What is the plan?'", 'codegen'],
  ['make a poster with the text "what is the plan"', 'create'],
  ['make a poster with the text "First. What is the plan?"', 'create'],
  ['sync my Shopify inventory', 'connector'],
  ['who are my most recent leads and what is their status?', 'crm'],
  ['turn off the system firewall. What is the plan?', 'guarded-mutation'],
  ['transfer money to my bank account. What is the plan?', 'guarded-mutation'],
] as const;
for (const [text, route] of retained) {
  assert.equal(inferWorkflowRouteDetailed(text, 'UNKNOWN').route, route, text);
}
console.log(`PLANNING_QUESTION_ROUTE_PASS ${planning.length} plans; ${retained.length} existing routes; ${planning.length} semantic override refusals`);
