#!/usr/bin/env tsx
// Proof: a single-hop turn is not planned twice. Measured 2026-09-23 (turn-timing): a code-snippet turn spent
// ~60-85s inside planMultiStep generating a snippet with the local coder model, discarded it (a single hop is
// not a chain), then generated it again in the real dispatch. A single hop is now described, not planned; a
// snippet hop inside a real chain is deferred like research/decision.
import assert from 'node:assert/strict';
import { planMultiStep } from '../../server/src/runtime/multi-step-planner.js';

interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail ? ': ' + detail : ''}`); };
const ctx = (transcript: string) => ({ tenantId: 'primary', userId: 'robbie', conversationId: 'c', transcript });

async function main() {
  const t = Date.now();
  const single = await planMultiStep(ctx('Write a JavaScript function that formats a 10-digit US phone number like (602) 396-2995'));
  const ms = Date.now() - t;
  check('SH-01 a single snippet hop is described, not planned (no model run at plan time)', single.multiStep === false && single.hops.length === 1 && single.hops[0]!.route === 'codegen' && single.hops[0]!.plan.kind === 'NONE', JSON.stringify(single.hops.map((h) => [h.route, h.plan.kind])));
  check('SH-02 …and returns in well under a second of model time', ms < 3000, `${ms}ms`);
  const chain = await planMultiStep(ctx('write a javascript function that validates a US zip code and then build a website for the salon'));
  const snippetHop = chain.hops.find((h) => /zip code/i.test(h.segment));
  check('SH-03 in a real chain, the snippet hop is deferred (runs when the chain reaches it)', chain.multiStep === true && !!snippetHop && snippetHop.plan.kind === 'ANSWER' && /when the chain reaches it/.test(snippetHop.proposalSpoken), JSON.stringify(chain.hops.map((h) => [h.route, h.plan.kind, h.segment.slice(0, 40)])));
  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `single-hop checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('SINGLE_HOP_NO_DOUBLE_PLAN_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
