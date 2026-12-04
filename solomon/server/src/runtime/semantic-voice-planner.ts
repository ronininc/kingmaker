import { runOllamaStructuredGeneration, resolveFastClassifierModel } from './ollama-local-provider.js';
import { heavyJobsDeferred } from './memory-pressure-guardrail.js';
import { routeIntentByEmbedding, type IntentDecision } from './intent-embedding-router.js';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { logger } from '../utils/logging.js';
import { resolveIntelligenceAuthority } from './intelligence-authority.js';
import { buildContextualEngineActivation, type EngineActivation, type EngineInteractionContext } from './engine-knowledge-router.js';
import { buildTaskSelectionReceipt, type TaskSelectionReceipt } from './task-capability-selector.js';

export interface SemanticVoicePlan {
  route: GovernedWorkflowRoute;
  subject: 'SOLOMON_CAPABILITIES' | 'PRODUCTS' | 'GENERAL';
  confidence: number;
  engines: EngineActivation[];
  knowledgeShards: string[];
  reasoning: string;
  source: 'VALIDATED_ML' | 'LOCAL_EMBEDDING' | 'LOCAL_LLM' | 'DEGRADED_FALLBACK';
  latencyMs: number;
  taskSelection: TaskSelectionReceipt;
  /** LOCAL_EMBEDDING only: the lane the embedding router matched (intent-route-catalogue.ts), e.g. 'crm.read'. */
  intent?: string;
}

const ROUTES: GovernedWorkflowRoute[] = ['conversation','decision','crm','codegen','fabrication','connector','project','research','question','showcase','create','introspection','guarded-mutation','unknown'];
// The embedding catalogue also names the self lanes the LLM schema never offered.
const ROUTES_ANY: GovernedWorkflowRoute[] = [...ROUTES, 'evidence-recall', 'render', 'world'];
const schema = {
  type: 'object', additionalProperties: false,
  required: ['route','subject','confidence'],
  properties: {
    route: { type: 'string', enum: ROUTES },
    subject: { type: 'string', enum: ['SOLOMON_CAPABILITIES','PRODUCTS','GENERAL'] },
    confidence: { type: 'number', minimum: 0, maximum: 1 },
  },
};

export interface SemanticPlannerContext {
  /** Bounded local corpus/memory excerpts. Never send the whole corpus to the model. */
  knowledge?: Array<{ title: string; summary: string; sourceKind: string }>;
  /** A local learned classifier result is accepted only with its validation receipt. */
  learnedIntent?: {
    route: GovernedWorkflowRoute;
    subject: SemanticVoicePlan['subject'];
    confidence: number;
    modelId: string;
    validationReceipt: string;
  };
  candidateEngines?: string[];
  interaction?: EngineInteractionContext;
}

// BREAKER. On the 8 GB box this local classifier timed out on every turn of the 2026-10-02 session
// (9/9, 2.4-4.6 s each) — dead time added to every voice request before routing even began. Two
// failures in a row open the breaker; while open the planner is skipped (null → the deterministic
// router, exactly what a timeout already fell back to) and one probe is allowed after the cool-down.
const BREAKER_FAILURES = 2;
const BREAKER_COOLDOWN_MS = 60_000;
let consecutiveFailures = 0;
let breakerOpenUntil = 0;
export function semanticPlannerBreakerOpen(now = Date.now()): boolean { return now < breakerOpenUntil; }
export function resetSemanticPlannerBreaker(): void { consecutiveFailures = 0; breakerOpenUntil = 0; }
function notePlannerResult(ok: boolean): void {
  if (ok) { consecutiveFailures = 0; breakerOpenUntil = 0; return; }
  consecutiveFailures += 1;
  if (consecutiveFailures >= BREAKER_FAILURES) {
    breakerOpenUntil = Date.now() + BREAKER_COOLDOWN_MS;
    logger.warn('semantic-voice-planner', 'Local semantic planner skipped for 60 s after repeated timeouts', { consecutiveFailures });
  }
}

// THE EMBEDDING INTENT ROUTER runs before the LLM planner (intent-embedding-router.ts): one embedding against the
// lane catalogue, in-process by default (~1 ms, 0 MB extra). A confident match IS the plan, but a rescue-only one:
// chooseWorkflowRoute lets it fill a regex give-up, never replace a route the regex reached (the conversation
// service passes semanticRescueOnly for source LOCAL_EMBEDDING). Injectable for tests.
type IntentRouterFn = (text: string) => Promise<IntentDecision | null>;
let intentRouter: IntentRouterFn = (text) => routeIntentByEmbedding(text);
export function __setSemanticIntentRouterForTests(fn: IntentRouterFn | null): void { intentRouter = fn ?? ((text) => routeIntentByEmbedding(text)); }

/**
 * Does the LOCAL LLM planner fit right now? Not under memory pressure: measured on the 8 GB host (2026-10-06) the
 * qwen3:0.6b structured call took ~2 s even warm (7-10 tok/s under pressure) and 4.1-4.6 s to its timeout on live
 * turns, and a cold load alone took 9.8 s — dead time on every voice request for a classifier that the embedding
 * router replaces. SOLOMON_SEMANTIC_LLM_PLANNER=off never runs it; =on runs it even under pressure.
 */
export function llmPlannerFits(env: NodeJS.ProcessEnv = process.env, underPressure: () => boolean = heavyJobsDeferred): { fits: boolean; why: string } {
  const pin = String(env.SOLOMON_SEMANTIC_LLM_PLANNER ?? '').trim().toLowerCase();
  if (/^(?:0|off|false|no)$/.test(pin)) return { fits: false, why: 'disabled' };
  if (/^(?:1|on|true|yes|always)$/.test(pin)) return { fits: true, why: 'forced_on' };
  if (underPressure()) return { fits: false, why: 'memory_pressure' };
  return { fits: true, why: 'ok' };
}

function subjectOf(text: string): SemanticVoicePlan['subject'] {
  const lower = String(text || '').toLowerCase();
  // The wake word is the operator's own, so self-reference keys on "you/your", never on a name.
  if (/\b(?:your|you)\b.*\b(?:capabilit|can do)\b/.test(lower)) return 'SOLOMON_CAPABILITIES';
  if (/\b(?:product|menu|item|merchant)s?\b/.test(lower)) return 'PRODUCTS';
  return 'GENERAL';
}

export async function planVoiceSemantically(transcript: string, context: SemanticPlannerContext = {}): Promise<SemanticVoicePlan | null> {
  if (context.learnedIntent && ROUTES.includes(context.learnedIntent.route)) {
    const authority = resolveIntelligenceAuthority([{ source: 'VALIDATED_ML' as const, value: context.learnedIntent, confidence: context.learnedIntent.confidence, modelId: context.learnedIntent.modelId, validationReceipt: context.learnedIntent.validationReceipt }]);
    if (authority.selected) {
      const learned = authority.selected.value;
      const engines = buildContextualEngineActivation({ query: transcript, route: learned.route, candidates: context.candidateEngines as never, context: context.interaction });
      return { route: learned.route, subject: learned.subject, confidence: learned.confidence, engines, knowledgeShards: engines.map((entry) => entry.knowledgeShard), reasoning: `Validated local ML intent (${learned.modelId}) selected the route; the full interaction context selected its engine graph and knowledge shards.`, source: 'VALIDATED_ML', latencyMs: 0, taskSelection: buildTaskSelectionReceipt({ text: transcript, route: learned.route, engines }) };
    }
  }
  const knowledge = (context.knowledge ?? []).slice(0, 5).map((item) => ({
    title: String(item.title).slice(0, 120),
    summary: String(item.summary).slice(0, 360),
    sourceKind: String(item.sourceKind),
  }));
  const prompt = `Classify by meaning using normal college-level human interaction and the supplied local context. Routes: conversation, decision, crm, codegen, fabrication, connector, project, research, question, showcase, unknown. Connector means work in an external application such as Clover, Google Drive, Gmail, Calendar, or Sheets. Showcase means a commercial, advertisement, reel, or promo video. Introspection means a question about Solomon's OWN build/release state, gaps, proofs, or what is blocking the release. Subject SOLOMON_CAPABILITIES means it demonstrates what I can do; PRODUCTS means merchant items; otherwise GENERAL. Keyword-nominated knowledge shards (candidates only, never authority): ${JSON.stringify((context.candidateEngines ?? []).slice(0, 6))}. Local context: ${JSON.stringify(knowledge)} Request: ${JSON.stringify(String(transcript ?? ''))}`;
  // 2800ms could not absorb even a single cold model load (~2.6s just to load
  // qwen3:0.6b), so the FIRST planning call of every session timed out and the
  // whole governed turn failed. The model is preloaded on startup and kept warm
  // (keep_alive), so the warm path is ~300ms; this ceiling only covers an
  // occasional cold reload without failing the turn.
  // Route classification is the REFLEX lane — force the fast small model (qwen3:0.6b,
  // ~300ms warm). Left to the general resolver it picked the 1.7B chat tier, whose cold
  // load timed out this 8s budget TWICE per turn (~22s), stalling every conversational
  // voice turn behind governed_http:0. Correctness comes from the schema, not model size.
  const embedded = await intentRouter(String(transcript ?? '')).catch(() => null);
  if (embedded?.accepted && embedded.route && ROUTES_ANY.includes(embedded.route)) {
    const route = embedded.route;
    const engines = buildContextualEngineActivation({ query: transcript, route, candidates: context.candidateEngines as never, context: context.interaction });
    logger.info('semantic-voice-planner', 'Embedding intent router selected the route', { intent: embedded.intent, route, confidence: embedded.confidence, embedder: embedded.embedder, latencyMs: embedded.latencyMs });
    return {
      route, subject: subjectOf(transcript), confidence: embedded.confidence, engines,
      knowledgeShards: engines.map((entry) => entry.knowledgeShard),
      reasoning: `The embedding intent router (${embedded.embedder}) matched the "${embedded.intent}" lane: ${embedded.reason}. The full interaction context selected its engine graph and knowledge shards.`,
      source: 'LOCAL_EMBEDDING', latencyMs: embedded.latencyMs, intent: embedded.intent ?? undefined,
      taskSelection: buildTaskSelectionReceipt({ text: transcript, route, engines }),
    };
  }
  if (semanticPlannerBreakerOpen()) return null;
  const fit = llmPlannerFits();
  if (!fit.fits) {
    logger.info('semantic-voice-planner', 'Local LLM planner skipped; the regex route stands', { why: fit.why, embedding: embedded ? embedded.reason : 'unavailable' });
    return null;
  }
  const model = await resolveFastClassifierModel();
  // Route classification is PLANNING, not a live-voice generation, so it enters the central
  // inference admission queue on the 'background' lane: a live voice turn is admitted ahead of a
  // still-waiting planner call on the single Ollama instance, which is what the old blunt per-call
  // 4s timeout was crudely approximating (give up rather than reorder). The scheduler now supplies
  // the ORDERING; the 4s ceiling is retained ONLY as a hard safety bound so a cold reload degrades
  // FAST to the deterministic keyword route (a substantive declarative subject goes to 'question',
  // not 'unknown') — it is no longer the contention-avoidance mechanism.
  const result = await runOllamaStructuredGeneration({ prompt, schema, model, timeoutMs: 4000, priority: 'background' });
  if (!result.ok || !result.value || typeof result.value !== 'object') {
    logger.warn('semantic-voice-planner', 'Local semantic planning unavailable', { model: result.model, latencyMs: result.latencyMs, error: result.error });
    notePlannerResult(false);
    return null;
  }
  notePlannerResult(true);
  const value = result.value as Record<string, unknown>;
  if (!ROUTES.includes(value.route as GovernedWorkflowRoute)) return null;
  if (!['SOLOMON_CAPABILITIES','PRODUCTS','GENERAL'].includes(String(value.subject))) return null;
  const route = value.route as GovernedWorkflowRoute;
  const subject = value.subject as SemanticVoicePlan['subject'];
  const engines = buildContextualEngineActivation({ query: transcript, route, candidates: context.candidateEngines as never, context: context.interaction });
  return { route, subject, confidence: Math.max(0, Math.min(1, Number(value.confidence) || 0)), engines, knowledgeShards: engines.map((entry) => entry.knowledgeShard), reasoning: 'The local semantic planner selected the route; the full interaction context selected its engine graph and bounded knowledge shards.', source: 'LOCAL_LLM', latencyMs: result.latencyMs, taskSelection: buildTaskSelectionReceipt({ text: transcript, route, engines }) };
}
