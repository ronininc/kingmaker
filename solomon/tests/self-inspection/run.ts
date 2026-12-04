#!/usr/bin/env tsx
/**
 * SELF-INSPECTION (INTROSPECTION ROUTE) SUITE
 * Proves the new voice self-inspection route:
 *   - the detector catches system-diagnostic queries and does NOT steal existing commands
 *   - inferWorkflowRoute routes introspection queries to 'introspection' and leaves other commands unchanged
 *   - the real gap report is read and the right gap is focused for the question
 *   - planRoute('introspection') returns a grounded, NEVER-SILENT answer (engine-report kind)
 *
 * Run: cd server && npm run test:self-inspection
 */
import { initDb } from '../../server/src/storage/db.js';
import { isSelfInspectionRequest, inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';
import { readGapReport, buildSelfInspectionFacts } from '../../server/src/runtime/self-inspection-engine.js';
import { planRoute } from '../../server/src/runtime/route-dispatch.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  SELF-INSPECTION (INTROSPECTION ROUTE) SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');
  initDb();

  // ── SI-01: detector MATCHES system-diagnostic queries ──
  const shouldMatch = ['why is native internet unproven?', "what's blocking the release?", 'read the gap report', "what's the release posture?", 'why did the proof fail?'];
  for (const q of shouldMatch) check(`SI-01 detect "${q}"`, isSelfInspectionRequest(q) === true, String(isSelfInspectionRequest(q)));

  // ── SI-02: detector does NOT steal existing commands / unrelated questions ──
  const shouldReject: Array<[string, string]> = [
    ['build me a status page', 'codegen'],
    ["why is my order failing?", 'business'],
    ["what's the weather today?", 'weather'],
    ["add a lead for Vito's", 'crm'],
    ['make a poster for the taco shop', 'create'],
  ];
  for (const [q] of shouldReject) check(`SI-02 reject "${q}"`, isSelfInspectionRequest(q) === false, String(isSelfInspectionRequest(q)));

  // ── SI-03: inferWorkflowRoute routes introspection, leaves other commands unchanged ──
  check('SI-03a introspection query → introspection', inferWorkflowRoute('why is native internet unproven?', 'UNKNOWN') === 'introspection', inferWorkflowRoute('why is native internet unproven?', 'UNKNOWN'));
  check('SI-03b build command still → codegen', inferWorkflowRoute('build me a dashboard', 'UNKNOWN') === 'codegen', inferWorkflowRoute('build me a dashboard', 'UNKNOWN'));
  check('SI-03c CRM command still → crm', inferWorkflowRoute("add a lead for Vito's", 'UNKNOWN') === 'crm', inferWorkflowRoute("add a lead for Vito's", 'UNKNOWN'));
  check('SI-03d weather still → question', inferWorkflowRoute("what's the weather in Mesa?", 'UNKNOWN') === 'question', inferWorkflowRoute("what's the weather in Mesa?", 'UNKNOWN'));

  // ── SI-04: real gap report is read and the right gap is focused ──
  const report = readGapReport();
  check('SI-04a gap report is readable', !!report && Array.isArray(report.gaps) && report.gaps.length > 0, report ? `posture=${report.posture} gaps=${report.gapCount}` : 'null');
  const facts = buildSelfInspectionFacts('why is native internet unproven?');
  const focusHitsInternet = facts.available && facts.focus.some((g) => /internet/i.test(g.capability));
  check('SI-04b "native internet" focuses the internet gap', focusHitsInternet, facts.focus.map((g) => g.capability).join(','));

  // ── SI-05: planRoute('introspection') returns a grounded, NEVER-SILENT answer ──
  const plan = await planRoute('introspection', { tenantId: 'si-tenant', userId: 'si-user', conversationId: 'si-conv', transcript: 'why is native internet unproven?' });
  const isAnswer = plan.kind === 'ANSWER';
  const spoken = isAnswer ? String((plan as { spoken: string }).spoken) : '';
  check('SI-05a plan is an ANSWER', isAnswer, plan.kind);
  check('SI-05b answer is non-empty (never silent)', spoken.trim().length >= 20, `${spoken.slice(0, 90)}…`);
  check('SI-05c spokenKind is engine-report (grounding-rail exempt)', isAnswer && (plan as { spokenKind?: string }).spokenKind === 'engine-report', isAnswer ? String((plan as { spokenKind?: string }).spokenKind) : 'n/a');

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\n${failed === 0 ? '✓' : '✗'} ${passed}/${results.length} checks passed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
