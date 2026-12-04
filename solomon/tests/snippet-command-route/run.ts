import assert from 'node:assert/strict';
import { inferWorkflowRouteDetailed, chooseWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';
import { parseSnippetRequest } from '../../server/src/runtime/codegen-snippet.js';

const tasks = [
  'Write me a Node script to measure local decoder startup and resident memory on this Mac. Compare its accelerated mode with CPU-only mode, one process at a time. Read the packaged binary and model without modifying them. Do not restart the live app or load another chat model.',
  'Write me a Node.js script to compare two libraries without installing either',
  'Create a Python script to find open source models in an offline catalog',
  'Write a JavaScript function that evaluates the latest model scores',
  'Generate a Bash script to list packages installed locally',
];
for (const task of tasks) {
  assert.ok(parseSnippetRequest(task), task);
  const inferred = inferWorkflowRouteDetailed(task, 'UNKNOWN');
  assert.equal(inferred.route, 'codegen', task);
  assert.equal(chooseWorkflowRoute(inferred.route, 'research', 0.99, {
    transcript: task, regexReason: inferred.reason,
  }), 'codegen', `semantic override refused: ${task}`);
}
for (const task of [
  'compare open source models for local transcription',
  'find a Node.js library to measure startup time',
  'recommend free tools to write scripts on a Mac',
]) assert.equal(inferWorkflowRouteDetailed(task, 'UNKNOWN').route, 'research', task);
assert.equal(parseSnippetRequest('write a script for my promo video'), null);
assert.equal(parseSnippetRequest('create a CLI that compares models'), null);
console.log('SNIPPET_COMMAND_ROUTE_PASS 5 code tasks; 5 override refusals; 3 discoveries; 2 non-snippets');
