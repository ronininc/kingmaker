#!/usr/bin/env tsx
// Deterministic classifier proof: strategic business DECISIONS reach the governed
// path; strategy ADVICE, trivia, and casual chatter do NOT. No model.
import assert from 'node:assert/strict';
import { classifyRequestPath, isGovernedRequestPath } from '../../server/src/intelligence/request-path-classifier.js';
import type { DecisionRequest } from '../../contracts/types.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };

const path = (q: string, declaredValue?: number) => classifyRequestPath({ query: q, declaredValue } as DecisionRequest).path;
const governed = (q: string) => isGovernedRequestPath(path(q));

// THE FIX: strategic business decisions now reach the governed decision engine.
check('RPC-01 "should we raise prices?" is a governed operational decision', governed('should we raise prices?') && path('should we raise prices?') === 'OPERATIONAL_DECISION', path('should we raise prices?'));
check('RPC-02 "should we hire another server?" is governed', governed('should we hire another server?'), path('should we hire another server?'));
check('RPC-03 "should we open a second location?" is governed', governed('should we open a second location?'), path('should we open a second location?'));

// GUARDS: advice / trivia / casual must NOT be pulled into the governed path.
check('RPC-04 advice "how do I raise my profit margins this year?" stays non-governed', !governed('how do I raise my profit margins this year?'), path('how do I raise my profit margins this year?'));
check('RPC-05 advice "how do we cut costs?" stays non-governed', !governed('how do we cut costs?'), path('how do we cut costs?'));
check('RPC-06 trivia "what is a profit margin?" stays informational', path('what is a profit margin?') === 'INFORMATIONAL_REFERENCE', path('what is a profit margin?'));
check('RPC-07 casual "what should we eat for dinner tonight?" stays non-governed', !governed('what should we eat for dinner tonight?'), path('what should we eat for dinner tonight?'));

// NON-REGRESSION: an already-governed request stays governed.
check('RPC-08 "should we approve the vendor access request?" stays governed', governed('should we approve the vendor access request?'), path('should we approve the vendor access request?'));

// POSSESSIVE COVERAGE: the operator speaks naturally — "my", "our", bare, and a
// qualifier between the verb and the noun must all reach the decision engine.
// ("should I raise my prices?" was silently answered as a pricing DEFINITION.)
check('RPC-09 "should I raise my prices?" is a governed operational decision', governed('should I raise my prices?') && path('should I raise my prices?') === 'OPERATIONAL_DECISION', path('should I raise my prices?'));
check('RPC-10 "should we lower our prices?" is governed', governed('should we lower our prices?'), path('should we lower our prices?'));
check('RPC-11 "should I cut the price?" is governed', governed('should I cut the price?'), path('should I cut the price?'));
check('RPC-12 "should we raise our product prices?" is governed (qualifier between)', governed('should we raise our product prices?'), path('should we raise our product prices?'));

// The advice-framing guard must still hold with a possessive present.
check('RPC-13 advice "how do I raise my prices?" stays non-governed', !governed('how do I raise my prices?'), path('how do I raise my prices?'));

const failed = results.filter((r) => !r.pass);
console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
assert.equal(failed.length, 0, `classifier checks failed: ${failed.map((r) => r.test).join('; ')}`);
console.log('REQUEST_PATH_CLASSIFIER_PASS\n');
