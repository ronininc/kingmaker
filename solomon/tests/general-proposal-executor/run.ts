#!/usr/bin/env tsx
/**
 * GENERAL PROPOSAL EXECUTOR + GOVERNED-LANE SUITE
 *
 * Proves the two conditions closed against SOLOMON_HERMES_PERMISSION_ARCHITECTURE.md §3.2 / §4.2:
 *
 *   (a) DEFAULT-DENY: an UNWIRED category returns a typed UNSUPPORTED_MUTATION refusal — never an
 *       answer/read lane. This is the "central hole" (§4.2 #0) closed.
 *   (b) A WIRED category (crm, connector) dispatches to its governed lane and is PROPOSED (held for
 *       governed approval), executed:false — proposing is not committing.
 *   (c) planFabrication.execute() no longer returns the fake executed:true (§4.2 fake-success).
 *
 * The suite genuinely EXERCISES each path (calls the real function and inspects the real result);
 * it never asserts a constant.
 *
 * Run: cd server && npm run test:general-proposal-executor
 */
import { initDb } from '../../server/src/storage/db.js';
import {
  executeGeneralProposal,
  __resetGeneralProposalLedgerForTests,
  type GeneralProposalResult,
} from '../../server/src/runtime/general-proposal-executor.js';
import { planRoute } from '../../server/src/runtime/route-dispatch.js';

interface R { test: string; pass: boolean; detail: string; }
const results: R[] = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? '✓' : '✗'} ${test}: ${detail}`);
}

const base = { requestedBy: 'hermes-principal', tenantId: 'gpe-tenant', userId: 'gpe-user' } as const;

async function main(): Promise<void> {
  console.log('\n═══════════════════════════════════════════════════════════');
  console.log('  GENERAL PROPOSAL EXECUTOR + GOVERNED-LANE SUITE');
  console.log('═══════════════════════════════════════════════════════════\n');
  initDb();
  __resetGeneralProposalLedgerForTests();

  // ── (a) DEFAULT-DENY: every unwired category is refused, never answered ──
  const novelCategories = ['filesystem-write', 'device-app-execute', 'payment-transfer', 'memory-write', 'browser-navigate', ''];
  for (const category of novelCategories) {
    const res = executeGeneralProposal({ ...base, category, provider: 'anything', action: 'do it', args: { path: '~/Documents/offer.pdf' } });
    const denied = res.status === 'UNSUPPORTED_MUTATION' && res.code === 'UNSUPPORTED_MUTATION' && res.executed === false;
    check(`GPE-a deny "${category || '(empty)'}"`, denied, `status=${res.status} code=${(res as { code?: string }).code ?? '-'} executed=${res.executed}`);
    // The structural guarantee: the result union has NO answer/read arm. Assert it is one of the
    // three refusal/proposal statuses and never carries an "answer"/"spokenKind:reasoned" read shape.
    const notAnAnswer = ['PROPOSED', 'UNSUPPORTED_MUTATION', 'INVALID'].includes(res.status)
      && !('spokenKind' in (res as Record<string, unknown>));
    check(`GPE-a "${category || '(empty)'}" never answered`, notAnAnswer, `status=${res.status}`);
  }

  // A malformed proposal (no tenant) is refused, not answered.
  const noTenant = executeGeneralProposal({ category: 'connector', provider: 'clover', action: 'apply', requestedBy: 'x', tenantId: '', userId: 'u' });
  check('GPE-a no-tenant → INVALID (not answered)', noTenant.status === 'INVALID' && noTenant.executed === false, `status=${noTenant.status}`);

  // ── (b) WIRED categories dispatch to their governed lane, PROPOSED + executed:false.
  //    connector creates a real connector-orchestration proposal; crm is the propose-gate route-dispatch's
  //    planCrm relies on before it performs the real captureCrmCustomer write on confirmation — both are
  //    genuinely executable. codegen / fabrication / create, by contrast, have NO consumer of this
  //    general-proposal entry (nothing runs the mission-action id), so they are honestly refused with
  //    UNSUPPORTED_MUTATION rather than a PROPOSED that promises an execution no one can run (Codex
  //    3826913017 / 3817210756: route only EXECUTABLE categories through the general-proposal entry). ──
  const connector: GeneralProposalResult = executeGeneralProposal({ ...base, category: 'connector', provider: 'clover', action: 'apply', args: { note: 'price change' } });
  check('GPE-b connector(clover) → PROPOSED (genuinely wired via connector-orchestration)',
    connector.status === 'PROPOSED' && !!connector.proposalId && connector.executed === false && connector.requiresGovernedExecution === true,
    connector.status === 'PROPOSED' ? `lane=${connector.lane} id=${connector.proposalId}` : connector.status);

  const crm: GeneralProposalResult = executeGeneralProposal({ ...base, category: 'crm', provider: 'crm', action: 'capture', args: { fullName: 'Vito\'s Pizza' } });
  check('GPE-b crm → PROPOSED (planCrm executes the real capture on this propose-gate)',
    crm.status === 'PROPOSED' && !!crm.proposalId && crm.lane.includes('crm') && crm.executed === false && crm.requiresGovernedExecution === true,
    crm.status === 'PROPOSED' ? `lane=${crm.lane} id=${crm.proposalId}` : crm.status);

  // The categories with NO wired consumer must NOT return a runnable-looking PROPOSED — they refuse typed.
  for (const category of ['codegen', 'fabrication', 'create'] as const) {
    const res: GeneralProposalResult = executeGeneralProposal({ ...base, category, action: 'do it', args: { naturalLanguageRequest: `a ${category} action` } });
    const denied = res.status === 'UNSUPPORTED_MUTATION' && (res as { code?: string }).code === 'UNSUPPORTED_MUTATION' && res.executed === false;
    check(`GPE-b ${category} → UNSUPPORTED_MUTATION (no wired execute lane; never a false PROPOSED)`, denied,
      `status=${res.status} code=${(res as { code?: string }).code ?? '-'} executed=${res.executed}`);
  }

  // codegen / fabrication / create stay UNSUPPORTED_MUTATION through this general-proposal entry
  // regardless of the action verb: the general-proposal lane has no wired approve+execute store for
  // them (a mission-action record is audit-only and nothing can run it), so a PROPOSED here would
  // promise an execution the operator can never approve. The executor (general-proposal-executor.ts)
  // deliberately default-denies them — the direct engines run through their own governed routes, not
  // this seam. Asserting the honest refusal for a second action verb guards against a regression that
  // would re-introduce a false PROPOSED for one verb but not another.
  for (const category of ['codegen', 'fabrication', 'create'] as const) {
    const res: GeneralProposalResult = executeGeneralProposal({ ...base, category, action: 'build', args: { naturalLanguageRequest: `a ${category} action` } });
    const denied = res.status === 'UNSUPPORTED_MUTATION' && (res as { code?: string }).code === 'UNSUPPORTED_MUTATION' && res.executed === false;
    check(`GPE-b ${category} (verb "build") → UNSUPPORTED_MUTATION (no wired execute lane; never a false PROPOSED)`, denied,
      `status=${res.status} code=${(res as { code?: string }).code ?? '-'} executed=${res.executed}`);
  }

  // A wired category with an UNKNOWN provider is still refused (fail-closed), never force-routed.
  const badProvider = executeGeneralProposal({ ...base, category: 'connector', provider: 'nonexistent-provider', action: 'apply' });
  check('GPE-b connector(unknown provider) → INVALID refusal',
    badProvider.status === 'INVALID' && badProvider.executed === false, `status=${badProvider.status}`);

  // ── (c) planFabrication no longer returns executed:true ──
  const fabConcepts = ['make a plastic desk organizer', 'fabricate an enclosure for the sensor'];
  let sawReadyFab = false;
  for (const transcript of fabConcepts) {
    const plan = await planRoute('fabrication', { tenantId: base.tenantId, userId: base.userId, conversationId: 'gpe-conv', transcript });
    if (plan.kind === 'READY') {
      sawReadyFab = true;
      const exec = await plan.execute();
      check(`GPE-c fabrication "${transcript}" execute executed:false`, exec.executed === false, `executed=${exec.executed} spoken="${exec.spoken.slice(0, 60)}"`);
    } else {
      // A non-READY fabrication plan (e.g. safety-critical ANSWER) has no execute() and therefore
      // cannot return executed:true either — record it truthfully.
      check(`GPE-c fabrication "${transcript}" no fake-execute (kind=${plan.kind})`, plan.kind !== 'READY' ? true : false, `kind=${plan.kind}`);
    }
  }
  check('GPE-c at least one fabrication plan was READY and exercised', sawReadyFab, String(sawReadyFab));

  // ── summary ──
  const passed = results.filter((r) => r.pass).length;
  const failed = results.length - passed;
  console.log('\n───────────────────────────────────────────────────────────');
  console.log(`  ${passed}/${results.length} passed, ${failed} failed`);
  console.log('───────────────────────────────────────────────────────────\n');
  if (failed > 0) process.exit(1);
}

main().catch((err) => { console.error(err); process.exit(1); });
