// STATIC EMBEDDING — semantic similarity with no neural network.
//
// A model2vec model is not a network. It is a frozen [vocab x 256] float matrix
// and a tokenizer, and "inference" is: look up one row per token, average them,
// normalise. There is no forward pass, no matmul against weights, no GPU, and
// nothing to warm up. That is why semantic routing can sit at rung 1 of the
// ladder rather than rung 5.
//
// Implemented here rather than adopted as a dependency because model2vec is
// Python-only and there is no JavaScript port. What is adopted is the FILE
// FORMAT and the MIT-licensed weights — potion-base-8M, whose library and
// weights are both MIT, which is unusual and is why it was chosen. A permissive
// library shipping non-commercial weights is the standard trap in this area.
//
// ── WHAT THIS IS HONESTLY FOR ────────────────────────────────────────────────
//
// It gives a similarity SCORE, not a decision. It is a bag of token vectors, so
// word order and negation barely register: "cancel the order" and "do not cancel
// the order" land close together. That makes it fine for "which topic is this?"
// and dangerous for anything destructive. Every routing decision here is
// therefore advisory, sits behind a confidence threshold, and never overrides a
// deterministic rule.

import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export interface StaticModel {
  /** Flat [vocab * dim] matrix. Kept as one Float32Array — no per-row objects. */
  matrix: Float32Array;
  dim: number;
  vocab: Map<string, number>;
  unkId: number;
}

export interface LoadResult {
  ok: boolean;
  model?: StaticModel;
  reason: string;
}

/**
 * Parse safetensors: 8-byte little-endian header length, JSON header, then raw
 * tensor bytes. Small enough to do directly and avoid a dependency.
 */
function readSafetensors(path: string): { data: Float32Array; shape: number[] } | null {
  const buf = readFileSync(path);
  if (buf.length < 8) return null;
  const headerLength = Number(buf.readBigUInt64LE(0));
  if (headerLength <= 0 || headerLength + 8 > buf.length) return null;
  let header: Record<string, { dtype: string; shape: number[]; data_offsets: [number, number] }>;
  try {
    header = JSON.parse(buf.subarray(8, 8 + headerLength).toString('utf8'));
  } catch { return null; }
  const entry = header.embeddings;
  if (!entry || entry.dtype !== 'F32' || entry.shape.length !== 2) return null;
  const [rows, cols] = entry.shape;
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows <= 0 || cols <= 0) return null;
  const [off0, off1] = entry.data_offsets;
  if (!Number.isInteger(off0) || !Number.isInteger(off1) || off0 < 0 || off1 < off0) return null;
  const start = 8 + headerLength + off0;
  const end = 8 + headerLength + off1;
  // Completeness gate: the payload must fit within the file AND its byte length must equal
  // rows*cols*4 (F32 = 4 bytes). A TRUNCATED file whose header over-declares its tensor (a valid
  // header + short/partial payload — e.g. an interrupted download) is REJECTED here, so it can never
  // load as ok:true with a matrix shorter than its shape (which would collapse to zero/tied rankings).
  const expectedBytes = rows * cols * 4;
  if (end > buf.length || end - start !== expectedBytes) return null;
  // Copy into an aligned buffer: the slice is rarely 4-byte aligned in place.
  const bytes = buf.subarray(start, end);
  const aligned = new ArrayBuffer(bytes.length);
  new Uint8Array(aligned).set(bytes);
  return { data: new Float32Array(aligned), shape: entry.shape };
}

/** Load the model, or say precisely why it could not be loaded. */
export function loadStaticModel(dir: string): LoadResult {
  const weights = join(dir, 'model.safetensors');
  const tokenizerPath = join(dir, 'tokenizer.json');
  if (!existsSync(weights) || !existsSync(tokenizerPath)) {
    return { ok: false, reason: `No static model at ${dir}. Semantic routing is unavailable; deterministic routing still applies.` };
  }
  const tensor = readSafetensors(weights);
  if (!tensor) return { ok: false, reason: 'The weights file could not be parsed as safetensors with an F32 "embeddings" tensor.' };

  let vocabRaw: Record<string, number>;
  try {
    const tok = JSON.parse(readFileSync(tokenizerPath, 'utf8')) as { model?: { vocab?: Record<string, number> } };
    vocabRaw = tok.model?.vocab ?? {};
  } catch { return { ok: false, reason: 'The tokenizer file could not be read.' }; }
  if (Object.keys(vocabRaw).length === 0) return { ok: false, reason: 'The tokenizer has no vocabulary.' };

  const vocab = new Map<string, number>(Object.entries(vocabRaw));
  return {
    ok: true,
    reason: `Loaded ${tensor.shape[0]} x ${tensor.shape[1]} static embeddings.`,
    model: { matrix: tensor.data, dim: tensor.shape[1]!, vocab, unkId: vocab.get('[UNK]') ?? 0 },
  };
}

// ── Tokenisation ─────────────────────────────────────────────────────────────
// WordPiece, greedy longest-match, uncased — matching bge-base-en-v1.5, which is
// the tokenizer these weights were distilled against.

export function basicTokenize(text: string): string[] {
  return String(text ?? '')
    .toLowerCase()
    .replace(/([^\w\s])/g, ' $1 ')   // punctuation becomes its own token
    .split(/\s+/)
    .filter(Boolean);
}

export function wordpiece(word: string, vocab: Map<string, number>, unkId: number): number[] {
  if (vocab.has(word)) return [vocab.get(word)!];
  const ids: number[] = [];
  let start = 0;
  while (start < word.length) {
    let end = word.length;
    let matched = -1;
    while (start < end) {
      const piece = start === 0 ? word.slice(start, end) : `##${word.slice(start, end)}`;
      const id = vocab.get(piece);
      if (id !== undefined) { matched = id; break; }
      end -= 1;
    }
    if (matched === -1) return [unkId];   // unsplittable: the whole word is unknown
    ids.push(matched);
    start = end;
  }
  return ids;
}

export function tokenize(text: string, model: StaticModel): number[] {
  const ids: number[] = [];
  for (const word of basicTokenize(text)) ids.push(...wordpiece(word, model.vocab, model.unkId));
  return ids;
}

// ── Embedding ────────────────────────────────────────────────────────────────

/**
 * Embed text: mean of its token rows, L2-normalised. That is the entire
 * computation — a few hundred float additions, microseconds.
 */
export function embed(text: string, model: StaticModel): Float32Array {
  const out = new Float32Array(model.dim);
  const ids = tokenize(text, model);
  if (ids.length === 0) return out;
  for (const id of ids) {
    const base = id * model.dim;
    if (base + model.dim > model.matrix.length) continue;
    for (let d = 0; d < model.dim; d += 1) out[d]! += model.matrix[base + d]!;
  }
  let norm = 0;
  for (let d = 0; d < model.dim; d += 1) { out[d]! /= ids.length; norm += out[d]! * out[d]!; }
  norm = Math.sqrt(norm);
  if (norm > 0) for (let d = 0; d < model.dim; d += 1) out[d]! /= norm;
  return out;
}

/** Cosine similarity. Vectors are already normalised, so this is a dot product. */
export function similarity(a: Float32Array, b: Float32Array): number {
  let sum = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) sum += a[i]! * b[i]!;
  return sum;
}

// ── Routing ──────────────────────────────────────────────────────────────────

export interface Route {
  name: string;
  /** Example phrasings. The centroid of these defines the route. */
  examples: string[];
}

export interface RouteDecision {
  route: string | null;
  score: number;
  /** Why this decision, in plain words the operator can disagree with. */
  reason: string;
}

export interface RoutingTable {
  centroids: Array<{ name: string; vector: Float32Array }>;
  model: StaticModel;
}

export function buildRoutingTable(routes: Route[], model: StaticModel): RoutingTable {
  const centroids = routes.map((route) => {
    const acc = new Float32Array(model.dim);
    for (const example of route.examples) {
      const v = embed(example, model);
      for (let d = 0; d < model.dim; d += 1) acc[d]! += v[d]!;
    }
    let norm = 0;
    for (let d = 0; d < model.dim; d += 1) { acc[d]! /= Math.max(1, route.examples.length); norm += acc[d]! * acc[d]!; }
    norm = Math.sqrt(norm);
    if (norm > 0) for (let d = 0; d < model.dim; d += 1) acc[d]! /= norm;
    return { name: route.name, vector: acc };
  });
  return { centroids, model };
}

/**
 * Below this, no route is claimed. Guessing a route is worse than admitting none.
 * Tuned empirically against real phrasings: 0.55 refused "can I get a better deal
 * from my wholesaler" (0.54), while 0.50 catches every genuine paraphrase and
 * still refuses unrelated questions — "who won the world cup" scores 0.06.
 */
export const ROUTE_THRESHOLD = 0.50;
/** A winner this close to the runner-up is not a winner. */
export const ROUTE_MARGIN = 0.03;

/**
 * Route a question. Returns null readily: this is a bag-of-tokens similarity and
 * it cannot see negation or word order, so a weak or ambiguous match must never
 * be treated as a decision.
 */
export function routeQuestion(question: string, table: RoutingTable, threshold = ROUTE_THRESHOLD): RouteDecision {
  if (table.centroids.length === 0) return { route: null, score: 0, reason: 'No routes are configured.' };
  const vector = embed(question, table.model);
  const scored = table.centroids
    .map((c) => ({ name: c.name, score: similarity(vector, c.vector) }))
    .sort((a, b) => b.score - a.score);

  const best = scored[0]!;
  const runnerUp = scored[1];
  if (best.score < threshold) {
    return { route: null, score: best.score, reason: `Closest route "${best.name}" scored ${best.score.toFixed(2)}, below the ${threshold} threshold. No route claimed.` };
  }
  if (runnerUp && best.score - runnerUp.score < ROUTE_MARGIN) {
    return { route: null, score: best.score, reason: `"${best.name}" and "${runnerUp.name}" scored within ${ROUTE_MARGIN} of each other, so the match is ambiguous. No route claimed.` };
  }
  return { route: best.name, score: best.score, reason: `Matched "${best.name}" at ${best.score.toFixed(2)}, clear of "${runnerUp?.name ?? 'nothing'}".` };
}
