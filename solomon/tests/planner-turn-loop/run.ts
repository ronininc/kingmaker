import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-ptl-')), 'data');

// THE MULTI-STEP PLANNER, ON THE LIVE TURN PATH (build #3).
//
// Two things this proves, both of which were absent before:
//
//  1. RESEARCH + DECISION HOPS PLAN CORRECTLY. The planner covered
//     codegen/crm/fabrication; research and decision are the two routes whose
//     planRoute *executes the engine at plan time* (research reaches the open web).
//     The planner must NOT run them merely to propose a chain, so they are planned
//     as DEFERRED read-only hops — no engine run, no network. The gate-sensitive
//     tell is the proposal text: an executed research hop would speak the engine's
//     answer, not the deferred "...read-only step..." proposal.
//
//  2. THE PLANNER IS INVOKED ON THE LIVE TURN. A genuinely multi-step utterance
//     ("add a lead ... AND fabricate ...") used to be classified to ONE route and
//     the other half silently dropped. Now runGovernedConversationTurn decomposes
//     it into an ordered chain and walks the operator through it one confirmation
//     at a time — propose → confirm → execute, per hop, with each executed hop's
//     substrate artifact recorded for the next.
//
// Deterministic and network-free: the multi-step utterance routes to a non-research
// engine. The CRM write executes locally (real substrate artifact); the Fabrication
// plan is advisory/PLAN_ONLY (no actuator lane, so it produces nothing and reports
// executed:false). Research is only PLANNED here (deferred), never executed, so no
// network is touched.

async function main(): Promise<void> {
  // ESM imports evaluate before the env assignments above matter for storage, so
  // load every storage-dependent module only after the isolated data root is set.
  const [storage, evidenceRuntime, digitalTwin, workspaceStream, conversation, tenants, planner, pendingIntent] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/runtime/governed-conversation-service.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/multi-step-planner.js'),
    import('../../server/src/runtime/pending-intent.js'),
  ]);
  const { initDb } = storage;
  const { initCommandRuntimeStorage } = evidenceRuntime;
  const { initDigitalTwinStorage } = digitalTwin;
  const { initWorkspaceStreamStorage } = workspaceStream;
  const { runGovernedConversationTurn, __resetGovernedConversationState } = conversation;
  const { planMultiStep } = planner;
  const { peekChain, __resetPendingIntents } = pendingIntent;

  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  const tenantId = 'primary';
  tenants.createTenant(tenantId, 'Planner turn-loop tenant');
  __resetGovernedConversationState();
  __resetPendingIntents();

  console.log('\n=== PLANNER ON THE LIVE TURN ===\n');
  let pass = 0;
  const ok = (n: string, c: boolean, d = ''): void => { assert.ok(c, `${n} ${d}`); pass += 1; console.log(`  PASS ${n}`); };

  const userId = 'operator';

  // ── PTL-01: research + decision hops plan correctly (planned, not executed) ──
  const rd = await planMultiStep({ tenantId, userId, conversationId: 'ptl-plan', transcript: 'research the competitor pricing and decide whether to raise prices' });
  ok('PTL-01a research + decision decompose into two ordered read-only hops',
    rd.multiStep === true && rd.hops.length === 2 && rd.hops[0].route === 'research' && rd.hops[1].route === 'decision');
  ok('PTL-01b both are read-only ANSWER hops with no confirm gate',
    rd.hops.every((h) => h.plan.kind === 'ANSWER' && h.readOnly === true && h.requiresConfirmation === false && h.kind === 'answer'));
  ok('PTL-01c the read-only engines were NOT run — hops carry the deferred proposal, not an engine answer',
    /read-only step/i.test(rd.hops[0].proposalSpoken) && /read-only step/i.test(rd.hops[1].proposalSpoken)
      && /look this up/i.test(rd.hops[0].proposalSpoken) && /weigh this decision/i.test(rd.hops[1].proposalSpoken));

  // ── PTL-02: the live turn DECOMPOSES a multi-step utterance ──
  const conv = 'ptl-live-1';
  const propose = await runGovernedConversationTurn({
    tenantId, userId, mode: 'text', conversationId: conv, requestId: 'ptl-propose',
    transcript: "add a lead for Vito's on 555 0134 and fabricate an enclosure for the sensor",
  });
  ok('PTL-02a the live turn returned a decomposed multi-step plan',
    !!propose.multiStepPlan && propose.multiStepPlan.multiStep === true && propose.multiStepPlan.hops.length === 2);
  ok('PTL-02b the two hops are the CRM lead and the Fabrication part, in order',
    propose.multiStepPlan?.hops[0].route === 'crm' && propose.multiStepPlan?.hops[1].route === 'fabrication'
      && propose.multiStepPlan?.hops[0].index === 0 && propose.multiStepPlan?.hops[1].index === 1);
  ok('PTL-02c nothing executed on the propose turn — the operator is asked to confirm step 1',
    propose.dispatchExecuted === false && propose.multiStepPlan?.cursorHopIndex === 0 && /step 1/i.test(propose.responsePlain));
  ok('PTL-02d an ordered chain is now pending against this conversation', !!peekChain(conv));

  // ── PTL-03: "go ahead" executes hop 0 (a real substrate artifact) and proposes hop 1 ──
  const step1 = await runGovernedConversationTurn({
    tenantId, userId, mode: 'text', conversationId: conv, requestId: 'ptl-step1', transcript: 'go ahead',
  });
  ok('PTL-03a step 1 (the CRM write) executed on confirmation', step1.dispatchExecuted === true);
  ok('PTL-03b its output was persisted to the artifact substrate (sol_art_*)',
    typeof step1.dispatchArtifactId === 'string' && step1.dispatchArtifactId.startsWith('sol_art_'));
  ok('PTL-03c the walk advanced to step 2 and proposed it', step1.multiStepPlan?.cursorHopIndex === 1 && !!peekChain(conv));

  // ── PTL-04: the second "go ahead" runs hop 1 and completes the chain ──
  // Fabrication has no wired actuator lane, so by design (planFabrication, the
  // anti-fake-success fix) opening the plan is real but NOTHING is manufactured:
  // the hop reports dispatchExecuted:false rather than lie that a part was made.
  // The walk still advances and completes (PTL-04b).
  const step2 = await runGovernedConversationTurn({
    tenantId, userId, mode: 'text', conversationId: conv, requestId: 'ptl-step2', transcript: 'go ahead',
  });
  ok('PTL-04a step 2 (the Fabrication plan) is truthfully advisory — PLAN_ONLY, so it does NOT claim execution without an actuator lane', step2.dispatchExecuted === false);
  ok('PTL-04b the chain is complete and no longer pending', step2.multiStepPlan?.cursorHopIndex === null && !peekChain(conv));

  // ── PTL-05: a SINGLE-step utterance does not decompose (the gate does not over-fire) ──
  __resetPendingIntents();
  const single = await runGovernedConversationTurn({
    tenantId, userId, mode: 'text', conversationId: 'ptl-single', requestId: 'ptl-single-1',
    transcript: 'fabricate an enclosure for the sensor',
  });
  ok('PTL-05 a single-step utterance carries no multi-step plan', single.multiStepPlan === null && !peekChain('ptl-single'));

  console.log(`\n=== PLANNER ON THE LIVE TURN: ${pass}/${pass} passed ===\n`);
  if (pass !== 13) { console.error(`INCOMPLETE: ${pass}/13`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
