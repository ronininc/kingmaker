/**
 * decide(): Solomon's local "System One" decision primitive (operator 2026-10-10).
 *
 * Typed questions in, typed answers out: a choice from your options, a place on your rubric, or a yes/no probability,
 * each with its full probability map and a confidence. Nothing is generated. One forward pass of a small local model
 * reads the probability of each allowed first token (Ollama logprobs), so the answer can only be one of the options
 * the caller wrote. It cannot produce prose, so it cannot hallucinate prose.
 *
 * Local and sovereign: Ollama on this machine, open weights, $0. Cold by default: the model loads on the first
 * decision of a burst, stays for SOLOMON_DECIDE_KEEP_ALIVE (default 45 s) so the rest of the burst is fast, and
 * releaseDecider() unloads it at once. Every load goes through the host's model-load guard; a refused load, a dead
 * Ollama, or a bad reply returns { answer: null, confidence: 0, escalate: true } — no decision means escalate.
 *
 * Measured on the 8 GB M3 (2026-10-10, huihui_ai/qwen3-abliterated:1.7b, hand-labeled 48-item set): ~95–140 ms per
 * decision warm vs ~370–450 ms for the same model generating JSON; cold first load 2–11 s under swap. Accuracy is
 * modest (verdict 87%, choice 61%, score 40% exact / 73% within one) — callers use it to ROUTE and ESCALATE, never to
 * relax a deterministic gate. See docs/DECIDE_PRIMITIVE.md.
 */
import { createHash } from 'node:crypto';
import { admitLocalModelLoad, getInstalledOllamaModels, getOllamaEndpoint, resolveFastClassifierModel } from '../ollama-local-provider.js';
import { modelLoadRefusalMessage } from '../ollama-model-load-guard.js';
import { runScheduledInference } from '../inference-scheduler.js';

const LETTERS = 'ABCDEFGHIJ'.split('');

export interface Example<A> { state: string; answer: A }
export type ChoiceQuestion = { id: string; kind: 'choice'; ask: string; options: Array<{ label: string; means?: string }>; examples?: Example<string>[]; temperature?: number };
export type ScoreQuestion = { id: string; kind: 'score'; ask: string; levels: Array<{ value: number; means?: string }>; examples?: Example<number>[]; temperature?: number };
export type VerdictQuestion = { id: string; kind: 'verdict'; statement: string; yesMeans?: string; noMeans?: string; examples?: Example<boolean>[]; temperature?: number };
export type DecideQuestion = ChoiceQuestion | ScoreQuestion | VerdictQuestion;

export interface DecisionResult {
  id: string;
  kind: DecideQuestion['kind'];
  /** The winning label (choice), level value (score), or true/false (verdict). null only when no decision was possible. */
  answer: string | number | boolean | null;
  /** Probability per allowed answer (labels, level values as strings, or "true"/"false"). Sums to 1. */
  probabilities: Record<string, number>;
  /** Probability of the answer. 0 when no decision was possible. */
  confidence: number;
  /** score only: the probability-weighted level. */
  expected?: number;
  /** true when no decision was possible: callers escalate, never proceed. */
  escalate: boolean;
  latencyMs: number;
  model: string | null;
  source: 'local' | 'jev' | 'unavailable';
  reason?: string;
}

export interface DecideOptions {
  model?: string;
  /**
   * 'background' (default): the voice-window gate holds the load while the owner is mid-conversation, because this
   * host keeps one model loaded (OLLAMA_MAX_LOADED_MODELS=1) and a decision load would evict the voice model; a held
   * load comes back as escalate. 'live' only for a decision the owner is waiting on right now.
   */
  lane?: 'live' | 'background';
  /** How long the model stays loaded after the last decision of a burst (Ollama keep_alive). */
  keepAlive?: string | number;
  endpoint?: string;
  fetchImpl?: typeof fetch;
  /** Test seam: skip the host model-load guard. */
  skipGuard?: boolean;
}

/** Temperatures fitted on the 2026-10-10 benchmark (qwen3 1.7b). A question may set its own. */
export const DEFAULT_TEMPERATURE: Record<DecideQuestion['kind'], number> = { choice: 4.75, verdict: 7.75, score: 6.75 };

export function stateText(state: unknown): string {
  return typeof state === 'string' ? state : JSON.stringify(state);
}

/** The allowed first tokens and what each one means, in order. */
export function answerKeys(q: DecideQuestion): Array<{ token: string; value: string | number | boolean; label: string }> {
  if (q.kind === 'choice') {
    if (q.options.length < 2 || q.options.length > LETTERS.length) throw new Error(`decide: choice ${q.id} needs 2–${LETTERS.length} options`);
    return q.options.map((o, i) => ({ token: LETTERS[i], value: o.label, label: o.label }));
  }
  if (q.kind === 'score') {
    if (q.levels.length < 2 || q.levels.length > 9) throw new Error(`decide: score ${q.id} needs 2–9 levels`);
    return q.levels.map((l, i) => ({ token: String(i + 1), value: l.value, label: String(l.value) }));
  }
  return [{ token: 'A', value: true, label: 'true' }, { token: 'B', value: false, label: 'false' }];
}

/** The shared text (question, meanings, examples) comes first so Ollama reuses its cache across states; the state last. */
export function buildMessages(q: DecideQuestion, state: unknown): Array<{ role: 'system' | 'user'; content: string }> {
  const keys = answerKeys(q);
  const tokenFor = (v: unknown) => keys.find((k) => k.value === v)?.token ?? '?';
  let head: string; let reply: string;
  if (q.kind === 'choice') {
    head = `Question: ${q.ask}\n${q.options.map((o, i) => `${LETTERS[i]}) ${o.label}${o.means ? `: ${o.means}` : ''}`).join('\n')}`;
    reply = 'Answer with one letter.';
  } else if (q.kind === 'score') {
    head = `Question: ${q.ask}\n${q.levels.map((l, i) => `${i + 1} = ${l.value}${l.means ? `: ${l.means}` : ''}`).join('\n')}`;
    reply = `Answer with one digit from 1 to ${q.levels.length}.`;
  } else {
    // A verdict reads best as a direct yes/no question; a declarative statement is asked as "Is it true that …?".
    const asked = /\?\s*$/.test(q.statement) ? q.statement : `Is it true that ${q.statement.replace(/\.\s*$/, '')}?`;
    head = `Question: ${asked}\nA) yes${q.yesMeans ? `, ${q.yesMeans}` : ''}\nB) no${q.noMeans ? `, ${q.noMeans}` : ''}`;
    reply = 'Answer with one letter.';
  }
  const ex = (q.examples ?? []) as Example<unknown>[];
  if (ex.length) head += `\nExamples:\n${ex.map((e) => `${JSON.stringify(e.state)} -> ${tokenFor(e.answer)}`).join('\n')}`;
  return [
    // The role line matters on a small model (benchmarked 2026-10-10): name the act, then the answer form.
    { role: 'system', content: `${q.kind === 'choice' ? 'You classify.' : q.kind === 'score' ? 'You rate things.' : 'You judge actions.'} ${q.kind === 'score' ? 'Answer with a single digit only.' : 'Answer with a single letter only.'}` },
    { role: 'user', content: `${head}\nState: ${JSON.stringify(stateText(state))}\n${reply}` },
  ];
}

/** Probabilities over the allowed tokens only, from the first token's top logprobs, softened by temperature T. */
export function probabilitiesFromLogprobs(top: Array<{ token: string; logprob: number }>, tokens: string[], T = 1): Record<string, number> {
  const lp: Record<string, number | null> = {};
  for (const t of tokens) {
    const hit = top.find((x) => String(x.token).trim() === t);
    lp[t] = hit ? hit.logprob : null;
  }
  const known = Object.values(lp).filter((v): v is number => v != null);
  // An allowed answer missing from the top-k is below everything listed: give it the floor, not zero.
  const floor = (known.length ? Math.min(...known) : -20) - 3;
  const filled = Object.fromEntries(tokens.map((t) => [t, lp[t] ?? floor])) as Record<string, number>;
  const max = Math.max(...Object.values(filled));
  const exp = Object.fromEntries(tokens.map((t) => [t, Math.exp((filled[t] - max) / Math.max(T, 1e-6))]));
  const sum = Object.values(exp).reduce((a, b) => a + b, 0);
  return Object.fromEntries(tokens.map((t) => [t, exp[t] / sum]));
}

/** Turn token probabilities into the typed result for a question. */
export function typedResult(q: DecideQuestion, byToken: Record<string, number>, meta: { latencyMs: number; model: string }): DecisionResult {
  const keys = answerKeys(q);
  const probabilities = Object.fromEntries(keys.map((k) => [k.label, byToken[k.token] ?? 0]));
  const best = keys.reduce((a, b) => ((byToken[b.token] ?? 0) > (byToken[a.token] ?? 0) ? b : a));
  const result: DecisionResult = {
    id: q.id, kind: q.kind, answer: best.value, probabilities, confidence: byToken[best.token] ?? 0, escalate: false,
    latencyMs: Math.round(meta.latencyMs), model: meta.model, source: 'local',
  };
  if (q.kind === 'score') result.expected = keys.reduce((a, k) => a + (byToken[k.token] ?? 0) * Number(k.value), 0);
  return result;
}

export function unavailable(q: DecideQuestion, reason: string, model: string | null = null): DecisionResult {
  return { id: q.id, kind: q.kind, answer: null, probabilities: {}, confidence: 0, escalate: true, latencyMs: 0, model, source: 'unavailable', reason };
}

function keepAliveSetting(o: DecideOptions): string | number {
  return o.keepAlive ?? (process.env.SOLOMON_DECIDE_KEEP_ALIVE?.trim() || '45s');
}

export async function resolveDecideModel(o: DecideOptions = {}): Promise<string> {
  if (o.model) return o.model;
  const pinned = process.env.SOLOMON_DECIDE_MODEL?.trim();
  if (pinned) return pinned;
  // The 1.7b won the 2026-10-10 benchmark; the 0.6b was faster but answered near chance.
  const installed = getInstalledOllamaModels();
  const preferred = installed.find((m) => /qwen3[^:]*:1\.7b/i.test(m));
  return preferred ?? (await resolveFastClassifierModel());
}

let lastModel: string | null = null;

/**
 * Answer typed questions about one state. Questions run in order on one model in one inference slot, so the model
 * loads once per burst. Never throws: a question that cannot be decided comes back { answer: null, escalate: true }.
 */
export async function decide(state: unknown, questions: DecideQuestion[], o: DecideOptions = {}): Promise<DecisionResult[]> {
  const endpoint = (o.endpoint ?? getOllamaEndpoint()).replace(/\/$/, '');
  const fetchImpl = o.fetchImpl ?? fetch;
  let model: string;
  try { model = await resolveDecideModel(o); } catch (error) { return questions.map((q) => unavailable(q, `no decision model: ${(error as Error).message}`)); }
  const lane = o.lane ?? 'background';
  if (!o.skipGuard) {
    const admitted = await admitLocalModelLoad(model, 'decide', { lane });
    if (!admitted.allow) return questions.map((q) => unavailable(q, modelLoadRefusalMessage(admitted), model));
  }
  lastModel = model;
  return runScheduledInference(lane, async () => {
    const out: DecisionResult[] = [];
    for (const q of questions) {
      let keys: ReturnType<typeof answerKeys>;
      try { keys = answerKeys(q); } catch (error) { out.push(unavailable(q, (error as Error).message, model)); continue; }
      const started = performance.now();
      try {
        const res = await fetchImpl(`${endpoint}/api/chat`, {
          method: 'POST', signal: AbortSignal.timeout(30_000), headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            model, stream: false, think: false, keep_alive: keepAliveSetting(o), messages: buildMessages(q, state),
            options: { num_predict: 1, temperature: 0, seed: 7 }, logprobs: true, top_logprobs: 20,
          }),
        });
        if (!res.ok) { out.push(unavailable(q, `ollama HTTP ${res.status}`, model)); continue; }
        const body = await res.json() as { logprobs?: Array<{ top_logprobs?: Array<{ token: string; logprob: number }> }> };
        const top = body.logprobs?.[0]?.top_logprobs;
        if (!top?.length) { out.push(unavailable(q, 'the model returned no probabilities', model)); continue; }
        const byToken = probabilitiesFromLogprobs(top, keys.map((k) => k.token), q.temperature ?? DEFAULT_TEMPERATURE[q.kind]);
        out.push(typedResult(q, byToken, { latencyMs: performance.now() - started, model }));
      } catch (error) {
        out.push(unavailable(q, `ollama unreachable: ${(error as Error).message}`, model));
      }
    }
    return out;
  });
}

/** Unload the decision model now (end of a burst). Cold by default: nothing stays resident. */
export async function releaseDecider(o: Pick<DecideOptions, 'endpoint' | 'fetchImpl' | 'model'> = {}): Promise<void> {
  const model = o.model ?? lastModel;
  if (!model) return;
  const endpoint = (o.endpoint ?? getOllamaEndpoint()).replace(/\/$/, '');
  await (o.fetchImpl ?? fetch)(`${endpoint}/api/generate`, { method: 'POST', body: JSON.stringify({ model, keep_alive: 0 }), signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
}

/** Start loading the decision model without deciding anything, so the first real decision of a burst is warm. */
export async function prewarmDecider(o: DecideOptions = {}): Promise<boolean> {
  const endpoint = (o.endpoint ?? getOllamaEndpoint()).replace(/\/$/, '');
  try {
    const model = await resolveDecideModel(o);
    if (!o.skipGuard && !(await admitLocalModelLoad(model, 'decide-prewarm', { lane: o.lane ?? 'background' })).allow) return false;
    lastModel = model;
    const res = await (o.fetchImpl ?? fetch)(`${endpoint}/api/generate`, { method: 'POST', body: JSON.stringify({ model, keep_alive: keepAliveSetting(o) }), signal: AbortSignal.timeout(30_000) });
    return res.ok;
  } catch { return false; }
}

export type Gate = 'proceed' | 'review' | 'escalate';
/**
 * Thresholds the chain acts on. A decision proceeds only at or above proceedAt, escalates below escalateBelow, and
 * otherwise goes to review. No decision always escalates.
 */
export function gateDecision(r: DecisionResult, t: { proceedAt: number; escalateBelow: number }): Gate {
  if (r.escalate || r.answer == null) return 'escalate';
  if (r.confidence >= t.proceedAt) return 'proceed';
  if (r.confidence < t.escalateBelow) return 'escalate';
  return 'review';
}

/** The audit form of a decision: what was asked, of which state, by which model, and every probability. */
export function decisionAuditRecord(state: unknown, q: DecideQuestion, r: DecisionResult): Record<string, unknown> {
  return {
    decision_id: r.id, kind: r.kind, answer: r.answer, confidence: Number(r.confidence.toFixed(4)), probabilities: r.probabilities,
    expected: r.expected, escalate: r.escalate, source: r.source, model: r.model, latency_ms: r.latencyMs, reason: r.reason,
    state_sha256: createHash('sha256').update(stateText(state)).digest('hex'),
    question_sha256: createHash('sha256').update(JSON.stringify(q)).digest('hex'),
  };
}
