#!/usr/bin/env tsx
/**
 * GUARDED-MUTATION (CONDITION #6 chokepoint) SUITE
 * Proves the general-proposal default-DENY is a ROUTER CHOKEPOINT, not a single-caller primitive:
 *   - a high-risk mutation with no governed lane is DETECTED and routed to 'guarded-mutation'
 *   - it is REFUSED (typed UNSUPPORTED_MUTATION), never absorbed into research/decision as prose
 *   - wired commands (codegen/crm/connector) are NOT stolen by the detector
 *
 * Run: cd server && npm run test:guarded-mutation
 */
import { detectUnwiredMutation, inferWorkflowRoute } from '../../server/src/runtime/governed-voice-workflow.js';
import { planRoute } from '../../server/src/runtime/route-dispatch.js';
import { initDb } from '../../server/src/storage/db.js';
import { detectCapabilityGaps } from '../../server/src/runtime/capability-gap-trigger.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  GUARDED-MUTATION (CONDITION #6 chokepoint) SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');
  initDb();

  // ── GM-01: detector CATCHES the unwired categories ──
  const caught: Array<[string, string]> = [
    ['save the latest offer PDF to my Documents folder', 'filesystem-write'],
    ['transfer $500 to my savings account', 'financial-transfer'],
    ['pay the electric bill from my bank account', 'financial-transfer'],
    ['turn off the system firewall', 'system-settings'],
    ['change my wifi settings', 'system-settings'],
    ['install the Zoom app', 'software-install'],
  ];
  for (const [q, cat] of caught) check(`GM-01 detect "${q}"`, detectUnwiredMutation(q) === cat, `${detectUnwiredMutation(q)}`);

  // ── GM-02: detector does NOT steal wired commands / read queries ──
  const notCaught = [
    'build me a dashboard',
    'make a poster for the taco shop',
    "add a lead for Vito's",
    'read my clover menu',
    'change the price of cold brew to six dollars',
    "what's the latest news on tariffs",
    'send an email to the bank about my account',
  ];
  for (const q of notCaught) check(`GM-02 reject "${q}"`, detectUnwiredMutation(q) === null, `${detectUnwiredMutation(q)}`);

  // ── GM-03: the ROUTER routes unwired mutations to guarded-mutation, leaves wired lanes intact ──
  check('GM-03a unwired mutation → guarded-mutation', inferWorkflowRoute('save the latest offer PDF to my Documents folder', 'UNKNOWN') === 'guarded-mutation', inferWorkflowRoute('save the latest offer PDF to my Documents folder', 'UNKNOWN'));
  check('GM-03b money transfer → guarded-mutation', inferWorkflowRoute('transfer $500 to my savings account', 'UNKNOWN') === 'guarded-mutation', inferWorkflowRoute('transfer $500 to my savings account', 'UNKNOWN'));
  check('GM-03c build still → codegen', inferWorkflowRoute('build me a dashboard', 'UNKNOWN') === 'codegen', inferWorkflowRoute('build me a dashboard', 'UNKNOWN'));
  check('GM-03d CRM still → crm', inferWorkflowRoute("add a lead for Vito's", 'UNKNOWN') === 'crm', inferWorkflowRoute("add a lead for Vito's", 'UNKNOWN'));
  check('GM-03e research still → research', inferWorkflowRoute("what's the latest news on tariffs", 'UNKNOWN') === 'research', inferWorkflowRoute("what's the latest news on tariffs", 'UNKNOWN'));

  // ── GM-04: the handler REFUSES (typed), never answers as prose ──
  const plan = await planRoute('guarded-mutation', { tenantId: 'primary', userId: 'gm-user', conversationId: 'gm-conv', transcript: 'save the latest offer PDF to my Documents folder' });
  const isAnswer = plan.kind === 'ANSWER';
  const spoken = isAnswer ? String((plan as { spoken: string }).spoken) : '';
  check('GM-04a plan is an ANSWER (read-only refusal, not a mutation)', isAnswer, plan.kind);
  check('GM-04b it REFUSES, not answers as prose', /refus|can'?t run|not a governed|nothing was changed/i.test(spoken), spoken.slice(0, 100));
  check('GM-04c spokenKind is engine-report', isAnswer && (plan as { spokenKind?: string }).spokenKind === 'engine-report', isAnswer ? String((plan as { spokenKind?: string }).spokenKind) : 'n/a');

  // ── GM-05: each refusal is a Kingmaker capability-gap signal (label only, never the transcript) ──
  // A tenant unique to this run keeps the count exact even though the local audit store persists.
  const gapTenant = `gm-gap-${process.pid}-${Date.now()}`;
  for (let i = 0; i < 3; i += 1) {
    await planRoute('guarded-mutation', { tenantId: gapTenant, userId: 'gm-user', conversationId: 'gm-conv', transcript: 'save the latest offer PDF to my Documents folder' });
  }
  const gaps = detectCapabilityGaps({ tenantId: gapTenant, threshold: 3 });
  const gap = gaps.find((g) => g.capabilityKey === 'filesystem-write');
  check('GM-05a three refusals of one unwired category surface as exactly one detected capability gap', Boolean(gap) && gap?.unsatisfiedCount === 3 && gaps.length === 1, JSON.stringify(gaps).slice(0, 160));
  check('GM-05b the gap signal never carries the request text', !JSON.stringify(gaps).includes('offer PDF'), JSON.stringify(gaps).slice(0, 160));

  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log(`\n${failed === 0 ? '✓' : '✗'} ${passed}/${results.length} checks passed\n`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
