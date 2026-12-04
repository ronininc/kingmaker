// EMBEDDING INTENT ROUTER — semantic routing that fits the 8 GB host.
//
// The local LLM route planner (semantic-voice-planner.ts, qwen3:0.6b structured output) does not fit this host
// under its steady memory pressure: on 2026-10-06 it timed out at 4.1-4.6 s on live turns, opened its breaker,
// and only the regex router ran. Warm, a single structured call measured ~2 s (7-10 tok/s under pressure) and
// still answered "hottest leads" with route question / subject PRODUCTS. A route is a nearest-neighbour question,
// not a generation: one embedding of the utterance against a labelled catalogue of lane exemplars
// (intent-route-catalogue.ts) answers it in well under a millisecond.
//
// BACKENDS
//   static  — the in-process model2vec embedder (potion-retrieval-32M, 512-d) the knowledge base already holds
//             resident (resolveSharedStaticModel: ONE shared matrix, not a second copy). Zero extra RAM, no
//             Ollama slot, ~0.6 ms per query (measured). The default; without its weights (npm run
//             bootstrap:embeddings provisions them) auto routes nothing and the planner/regex path stands.
//   ollama  — nomic-embed-text over Ollama /api/embed (one call per query). Measured on this host: 38-45 ms warm,
//             0.14 s under heavy pressure, 0.7-0.9 s cold — but Ollama holds ONE model on the 8 GB floor (OLLAMA_MAX_LOADED_MODELS=1), so
//             each nomic load EVICTED the resident qwen3:0.6b and the next voice-model call paid a 1.6-1.9 s
//             reload (measured ping-pong, 2026-10-06). So it is the operator's opt-in (SOLOMON_INTENT_EMBEDDER=nomic),
//             and on the floor tier it is still never used while the voice window is open unless nomic is the model
//             already resident (the static embedder answers that turn instead).
//
// AUTHORITY. The router CLASSIFIES; it grants nothing. Its route reaches chooseWorkflowRoute as a RESCUE-ONLY plan
// (semanticRescueOnly): it may rescue a regex give-up, but unlike the LLM planner it never replaces the
// substantive-subject fallback — a bag of tokens reads no syntax, so "the promo video was too long" scores as the
// showcase lane (p 0.99); every precise lane, the unverified-voice policy and every commit/confirmation gate still
// apply after it. It
// abstains (null) below its calibrated bar — a guess is worse than the regex route.
//
// CACHE. Exemplar vectors are embedded once per (embedder, catalogue) and cached on disk under
// <data>/cache/intent-router/, keyed by a hash of the embedder id + the catalogue, so editing the catalogue
// re-embeds it and nothing else does.
//
// SOLOMON_INTENT_ROUTER=off disables the router (the LLM planner / regex path is then exactly as before).
// SOLOMON_INTENT_EMBEDDER=auto|static|nomic picks the backend (default auto).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { totalmem } from 'node:os';
import type { GovernedWorkflowRoute } from './governed-voice-workflow.js';
import { INTENT_CATALOGUE, type IntentExemplars } from './intent-route-catalogue.js';
import { embed as staticEmbed, type StaticModel } from '../intelligence/static-embedding.js';
import { getDataRoot } from '../utils/runtime-paths.js';
import { getOllamaEndpoint } from './ollama-local-provider.js';
import { logger } from '../utils/logging.js';

export type IntentEmbedderKind = 'static' | 'ollama';

export interface IntentEmbedder {
  /** Stable identity — part of the cache key ('static-512d', 'ollama:nomic-embed-text'). */
  id: string;
  kind: IntentEmbedderKind;
  /** Embed texts; null when the backend cannot answer now (down, refused, wrong shape). Never throws. */
  embed(texts: string[], purpose: 'index' | 'query'): Promise<Float32Array[] | null>;
}

export interface IntentIndex {
  embedderId: string;
  kind: IntentEmbedderKind;
  catalogueHash: string;
  /** One row per exemplar, L2-normalised. */
  vectors: Float32Array[];
  intents: string[];
  routes: Map<string, GovernedWorkflowRoute>;
  texts: string[];
}

export interface IntentNeighbour { intent: string; text: string; score: number }

export interface IntentDecision {
  /** The lane matched, or null when the router abstains. */
  intent: string | null;
  route: GovernedWorkflowRoute | null;
  /** Softmax probability of the winning intent over all intents (0-1). */
  confidence: number;
  /** Winning intent score and the runner-up's. */
  score: number;
  runnerUp: { intent: string; score: number } | null;
  neighbours: IntentNeighbour[];
  accepted: boolean;
  reason: string;
  embedder: string;
  latencyMs: number;
}

/**
 * Per-backend calibration. Similarities from the two embedders live on different scales (model2vec is a bag of
 * token vectors, nomic is a contextual encoder), so each has its own temperature and bar. Chosen by
 * leave-one-out over the CATALOGUE (each exemplar classified against the rest), never on the held-out set —
 * tests/intent-embedding-router prints that calibration next to the held-out accuracy.
 */
export interface IntentCalibration { temperature: number; minConfidence: number; minScore: number }
// minConfidence is a strict majority: the winning lane must hold more than half the probability mass, so a tie
// between two lanes (p = 0.5 each) always abstains.
export const INTENT_CALIBRATION: Record<IntentEmbedderKind, IntentCalibration> = {
  static: { temperature: 0.04, minConfidence: 0.5, minScore: 0.35 },
  ollama: { temperature: 0.02, minConfidence: 0.5, minScore: 0.55 },
};

const NEIGHBOURS = 5;

function normalise(v: ArrayLike<number>): Float32Array {
  const out = Float32Array.from(v as ArrayLike<number>);
  let n = 0;
  for (let i = 0; i < out.length; i += 1) n += out[i]! * out[i]!;
  n = Math.sqrt(n);
  if (n > 0) for (let i = 0; i < out.length; i += 1) out[i]! /= n;
  return out;
}

function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) s += a[i]! * b[i]!;
  return s;
}

export function catalogueHash(embedderId: string, catalogue: readonly IntentExemplars[] = INTENT_CATALOGUE): string {
  return createHash('sha256').update(embedderId).update('\u0000').update(JSON.stringify(catalogue)).digest('hex');
}

// ── Backends ────────────────────────────────────────────────────────────────────────────────────────────────

/** The in-process model2vec embedder. Text is embedded as-is (the model has no task prefixes). */
export function createStaticIntentEmbedder(model: StaticModel): IntentEmbedder {
  return {
    id: `static-${model.dim}d`,
    kind: 'static',
    embed: async (texts) => texts.map((t) => staticEmbed(String(t ?? ''), model)),
  };
}

/**
 * nomic-embed-text over Ollama's /api/embed: ONE request per call (the whole exemplar set in one batch when
 * indexing). nomic's documented task prefix for classification is applied to both sides.
 */
export function createOllamaIntentEmbedder(opts: {
  model?: string; endpoint?: string; timeoutMs?: number; keepAlive?: string; fetchImpl?: typeof fetch;
} = {}): IntentEmbedder {
  const model = opts.model ?? 'nomic-embed-text';
  // The same endpoint every other local-model call resolves (SOLOMON_OLLAMA_ENDPOINT / OLLAMA_HOST / default).
  const endpoint = (opts.endpoint ?? getOllamaEndpoint()).replace(/\/$/, '');
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  return {
    id: `ollama:${model}`,
    kind: 'ollama',
    embed: async (texts, purpose) => {
      // Index builds go in bounded chunks: one 264-text request did not finish in 120 s on the pressured 8 GB host,
      // while 32-text chunks took ~5.5 s each (2026-10-06). A query is always a single text, a single request.
      const chunk = purpose === 'index' ? 32 : Math.max(1, texts.length);
      const out: Float32Array[] = [];
      try {
        for (let i = 0; i < texts.length; i += chunk) {
          const part = texts.slice(i, i + chunk);
          const res = await fetchImpl(`${endpoint}/api/embed`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ model, input: part.map((t) => `classification: ${String(t ?? '')}`), keep_alive: opts.keepAlive ?? '10m' }),
            signal: AbortSignal.timeout(opts.timeoutMs ?? (purpose === 'index' ? 60_000 : 2_500)),
          });
          if (!res.ok) return null;
          const body = await res.json() as { embeddings?: number[][] };
          if (!Array.isArray(body.embeddings) || body.embeddings.length !== part.length) return null;
          for (const e of body.embeddings) out.push(normalise(e));
        }
        return out;
      } catch { return null; }
    },
  };
}

// ── Index (embedded once, cached on disk) ───────────────────────────────────────────────────────────────────

const memo = new Map<string, IntentIndex>();

function cacheFile(embedderId: string, hash: string, dir?: string): string {
  const base = dir ?? join(getDataRoot(), 'cache', 'intent-router');
  return join(base, `${embedderId.replace(/[^a-z0-9._-]+/gi, '_')}-${hash.slice(0, 16)}.json`);
}

function toBase64(v: Float32Array): string { return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString('base64'); }
function fromBase64(s: string): Float32Array {
  const buf = Buffer.from(s, 'base64');
  const aligned = new ArrayBuffer(buf.length);
  new Uint8Array(aligned).set(buf);
  return new Float32Array(aligned);
}

/**
 * The exemplar index for this embedder + catalogue: memory, then the disk cache, then embedding every exemplar
 * (in-process for static; bounded /api/embed chunks for nomic), written back to the cache. null when the backend
 * cannot embed right now.
 */
export async function loadIntentIndex(embedder: IntentEmbedder, opts: { catalogue?: readonly IntentExemplars[]; cacheDir?: string; build?: boolean } = {}): Promise<IntentIndex | null> {
  const catalogue = opts.catalogue ?? INTENT_CATALOGUE;
  const hash = catalogueHash(embedder.id, catalogue);
  const key = `${embedder.id}:${hash}:${opts.cacheDir ?? ''}`;
  const cached = memo.get(key);
  if (cached) return cached;
  const texts: string[] = []; const intents: string[] = [];
  const routes = new Map<string, GovernedWorkflowRoute>();
  for (const entry of catalogue) {
    routes.set(entry.intent, entry.route);
    for (const text of entry.examples) { texts.push(text); intents.push(entry.intent); }
  }
  const file = cacheFile(embedder.id, hash, opts.cacheDir);
  let vectors: Float32Array[] | null = null;
  try {
    if (existsSync(file)) {
      const disk = JSON.parse(readFileSync(file, 'utf8')) as { hash?: string; vectors?: string[] };
      if (disk.hash === hash && Array.isArray(disk.vectors) && disk.vectors.length === texts.length) vectors = disk.vectors.map(fromBase64);
    }
  } catch { vectors = null; }
  if (!vectors) {
    if (opts.build === false) return null;
    const embedded = await embedder.embed(texts, 'index');
    if (!embedded || embedded.length !== texts.length) return null;
    vectors = embedded.map((v) => normalise(v));
    try {
      const dir = file.slice(0, file.lastIndexOf('/'));
      mkdirSync(dir, { recursive: true });
      const tmp = `${file}.${process.pid}.tmp`;
      writeFileSync(tmp, JSON.stringify({ hash, embedder: embedder.id, count: texts.length, vectors: vectors.map(toBase64) }));
      renameSync(tmp, file);
    } catch { /* the cache is an optimisation; the index still works from memory */ }
  }
  const index: IntentIndex = { embedderId: embedder.id, kind: embedder.kind, catalogueHash: hash, vectors, intents, routes, texts };
  memo.set(key, index);
  return index;
}

export function __resetIntentIndexMemo(): void { memo.clear(); }
/** Tests: wait for any background index build to settle. */
export async function __settleIntentIndexBuilds(): Promise<void> { await Promise.all([...backgroundBuilds.values()]); }

// ── Classification (pure) ───────────────────────────────────────────────────────────────────────────────────

/**
 * Nearest-neighbour vote. An intent's score is the mean of its two closest exemplars (one exemplar → that one),
 * which rewards an intent several exemplars agree on over a single lucky token overlap. Confidence is the softmax
 * of those scores at the backend's temperature; the router abstains below its calibrated bar.
 */
export function classifyAgainstIndex(query: Float32Array, index: IntentIndex, calibration: IntentCalibration = INTENT_CALIBRATION[index.kind], exclude?: number): Omit<IntentDecision, 'embedder' | 'latencyMs'> {
  const q = normalise(query);
  const perIntent = new Map<string, number[]>();
  const all: IntentNeighbour[] = [];
  for (let i = 0; i < index.vectors.length; i += 1) {
    if (i === exclude) continue;
    const score = dot(q, index.vectors[i]!);
    const intent = index.intents[i]!;
    all.push({ intent, text: index.texts[i]!, score });
    const list = perIntent.get(intent) ?? [];
    list.push(score);
    perIntent.set(intent, list);
  }
  const scored = [...perIntent.entries()].map(([intent, list]) => {
    const top = list.sort((a, b) => b - a).slice(0, 2);
    return { intent, score: top.reduce((a, b) => a + b, 0) / top.length };
  }).sort((a, b) => b.score - a.score);
  const neighbours = all.sort((a, b) => b.score - a.score).slice(0, NEIGHBOURS).map((n) => ({ ...n, score: Number(n.score.toFixed(4)) }));
  if (!scored.length) return { intent: null, route: null, confidence: 0, score: 0, runnerUp: null, neighbours, accepted: false, reason: 'empty catalogue' };
  const best = scored[0]!;
  const runner = scored[1] ?? null;
  const max = best.score;
  let z = 0;
  for (const s of scored) z += Math.exp((s.score - max) / calibration.temperature);
  const confidence = 1 / z;
  const accepted = best.score >= calibration.minScore && confidence > calibration.minConfidence;
  const reason = accepted
    ? `nearest lane "${best.intent}" (${best.score.toFixed(3)}, p=${confidence.toFixed(2)}) clear of "${runner?.intent ?? 'nothing'}" (${runner?.score.toFixed(3) ?? '-'})`
    : best.score < calibration.minScore
      ? `closest lane "${best.intent}" scored ${best.score.toFixed(3)}, under the ${calibration.minScore} bar — abstained`
      : `"${best.intent}" and "${runner?.intent}" too close (p=${confidence.toFixed(2)}, needs > ${calibration.minConfidence}) — abstained`;
  return {
    intent: accepted ? best.intent : null,
    route: accepted ? (index.routes.get(best.intent) ?? null) : null,
    confidence: Number(confidence.toFixed(4)),
    score: Number(best.score.toFixed(4)),
    runnerUp: runner ? { intent: runner.intent, score: Number(runner.score.toFixed(4)) } : null,
    neighbours,
    accepted,
    reason,
  };
}

/** Leave-one-out over the catalogue itself: how often an exemplar's lane is recovered from the others. */
export function leaveOneOutAccuracy(index: IntentIndex, calibration: IntentCalibration = INTENT_CALIBRATION[index.kind]): { total: number; accepted: number; correct: number; precision: number; coverage: number } {
  let accepted = 0; let correct = 0;
  for (let i = 0; i < index.vectors.length; i += 1) {
    const d = classifyAgainstIndex(index.vectors[i]!, index, calibration, i);
    if (!d.accepted) continue;
    accepted += 1;
    if (d.intent === index.intents[i]) correct += 1;
  }
  return { total: index.vectors.length, accepted, correct, precision: accepted ? correct / accepted : 0, coverage: accepted / Math.max(1, index.vectors.length) };
}

// ── Backend selection + the one entry point ─────────────────────────────────────────────────────────────────

export interface IntentRouterDeps {
  env?: NodeJS.ProcessEnv;
  /** The shared static model (resolveSharedStaticModel); injected by tests. */
  staticModel?: () => Promise<StaticModel | null> | StaticModel | null;
  /** Ollama embedder factory; injected by tests. */
  ollamaEmbedder?: () => IntentEmbedder;
  /** Is the operator mid-conversation (voice window open)? */
  voiceActive?: () => boolean;
  /** Is nomic already resident in Ollama (then using it evicts nothing)? */
  ollamaEmbedderResident?: () => Promise<boolean>;
  /** 8 GB floor tier (one Ollama model at a time)? */
  floorTier?: () => boolean | Promise<boolean>;
  cacheDir?: string;
  catalogue?: readonly IntentExemplars[];
}

async function defaultStaticModel(): Promise<StaticModel | null> {
  try {
    const { resolveSharedStaticModel } = await import('./sovereign-knowledge-base.js');
    return resolveSharedStaticModel();
  } catch { return null; }
}

async function defaultVoiceActive(): Promise<boolean> {
  try { const { voiceModeActive } = await import('./voice-model-pin.js'); return voiceModeActive(); } catch { return false; }
}

async function defaultFloorTier(): Promise<boolean> {
  try { const { isFloorTierHost } = await import('./floor-model-load-guard.js'); return isFloorTierHost(); }
  catch { return Math.round(totalmem() / 1024 ** 3) < 12; }
}

async function defaultNomicResident(model: string): Promise<boolean> {
  try {
    const { listResidentOllamaModels } = await import('./ollama-local-provider.js');
    const resident = await listResidentOllamaModels(500);
    return Boolean(resident?.some((m) => m.replace(/:latest$/, '') === model.replace(/:latest$/, '')));
  } catch { return false; }
}

/**
 * Pick the backend for this call, or say why there is none.
 *   auto (default) — static when its weights are provisioned (zero RAM, never touches Ollama); otherwise none:
 *                    no second model competes for the one Ollama slot unless the operator opts in (the same rule as
 *                    local-vector-engine's embedder), and the planner/regex path stands.
 *   static         — the same.
 *   nomic          — nomic, falling back to static when nomic is refused or cannot answer.
 * On the 8 GB floor an Ollama embedder is refused while the voice window is open (it would evict the resident voice
 * model: OLLAMA_MAX_LOADED_MODELS=1), unless nomic is already the resident model.
 */
export async function resolveIntentEmbedder(deps: IntentRouterDeps = {}): Promise<{ embedder: IntentEmbedder | null; fallback: IntentEmbedder | null; why: string }> {
  const env = deps.env ?? process.env;
  if (/^(?:0|off|false|no)$/i.test(String(env.SOLOMON_INTENT_ROUTER ?? '').trim())) return { embedder: null, fallback: null, why: 'disabled' };
  const pick = String(env.SOLOMON_INTENT_EMBEDDER ?? 'auto').trim().toLowerCase();
  const wantsOllama = pick === 'nomic' || pick === 'ollama';
  const model = await (deps.staticModel ?? defaultStaticModel)();
  const staticEmbedder = model ? createStaticIntentEmbedder(model) : null;
  if (!wantsOllama) return staticEmbedder ? { embedder: staticEmbedder, fallback: null, why: 'static' } : { embedder: null, fallback: null, why: 'static_weights_absent' };
  const ollama = (deps.ollamaEmbedder ?? (() => createOllamaIntentEmbedder({ model: env.SOLOMON_INTENT_EMBED_MODEL || 'nomic-embed-text' })))();
  const floor = await (deps.floorTier ?? defaultFloorTier)();
  const voice = deps.voiceActive ? deps.voiceActive() : await defaultVoiceActive();
  if (floor && voice) {
    const resident = await (deps.ollamaEmbedderResident ?? (() => defaultNomicResident(ollama.id.replace(/^ollama:/, ''))))();
    if (!resident) return { embedder: staticEmbedder, fallback: null, why: staticEmbedder ? 'static_voice_window_would_evict_voice_model' : 'voice_window_would_evict_voice_model' };
  }
  return { embedder: ollama, fallback: staticEmbedder, why: 'ollama' };
}

// An Ollama exemplar index is never built on a turn: under pressure it took ~53 s (264 exemplars, 2026-10-06). The
// first turn that wants it starts ONE background build and abstains; later turns use the memory/disk cache.
const backgroundBuilds = new Map<string, Promise<unknown>>();
async function decideWith(embedder: IntentEmbedder, utterance: string, deps: IntentRouterDeps): Promise<Omit<IntentDecision, 'latencyMs'> | null> {
  const inline = embedder.kind === 'static';
  const index = await loadIntentIndex(embedder, { catalogue: deps.catalogue, cacheDir: deps.cacheDir, build: inline });
  if (!index) {
    if (!inline && !backgroundBuilds.has(embedder.id)) {
      const job = loadIntentIndex(embedder, { catalogue: deps.catalogue, cacheDir: deps.cacheDir, build: true })
        .catch(() => null)
        .finally(() => backgroundBuilds.delete(embedder.id));
      backgroundBuilds.set(embedder.id, job);
      logger.info('intent-embedding-router', 'Building the exemplar index in the background; this turn abstains', { embedder: embedder.id });
    }
    return null;
  }
  const vectors = await embedder.embed([utterance], 'query');
  if (!vectors?.[0]) return null;
  return { ...classifyAgainstIndex(vectors[0], index), embedder: embedder.id };
}

/**
 * Classify one utterance. One embedding of the text (in-process for static; one /api/embed call for nomic)
 * against the cached exemplar index. Never throws; null when no backend can answer now.
 */
export async function routeIntentByEmbedding(text: string, deps: IntentRouterDeps = {}): Promise<IntentDecision | null> {
  const started = Date.now();
  const utterance = String(text ?? '').trim();
  if (!utterance) return null;
  try {
    const { embedder, fallback, why } = await resolveIntentEmbedder(deps);
    if (!embedder) {
      if (why !== 'disabled') logger.info('intent-embedding-router', 'No embedder for this turn; the planner/regex path stands', { why });
      return null;
    }
    const decision = await decideWith(embedder, utterance, deps) ?? (fallback ? await decideWith(fallback, utterance, deps) : null);
    return decision ? { ...decision, latencyMs: Date.now() - started } : null;
  } catch (error) {
    logger.warn('intent-embedding-router', 'Embedding intent routing failed; the planner/regex path stands', { error: String((error as Error)?.message ?? error).slice(0, 120) });
    return null;
  }
}
