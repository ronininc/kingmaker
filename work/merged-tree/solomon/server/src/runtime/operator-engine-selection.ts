// THE OPERATOR'S ENGINE PICK (operator, 2026-10-01): "I want to be able to activate them all together all at
// the same time or activate one or two of them … and then it uses those engines in tandem when I ask it
// something, and I also want to be able to activate this feature vocally."
//
// Held here, per tenant, rather than carried on each request, so a SPOKEN turn (submitted by the desktop main
// process) honours the same pick as a typed one. The engine bar and the voice command both set it; the live
// turn's engine concert reads it. Empty = Solomon picks the engines himself (the default).
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';

/** The engine families the operator picks from, and the routes each one runs through route-dispatch. */
export const ENGINE_FAMILY_ROUTES: Readonly<Record<string, readonly GovernedWorkflowRoute[]>> = {
  research: ['research'],
  decision: ['decision'],
  codegen: ['codegen'],
  titan: ['create', 'render'],
  fabrication: ['fabrication'],
  crm: ['crm'],
};
export const ENGINE_FAMILIES = Object.keys(ENGINE_FAMILY_ROUTES);

const picks = new Map<string, { families: string[]; at: string }>();

// ── AUTO (operator, 2026-10-01): "an auto option … that engages the automatically fitted engine activation
// sequence for where they are working and on what kind of outcome has been requested." No manual pick = AUTO.
export const WORKSPACES = ['console', 'crm', 'gods-eye', 'codegen', 'titan', 'fabrication', 'tasks'] as const;
export type Workspace = typeof WORKSPACES[number];
const workspaces = new Map<string, Workspace>();

/** A known workspace, or null. */
export function normalizeWorkspace(workspace: unknown): Workspace | null {
  return (WORKSPACES as readonly string[]).includes(String(workspace)) ? workspace as Workspace : null;
}
export function setOperatorWorkspace(tenantId: string, workspace: unknown): Workspace | null {
  const ws = normalizeWorkspace(workspace);
  if (ws) workspaces.set(tenantId, ws); else workspaces.delete(tenantId);
  return ws;
}
export function getOperatorWorkspace(tenantId: string): Workspace | null { return workspaces.get(tenantId) ?? null; }

// THE FEWEST ENGINES THAT STILL FINISH THE JOB (operator, 2026-10-02: "it should be selecting only one when it
// needs only one and using the minimum amount of engines for each task while still completing it"). A request
// is read as the DELIVERABLES it asks for, and each deliverable gets the ONE engine that produces it — the same
// requirement → engine bookkeeping the project twin keeps (a requirement is MISSING until an engine satisfies
// it). The route this turn already dispatched satisfies its own deliverable, so a one-deliverable request runs
// ONE engine and no concert. A second engine joins only for a second deliverable the operator actually asked
// for ("look up Vito's hours and build them a page"), or for records only that engine holds ("which of my leads
// should I call first"). A mention is never a deliverable: "what's the latest video from…" asks for an answer,
// not a render. Deterministic — no model call to choose engines.
export type Deliverable = 'answer' | 'decision' | 'code' | 'media' | 'part' | 'records';

/** The one engine that produces each deliverable. */
const DELIVERABLE_ENGINE: Readonly<Record<Deliverable, GovernedWorkflowRoute>> = {
  answer: 'research', decision: 'decision', code: 'codegen', media: 'create', part: 'fabrication', records: 'crm',
};
/** What a dispatched route already delivers by itself, so it is never paid for twice. The decision engine
 *  grounds its own verdict (it researches), so it covers a plain answer too. */
const ROUTE_DELIVERS: Readonly<Partial<Record<GovernedWorkflowRoute, readonly Deliverable[]>>> = {
  research: ['answer'], question: ['answer'], conversation: ['answer'], 'evidence-recall': ['answer'],
  introspection: ['answer'], project: ['answer'], world: ['answer'],
  decision: ['decision', 'answer'], codegen: ['code'], create: ['media'], render: ['media'], showcase: ['media'],
  fabrication: ['part'], crm: ['records'], connector: ['records'], 'guarded-mutation': ['records'],
};

const LEAD_IN = /^(?:(?:hey|ok|okay)\s+)?(?:solomon\b[,\s]*)?(?:please\s+|(?:can|could|would|will) you\s+|i (?:want|need) you to\s+|go ahead and\s+|let'?s\s+|help me\s+)*/;
const RECORD_NOUN = /\b(?:leads?|contacts?|customers?|clients?|deals?|prospects?|crm|pipeline|follow.?ups?)\b/;
const CODE_NOUN = /\b(?:site|website|web ?page|landing page|page|app|application|script|function|component|tool|api|program|code|dashboard|bot|extension|plugin|form)\b/;
const MEDIA_NOUN = /\b(?:video|film|movie|poster|logo|flyer|banner|reel|animation|scene|image|picture|graphic|artwork|thumbnail|illustration|commercial|3d model|render)\b/;
const PART_NOUN = /\b(?:part|bracket|mount|enclosure|case|piece|prototype|holder|stand|fixture)\b/;

/** The deliverable ONE clause asks for, or null when it asks for none (a mention, a fragment, an aside). */
function clauseDeliverable(raw: string, workspace: Workspace): Deliverable | null {
  const c = raw.trim().replace(LEAD_IN, '').trim();
  if (!c) return null;
  if (/^(?:add|log|save|record|update|enter|create|file|move|mark)\b/.test(c) && RECORD_NOUN.test(c)) return 'records';
  if (/^(?:build|code|write|program|make|create|scaffold|spin up|put together|set up)\b/.test(c) && CODE_NOUN.test(c)) return 'code';
  if (/^(?:render|make|create|design|draw|generate|produce|animate|film|edit|cut)\b/.test(c) && MEDIA_NOUN.test(c)) return 'media';
  if (/^(?:fabricate|machine|mill|cnc|3d print|print|cut)\b/.test(c) && (PART_NOUN.test(c) || /^(?:fabricate|cnc|3d print)\b/.test(c))) return 'part';
  // Questions about the operator's OWN records need the engine that holds them. In the CRM, "my list",
  // "my numbers" and "my calls" are CRM records too.
  const asks = /^(?:should (?:i|we)|which|what|who|when|where|why|how|is|are|does|do|did|can|list|show|tell|find|look up|check)\b/.test(c);
  const ownRecords = (/\b(?:my|our)\b/.test(c) && RECORD_NOUN.test(c))
    || (workspace === 'crm' && /\b(?:my|our)\s+(?:list|book|numbers|calls|board|day|week)\b/.test(c));
  if (asks && ownRecords) return 'records';
  if (/^(?:should (?:i|we)|help me decide|decide|which (?:one|option|is better|should)|is it worth|would it be better|compare)\b/.test(c)) return 'decision';
  if (/^(?:research|look up|find(?: out)?|search(?: for)?|check|verify|investigate|tell me|what|who|when|where|why|how|is|are|does|do|did|can|which|list|show me)\b/.test(c)) return 'answer';
  return null;
}

/** The deliverables a request asks for, in the order asked. A clause is a real ask only when it opens with one. */
export function deliverablesOf(transcript: string, workspace: Workspace = 'console'): Deliverable[] {
  const t = String(transcript ?? '').toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[?!.]+/g, ' ').replace(/\s+/g, ' ').trim();
  const out: Deliverable[] = [];
  for (const clause of t.split(/\s*(?:,|;|\band then\b|\bthen\b|\band also\b|\balso\b|\band\b)\s*/)) {
    const d = clauseDeliverable(clause, workspace);
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

export interface EngineFit {
  /** The fewest engines that finish the job, the dispatched route first. One entry = one engine, no concert. */
  routes: GovernedWorkflowRoute[];
  /** The engines the concert adds beyond the dispatched route (usually none). */
  extra: GovernedWorkflowRoute[];
  /** Each deliverable asked for, and which engine satisfies it. */
  needs: Array<{ deliverable: Deliverable; engine: GovernedWorkflowRoute; by: 'dispatched' | 'concert' }>;
  workspace: Workspace;
}

/** AUTO: the fewest engines that finish this request. Null when the app has not reported where the operator
 *  works (the turn then keeps the older keyword heuristic). A turn another lane already answered (no route
 *  dispatched) adds nothing: it is finished. */
export function fitEngineRoutes(input: { primaryRoute: string | null | undefined; transcript: string; workspace: Workspace | null }): EngineFit | null {
  if (!input.workspace) return null;
  const primary = (input.primaryRoute || null) as GovernedWorkflowRoute | null;
  // An unroutable or small-talk turn asks for nothing yet: fitting research to it ran a web search on
  // "confident." (live 2026-10-02, 21 s) before Solomon could even ask which engine was meant. The router
  // chose no engine, so explicit words ("build a landing page") still name theirs; a bare answer fits none.
  if (primary && /^(?:unknown|conversation)$/.test(primary)) {
    const named = deliverablesOf(input.transcript, input.workspace).filter((deliverable) => deliverable !== 'answer');
    const needs: EngineFit['needs'] = named.map((deliverable) => ({ deliverable, engine: DELIVERABLE_ENGINE[deliverable], by: 'concert' as const }));
    const extra = [...new Set(needs.map((need) => need.engine))];
    return { routes: extra, extra, needs, workspace: input.workspace };
  }
  const covered = new Set<Deliverable>(primary ? ROUTE_DELIVERS[primary] ?? [] : []);
  const needs: EngineFit['needs'] = [];
  const extra: GovernedWorkflowRoute[] = [];
  if (primary) {
    const asked = deliverablesOf(input.transcript, input.workspace);
    // The decision engine researches its own verdict: an answer asked alongside a decision needs no second engine.
    const answeredBy = covered.has('answer') ? primary : asked.includes('decision') ? DELIVERABLE_ENGINE.decision : null;
    for (const deliverable of asked) {
      // ONE ask: the engine the router chose for it is the engine for it (a regex never second-guesses the
      // router into a second engine) — unless it needs records only the CRM holds.
      const onlyAsk = asked.length === 1 && deliverable !== 'records';
      if (onlyAsk || covered.has(deliverable)) { needs.push({ deliverable, engine: primary, by: 'dispatched' }); continue; }
      const engine = deliverable === 'answer' && answeredBy ? answeredBy : DELIVERABLE_ENGINE[deliverable];
      const by = engine === primary ? 'dispatched' as const : 'concert' as const;
      needs.push({ deliverable, engine, by });
      if (by === 'concert' && !extra.includes(engine)) extra.push(engine);
    }
  }
  return { routes: [...(primary ? [primary] : []), ...extra], extra, needs, workspace: input.workspace };
}

/** Set the pick. Unknown families are dropped (never trusted from a client). Returns what was kept. */
export function setOperatorEngineSelection(tenantId: string, families: unknown): string[] {
  const kept = Array.isArray(families)
    ? [...new Set(families.map(String).filter((f) => Object.hasOwn(ENGINE_FAMILY_ROUTES, f)))]
    : [];
  if (kept.length) picks.set(tenantId, { families: kept, at: new Date().toISOString() });
  else picks.delete(tenantId);
  return kept;
}

export function getOperatorEngineFamilies(tenantId: string): string[] {
  return picks.get(tenantId)?.families ?? [];
}

/** The routes the picked engines run as, deduplicated. Empty when the operator has not picked. */
export function getOperatorEngineRoutes(tenantId: string): GovernedWorkflowRoute[] {
  return [...new Set(getOperatorEngineFamilies(tenantId).flatMap((f) => ENGINE_FAMILY_ROUTES[f] ?? []))];
}

export function __resetOperatorEngineSelection(): void { picks.clear(); workspaces.clear(); }
