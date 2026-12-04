#!/usr/bin/env tsx
import { strict as assert } from 'node:assert';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { putArtifact } from '../../server/src/storage/artifact-substrate.js';
import {
  planMultiStep,
  bindHopEvidence,
} from '../../server/src/runtime/multi-step-planner.js';

// THE MULTI-STEP PLANNER — proof that one utterance decomposes into an ordered
// chain of route hops, each planned by the real planRoute, each gated on its own,
// and each consuming hop evidence-gated against the real artifact substrate.
//
// Gate-sensitive by construction — the assertions ride the REAL decomposition,
// the REAL planRoute results, and the REAL substrate:
//   - remove the decomposition (plan the whole utterance as one hop) and the
//     ">= 2 ordered hops" assertions FAIL;
//   - remove the per-hop gate (never require confirmation) and the "each action
//     hop is confirmable" assertion FAILS;
//   - remove the evidence gate (bind without checking the substrate) and the
//     fail-closed binding assertions FAIL;
//   - remove the dependency threading and the consumesArtifactFromHop assertions
//     FAIL.
// No engine is executed and no network is touched: only plan STRUCTURE is asserted.

let passed = 0;
const check = (name: string, fn: () => void | Promise<void>): Promise<void> => {
  return Promise.resolve(fn()).then(() => {
    passed += 1;
    console.log(`  ok  ${name}`);
  });
};

const ctxFor = (tenantId: string, transcript: string) => ({
  tenantId,
  userId: 'operator-1',
  conversationId: `conv-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  transcript,
});

async function main(): Promise<void> {
  initDb();
  const tenant = `msp-a-${Date.now()}`;
  const otherTenant = `msp-b-${Date.now()}`;
  createTenant(tenant, 'Multi-Step Planner Tenant A', 'standard');
  createTenant(otherTenant, 'Multi-Step Planner Tenant B', 'standard');

  // ── 1. A MULTI-STEP UTTERANCE → >= 2 ORDERED HOPS WITH THE CORRECT ROUTES ────
  // "add a lead ... and build a website" is two distinct engines: CRM then CodeGen.
  const crmThenSite = await planMultiStep(
    ctxFor(tenant, "add a lead for Vito's on 555-0134 and build a website for them"),
  );

  await check('a multi-step utterance decomposes into two ordered hops', () => {
    assert.equal(crmThenSite.multiStep, true, 'two pieces of work is a multi-step plan');
    assert.equal(crmThenSite.hops.length, 2, 'exactly two hops');
    assert.equal(crmThenSite.hops[0].index, 0, 'hops are ordered from 0');
    assert.equal(crmThenSite.hops[1].index, 1, 'the second hop is ordered after the first');
  });

  await check('each hop is routed to the correct engine by the real classifier', () => {
    assert.equal(crmThenSite.hops[0].route, 'crm', 'the first hop is the CRM write');
    assert.equal(crmThenSite.hops[1].route, 'codegen', 'the second hop is the CodeGen build');
    // The first hop's segment does not leak into the second.
    assert.ok(/lead/i.test(crmThenSite.hops[0].segment), 'hop 0 carries the CRM words');
    assert.ok(/website/i.test(crmThenSite.hops[1].segment), 'hop 1 carries the CodeGen words');
    assert.ok(!/website/i.test(crmThenSite.hops[0].segment), 'the CodeGen half did not bleed into the CRM hop');
  });

  await check('each action hop carries its own confirm gate (per-hop, not once for the sentence)', () => {
    // Both hops are READY actions here, so BOTH must be independently confirmable.
    assert.equal(crmThenSite.hops[0].plan.kind, 'READY', 'the CRM hop is ready to act');
    assert.equal(crmThenSite.hops[1].plan.kind, 'READY', 'the CodeGen hop is ready to act');
    assert.equal(crmThenSite.hops[0].requiresConfirmation, true, 'the CRM write is gated');
    assert.equal(crmThenSite.hops[1].requiresConfirmation, true, 'the CodeGen build is gated');
    assert.equal(crmThenSite.hops[0].kind, 'action');
    assert.equal(crmThenSite.hops[1].kind, 'action');
    // A proposal to surface exists for each hop.
    assert.ok(crmThenSite.hops[0].proposalSpoken.length > 0);
    assert.ok(crmThenSite.hops[1].proposalSpoken.length > 0);
  });

  // ── 2. A SINGLE-STEP UTTERANCE → EXACTLY ONE HOP ─────────────────────────────
  const single = await planMultiStep(ctxFor(tenant, 'build a website for the salon'));
  await check('a single-step utterance yields exactly one hop and is not multi-step', () => {
    assert.equal(single.hops.length, 1, 'one piece of work is one hop');
    assert.equal(single.multiStep, false, 'a single hop is not a multi-step plan');
    assert.equal(single.hops[0].route, 'codegen');
    assert.equal(single.hops[0].index, 0);
  });

  // ── 3. THE PER-HOP GATE DIFFERENTIATES READ-ONLY FROM ACTION ─────────────────
  // A safety-critical fabrication hop is read-only (ANSWER) and carries NO gate;
  // the CodeGen hop after it is an action and carries one. Same sentence, two gates.
  const fabThenSite = await planMultiStep(
    ctxFor(tenant, 'fabricate a brake caliper and build a website for the shop'),
  );
  await check('a read-only hop is not gated while the action hop beside it is', () => {
    assert.equal(fabThenSite.hops.length, 2, 'both halves are planned');
    assert.equal(fabThenSite.hops[0].route, 'fabrication');
    // "brake" is safety-critical → the fabrication planner answers (plan-only), it does not act.
    assert.equal(fabThenSite.hops[0].plan.kind, 'ANSWER', 'safety-critical fabrication is read-only here');
    assert.equal(fabThenSite.hops[0].requiresConfirmation, false, 'a read-only hop has nothing to confirm');
    assert.equal(fabThenSite.hops[0].kind, 'answer');
    assert.equal(fabThenSite.hops[1].route, 'codegen');
    assert.equal(fabThenSite.hops[1].requiresConfirmation, true, 'the action hop beside it stays gated');
  });

  // ── 4. A CONSUMING HOP RECORDS ITS EVIDENCE DEPENDENCY (ordered + threaded) ──
  const buildThenDeploy = await planMultiStep(
    ctxFor(tenant, 'build a website for the salon and deploy it to cloudflare'),
  );
  await check('a "then deploy it" hop records that it consumes the upstream hop', () => {
    assert.equal(buildThenDeploy.hops.length, 2);
    assert.equal(buildThenDeploy.hops[0].route, 'codegen', 'hop 0 builds the site');
    assert.equal(buildThenDeploy.hops[1].route, 'codegen', 'hop 1 (deploy to cloudflare) is still the CodeGen lane');
    assert.equal(buildThenDeploy.hops[0].consumesArtifactFromHop, null, 'the first hop consumes nothing');
    assert.equal(buildThenDeploy.hops[1].consumesArtifactFromHop, 0, 'the deploy hop consumes hop 0\'s artifact');
  });

  // ── 5. EVIDENCE GATE: the consumer binds ONLY a real, same-tenant artifact ───
  // Simulate hop 0 having produced a CodeGen site artifact via build #1's substrate.
  const siteArtifactId = putArtifact({
    tenantId: tenant,
    kind: 'codegen_site',
    producedBy: 'codegen',
    payload: { projectName: 'salon-site', files: [{ path: 'index.html', contentHash: 'abc123' }] },
    producedByUserId: 'operator-1',
  });

  await check('the deploy hop binds the upstream artifact and gets an activeArtifactId to inject', () => {
    const binding = bindHopEvidence(buildThenDeploy, 1, siteArtifactId, tenant);
    assert.equal(binding.consumerHopIndex, 1);
    assert.equal(binding.sourceHopIndex, 0, 'the binding names the producing hop');
    assert.equal(binding.artifactId, siteArtifactId);
    // This is the exact value the conversation service injects as RouteDispatchContext.activeArtifactId.
    assert.equal(binding.activeArtifactId, siteArtifactId);
    assert.equal(binding.evidenceKind, 'codegen_site', 'the kind is read back from the real substrate');
  });

  await check('binding a NONEXISTENT artifact FAILS CLOSED — a deploy cannot run against a site never built', () => {
    assert.throws(
      () => bindHopEvidence(buildThenDeploy, 1, 'sol_art_never_produced_0000', tenant),
      /FAIL_CLOSED/,
    );
  });

  await check('binding a CROSS-TENANT artifact FAILS CLOSED — the id is real but not this tenant\'s', () => {
    assert.throws(
      () => bindHopEvidence(buildThenDeploy, 1, siteArtifactId, otherTenant),
      /FAIL_CLOSED/,
      'a real id owned by another tenant must not bind',
    );
  });

  await check('binding a hop that does not consume evidence FAILS CLOSED', () => {
    // Hop 0 produces; it consumes nothing, so there is nothing to bind onto it.
    assert.throws(
      () => bindHopEvidence(buildThenDeploy, 0, siteArtifactId, tenant),
      /FAIL_CLOSED/,
    );
  });

  // ── 6. RESEARCH + DECISION HOPS — planned READ-ONLY, WITHOUT running the engine ─
  // These two routes are the ones planRoute executes AT PLAN TIME (research reaches
  // the open web, decision reasons over CRM/uploads). The planner must NOT run them
  // merely to propose a chain — a planner never runs an engine, and paying a network
  // round trip to draw the plan is exactly what this proof forbids. So both are
  // represented by a DEFERRED read-only proposal here; their real read runs later,
  // when the confirmed chain reaches them. The gate-sensitive tell is the proposal
  // text: if the planner had actually run research, proposalSpoken would be the
  // engine's answer, not "...a read-only step...". Remove the deferral and this fails.
  const researchThenDecide = await planMultiStep(
    ctxFor(tenant, 'research the competitor pricing and decide whether to raise prices'),
  );
  await check('research + decision decompose into two ordered read-only hops', () => {
    assert.equal(researchThenDecide.multiStep, true);
    assert.equal(researchThenDecide.hops.length, 2, 'exactly two hops');
    assert.equal(researchThenDecide.hops[0].route, 'research', 'hop 0 is the research lane');
    assert.equal(researchThenDecide.hops[1].route, 'decision', 'hop 1 is the decision lane');
    // The words did not bleed across the boundary.
    assert.ok(/pricing/i.test(researchThenDecide.hops[0].segment));
    assert.ok(/raise prices/i.test(researchThenDecide.hops[1].segment));
    assert.ok(!/decide/i.test(researchThenDecide.hops[0].segment), 'the decision half did not bleed into the research hop');
  });

  await check('a read-only hop is planned WITHOUT executing the engine (deferred), and carries no gate', () => {
    for (const hop of researchThenDecide.hops) {
      assert.equal(hop.plan.kind, 'ANSWER', 'a read-only hop is an ANSWER, not an action');
      assert.equal(hop.kind, 'answer');
      assert.equal(hop.readOnly, true, 'a read-only hop mutates nothing');
      assert.equal(hop.requiresConfirmation, false, 'reading changes nothing, so there is nothing to confirm');
      // The DEFERRED proposal, not an engine answer — proof the engine did not run.
      assert.match(hop.proposalSpoken, /read-only step/i, 'the hop carries the deferred read-only proposal');
    }
    assert.match(researchThenDecide.hops[0].proposalSpoken, /look this up/i, 'research proposes a look-up');
    assert.match(researchThenDecide.hops[1].proposalSpoken, /weigh this decision/i, 'decision proposes a weighing');
  });

  // ── 7. A READ-ONLY LEAD HOP IN FRONT OF AN ACTION HOP — mixed, correctly gated ──
  const researchThenBuild = await planMultiStep(
    ctxFor(tenant, 'research the best hosting and build a website for the salon'),
  );
  await check('a read-only research hop precedes an action codegen hop, each gated on its own merits', () => {
    assert.equal(researchThenBuild.hops.length, 2);
    assert.equal(researchThenBuild.hops[0].route, 'research');
    assert.equal(researchThenBuild.hops[0].readOnly, true);
    assert.equal(researchThenBuild.hops[0].requiresConfirmation, false, 'the research hop is not gated');
    assert.equal(researchThenBuild.hops[1].route, 'codegen');
    assert.equal(researchThenBuild.hops[1].plan.kind, 'READY');
    assert.equal(researchThenBuild.hops[1].readOnly, false, 'the codegen build mutates state');
    assert.equal(researchThenBuild.hops[1].requiresConfirmation, true, 'the action hop stays gated');
  });

  // The dependency TYPE (Codex 3817666104): an implicit goal that decomposes research→codegen. Research
  // produces no artifact, so the codegen hop must NOT be gated on a phantom artifact (which halted the plan
  // with "step 1 produced nothing"); it threads the research ANSWER as context instead. Pre-fix, the
  // continuation set consumesArtifactFromHop = 0 — the false gate the finding describes.
  const researchBackedBuild = await planMultiStep(ctxFor(tenant, 'build a research-backed landing page for the salon'));
  await check('research→codegen goal threads the research ANSWER as context, not a phantom artifact gate', () => {
    assert.equal(researchBackedBuild.hops.map((h) => h.route).join('>'), 'research>codegen', 'the goal decomposes research→codegen');
    assert.equal(researchBackedBuild.hops[1].consumesArtifactFromHop, null, 'a read-only research source is NOT an artifact evidence gate');
    assert.equal(researchBackedBuild.hops[1].consumesAnswerFromHop, 0, 'the codegen hop threads hop 0 (research) answer text as context');
    // Contrast: a codegen→codegen build→deploy is a real ARTIFACT dependency (artifact gate, not answer).
    assert.equal(buildThenDeploy.hops[1].consumesArtifactFromHop, 0, 'an artifact-producing source stays an artifact gate');
    assert.equal(buildThenDeploy.hops[1].consumesAnswerFromHop, null, 'and is not an answer thread');
  });

  const decideThenLead = await planMultiStep(
    ctxFor(tenant, "decide whether to raise prices and add a lead for Vito's on 555 0134"),
  );
  await check('a decision hop precedes a ready CRM action hop', () => {
    assert.equal(decideThenLead.hops.length, 2);
    assert.equal(decideThenLead.hops[0].route, 'decision');
    assert.equal(decideThenLead.hops[0].readOnly, true);
    assert.equal(decideThenLead.hops[1].route, 'crm');
    assert.equal(decideThenLead.hops[1].plan.kind, 'READY', 'name + number present → the CRM hop is ready to act');
    assert.equal(decideThenLead.hops[1].requiresConfirmation, true);
  });

  console.log(`\nmulti-step-planner: ${passed}/${passed} passed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
