#!/usr/bin/env tsx
// VOICE-ROUTE-REALISM — real operator phrasings route to the right engine, not "research".
//
// The narrow keyword patterns kept dropping natural sentences into the answer lane: "throw together
// a quick inventory dashboard", "make an internal tool", "spin up a status page" all became
// research; "who are my follow ups today" (plural) missed CRM; "design a bracket for a motor mount"
// missed Fabrication. This suite is a batch of realistic utterances across every route, so intent
// coverage is measured against how people actually talk rather than assumed.

import assert from 'node:assert/strict';
import { inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';

let passed = 0;
const CASES: Array<[string, string]> = [
  // build / codegen — natural phrasing, qualifiers, varied surface nouns
  ['build me a landing page for my taco truck', 'codegen'],
  ['throw together a quick inventory dashboard', 'codegen'],
  ['make an internal tool to track deliveries', 'codegen'],
  ['spin up a status page for the fleet', 'codegen'],
  // connector — built-in and gap
  ['check my Gmail', 'connector'],
  ['read my Clover orders', 'connector'],
  ['sync my Shopify inventory', 'connector'],
  ['reconcile my QuickBooks invoices', 'connector'],
  // crm — including the plural that missed before
  ['add a new lead named Maria', 'crm'],
  ['who are my follow ups today', 'crm'],
  // research / question
  ['what is the deepest lake in the world', 'question'],
  ['look up the latest on tariffs', 'research'],
  ['how does electrolysis work', 'question'],
  // decision
  ['should I raise my prices', 'decision'],
  // fabrication — including a mechanical part that missed before
  ['fabricate an enclosure for this board', 'fabrication'],
  ['design a bracket for a motor mount', 'fabrication'],
  // create (flat design)
  ['make me a poster for the grand opening', 'create'],
  ['design a logo for my bakery', 'create'],
];

// NEGATIVE guards — utterances that must NOT be captured by the widened vocabulary. The pass-5
// widenings (bare nouns page/tool/store/shop, mechanical "bracket") could over-capture; these pin
// that they don't. "tax bracket"/"tournament bracket" are the regression this caught.
const MUST_NOT: Array<[string, string]> = [
  ['what tax bracket am I in', 'fabrication'],
  ['who won the tournament bracket', 'fabrication'],
  ['mount everest is the tallest', 'fabrication'],
  ['whats on this page', 'codegen'],
  ['read the last page of the report', 'codegen'],
  ['close the store early today', 'codegen'],
  ['hand me that tool', 'codegen'],
];

function main(): void {
  for (const [said, want] of CASES) {
    const got = String(inferWorkflowRoute(said, 'UNKNOWN'));
    assert.equal(got, want, `misroute: "${said}" -> ${got} (want ${want})`);
    console.log(`PASS ${want.padEnd(11)} :: ${said}`);
    passed += 1;
  }
  for (const [said, mustNot] of MUST_NOT) {
    const got = String(inferWorkflowRoute(said, 'UNKNOWN'));
    assert.notEqual(got, mustNot, `over-capture: "${said}" wrongly -> ${got}`);
    console.log(`PASS not-${mustNot.padEnd(7)} :: ${said}`);
    passed += 1;
  }
  const total = CASES.length + MUST_NOT.length;
  console.log(`\nvoice-route-realism ${passed}/${total}`);
  if (passed !== total) { console.error('INCOMPLETE'); process.exit(1); }
  console.log('=== VOICE-ROUTE-REALISM: PASS ===');
}

main();
