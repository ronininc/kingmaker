// CODE ASSET LIBRARY — the construction-first spine for CodeGen, mirroring the render-asset library.
// The 8GB floor test proved a licence-clean local coder cannot reliably AUTHOR whole validated programs
// here: fast models fail validation, accurate ones are too slow or non-commercial. So the model stops
// being the author and becomes the CONDUCTOR — it SELECTS vetted parts from this catalog and writes only
// the small glue. "The library is the work": each part is pre-vetted (sandbox-clean, its tests pass, a
// permissive licence), so composing it sidesteps the exact failures the floor exposed.
//
// This is the code twin of render-asset-store.ts: a MemPalace/SQLite catalog, seeded with base parts,
// queryable by the CAPABILITY a build needs (the twin of querying a mesh by category). LICENCE-GATED on
// write — only permissively-licensed parts enter, so anything Solomon composes ships clean.

import type { DatabaseSync } from 'node:sqlite';
import { getGovernanceStorage } from '../storage/db.js';

/** What kind of code part this is — from a whole project skeleton down to a single reusable function. */
export type CodeAssetCategory =
  | 'scaffold'    // a whole project skeleton (files, package.json, test harness)
  | 'util'        // one reusable, tested function (read a file, count words, parse args)
  | 'adapter'     // a governed wrapper around an external capability
  | 'component'   // a UI piece (a React/DOM component)
  | 'pattern';    // a code idiom/structure to instantiate

export const CODE_ASSET_CATEGORIES: readonly CodeAssetCategory[] = ['scaffold', 'util', 'adapter', 'component', 'pattern'];

export type CodeAssetProvenance = 'authored' | 'acquired' | 'procedural-seed';

/** Only permissive licences may enter the library — Solomon's output must ship without a lock. Mirrors
 *  the render acquisition gate and the coder-model denylist (qwen2.5-coder:3b is non-commercial → out). */
export const PERMISSIVE_LICENSE = /^(CC0-1\.0|CC0|Unlicense|MIT|Apache-2\.0|BSD-2-Clause|BSD-3-Clause|ISC|authored-by-solomon)$/i;

/** A RECORDED PASSING CHECK — the construction-first guarantee that a part actually works before it can be
 *  composed. The 8GB floor proved the weak local model cannot AUTHOR validated code; so the library only
 *  admits parts whose correctness was already established by a check that PASSED, and it keeps a pointer to
 *  that evidence. This is the code twin of "a render asset enters only with a passing render". */
export interface CodeAssetProof {
  /** What was run to validate the part — a test command, a proof id, a sandbox verdict
   *  (e.g. 'node:test', 'tests/word-frequency-cli/run.ts', 'twin-execution-sandbox'). */
  check: string;
  /** Whether that check PASSED. Ingestion refuses anything that is not strictly true. */
  passed: boolean;
  /** A pointer to where the passing evidence lives — a proof path, a run id, a sandbox report. */
  ref?: string;
  /** How many assertions/cases the check covered, when known (0 when unknown). */
  cases?: number;
  checkedAt: number;
}

export interface CodeAsset {
  id: string;
  category: CodeAssetCategory;
  name: string;
  /** Runtime/language the part targets: 'node', 'node-cli', 'react', 'ts', … */
  runtime: string;
  /** Machine-matchable capability key the part provides — the seam a build queries by
   *  (e.g. 'read-text-file', 'count-word-frequency', 'parse-cli-args'). */
  capability: string;
  /** The exported symbol/signature the glue calls, e.g. 'countWordFrequency(text: string): Map<string,number>'. */
  provides: string;
  /** Path to the vetted source file, or null when the body is inline. */
  sourcePath: string | null;
  /** Inline source for a small part (kept out of the row when a sourcePath is used). */
  body: string | null;
  /** The glue-fillable parameters — the "footprint" the model wires: names + a one-line purpose each. */
  params: Array<{ name: string; purpose: string }>;
  provenance: CodeAssetProvenance;
  license: string;
  /** The recorded passing check, when the part entered through the ingestion gate. Parts registered via the
   *  low-level primitive without a proof carry null (the seam still gates on licence + shape). */
  proof: CodeAssetProof | null;
  tags: string[];
  meta: Record<string, unknown>;
  createdAt: number;
}

function ensure(db: DatabaseSync): void {
  db.prepare(`CREATE TABLE IF NOT EXISTS code_asset (
    id TEXT PRIMARY KEY,
    category TEXT NOT NULL,
    name TEXT NOT NULL,
    runtime TEXT NOT NULL,
    capability TEXT NOT NULL,
    provides TEXT NOT NULL,
    source_path TEXT,
    body TEXT,
    params_json TEXT NOT NULL,
    provenance TEXT NOT NULL,
    license TEXT NOT NULL,
    proof_json TEXT,
    tags_json TEXT NOT NULL,
    meta_json TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`).run();
  // Idempotent migration for a library created before the passing-proof column existed (mirrors the
  // PRAGMA table_info + ALTER pattern in distributed-worker-runtime / learned-search-store).
  const cols = db.prepare(`PRAGMA table_info(code_asset)`).all() as Array<{ name?: string }>;
  if (!cols.some((c) => c.name === 'proof_json')) db.exec(`ALTER TABLE code_asset ADD COLUMN proof_json TEXT`);
  db.prepare(`CREATE INDEX IF NOT EXISTS code_asset_capability ON code_asset (capability)`).run();
  db.prepare(`CREATE INDEX IF NOT EXISTS code_asset_category ON code_asset (category)`).run();
}

function rowToAsset(row: Record<string, unknown>): CodeAsset {
  let params: CodeAsset['params'] = [];
  let tags: string[] = [];
  let meta: Record<string, unknown> = {};
  let proof: CodeAssetProof | null = null;
  try { const p = JSON.parse(String(row.params_json ?? '[]')); if (Array.isArray(p)) params = p; } catch { /* ignore */ }
  try { const t = JSON.parse(String(row.tags_json ?? '[]')); if (Array.isArray(t)) tags = t.map(String); } catch { /* ignore */ }
  try { const m = JSON.parse(String(row.meta_json ?? '{}')); if (m && typeof m === 'object') meta = m as Record<string, unknown>; } catch { /* ignore */ }
  if (row.proof_json != null) { try { const pr = JSON.parse(String(row.proof_json)); if (pr && typeof pr === 'object' && typeof pr.passed === 'boolean') proof = pr as CodeAssetProof; } catch { /* ignore */ } }
  return {
    id: String(row.id), category: String(row.category) as CodeAssetCategory, name: String(row.name),
    runtime: String(row.runtime), capability: String(row.capability), provides: String(row.provides),
    sourcePath: row.source_path == null ? null : String(row.source_path),
    body: row.body == null ? null : String(row.body),
    params, provenance: String(row.provenance) as CodeAssetProvenance, license: String(row.license),
    proof, tags, meta, createdAt: Number(row.created_at),
  };
}

export interface RegisterCodeAssetInput {
  id: string;
  category: CodeAssetCategory;
  name: string;
  runtime: string;
  capability: string;
  provides: string;
  sourcePath?: string | null;
  body?: string | null;
  params?: Array<{ name: string; purpose: string }>;
  provenance: CodeAssetProvenance;
  license: string;
  /** A recorded passing check to persist alongside the part. Optional at the low-level primitive; REQUIRED
   *  by the ingestion gate (ingestCodeAsset), which is how the acquisition lane admits parts. */
  proof?: CodeAssetProof | null;
  tags?: string[];
  meta?: Record<string, unknown>;
  createdAt?: number;
}

/** Register (or replace) a code part. LICENCE-GATED + shape-gated: a non-permissive licence, an unknown
 *  category, or a part with neither a sourcePath nor a body is refused (stored:false) — nothing that
 *  couldn't legally ship, or that carries no actual code, enters the library. Fail-open on storage error. */
export function registerCodeAsset(input: RegisterCodeAssetInput): { stored: boolean; reason?: string } {
  if (!input.id || !CODE_ASSET_CATEGORIES.includes(input.category)) return { stored: false, reason: 'missing id or unknown category' };
  if (!PERMISSIVE_LICENSE.test(String(input.license ?? '').trim())) return { stored: false, reason: `non-permissive licence: "${input.license}"` };
  if (!input.sourcePath && !input.body) return { stored: false, reason: 'a part must carry a sourcePath or an inline body' };
  try {
    return getGovernanceStorage().transaction('codeAsset.register', (db) => {
      ensure(db);
      db.prepare(
        `INSERT OR REPLACE INTO code_asset (id, category, name, runtime, capability, provides, source_path, body, params_json, provenance, license, proof_json, tags_json, meta_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        input.id, input.category, input.name, input.runtime, input.capability, input.provides,
        input.sourcePath ?? null, input.body ?? null, JSON.stringify(input.params ?? []),
        input.provenance, input.license, input.proof ? JSON.stringify(input.proof) : null,
        JSON.stringify(input.tags ?? []), JSON.stringify(input.meta ?? {}),
        input.createdAt ?? Date.now(),
      );
      return { stored: true };
    });
  } catch {
    return { stored: false, reason: 'storage error' };
  }
}

export function getCodeAsset(id: string): CodeAsset | null {
  if (!id) return null;
  try {
    return getGovernanceStorage().transaction('codeAsset.get', (db): CodeAsset | null => {
      ensure(db);
      const row = db.prepare(`SELECT * FROM code_asset WHERE id = ?`).get(id) as Record<string, unknown> | undefined;
      return row ? rowToAsset(row) : null;
    });
  } catch {
    return null;
  }
}

/** Find parts to compose — by the CAPABILITY a build needs (primary), and/or category, runtime, tag.
 *  This is the seam the construction lane uses to pull a vetted part ("give me read-text-file") instead
 *  of asking the weak model to author one. Capability match is exact; tag/runtime narrow further. */
export function findCodeAssets(query: { capability?: string; category?: CodeAssetCategory; runtime?: string; tag?: string; limit?: number } = {}): CodeAsset[] {
  const limit = Number.isInteger(query.limit) && (query.limit as number) > 0 ? Math.min(query.limit as number, 500) : 200;
  try {
    return getGovernanceStorage().transaction('codeAsset.find', (db): CodeAsset[] => {
      ensure(db);
      const where: string[] = []; const args: Array<string | number> = [];
      if (query.capability) { where.push('capability = ?'); args.push(query.capability); }
      if (query.category) { where.push('category = ?'); args.push(query.category); }
      if (query.runtime) { where.push('runtime = ?'); args.push(query.runtime); }
      const sql = `SELECT * FROM code_asset ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY name LIMIT ?`;
      const rows = db.prepare(sql).all(...args, limit) as Array<Record<string, unknown>>;
      const assets = rows.map(rowToAsset);
      const tag = query.tag?.trim().toLowerCase();
      return tag ? assets.filter((a) => a.tags.some((t) => t.toLowerCase() === tag)) : assets;
    });
  } catch {
    return [];
  }
}

// ── INGESTION GATE ──────────────────────────────────────────────────────────────────────────────────
// registerCodeAsset is the low-level primitive (licence + shape gated). The LIBRARY'S doctrine is stricter:
// on 8GB no clean local model authors validated code, so the acquisition/authoring lane may admit a part
// ONLY with (a) a recorded permissive licence AND (b) a passing check — the construction-first guarantee
// that what gets composed already works. ingestCodeAsset is that gate: it either RUNS an inline validation
// (recording the verdict as the proof) or accepts a pre-recorded passing proof, refuses anything without
// both, and only then persists. This is where "the library is the work" is enforced on write.

export interface IngestCodeAssetInput extends RegisterCodeAssetInput {
  /** A pre-recorded passing check. Supply this OR `validate`; the part is refused if neither yields a pass. */
  proof?: CodeAssetProof | null;
  /** A validation to RUN at ingest time — its verdict becomes the recorded proof. May be sync or async
   *  (e.g. compile/typecheck the body, run its node:test, or a sandbox verdict). A false/throwing result
   *  REFUSES the part: nothing unproven can enter the library. */
  validate?: () => Promise<{ passed: boolean; check?: string; ref?: string; cases?: number }> | { passed: boolean; check?: string; ref?: string; cases?: number };
}

export interface IngestCodeAssetResult { stored: boolean; reason?: string; proof?: CodeAssetProof }

/** Admit a part into the library THROUGH the doctrine gate: a recorded permissive licence AND a passing
 *  check are BOTH required. Refuses (stored:false, with a reason) when the licence is missing/non-permissive,
 *  when neither a passing `validate` nor a pre-recorded passing `proof` is supplied, or when validation
 *  fails/throws. On success the passing proof is persisted with the part so the compose lane can prefer
 *  proven parts. Use this — not registerCodeAsset — for anything acquired or freshly authored. */
export async function ingestCodeAsset(input: IngestCodeAssetInput): Promise<IngestCodeAssetResult> {
  const license = String(input.license ?? '').trim();
  if (!license) return { stored: false, reason: 'no recorded licence — a part must enter with its licence' };
  if (!PERMISSIVE_LICENSE.test(license)) return { stored: false, reason: `non-permissive licence: "${input.license}"` };

  let proof: CodeAssetProof | null = null;
  if (typeof input.validate === 'function') {
    let verdict: { passed: boolean; check?: string; ref?: string; cases?: number };
    try { verdict = await input.validate(); } catch (err) {
      return { stored: false, reason: `validation check threw: ${err instanceof Error ? err.message : String(err)}` };
    }
    if (!verdict || verdict.passed !== true) return { stored: false, reason: 'validation check did not pass — unproven parts are refused' };
    proof = { check: verdict.check ?? 'inline-validate', passed: true, ref: verdict.ref, cases: verdict.cases, checkedAt: Date.now() };
  } else if (input.proof && input.proof.passed === true && String(input.proof.check ?? '').trim()) {
    proof = { check: String(input.proof.check).trim(), passed: true, ref: input.proof.ref, cases: input.proof.cases, checkedAt: input.proof.checkedAt || Date.now() };
  } else {
    return { stored: false, reason: 'no passing check recorded — supply validate() or a passing proof' };
  }

  const stored = registerCodeAsset({ ...input, proof });
  return stored.stored ? { stored: true, proof } : { stored: false, reason: stored.reason };
}

// ── RETRIEVAL BY GOAL ───────────────────────────────────────────────────────────────────────────────
// The compose seam. findCodeAssets matches an EXACT capability key; the build lane rarely has that key — it
// has a GOAL in words ("count the most common words in a text file"). findCodeAssetsByGoal ranks the vetted
// parts by token overlap against each part's capability, tags, name and signature, so the model can pull the
// parts a goal decomposes into instead of authoring them. requireProof restricts the pool to parts that
// carry a recorded passing check — the strongest construction-first guarantee.

const GOAL_STOPWORDS = new Set(['a', 'an', 'the', 'to', 'of', 'in', 'on', 'for', 'and', 'or', 'with', 'from', 'into', 'that', 'this', 'it', 'as', 'by', 'at', 'is', 'be', 'my', 'me', 'i', 'we', 'you', 'build', 'make', 'create', 'write', 'get', 'want', 'need', 'please', 'code', 'program', 'app', 'function']);

/** Light plural stem so "words"↔"word" and "files"↔"file" match. Applied to BOTH sides identically, so
 *  even imperfect stems (e.g. "process"→"proces") stay consistent. Keeps -ss words and short tokens intact. */
function stem(token: string): string {
  return token.length > 3 && token.endsWith('s') && !token.endsWith('ss') ? token.slice(0, -1) : token;
}

/** Split a phrase into meaningful lowercase tokens: break on non-alphanumerics AND camelCase, drop stopwords
 *  and 1-char noise, then plural-stem. Applied to both the goal and each part's searchable text so
 *  "countWordFrequency", "count-word-frequency" and "count the words" all reduce to the same tokens. */
function tokenizeGoal(text: string): string[] {
  return String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 1 && !GOAL_STOPWORDS.has(t))
    .map(stem);
}

export interface GoalMatch extends CodeAsset { score: number }

export function findCodeAssetsByGoal(
  goal: string,
  opts: { category?: CodeAssetCategory; runtime?: string; limit?: number; requireProof?: boolean } = {},
): GoalMatch[] {
  const goalTokens = tokenizeGoal(goal);
  if (goalTokens.length === 0) return [];
  const goalSet = new Set(goalTokens);
  const limit = Number.isInteger(opts.limit) && (opts.limit as number) > 0 ? Math.min(opts.limit as number, 100) : 20;

  const pool = findCodeAssets({ category: opts.category, runtime: opts.runtime, limit: 500 });
  const scored: GoalMatch[] = [];
  for (const asset of pool) {
    if (opts.requireProof && !(asset.proof && asset.proof.passed)) continue;
    // Capability + tags are the deliberate, machine-matchable seams → weighted highest; name and the exported
    // signature are softer signals. Score = sum of goal-token hits across those fields, each field weighted.
    const capTokens = tokenizeGoal(asset.capability);
    const tagTokens = asset.tags.flatMap(tokenizeGoal);
    const nameTokens = tokenizeGoal(asset.name);
    const provTokens = tokenizeGoal(asset.provides);
    let score = 0;
    for (const t of new Set(capTokens)) if (goalSet.has(t)) score += 5;
    for (const t of new Set(tagTokens)) if (goalSet.has(t)) score += 3;
    for (const t of new Set(nameTokens)) if (goalSet.has(t)) score += 2;
    for (const t of new Set(provTokens)) if (goalSet.has(t)) score += 1;
    if (score > 0) scored.push({ ...asset, score });
  }
  scored.sort((a, b) => (b.score - a.score) || a.name.localeCompare(b.name));
  return scored.slice(0, limit);
}

export function listCodeCapabilities(): Array<{ capability: string; category: CodeAssetCategory; count: number }> {
  try {
    return getGovernanceStorage().transaction('codeAsset.capabilities', (db) => {
      ensure(db);
      const rows = db.prepare(`SELECT capability, category, COUNT(*) AS n FROM code_asset GROUP BY capability, category ORDER BY capability`).all() as Array<{ capability?: string; category?: string; n?: number }>;
      return rows.map((r) => ({ capability: String(r.capability), category: String(r.category) as CodeAssetCategory, count: Number(r.n) }));
    });
  } catch {
    return [];
  }
}
