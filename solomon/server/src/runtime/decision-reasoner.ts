// DECISION REASONER — reason a decision's EXECUTIVE SUMMARY from the real question + the already-
// governed verdict + the accepted evidence, using a local model. This makes "decide by voice/typed"
// return an analysis of the actual question instead of the template boilerplate the audit flagged —
// WITHOUT changing the decision. The verdict, confidence, and every downstream governance gate
// (validateOutput, reconcileVerdict, the evidence-confidence ceiling) are unchanged and still bound
// this prose: the model EXPLAINS the governed decision, it does not make it. Fail-safe: any
// unavailability/timeout/empty output returns null and the deterministic template stands, so a dead
// reasoner is exactly the prior behaviour (and a dead endpoint fails fast).
//
// MODEL: default qwen3:1.7b — measured on the M3/8GB target it reasons a grounded decision summary in
// ~4.5s, whereas qwen3:4b took ~20s AND returned empty (its hidden-thinking output on 8GB). Both are
// Apache-2.0; SOLOMON_OLLAMA_DECISION_MODEL overrides it (e.g. qwen3:4b on a bigger-RAM host, with a
// larger SOLOMON_OLLAMA_DECISION_TIMEOUT_MS). think:false is set by runOllamaLocalReasoning so qwen3
// emits its answer rather than burying it in a `thinking` field.
import { AsyncLocalStorage } from 'node:async_hooks';
import { getInstalledOllamaModels, getInstalledOllamaModelSize, hostDerivedNumCtx, listResidentOllamaModels, measuredResidentModelBytes, pickBestGeneralModel, runOllamaLocalReasoning, effectiveRequestTimeoutMs, DEFAULT_PINNED_FAST_MODEL } from './ollama-local-provider.js';
import { heavyJobsDeferred } from './memory-pressure-guardrail.js';
import { isFloorTierHost } from './floor-model-load-guard.js';
import { measuredThroughput, planReasonerDegrade, planReasonerTier, type ReasonerTierPlan } from './reasoner-tier.js';
import { voiceModeActive, voicePinEnabled } from './voice-model-pin.js';
import { detectHostMemoryGb, modelFootprintGb } from './host-capacity.js';
import { runReasoningWithFallback } from './inference/reasoning-router.js';
import { lanPlacementEngaged } from './inference/lan-hosts.js';
import { LanPlacementRefusedError, type PlacementAuditContext } from './inference/lan-model-router.js';
import { productPhrases, brandsOf, officialBrandOf } from '../intelligence/official-source.js';
import { operatorDecisionFrame, type OperatorDecisionFrame } from '../intelligence/domain-frameworks.js';
import { formatStatedConfidence } from '../intelligence/stated-confidence.js';
import { logger } from '../utils/logging.js';
import { cleanSearchSnippet } from '../intelligence/search-snippet.js';
import { resolveAssistantIdentity } from './assistant-identity.js';

export type DecisionReasoner = (prompt: string, opts?: { timeoutMs?: number; audit?: PlacementAuditContext }) => Promise<string | null>;

// ── WHY THE ANALYSIS DID NOT REACH THE OPERATOR ──────────────────────────────
// Measured 2026-10-06 (typed, 23:38Z): a deferred decision acknowledged "I'll tell you when I have it", the
// advisory call timed out on the resident fast model under memory pressure, the reasoner returned null — and
// the turn delivered the governance template as "my read", with "It's ready — my read on … is on the board".
// The null carried no reason, so nothing downstream could say what happened. The decision engine's contract
// stays unchanged (null = keep the deterministic template; the certified record never carries this); the
// reason travels beside it in the caller's async context, and only the spoken composition reads it.
const analysisProbe = new AsyncLocalStorage<{ unavailable: string | null }>();

/** Record why no advisory analysis came back. The FIRST, most specific reason wins (a model timeout is noted
 *  before the generic "returned nothing" above it). A no-op outside withDecisionAnalysisProbe. */
export function noteDecisionAnalysisUnavailable(reason: string): void {
  const store = analysisProbe.getStore();
  const text = String(reason || '').replace(/\s+/g, ' ').trim();
  if (store && !store.unavailable && text) store.unavailable = text.slice(0, 150);
}

/** Forget a noted reason once an analysis did come back (a degraded retry succeeded after the first call failed). */
function clearDecisionAnalysisUnavailable(): void {
  const store = analysisProbe.getStore();
  if (store) store.unavailable = null;
}

/** Run a decision (engine + advisory reasoner) and learn, alongside its result, why the analysis is missing. */
export async function withDecisionAnalysisProbe<T>(fn: () => Promise<T>): Promise<{ value: T; analysisUnavailable: string | null }> {
  const store = { unavailable: null as string | null };
  const value = await analysisProbe.run(store, fn);
  return { value, analysisUnavailable: store.unavailable };
}

/**
 * The plain reason a model call left no analysis (pure). Said to the operator, so it names what happened and,
 * under memory pressure, why the small model and the short limit were in play — never a stack trace.
 */
export function describeAnalysisFailure(input: { error?: string | null; model?: string | null; preferred?: string | null; timeoutMs?: number | null; voicePinned?: boolean }): string {
  const error = String(input.error ?? '').trim();
  const model = String(input.model ?? '').trim();
  const fellBack = !!model && !!input.preferred && input.preferred !== model;
  const seconds = Number(input.timeoutMs) > 0 ? Math.round(Number(input.timeoutMs) / 1000) : 0;
  const why = fellBack
    ? `${input.voicePinned ? 'voice is on' : 'memory is tight'}, so it ran on the small resident model (${model})${seconds ? ` with a ${seconds}-second limit` : ''}`
    : seconds ? `it had ${seconds} seconds${model ? ` on ${model}` : ''}` : '';
  if (!error) return `the analysis model returned nothing${why ? ` (${why})` : ''}`;
  if (/timed?\s*out|timeout|deadline/i.test(error)) return `the analysis model ran out of time${why ? ` — ${why}` : ''}`;
  if (/ECONNREFUSED|ENOTFOUND|socket hang up|not reachable|unreachable/i.test(error)) return 'the local model runtime is not answering';
  return `the analysis model failed (${error.replace(/\s+/g, ' ').slice(0, 60)})`;
}

const MAX_SUMMARY_CHARS = 1400;

// The tuned 8 GB floor for the decision-summary model. On the M3/8GB target qwen3:1.7b
// reasons a grounded summary in ~4.5s; qwen3:4b took ~20s AND returned empty there. This
// stays the pick on a small host — but on a bigger box the model scales UP automatically.
const DECISION_FLOOR_MODEL = 'qwen3:1.7b';

/**
 * Host-elastic decision-summary model (pure/testable). Precedence:
 *   1. SOLOMON_OLLAMA_DECISION_MODEL env pin — always wins.
 *   2. The largest general model that fits this host (pickBestGeneralModel) — but only
 *      when it is genuinely LARGER than the floor, so a big box gets a bigger brain.
 *   3. The qwen3:1.7b floor otherwise — the small-hardware path is never removed.
 * This changes only which model EXPLAINS the governed decision; the verdict, confidence
 * and every governance gate are untouched.
 */
export function resolveDecisionModel(input: {
  pin?: string;
  installed: string[];
  hostMemoryGb: number;
  sizes?: Record<string, number>;
}): string {
  const pin = input.pin?.trim();
  if (pin) return pin;
  const scaled = pickBestGeneralModel(input.installed, { hostMemoryGb: input.hostMemoryGb, sizes: input.sizes });
  if (scaled && modelFootprintGb(scaled, input.sizes?.[scaled]) > modelFootprintGb(DECISION_FLOOR_MODEL)) return scaled;
  return DECISION_FLOOR_MODEL;
}

const decisionModel = (): string => resolveDecisionModel({
  pin: process.env.SOLOMON_OLLAMA_DECISION_MODEL,
  installed: getInstalledOllamaModels(),
  hostMemoryGb: detectHostMemoryGb(),
});
// Measured 2026-09-23: with no output cap and a 12s bound, every decision analysis timed out
// ("Ollama request timed out", both cold and warm) and the operator got only the risk template.
// qwen3:1.7b runs ~13 tok/s on the 8GB host, so a 3-5 sentence analysis needs a cap AND headroom.
// Standalone, a capped analysis took 16.8s and a repeat hit a 20s bound; in-server it shares the host with
// the governed review, so the decision analysis (not a voice-speed turn) gets 35s and a tighter cap.
const decisionTimeoutMs = (): number => Number(process.env.SOLOMON_OLLAMA_DECISION_TIMEOUT_MS) || 35000;
const DECISION_MAX_TOKENS = 220;
// Advice needs more headroom than the verdict explanation. Measured 2026-09-27 on the 8GB host: the advice
// prompt took 33.5s standalone (14s of it loading qwen3:1.7b after the 0.6b planner), so inside the loaded
// app the 35s bound always expired and the operator got the no-model lead. 60s keeps it inside a decision
// turn that already runs ~90s; SOLOMON_OLLAMA_ADVICE_TIMEOUT_MS overrides.
const adviceTimeoutMs = (): number => Number(process.env.SOLOMON_OLLAMA_ADVICE_TIMEOUT_MS) || 60000;

// What the Mac still gives the operator when the big host cannot take the analysis: the deterministic,
// governed review this advisory analysis only annotates.
const DECISION_EDGE_OFFER = 'give you the governed review and its levers without the deep analysis';

async function defaultReasoner(prompt: string, opts?: { timeoutMs?: number; audit?: PlacementAuditContext }): Promise<string | null> {
  // LAN PLACEMENT. Once the operator has configured a big host on the local network, this analysis is DEEP
  // REASONING and is placed there, its prompt already carrying the accepted evidence. It runs after every
  // governance transform (decision-engine.ts), so the big host sees only what the chain cleared. A big host
  // that is down or stops answering is said plainly (LanPlacementRefusedError, surfaced by
  // reasonDecisionSummary) and the analysis is NOT re-run on this Mac's small model. With no big host
  // configured, the Mac path below runs exactly as before.
  if (lanPlacementEngaged()) {
    const placed = await runReasoningWithFallback(prompt, {
      taskKind: 'deep-reasoning',
      purpose: 'decision-analysis',
      timeoutMs: opts?.timeoutMs ?? decisionTimeoutMs(),
      maxTokens: DECISION_MAX_TOKENS,
      minAcceptableChars: 20,
      edgeOffer: DECISION_EDGE_OFFER,
      audit: opts?.audit,
    });
    if (placed.ok) return placed.response;
    if (placed.operatorLine) throw new LanPlacementRefusedError(placed.operatorLine);
    noteDecisionAnalysisUnavailable('the analysis host on your network did not return an analysis');
    return null;
  }
  // UNDER MEMORY PRESSURE every interactive call is clamped to ~9 s (ollama-local-provider), which a cold
  // qwen3:1.7b cannot even load inside on the 8GB host — and trying evicts the resident voice model (measured
  // 2026-09-28: 1.7b 9s timeout → 0.6b 9s timeout → "couldn't settle the choice"). In VOICE mode the same holds
  // even without measured pressure (voice-model-pin.ts; SOLOMON_VOICE_PIN_SMALL_MODEL=off restores the old pick).
  // And the token budget must fit the clamp: 220 tokens at the measured 7-10 tok/s is ~27 s, so the analysis timed
  // out on every pressured call (2026-10-02..10-06). reasoner-tier.ts places the call on a RESIDENT model under
  // pressure and sizes its tokens to the time it really has; a failed call degrades once (resident model, half the
  // tokens) instead of returning nothing.
  const runtime = reasonerRuntime;
  const preferred = decisionModel();
  const voicePinned = runtime.voicePinned();
  const pressure = runtime.pressure();
  const requestedTimeoutMs = opts?.timeoutMs ?? decisionTimeoutMs();
  const resident = await runtime.resident();
  const plan = planReasonerTier({
    preferred, fast: DEFAULT_PINNED_FAST_MODEL, resident, pressure, voiceActive: voicePinned,
    footprintMb: runtime.footprintMb, requestedTimeoutMs, effectiveTimeoutMs: runtime.effectiveTimeoutMs(requestedTimeoutMs, pressure),
    maxTokens: DECISION_MAX_TOKENS, throughput: runtime.throughput, defaultTokensPerSecond: runtime.defaultTokensPerSecond(),
  });
  if (plan.tier === 'skip' || !plan.model) {
    logger.warn('decision-reasoner', 'No local model can finish an analysis inside the time it has; the governed review stands', { preferred, why: plan.why, timeoutMs: plan.timeoutMs });
    noteDecisionAnalysisUnavailable(describeAnalysisFailure({ error: 'timeout', model: preferred, preferred, timeoutMs: plan.timeoutMs, voicePinned }));
    return null;
  }
  if (plan.model !== preferred) logger.warn('decision-reasoner', voicePinned ? 'Voice mode: analysis runs on the resident fast model' : 'Memory pressure: analysis runs on the resident fast model', { preferred, model: plan.model, numPredict: plan.numPredict, why: plan.why });
  const started = Date.now();
  const first = await reasonOnce(prompt, plan.model, plan.timeoutMs, plan.numPredict, { preferred, voicePinned });
  if (first !== null) return first;
  const degrade = planReasonerDegrade({
    failed: plan, fast: DEFAULT_PINNED_FAST_MODEL, residentNow: await runtime.resident(), remainingMs: requestedTimeoutMs - (Date.now() - started),
    effectiveTimeoutMs: runtime.effectiveTimeoutMs(requestedTimeoutMs, runtime.pressure()), throughput: runtime.throughput, defaultTokensPerSecond: runtime.defaultTokensPerSecond(),
  });
  if (!degrade) return null;
  logger.info('decision-reasoner', 'Advisory analysis degraded to a shorter answer on a resident model', { from: plan.model, model: degrade.model, numPredict: degrade.numPredict });
  const degraded = await reasonOnce(prompt, degrade.model, degrade.timeoutMs, degrade.numPredict, { preferred, voicePinned });
  // The first attempt noted why it failed; a degraded answer that DID come back must not be reported as missing.
  if (degraded !== null) clearDecisionAnalysisUnavailable();
  return degraded;
}

/** The host seams the tier plan reads — injectable so the placement + degrade path is testable without Ollama. */
export interface ReasonerRuntime {
  run: typeof runOllamaLocalReasoning;
  resident: () => Promise<string[] | null>;
  pressure: () => boolean;
  voicePinned: () => boolean;
  footprintMb: (model: string) => number;
  throughput: (model: string) => number | null;
  effectiveTimeoutMs: (requestedMs: number, pressure: boolean) => number;
  defaultTokensPerSecond: () => number;
}
const defaultReasonerRuntime = (): ReasonerRuntime => ({
  run: runOllamaLocalReasoning,
  resident: () => listResidentOllamaModels(800),
  pressure: () => heavyJobsDeferred(),
  voicePinned: () => voicePinEnabled() && voiceModeActive(),
  // The MEASURED resident size at this host's context window when Solomon has seen it loaded; else the estimate.
  footprintMb: (model) => {
    const measured = measuredResidentModelBytes(model, hostDerivedNumCtx());
    return measured ? Math.round(measured / 1024 ** 2) : Math.round(modelFootprintGb(model, getInstalledOllamaModelSize(model)) * 1024);
  },
  throughput: measuredThroughput,
  effectiveTimeoutMs: (requestedMs, pressure) => effectiveRequestTimeoutMs(requestedMs, pressure),
  // Measured on the 8 GB M3 under its usual pressure: 7.4-10 tok/s for both 0.6b and 1.7b (2026-10-06).
  defaultTokensPerSecond: () => (isFloorTierHost() ? 8 : 20),
});
let reasonerRuntime: ReasonerRuntime = defaultReasonerRuntime();
export function __setReasonerRuntimeForTests(partial: Partial<ReasonerRuntime> | null): void { reasonerRuntime = partial ? { ...defaultReasonerRuntime(), ...partial } : defaultReasonerRuntime(); }
export type { ReasonerTierPlan };

async function reasonOnce(prompt: string, model: string, timeoutMs?: number, maxTokens: number = DECISION_MAX_TOKENS, context: { preferred?: string; voicePinned?: boolean } = {}): Promise<string | null> {
  const requestedMs = timeoutMs ?? decisionTimeoutMs();
  // What the socket will actually allow (clamped down under memory pressure) — the operator hears THIS limit.
  const boundMs = effectiveRequestTimeoutMs(requestedMs);
  const unavailable = (error: string | null, actualModel?: string) => noteDecisionAnalysisUnavailable(describeAnalysisFailure({
    error, model: actualModel || model, preferred: context.preferred, timeoutMs: boundMs, voicePinned: context.voicePinned,
  }));
  try {
    const out = await reasonerRuntime.run(prompt, { model, timeoutMs: requestedMs, maxTokens });
    if (!out) { unavailable(null); return null; }
    // Hitting the token cap is not a failure of the analysis — keep it, trimmed to its last full sentence.
    // (The provider flags a cap as an error, which silently discarded every long-ish analysis.)
    if (out.completion === 'truncated' && typeof out.response === 'string') return trimToSentence(out.response);
    if (out.error) {
      logger.warn('decision-reasoner', 'Advisory model call returned an error', { error: out.error, model: out.model, maxTokens });
      unavailable(out.error, out.model);
      return null;
    }
    if (typeof out.response !== 'string') unavailable(null, out.model);
    return typeof out.response === 'string' ? out.response : null;
  } catch (err) {
    // Silent before 2026-09-27: in the packaged app the advice call failed ~9s in with no trace while the
    // same call succeeded standalone. A failure here must say why (heavy-slot wait, timeout, endpoint).
    const error = String((err as Error)?.message ?? err);
    logger.warn('decision-reasoner', 'Advisory model call failed', { error, timeoutMs: requestedMs });
    unavailable(error);
    return null;
  }
}

export function trimToSentence(text: string): string | null {
  const t = String(text || '').trim();
  const end = Math.max(t.lastIndexOf('. '), t.lastIndexOf('.\n'), t.endsWith('.') ? t.length - 1 : -1);
  return end > 40 ? t.slice(0, end + 1) : null;
}

let activeReasoner: DecisionReasoner = defaultReasoner;
export function __setDecisionReasonerForTests(fn: DecisionReasoner): void { activeReasoner = fn; }
export function __resetDecisionReasoner(): void { activeReasoner = defaultReasoner; }
/** Tests: the Mac-local default reasoner itself (placement + token budget + degrade), with __setReasonerRuntimeForTests. */
export function __defaultDecisionReasonerForTests(prompt: string, opts?: { timeoutMs?: number }): Promise<string | null> { return defaultReasoner(prompt, opts); }

function evidenceLines(evidence: unknown): string {
  const e = evidence && typeof evidence === 'object' ? evidence as Record<string, unknown> : null;
  if (!e) return '';
  const str = (v: unknown): string => (typeof v === 'string' && v.trim() ? v.trim().replace(/\s+/g, ' ') : '');
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0) : []);
  const parts: string[] = [];
  // The actual retrieved CLAIMS live in the top-level fields (source records carry only title/url/
  // weight, no snippet) — so read them, not just titles, or the model gets "evidence" with no content.
  // Natively grounded answer (quoted live sources) when governed retrieval is unconfigured.
  const grounded = typeof e.groundedAnswer === 'string' ? e.groundedAnswer.trim() : '';
  if (grounded) parts.push(`Live sources (quoted):\n${grounded.slice(0, 1500)}`);
  const summary = str(e.summary) || str(e.answer) || str(e.rationale) || str(e.systemAssessment);
  if (summary) parts.push(`Summary: ${summary.slice(0, 700)}`);
  const drivers = list(e.keyDrivers).length ? list(e.keyDrivers) : list(e.keyPoints);
  if (drivers.length) parts.push(`Key drivers: ${drivers.slice(0, 6).map((d) => d.slice(0, 200)).join('; ')}`);
  const uncertainty = str(e.uncertaintyStatement);
  if (uncertainty) parts.push(`Uncertainty: ${uncertainty.slice(0, 300)}`);
  const contradictions = list(e.contradictions).length ? list(e.contradictions) : list(e.caveats);
  if (contradictions.length) parts.push(`Contradictions/caveats: ${contradictions.slice(0, 4).map((c) => c.slice(0, 200)).join('; ')}`);
  const records = Array.isArray(e.sources) ? e.sources as Array<Record<string, unknown>>
    : Array.isArray((e.retrievalResult as Record<string, unknown> | undefined)?.records) ? (e.retrievalResult as { records: Array<Record<string, unknown>> }).records
    : [];
  if (records.length) {
    // Last guard before the model reads it: a placeholder snippet from ANY upstream lane is not a source's words.
    const cited = records.slice(0, 6).map((s, i) => { const snip = cleanSearchSnippet(str(s.snippet)); return `  [${i + 1}] ${str(s.title) || str(s.url) || 'source'}${snip ? `: ${snip.slice(0, 200)}` : ''}`; });
    parts.push(`Sources:\n${cited.join('\n')}`);
  }
  return parts.join('\n');
}

// ── CHOICE QUESTIONS ──────────────────────────────────────────────────────────
// "Should I host client sites on Cloudflare Workers or Pages?" is a CHOICE. The governed verdict can only
// say whether acting is safe — it never picks — and "explain the verdict" produced a risk paragraph with
// no answer (measured 2026-09-23). For a choice, the advisory analysis PICKS, from the same accepted
// evidence, and says when the evidence cannot settle it. Still advisory: never the certified summary,
// and the verdict-contradiction guard below still applies.
const CHOICE_LEAD = /^\s*(?:should|shall)\s+(?:i|we)\b|^\s*which\b|^\s*what(?:'s|\s+is|\s+are)\s+(?:better|best)\b|^\s*is\s+it\s+better\b|^\s*do\s+you\s+recommend\b/i;
const CHOICE_ALTERNATIVE = /\b(?:or|vs\.?|versus|instead\s+of|rather\s+than)\b/i;
export function isChoiceQuery(query: string): boolean {
  const q = String(query || '').split('\n\nContext from an earlier step')[0]!; // the folded upstream is not the question
  return CHOICE_LEAD.test(q) && CHOICE_ALTERNATIVE.test(q);
}

function buildChoicePrompt(query: string, _verdict: string, _confidence: number, evidence: string): string {
  return [
    `You are ${resolveAssistantIdentity().name}, advising your operator on a CHOICE between options. A separate governance review decides whether acting is safe — do not comment on safety or approval. Your job is to PICK.`,
    'Rules: say plainly which option you would choose for THEIR situation and the one or two reasons that decide it, using ONLY the evidence below — never your own memory, which may be out of date. 2-4 sentences, first person, prose only, no greeting or sign-off.',
    'If the evidence does not settle the choice, say so honestly and name the one fact that would.',
    'Name the option ("I would pick X"); do not use the words approve, proceed, go ahead or move forward — whether to act is the governance review\'s call, not yours.',
    '',
    // The verdict is deliberately NOT shown here: shown it, the model kept writing "the governance review
    // indicated that acting is safe" under CONDITIONS. The contradiction guard still checks against it.
    `Question: ${query}`,
    evidence ? `Accepted evidence:\n${evidence}` : 'Accepted evidence: none — say you cannot pick without evidence and what would decide it.',
    '',
    'Your pick:',
  ].join('\n');
}

// ── THE OPERATOR'S OWN DECISION ───────────────────────────────────────────────
// "Should I raise prices at my taco truck?" is not a factual question and not a choice between named
// options — it is the operator asking for ADVICE on their own business. Measured 2026-09-27
// (sb-mujki7u1-mp84): it was answered with two Wikipedia quotes, CAC boilerplate, and an analysis written
// in the operator's voice ("I am considering raising prices at my taco truck"), with no recommendation,
// no levers and no ask for the numbers that would settle it. Advice mode leads with a CONDITIONAL
// recommendation to "you", names the levers and trade-offs (deterministic, from domain-frameworks — method,
// never a fact about their business), and asks for the operator's own numbers. Still advisory.
const ADVICE_LEAD = /^\s*(?:should|shall)\s+(?:i|we)\b|^\s*(?:is\s+it|would\s+it\s+be)\s+(?:worth|smart|wise|a\s+good\s+idea|time)\b|^\s*do\s+(?:i|we)\s+need\s+to\b|^\s*(?:is\s+now|now)\s+(?:a\s+good\s+)?time\s+to\b/i;
export function isOperatorDecisionQuery(query: string): boolean {
  const q = String(query || '').split('\n\nContext from an earlier step')[0]!;
  return ADVICE_LEAD.test(q) && !isChoiceQuery(q);
}

/** The operator's own decision phrased as a CHOICE ("should I do X first or Y first?"). The model-picked
 *  choice lane handles it when a model answers; with no pick, it is answered as operator advice instead. */
export function isOperatorChoiceQuery(query: string): boolean {
  const q = String(query || '').split('\n\nContext from an earlier step')[0]!;
  return ADVICE_LEAD.test(q) && isChoiceQuery(q);
}

function buildAdvicePrompt(query: string, frame: OperatorDecisionFrame | null, evidence: string): string {
  return [
    `You are ${resolveAssistantIdentity().name}, advising your operator — the person who asked — on a decision about THEIR OWN business. Speak TO them: "you" and "your". Use "I" only for your own advice ("I would…"). Never write as the operator: never "I am considering…", never "my truck" or "my business".`,
    // A TEMPLATE, not an example sentence: given a concrete example, qwen3:1.7b copied it verbatim.
    'Lead with ONE conditional recommendation sentence in the shape "I would <what you would do> if <condition>, and <the alternative> if <the opposite condition>." — in your own words, for THIS question. Then name two or three of the levers below and the trade-off of each, for their situation.',
    'You do NOT know their prices, costs, volume or competitors — never state or guess any number about their business. Use the background below only if it genuinely bears on their situation; general trivia is not evidence about them. 3-5 sentences, prose only, no headers, lists, greeting or sign-off. Do not use the words approve, proceed, go ahead or move forward.',
    '',
    `Their question: ${query}`,
    frame?.levers.length ? `Levers that decide it:\n${frame.levers.map((l) => `- ${l}`).join('\n')}` : 'Levers that decide it: reason from what the answer would depend on for a business like theirs.',
    evidence ? `Background found online (general, not their numbers):\n${evidence}` : 'Background found online: none.',
    '',
    'Your advice:',
  ].join('\n');
}

/**
 * Drop sentences written in the OPERATOR's voice ("I am considering raising prices at my taco truck") —
 * a small model echoing the question back as its own. Returns null if too little remains to be advice.
 */
export function stripOperatorVoice(text: string, question: string): string | null {
  const t = String(text || '').trim();
  if (!t) return null;
  const owned = [...String(question || '').matchAll(/\bmy\s+([a-z][\w'-]*(?:\s+[a-z][\w'-]*)?)/gi)].map((m) => m[0]!.toLowerCase());
  const sentences = t.split(/(?<=[.!?])\s+/);
  const kept = sentences.filter((s) => {
    const low = s.toLowerCase();
    if (/\bI(?:'m|\s+am|\s+was)\s+(?:considering|thinking\s+(?:about|of)|planning|wondering|looking\s+(?:at|to)|trying\s+to\s+decide)\b/i.test(s)) return false;
    if (owned.some((phrase) => low.includes(phrase))) return false;
    if (/\bmy\s+(?:business|truck|shop|store|restaurant|company|customers|prices|costs|margins?)\b/i.test(s)) return false;
    return true;
  });
  const out = kept.join(' ').trim();
  return out.length >= 40 ? out : null;
}

/** Under CONDITIONS, advice that is itself conditional ("raise if…, hold if…") is the verdict, not a contradiction. */
function adviceContradictsVerdict(advice: string, verdict: string): boolean {
  const v = String(verdict || '').toUpperCase();
  if ((v === 'CONDITIONS' || v === 'CONDITIONAL') && /\b(?:if|unless|once|provided|depends|only\s+when)\b/i.test(advice)) {
    return APPROVE_LANG.test(advice.replace(NEGATED_APPROVE, ' ')) && !CONDITION_QUALIFIER.test(advice);
  }
  return contradictsVerdict(advice, verdict);
}

export const ADVICE_NO_MODEL_LEAD = "I can't honestly say yes or no without your numbers — it turns on the levers below.";

/** The quoted live sources, as short background bullets (max 2). Empty when the summary quoted none. */
function backgroundBullets(governedSummary: string): string[] {
  return quotedSources(governedSummary).slice(0, 2).map((q) => `• "${q.quote.length > 180 ? `${q.quote.slice(0, 180).replace(/\s+\S*$/, '')}…` : q.quote}" — ${q.title}`);
}

/**
 * The spoken answer for an operator's own decision (pure). Order is the point: the conditional
 * recommendation, the levers and trade-offs, the numbers that would settle it — and only THEN general
 * background, labelled as such, with the governed verdict and the run's confidence. Advisory throughout:
 * the certified decision record is the engine's executiveSummary, unchanged.
 */
export function composeOperatorAdvice(input: {
  query: string;
  analysis?: string | null;
  governedSummary?: string | null;
  verdict?: string | null;
  confidence: number;
  /** Why the model's advice is missing (withDecisionAnalysisProbe). Labels the rest as the best effort it is. */
  analysisUnavailable?: string | null;
}): string {
  const frame = operatorDecisionFrame(input.query);
  const analysis = String(input.analysis ?? '').trim();
  const parts: string[] = [analysis ? `My read (advisory): ${analysis}` : `My read (advisory): ${ADVICE_NO_MODEL_LEAD}`];
  const unavailable = String(input.analysisUnavailable ?? '').trim();
  if (!analysis && unavailable) parts.push(`Best effort, not a recommendation: my analysis didn't finish: ${unavailable}. What follows is the checklist that decides it.`);
  if (frame?.levers.length) parts.push(`What decides it:\n${frame.levers.map((l) => `• ${l}`).join('\n')}`);
  const needs = frame?.needs.length ? frame.needs : ['your current numbers for what you want to change', 'what it costs you today', 'what you could absorb if it goes wrong'];
  parts.push(`What I need from you: ${needs.join('; ')}. Give me those and I'll put numbers on it.`);
  const background = backgroundBullets(String(input.governedSummary ?? ''));
  if (background.length) parts.push(`Background I found (general, not your numbers):\n${background.join('\n')}`);
  parts.push(`Governed review: ${String(input.verdict || 'CONDITIONS')} — advice, not a certified decision. Confidence: ${formatStatedConfidence(input.confidence)}.`);
  return parts.join('\n\n');
}

function buildPrompt(query: string, verdict: string, confidence: number, evidence: string): string {
  return [
    'You are a governed business-decision analyst. A deterministic governance layer has ALREADY set the VERDICT below — you do NOT change it or contradict it; you explain the reasoning behind it.',
    'Rules: 3-5 sentences, specific to THIS question, honest about uncertainty, and use ONLY the evidence provided — never invent facts, numbers, or sources. Prose only; no headers or lists. Speak in the FIRST person as Solomon (use "I" / "my"); NEVER refer to yourself as "Solomon" in the third person; do NOT sign off, greet, or add a closing line.',
    '',
    `Question: ${query}`,
    `Governed verdict: ${verdict} (confidence ${Math.round((Number(confidence) || 0) * 100)}%)`,
    evidence ? `Accepted evidence:\n${evidence}` : 'Accepted evidence: none was accepted — say so honestly and do not fabricate support.',
    '',
    'Write the reasoned executive summary now:',
  ].join('\n');
}

function sanitize(raw: string | null): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/\r/g, '').trim();
  if (text.length < 20) return null; // too short to be a real analysis — keep the deterministic template
  return text.length > MAX_SUMMARY_CHARS ? `${text.slice(0, MAX_SUMMARY_CHARS).replace(/\s+\S*$/, '')}…` : text;
}

// This reasoner runs AFTER the governance output-validator and the uncertainty scrub, so its prose is
// NOT re-checked by them. Guard the one thing that would mislead: a summary whose decision language
// contradicts the finalized verdict (e.g. "proceed" under a BLOCKED verdict, or "denied" under an
// APPROVED one). On any contradiction we discard the model text so the deterministic, already-validated
// template stands — the model may explain the governed decision, never override how it reads.
const APPROVE_LANG = /\b(approv\w*|proceed|go\s*ahead|green[-\s]?light|authoriz\w*|move\s+forward|cleared?\s+to)\b/i;
const DENY_LANG = /\b(block\w*|denied|deny|reject\w*|prohibit\w*|declin\w*|do\s+not\s+proceed|must\s+not\s+proceed|halt\w*)\b/i;
const CONDITION_QUALIFIER = /\b(condition\w*|provided|subject\s+to|pending|contingent|require\w*|caveat|only\s+if|once\b)\b/i;
// A NEGATED approval ("do not proceed", "must not move forward", "cannot be approved") is a DENIAL, not an
// approval — but the bare verb inside it ("proceed"/"approved") would otherwise trip APPROVE_LANG. Strip these
// before testing approval so a compliant blocked-explanation ("I recommend that you do not proceed") is not
// misread as approval-under-BLOCKED and silently discarded. DENY_LANG already recognizes these as denials.
const NEGATED_APPROVE = /\b(?:do(?:es)?\s+not|do\s*n['’]?t|must\s+not|mustn['’]?t|should\s+not|shouldn['’]?t|shall\s+not|will\s+not|won['’]?t|cannot|can\s*not|can['’]?t|never|no(?:t)?)\s+(?:be\s+|yet\s+)*(?:approv\w*|proceed|go\s*ahead|move\s+forward|authoriz\w*|clear\w*|green[-\s]?light)\b/gi;
// A RECOMMENDATION-AGAINST / advise-waiting / hold-off advisory ("I recommend against this purchase",
// "I advise waiting", "I would hold off", "I do not recommend") is a refusal that contradicts an APPROVED
// verdict, but it uses no approval verb (so NEGATED_APPROVE misses it) and no block/deny/reject verb (so
// DENY_LANG misses it). Recognize it explicitly and fold it into the denial signal. Matches:
//   recommend/advise/suggest/counsel + against; recommend/advise/suggest + wait/hold/delay/postpone/defer;
//   "hold off"; and negated recommend/advise/suggest ("do not recommend", "would not advise").
// NOTE: a semantic verdict-check would be more robust than this third round of pattern accretion.
const RECOMMEND_AGAINST = /\b(?:recommend\w*|advis\w*|suggest\w*|counsel\w*)\s+against\b|\b(?:recommend\w*|advis\w*|suggest\w*)\s+(?:that\s+you\s+|you\s+)?(?:wait\w*|hold\w*|delay\w*|postpon\w*|defer\w*)\b|\bhold\s+off\b|\b(?:do(?:es)?\s+not|do\s*n['’]?t|would\s+not|wouldn['’]?t|should\s+not|shouldn['’]?t|cannot|can\s*not|can['’]?t)\s+(?:recommend\w*|advis\w*|suggest\w*)\b/i;
function contradictsVerdict(summary: string, verdict: string): boolean {
  const v = String(verdict || '').toUpperCase();
  // A negated approval ("I cannot approve this", "it should not move forward", "must not proceed") is a
  // DENIAL, but DENY_LANG does not recognize those phrasings — so classify EVERY negated-approval form as
  // a denial here, before NEGATED_APPROVE strips it, or a contradictory advisory would slip past an
  // APPROVED verdict. (Use a fresh, non-global regex so the shared /g NEGATED_APPROVE lastIndex is untouched.)
  const negatedApprove = new RegExp(NEGATED_APPROVE.source, 'i').test(summary);
  const approve = APPROVE_LANG.test(summary.replace(NEGATED_APPROVE, ' '));
  const deny = DENY_LANG.test(summary) || negatedApprove || RECOMMEND_AGAINST.test(summary);
  if (v === 'APPROVED' || v === 'APPROVE') return deny;                 // an approval must not read as a denial
  if (v === 'BLOCKED' || v === 'BLOCK' || v === 'DENIED') return approve; // a block must not read as an approval
  if (v === 'ESCALATED' || v === 'ESCALATE' || v === 'REVIEW') return approve || deny; // escalation is deferral, not a decision
  if (v === 'CONDITIONS' || v === 'CONDITIONAL') return deny || (approve && !CONDITION_QUALIFIER.test(summary)); // conditional: no hard denial, no UNqualified approval
  return false;
}

// ── A PICK MUST BE SUPPORTED ─────────────────────────────────────────────────
// Measured live 2026-09-23: the 1.7b pick said Square has "lower processing fees" and Pages is "more
// cost-effective" — neither in its sources. A pick whose REASONS are not in the evidence is not shown.
// Operator direction: complete the task without lowering output — so an unsupported local pick is retried
// on the stronger overflow model (Kimi → NIM, when configured, through the router's egress gate), and if
// no supported pick exists the answer says the evidence does not settle it, rather than inventing one.
const PICK_STOP = new Set(['would', 'should', 'could', 'pick', 'choose', 'option', 'because', 'their', 'there', 'which', 'these', 'those', 'about', 'while', 'where', 'better', 'suited', 'choice', 'evidence', 'source', 'sources', 'situation', 'recommend', 'based', 'since', 'given', 'makes', 'shows', 'suggests', 'think', 'reason', 'reasons', 'decide', 'decides', 'settle', 'other']);
function reasonWords(text: string, exclude: string): string[] {
  const skip = new Set((exclude.toLowerCase().match(/[a-z]{5,}/g) ?? []));
  return (text.toLowerCase().match(/[a-z]{5,}/g) ?? []).filter((w) => !PICK_STOP.has(w) && !skip.has(w));
}
/** True when most of the pick's own reasoning words appear in the evidence it was given. */
export function pickSupportedByEvidence(pick: string, evidenceText: string, question: string): boolean {
  if (/\bcannot pick\b|\bcan't pick\b|\bdoes not settle\b|\bdoesn't settle\b/i.test(pick)) return true; // an honest no-pick invents nothing
  const words = [...new Set(reasonWords(pick, question))];
  if (words.length === 0) return true;
  const ev = evidenceText.toLowerCase();
  const found = words.filter((w) => ev.includes(w.slice(0, 5))).length;
  return found / words.length >= 0.6;
}

// ── THE MAKER SAID SO ─────────────────────────────────────────────────────────
// Live 2026-09-23: with Cloudflare's own docs quoting "Start new projects with Workers." as the LEAD source,
// the 1.7b model picked Pages (citing a case study) — and a word-overlap support check cannot catch a
// misreading. When an OFFICIAL source (the maker's own domain) states an explicit recommendation that
// names exactly one of the options, that quoted sentence IS the pick — deterministic, cited, no model.
const RECOMMEND_CUE = /\b(?:recommend(?:s|ed)?|start\s+new\s+projects\s+(?:with|on)|use\s+\S+(?:\s+\S+)?\s+for\s+(?:all\s+)?new|(?:is|are)\s+(?:now\s+)?(?:the\s+)?(?:recommended|preferred|default)|we\s+suggest|should\s+(?:use|start\s+with))\b/i;

export interface OfficialRecommendation { option: string; sentence: string; title: string; url: string }

/** Parse the natively grounded answer's quoted bullets: • "quote" — Title (url). */
function quotedSources(grounded: string): Array<{ quote: string; title: string; url: string }> {
  const out: Array<{ quote: string; title: string; url: string }> = [];
  const re = /•\s*"([^"]+)"\s*\n\s*—\s*(.+?)\s*\((https?:\/\/[^)\s]+)\)/g;
  for (const m of grounded.matchAll(re)) out.push({ quote: m[1]!, title: m[2]!, url: m[3]! });
  return out;
}

export function officialRecommendation(question: string, evidence: unknown): OfficialRecommendation | null {
  const grounded = evidence && typeof evidence === 'object' && typeof (evidence as { groundedAnswer?: unknown }).groundedAnswer === 'string'
    ? (evidence as { groundedAnswer: string }).groundedAnswer : '';
  if (!grounded) return null;
  const brands = brandsOf(question);
  // What distinguishes each option: its last word ("Cloudflare Workers" → "workers"), or the whole phrase.
  const options = productPhrases(question).map((p) => ({ phrase: p, key: p.split(/\s+/).pop()!.toLowerCase() }));
  if (options.length < 2 || !brands.length) return null;
  for (const src of quotedSources(grounded)) {
    if (!officialBrandOf(src.url, brands)) continue;
    for (const sentence of src.quote.split(/(?<=[.!?])\s+/)) {
      if (!RECOMMEND_CUE.test(sentence)) continue;
      const named = options.filter((o) => new RegExp(`\\b${o.key}\\b`, 'i').test(sentence));
      if (named.length === 1) return { option: named[0]!.phrase, sentence: sentence.trim(), title: src.title, url: src.url };
    }
  }
  return null;
}

export function formatOfficialPick(r: OfficialRecommendation): string {
  return `The maker's own documentation settles it: "${r.sentence}" (${r.title}, ${r.url}). So I'd pick ${r.option}.`;
}

export const NO_GROUNDED_PICK = "I can't make a grounded pick from this evidence — the sources don't say enough about how the options differ for your case. The governed review below shows what they do say.";

/** Retry an unsupported pick on the overflow tier (never local again). Null when none is configured or usable. */
async function overflowPick(prompt: string): Promise<string | null> {
  try {
    const r = await runReasoningWithFallback(prompt, { purpose: 'decision-choice-pick', allowEscalation: true, containsSensitiveData: false, minAcceptableChars: 20 }, {
      localReasoner: async () => ({ ok: false, endpoint: '', model: '', response: '', error: 'local pick unsupported by its evidence' }) as never,
    });
    return r.ok && r.escalated ? r.response : null;
  } catch { return null; }
}

/** The plain operator line when the big host could not take the analysis; null for any other failure. */
function placementRefusalLine(error: unknown): string | null {
  return error instanceof LanPlacementRefusedError ? error.operatorLine : null;
}

/**
 * Reason the executive summary for a governed decision. Returns null (fail-safe) when there is no
 * query, no reasoner available, or the model produced nothing usable — the caller then keeps the
 * deterministic template. When a configured big host on the LAN could not take the analysis, returns
 * that plain operator line instead (never a small-model stand-in). Never throws.
 */
export async function reasonDecisionSummary(input: {
  query: string;
  verdict: string;
  confidence: number;
  evidence?: unknown;
  /** Who a LAN placement of this analysis is audited under (hash-chained ledger). */
  audit?: PlacementAuditContext;
}): Promise<string | null> {
  const query = String(input?.query || '').trim();
  if (!query) return null;
  const verdict = String(input.verdict || 'CONDITIONS');
  const evidence = evidenceLines(input.evidence);
  const choice = isChoiceQuery(query);
  // A maker's explicit recommendation settles a choice before any model is asked (no model time spent).
  if (choice) {
    const official = officialRecommendation(query, input.evidence);
    if (official && !contradictsVerdict(formatOfficialPick(official), verdict)) return formatOfficialPick(official);
  }
  if (!choice && isOperatorDecisionQuery(query)) {
    let rawAdvice: string | null;
    // A refused LAN placement is not model prose: its plain line is the analysis the operator hears.
    try { rawAdvice = await activeReasoner(buildAdvicePrompt(query, operatorDecisionFrame(query), evidence), { timeoutMs: adviceTimeoutMs(), audit: input.audit }); } catch (error) { return placementRefusalLine(error); }
    const advice = stripOperatorVoice(sanitize(rawAdvice) ?? '', query);
    if (advice && !adviceContradictsVerdict(advice, verdict)) return advice;
    logger.warn('decision-reasoner', 'Advice dropped — the no-model lead is spoken instead', {
      reason: !rawAdvice ? 'no model output' : !advice ? 'too little left after removing operator-voice sentences' : 'contradicts the governed verdict',
      verdict,
    });
    noteDecisionAnalysisUnavailable(!rawAdvice ? describeAnalysisFailure({})
      : !advice ? "the model's advice mostly repeated your question back, so I dropped it"
        : "the model's advice contradicted the governed review, so I dropped it");
    return null;
  }
  const prompt = (choice ? buildChoicePrompt : buildPrompt)(query, verdict, Number(input.confidence) || 0, evidence);
  let raw: string | null;
  try { raw = await activeReasoner(prompt, { audit: input.audit }); } catch (error) {
    const refused = placementRefusalLine(error);
    if (refused) return refused; // said plainly; never retried on another lane
    raw = null;
  }
  // Nothing local at all on a CHOICE: try the stronger (governed, off-by-default) overflow lane before
  // conceding "couldn't settle" — validate local → retry stronger → honest partial.
  if (choice && !sanitize(raw)) raw = await overflowPick(prompt);
  const cleaned = sanitize(raw);
  if (choice) {
    const acceptable = (t: string | null): t is string => !!t && !contradictsVerdict(t, verdict) && pickSupportedByEvidence(t, evidence, query);
    if (acceptable(cleaned)) return cleaned;
    if (!evidence) {
      if (cleaned && !contradictsVerdict(cleaned, verdict)) return cleaned;
      noteDecisionAnalysisUnavailable(cleaned ? 'the pick the model wrote contradicted the governed review, so I dropped it' : describeAnalysisFailure({}));
      return null;
    }
    const retried = sanitize(await overflowPick(prompt));
    if (acceptable(retried)) return retried;
    // No model wrote a pick at all (it timed out, the runtime was down): that is not "the sources don't say
    // enough" — saying so would blame the evidence for a model that never ran. Null + the reason instead.
    if (!cleaned && !retried) { noteDecisionAnalysisUnavailable(describeAnalysisFailure({})); return null; }
    return NO_GROUNDED_PICK;
  }
  if (!cleaned) { noteDecisionAnalysisUnavailable(raw ? 'the analysis the model wrote was too thin to use' : describeAnalysisFailure({})); return null; }
  // Re-validate the generated prose against the finalized verdict before it can replace the governed
  // template — a contradictory summary is dropped (fail-safe to the deterministic text), never returned.
  if (contradictsVerdict(cleaned, verdict)) { noteDecisionAnalysisUnavailable('the analysis the model wrote contradicted the governed verdict, so I dropped it'); return null; }
  return cleaned;
}
