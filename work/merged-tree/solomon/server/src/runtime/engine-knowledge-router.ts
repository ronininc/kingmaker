import { referenceLibraryContext } from './knowledge-index.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { searchKnowledge, type KnowledgeEngineId } from './sovereign-knowledge-base.js';
import { deriveTaskRequirements, matchEnginesToTask } from './task-capability-selector.js';
import { parseOsirisLiveViewIntent } from './osiris-live-view-intent.js';

const TRIGGERS: Array<{ engine: KnowledgeEngineId; match: RegExp }> = [
  { engine:'codegen', match:/\b(?:code|app|software|website|api|script|program|debug|repository|automation|build|create|make)\b/i },
  { engine:'titan', match:/\b(?:visual|render|video|image|scene|world|animation|media|map|interactive|display|show)\b/i },
  { engine:'fabrication', match:/\b(?:fabricat\w*|manufactur\w*|cad|cnc|toolpath|3d print|physical|material|part)\b/i },
  { engine:'blender', match:/\b(?:blender|meshes?|materials?|geometry|3d(?:\s+model)?|rig(?:ging)?|animat\w*|procedural scene)\b/i },
  { engine:'godot', match:/\b(?:godot|game|simulation|interactive|physics|playable|scene|map|navigation|zoom)\b/i },
  { engine:'openaleph', match:/\b(?:investigate|relationship|entity|network|documents?|case|openaleph|link analysis)\b/i },
  { engine:'sandbox', match:/\b(?:attack|malware|security|untrusted|sandbox|exploit|vulnerability|suspicious)\b/i },
  { engine:'digital-twin', match:/\b(?:twin|projection|scenario|forecast|simulate|asset|machine|organization|what if)\b/i },
  { engine:'evidence', match:/\b(?:who|what|when|where|why|how|research|search|latest|current|source|evidence|weather|price|news|verify)\b/i },
];

export interface EngineInteractionContext {
  activeSurfaceKind?: string;
  /** Identity of the artifact currently on the live surface, used by barge-in refactors. */
  activeArtifactId?: string;
  activeEngineIds?: string[];
  projectType?: string;
  /** Active Project Twin or user-selected project room for memory isolation. */
  projectId?: string;
  uploadedContextKinds?: string[];
  /** Confirmed, task-relevant, memory-only room context. Never raw audio. */
  ambientContextFragments?: string[];
  /** Task-scoped local-vision description; raw frames never enter this type. */
  cameraContextPlain?: string;
  cameraContextSource?: 'TASK_SCOPED_LOCAL_VISION';
  /** Personalization hint from local speaker routing; never authorization. */
  speakerLabel?: string;
  /** Reversible creation branch opened by an operator barge-in. */
  neverTwinRefactor?: import('./never-twin-sandbox.js').NeverTwinRefactorContext;
}

export interface EngineActivation {
  id: KnowledgeEngineId;
  active: true;
  priority: number;
  role: 'REQUIRED' | 'SUPPORTING';
  reason: string;
  knowledgeShard: KnowledgeEngineId;
}

/** Keywords nominate shards; they never authorize or finalize the route. */
export function candidateKnowledgeEngines(text: string, context: EngineInteractionContext = {}): KnowledgeEngineId[] {
  const haystack = [text, context.activeSurfaceKind, context.projectType, ...(context.uploadedContextKinds ?? []), ...(context.ambientContextFragments ?? []).slice(0, 4), context.cameraContextPlain].filter(Boolean).join(' ');
  const matched = TRIGGERS.filter((trigger) => trigger.match.test(haystack)).map((trigger) => trigger.engine);
  for (const active of context.activeEngineIds ?? []) {
    if (['conductor','evidence','codegen','titan','fabrication','blender','godot','openaleph','sandbox','digital-twin'].includes(active)) matched.push(active as KnowledgeEngineId);
  }
  return [...new Set<KnowledgeEngineId>(['conductor', ...matched])].slice(0, 6);
}

/**
 * Resolve the engine graph from the whole interaction, not from a single word.
 * Candidate keywords provide recall; route, active surface and project state
 * provide precision. This function selects compute/knowledge only. Governance
 * separately decides whether any selected engine may execute.
 */
export function buildContextualEngineActivation(input: {
  query: string;
  route: GovernedWorkflowRoute;
  candidates?: KnowledgeEngineId[];
  context?: EngineInteractionContext;
}): EngineActivation[] {
  const query = String(input.query || '').toLowerCase();
  const context = input.context ?? {};
  const candidates = new Set(input.candidates ?? candidateKnowledgeEngines(query, context));
  const scores = new Map<KnowledgeEngineId, { score: number; required: boolean; reasons: string[] }>();
  const add = (id: KnowledgeEngineId, score: number, reason: string, required = false) => {
    const current = scores.get(id) ?? { score: 0, required: false, reasons: [] };
    current.score += score;
    current.required ||= required;
    if (!current.reasons.includes(reason)) current.reasons.push(reason);
    scores.set(id, current);
  };

  add('conductor', 100, 'Owns contextual selection and governance handoff.', true);
  // The work's typed requirements drive capability selection. Names in the
  // request have no authority; declarations match verbs, inputs and outputs.
  const taskRequirements = deriveTaskRequirements({ text: input.query, route: input.route });
  for (const match of matchEnginesToTask(taskRequirements, input.route)) {
    if (match.id === 'conductor') continue;
    add(match.id, match.score, `Capability declaration ${match.reasons.join(', ')}.`, match.role === 'REQUIRED');
  }
  const routePrimary: Partial<Record<GovernedWorkflowRoute, KnowledgeEngineId>> = {
    question: 'evidence', research: 'evidence', codegen: 'codegen', showcase: 'titan',
    fabrication: 'fabrication', decision: 'digital-twin', project: 'digital-twin',
  };
  const primary = routePrimary[input.route];
  if (primary) add(primary, 12, `Required by the ${input.route} route.`, true);

  for (const candidate of candidates) add(candidate, 2, 'Nominated by request or bounded interaction context.');

  const liveGeographicView = Boolean(parseOsirisLiveViewIntent(query));
  const visualIntent = !liveGeographicView && /\b(?:render|visual|video|image|scene|map|display|show|interactive|animate|4k|1080p)\b/.test(query);
  const currentInformation = /\b(?:current|latest|live|today|now|weather|news|price|search|research|source|verify)\b/.test(query);
  const securityIntent = /\b(?:attack|malware|exploit|vulnerability|untrusted|suspicious|sandbox|security)\b/.test(query);
  const investigationIntent = taskRequirements.needsRelationshipAnalysis;
  const startsFreshTask = taskRequirements.verbs.some(verb=>['BUILD','MODIFY','FABRICATE','READ_EXTERNAL','WRITE_EXTERNAL'].includes(verb));
  const continuation = !startsFreshTask && query.trim().split(/\s+/).length <= 12 && /^(?:(?:please|and)\s+)?(?:(?:show|open|zoom|pan|move|select|close|hide|continue|go|look)\b|(?:what about\s+)?(?:this|that|it|there|here)\b|(?:north|south|east|west|done)\b)/.test(query.trim());

  if (currentInformation) add('evidence', 8, 'The request depends on current or externally verified information.', true);
  if (/\bweather\b/.test(query)) add('titan', 8, 'Live weather is rendered as a voice-manipulatable report surface.', true);
  if (visualIntent || input.route === 'showcase') add('titan', 8, 'The requested result is a manipulatable visual surface.', true);
  if (securityIntent) { add('sandbox', 12, 'Untrusted or adversarial material requires isolated analysis.', true); add('codegen', 4, 'Code analysis supports the sandbox run.'); }
  if (investigationIntent) { add('openaleph', 9, 'Entity and relationship analysis is part of the requested work.', true); add('evidence', 5, 'Investigative claims require source evidence.'); }
  if (candidates.has('blender') && (visualIntent || input.route === 'showcase')) add('blender', 6, 'The visual request contains 3D, geometry, material, rigging, or animation context.');
  if (candidates.has('godot') && (visualIntent || /\b(?:game|simulation|physics|playable)\b/.test(query))) add('godot', 6, 'The request needs an interactive world, simulation, or physics runtime.');
  if (candidates.has('digital-twin') && ['decision','project','research'].includes(input.route)) add('digital-twin', 6, 'The task requires state, scenario, projection, or causal context.');
  if (candidates.has('codegen') && ['codegen','fabrication','showcase'].includes(input.route)) add('codegen', 5, 'CodeGen builds or adapts the executable tooling for this route.');
  if (input.route === 'fabrication') add('codegen', 5, 'CodeGen creates and tests the fabrication tooling and adapters.');
  if (input.route === 'showcase') add('codegen', 5, 'CodeGen supplies the orchestration, tools, and automation used by the render stack.');

  const activeSurface = String(context.activeSurfaceKind ?? '').toLowerCase();
  if (activeSurface && continuation) {
    add('titan', 10, `The command continues the active ${activeSurface} surface.`, true);
    if (/weather|evidence|report|map/.test(activeSurface)) add('evidence', 8, `The active ${activeSurface} surface owns the referenced data.`, true);
  }
  for (const active of context.activeEngineIds ?? []) {
    if (candidates.has(active as KnowledgeEngineId) && continuation) add(active as KnowledgeEngineId, 7, 'The request refers to the currently active engine output.', true);
  }

  return [...scores.entries()]
    .filter(([id, value]) => id === 'conductor' || value.required || value.score >= 5)
    .sort((a, b) => Number(b[1].required) - Number(a[1].required) || b[1].score - a[1].score || a[0].localeCompare(b[0]))
    .slice(0, 7)
    .map(([id, value], index) => ({
      id, active: true as const, priority: index + 1,
      role: value.required ? 'REQUIRED' as const : 'SUPPORTING' as const,
      reason: value.reasons.join(' '), knowledgeShard: id,
    }));
}

export async function retrieveEngineRoutingContext(input: { tenantId: string; query: string; context?: EngineInteractionContext; allowedDrawers?: KnowledgeEngineId[]; maxDrawers?: number; hitsPerDrawer?: number }): Promise<{
  candidates: KnowledgeEngineId[];
  knowledge: Array<{ title: string; summary: string; sourceKind: string; engineId: KnowledgeEngineId }>;
}> {
  const admitted = input.allowedDrawers ? new Set(input.allowedDrawers) : null;
  const maxDrawers=Math.max(0,Math.min(8,Math.trunc(input.maxDrawers??3)));
  const hitsPerDrawer=Math.max(0,Math.min(3,Math.trunc(input.hitsPerDrawer??1)));
  const candidates = candidateKnowledgeEngines(input.query, input.context).filter((engine)=>!admitted||admitted.has(engine)).slice(0,maxDrawers);
  const settled = await Promise.all(candidates.map(async (engine) => {
    try {
      const rows = await searchKnowledge({ tenantId: input.tenantId, query: input.query, limit: hitsPerDrawer, engineId: engine });
      return rows.map((row) => ({ title: `${engine} knowledge · ${row.source_id}`, summary: row.text.slice(0, 700), sourceKind: `ENGINE_SHARD:${engine}`, engineId: engine }));
    } catch { return []; }
  }));
  // Shared subject references are independent of tenant-private engine drawers.
  // A game task may need religion or literature; a CAD task may need history.
  const references = referenceLibraryContext(input.query).map(row => ({ ...row, engineId: 'conductor' as KnowledgeEngineId }));
  return { candidates, knowledge: [...references, ...settled.flat().slice(0, maxDrawers*hitsPerDrawer)] };
}
