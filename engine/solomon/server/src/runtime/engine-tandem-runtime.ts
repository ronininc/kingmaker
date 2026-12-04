// FULL ENGINE TANDEM — fire ALL relevant engines in ONE governed turn, in concert.
//
// ── WHAT THIS ADDS, AND WHAT IT REUSES ───────────────────────────────────────
//
// route-dispatch.ts already maps ONE route → ONE engine per turn (dispatchRoute's
// 1:1 switch), wrapped by planRoute's governed substrate seam. multi-step-planner.ts
// already sequences several engines across turns as an ordered chain. What was
// missing is the CONCERT: a single governed request that fans out to EVERY relevant
// engine at once (CodeGen, Fabrication/manifold, Digital Twin render, CRM/merchant,
// Media) and renders their results TOGETHER, instead of one engine per turn.
//
// This runtime is that fan-out. It BUILDS ON the existing spine — it never
// re-implements an engine and never forks the governance model:
//   • Relevant engines come from deriveEngineChainPriors (the ensemble relevance
//     oracle) plus a small keyword layer for the engines the ensemble does not map
//     (crm/merchant/decision/render-twin).
//   • Each engine is run through the EXISTING planRoute(route, ctx) — so every
//     per-route safety gate, the artifact substrate seam (persistExecution), and the
//     content-fold reader all stay in force, untouched.
//   • Governance is preserved verbatim: a READY (acting) plan executes ONLY when the
//     transcript is an explicit activation command — the SAME rule the single-route
//     governed path uses. Without activation, every acting engine is PROPOSED, never
//     silently executed. A NEEDS plan still ASKS (it never guesses a missing fact, so
//     a nameless CRM write is a question, never a wrong record). Read-only engines
//     ANSWER without a confirm.
//   • Concert content-fold: read-only grounding engines (research/decision) run first,
//     concurrently, and their answer is threaded as priorAnswerText into the producer
//     engines — so the producers reason OVER the grounding, in one turn.
//
// The result is one TandemDispatchResult carrying every engine's result, plus a
// TandemBoard that presents them together (the "render their results together" surface).

import {
  planRoute,
  isExplicitActivationCommand,
  type RouteDispatchContext,
  type RoutePlan,
} from './route-dispatch.js';
import { deriveEngineChainPriors } from './runtime-engine-ensemble.js';
import { recognizeConnectorService } from './connector-service-vocabulary.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { getRuntimeCapacityPlan } from './runtime-capacity-plan.js';
import type { AppleSiliconCapacityPlan } from './apple-silicon-capacity.js';

export type TandemEngineStatus =
  | 'EXECUTED'      // a READY acting plan ran under explicit activation and produced a result
  | 'PROPOSED'      // a READY acting plan is ready but awaits confirmation (no activation) — nothing ran
  | 'ANSWERED'      // a read-only engine resolved with an answer (no confirm needed)
  | 'NEEDS_INPUT'   // the engine needs one missing fact and asked for it (never guessed)
  | 'FAILED'        // the engine ran but failed closed (e.g. offline grounding unavailable) — honest, no fabricated output
  | 'NO_DISPATCH';  // the route had nothing to do for this request

/** A stable, human label for each dispatched engine lane, for the rendered board. */
const ENGINE_LABEL: Record<GovernedWorkflowRoute, string> = {
  conversation: 'Conversation',
  decision: 'Decision Engine',
  crm: 'CRM / Merchant',
  codegen: 'CodeGen',
  fabrication: 'Fabrication / Manifold',
  connector: 'CRM / Merchant Connector',
  project: 'Project Twin',
  research: 'Research / Evidence',
  question: 'Question',
  showcase: 'Media / Titan',
  create: 'Media / Creative',
  render: 'Digital Twin Render',
  world: 'Constructed World',
  introspection: 'Self-Inspection',
  'evidence-recall': 'Evidence Recall',
  'guarded-mutation': 'Guarded Mutation',
  unknown: 'Unknown',
};

export interface TandemEngineResult {
  engine: string;
  route: GovernedWorkflowRoute;
  status: TandemEngineStatus;
  spoken: string;
  executed: boolean;
  artifactId?: string | null;
  contentHash?: string | null;
  output?: Record<string, unknown> | null;
  requiresConfirmation: boolean;
  /** Present only for NEEDS_INPUT — the exact question the engine asked. */
  question?: string;
}

export interface TandemBoardTile {
  engine: string;
  route: GovernedWorkflowRoute;
  status: TandemEngineStatus;
  headline: string;
  artifactId?: string | null;
}

/** The "render their results together" surface — one tile per activated engine. */
export interface TandemBoard {
  tiles: TandemBoardTile[];
}

export interface TandemDispatchResult {
  /** True when at least one engine produced a real result (answered/executed/proposed/asked). */
  activated: boolean;
  /** Whether the transcript was an explicit activation command (so acting plans may execute). */
  activatedByCommand: boolean;
  /** Routes the request was fanned out to, in run order. */
  routes: GovernedWorkflowRoute[];
  /** Engines that produced a real result (NO_DISPATCH excluded). */
  engines: TandemEngineResult[];
  /** Count of engines that produced a real result. */
  engineCount: number;
  /** Count of engines that genuinely executed and produced an artifact/output. */
  executedCount: number;
  /** The read-only grounding threaded into the producers this turn, if any. */
  grounding: string | null;
  /** The combined render surface. */
  board: TandemBoard;
}

export interface TandemDispatchOptions {
  /**
   * The maximum number of engines to fan out to in one concert. A safety bound so a
   * single request cannot fan out unboundedly; defaults to the full known set.
   */
  maxEngines?: number;
  /**
   * Routes the concert must NOT touch this turn. The live turn already dispatched a PRIMARY
   * route and spoke its result; re-planning it here would re-run it and could execute it a
   * second time. The caller passes the route it already handled.
   */
  excludeRoutes?: readonly GovernedWorkflowRoute[];
  /**
   * Routes that may PLAN (so their box shows an honest proposal) but must never execute,
   * however explicit the command was. The live turn holds this policy: a production is
   * local, reversible and visible before/after, but a WRITE to a record or a connector is a
   * persistent side effect that must be confirmed on its own. Without this the concert would
   * quietly execute a crm/guarded-mutation write that the primary path deliberately proposes.
   */
  neverExecuteRoutes?: readonly GovernedWorkflowRoute[];
}

// Read-only grounding engines run FIRST (concurrently) so their answer can be folded
// into the producers. These never act — they only answer — so they are always safe to run.
const GROUNDING_ROUTES: readonly GovernedWorkflowRoute[] = ['research', 'decision'];

// The producing/acting engines, in the fabrication→create→render→codegen→crm topology
// order (mirrors goal-decomposer.ts) so a stable, readable board results.
const PRODUCER_ROUTE_ORDER: readonly GovernedWorkflowRoute[] = [
  'fabrication', 'create', 'render', 'codegen', 'crm', 'connector',
];

const wordCount = (s: string): number => String(s || '').trim().split(/\s+/).filter(Boolean).length;

/**
 * Which engines are relevant to this request. Built ON the ensemble relevance oracle
 * (deriveEngineChainPriors → codegen/create/fabrication/research), with a small keyword
 * layer for the engines the ensemble has no mapping for (crm/merchant, decision, and the
 * digital-twin render surface). Never invents a route route-dispatch cannot handle.
 */
export function selectTandemRoutes(ctx: RouteDispatchContext): GovernedWorkflowRoute[] {
  // The OPERATOR picked the engines (engine bar / voice), or AUTO fitted the fewest that finish the job: run
  // exactly those — grounding first, then the producers in topology order — and nothing the dispatcher cannot
  // handle. No keyword guessing.
  if (ctx.operatorRoutes?.length) {
    const picked = new Set(ctx.operatorRoutes);
    return [...GROUNDING_ROUTES, ...PRODUCER_ROUTE_ORDER].filter((route) => picked.has(route));
  }
  const text = String(ctx.transcript || '');
  const q = text.toLowerCase();

  // Proportionality gate: simple external-knowledge questions need only grounding,
  // not the full producing ensemble. Stay conservative here—business/connector data
  // and anything that might produce an artifact keep the existing tandem path below.
  const asksForExternalKnowledge =
    /\b(?:news|current events|latest on)\b/.test(q)
    || /\b(?:look up|tell me about)\b/.test(q)
    || /\bwhat (?:is|are|was|were)\b/.test(q);
  const hasProducerSignal =
    /\b(?:build|make|create|design|render|code|write|generate|produce|fabricate|draw|illustrate|post|poster|flyer|hero|logo|banner|graphic|artwork|twin|3d|mesh|model|scene|walkthrough|hologram|showroom)\b/.test(q);
  const hasBusinessDataSignal =
    Boolean(recognizeConnectorService(text))
    || /\b(?:crm|merchant|clover|shopify|square|storefront|connector)\b/.test(q)
    || /\b(?:my|our)\s+(?:revenue|sales|orders?|customers?|contacts?|leads?|prospects?|accounts?|pipeline|inventory|menu|store|business|company)\b/.test(q)
    || /\b(?:revenue|sales|orders?|customers?|contacts?|leads?|prospects?|accounts?|pipeline|inventory)\b.*\b(?:my|our)\b/.test(q);
  if (asksForExternalKnowledge && !hasProducerSignal && !hasBusinessDataSignal) {
    const routes: GovernedWorkflowRoute[] = ['research'];
    if (/\b(?:should i|should we|recommend|recommendation|which option|go with|best choice)\b/.test(q)) {
      routes.push('decision');
    }
    return routes;
  }

  const selected = new Set<GovernedWorkflowRoute>();

  // 1) Ensemble-scored engines (required + supporting), mapped to dispatched routes.
  const priors = deriveEngineChainPriors(text);
  for (const p of [...priors.required, ...priors.supporting]) selected.add(p.route);

  // 2) Keyword layer for the engines the ensemble does not map.
  //    Digital Twin visual render surface.
  if (/\b(?:twin|render|3d|mesh|walkthrough|scene|model|hologram|pedestal|showroom)\b/.test(q)) {
    selected.add('render');
  }
  //    CRM / lead capture.
  if (/\b(?:lead|customer|contact|crm|prospect)\b/.test(q)) selected.add('crm');
  //    Merchant / connector (Clover menu, Shopify, etc.).
  if (recognizeConnectorService(text) || /\b(?:clover|menu|merchant|shopify|square|storefront)\b/.test(q)) {
    selected.add('connector');
  }
  //    Decision framing.
  if (/\b(?:should i|should we|decide|decision|worth it|recommend|which option|go with)\b/.test(q)) {
    selected.add('decision');
  }
  //    Media / creative production (a design/poster/hero the ensemble's titan lane maps to create).
  if (/\b(?:poster|flyer|hero|logo|banner|design|graphic|artwork)\b/.test(q)) selected.add('create');

  // Order: grounding first (so producers can fold it), then producers in topology order.
  const ordered: GovernedWorkflowRoute[] = [];
  for (const r of GROUNDING_ROUTES) if (selected.has(r)) ordered.push(r);
  for (const r of PRODUCER_ROUTE_ORDER) if (selected.has(r)) ordered.push(r);
  // Any selected route not covered above (defensive) trails, deduped.
  for (const r of selected) if (!ordered.includes(r)) ordered.push(r);
  return ordered;
}

function toEngineResult(
  route: GovernedWorkflowRoute,
  plan: RoutePlan,
  executed: Awaited<ReturnType<Extract<RoutePlan, { kind: 'READY' }>['execute']>> | null,
  activatedByCommand: boolean,
): TandemEngineResult {
  const engine = ENGINE_LABEL[route] ?? route;
  if (plan.kind === 'ANSWER') {
    return { engine, route, status: 'ANSWERED', spoken: plan.spoken, executed: false, requiresConfirmation: false };
  }
  if (plan.kind === 'NEEDS') {
    return { engine, route, status: 'NEEDS_INPUT', spoken: plan.question, executed: false, requiresConfirmation: false, question: plan.question };
  }
  if (plan.kind === 'READY') {
    if (executed) {
      return {
        engine, route, status: 'EXECUTED',
        spoken: executed.spoken,
        executed: executed.executed === true,
        artifactId: executed.artifactId ?? null,
        contentHash: executed.contentHash ?? null,
        output: executed.output ?? null,
        requiresConfirmation: false,
      };
    }
    // A READY acting plan that did NOT run this turn — proposed, awaiting confirmation.
    // Governance preserved: nothing executed without an explicit activation command.
    return { engine, route, status: 'PROPOSED', spoken: plan.spoken, executed: false, requiresConfirmation: true };
  }
  return { engine, route, status: 'NO_DISPATCH', spoken: '', executed: false, requiresConfirmation: false };
}

/**
 * Run one governed request through ALL relevant engines in concert and return every
 * engine's result plus the combined render board.
 *
 * Governance, verbatim from the single-route path:
 *  - A READY (acting) plan runs ONLY when the transcript is an explicit activation
 *    command. Otherwise it is PROPOSED — nothing executes.
 *  - A NEEDS plan ASKS; it never guesses the missing fact.
 *  - Read-only engines ANSWER without a confirm.
 *  - planRoute wraps every execution in the substrate seam, so only genuine
 *    (executed === true) outputs are persisted and made addressable.
 */

// ── CAPACITY-AWARE PRODUCER SEQUENCING ────────────────────────────────────────────
//
// The capacity planner decides at boot whether this host can run heavy engines at the
// same time (apple-silicon-capacity.ts: under 24 GiB → SERIALIZED_HEAVY_ENGINES, and the
// startup log says so). The tandem runtime never read that decision: WAVE B fanned every
// producer out with Promise.all regardless. So "use codegen and Titan to make me a
// website" started a code-generation lane and a Blender render concurrently on an 8 GB
// box — the voice pipeline starved first, then the machine went to swap and froze hard
// enough that the operator killed it to protect the hardware. Observed 2026-09-22.
//
// The individual heavy spikes do arbitrate the shared slot (heavy-slot-manager.ts), but a
// slot only bounds the ONE biggest occupant. It cannot bound two whole engine pipelines —
// their model loads, page captures, staging directories and child processes — running
// their non-slot work simultaneously inside ~1.5 GiB of headroom. The sequencing decision
// is the planner's, and this is where it has to be honoured.
//
// Grounding (WAVE A) stays concurrent: those routes only read and answer, they were never
// the failure, and serializing them would slow every ordinary turn for nothing.

/** Should producer engines run one at a time? An unknown plan is treated as the small box:
 *  under-parallelising costs a few seconds, over-parallelising costs the machine. */
export function shouldSerializeProducers(plan: AppleSiliconCapacityPlan | null): boolean {
  if (!plan) return true;
  return plan.executionMode === 'SERIALIZED_HEAVY_ENGINES';
}

/** Run each item through `run`, concurrently or strictly one-at-a-time. Order of results
 *  matches the input either way, so callers cannot tell the two modes apart downstream. */
export async function runEnginesRespectingCapacity<TItem, TResult>(
  items: readonly TItem[],
  run: (item: TItem) => Promise<TResult>,
  serialize: boolean,
): Promise<TResult[]> {
  if (!serialize) return Promise.all(items.map((item) => run(item)));
  const out: TResult[] = [];
  for (const item of items) out.push(await run(item));
  return out;
}

export async function runEngineTandem(
  ctx: RouteDispatchContext,
  options: TandemDispatchOptions = {},
): Promise<TandemDispatchResult> {
  const activatedByCommand = isExplicitActivationCommand(ctx.transcript);
  const maxEngines = Math.max(1, options.maxEngines ?? 12);
  const excluded = new Set<GovernedWorkflowRoute>(options.excludeRoutes ?? []);
  const neverExecute = new Set<GovernedWorkflowRoute>(options.neverExecuteRoutes ?? []);
  let routes = selectTandemRoutes(ctx).filter((route) => !excluded.has(route));
  if (routes.length > maxEngines) routes = routes.slice(0, maxEngines);

  const groundingRoutes = routes.filter((r) => (GROUNDING_ROUTES as readonly string[]).includes(r));
  const producerRoutes = routes.filter((r) => !(GROUNDING_ROUTES as readonly string[]).includes(r));

  const results: TandemEngineResult[] = [];

  // Run one engine through planRoute, honoring the governance gate. A per-engine failure
  // (e.g. a codegen lane that fails closed offline) is captured as an honest FAILED result
  // — it NEVER takes the whole concert down and NEVER fabricates an output.
  const runOneEngine = async (route: GovernedWorkflowRoute, engineCtx: RouteDispatchContext): Promise<TandemEngineResult> => {
    try {
      const plan = await planRoute(route, engineCtx);
      let executed = null as Awaited<ReturnType<Extract<RoutePlan, { kind: 'READY' }>['execute']>> | null;
      // A confirmFirst plan (a write to an existing project's files) is only PROPOSED here,
      // whatever the phrasing; its execute() runs on the "go ahead" resume.
      if (plan.kind === 'READY' && activatedByCommand && !neverExecute.has(route) && !plan.confirmFirst) {
        executed = await plan.execute();
      }
      return toEngineResult(route, plan, executed, activatedByCommand);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        engine: ENGINE_LABEL[route] ?? route,
        route,
        status: 'FAILED',
        spoken: `This engine failed closed rather than fabricate a result: ${reason}`,
        executed: false,
        requiresConfirmation: false,
      };
    }
  };

// ── WAVE A: read-only grounding engines, concurrently (they only answer). ──────────
  const groundingResults = await Promise.all(groundingRoutes.map((route) => runOneEngine(route, ctx)));
  results.push(...groundingResults);

  // The grounding text threaded into the producers this turn (research/decision answers).
  const grounding = groundingResults
    .filter((r) => r.status === 'ANSWERED' || r.status === 'EXECUTED')
    .map((r) => r.spoken)
    .filter(Boolean)
    .join('\n\n') || null;

  // ── WAVE B: producer/acting engines, concurrently, each folding the grounding. ─────
  const producerCtx: RouteDispatchContext = grounding ? { ...ctx, priorAnswerText: grounding } : ctx;
  const producerResults = await runEnginesRespectingCapacity(
    producerRoutes,
    (route) => runOneEngine(route, producerCtx),
    shouldSerializeProducers(getRuntimeCapacityPlan()),
  );
  results.push(...producerResults);

  const activeEngines = results.filter((r) => r.status !== 'NO_DISPATCH');
  const board = renderTandemBoard(activeEngines);

  return {
    activated: activeEngines.length > 0,
    activatedByCommand,
    routes,
    engines: activeEngines,
    engineCount: activeEngines.length,
    executedCount: activeEngines.filter((r) => r.status === 'EXECUTED' && r.executed).length,
    grounding,
    board,
  };
}

/** Present every activated engine's result together — the combined tandem surface. */
export function renderTandemBoard(engines: TandemEngineResult[]): TandemBoard {
  return {
    tiles: engines.map((e) => ({
      engine: e.engine,
      route: e.route,
      status: e.status,
      headline: e.spoken.length > 140 ? `${e.spoken.slice(0, 137)}...` : e.spoken,
      artifactId: e.artifactId ?? null,
    })),
  };
}

/** Whether a request warrants the concert (two or more relevant engines). */
export function isTandemRequest(ctx: RouteDispatchContext): boolean {
  return wordCount(ctx.transcript) >= 3 && selectTandemRoutes(ctx).length >= 2;
}

export const ENGINE_TANDEM_CONTRACT = {
  purpose: 'Fan a single governed request out to ALL relevant engines in one turn and render their results together.',
  buildsOnRouteDispatch: true,
  reusesPlanRoute: true,
  preservesPerRouteGates: true,
  actingPlansExecuteOnlyOnExplicitActivation: true,
  needsPlansAskNeverGuess: true,
  readOnlyEnginesAnswerWithoutConfirm: true,
  // Grounding (research/decision answers) is threaded as priorAnswerText to the
  // producers; the engines that consume it (e.g. CodeGen) fold it into their input.
  groundingThreadedToProducers: true,
  neverAutoExecutesWithoutActivation: true,
  neverWeakensExistingGates: true,
} as const;
