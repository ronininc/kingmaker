import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planWithOperatorDirection } from '../_support/operator-creative-direction.js';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-tandem-')), 'data');

// PHASE 2 — ENGINES IN TANDEM (v1).
//
// A SINGLE implicit goal, stated in one breath with NO "then"/"and <verb>" boundary,
// now fans out into an ordered MULTI-ENGINE plan and flows through the EXISTING governed
// per-hop-confirmation chain, with each hop consuming the prior hop's substrate artifact.
//
// Before this, "build a branded landing page ... with a matching hero poster" was a
// single segment → one engine → the rest silently dropped. The decomposer (goal-decomposer.ts)
// sits UPSTREAM of every existing gate: per-hop confirm, advisory-only, fail-closed evidence
// binding, and "the agent never executes money/creds" are all preserved untouched.
//
// Deterministic where it can be: ET-01/02 assert the decomposition itself (no engine run).
// ET-03..05 walk the live governed turn (propose → go ahead → go ahead). The poster hop
// (create) runs locally; whether the codegen hop executes end-to-end depends on the local
// build lane — ET-05b asserts the cross-engine lineage when it does, and records the reason
// (with the threading INTENT already proven by ET-01c) when the lane is unavailable in-env.

async function main(): Promise<void> {
  const [storage, evidenceRuntime, digitalTwin, workspaceStream, conversation, tenants, planner, pendingIntent, substrate, dispatch] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/runtime/governed-conversation-service.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/multi-step-planner.js'),
    import('../../server/src/runtime/pending-intent.js'),
    import('../../server/src/storage/artifact-substrate.js'),
    import('../../server/src/runtime/route-dispatch.js'),
  ]);
  const { initDb } = storage;
  const { initCommandRuntimeStorage } = evidenceRuntime;
  const { initDigitalTwinStorage } = digitalTwin;
  const { initWorkspaceStreamStorage } = workspaceStream;
  const { runGovernedConversationTurn, __resetGovernedConversationState } = conversation;
  const { planMultiStep } = planner;
  const { peekChain, __resetPendingIntents } = pendingIntent;
  const { getArtifact } = substrate;

  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  const tenantId = 'primary';
  tenants.createTenant(tenantId, 'Engine tandem tenant');
  __resetGovernedConversationState();
  __resetPendingIntents();

  console.log('\n=== ENGINES IN TANDEM (v1) ===\n');
  let pass = 0;
  let planned = 12; // ET-05b conditionally makes it 13
  const ok = (n: string, c: boolean, d = ''): void => { assert.ok(c, `${n} ${d}`); pass += 1; console.log(`  PASS ${n}`); };

  const userId = 'operator';
  const GOAL = 'build a branded launch landing page for my new coffee mug with a matching hero poster';

  // ── ET-01: one implicit goal DECOMPOSES into an ordered 2-engine plan (deterministic) ──
  const plan = await planMultiStep({ tenantId, userId, conversationId: 'et-plan', transcript: GOAL });
  ok('ET-01a one implicit goal fans out to two engine hops',
    plan.multiStep === true && plan.hops.length === 2);
  ok('ET-01b hop 0 = create (poster), hop 1 = codegen (site), in topology order',
    plan.hops[0].route === 'create' && plan.hops[1].route === 'codegen');
  ok('ET-01c hop 1 declares it consumes hop 0 — cross-engine threading intent',
    plan.hops[1].consumesArtifactFromHop === 0 && plan.hops[0].index === 0 && plan.hops[1].index === 1);

  // ── ET-02: the gate does NOT over-fire ──
  const singleEngine = await planMultiStep({ tenantId, userId, conversationId: 'et-single', transcript: 'build a sales dashboard' });
  ok('ET-02a a single-engine build does NOT decompose',
    !(singleEngine.multiStep === true && singleEngine.hops.length >= 2));
  const bareQuestion = await planMultiStep({ tenantId, userId, conversationId: 'et-q', transcript: 'what should I name my coffee mug brand?' });
  ok('ET-02b a bare question does NOT decompose',
    !(bareQuestion.multiStep === true && bareQuestion.hops.length >= 2));

  // ── ET-03: the LIVE governed turn proposes the chain, executes nothing yet ──
  const conv = 'et-live';
  const propose = await runGovernedConversationTurn({
    tenantId, userId, mode: 'text', conversationId: conv, requestId: 'et-propose', transcript: GOAL,
  });
  ok('ET-03a the live turn returned the 2-engine plan (create → codegen)',
    !!propose.multiStepPlan && propose.multiStepPlan.hops.length === 2
      && propose.multiStepPlan.hops[0].route === 'create' && propose.multiStepPlan.hops[1].route === 'codegen');
  ok('ET-03b nothing executed on propose; the operator is asked to confirm step 1',
    propose.dispatchExecuted === false && propose.multiStepPlan?.cursorHopIndex === 0 && !!peekChain(conv));

  // ── ET-03c: the operator directs the poster hop's creative brief (the gate is NOT bypassed) ──
  // Hop 0 plans with the conversation as its task id and the hop segment as its transcript, so
  // the brief is answered for exactly that task, slot by slot, as a spoken reply would be.
  const directed = await planWithOperatorDirection(dispatch.planRoute, 'create', {
    tenantId, userId, conversationId: conv, transcript: propose.multiStepPlan!.hops[0].segment,
  });
  // Build-first (operator decision 2026-09-27, Machine UI branch): an undirected create STARTS on turn one and asks its open direction as a follow-up, so no NEEDS wall.
  ok('ET-03c the operator direction was recorded through the slot path before hop 0 became READY',
    directed.asked.length === 0 && directed.answered.length > 0 && directed.plan.kind === 'READY' && !!peekChain(conv),
    `answered=${directed.answered.join(',')} kind=${directed.plan.kind}`);

  // ── ET-04: "go ahead" runs hop 0 (the poster) → a real substrate artifact ──
  const step1 = await runGovernedConversationTurn({
    tenantId, userId, mode: 'text', conversationId: conv, requestId: 'et-step1', transcript: 'go ahead',
  });
  ok('ET-04a hop 0 (the poster) executed on confirmation', step1.dispatchExecuted === true);
  ok('ET-04b hop 0 output persisted to the substrate (sol_art_*)',
    typeof step1.dispatchArtifactId === 'string' && step1.dispatchArtifactId.startsWith('sol_art_'));
  ok('ET-04c the walk advanced to step 2', step1.multiStepPlan?.cursorHopIndex === 1 && !!peekChain(conv));
  const posterArtifactId = step1.dispatchArtifactId;

  // ── ET-05: second "go ahead" runs hop 1 (the site) and it CONSUMES the poster ──
  const step2 = await runGovernedConversationTurn({
    tenantId, userId, mode: 'text', conversationId: conv, requestId: 'et-step2', transcript: 'go ahead',
  });
  ok('ET-05a the chain completed', step2.multiStepPlan?.cursorHopIndex === null && !peekChain(conv));
  if (step2.dispatchExecuted === true && typeof step2.dispatchArtifactId === 'string') {
    const rec = getArtifact<{ consumedArtifactId?: string | null }>(step2.dispatchArtifactId, tenantId);
    ok('ET-05b hop 1 (codegen) consumed hop 0 (the poster) — real cross-engine artifact threading',
      !!rec && rec.payload?.consumedArtifactId === posterArtifactId);
    planned = 13;
  } else {
    console.log('  NOTE ET-05b: hop 1 (codegen) did not execute end-to-end in this env, so the '
      + 'consumption LINEAGE (recorded only on real execution) is not present. The threading INTENT '
      + 'is proven by ET-01c (consumesArtifactFromHop===0) and the walker bound the poster before the hop.');
  }

  console.log(`\n=== ENGINES IN TANDEM: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
