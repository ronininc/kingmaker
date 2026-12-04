// lib/task-identity.mjs — TASK IDENTITY: the router's same-task signal (owner dictation
// 2026-11-05; sockets spec §7.1). Before this module the request path had no way to know
// whether an incoming task was one Kingmaker had already solved, so every task paid the
// full hunt/dispatch cost. The signal:
//
//   • SIGNATURE — a task is fingerprinted from the three components the spec names:
//     intent (the canonicalized task text), inputs class (none/text/file/url/code/mixed,
//     plus a hash of the input refs when the caller supplies them), and method affinity
//     (the fast-route lane + the role the task would be dispatched under). Canonicalization
//     is the SEO/AEO move: case, punctuation, whitespace and filler variation are stripped
//     so surface differences don't mint a "new" task — the same normalization the library
//     applies to models (kingmaker-4.4 lib/model-candidate.mjs dedupKey: same base + same
//     method + same quant = the same model; here: same intent + same inputs + same method
//     = the same task), hashed through lib/hash-util.mjs canonicalJson/sha256Hex.
//   • SIMILARITY — exact fingerprints miss honest rephrasings, so a second, stricter gate
//     compares token vectors by cosine (the pattern of kingmaker-4.4 lib/knowledge.mjs
//     normalizeVec/cosineTopN, ported to sparse token counts — deterministic, no embedder,
//     no model in the path). A near match counts as SAME only when inputs class AND method
//     affinity also match and both sides carry enough tokens for the score to mean
//     anything. Deterministic rules decide; no LLM judgment anywhere in this path.
//   • CORPUS — the local record of tasks already solved: signature, fingerprint, tokens,
//     the method that served them (brain id/kind/model/role), and the filed result. The
//     corpus is the user's, on the user's node (spec §7.4); it persists as one JSON file,
//     written crash-safely (tmp + rename). Only successful outcomes are recorded — a
//     failure is not knowledge, and filing one would let a repeat task "hit" on nothing.
//
// Verdicts: SAME (fingerprint) | SAME (similarity, with the score) | DIFFERENT. The
// request path (lib/request-path.mjs) acts on the verdict: SAME → serve from the corpus,
// no hunt (the hunt-once law); DIFFERENT → the hunter and the socket run.

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canonicalJson, sha256Hex } from './hash-util.mjs';
import { ruleLane } from './fast-route.mjs';
import { homeFolder } from './kingmaker-home.mjs';

export const TASK_IDENTITY_SCHEMA = 'kingmaker.task-identity/1';
export const CORPUS_SCHEMA = 'kingmaker.task-corpus/1';
/** Cosine at or above this (with class + affinity also equal) is the same task. High on
 *  purpose: a false SAME serves the wrong filed work; a false DIFFERENT only costs a hunt. */
export const DEFAULT_NEAR_THRESHOLD = 0.9;
/** Below this many distinct tokens on either side, cosine is noise — exact match only. */
export const MIN_TOKENS_FOR_SIMILARITY = 5;

const INPUT_KINDS = new Set(['text', 'file', 'url', 'code']);

/**
 * Canonical intent text: NFKC, lowercased, punctuation → space, whitespace collapsed.
 * This is the identity layer's canonicalization — two phrasings that differ only in
 * case/punctuation/spacing canonicalize identically (and therefore fingerprint identically).
 */
export function canonicalIntent(text) {
  return String(text ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The intent's token counts (sparse vector for cosine): Map token → count. */
export function tokenCounts(canonical) {
  const counts = new Map();
  for (const tok of String(canonical ?? '').split(' ')) {
    if (tok) counts.set(tok, (counts.get(tok) ?? 0) + 1);
  }
  return counts;
}

/** Pure: cosine similarity of two token-count maps (unit-normalized dot, the knowledge.mjs pattern). */
export function tokenCosine(a, b) {
  if (!(a instanceof Map) || !(b instanceof Map) || a.size === 0 || b.size === 0) return 0;
  let dot = 0, na = 0, nb = 0;
  for (const [tok, n] of a) { na += n * n; const m = b.get(tok); if (m) dot += n * m; }
  for (const n of b.values()) nb += n * n;
  if (na === 0 || nb === 0) return 0;
  return dot / (Math.sqrt(na) * Math.sqrt(nb));
}

/**
 * The inputs component of a signature. `inputs` may be absent (class 'none'), a string
 * (class 'text'), or an array of descriptors { kind: 'text'|'file'|'url'|'code', ref }.
 * Only the CLASS and a hash of the refs enter the signature — never the input content.
 * The refs hash is what keeps "summarize file A" and "summarize file B" from colliding
 * on class alone when the caller names its inputs; class-only tasks (no refs) sign by class.
 */
export function inputsSignature(inputs) {
  if (inputs == null || inputs === '') return { class: 'none', refsHash: null };
  if (typeof inputs === 'string') return { class: 'text', refsHash: sha256Hex(inputs) };
  if (!Array.isArray(inputs)) throw new Error('task inputs must be a string or an array of { kind, ref } descriptors');
  const kinds = new Set();
  const refs = [];
  for (const d of inputs) {
    const kind = String(d?.kind ?? '').toLowerCase();
    if (!INPUT_KINDS.has(kind)) throw new Error(`unknown task input kind "${d?.kind}" (want one of ${[...INPUT_KINDS].join(', ')})`);
    kinds.add(kind);
    if (d?.ref != null && String(d.ref) !== '') refs.push(`${kind}:${String(d.ref)}`);
  }
  if (kinds.size === 0) return { class: 'none', refsHash: null };
  return {
    class: kinds.size === 1 ? [...kinds][0] : 'mixed',
    refsHash: refs.length ? sha256Hex(refs.sort().join('\n')) : null,
  };
}

/**
 * The canonical task signature (spec §7.1): intent + inputs + method affinity.
 * task: { text, role?, lane?, inputs? }. The lane defaults to the fast route's own rule
 * verdict for the text (lib/fast-route.mjs ruleLane) so affinity is decided by the same
 * rules that route — never by a second, divergent classifier. `role` defaults to null
 * (the socket selects); callers that dispatch under a role pass it.
 */
export function taskSignature(task) {
  if (!task || typeof task.text !== 'string' || !task.text.trim()) throw new Error('a task needs text');
  const intent = canonicalIntent(task.text);
  return {
    schema: TASK_IDENTITY_SCHEMA,
    intent,
    inputs: inputsSignature(task.inputs),
    method: {
      lane: task.lane ?? ruleLane(task.text) ?? 'unruled',
      role: task.role ?? null,
    },
  };
}

/** The task's fingerprint: sha256 of the canonical signature. Same signature → same task. */
export function taskFingerprint(task) {
  return sha256Hex(canonicalJson(taskSignature(task)));
}

/** Where the corpus lives by default: a Corpus folder inside Kingmaker's home. */
export const defaultCorpusFile = (opts = {}) => join(homeFolder('corpus', opts), 'tasks.json');

/**
 * The local task corpus. `file` defaults to defaultCorpusFile(); pass ':memory:' for an
 * unpersisted corpus (tests, one-shot runs). `now` is injectable for deterministic tests.
 *
 * Entry: { fingerprint, signature, tokens: [[token, count]…], method: { via, kind, model,
 * role }, result, hits, misses?, firstSeenAt, lastServedAt }.
 */
export function createTaskCorpus({ file = null, nearThreshold = DEFAULT_NEAR_THRESHOLD, env = process.env, home = undefined, now = () => new Date().toISOString() } = {}) {
  const path = file ?? defaultCorpusFile({ env, home });
  const memoryOnly = path === ':memory:';
  let entries = [];
  if (!memoryOnly && existsSync(path)) {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    if (parsed?.schema !== CORPUS_SCHEMA || !Array.isArray(parsed.entries)) throw new Error(`task corpus at ${path} is not a ${CORPUS_SCHEMA} file`);
    entries = parsed.entries;
  }
  const byFingerprint = new Map(entries.map((e) => [e.fingerprint, e]));

  function persist() {
    if (memoryOnly) return;
    mkdirSync(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    writeFileSync(tmp, JSON.stringify({ schema: CORPUS_SCHEMA, entries }, null, 2));
    renameSync(tmp, path);
  }

  /**
   * THE SIGNAL. Look a task up in the corpus.
   * → { verdict: 'SAME'|'DIFFERENT', via: 'fingerprint'|'similarity'|null, score,
   *     fingerprint, signature, entry|null }
   * Fingerprint equality decides first; similarity is consulted only on a fingerprint
   * miss, and only against entries whose inputs class, refs hash, lane and role match.
   */
  function lookup(task) {
    const signature = taskSignature(task);
    const fingerprint = sha256Hex(canonicalJson(signature));
    const exact = byFingerprint.get(fingerprint);
    if (exact) return { verdict: 'SAME', via: 'fingerprint', score: 1, fingerprint, signature, entry: exact };
    const mine = tokenCounts(signature.intent);
    if (mine.size >= MIN_TOKENS_FOR_SIMILARITY) {
      let best = null;
      for (const e of entries) {
        if (e.signature.inputs.class !== signature.inputs.class) continue;
        if (e.signature.inputs.refsHash !== signature.inputs.refsHash) continue;
        if (e.signature.method.lane !== signature.method.lane) continue;
        if (e.signature.method.role !== signature.method.role) continue;
        const theirs = new Map(e.tokens);
        if (theirs.size < MIN_TOKENS_FOR_SIMILARITY) continue;
        const score = tokenCosine(mine, theirs);
        if (score >= nearThreshold && (!best || score > best.score || (score === best.score && e.fingerprint < best.entry.fingerprint))) {
          best = { score, entry: e };
        }
      }
      if (best) return { verdict: 'SAME', via: 'similarity', score: best.score, fingerprint, signature, entry: best.entry };
    }
    return { verdict: 'DIFFERENT', via: null, score: null, fingerprint, signature, entry: null };
  }

  /**
   * File a solved task (corpus write-back, spec §7.4). `outcome` is the dispatch envelope
   * (or a { via, kind, model, text, usage } subset). Re-recording the same fingerprint
   * refreshes the method/result and counts as a re-file, not a duplicate entry.
   */
  function record(task, outcome) {
    const signature = taskSignature(task);
    const fingerprint = sha256Hex(canonicalJson(signature));
    const stamp = now();
    const method = { via: outcome?.via ?? null, kind: outcome?.kind ?? null, model: outcome?.model ?? null, role: signature.method.role };
    const result = { text: outcome?.text ?? null, usage: outcome?.usage ?? null };
    const existing = byFingerprint.get(fingerprint);
    if (existing) {
      existing.method = method; existing.result = result; existing.lastServedAt = stamp;
      persist();
      return existing;
    }
    const entry = {
      fingerprint, signature,
      tokens: [...tokenCounts(signature.intent).entries()].sort(([a], [b]) => (a < b ? -1 : 1)),
      method, result, hits: 0, firstSeenAt: stamp, lastServedAt: stamp,
    };
    entries.push(entry);
    byFingerprint.set(fingerprint, entry);
    persist();
    return entry;
  }

  /** Count a warm serve against an entry (the corpus's own hit record). */
  function noteServed(entry) {
    if (!entry) return;
    entry.hits = (entry.hits ?? 0) + 1;
    entry.lastServedAt = now();
    persist();
  }

  return {
    lookup, record, noteServed, persist,
    file: memoryOnly ? null : path,
    nearThreshold,
    entries: () => entries.map((e) => ({ ...e })),
    size: () => entries.length,
  };
}
