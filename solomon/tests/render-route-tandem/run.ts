import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planWithOperatorDirection } from '../_support/operator-creative-direction.js';

// NOTE (creative-direction gate): since 693ced3a the create lane is honestly NEEDS
// human.media.<field> until the operator gives six pieces of creative direction
// (HUMAN_TASTE_IS_AUTHORITY). RRT-03/04 need a produced design, so they answer that brief
// through the real spoken-reply slot path (tests/_support/operator-creative-direction.ts)
// instead of expecting READY on an undirected first turn.
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-render-')), 'data');
// This suite proves its lane on the 8 GB DESKTOP target, so it pins that tier. The device-tier gate itself
// (a PHONE refuses or degrades the heavy lanes) is proved by tests/device-router-governed-turn; without the pin a
// smaller CI runner would turn this lane-wiring proof into a device-tier one and FAIL instead of testing the lane.
process.env.SOLOMON_DEVICE_TIER = 'DESKTOP';


// THE GOVERNED RENDER ROUTE + THE GENERALIZED CONTENT-FOLD (Track A, build 4).
//
// Two things this proves that were absent before:
//
//   1. A governed `render` route runs the upstream geometry/scene through the
//      Blender<->Godot mesh cluster (the committed DI seam). It is FAIL CLOSED per
//      nothing-silently-disabled: with no cluster installed it surfaces "capability not
//      available" and NEVER fabricates a render; with a cluster it renders and surfaces
//      the REAL per-stage evidence. It CONSUMES the upstream artifact (scene + lineage).
//
//   2. The content-fold is GENERALIZED beyond CodeGen: a `create` (design) run that
//      consumes a non-site upstream actually FOLDS that upstream's content into its
//      generation input (subject + proof), recorded as foldedSubject/generationInput —
//      the reshape is proven, not just the lineage.
//
// Gate-sensitive by construction: remove the fail-closed guard and RRT-01 fails; remove
// the scene/lineage threading and RRT-03 fails; remove the fold and RRT-04 fails.

async function main(): Promise<void> {
  const [storage, tenants, dispatch, substrate, seam, decomposer, ensemble] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/route-dispatch.js'),
    import('../../server/src/storage/artifact-substrate.js'),
    import('../../server/src/runtime/render-mesh-cluster.js'),
    import('../../server/src/runtime/goal-decomposer.js'),
    import('../../server/src/runtime/runtime-engine-ensemble.js'),
  ]);
  const { initDb } = storage;
  const { createTenant } = tenants;
  const { planRoute, __setDecisionEngineForTest, __setResearchEngineForTest } = dispatch;
  const { getArtifact, putArtifact } = substrate;
  const { setRenderMeshCluster, __setRenderMeshLazyLoad } = seam;
  const { decomposeImplicitGoal, decomposeRoutesToHops } = decomposer;
  const { deriveEngineChainPriors } = ensemble;

  initDb();
  const tenant = `render-${Date.now()}`;
  createTenant(tenant, 'Render Route Tenant', 'standard');
  const userId = 'operator';
  const ctxFor = (transcript: string, activeArtifactId?: string) => ({ tenantId: tenant, userId, conversationId: 'render-conv', transcript, activeArtifactId });

  let passed = 0;
  const ok = (name: string, cond: boolean, detail = ''): void => { assert.ok(cond, `${name} ${detail}`); passed += 1; console.log(`  PASS ${name}`); };

  console.log('\n=== RENDER ROUTE + GENERALIZED FOLD ===\n');

  // Force the fail-closed path deterministically: no cluster registered AND the auto-load of the
  // local cluster DISABLED — so getRenderMeshCluster() resolves to null regardless of whether the
  // real render-mesh-local cluster (Track B) is present + installable on this host. (On the merged
  // tree render-mesh-local exists, so without this the seam would lazily load it and block on its
  // available() probe.)
  setRenderMeshCluster(null);
  __setRenderMeshLazyLoad(false);

  // ── RRT-01: render FAILS CLOSED when the cluster is not available ────────────
  const failPlan = await planRoute('render', ctxFor('render the scene photorealistically'));
  ok('RRT-01a render dispatches to a READY plan', failPlan.kind === 'READY');
  if (failPlan.kind !== 'READY') throw new Error('unreachable');
  const failExec = await failPlan.execute();
  ok('RRT-01b no cluster → executed:false (never fabricates a render)', failExec.executed === false);
  ok('RRT-01c the spoken names the missing capability and how to enable it',
    /not available/i.test(failExec.spoken) && /enable/i.test(failExec.spoken));
  ok('RRT-01d nothing was persisted for a failed render', !failExec.artifactId);

  // ── RRT-02: render with an available cluster surfaces REAL per-stage evidence ─
  let lastRunRequest: { tenantId?: string; consumedArtifactId?: string; scene?: unknown; subject?: string } | null = null;
  const fakeCluster = {
    available: async () => true,
    run: async (req: { tenantId?: string; consumedArtifactId?: string; scene?: unknown; subject?: string }) => {
      lastRunRequest = req;
      return {
        ok: true,
        recombinedGlbPath: '/render/out/recombined.glb',
        producedResolution: { width: 1280, height: 720 },
        stages: [
          { stage: 'blender_bake', ok: true, artifactPath: '/render/bake.glb' },
          { stage: 'glb_export', ok: true },
          { stage: 'godot_import', ok: true },
          { stage: 'godot_export', ok: true },
          { stage: 'blender_rebake', ok: true },
          { stage: 'mesh_recombine', ok: true, artifactPath: '/render/out/recombined.glb' },
        ],
      };
    },
  };
  setRenderMeshCluster(fakeCluster as never);

  const okPlan = await planRoute('render', ctxFor('render the scene photorealistically'));
  if (okPlan.kind !== 'READY') throw new Error('render plan not READY');
  const okExec = await okPlan.execute();
  ok('RRT-02a available cluster → executed:true', okExec.executed === true);
  ok('RRT-02b the spoken carries REAL per-stage evidence (mesh_recombine ok)',
    /mesh_recombine ok/i.test(okExec.spoken) && /blender_bake ok/i.test(okExec.spoken));
  ok('RRT-02c the render output was persisted to the substrate (sol_art_*)',
    typeof okExec.artifactId === 'string' && okExec.artifactId.startsWith('sol_art_'));

  // ── RRT-03: render CONSUMES the upstream geometry/scene (lineage + scene) ─────
  // Produce a real upstream design artifact, then render CONSUMING it.
  const { plan: producedPlan } = await planWithOperatorDirection(planRoute, 'create', ctxFor('design a poster for Valley Titans'));
  if (producedPlan.kind !== 'READY') throw new Error('create plan not READY');
  const produced = await producedPlan.execute();
  const upstreamId = produced.artifactId as string;
  ok('RRT-03a upstream design artifact produced', produced.executed === true && typeof upstreamId === 'string');

  const consumePlan = await planRoute('render', ctxFor('render the scene', upstreamId));
  if (consumePlan.kind !== 'READY') throw new Error('render consume plan not READY');
  await consumePlan.execute();
  ok('RRT-03b the cluster received the upstream artifact id as consumedArtifactId',
    lastRunRequest?.consumedArtifactId === upstreamId);
  ok('RRT-03c the cluster received the upstream STRUCTURED output as the scene to render',
    !!lastRunRequest?.scene && typeof lastRunRequest.scene === 'object'
      && (lastRunRequest.scene as { subject?: string }).subject === 'Valley Titans');
  ok('RRT-03d the render folded the upstream subject into its request',
    lastRunRequest?.subject === 'Valley Titans');

  setRenderMeshCluster(null); __setRenderMeshLazyLoad(true); // reset the seam for any later suite

  // ── RRT-04: GENERALIZED FOLD — a `create` run CONSUMES + RESHAPES from upstream ─
  // A design that consumes the upstream design threads its content (subject + proof) into
  // the creation input, recorded as foldedSubject/generationInput — the reshape is proven.
  const { plan: foldConsumer } = await planWithOperatorDirection(planRoute, 'create', ctxFor('design a flyer for Mesa Tacos', upstreamId));
  if (foldConsumer.kind !== 'READY') throw new Error('create consume plan not READY');
  const foldExec = await foldConsumer.execute();
  const foldRec = getArtifact<{ output?: { foldedFromKind?: string; foldedSubject?: string; generationInput?: string } }>(foldExec.artifactId as string, tenant);
  const foldOut = foldRec?.payload?.output ?? {};
  ok('RRT-04a the consumer recorded WHICH upstream kind it folded', foldOut.foldedFromKind === 'titan_media');
  ok('RRT-04b the consumer folded the upstream SUBJECT (content, not just lineage)', foldOut.foldedSubject === 'Valley Titans');
  ok('RRT-04c the generation input was RESHAPED to carry the upstream content',
    typeof foldOut.generationInput === 'string' && /Valley Titans/.test(foldOut.generationInput) && /Mesa Tacos/.test(foldOut.generationInput));

  // ── RRT-05: the goal-decomposer emits render as the TAIL consumer (deterministic) ─
  const geomThenRender = decomposeImplicitGoal('build a 3d printed part for my drone and render the scene photorealistically');
  ok('RRT-05a a geometry+render goal decomposes with render as the tail',
    geomThenRender.length === 2 && geomThenRender[0].route === 'fabrication' && geomThenRender[1].route === 'render');
  ok('RRT-05b the render tail consumes the geometry stage before it',
    geomThenRender[1].consumesFromPrev === true && geomThenRender[0].consumesFromPrev === false);

  // ── RRT-06: ensemble → route hops helper is ordered + evidence-gated (deterministic) ─
  const routeHops = decomposeRoutesToHops('a study of my new coffee mug', ['create', 'research']);
  ok('RRT-06a decomposeRoutesToHops orders routes by topology (research before create)',
    routeHops.length === 2 && routeHops[0].route === 'research' && routeHops[1].route === 'create');
  ok('RRT-06b every hop after the first consumes the one before it',
    routeHops[0].consumesFromPrev === false && routeHops[1].consumesFromPrev === true);
  const priorsShape = deriveEngineChainPriors('make a 3d model of a bracket');
  ok('RRT-06c deriveEngineChainPriors returns required/supporting arrays',
    Array.isArray(priorsShape.required) && Array.isArray(priorsShape.supporting));

  // ── RRT-07: FABRICATION genuinely RESHAPES its generation input from the fold ─
  // The base transcript carries NO dimensions; the upstream supplies "80 x 40 x 25 mm" and a
  // distinctive subject. The produced mesh's dimensions can ONLY have come from the folded
  // upstream reaching parseEnclosureSpec/produceEnclosure — the reshape, proven end to end.
  const fabUpstreamId = putArtifact({
    tenantId: tenant, kind: 'evidence_packet', producedBy: 'research',
    payload: { spoken: 'Recommended an 80 x 40 x 25 mm enclosure', output: { subject: 'Sensor Rig X9' } },
    producedByUserId: userId,
  });
  const fabPlan = await planRoute('fabrication', ctxFor('build an enclosure for the sensor', fabUpstreamId));
  if (fabPlan.kind !== 'READY') throw new Error('fabrication consume plan not READY');
  const fabExec = await fabPlan.execute();
  const fabRec = getArtifact<{ output?: { foldedSubject?: string; generationInput?: string; widthMm?: number; depthMm?: number; heightMm?: number } }>(fabExec.artifactId as string, tenant);
  const fabOut = fabRec?.payload?.output ?? {};
  ok('RRT-07a the upstream DIMENSIONS reshaped the produced mesh (80x40x25 from the fold, not the transcript)',
    fabExec.executed === true && fabOut.widthMm === 80 && fabOut.depthMm === 40 && fabOut.heightMm === 25);
  ok('RRT-07b the fabrication run recorded the folded upstream subject', fabOut.foldedSubject === 'Sensor Rig X9');
  ok('RRT-07c the generation input reaching produceEnclosure carries the upstream content',
    typeof fabOut.generationInput === 'string' && /Sensor Rig X9/.test(fabOut.generationInput) && /80 x 40 x 25/.test(fabOut.generationInput));
  // Control: the SAME transcript with NO upstream cannot yield those dimensions (nothing supplied them).
  const fabControlPlan = await planRoute('fabrication', ctxFor('build an enclosure for the sensor'));
  const fabControl = fabControlPlan.kind === 'READY' ? await fabControlPlan.execute() : null;
  const fabControlOut = fabControl?.artifactId ? (getArtifact<{ output?: { widthMm?: number } }>(fabControl.artifactId, tenant)?.payload?.output ?? null) : null;
  ok('RRT-07d WITHOUT the fold the same transcript never produces those dimensions',
    !fabControlOut || fabControlOut.widthMm !== 80);

  // ── RRT-08: DECISION genuinely RESHAPES its query from the fold ───────────────
  // The decision engine is the generation call; a captured-query spy proves the folded upstream
  // subject reaches it. Deterministic — no live model or network.
  let decisionQuery = '';
  __setDecisionEngineForTest((async (input: { query?: string }) => { decisionQuery = String(input?.query ?? ''); return { executiveSummary: 'stub decision', reasonedAnalysis: '' }; }) as never);
  const decUpstreamId = putArtifact({
    tenantId: tenant, kind: 'evidence_packet', producedBy: 'research',
    payload: { spoken: 'Competitor pricing is trending up', output: { subject: 'MugCo Q3 Pricing' } },
    producedByUserId: userId,
  });
  const decPlan = await planRoute('decision', ctxFor('should I raise prices', decUpstreamId));
  ok('RRT-08a decision resolved to an ANSWER via the (stubbed) engine', decPlan.kind === 'ANSWER');
  ok('RRT-08b the folded upstream subject reached the decision generation call',
    /should I raise prices/.test(decisionQuery) && /MugCo Q3 Pricing/.test(decisionQuery));
  // Control: no upstream → the query is exactly the transcript (fold adds nothing spuriously).
  decisionQuery = '';
  await planRoute('decision', ctxFor('should I raise prices'));
  ok('RRT-08c WITHOUT an upstream the decision query is the bare transcript (no phantom fold)',
    decisionQuery === 'should I raise prices');
  __setDecisionEngineForTest(null);

  // ── RRT-09: RESEARCH genuinely RESHAPES its query from the fold ───────────────
  let researchQuery = '';
  __setResearchEngineForTest((async (input: { query?: string }) => { researchQuery = String(input?.query ?? ''); return { executiveSummary: 'stub research' }; }) as never);
  const resUpstreamId = putArtifact({
    tenantId: tenant, kind: 'titan_media', producedBy: 'create',
    payload: { spoken: 'Named the brand Copper Kettle', output: { subject: 'Copper Kettle' } },
    producedByUserId: userId,
  });
  const resPlan = await planRoute('research', ctxFor('find the best hosting', resUpstreamId));
  ok('RRT-09a research resolved to an ANSWER via the (stubbed) engine', resPlan.kind === 'ANSWER');
  ok('RRT-09b the folded upstream subject reached the research generation call',
    /find the best hosting/.test(researchQuery) && /Copper Kettle/.test(researchQuery));
  researchQuery = '';
  await planRoute('research', ctxFor('find the best hosting'));
  ok('RRT-09c WITHOUT an upstream the research query is the bare transcript (no phantom fold)',
    researchQuery === 'find the best hosting');
  __setResearchEngineForTest(null);

  console.log(`\n=== RENDER ROUTE + GENERALIZED FOLD: ${passed}/${passed} passed ===\n`);
  if (passed !== 29) { console.error(`INCOMPLETE: ${passed}/29`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
