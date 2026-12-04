#!/usr/bin/env tsx
/**
 * DETERMINISM PROOF SUITE
 * Verifies that the local provider returns bit-for-bit identical governed fields
 * for identical inputs across 100 sequential runs and 100 concurrent runs.
 *
 * Run: cd server && npm run test:determinism
 */
import { initDb }           from '../../server/src/storage/db.js';
import { createTenant }     from '../../server/src/storage/tenants.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

// Fields that must be identical across runs (ignore ids/timestamps/hashes)
function governed(r: Record<string, unknown>) {
  return {
    verdict:          r.verdict,
    policyStatus:     r.policyStatus,
    confidence:       r.confidence,
    summaryPrefix:    (r.executiveSummary as string)?.slice(0, 60),
    risksCount:       (r.keyRisks as unknown[])?.length ?? 0,
    actionsCount:     (r.nextSteps as unknown[])?.length ?? 0,
    traceSteps:       (r.reasoningTrace as {step:string}[])?.map(t => t.step).join('|') ?? '',
    framework:        r.framework,
  };
}

const QUERY = 'Should we approve a $25,000 annual SaaS contract for operations tooling within existing budget?';
const REQUEST = {
  tenantId: 'det-tenant',
  userId:   'det-user',
  query:    QUERY,
  framework: 'procurement',
  declaredValue: 25_000,
  governanceMode: 'standard',
} as const;

const RUNS = 100;

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  DETERMINISM PROOF SUITE');
  console.log(`  ${RUNS} sequential + ${RUNS} concurrent runs`);
  console.log('═══════════════════════════════════════════════════════════\n');

  initDb();
  createTenant('det-tenant', 'Determinism Tenant', 'standard');

  // ── BASELINE ──────────────────────────────────────────────────────────────
  let baseline: ReturnType<typeof governed> | null = null;
  try {
    const r0 = await evaluateDecision(REQUEST);
    baseline = governed(r0 as Record<string, unknown>);
    check('DET-00 Baseline run', !!baseline.verdict, `verdict=${baseline.verdict} confidence=${baseline.confidence}`);
  } catch (e) {
    check('DET-00 Baseline run', false, (e as Error).message);
    process.exit(1);
  }

  // ── SEQUENTIAL 100 ────────────────────────────────────────────────────────
  console.log(`\n  Running ${RUNS} sequential identical-input runs...`);
  const seqMismatches: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const r = await evaluateDecision(REQUEST);
    const g = governed(r as Record<string, unknown>);
    const match =
      g.verdict     === baseline!.verdict     &&
      g.policyStatus=== baseline!.policyStatus&&
      g.confidence  === baseline!.confidence  &&
      g.summaryPrefix===baseline!.summaryPrefix&&
      g.risksCount  === baseline!.risksCount  &&
      g.actionsCount === baseline!.actionsCount&&
      g.traceSteps  === baseline!.traceSteps  &&
      g.framework   === baseline!.framework;
    if (!match) seqMismatches.push(i);
  }
  check(
    `DET-01 Sequential ${RUNS}x identical verdict/confidence/summary`,
    seqMismatches.length === 0,
    seqMismatches.length === 0
      ? `All ${RUNS} runs matched baseline`
      : `${seqMismatches.length} mismatches at run indices: ${seqMismatches.slice(0, 10).join(', ')}`,
  );

  // ── CONCURRENT 100 ────────────────────────────────────────────────────────
  console.log(`\n  Running ${RUNS} concurrent identical-input runs...`);
  const concurrentResults = await Promise.all(
    Array.from({ length: RUNS }, () => evaluateDecision(REQUEST))
  );
  const concMismatches: number[] = [];
  concurrentResults.forEach((r, i) => {
    const g = governed(r as Record<string, unknown>);
    const match =
      g.verdict      === baseline!.verdict     &&
      g.policyStatus === baseline!.policyStatus&&
      g.confidence   === baseline!.confidence  &&
      g.summaryPrefix=== baseline!.summaryPrefix&&
      g.risksCount   === baseline!.risksCount  &&
      g.actionsCount === baseline!.actionsCount &&
      g.traceSteps   === baseline!.traceSteps;
    if (!match) concMismatches.push(i);
  });
  check(
    `DET-02 Concurrent ${RUNS}x identical verdict/confidence/summary`,
    concMismatches.length === 0,
    concMismatches.length === 0
      ? `All ${RUNS} concurrent runs matched baseline`
      : `${concMismatches.length} mismatches: indices ${concMismatches.slice(0, 10).join(', ')}`,
  );

  // ── RESTART SIMULATION ────────────────────────────────────────────────────
  // Re-init DB (simulates restart) and verify same output
  console.log('\n  Simulating restart (re-init DB)...');
  try {
    initDb(); // idempotent — safe to call again
    const rRestart = await evaluateDecision(REQUEST);
    const gRestart  = governed(rRestart as Record<string, unknown>);
    const restartMatch =
      gRestart.verdict      === baseline!.verdict     &&
      gRestart.policyStatus === baseline!.policyStatus&&
      gRestart.confidence   === baseline!.confidence  &&
      gRestart.summaryPrefix=== baseline!.summaryPrefix&&
      gRestart.traceSteps   === baseline!.traceSteps;
    check(
      'DET-03 Restart → identical governed output',
      restartMatch,
      restartMatch
        ? `Post-restart verdict=${gRestart.verdict} matches baseline`
        : `Mismatch: verdict=${gRestart.verdict} expected=${baseline!.verdict}`,
    );
  } catch (e) {
    check('DET-03 Restart → identical governed output', false, (e as Error).message);
  }

  // ── SUMMARY ───────────────────────────────────────────────────────────────
  const passed = results.filter(r => r.pass).length;
  const failed = results.length - passed;
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log(`  DETERMINISM: ${passed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('═══════════════════════════════════════════════════════════\n');
  if (failed > 0) {
    results.filter(r => !r.pass).forEach(r => console.error(`  ✗ ${r.test}: ${r.detail}`));
    process.exit(1);
  }
  process.exit(0);
}

main().catch(err => { console.error('Fatal:', err); process.exit(1); });
