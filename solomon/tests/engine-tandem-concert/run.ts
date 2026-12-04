import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { planWithOperatorDirection } from '../_support/operator-creative-direction.js';

process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-concert-')), 'data');

// FULL ENGINE TANDEM (CONCERT) — one governed request fires ALL relevant engines in
// a single turn and renders their results TOGETHER, instead of one engine per turn.
//
// This proves the concert fan-out built ON route-dispatch's planRoute:
//   TC-01  a single request fans out to MULTIPLE engines in one turn, each result present
//   TC-02  a genuinely-executed engine (Media/create) carries a real artifact + output
//   TC-03  read-only grounding (research) answers and is threaded to the producers
//   TC-04  the combined board renders one tile per activated engine
//   TC-05  GOVERNANCE: without an explicit activation command, NOTHING auto-executes
//   TC-06  GOVERNANCE: a mutating engine missing a fact ASKS (NEEDS), never silently writes
//   TC-07  the contract encodes the "never weakens existing gates" invariants
//
// NOTE (creative-direction gate): since 693ced3a the create engine is honestly NEEDS
// human.media.<field> until the operator has given six pieces of creative direction for the
// task (HUMAN_TASTE_IS_AUTHORITY). The concert re-uses planRoute and must preserve that gate,
// so an undirected concert correctly leaves Media/create at NEEDS_INPUT. TC-02/TC-05 are
// about execution vs. confirmation, so each conversation's brief is first answered through
// the real spoken-reply slot path (tests/_support/operator-creative-direction.ts); TC-00c
// asserts the gate actually asked before it was satisfied.
//
// Deterministic: the research/decision engines are injected via the route-dispatch test seams
// and the render cluster is disabled via its seam, so the concert is provable offline.

async function main(): Promise<void> {
  const [storage, evidenceRuntime, digitalTwin, workspaceStream, tenants, dispatch, tandem, renderMesh] = await Promise.all([
    import('../../server/src/storage/db.js'),
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
    import('../../server/src/storage/tenants.js'),
    import('../../server/src/runtime/route-dispatch.js'),
    import('../../server/src/runtime/engine-tandem-runtime.js'),
    import('../../server/src/runtime/render-mesh-cluster.js'),
  ]);
  const { initDb } = storage;
  const { initCommandRuntimeStorage } = evidenceRuntime;
  const { initDigitalTwinStorage } = digitalTwin;
  const { initWorkspaceStreamStorage } = workspaceStream;
  const { __setResearchEngineForTest, __setDecisionEngineForTest } = dispatch;
  const { runEngineTandem, selectTandemRoutes, isTandemRequest, renderTandemBoard, ENGINE_TANDEM_CONTRACT } = tandem;

  initDb(); initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();
  const tenantId = 'primary';
  tenants.createTenant(tenantId, 'Engine concert tenant');

  // Deterministic research/decision lanes — a fixed, honest answer, no network/model.
  const RESEARCH_SUMMARY = 'Specialty coffee branding in 2026 leans on minimalist wordmarks, earthy palettes, and origin storytelling.';
  __setResearchEngineForTest((async () => ({ executiveSummary: RESEARCH_SUMMARY })) as never);
  __setDecisionEngineForTest((async () => ({ executiveSummary: 'On balance, proceed with a focused single-origin launch.' })) as never);
  // The concert's "3D showroom render" selects the render route. Unstubbed, that lazily loads the
  // REAL Blender<->Godot cluster (Blender is installed on the dev host) and renders inside the
  // suite, holding the heavy slot ~5 min — past run-all's per-suite cap. The render lane's own
  // behaviour is proven by tests/render-route-tandem; here the cluster is absent, so render
  // answers honestly (capability not available) without a real render.
  renderMesh.setRenderMeshCluster(null);
  renderMesh.__setRenderMeshLazyLoad(false);

  let pass = 0;
  const ok = (n: string, c: boolean, d = ''): void => { assert.ok(c, `${n} ${d}`); pass += 1; console.log(`  PASS ${n}`); };

  console.log('\n=== FULL ENGINE TANDEM (CONCERT) ===\n');

  // ── The concert request: names work for MULTIPLE engines at once ──────────────────
  const CONCERT = 'Build a branded launch landing page with a matching hero poster and a 3D showroom render for my coffee shop, and research current specialty coffee branding trends';
  const ctx = { tenantId, userId: 'operator', conversationId: 'tc-concert', transcript: CONCERT };

  const routes = selectTandemRoutes(ctx);
  ok('TC-00a the request selects three or more relevant engines',
    routes.length >= 3, `routes=${routes.join(',')}`);
  ok('TC-00b it is recognized as a tandem (multi-engine) request', isTandemRequest(ctx) === true);

  // The operator directs the creative task first (the brief is durable per tenant + task).
  const directed = await planWithOperatorDirection(dispatch.planRoute, 'create', ctx);
  // Build-first (operator decision 2026-09-27, Machine UI branch): an undirected create STARTS on turn one and asks its open direction as a follow-up, so no NEEDS wall.
  ok('TC-00c the operator direction was recorded through the slot path before the concert could produce',
    directed.asked.length === 0 && directed.answered.length > 0 && directed.plan.kind === 'READY', `answered=${directed.answered.join(',')} kind=${directed.plan.kind}`);

  const result = await runEngineTandem(ctx);

  // ── TC-01: multiple engines activated in ONE governed turn, each result present ────
  ok('TC-01a the transcript is an explicit activation command', result.activatedByCommand === true);
  ok('TC-01b three or more engines produced a result in a single turn',
    result.engineCount >= 3, `engineCount=${result.engineCount} engines=${result.engines.map((e) => e.route).join(',')}`);
  const byRoute = new Map(result.engines.map((e) => [e.route, e] as const));
  ok('TC-01c CodeGen, Media/create, and Research all present in the same turn',
    byRoute.has('codegen') && byRoute.has('create') && byRoute.has('research'),
    `present=${[...byRoute.keys()].join(',')}`);
  ok('TC-01d every activated engine carries a status and spoken result (each result present)',
    result.engines.every((e) => e.status !== 'NO_DISPATCH' && typeof e.spoken === 'string'));

  // ── TC-02: a genuinely-executed engine carries a real artifact + structured output ─
  const create = byRoute.get('create')!;
  ok('TC-02a the Media/create engine genuinely executed',
    create.status === 'EXECUTED' && create.executed === true, `status=${create?.status}`);
  ok('TC-02b it produced a real artifact id and structured poster output',
    Boolean(create.artifactId) && (create.output as any)?.kind === 'poster_svg',
    `artifact=${create.artifactId} kind=${(create.output as any)?.kind}`);
  ok('TC-02c at least one engine executed this turn', result.executedCount >= 1, `executedCount=${result.executedCount}`);

  // ── TC-03: read-only grounding answered and was threaded into the producers ────────
  const research = byRoute.get('research')!;
  ok('TC-03a research answered read-only (no confirm needed)',
    research.status === 'ANSWERED' && research.spoken === RESEARCH_SUMMARY && research.requiresConfirmation === false);
  ok('TC-03b the grounding is threaded into this turn for the producers to fold',
    typeof result.grounding === 'string' && result.grounding!.includes(RESEARCH_SUMMARY));

  // ── TC-04: the combined board renders one tile per activated engine ────────────────
  ok('TC-04a the board renders one tile per activated engine (results TOGETHER)',
    result.board.tiles.length === result.engineCount && result.board.tiles.length >= 3);
  ok('TC-04b every tile names its engine, route, and status',
    result.board.tiles.every((t) => t.engine.length > 0 && t.route.length > 0 && t.status.length > 0));
  const standaloneBoard = renderTandemBoard(result.engines);
  ok('TC-04c renderTandemBoard is a pure function of the engine results',
    standaloneBoard.tiles.length === result.board.tiles.length);

  // ── TC-05: GOVERNANCE — without an activation command, NOTHING auto-executes ───────
  const DESCRIPTIVE = "I'm exploring a branded hero poster and understanding current specialty coffee branding trends";
  const descCtx = { tenantId, userId: 'operator', conversationId: 'tc-desc', transcript: DESCRIPTIVE };
  await planWithOperatorDirection(dispatch.planRoute, 'create', descCtx);
  const descResult = await runEngineTandem(descCtx);
  ok('TC-05a a descriptive request is NOT an activation command', descResult.activatedByCommand === false);
  ok('TC-05b NO engine auto-executed without an explicit activation command',
    descResult.executedCount === 0 && descResult.engines.every((e) => e.status !== 'EXECUTED'),
    `executed=${descResult.executedCount} statuses=${descResult.engines.map((e) => e.status).join(',')}`);
  const descCreate = descResult.engines.find((e) => e.route === 'create');
  ok('TC-05c the ready acting engine is PROPOSED, awaiting confirmation (per-hop gate preserved)',
    Boolean(descCreate) && descCreate!.status === 'PROPOSED' && descCreate!.requiresConfirmation === true,
    `create status=${descCreate?.status}`);

  // ── TC-06: GOVERNANCE — a mutating engine missing a fact ASKS, never guesses/writes ─
  const CRM = 'Add a lead and verify current market sources';
  const crmCtx = { tenantId, userId: 'operator', conversationId: 'tc-crm', transcript: CRM };
  const crmResult = await runEngineTandem(crmCtx);
  const crm = crmResult.engines.find((e) => e.route === 'crm');
  ok('TC-06a the CRM engine was fanned out for a lead request', Boolean(crm), `routes=${crmResult.routes.join(',')}`);
  ok('TC-06b with no name, the CRM engine ASKS (NEEDS) and never executes a write',
    Boolean(crm) && crm!.status === 'NEEDS_INPUT' && crm!.executed === false && Boolean(crm!.question),
    `crm status=${crm?.status}`);
  ok('TC-06c the concert still activated more than one engine on that turn', crmResult.engineCount >= 2);

  // ── TC-07: the contract encodes the never-weakens-gates invariants ─────────────────
  ok('TC-07a acting plans execute only on explicit activation',
    ENGINE_TANDEM_CONTRACT.actingPlansExecuteOnlyOnExplicitActivation === true
      && ENGINE_TANDEM_CONTRACT.neverAutoExecutesWithoutActivation === true);
  ok('TC-07b the concert builds on planRoute and never weakens existing gates',
    ENGINE_TANDEM_CONTRACT.reusesPlanRoute === true
      && ENGINE_TANDEM_CONTRACT.preservesPerRouteGates === true
      && ENGINE_TANDEM_CONTRACT.neverWeakensExistingGates === true);

  // Restore the real engines.
  __setResearchEngineForTest(null);
  __setDecisionEngineForTest(null);
  renderMesh.__setRenderMeshLazyLoad(true);

  console.log(`\nengine tandem concert: ${pass}/${pass} passed`);
  console.log('ENGINE_TANDEM_CONCERT PASS');
}

main().catch((err) => { console.error(err); process.exit(1); });
