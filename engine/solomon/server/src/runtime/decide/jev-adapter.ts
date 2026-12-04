/**
 * Optional Jev adapter (TypeSafe's hosted "System One" decision model) for decide(). OFF by default, never a
 * dependency: with SOLOMON_DECIDE_JEV unset, or no key, nothing here runs and decide() is unchanged.
 *
 * Wire shape is the one the Ronin CRM's Jev judge desk already uses (ronininc-site worker/station/jev.ts):
 *   POST <endpoint> { model, state, questions: { <id>: { type: 'choice'|'noul', instructions, criteria? } } }
 *   → { answers: { <id>: { choice, probabilities, confidence } | { noul } }, usage: { cost } }
 * Jev has no ordered-rubric type, so a score question is sent as a choice over its levels.
 *
 * It is metered (input tokens are billed), so it is for benchmarking or an explicit fallback only, and it needs the
 * owner's tap: SOLOMON_DECIDE_JEV=1 plus JEV_API_KEY (or OPENROUTER_API_KEY) in the environment.
 */
import { answerKeys, stateText, type DecideQuestion, type DecisionResult } from './decide.js';

const DEFAULT_ENDPOINT = 'https://openrouter.ai/api/v1/systemone';
const DEFAULT_MODEL = 'typesafe/jev-1.13';

export interface JevAdapterConfig { endpoint: string; model: string; key: string }

/** null unless the owner turned it on AND a key is present. */
export function jevAdapterConfig(env: NodeJS.ProcessEnv = process.env): JevAdapterConfig | null {
  if (!/^(1|true|on|yes)$/i.test(String(env.SOLOMON_DECIDE_JEV ?? '').trim())) return null;
  const key = String(env.JEV_API_KEY || env.OPENROUTER_API_KEY || '').trim();
  if (!key) return null;
  return { endpoint: String(env.JEV_ENDPOINT || DEFAULT_ENDPOINT).trim(), model: String(env.JEV_MODEL || DEFAULT_MODEL).trim(), key };
}

type JevQuestion = { type: 'choice' | 'noul'; instructions: string; criteria?: Record<string, string | null> };

export function toJevQuestions(questions: DecideQuestion[]): Record<string, JevQuestion> {
  const out: Record<string, JevQuestion> = {};
  for (const q of questions) {
    if (q.kind === 'verdict') out[q.id] = { type: 'noul', instructions: q.statement };
    else if (q.kind === 'choice') out[q.id] = { type: 'choice', instructions: q.ask, criteria: Object.fromEntries(q.options.map((o) => [o.label, o.means ?? null])) };
    else out[q.id] = { type: 'choice', instructions: q.ask, criteria: Object.fromEntries(q.levels.map((l) => [String(l.value), l.means ?? null])) };
  }
  return out;
}

const unit = (v: unknown): number | null => { const n = typeof v === 'string' ? Number(v) : v; return typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 1 ? n : null; };

/** Map Jev answers back into decide()'s typed results. An option Jev invents is refused, never guessed. */
export function fromJevAnswers(questions: DecideQuestion[], body: unknown, latencyMs: number, model: string): DecisionResult[] {
  const answers = (body && typeof body === 'object' ? (body as { answers?: Record<string, Record<string, unknown>> }).answers : undefined) ?? {};
  return questions.map((q) => {
    const a = answers[q.id] ?? {};
    const base = { id: q.id, kind: q.kind, latencyMs: Math.round(latencyMs), model, source: 'jev' as const };
    if (q.kind === 'verdict') {
      const p = unit(a.noul ?? a.probability);
      if (p == null) return { ...base, answer: null, probabilities: {}, confidence: 0, escalate: true, source: 'unavailable' as const, reason: 'jev gave no verdict' };
      return { ...base, answer: p >= 0.5, probabilities: { true: p, false: 1 - p }, confidence: Math.max(p, 1 - p), escalate: false };
    }
    const keys = answerKeys(q);
    const probs = (a.probabilities && typeof a.probabilities === 'object' ? a.probabilities : {}) as Record<string, unknown>;
    const probabilities = Object.fromEntries(keys.map((k) => [k.label, unit(probs[k.label]) ?? 0]));
    const choice = typeof a.choice === 'string' && keys.some((k) => k.label === a.choice) ? a.choice : null;
    if (!choice) return { ...base, answer: null, probabilities, confidence: 0, escalate: true, source: 'unavailable' as const, reason: 'jev gave no allowed option' };
    const value = keys.find((k) => k.label === choice)!.value;
    const r: DecisionResult = { ...base, answer: value, probabilities, confidence: unit(a.confidence) ?? probabilities[choice] ?? 0, escalate: false };
    if (q.kind === 'score') r.expected = keys.reduce((s, k) => s + (probabilities[k.label] ?? 0) * Number(k.value), 0);
    return r;
  });
}

/** Ask Jev. Returns null when the adapter is off; never throws. */
export async function decideViaJev(state: unknown, questions: DecideQuestion[], o: { env?: NodeJS.ProcessEnv; fetchImpl?: typeof fetch } = {}): Promise<DecisionResult[] | null> {
  const cfg = jevAdapterConfig(o.env);
  if (!cfg) return null;
  const started = performance.now();
  try {
    const res = await (o.fetchImpl ?? fetch)(cfg.endpoint, {
      method: 'POST', signal: AbortSignal.timeout(15_000),
      headers: { authorization: `Bearer ${cfg.key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model: cfg.model, state: stateText(state), questions: toJevQuestions(questions) }),
    });
    if (!res.ok) return questions.map((q) => ({ id: q.id, kind: q.kind, answer: null, probabilities: {}, confidence: 0, escalate: true, latencyMs: 0, model: cfg.model, source: 'unavailable' as const, reason: `jev HTTP ${res.status}` }));
    return fromJevAnswers(questions, await res.json(), performance.now() - started, cfg.model);
  } catch (error) {
    return questions.map((q) => ({ id: q.id, kind: q.kind, answer: null, probabilities: {}, confidence: 0, escalate: true, latencyMs: 0, model: cfg.model, source: 'unavailable' as const, reason: `jev unreachable: ${(error as Error).message}` }));
  }
}
