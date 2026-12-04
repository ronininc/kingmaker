// KNOWLEDGE INDEX — the read side of the per-field FTS5 library that solomon:index-knowledge builds.
//
// This is the physical form of "Solomon reaching into multiple separated databases based on the question".
// The library is 24 GB across a dozen fields; a single query has no business touching most of it. So:
//
//   1. ROUTE   — the governance-spine keyword map (contracts/knowledge-fields.json `triggers`) decides
//                WHICH field shard(s) the question belongs to. "etymology of…" opens language; a civic
//                question opens primary-documents; a coding question opens software. No trigger matched →
//                fall back to every available shard (correct, just less selective).
//   2. RETRIEVE — each routed shard answers a bm25-ranked FTS MATCH in milliseconds and returns only
//                top-K chunks. Nothing is loaded into memory to be scanned; the inverted index does the work.
//   3. MERGE   — hits from the routed shards are ranked together (bm25: lower = better) and truncated.
//
// The extracted chunks come back as BOOTSTRAP CorpusDocuments, so the existing corpus-first lane treats
// them exactly like any other on-disk reference (provenance-verified, monthly re-check) — this module only
// changes HOW the relevant few are found, never the trust rules applied to them. No network access.

import { DatabaseSync } from 'node:sqlite';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import type { CorpusDocument } from './local-corpus.js';
import { substantiveTerms } from './corpus-first-research.js';

export function indexDir(env: NodeJS.ProcessEnv = process.env): string {
  // os.homedir(): the real per-user profile on Windows too (HOME is unset there — never C:\tmp).
  return env.SOLOMON_INDEX_DIR ?? join(env.SOLOMON_DATA_DIR ?? join(env.HOME || homedir(), '.solomon'), 'knowledge', 'index');
}

export interface KnowledgeHit {
  field: string;
  sourceId: string;
  chunkNo: number;
  title: string;
  text: string;
  /** Outbound reference links captured at extraction — the hook for verify-once reference-checking. */
  refs: string[];
  /** bm25 score; lower is a better match (SQLite's convention). */
  score: number;
}

// ── field routing (governance spine) ────────────────────────────────────────────
interface FieldRoute { field: string; triggers?: string; authorityBias?: string }
let ROUTES: FieldRoute[] | null = null;

/** Locate contracts/knowledge-fields.json across dev + packaged layouts; missing → routing simply no-ops. */
function knowledgeFieldsPath(env: NodeJS.ProcessEnv): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    env.SOLOMON_KNOWLEDGE_FIELDS,
    join(process.cwd(), 'contracts', 'knowledge-fields.json'),
    join(here, '..', '..', '..', 'contracts', 'knowledge-fields.json'),   // server/src/runtime → repo root
    join(here, '..', '..', '..', '..', 'contracts', 'knowledge-fields.json'),
  ].filter(Boolean) as string[];
  return candidates.find((p) => existsSync(p)) ?? null;
}

function loadRoutes(env: NodeJS.ProcessEnv): FieldRoute[] {
  if (ROUTES) return ROUTES;
  const path = knowledgeFieldsPath(env);
  if (!path) return (ROUTES = []);
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8'));
    const fields = Array.isArray(parsed) ? parsed : parsed.fields ?? [];
    ROUTES = fields.map((f: Record<string, unknown>) => ({ field: String(f.field ?? f.id), triggers: f.triggers as string, authorityBias: f.authorityBias as string }));
  } catch { ROUTES = []; }
  return ROUTES!;
}

/** Which field shards this question belongs to. Empty ⇒ caller should fall back to all available shards. */
export function routeFields(query: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const q = String(query ?? '');
  const matched: string[] = [];
  for (const r of loadRoutes(env)) {
    if (!r.triggers) continue;
    try { if (new RegExp(r.triggers, 'i').test(q)) matched.push(r.field); } catch { /* bad regex in contract — skip */ }
  }
  return matched;
}

// ── DATA-DRIVEN ROUTING ────────────────────────────────────────────────────────────────────────────
// The keyword triggers name a field only when the question uses one of its words. "What happens to Hector
// at the end of the Iliad?" names none, so the query swept all fifteen shards (5-13s on the 8GB M3) and
// rank fusion let an encyclopedia chunk matching "happens"/"end" lead. The library itself knows where
// "iliad" lives. A capped per-shard hit count splits the question's words into SUBJECT terms and COMMON
// terms, and scores each shard by how concentrated the subject terms are in it relative to the library.
// COMMON means frequent across MANY fields ("end", "happens", "work"), not frequent in its own field:
// "plato" fills the classics and philosophy shards and is still exactly what the question is about.
// Counts are capped (scaled to shard size so a 1% density is always measured exactly), so a common word
// costs a bounded number of rows per shard and a rare word almost nothing.
const COMMON_TERM_CAP = 2000;
const COMMON_DENSITY = 0.01;
/** A word is COMMON when it reaches COMMON_DENSITY in at least this many substantial shards. */
const COMMON_SHARD_SPREAD = 4;
/** Shards smaller than this are too small for their density to say anything about a word. */
const MIN_SHARD_FOR_SPREAD = 1000;
/** A shard must hold a subject term at least this often before it counts toward routing. */
const MIN_SUBJECT_HITS = 3;

export interface QueryTermProfile {
  /** Rare words that carry the question's subject (not frequent across many fields). */
  subject: string[];
  /** Words frequent enough somewhere to say nothing about which shard or passage is on topic. */
  common: string[];
  /** Shards ranked by subject-term concentration (best first), only those with a positive score. */
  fields: Array<{ field: string; score: number; holdsAllSubject: boolean }>;
}

const profileCache = new Map<string, QueryTermProfile>();

function shardChunkCount(db: DatabaseSync): number {
  // chunks_docsize holds one row per chunk; its max id is a cheap, monotone size estimate.
  try { return Number((db.prepare('SELECT max(id) AS n FROM chunks_docsize').get() as { n?: number } | undefined)?.n ?? 0); }
  catch { return 0; }
}

function cappedHits(db: DatabaseSync, term: string, size: number): number {
  const cap = Math.max(COMMON_TERM_CAP, Math.ceil(size * COMMON_DENSITY * 2));
  try {
    return Number((db.prepare('SELECT count(*) AS n FROM (SELECT 1 FROM chunks WHERE chunks MATCH ? LIMIT ?)')
      .get(`"${term}"`, cap) as { n?: number } | undefined)?.n ?? 0);
  } catch { return 0; }
}

/**
 * Profile a question against the installed library: subject vs common terms, and which shards the
 * subject lives in. Cached per question and shard-file identity, so a re-index is picked up.
 */
export function profileQueryTerms(query: string, env: NodeJS.ProcessEnv = process.env): QueryTermProfile {
  const terms = substantiveTerms(query);
  const fields = availableFields(env);
  const key = `${indexDir(env)}␟${fields.map((f) => `${f}:${shardSignature(join(indexDir(env), `${f}.db`))}`).join(',')}␟${terms.join(' ')}`;
  const cached = profileCache.get(key);
  if (cached) return cached;
  const empty: QueryTermProfile = { subject: [], common: [], fields: [] };
  if (terms.length === 0 || fields.length === 0) return empty;

  const stats: Array<{ field: string; size: number; hits: number[] }> = [];
  for (const field of fields) {
    const db = openField(field, env);
    if (!db) continue;
    const size = shardChunkCount(db);
    if (size <= 0) continue;
    stats.push({ field, size, hits: terms.map((t) => cappedHits(db, t, size)) });
  }
  const totalSize = stats.reduce((n, s) => n + s.size, 0);
  const common = terms.filter((_, i) => stats.filter((s) => s.size >= MIN_SHARD_FOR_SPREAD && s.hits[i] / s.size >= COMMON_DENSITY).length >= COMMON_SHARD_SPREAD);
  const subject = terms.filter((t) => !common.includes(t));
  const scored: Array<{ field: string; score: number; holdsAllSubject: boolean }> = [];
  if (totalSize > 0) {
    for (const s of stats) {
      let score = 0;
      terms.forEach((t, i) => {
        if (common.includes(t) || s.hits[i] < MIN_SUBJECT_HITS) return;
        const libraryHits = stats.reduce((n, x) => n + x.hits[i], 0);
        const libraryDensity = libraryHits / totalSize;
        const idf = Math.log(totalSize / libraryHits);
        score += idf * ((s.hits[i] / s.size) / libraryDensity);
      });
      const holdsAllSubject = subject.length > 0 && subject.every((t) => s.hits[terms.indexOf(t)] >= MIN_SUBJECT_HITS);
      if (score > 0) scored.push({ field: s.field, score, holdsAllSubject });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const profile = { subject, common, fields: scored };
  if (profileCache.size > 128) profileCache.delete(profileCache.keys().next().value!);
  profileCache.set(key, profile);
  return profile;
}

/** Shards whose chunk TITLES name every substantive word of the question: an article ABOUT the subject
 *  ("Sermon on the Mount"). A general reference shard spreads any one word thin, so concentration alone
 *  never nominates it; a title hit is the direct evidence that it holds the subject's own article. */
function titleNamedFields(query: string, env: NodeJS.ProcessEnv): string[] {
  const terms = substantiveTerms(query);
  if (terms.length === 0) return [];
  const match = terms.map((t) => `title : "${t}"`).join(' AND ');
  return availableFields(env).filter((field) => {
    const db = openField(field, env);
    if (!db) return false;
    try { return db.prepare('SELECT 1 FROM chunks WHERE chunks MATCH ? LIMIT 1').get(match) !== undefined; }
    catch { return false; }
  });
}

/** Shards the library's own data nominate when no keyword trigger fired: any shard holding an article
 *  titled for the question, then the best subject-concentration shard plus any within half its score
 *  (at most three of those). Empty when neither signal exists — the caller then sweeps every shard. */
export function dataRoutedFields(query: string, env: NodeJS.ProcessEnv = process.env): string[] {
  const titled = titleNamedFields(query, env);
  const profiled = profileQueryTerms(query, env).fields;
  // A shard holding EVERY subject term outranks one that shares a single word by coincidence ("Hector"
  // is a name in the Blender manual credits; the Iliad is not in it).
  const complete = profiled.filter((f) => f.holdsAllSubject);
  const fields = complete.length ? complete : profiled;
  const floor = fields.length ? fields[0]!.score * 0.5 : Infinity;
  const concentrated = fields.filter((f) => f.score >= floor).slice(0, 3).map((f) => f.field);
  return [...new Set([...titled, ...concentrated])];
}

/** Every field that actually has a built index on disk. */
export function availableFields(env: NodeJS.ProcessEnv = process.env): string[] {
  const dir = indexDir(env);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((n) => n.endsWith('.db')).map((n) => n.slice(0, -3));
}

// Read-only handles are cached — opening a SQLite file per query would throw away the point of the index.
// The cache is keyed on FILE IDENTITY, not just the field name: provisioning atomically replaces a shard's
// .db out from under a long-lived process, and no production path calls closeKnowledgeIndex(). Caching the
// bare connection would then serve the OLD file until restart, so a cheap stat per lookup detects the swap
// (inode/mtime/size) and reopens — keeping answers current without giving up the cached-handle win.
interface CachedHandle { db: DatabaseSync; sig: string }
const handles = new Map<string, CachedHandle>();

/** Identity of the shard file on disk — changes when a live re-index swaps the .db underneath us. */
function shardSignature(dbPath: string): string | null {
  try { const s = statSync(dbPath); return `${s.ino}:${s.mtimeMs}:${s.size}`; }
  catch { return null; } // absent (also covers a brief mid-swap gap)
}

function openField(field: string, env: NodeJS.ProcessEnv): DatabaseSync | null {
  const dbPath = join(indexDir(env), `${field}.db`);
  const sig = shardSignature(dbPath);
  if (!sig) return null;
  const cached = handles.get(field);
  if (cached) {
    if (cached.sig === sig) return cached.db;              // same file — reuse the open handle
    try { cached.db.close(); } catch { /* already gone */ } // file changed — drop the stale connection
    handles.delete(field);
  }
  try { const db = new DatabaseSync(dbPath, { readOnly: true }); handles.set(field, { db, sig }); return db; }
  catch { return null; }
}

/** Release cached handles (tests, or after a re-index swaps the files underneath). */
export function closeKnowledgeIndex(): void {
  for (const { db } of handles.values()) { try { db.close(); } catch { /* already gone */ } }
  handles.clear();
}

function safeParseRefs(s: unknown): string[] {
  if (typeof s !== 'string') return [];
  try { const v = JSON.parse(s); return Array.isArray(v) ? v.map(String) : []; } catch { return []; }
}

// A corpus-INDEPENDENT relevance signal over a chunk's title+text: how many of the query's terms it
// carries, lightly weighted by (capped) frequency. It uses NO per-shard statistic, so it is comparable
// across shards — the cross-shard rank-fusion tie-break relies on that. Deliberately simple: bm25 already
// did the in-shard ranking; this only orders equal-rank hits from different fields.
function sharedRelevance(text: string, terms: string[]): number {
  if (terms.length === 0) return 0;
  const lower = text.toLowerCase();
  let covered = 0;
  let frequency = 0;
  for (const term of terms) {
    const t = term.toLowerCase();
    if (!t) continue;
    const occurrences = lower.split(t).length - 1;
    if (occurrences > 0) { covered += 1; frequency += Math.min(occurrences, 3); }
  }
  return covered * 10 + frequency * 0.3;
}

/**
 * Merge hits from several shards — each list already in valid IN-SHARD bm25 order — into one ranked,
 * truncated result WITHOUT comparing raw bm25 across shards. bm25 values are not comparable between
 * independently-built databases (each depends on its own corpus statistics), so a plain global sort by
 * raw score let a shard with a more negative score scale occupy the whole `limit` and evict more-relevant
 * hits from another field. This does single-shard RANK FUSION: interleave by per-shard rank so the best
 * hit of every routed field competes before any field's second hit. Ties (same rank across shards) fall
 * to a corpus-INDEPENDENT relevance signal, then to a stable field/source/chunk order for determinism.
 */
export function fuseCrossShardHits(perShard: KnowledgeHit[][], terms: string[], limit: number): KnowledgeHit[] {
  const ranked = perShard.flatMap((shardHits) =>
    shardHits.map((hit, rankInShard) => ({
      hit,
      rankInShard,
      relevance: sharedRelevance(`${hit.title} ${hit.text}`, terms),
    })));
  ranked.sort((a, b) =>
    a.rankInShard - b.rankInShard
    || b.relevance - a.relevance
    || a.hit.field.localeCompare(b.hit.field)
    || a.hit.sourceId.localeCompare(b.hit.sourceId)
    || a.hit.chunkNo - b.hit.chunkNo,
  );
  return ranked.slice(0, Math.max(0, limit)).map((r) => r.hit);
}

export interface KnowledgeQuery {
  query: string;
  /** Force specific field shards; omitted ⇒ route by keyword, then fall back to all. */
  fields?: string[];
  /** Total hits returned after cross-shard ranking. */
  limit?: number;
  /** Hits pulled from each shard before merging. */
  perField?: number;
  env?: NodeJS.ProcessEnv;
}

/**
 * Query the routed field shards and return bm25-ranked chunks. Bounded work: at most
 * (routed shards × perField) rows are ever materialised, however large the library is.
 */
export function queryKnowledge(input: KnowledgeQuery): KnowledgeHit[] {
  const env = input.env ?? process.env;
  if (!existsSync(indexDir(env))) return [];
  const terms = substantiveTerms(input.query);
  if (terms.length === 0) return [];
  // Quote every term so a stray FTS5 operator in the question can't reinterpret the MATCH. OR (not AND) so
  // recall stays high; bm25 then floats the chunks carrying the MOST of the query's terms to the top.
  const match = terms.map((t) => `"${t}"`).join(' OR ');
  const limit = input.limit ?? 24;
  const perField = input.perField ?? limit;

  // Which shards this question NOMINATES — explicit fields, else keyword routing. Empty ⇒ nothing routed.
  const nominated = input.fields?.length ? input.fields : routeFields(input.query, env);
  const routed = nominated.filter((f) => existsSync(join(indexDir(env), `${f}.db`)));
  // A nomination whose shard is absent (an optional field like 'law', or any field in a partial install) is
  // a MISSING ROUTED SHARD — not licence to sweep every unrelated field, which would let generic-term hits
  // from off-topic shards masquerade as indexed evidence, suppress the raw-corpus fallback, and even score
  // FULL (an off-topic answer with no web lookup). So sweep all available shards ONLY when nothing was routed.
  // Nothing nominated by keyword: let the library's own term statistics pick the shards the subject lives
  // in. Only a question with no subject term at all still sweeps every shard.
  let targets = routed;
  if (!nominated.length) {
    const dataRouted = dataRoutedFields(input.query, env);
    targets = dataRouted.length ? dataRouted : availableFields(env);
  }

  // Collect hits PER SHARD, each list already in valid in-shard bm25 order (best first). bm25 is used
  // ONLY to rank rows within a shard, where it is meaningful; the cross-shard merge below never compares
  // raw bm25 across shards.
  // Chunks carrying EVERY subject term come first; the OR query fills the rest. With OR alone, "Plato's
  // allegory of the cave" filled its top-K with chunks that only said "Plato" or "say", and the allegory
  // itself never reached coverage.
  const subject = profileQueryTerms(input.query, env).subject;
  const allSubject = subject.length >= 2 ? subject.map((t) => `"${t}"`).join(' AND ') : null;
  const perShard: KnowledgeHit[][] = [];
  for (const field of targets) {
    const db = openField(field, env);
    if (!db) continue;
    try {
      const select = db.prepare(
        'SELECT rowid AS id, title, sourceId, chunkNo, text, refs, bm25(chunks) AS score FROM chunks WHERE chunks MATCH ? ORDER BY bm25(chunks) LIMIT ?',
      );
      const first = allSubject ? select.all(allSubject, perField) as Array<Record<string, unknown>> : [];
      const seen = new Set(first.map((r) => r.id));
      const rest = first.length < perField
        ? (select.all(match, perField) as Array<Record<string, unknown>>).filter((r) => !seen.has(r.id)).slice(0, perField - first.length)
        : [];
      const rows = [...first, ...rest];
      perShard.push(rows.map((r) => ({
        field,
        sourceId: String(r.sourceId ?? ''),
        chunkNo: Number(r.chunkNo ?? 0),
        title: String(r.title ?? ''),
        text: String(r.text ?? ''),
        refs: safeParseRefs(r.refs),
        score: Number(r.score ?? 0),
      })));
    } catch { /* malformed MATCH or a shard mid-rebuild — skip it, never fail the whole query */ }
  }
  return fuseCrossShardHits(perShard, terms, limit);
}

/** The same hits as BOOTSTRAP CorpusDocuments, ready for the corpus-first / findInCorpus pipeline. */
export function queryKnowledgeAsCorpusDocuments(input: KnowledgeQuery): CorpusDocument[] {
  return queryKnowledge(input).map((h) => ({
    // SOURCE-level identity (no chunkNo): corpus coverage counts DISTINCT documents, so two strong chunks
    // of ONE indexed source must not read as two independent documents and clear the "two independent
    // documents" bar on a single source (a separate rule already grants coverage to a single source that
    // lands >=3 strong chunks). Citations key on this too, so the same source yields the same citation.
    sourceId: `corpus:${h.field}:${h.sourceId}`,
    title: h.title || h.sourceId.replace(/_/g, ' '),
    // Most shards were indexed without chunk titles; the sourceId stand-in above names a file, not a
    // subject, so title-anchoring cannot judge these and coverage uses subject terms instead.
    untitled: !h.title,
    text: h.text,
    origin: 'BOOTSTRAP' as const,
    field: h.field,
  }));
}

/** Shared reference excerpts for any engine. These are context, never execution proof.
 * Field selection follows the subject of the request, not the consuming engine.
 * Bound result count and text before it reaches a model context window.
 */
export function referenceLibraryContext(query: string, env: NodeJS.ProcessEnv = process.env): Array<{ title: string; summary: string; sourceKind: string }> {
  return queryKnowledge({ query: query.slice(0, 1000), limit: 6, perField: 2, env }).map(hit => ({
    title: `${hit.title || hit.sourceId} [${hit.field}:${hit.sourceId}#${hit.chunkNo}]`.slice(0, 300),
    summary: hit.text.slice(0, 700),
    sourceKind: `REFERENCE_LIBRARY:${hit.field}`,
  }));
}
