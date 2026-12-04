#!/usr/bin/env tsx
// Proof: a question ASKING FOR A CHOICE reaches the decision engine, whatever nouns it names.
// Measured 2026-09-23 (sbench reasoning run): "Should I host new client restaurant sites on
// Cloudflare Workers or Cloudflare Pages?" routed to codegen on the bare word "cloudflare" and was
// offered a build ("say go ahead and I will build it") instead of an answer. The same shape hit the
// connector lane on "menu" and "stripe". Imperatives must keep their engines.
import assert from 'node:assert/strict';
import { inferWorkflowRoute, isChoiceQuestion } from '../../server/src/runtime/governed-voice-workflow.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };
const route = (q: string) => inferWorkflowRoute(q, 'UNKNOWN');

const decisions = [
  'Should I host new client restaurant sites on Cloudflare Workers or Cloudflare Pages?',
  'should I use Stripe or Square for my restaurant',
  'which is better for a menu site, Workers or Pages?',
  'should we build an app or a website first?',
  'is it worth it to add online ordering to the Lupitas site?',
  'which tool should I use to edit video, CapCut or DaVinci?',
  'should I raise prices',
];
for (const q of decisions) check(`CQ-decision "${q}"`, route(q) === 'decision', route(q));

const keep: Array<[string, string]> = [
  ['deploy the site to cloudflare', 'codegen'],
  ['build a website for Lupitas', 'codegen'],
  ['set up cloudflare for the barquita site', 'codegen'],
  ['should I build the site now?', 'codegen'],
  ['make a poster or a flyer for the grand opening', 'create'],
  ['sync my Shopify inventory', 'connector'],
  ['Who are my most recent leads?', 'crm'],
  ['which customers are new?', 'crm'],
];
for (const [q, want] of keep) check(`CQ-keep "${q}" stays ${want}`, route(q) === want, route(q));

// A bare mention of "cloudflare", "code" or "repository" is not a build (sbench 2026-10-05: "what's the latest on
// Cloudflare Workers pricing" was offered a build). Those nouns build only as the object of an action verb.
for (const q of [
  "what's the latest on Cloudflare Workers pricing",
  'how much does Cloudflare charge for D1',
  "what's the zip code for Lupitas",
  'give me the promo code from the Twoo Sweet flyer',
  'is the ronininc repository private',
]) check(`CQ-bare-noun "${q}" is not a build`, route(q) !== 'codegen', route(q));
for (const q of [
  'push the La Lomita site to cloudflare',
  'write the code for a booking widget',
  'create a repository for the Orosolu CRM',
  'host the Maskadores site on cloudflare',
]) check(`CQ-bare-noun "${q}" stays codegen`, route(q) === 'codegen', route(q));

// The operator's own decision is a decision even when it names a time: "this week" sent it to web search
// (sbench 2026-09-26, "I do not know"). An explicit research verb still keeps research.
for (const [q, want] of [
  ['what should I prioritize this week: finishing the Maskadores launch or pitching CMSC?', 'decision'],
  ['should we raise prices today or wait until next month?', 'decision'],
  ['look up the latest news on Stripe fees', 'research'],
] as const) check(`CQ-decision "${q}" is ${want}`, route(q) === want, route(q));

check('CQ-shape an imperative is never a choice question', !isChoiceQuestion('deploy workers or pages for the site'), '');
check('CQ-shape a bare "should I" with no alternative is not a choice', !isChoiceQuestion('should I build the site now?'), '');

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
assert.equal(failed.length, 0, `choice-question-route checks failed: ${failed.map((r) => r.test).join('; ')}`);
console.log('CHOICE_QUESTION_ROUTE_PASS\n');
