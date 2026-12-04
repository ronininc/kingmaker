// REASONER TIER — size the advisory reasoning call to what the host can actually deliver, instead of erroring.
//
// Measured on the 8 GB M3 (2026-10-06, direct /api/generate, think:false, num_ctx 4096):
//   qwen3:0.6b  7.4-9.3 tok/s under pressure; warm 11-26 s for 99-180 tokens; a num_ctx change forced a 9.8 s reload
//   qwen3:1.7b  7.6-10 tok/s; cold 22.8 s (5.4 s load), warm 9.0-11.2 s for 88-101 tokens;
//               JSON-format prose 16.3 s and cut at its cap — so prose stays free text
//   solomon-agent-12k:1.7b is the SAME weights blob as qwen3:1.7b (only num_ctx 12288 differs) — not a separate tier
// The decision reasoner asked for 220 tokens. Under memory pressure every interactive call is clamped to 9 s
// (ollama-local-provider PRESSURE_CLAMPED_TIMEOUT_MS), and 220 tokens at ~8 tok/s is ~27 s — so the analysis timed
// out every time ("Advisory model call returned an error: Ollama request timed out", 2026-10-02..10-06), and the
// operator got only the template. The root is the token budget, not the model.
//
// The plan, per call:
//   roomy  — no pressure and not mid-conversation: the preferred model (qwen3:1.7b on the floor), its token
//            budget sized for a cold load when it is not resident. Whether it may LOAD stays the 8 GB floor guard's
//            call (floor-model-load-guard.ts, measured headroom; it substitutes qwen3:0.6b) — not re-decided here.
//   tight  — otherwise: a model ALREADY RESIDENT (the preferred one if it is, else the pinned fast model), so the
//            call never pays a load or evicts the voice model; its token budget is sized to fit the effective
//            timeout at the model's MEASURED throughput (recorded from every reasoning call). Nothing resident →
//            the pinned fast model, budgeted for its cold load too. A capped answer is kept, cut to its last full
//            sentence (decision-reasoner trimToSentence) — a shorter analysis instead of none.
//   skip   — the budget cannot hold even a short sentence: no call at all (the governed template stands, at once,
//            instead of after a 9 s timeout).
// The degrade step: if the call still fails, ONE retry on a model that is resident now with half the tokens —
// never a new load of the bigger model. num_ctx is never changed here: the host-derived window stays (a different
// window reloads a resident model).
//
// This only sizes and places the ADVISORY analysis. The governed verdict, its confidence and every gate are
// untouched; a null result is exactly the prior template behaviour.

export type ReasonerTier = 'roomy' | 'tight' | 'skip';

export interface ReasonerTierInput {
  /** The model the host-elastic resolver prefers (resolveDecisionModel: qwen3:1.7b on the floor). */
  preferred: string;
  /** The pinned fast/voice model (qwen3:0.6b). */
  fast: string;
  /** /api/ps names, or null when Ollama could not be read. */
  resident: string[] | null;
  /** The memory-pressure guardrail is deferring heavy work. */
  pressure: boolean;
  /** Mid-conversation (voice pin): never load a bigger model. */
  voiceActive: boolean;
  /** Resident size of a model, MB (measured when known). */
  footprintMb: (model: string) => number;
  /** The caller's own bound, ms. */
  requestedTimeoutMs: number;
  /** What the provider will actually allow (the pressure clamp), ms. */
  effectiveTimeoutMs: number;
  /** The caller's full token budget. */
  maxTokens: number;
  /** Measured generation throughput, tok/s (null when never measured). */
  throughput: (model: string) => number | null;
  /** Default tok/s for an unmeasured model on this host. */
  defaultTokensPerSecond: number;
}

export interface ReasonerTierPlan {
  tier: ReasonerTier;
  model: string | null;
  numPredict: number;
  timeoutMs: number;
  why: string;
  /** Expected milliseconds before the first token (slot + prompt eval + load when cold). */
  overheadMs: number;
}

/** Below this many tokens there is no sentence worth waiting for. */
export const MIN_USEFUL_TOKENS = 24;
/** Slot wait + warm prompt eval (measured 0.1-0.4 s for a ~1 k-token prompt) + safety. */
export const WARM_OVERHEAD_MS = 1500;

const norm = (m: string): string => String(m || '').trim().toLowerCase().replace(/:latest$/, '');

/** Expected cold-load time for a model of this resident size: ~1.6-1.9 s for 0.6b (0.77 GB), ~5.4 s for 1.7b (1.6 GB). */
export function expectedLoadMs(footprintMb: number): number {
  return Math.round(1000 + Math.max(0, footprintMb) * 2.8);
}

/** Tokens a call can generate inside its timeout at the measured rate, with a 15 % safety margin. */
export function tokensThatFit(timeoutMs: number, overheadMs: number, tokensPerSecond: number): number {
  return Math.max(0, Math.floor(((timeoutMs - overheadMs) / 1000) * tokensPerSecond * 0.85));
}

export function planReasonerTier(input: ReasonerTierInput): ReasonerTierPlan {
  const resident = (input.resident ?? []).map(norm);
  const isResident = (m: string): boolean => resident.includes(norm(m));
  const tps = (m: string): number => {
    const measured = input.throughput(m);
    return Number.isFinite(measured) && (measured as number) > 0 ? (measured as number) : input.defaultTokensPerSecond;
  };
  const budgetFor = (model: string, timeoutMs: number): { numPredict: number; overheadMs: number } => {
    const overheadMs = WARM_OVERHEAD_MS + (isResident(model) ? 0 : expectedLoadMs(input.footprintMb(model)));
    return { numPredict: Math.min(input.maxTokens, tokensThatFit(timeoutMs, overheadMs, tps(model))), overheadMs };
  };
  const timeoutMs = Math.min(input.requestedTimeoutMs, input.effectiveTimeoutMs);

  if (!input.pressure && !input.voiceActive) {
    const b = budgetFor(input.preferred, timeoutMs);
    if (b.numPredict >= MIN_USEFUL_TOKENS) {
      return { tier: 'roomy', model: input.preferred, numPredict: b.numPredict, timeoutMs, overheadMs: b.overheadMs, why: isResident(input.preferred) ? 'preferred_resident' : 'preferred_cold_floor_guard_admits' };
    }
  }
  // tight: what is already resident, never a new load of the bigger model.
  const candidate = isResident(input.preferred) && !input.voiceActive ? input.preferred : input.fast;
  const b = budgetFor(candidate, timeoutMs);
  const why = input.voiceActive ? 'voice_window' : input.pressure ? 'memory_pressure' : 'no_time_for_preferred';
  if (b.numPredict < MIN_USEFUL_TOKENS) {
    return { tier: 'skip', model: null, numPredict: 0, timeoutMs, overheadMs: b.overheadMs, why: `${why}:budget_${b.numPredict}_tokens` };
  }
  return { tier: 'tight', model: candidate, numPredict: b.numPredict, timeoutMs, overheadMs: b.overheadMs, why: `${why}:${isResident(candidate) ? 'resident' : 'cold'}_${candidate}` };
}

/** The degrade step after a failed call: a resident model now, half the tokens; never a new load of the bigger model. */
export function planReasonerDegrade(input: { failed: ReasonerTierPlan; fast: string; residentNow: string[] | null; remainingMs: number; effectiveTimeoutMs: number; throughput: (model: string) => number | null; defaultTokensPerSecond: number }): { model: string; numPredict: number; timeoutMs: number } | null {
  if (!input.failed.model) return null;
  const resident = (input.residentNow ?? []).map(norm);
  const model = resident.includes(norm(input.failed.model)) ? input.failed.model : resident.includes(norm(input.fast)) ? input.fast : null;
  if (!model) return null;
  const timeoutMs = Math.min(input.remainingMs, input.effectiveTimeoutMs);
  const measured = input.throughput(model);
  const tps = Number.isFinite(measured) && (measured as number) > 0 ? (measured as number) : input.defaultTokensPerSecond;
  const numPredict = Math.min(Math.floor(input.failed.numPredict / 2), tokensThatFit(timeoutMs, WARM_OVERHEAD_MS, tps));
  if (numPredict < MIN_USEFUL_TOKENS) return null;
  return { model, numPredict, timeoutMs };
}

// ── Measured throughput (every local reasoning call records its tok/s) ───────────────────────────────────────
const THROUGHPUT_WINDOW = 8;
const samples = new Map<string, number[]>();

/** Record one generation's throughput. Ignores tiny generations (their rate is dominated by noise). */
export function recordGenerationThroughput(model: string, tokens: number, generationMs: number): void {
  if (!model || !(tokens >= 8) || !(generationMs > 0)) return;
  const key = norm(model);
  const list = samples.get(key) ?? [];
  list.push(tokens / (generationMs / 1000));
  if (list.length > THROUGHPUT_WINDOW) list.shift();
  samples.set(key, list);
}

/** Median measured tok/s for a model over the recent window, or null when never measured. */
export function measuredThroughput(model: string): number | null {
  const list = samples.get(norm(model));
  if (!list?.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

export function __resetThroughputForTests(): void { samples.clear(); }
