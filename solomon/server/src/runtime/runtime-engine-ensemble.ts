import type { EngineInteractionContext } from './engine-knowledge-router.js';
import type { KnowledgeEngineId } from './sovereign-knowledge-base.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';

export type OutputAffordance = 'VOICE' | 'TEXT' | 'EVIDENCE_REPORT' | 'INTERACTIVE_MAP' | 'INTERACTIVE_WORLD' | 'CODE_WORKSPACE' | 'PHYSICAL_TWIN' | 'MEDIA_RENDER';

export interface EngineContribution {
  engineId: KnowledgeEngineId | 'dimos';
  /** A Conductor-owned capability assessment. This is not proof that the named
   * engine process ran, produced knowledge, or is installed. */
  contributionKind: 'CAPABILITY_ASSESSMENT';
  relevance: number;
  observation: string;
  suggestedAffordances: OutputAffordance[];
  compute: 'DETERMINISTIC_ROUTER';
  executionObserved: false;
}

export interface RuntimeEnsemble {
  contributions: EngineContribution[];
  outputAffordances: OutputAffordance[];
  elapsedMs: number;
}

/**
 * Conductor evaluates every engine profile on every turn. The returned records
 * are routing priors, not engine-produced observations and not execution claims.
 * Actual engine activity is emitted later by the selected adapter lifecycle.
 */
export function gatherRuntimeEngineContributions(query: string, context: EngineInteractionContext = {}): RuntimeEnsemble {
  const started = performance.now();
  const q = String(query || '').toLowerCase();
  const active = String(context.activeSurfaceKind || '').toLowerCase();
  const has = (pattern: RegExp) => pattern.test(q);
  const contribution = (engineId: KnowledgeEngineId | 'dimos', relevance: number, observation: string, suggestedAffordances: OutputAffordance[] = []): EngineContribution => ({
    engineId, contributionKind: 'CAPABILITY_ASSESSMENT', relevance, observation, suggestedAffordances, compute: 'DETERMINISTIC_ROUTER', executionObserved: false,
  });
  const map = has(/\b(?:map|location|directions?|navigate|nearby|street|satellite|terrain)\b/);
  const visual = map || has(/\b(?:show|display|visual|render|image|video|scene|world|interactive)\b/) || Boolean(active);
  const software = has(/\b(?:code|app|software|website|api|script|program|automation|build|debug)\b/);
  const physical = has(/\b(?:fabricat\w*|manufactur\w*|cad|cnc|toolpath|3d print|physical|part|material)\b/);
  const interactive = map || has(/\b(?:game|simulation|physics|playable|interactive|select|zoom)\b/);
  const investigate = has(/\b(?:investigate|relationship|entity|network|documents?|case|source|evidence|verify|current|latest)\b/);
  const hostile = has(/\b(?:attack|malware|exploit|vulnerability|untrusted|suspicious|security)\b/);
  const scenario = has(/\b(?:twin|projection|forecast|scenario|what if|simulate|asset|machine|organization)\b/);
  const perceived = Boolean(context.cameraContextPlain) || has(/\b(?:camera|look at|in front of me|room|person|gesture|body|object|physical space)\b/);
  const refactoringLive = context.neverTwinRefactor?.status === 'REFACTOR_BRANCH_OPEN';

  const contributions = [
    contribution('conductor', 1, 'Maintain one shared problem state and synthesize specialist constraints before execution.'),
    contribution('evidence', refactoringLive ? 1 : investigate || map ? .95 : .35, refactoringLive ? 'Read public web material as evidence for the correction branch; web content has no mutation authority.' : map ? 'Ground place, layer, freshness, and provenance before presenting a map.' : 'Separate known facts, current claims, assumptions, and missing proof.', investigate || refactoringLive ? ['EVIDENCE_REPORT'] : []),
    contribution('dimos', perceived ? .96 : .12, perceived
      ? 'Normalize task-relevant camera or spatial observations into a focusable scene before interpretation; observation never grants action authority.'
      : 'No physical or camera observation is relevant to this turn; remain available without fabricating a scene.', perceived ? ['INTERACTIVE_WORLD'] : []),
    contribution('codegen', software || visual || physical ? .82 : .3, 'Identify whether code, adapters, data transforms, or automation can realize and test the requested result.', software ? ['CODE_WORKSPACE'] : []),
    contribution('titan', visual ? .95 : .25, 'Choose the richest manipulatable visual representation supported by the available data.', map ? ['INTERACTIVE_MAP'] : visual ? ['MEDIA_RENDER'] : []),
    contribution('fabrication', physical ? .96 : .18, 'Check whether the result has physical geometry, material, tolerance, manufacturing, or device implications.', physical ? ['PHYSICAL_TWIN'] : []),
    contribution('blender', visual || physical ? .7 : .16, 'Check whether spatial geometry, materials, animation, compositing, or a rendered scene improves the result.', visual && !map ? ['MEDIA_RENDER'] : []),
    contribution('godot', interactive ? .88 : .16, 'Check whether live interaction, simulation, selection, navigation, or physics should be part of the experience.', map ? ['INTERACTIVE_MAP'] : interactive ? ['INTERACTIVE_WORLD'] : []),
    contribution('openaleph', investigate ? .84 : .15, 'Check whether entity extraction and relationship analysis can strengthen the evidence graph.', investigate ? ['EVIDENCE_REPORT'] : []),
    contribution('sandbox', refactoringLive ? 1 : hostile || software ? .8 : .2, refactoringLive ? 'Keep the live artifact frozen while the correction is rebuilt and tested in a disposable reversible branch.' : 'Define isolation and verification needed before generated or supplied code can affect trusted state.'),
    contribution('digital-twin', refactoringLive ? 1 : scenario || interactive || physical ? .8 : .25, refactoringLive ? 'Rewind to the verified checkpoint, preserve the spoken correction as authority, and advance only through a tested delta.' : 'Represent relevant people, places, assets, state, time, and alternatives in the shared twin.', map ? ['INTERACTIVE_MAP'] : scenario || refactoringLive ? ['INTERACTIVE_WORLD'] : []),
  ];
  const rankedAffordances = new Map<OutputAffordance, number>();
  for (const item of contributions) for (const affordance of item.suggestedAffordances) rankedAffordances.set(affordance, (rankedAffordances.get(affordance) ?? 0) + item.relevance);
  if (!rankedAffordances.size) rankedAffordances.set('VOICE', 1);
  const outputAffordances = [...rankedAffordances].sort((a,b) => b[1] - a[1]).map(([id]) => id);
  return { contributions, outputAffordances, elapsedMs: Math.max(0, performance.now() - started) };
}

// ── ENSEMBLE → CHAIN PRIORS ──────────────────────────────────────────────────
//
// gatherRuntimeEngineContributions scores EVERY engine on every turn, but nothing
// executed on those scores — they were display-only routing priors. This turns them
// into an ACTIONABLE seed for the multi-step chain: a high-relevance engine that maps
// to a DISPATCHED route becomes a REQUIRED hop; a next-tier engine is carried as
// SUPPORTING context. It NEVER invents a dispatch path — an engine with no dispatched
// route is dropped (never guessed) — and it only maps to routes route-dispatch handles.

// The REQUIRED band is deliberately ABOVE the codegen assessment's ceiling (0.82). codegen
// scores 0.82 for ANY software|visual|physical utterance — far too promiscuous to auto-seed a
// build hop (a bare "fabricate an enclosure" would wrongly pull in a website). So only the
// sharply on-topic engines (fabrication 0.96 on physical, titan 0.95 on visual, evidence 0.95 on
// investigate) can become REQUIRED hops; codegen falls to SUPPORTING and is seeded as a hop only
// by the explicit regex/surface decomposers, never by this broad prior.
const REQUIRED_RELEVANCE = 0.9;   // a sharply on-topic engine → a hop the chain runs
const SUPPORTING_RELEVANCE = 0.5; // a next-tier engine → context, not a hop

/**
 * Map an ensemble engine id to the GovernedWorkflowRoute route-dispatch actually
 * dispatches, or null when that engine has no dispatched lane (so the caller drops it
 * rather than emitting a route that would fall to NONE). Kept local and tiny so the
 * ensemble module stays self-contained (no import cycle through the route layer).
 */
function ensembleEngineToRoute(engineId: KnowledgeEngineId | 'dimos'): GovernedWorkflowRoute | null {
  switch (engineId) {
    case 'codegen': return 'codegen';
    case 'titan': return 'create';
    case 'fabrication': return 'fabrication';
    case 'evidence': return 'research';
    default: return null; // conductor/dimos/blender/godot/openaleph/sandbox/digital-twin — no dispatched lane in v1
  }
}

export interface EngineChainPrior {
  engineId: KnowledgeEngineId | 'dimos';
  route: GovernedWorkflowRoute;
  relevance: number;
  observation: string;
}

export interface EngineChainPriors {
  /** relevance ≥ REQUIRED_RELEVANCE and a dispatched route — deduped by route, highest relevance wins. */
  required: EngineChainPrior[];
  /** the next tier (SUPPORTING_RELEVANCE ≤ relevance < REQUIRED_RELEVANCE) with a dispatched route — context, not hops. */
  supporting: EngineChainPrior[];
}

/**
 * Derive the actionable REQUIRED/SUPPORTING chain priors from the ensemble scores.
 * The multi-step planner feeds `required` (two or more) into its hop list when the
 * regex decomposers found nothing; `supporting` rides along as context. This reads
 * the SAME cheap deterministic scores gatherRuntimeEngineContributions already
 * produces — it adds no engine run and no new dispatch path.
 */
export function deriveEngineChainPriors(query: string, context: EngineInteractionContext = {}): EngineChainPriors {
  const ensemble = gatherRuntimeEngineContributions(query, context);
  const required = new Map<GovernedWorkflowRoute, EngineChainPrior>();
  const supporting: EngineChainPrior[] = [];
  for (const c of ensemble.contributions) {
    const route = ensembleEngineToRoute(c.engineId);
    if (!route) continue;
    if (c.relevance >= REQUIRED_RELEVANCE) {
      const existing = required.get(route);
      if (!existing || c.relevance > existing.relevance) {
        required.set(route, { engineId: c.engineId, route, relevance: c.relevance, observation: c.observation });
      }
    } else if (c.relevance >= SUPPORTING_RELEVANCE) {
      supporting.push({ engineId: c.engineId, route, relevance: c.relevance, observation: c.observation });
    }
  }
  return { required: [...required.values()], supporting };
}
