#!/usr/bin/env tsx
/**
 * RESEARCH-ROUTE BUDGET SUITE
 *
 * Finding: the conductor's research route (route-dispatch planResearch) ran the SAME grounding engine
 * as the spoken answer-lane but UNBOUNDED. A real "what is the news of the week" turn was measured
 * answering at ~43s (news-fixed-turn-events.json) while the answer-lane capped the identical engine at
 * 18s. C-1 bounds planResearch with the answer-lane's Promise.race/abort pattern.
 *
 * This suite drives the REAL planRoute('research', ...) through the __setResearchEngineForTest seam and
 * asserts: (1) a research engine that never settles (and ignores the abort signal — the worst case)
 * returns an HONEST bounded message within the budget rather than holding the turn or fabricating an
 * answer; (2) a research engine that settles IN budget returns its real summary UNCHANGED (the bound
 * never truncates a fast, legitimate answer). The budget is set tiny via SOLOMON_RESEARCH_ROUTE_BUDGET_MS
 * so the timing assertion is deterministic, hermetic and cheap — no network, no backend restart.
 *
 * Run: SOLOMON_RESEARCH_ROUTE_BUDGET_MS=300 node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/research-route-budget/run.ts
 */
import {
  planRoute,
  __setResearchEngineForTest,
  type RouteDispatchContext,
} from '../../server/src/runtime/route-dispatch.js';
import type { buildGroundedInformationalResult } from '../../server/src/intelligence/informational-engine.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

const BUDGET_MS = Number(process.env.SOLOMON_RESEARCH_ROUTE_BUDGET_MS) || 18_000;

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  RESEARCH-ROUTE BUDGET SUITE');
  console.log('============================================================\n');
  console.log(`  budget in effect: ${BUDGET_MS}ms (set SOLOMON_RESEARCH_ROUTE_BUDGET_MS low for a deterministic run)\n`);

  const ctx: RouteDispatchContext = {
    tenantId: 'research-budget-tenant',
    userId: 'operator-principal-42',
    conversationId: 'research-budget-conv',
    transcript: 'what is the news of the week',
  };

  try {
    // 1) A research engine that NEVER settles (and ignores the abort signal) must not hold the turn:
    //    planResearch races it against the budget and returns an HONEST bounded message.
    __setResearchEngineForTest((() => new Promise(() => { /* never settles */ })) as unknown as typeof buildGroundedInformationalResult);
    const t0 = Date.now();
    const bounded = await planRoute('research', ctx);
    const dt = Date.now() - t0;

    check('hanging research is bounded to ~budget (not the full unbounded reach-out)',
      dt >= BUDGET_MS - 50 && dt < BUDGET_MS + 5_000,
      `returned in ${dt}ms (budget ${BUDGET_MS}ms)`);
    check('bounded result is an ANSWER (turn is not lost)',
      bounded.kind === 'ANSWER', `kind=${bounded.kind}`);
    check('bounded result is HONEST — says research did not settle, never a fabricated answer',
      bounded.kind === 'ANSWER' && /did not settle/i.test(String((bounded as { spoken?: string }).spoken ?? '')),
      bounded.kind === 'ANSWER' ? String((bounded as { spoken?: string }).spoken ?? '').slice(0, 90) : '(not ANSWER)');

    // 2) A research engine that settles IN budget returns its REAL summary unchanged — the bound never
    //    truncates a fast, legitimate answer.
    const REAL = 'The week’s top stories, grounded from five live sources.';
    __setResearchEngineForTest((async () => ({ executiveSummary: REAL })) as unknown as typeof buildGroundedInformationalResult);
    const fast = await planRoute('research', ctx);
    check('an in-budget engine returns its real summary unchanged (no truncation)',
      fast.kind === 'ANSWER' && (fast as { spoken?: string }).spoken === REAL,
      fast.kind === 'ANSWER' ? String((fast as { spoken?: string }).spoken ?? '').slice(0, 90) : `kind=${fast.kind}`);
  } finally {
    __setResearchEngineForTest(null);
  }

  finish();
}

function finish(): void {
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n------------------------------------------------------------');
  console.log(`  research-route-budget ${passed}/${results.length} passed, ${failed} failed`);
  console.log('------------------------------------------------------------\n');
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((err) => { console.error(err); process.exit(1); });
