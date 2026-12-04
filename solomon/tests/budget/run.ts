#!/usr/bin/env tsx
/**
 * EXECUTION BUDGET SUITE
 * Verifies the withBudget utility correctly enforces timeouts
 * and that normal requests complete well within budget.
 *
 * Run: cd server && npm run test:budget
 */
import { initDb }           from '../../server/src/storage/db.js';
import { createTenant }     from '../../server/src/storage/tenants.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';
import { withBudget, DEFAULT_HANDLER_BUDGET_MS } from '../../server/src/utils/budget.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  EXECUTION BUDGET SUITE');
  console.log(`  Handler budget: ${DEFAULT_HANDLER_BUDGET_MS}ms`);
  console.log('═══════════════════════════════════════════════════════════\n');

  initDb();
  createTenant('bud-tenant', 'Budget Tenant', 'standard');

  // ── BUD-01: withBudget utility rejects after timeout ─────────────────────
  {
    let threw = false; let msg = '';
    try {
      await withBudget(50, 'test-timeout', () =>
        new Promise<void>(resolve => setTimeout(resolve, 500))
      );
    } catch (e) {
      threw = true;
      msg = (e as Error).message;
    }
    check('BUD-01 withBudget rejects after timeout',
      threw && msg.includes('Execution budget exceeded'),
      threw ? `threw: "${msg.slice(0,80)}"` : 'Did not throw');
  }

  // ── BUD-02: withBudget resolves if operation completes in time ────────────
  {
    let result: string | null = null;
    try {
      result = await withBudget(1000, 'fast-op', async () => {
        await new Promise(r => setTimeout(r, 10));
        return 'fast-complete';
      });
    } catch (e) {
      result = null;
    }
    check('BUD-02 withBudget resolves for fast operation',
      result === 'fast-complete',
      `result=${result}`);
  }

  // ── BUD-03: Budget error has structured FAIL_CLOSED prefix ───────────────
  {
    let msg = '';
    try {
      await withBudget(1, 'structured-label', () =>
        new Promise<void>(resolve => setTimeout(resolve, 100))
      );
    } catch (e) {
      msg = (e as Error).message;
    }
    check('BUD-03 Budget error has FAIL_CLOSED prefix',
      msg.startsWith('FAIL_CLOSED:') && msg.includes('structured-label'),
      `message="${msg.slice(0,80)}"`);
  }

  // ── BUD-04: Normal decision completes within handler budget ──────────────
  {
    const start = Date.now();
    try {
      const r = await withBudget(DEFAULT_HANDLER_BUDGET_MS, 'test-decision', () =>
        evaluateDecision({
          tenantId: 'bud-tenant', userId: 'bud-user',
          query: 'Should we approve the $15,000 annual software contract renewal?',
          framework: 'procurement', declaredValue: 15_000,
        })
      );
      const ms = Date.now() - start;
      check('BUD-04 Decision completes within 30s budget',
        !!r.decisionId,
        `completed in ${ms}ms — verdict=${r.verdict}`);
    } catch (e) {
      check('BUD-04 Decision within budget', false, (e as Error).message);
    }
  }

  // ── BUD-05: Concurrent budget enforcement ────────────────────────────────
  {
    // Verify that budget enforcement works correctly under concurrency
    const ops = [
      withBudget(50,  'op-timeout', () => new Promise<'ok'>((_,r) => setTimeout(() => r(new Error('FAIL_CLOSED: too slow')), 200))).catch(e => 'timed-out:' + (e as Error).message.includes('budget')),
      withBudget(500, 'op-fast',    async () => { await new Promise(r => setTimeout(r, 10)); return 'ok' as const; }),
    ];
    const [r1, r2] = await Promise.all(ops);
    check('BUD-05 Concurrent: slow op timed out, fast op succeeded',
      r1 === 'timed-out:true' && r2 === 'ok',
      `slow=${r1} fast=${r2}`);
  }

  // ── BUD-06: DEFAULT_HANDLER_BUDGET_MS is 30 seconds ─────────────────────
  check('BUD-06 Default budget is 30,000ms',
    DEFAULT_HANDLER_BUDGET_MS === 30_000,
    `DEFAULT_HANDLER_BUDGET_MS=${DEFAULT_HANDLER_BUDGET_MS}`);

  // ── BUD-07: Invalid budgets fail before starting protected work ──────────
  {
    let starts = 0;
    const messages: string[] = [];
    for (const invalid of [Number.NaN, Number.POSITIVE_INFINITY, 0, -1]) {
      try {
        await withBudget(invalid, 'invalid-budget', async () => {
          starts += 1;
          return 'should-not-run';
        });
      } catch (e) {
        messages.push((e as Error).message);
      }
    }
    check('BUD-07 Invalid budgets fail closed before work starts',
      starts === 0 && messages.length === 4 && messages.every(message => message.startsWith('FAIL_CLOSED: Invalid execution budget')),
      `starts=${starts} rejected=${messages.length}`);
  }

  // ── SUMMARY ───────────────────────────────────────────────────────────────
  const passed = results.filter(r => r.pass).length;
  const failed = results.length - passed;
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  BUDGET: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('═══════════════════════════════════════════════════════════\n');
  if (failed > 0) {
    results.filter(r => !r.pass).forEach(r => console.error(`  ✗ ${r.test}: ${r.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
