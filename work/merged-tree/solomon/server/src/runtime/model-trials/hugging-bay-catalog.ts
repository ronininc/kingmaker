// MODEL TRIALS — the candidate source: Hugging Bay (huggingbay.xyz), a public open-model catalog with its own
// hosted mirrors of Hugging Face revisions.
//
// Read-only and anonymous. Every call goes through Solomon's governed fetch (Online Mode, SSRF screen, DNS pin,
// redirect re-screen, egress scan). What this module uses, and why:
//   /api/v1/search                         candidates (type, format, serve verdict, scan status, licence, tags)
//   /api/artifacts/{id}/download-plan      the exact hosted files: size, sha256, download URL, and the immutable
//                                          upstream revision they were mirrored from
//   /api/v1/artifacts/{id}/license-lineage the base-model chain with each licence (a quant inherits its base's terms)
//   /api/v1/artifacts/{id}/typosquat       impersonation check against popular repos
// What it deliberately does NOT use: completion attestations (an outbound POST about what this machine pulled),
// "verified download" receipts, the payment endpoint, and the site's agent-instruction files — those are the
// site's text, not the operator's.
//
// Trust: Hugging Bay's own contract says catalog inclusion is not permission to use and READY is not run
// readiness. So a candidate still has to clear Solomon's licence decision, a local sha256 recompute, and — for a
// mirrored upstream revision — an independent witness: the sha256 Hugging Face itself publishes for that exact
// revision and path (a metadata read; no bytes come from Hugging Face). A mirror that serves altered bytes fails.

import { fetchPublicPage, type FetchOutcome } from '../native-web-fetch.js';
import type { LicenceLineageLink } from './model-licence-policy.js';
import type { ModelTrialRole } from './model-licence-policy.js';

export const HUGGING_BAY_ORIGIN = 'https://huggingbay.xyz';
const HF_ORIGIN = 'https://huggingface.co';

export type JsonFetch = (url: string, opts?: { signal?: AbortSignal; maxBytes?: number; reason?: string }) => Promise<{ ok: true; json: unknown } | { ok: false; reason: string; status?: number }>;

/** The governed JSON reader every catalog call uses. */
export const governedJsonFetch: JsonFetch = async (url, opts = {}) => {
  const outcome: FetchOutcome = await fetchPublicPage(url, {
    reason: opts.reason ?? 'model trial catalog read (public, anonymous)',
    signal: opts.signal,
    headers: { accept: 'application/json' },
    policy: { maxBytes: opts.maxBytes ?? 4_000_000, timeoutMs: 30_000 },
  });
  if (!outcome.ok) return { ok: false, reason: `${outcome.code}: ${outcome.reason}`, status: (outcome as { status?: number }).status };
  if (outcome.truncated) return { ok: false, reason: `response over ${(opts.maxBytes ?? 4_000_000).toLocaleString('en-US')} bytes was cut off` };
  try { return { ok: true, json: JSON.parse(outcome.body) as unknown }; } catch { return { ok: false, reason: 'response was not JSON' }; }
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── search ─────────────────────────────────────────────────────────────────────────────────────────────

export interface CatalogRow {
  id: string;
  repo: string;
  type: string;
  task: string;
  format: string;
  license: string;
  serveVerdict: string;
  obtainReady: boolean;
  scanStatus: string;
  tags: string[];
  downloads: number;
  /** The catalog's own base-model field ("01-ai/Yi-Coder-1.5B-Chat"), when it has one. */
  baseModel: string | null;
}

/** GGUF evidence on a catalog row. Hugging Bay has no single `format` field: `formats` is a list and `framework` is
 *  often "unknown"/"transformers" for GGUF repacks (found live 2026-10-07: reading `framework` dropped 190 of 231
 *  GGUF rows as "not GGUF"). The search already asks for format=gguf; the download plan's .gguf-only pick is the gate. */
function rowFormat(r: Record<string, unknown>): string {
  const formats = Array.isArray(r.formats) ? r.formats.map((f) => String(f).toLowerCase()) : [];
  const tags = Array.isArray(r.tags) ? r.tags.map((t) => String(t).toLowerCase()) : [];
  if (formats.includes('gguf') || String(r.framework ?? '').toLowerCase() === 'gguf' || String(r.format ?? '').toLowerCase() === 'gguf' || tags.includes('gguf') || /gguf/i.test(String(r.repo ?? ''))) return 'gguf';
  if (formats.length) return formats[0]!;
  return '';
}

/** One catalog search row → the fields the shortlist reads (null when it is not a model row). */
export function parseCatalogRow(raw: unknown): CatalogRow | null {
  const r = raw as Record<string, unknown>;
  if (!r || typeof r.id !== 'string' || typeof r.repo !== 'string') return null;
  return {
    id: r.id,
    repo: r.repo,
    type: String(r.type ?? ''),
    task: String(r.task ?? ''),
    format: rowFormat(r),
    license: String(r.license ?? ''),
    serveVerdict: String(r.serveVerdict ?? ''),
    obtainReady: r.obtainReady === true,
    scanStatus: String(r.scanStatus ?? ''),
    tags: Array.isArray(r.tags) ? r.tags.map(String) : [],
    // Hugging Bay calls it downloadCount (found live 2026-10-07: reading `downloads` ranked every row at 0).
    downloads: Number(r.downloadCount ?? r.downloads ?? 0) || 0,
    baseModel: typeof r.baseModel === 'string' && r.baseModel.includes('/') ? r.baseModel : null,
  };
}

export interface SearchResult { rows: CatalogRow[]; partial: boolean; failures: string[] }

/** One catalog query, paged, with a short retry when the catalog says it is momentarily unavailable. */
export async function searchCatalog(query: string, opts: { pages?: number; pageSize?: number; fetchJson?: JsonFetch; signal?: AbortSignal; retryDelayMs?: number } = {}): Promise<SearchResult> {
  const fetchJson = opts.fetchJson ?? governedJsonFetch;
  const pageSize = Math.max(1, Math.min(100, opts.pageSize ?? 100));
  const rows: CatalogRow[] = [];
  const failures: string[] = [];
  let partial = false;
  for (let page = 0; page < Math.max(1, opts.pages ?? 2); page += 1) {
    const url = `${HUGGING_BAY_ORIGIN}/api/v1/search?${new URLSearchParams({ q: query, type: 'llm', format: 'gguf', limit: String(pageSize), cursor: String(page * pageSize) })}`;
    let got: Awaited<ReturnType<JsonFetch>> | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      got = await fetchJson(url, { signal: opts.signal, reason: `Hugging Bay catalog search "${query}"` });
      const unavailable = got.ok && (got.json as { error?: string })?.error === 'artifact_catalog_unavailable';
      if (got.ok && !unavailable) break;
      if (attempt < 2) await sleep(opts.retryDelayMs ?? 1_500);
    }
    if (!got || !got.ok) { failures.push(`search "${query}" page ${page + 1}: ${got?.reason ?? 'no response'}`); partial = true; break; }
    const body = got.json as { rows?: unknown[]; partial?: boolean; error?: string; nextCursor?: unknown };
    if (body.error) { failures.push(`search "${query}" page ${page + 1}: catalog said ${body.error}`); partial = true; break; }
    if (body.partial) partial = true;
    const pageRows = (body.rows ?? []).map(parseCatalogRow).filter((r): r is CatalogRow => !!r);
    rows.push(...pageRows);
    if (pageRows.length < pageSize || body.nextCursor === null || body.nextCursor === undefined) break;
  }
  return { rows, partial, failures };
}

// ── shortlist ──────────────────────────────────────────────────────────────────────────────────────────

export const ROLE_QUERIES: Readonly<Record<ModelTrialRole, readonly string[]>> = Object.freeze({
  coder: ['coder', 'code', 'coding'],
  planner: ['instruct', 'function calling', 'agent'],
  classifier: ['instruct'],
  general: ['instruct', 'chat'],
});

/** Parameter count in billions read from tags or the repo name ("1.5b", "Qwen2.5-Coder-3B", "0.6B"). Null when unknown. */
export function parameterBillions(row: Pick<CatalogRow, 'repo' | 'tags'> & { baseModel?: string | null }): number | null {
  const text = `${row.tags.join(' ')} ${row.repo} ${row.baseModel ?? ''}`.toLowerCase();
  // Mixture-of-experts names: "8x7b" / "1x22b" hold N×M parameters (found live: a 1x22b Mixtral read as unknown).
  const moe = [...text.matchAll(/(?:^|[^a-z0-9.])(\d{1,2})x(\d{1,3}(?:\.\d)?)b(?![a-z0-9])/g)].map((m) => Number(m[1]) * Number(m[2]));
  // Families whose size is a word, not a number.
  const named = /phi-?3(?:\.5)?-?medium/.test(text) ? 14 : /phi-?3(?:\.5)?-?small/.test(text) ? 7 : /phi-?3(?:\.5)?-?mini/.test(text) ? 3.8 : null;
  // MoE totals ("30b-a3b") are the real memory cost: take the largest size named.
  const sizes = [...text.matchAll(/(?:^|[^a-z0-9.])(\d{1,3}(?:\.\d{1,2})?)\s?b(?![a-z0-9])/g)].map((m) => Number(m[1]));
  const millions = [...text.matchAll(/(?:^|[^a-z0-9.])(\d{2,4})\s?m(?![a-z0-9])/g)].map((m) => Number(m[1]) / 1000);
  const all = [...sizes, ...millions, ...moe, ...(named !== null ? [named] : [])].filter((n) => Number.isFinite(n) && n > 0 && n < 1000);
  return all.length ? Math.max(...all) : null;
}

/** A family key so repacks of the same base collapse to one trial ("qwen2.5-coder-1.5b"). */
export function familyKey(row: Pick<CatalogRow, 'repo' | 'tags'> & { baseModel?: string | null }): string {
  const base = row.baseModel ?? row.tags.find((t) => /^base_model:(?!quantized:|finetune:|adapter:|merge:)/.test(t))?.slice('base_model:'.length)
    ?? row.tags.find((t) => t.startsWith('base_model:quantized:'))?.slice('base_model:quantized:'.length)
    ?? row.repo;
  const name = (base.split('/').pop() ?? base).toLowerCase();
  return name
    .replace(/[-_.](?:i1[-_.])?gguf$/, '')
    .replace(/[-_.](?:q\d[_a-z0-9]*|iq\d[_a-z0-9]*|f16|bf16|fp16)$/i, '')
    .replace(/[-_.](?:instruct|chat|it)$/i, '')
    .replace(/_/g, '-');
}

/** The same key for an installed Ollama tag ("qwen2.5-coder:1.5b" → "qwen2.5-coder-1.5b"). */
export function ollamaFamilyKey(tag: string): string {
  const [name, size] = tag.toLowerCase().split('/').pop()!.split(':');
  return size && size !== 'latest' ? `${name}-${size.replace(/-instruct.*$/, '')}` : name!;
}

const NOT_A_CHAT_MODEL = /(?:^|[-_/])(?:base|encoder|embed(?:ding)?|text-encoder|tts|voice|asr|canary|whisper|reranker|vl|vision|mmproj)(?:$|[-_/])/i;
const CHAT_TUNED = /instruct|chat|-it(?:$|[-_])|assistant/i;
// Speculative-decoding drafters (DFlash, EAGLE, Medusa, "-draft") only make sense beside their target model.
const NON_TEXT_TASK = /speech|audio|image|video|vision|embedding|feature-extraction|sentence-similarity|classification|text-to-|tts|asr|depth|segmentation|detection|fill-mask|translation-audio/i;
const CODER_NAME = /cod(?:e|er|ing)|program|python|sql|starcoder|codellama|devstral|codestral|codegemma|granite-\d*b?-?code/i;
const DRAFT_MODEL = /dflash|eagle-?\d?(?:$|[-_/])|medusa|(?:^|[-_/])draft(?:$|[-_/])|speculator/i;

export interface ShortlistOptions {
  role: ModelTrialRole;
  /** Largest parameter count to consider on this device (billions). */
  maxParamsB: number;
  /** Families already measured or installed on this device (skipped). */
  excludeFamilies?: Set<string>;
  limit: number;
}

export interface ShortlistEntry { row: CatalogRow; family: string; paramsB: number | null; why: string }
export interface ShortlistResult { picked: ShortlistEntry[]; skipped: Array<{ repo: string; why: string }> }

/** Pure: catalog rows → the few candidates worth a device trial, one per base family, best first. */
export function shortlistCandidates(rows: CatalogRow[], opts: ShortlistOptions): ShortlistResult {
  const skipped: Array<{ repo: string; why: string }> = [];
  const byFamily = new Map<string, ShortlistEntry>();
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id)) continue;
    seen.add(row.id);
    const skip = (why: string) => { skipped.push({ repo: row.repo, why }); };
    if (row.type && row.type !== 'llm') { skip(`not a language model (${row.type})`); continue; }
    if (row.format && row.format !== 'gguf') { skip(`not GGUF (${row.format})`); continue; }
    if (row.serveVerdict !== 'READY' || !row.obtainReady) { skip('Hugging Bay does not host its bytes right now'); continue; }
    if (row.scanStatus === 'flagged') { skip('a served file was flagged by the catalog\'s scan'); continue; }
    // Only a clearly non-text task is refused: the catalog labels many chat GGUFs "general" or leaves the task blank.
    if (NON_TEXT_TASK.test(row.task)) { skip(`not a text-generation model (${row.task})`); continue; }
    if (NOT_A_CHAT_MODEL.test(row.repo)) { skip('a base/encoder/speech/vision model, not an instruction-following one'); continue; }
    if (DRAFT_MODEL.test(row.repo)) { skip('a speculative-decoding draft model, not a standalone one'); continue; }
    const paramsB = parameterBillions(row);
    if (paramsB !== null && paramsB > opts.maxParamsB) { skip(`${paramsB}B is over this device's ${opts.maxParamsB}B ceiling`); continue; }
    // "Small coding models" means models built to code: the catalog's relevance search also returns general
    // chat fine-tunes (found live: dolphin/Phi-3/Mixtral repacks matched "code").
    if (opts.role === 'coder' && !CODER_NAME.test(`${row.repo} ${row.baseModel ?? ''}`)) { skip('not a coding model by name'); continue; }
    const family = familyKey(row);
    if (opts.excludeFamilies?.has(family)) { skip(`same base model as one already on this device (${family})`); continue; }
    const entry: ShortlistEntry = { row, family, paramsB, why: `${paramsB ?? '?'}B ${opts.role} candidate, ${row.license || 'licence unstated'}` };
    const prior = byFamily.get(family);
    if (!prior || score(entry) > score(prior)) {
      if (prior) skipped.push({ repo: prior.row.repo, why: `a better repack of ${family} was found (${row.repo})` });
      byFamily.set(family, entry);
    } else {
      skip(`a better repack of ${family} was already picked (${prior.row.repo})`);
    }
  }
  const picked = [...byFamily.values()].sort((a, b) => score(b) - score(a)).slice(0, opts.limit);
  for (const extra of [...byFamily.values()].filter((e) => !picked.includes(e))) skipped.push({ repo: extra.row.repo, why: 'past the per-run trial limit' });
  return { picked, skipped };

  function score(e: ShortlistEntry): number {
    let s = 0;
    if (CHAT_TUNED.test(e.row.repo)) s += 4;
    if (opts.role === 'coder' && /coder|code/i.test(e.row.repo)) s += 4;
    if (e.paramsB !== null) s += 1; else s -= 3; // an unknown size is usually a big model with no number in its name
    if (/^(?:qwen|deepseek-ai|01-ai|bigcode|ibm-granite|google|meta-llama|microsoft|mistralai|thudm|zai-org|moonshotai)\//i.test(e.row.repo)) s += 2; // the original publisher
    if (/^(?:bartowski|lmstudio-community|unsloth|ggml-org)\//i.test(e.row.repo)) s += 1; // well-known quantizers
    if (/abliterat|uncensored|heretic|nsfw|horror|rp(?:$|[-_])/i.test(e.row.repo)) s -= 3; // fine-tunes for other jobs
    s += Math.log10(1 + e.row.downloads) * 0.5; // popularity breaks ties, never outweighs being instruction-tuned
    return s;
  }
}

// ── download plan ──────────────────────────────────────────────────────────────────────────────────────

export interface PlanFile { path: string; sizeBytes: number; sha256: string; format: string; risk: string; downloadUrl: string; licenseState: string }
export interface DownloadPlan { artifactId: string; repo: string; upstreamProvider: string | null; upstreamRepo: string | null; revision: string | null; files: PlanFile[] }

export async function fetchDownloadPlan(artifactId: string, opts: { fetchJson?: JsonFetch; signal?: AbortSignal } = {}): Promise<{ ok: true; plan: DownloadPlan } | { ok: false; reason: string }> {
  const fetchJson = opts.fetchJson ?? governedJsonFetch;
  const got = await fetchJson(`${HUGGING_BAY_ORIGIN}/api/artifacts/${encodeURIComponent(artifactId)}/download-plan`, { signal: opts.signal, reason: 'Hugging Bay download plan (file list + sha256)' });
  if (!got.ok) return { ok: false, reason: got.reason };
  const p = got.json as Record<string, unknown>;
  if (p.obtainReady !== true) return { ok: false, reason: `Hugging Bay says the bytes are not obtainable now (${String(p.reason ?? p.serveVerdict ?? 'no reason given')})` };
  const source = ((p.representation as Record<string, unknown> | undefined)?.source ?? {}) as Record<string, unknown>;
  const files: PlanFile[] = (Array.isArray(p.files) ? p.files : []).map((f) => f as Record<string, unknown>).map((f) => ({
    path: String(f.path ?? ''),
    sizeBytes: Number(f.sizeBytes ?? 0) || 0,
    sha256: String(f.sha256 ?? '').toLowerCase(),
    format: String(f.format ?? ''),
    risk: String(f.risk ?? ''),
    downloadUrl: String(f.downloadUrl ?? ''),
    licenseState: String(f.licenseState ?? ''),
  })).filter((f) => f.path && /^[0-9a-f]{64}$/.test(f.sha256) && f.downloadUrl.startsWith(`${HUGGING_BAY_ORIGIN}/`));
  const artifact = (p.artifact ?? {}) as Record<string, unknown>;
  return {
    ok: true,
    plan: {
      artifactId,
      repo: String(artifact.repo ?? ''),
      upstreamProvider: typeof source.provider === 'string' ? source.provider : null,
      upstreamRepo: typeof source.identity === 'string' ? source.identity : null,
      revision: typeof source.revision === 'string' && /^[0-9a-f]{40}$/.test(source.revision) ? source.revision : null,
      files,
    },
  };
}

// Quant preference for an 8 GB-class device: the best quality per byte that still loads fast.
const QUANT_ORDER = ['q4_k_m', 'q4_k_s', 'iq4_xs', 'q4_0', 'q5_k_m', 'q5_k_s', 'iq4_nl', 'q3_k_l', 'q6_k', 'q3_k_m', 'q8_0'];
const PICKLE_FAMILY = /\.(?:pt|pth|bin|ckpt|pkl|pickle|joblib)$/i;

export type WeightPick =
  | { ok: true; file: PlanFile; quant: string }
  | { ok: false; reason: string; pickleOnly?: boolean };

/** Pure: the one single-file GGUF weight to trial, within the device's byte ceiling. Never a pickle-family file. */
export function pickWeightFile(files: PlanFile[], opts: { maxBytes: number }): WeightPick {
  const ggufs = files.filter((f) => /\.gguf$/i.test(f.path) && !/mmproj|-of-\d{5}\.gguf$|\d{5}-of-\d{5}/i.test(f.path));
  if (!ggufs.length) {
    const pickles = files.filter((f) => PICKLE_FAMILY.test(f.path));
    if (pickles.length) return { ok: false, pickleOnly: true, reason: 'only pickle-family weights are hosted (.bin/.pt/…), which can run code when loaded; they are never downloaded or loaded here' };
    return { ok: false, reason: 'no single-file GGUF weight is hosted' };
  }
  const fitting = ggufs.filter((f) => f.sizeBytes > 0 && f.sizeBytes <= opts.maxBytes);
  if (!fitting.length) {
    const smallest = Math.min(...ggufs.map((f) => f.sizeBytes || Number.POSITIVE_INFINITY));
    return { ok: false, reason: `the smallest hosted GGUF is ${(smallest / 1e9).toFixed(2)} GB, over this device's ${(opts.maxBytes / 1e9).toFixed(2)} GB model ceiling` };
  }
  const quantOf = (f: PlanFile) => (/[._-]((?:i?q\d[_a-z0-9]*?)|f16|bf16)\.gguf$/i.exec(f.path)?.[1] ?? '').toLowerCase();
  const rank = (f: PlanFile) => { const i = QUANT_ORDER.indexOf(quantOf(f)); return i < 0 ? QUANT_ORDER.length : i; };
  const best = fitting.slice().sort((a, b) => rank(a) - rank(b) || a.sizeBytes - b.sizeBytes)[0]!;
  return { ok: true, file: best, quant: quantOf(best) || 'gguf' };
}

// ── licence lineage, impersonation ─────────────────────────────────────────────────────────────────────

export interface LineageFacts { declared: string | null; lineage: LicenceLineageLink[]; launderingSuspected: boolean }

export async function fetchLicenceLineage(artifactId: string, opts: { fetchJson?: JsonFetch; signal?: AbortSignal } = {}): Promise<{ ok: true; facts: LineageFacts } | { ok: false; reason: string }> {
  const fetchJson = opts.fetchJson ?? governedJsonFetch;
  const got = await fetchJson(`${HUGGING_BAY_ORIGIN}/api/v1/artifacts/${encodeURIComponent(artifactId)}/license-lineage`, { signal: opts.signal, reason: 'Hugging Bay licence lineage' });
  if (!got.ok) return { ok: false, reason: got.reason };
  const l = got.json as Record<string, unknown>;
  const chain = (Array.isArray(l.chain) ? l.chain : []).map((c) => c as Record<string, unknown>)
    .map((c) => ({ repo: String(c.repo ?? ''), licence: c.license === null || c.license === undefined ? null : String(c.license) }))
    .filter((c) => c.repo);
  return { ok: true, facts: { declared: typeof l.declaredLicense === 'string' ? l.declaredLicense : null, lineage: chain, launderingSuspected: l.launderingSuspected === true } };
}

export async function fetchTyposquatVerdict(artifactId: string, opts: { fetchJson?: JsonFetch; signal?: AbortSignal } = {}): Promise<{ verdict: 'clear' | 'lookalike-naming' | 'suspected-impersonation' | 'unknown'; detail: string }> {
  const fetchJson = opts.fetchJson ?? governedJsonFetch;
  const got = await fetchJson(`${HUGGING_BAY_ORIGIN}/api/v1/artifacts/${encodeURIComponent(artifactId)}/typosquat`, { signal: opts.signal, reason: 'Hugging Bay impersonation check' });
  if (!got.ok) return { verdict: 'unknown', detail: got.reason };
  const t = got.json as { verdict?: string; findings?: unknown[] };
  const verdict = t.verdict === 'clear' || t.verdict === 'lookalike-naming' || t.verdict === 'suspected-impersonation' ? t.verdict : 'unknown';
  return { verdict, detail: JSON.stringify(t.findings ?? []).slice(0, 300) };
}

// ── upstream witness ───────────────────────────────────────────────────────────────────────────────────

/**
 * The sha256 Hugging Face publishes for one file at one immutable revision (its LFS object id), or null when it
 * cannot be read. A metadata read only — the bytes never come from here.
 */
export async function upstreamWitnessSha256(repo: string, revision: string, path: string, opts: { fetchJson?: JsonFetch; signal?: AbortSignal } = {}): Promise<{ sha256: string | null; detail: string }> {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo) || !/^[0-9a-f]{40}$/.test(revision)) return { sha256: null, detail: 'no immutable upstream revision to check against' };
  const fetchJson = opts.fetchJson ?? governedJsonFetch;
  const dir = path.includes('/') ? `/${path.split('/').slice(0, -1).map(encodeURIComponent).join('/')}` : '';
  const got = await fetchJson(`${HF_ORIGIN}/api/models/${repo}/tree/${revision}${dir}`, { signal: opts.signal, reason: 'upstream hash witness (Hugging Face metadata, no download)' });
  if (!got.ok) return { sha256: null, detail: `upstream unreadable: ${got.reason}` };
  const entry = (Array.isArray(got.json) ? got.json : []).map((e) => e as Record<string, unknown>).find((e) => e.path === path);
  const oid = (entry?.lfs as Record<string, unknown> | undefined)?.oid;
  return typeof oid === 'string' && /^[0-9a-f]{64}$/.test(oid) ? { sha256: oid, detail: `${repo}@${revision.slice(0, 12)}` } : { sha256: null, detail: 'the upstream revision lists no hash for this file' };
}
