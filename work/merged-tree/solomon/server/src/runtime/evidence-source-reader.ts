// EVIDENCE SOURCE READER — a cited source as something the operator can open, see and hear.
//
// Operator (2026-10-06): "I'm still not getting live sources as actual clickable evidence" — "why do I have
// evidence with no clickable thumbnail to load the full article for Solomon to read it to me front and center".
// Until now a source tile carried a host, a 240-character excerpt and, when a background Chrome capture
// happened to land, a screenshot. Nothing could open the article. This module is the server half:
//
//   1. READ CACHE. When grounding READS a page and keeps it as a source (grounded-answer.ts), the page's
//      own story is extracted once (extractArticle: title, site, byline, date, lead image, paragraphs) and
//      held in a small bounded LRU. Opening that source later costs no second fetch.
//   2. CITED-SOURCE REGISTRY. Every source a turn put in front of the operator is registered under the
//      turn's tenant. The reader route serves ONLY sources in this registry for the caller's own tenant —
//      it is not a general-purpose fetch proxy. After a restart the durable turn log
//      (conversation_turns.sourceProofIdsJson / internet_source_records) answers the same question.
//   3. THUMBNAILS. A read page's LEAD image (og:image / twitter:image / first sizeable <img>) is fetched
//      through the governed egress lane (fetchPublicBytes: DNS-pinned, redirect-checked, Online-Mode
//      gated), capped in size, accepted only as a real raster (JPEG/PNG/GIF/WebP by magic bytes — never
//      SVG/HTML), written into the evidence-screenshot store and served from /evidence-screenshots/. The
//      client never hotlinks a remote image. Thumbnails come only from pages grounding already read
//      (proportional research: no extra page fetches for decoration), sequentially, off the turn's path.
//   4. ARTICLE READ. GET /api/evidence/article serves the full extracted article for a cited source: from
//      the read cache, else one governed read (fetchPublicPage) now, because the operator asked.
//
// Fetched text is DATA. It is shown and read aloud to the operator; it never reaches a model from here.
// Instruction-shaped passages are detected and reported alongside, never obeyed.

import { createHash } from 'node:crypto';
import { existsSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { logger } from '../utils/logging.js';
import { getEvidenceScreenshotsDir } from '../utils/runtime-paths.js';
import { getGovernanceStorage } from '../storage/db.js';
import { extractArticle, extractLeadImageUrl, detectInjectionAttempts } from './web-page-extract.js';
import { cacheArticle, getReadArticle, leadImageFor, pageKey, remember, clearReadCache, type ReadArticle } from './evidence-read-cache.js';
import { fetchPublicBytes, fetchPublicPage, type FetchOutcome } from './native-web-fetch.js';
import { classifyEvidenceScreenshotUrlSafety, publicScreenshotUrl, readPngDimensions } from './evidence-screenshot-capture.js';
import { isCapturablePage, queueSourceCaptures, type CaptureSourceRef } from './background-source-capture.js';
import { publishTurnEvent } from './turn-feed.js';

// ── Shared identity ─────────────────────────────────────────────────────────────────────────────

/** The proof handle a grounded web source carries (governed-conversation-service answer lane). One
 *  definition, so the durable fallback below recognises exactly the ids the turn log stores. */
export function webProofIdFor(url: string): string {
  return `web:${createHash('sha256').update(String(url ?? '')).digest('hex').slice(0, 24)}`;
}

function httpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^https?:\/\//i.test(s)) return null;
  try { return new URL(s).toString(); } catch { return null; }
}

function hostOf(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./i, ''); } catch { return ''; }
}

// ── 1. Read cache: evidence-read-cache.ts (kept light — grounded-answer imports it on every read). ──

// ── 2. Cited-source registry (the reader's authorization) ──────────────────────────────────────────

export interface CitedSource {
  tenantId: string;
  url?: string;
  proofId?: string;
  label: string;
  excerpt?: string;
  provenance?: string;
  conversationId?: string;
  citedAt: number;
  thumbnailUrl?: string;
}

export interface CitedSourceRef {
  url?: string;
  proofId?: string;
  label?: string;
  previewUrl?: string;
  relevantPassage?: string;
  excerpt?: string;
  provenance?: string;
}

const CITED_MAX_PER_TENANT = 400;
const cited = new Map<string, Map<string, CitedSource>>();
const citeKeyFor = (ref: { url?: string; proofId?: string }): string | null => {
  const url = httpUrl(ref.url);
  if (url) return `u:${pageKey(url)}`;
  return ref.proofId ? `p:${ref.proofId}` : null;
};

/** Register what a turn showed the operator, under the turn's own (request-bound) tenant. */
export function registerCitedSources(tenantId: string, conversationId: string | undefined, sources: CitedSourceRef[]): number {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) return 0;
  let book = cited.get(tenant);
  if (!book) { book = new Map(); cited.set(tenant, book); }
  let n = 0;
  for (const s of (sources ?? []).slice(0, 64)) {
    if (!s) continue;
    const key = citeKeyFor(s);
    if (!key) continue;
    const url = httpUrl(s.url) ?? undefined;
    const prior = book.get(key);
    const entry: CitedSource = {
      tenantId: tenant,
      url,
      proofId: s.proofId || prior?.proofId,
      label: String(s.label || prior?.label || (url ? hostOf(url) : 'source')).slice(0, 300),
      excerpt: String(s.excerpt ?? s.relevantPassage ?? prior?.excerpt ?? '').slice(0, 1_500) || undefined,
      provenance: s.provenance || prior?.provenance,
      conversationId: conversationId || prior?.conversationId,
      citedAt: Date.now(),
      thumbnailUrl: prior?.thumbnailUrl,
    };
    remember(book, key, entry, CITED_MAX_PER_TENANT);
    // A proof handle also finds the entry (the client may only hold the proofId).
    if (entry.proofId && key.startsWith('u:')) remember(book, `p:${entry.proofId}`, entry, CITED_MAX_PER_TENANT);
    n += 1;
  }
  return n;
}

export interface DurableCitationLookup {
  /** TRUE when the tenant's own turn log records this proof handle as a source of one of its turns. */
  turnCitedProof(tenantId: string, proofId: string): boolean;
  /** The page a tenant's own internet-source record read, by its proof id. */
  internetSourceUrl(tenantId: string, proofId: string): string | null;
}

export const sqliteCitationLookup: DurableCitationLookup = {
  turnCitedProof(tenantId, proofId) {
    try {
      return getGovernanceStorage().read('evidenceReader.turnCitedProof', (db) => {
        const row = db.prepare('SELECT 1 AS hit FROM conversation_turns WHERE tenantId = ? AND instr(sourceProofIdsJson, ?) > 0 LIMIT 1')
          .get(tenantId, JSON.stringify(proofId)) as { hit?: number } | undefined;
        return row?.hit === 1;
      });
    } catch { return false; }
  },
  internetSourceUrl(tenantId, proofId) {
    try {
      return getGovernanceStorage().read('evidenceReader.internetSourceUrl', (db) => {
        const row = db.prepare('SELECT url FROM internet_source_records WHERE tenantId = ? AND id = ? LIMIT 1').get(tenantId, proofId) as { url?: string } | undefined;
        return typeof row?.url === 'string' ? row.url : null;
      });
    } catch { return null; }
  },
};

/**
 * Was this source cited to THIS tenant? In-memory first (this session's turns); after a restart, the
 * durable turn log — a `web:` proof must hash from the very URL asked for, so a client cannot pair a
 * cited proof id with an arbitrary URL. Anything else: not cited, not served.
 */
export function findCitedSource(tenantId: string, ref: { url?: string; proofId?: string }, durable: DurableCitationLookup = sqliteCitationLookup): CitedSource | null {
  const tenant = String(tenantId ?? '').trim();
  if (!tenant) return null;
  const book = cited.get(tenant);
  const url = httpUrl(ref.url);
  const proofId = typeof ref.proofId === 'string' ? ref.proofId.trim().slice(0, 200) : '';
  const byUrl = url ? book?.get(`u:${pageKey(url)}`) : undefined;
  if (byUrl) return byUrl;
  const byProof = proofId ? book?.get(`p:${proofId}`) : undefined;
  // A proof match must agree with the URL asked for, when one was given.
  if (byProof && (!url || !byProof.url || pageKey(byProof.url) === pageKey(url))) return byProof;
  if (!proofId) return null;
  // The turn log hashed the URL exactly as the answer carried it; accept the raw or the normalised form.
  const hashesTo = (candidate: string) => webProofIdFor(candidate) === proofId;
  if (proofId.startsWith('web:') && url && (hashesTo(String(ref.url).trim()) || hashesTo(url)) && durable.turnCitedProof(tenant, proofId)) {
    return { tenantId: tenant, url, proofId, label: hostOf(url), citedAt: 0 };
  }
  if (proofId.startsWith('sol_src_')) {
    const recorded = httpUrl(durable.internetSourceUrl(tenant, proofId));
    if (recorded && (!url || pageKey(recorded) === pageKey(url))) return { tenantId: tenant, url: recorded, proofId, label: hostOf(recorded), citedAt: 0 };
  }
  return null;
}

function noteThumbnail(tenantId: string, ref: { url?: string; proofId?: string }, thumbnailUrl: string): void {
  const book = cited.get(tenantId);
  if (!book) return;
  for (const key of [citeKeyFor(ref), ref.proofId ? `p:${ref.proofId}` : null]) {
    const entry = key ? book.get(key) : undefined;
    if (entry) entry.thumbnailUrl = thumbnailUrl;
  }
}

// ── 3. Thumbnails ───────────────────────────────────────────────────────────────────────────────

const THUMB_PREFIX = 'thumb-';
export const THUMB_MAX_BYTES = 1_500_000;
const THUMB_MIN_SIDE = 100;
const THUMB_MAX_FILES = 300;
const THUMB_TIMEOUT_MS = 8_000;
const RASTER = [
  { ext: 'jpg', test: (b: Uint8Array) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { ext: 'png', test: (b: Uint8Array) => b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 },
  { ext: 'gif', test: (b: Uint8Array) => b.length > 10 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38 },
  { ext: 'webp', test: (b: Uint8Array) => b.length > 30 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF' && String.fromCharCode(...b.slice(8, 12)) === 'WEBP' },
] as const;

/** Raster type by MAGIC BYTES (never the server's content-type): jpg/png/gif/webp, else null. */
export function sniffRasterImage(bytes: Uint8Array): 'jpg' | 'png' | 'gif' | 'webp' | null {
  for (const r of RASTER) if (r.test(bytes)) return r.ext;
  return null;
}

/** Pixel size from the header, when the format states it plainly. */
export function rasterDimensions(bytes: Uint8Array, kind: 'jpg' | 'png' | 'gif' | 'webp'): { width: number; height: number } | null {
  try {
    if (kind === 'png') return readPngDimensions(Buffer.from(bytes));
    if (kind === 'gif') return { width: bytes[6]! | (bytes[7]! << 8), height: bytes[8]! | (bytes[9]! << 8) };
    if (kind === 'webp') {
      const chunk = String.fromCharCode(...bytes.slice(12, 16));
      if (chunk === 'VP8 ') return { width: (bytes[26]! | (bytes[27]! << 8)) & 0x3fff, height: (bytes[28]! | (bytes[29]! << 8)) & 0x3fff };
      if (chunk === 'VP8L') {
        const b = bytes.slice(21, 25);
        return { width: 1 + (((b[1]! & 0x3f) << 8) | b[0]!), height: 1 + (((b[3]! & 0xf) << 10) | (b[2]! << 2) | ((b[1]! & 0xc0) >> 6)) };
      }
      if (chunk === 'VP8X') return { width: 1 + (bytes[24]! | (bytes[25]! << 8) | (bytes[26]! << 16)), height: 1 + (bytes[27]! | (bytes[28]! << 8) | (bytes[29]! << 16)) };
      return null;
    }
    // JPEG: walk the segments to the first start-of-frame.
    let i = 2;
    while (i + 9 < bytes.length) {
      if (bytes[i] !== 0xff) { i += 1; continue; }
      const marker = bytes[i + 1]!;
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
        return { height: (bytes[i + 5]! << 8) | bytes[i + 6]!, width: (bytes[i + 7]! << 8) | bytes[i + 8]! };
      }
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { i += 2; continue; }
      i += 2 + ((bytes[i + 2]! << 8) | bytes[i + 3]!);
    }
  } catch { /* unreadable header */ }
  return null;
}

function thumbBase(imageUrl: string): string {
  const host = (hostOf(imageUrl) || 'image').toLowerCase().replace(/[^a-z0-9.-]+/g, '-').slice(0, 60);
  return `${THUMB_PREFIX}${host}-${createHash('sha256').update(imageUrl).digest('hex').slice(0, 16)}`;
}

function existingThumb(dir: string, base: string): string | null {
  for (const r of RASTER) { const p = join(dir, `${base}.${r.ext}`); if (existsSync(p)) return p; }
  return null;
}

/** Keep the thumbnail store bounded (oldest first). Screenshots/renders in the same dir are untouched. */
export function evictOldThumbnails(dir: string, max = THUMB_MAX_FILES): void {
  try {
    const thumbs = readdirSync(dir).filter((f) => f.startsWith(THUMB_PREFIX))
      .map((f) => { const p = join(dir, f); try { return { p, m: statSync(p).mtimeMs }; } catch { return { p, m: 0 }; } })
      .sort((a, b) => b.m - a.m);
    for (const { p } of thumbs.slice(max)) { try { rmSync(p, { force: true }); } catch { /* already gone */ } }
  } catch { /* dir missing — nothing to evict */ }
}

export type FetchBytes = (url: string, options: { reason: string; maxBytes: number; signal?: AbortSignal }) => Promise<FetchOutcome>;

export type ThumbnailOutcome = { ok: true; thumbnailUrl: string; cached: boolean } | { ok: false; reason: string };

/**
 * Fetch a lead image through the governed egress lane and keep a LOCAL, size-capped raster copy.
 * Returns the served path (/evidence-screenshots/thumb-…), never the remote URL.
 */
export async function captureLeadImageThumbnail(imageUrl: string, options: { fetchBytes?: FetchBytes; dir?: string; timeoutMs?: number } = {}): Promise<ThumbnailOutcome> {
  const url = httpUrl(imageUrl);
  if (!url) return { ok: false, reason: 'not_http' };
  const safety = classifyEvidenceScreenshotUrlSafety(url);
  if (!safety.safe) return { ok: false, reason: `unsafe_url:${safety.reason ?? 'blocked'}` };
  const dir = options.dir ?? getEvidenceScreenshotsDir();
  const base = thumbBase(url);
  const already = existingThumb(dir, base);
  if (already) return { ok: true, thumbnailUrl: publicScreenshotUrl(already), cached: true };
  const fetchBytes: FetchBytes = options.fetchBytes ?? ((u, o) => fetchPublicBytes(u, { reason: o.reason, maxBytes: o.maxBytes, signal: o.signal }));
  const signal = AbortSignal.timeout(options.timeoutMs ?? THUMB_TIMEOUT_MS);
  let fetched: FetchOutcome;
  try { fetched = await fetchBytes(url, { reason: 'evidence thumbnail (lead image of a cited source)', maxBytes: THUMB_MAX_BYTES, signal }); }
  catch (error) { return { ok: false, reason: `fetch_threw:${error instanceof Error ? error.message.slice(0, 80) : 'error'}` }; }
  if (!fetched.ok) return { ok: false, reason: `${fetched.code}` };
  if (fetched.truncated) return { ok: false, reason: 'too_large' };
  const bytes = fetched.bytes ?? new Uint8Array(0);
  if (bytes.length === 0 || bytes.length > THUMB_MAX_BYTES) return { ok: false, reason: bytes.length ? 'too_large' : 'empty' };
  const kind = sniffRasterImage(bytes);
  if (!kind) return { ok: false, reason: 'not_a_raster_image' };
  const dims = rasterDimensions(bytes, kind);
  if (dims && Math.min(dims.width, dims.height) < THUMB_MIN_SIDE) return { ok: false, reason: 'too_small' };
  const finalPath = join(dir, `${base}.${kind}`);
  const tmp = join(dir, `.${base}.${process.pid}.tmp`);
  try {
    writeFileSync(tmp, bytes);
    renameSync(tmp, finalPath);
  } catch (error) {
    try { rmSync(tmp, { force: true }); } catch { /* nothing written */ }
    return { ok: false, reason: `write_failed:${error instanceof Error ? error.message.slice(0, 60) : 'error'}` };
  }
  evictOldThumbnails(dir);
  return { ok: true, thumbnailUrl: publicScreenshotUrl(finalPath), cached: false };
}

const MAX_THUMBS_PER_TURN = 8;
const MAX_PENDING_THUMB_BATCHES = 3;
let thumbChain: Promise<void> = Promise.resolve();
let pendingThumbBatches = 0;

/**
 * Background, sequential: give each cited source that grounding READ its lead-image thumbnail, and publish
 * each one onto the turn feed (meta.proofId/url + meta.thumbnailUrl) so the board upgrades the tile in place.
 * Sources grounding never read are not fetched for decoration — they keep the screenshot or text tile.
 */
export function queueSourceThumbnails(params: {
  tenantId: string;
  conversationId: string;
  sources: CitedSourceRef[];
  fetchBytes?: FetchBytes;
  publish?: typeof publishTurnEvent;
}): { queued: number; done: Promise<void> } {
  const seen = new Set<string>();
  const candidates: Array<{ url: string; proofId?: string; label?: string; imageUrl: string }> = [];
  for (const s of params.sources ?? []) {
    const url = httpUrl(s?.url);
    if (!url || !isCapturablePage(url) || seen.has(pageKey(url))) continue;
    seen.add(pageKey(url));
    const imageUrl = leadImageFor(url);
    if (imageUrl) candidates.push({ url, proofId: s.proofId, label: s.label, imageUrl });
    if (candidates.length >= MAX_THUMBS_PER_TURN) break;
  }
  if (candidates.length === 0 || pendingThumbBatches >= MAX_PENDING_THUMB_BATCHES) return { queued: 0, done: Promise.resolve() };
  const publish = params.publish ?? publishTurnEvent;
  pendingThumbBatches += 1;
  const done = thumbChain.then(async () => {
    let landed = 0;
    for (const c of candidates) {
      const out = await captureLeadImageThumbnail(c.imageUrl, { fetchBytes: params.fetchBytes });
      if (!out.ok) { logger.debug('evidence-reader', `no thumbnail for ${c.url}`, { reason: out.reason }); continue; }
      landed += 1;
      noteThumbnail(params.tenantId, c, out.thumbnailUrl);
      publish(params.conversationId, 'executed', `Lead image for ${c.label ?? hostOf(c.url)}`,
        { engine: 'research', tenantId: params.tenantId, meta: { proofId: c.proofId, url: c.url, thumbnailUrl: out.thumbnailUrl } });
    }
    logger.info('evidence-reader', `thumbnails: ${landed}/${candidates.length} landed`);
  }).catch(() => { /* the chain survives any turn's failure */ })
    .finally(() => { pendingThumbBatches = Math.max(0, pendingThumbBatches - 1); });
  thumbChain = done;
  return { queued: candidates.length, done };
}

/**
 * Everything the board does with a turn's sources after the answer commits: register them as cited (the
 * reader's authorization), queue their lead-image thumbnails, and queue the page captures. Fire-and-forget.
 */
export function queueTurnSourceEvidence(params: {
  tenantId: string;
  conversationId: string;
  mode?: 'voice' | 'text';
  sources: Array<CaptureSourceRef & { provenance?: string }>;
}): { cited: number; thumbnails: number; captures: number } {
  let citedCount = 0; let thumbnails = 0; let captures = 0;
  try { citedCount = registerCitedSources(params.tenantId, params.conversationId, params.sources); } catch { /* additive */ }
  try { thumbnails = queueSourceThumbnails({ tenantId: params.tenantId, conversationId: params.conversationId, sources: params.sources }).queued; } catch { /* additive */ }
  try { captures = queueSourceCaptures(params).queued; } catch { /* additive */ }
  return { cited: citedCount, thumbnails, captures };
}

// ── 4. The article ──────────────────────────────────────────────────────────────────────────────

export interface EvidenceArticle {
  url: string;
  host: string;
  label: string;
  proofId: string | null;
  title: string;
  siteName: string;
  byline: string;
  publishedAt: string;
  description: string;
  /** LOCAL served path of the lead image (/evidence-screenshots/thumb-…), or null. Never a remote URL. */
  thumbnailUrl: string | null;
  paragraphs: string[];
  wordCount: number;
  readFrom: 'grounding-read' | 'live-read';
  readAt: string;
  injectionWarnings: string[];
  /** What this read could NOT show, said plainly (JS-rendered page, truncated read, …). */
  limits: string[];
}

export type ArticleOutcome = { ok: true; article: EvidenceArticle } | { ok: false; status: number; code: string; message: string };

export interface ReadCitedArticleDeps {
  fetchPage?: (url: string) => Promise<FetchOutcome>;
  fetchBytes?: FetchBytes;
  durable?: DurableCitationLookup;
}

const inflight = new Map<string, Promise<ReadArticle | FetchOutcome>>();

async function liveRead(url: string, fetchPage: (url: string) => Promise<FetchOutcome>): Promise<ReadArticle | FetchOutcome> {
  const key = pageKey(url);
  const running = inflight.get(key);
  if (running) return running;
  const job = (async () => {
    const page = await fetchPage(url);
    if (!page.ok) return page;
    const entry: ReadArticle = { article: extractArticle(page.body, page.url), readAt: Date.now(), readFrom: 'live-read', truncated: page.truncated };
    cacheArticle(url, entry);
    if (pageKey(page.url) !== key) cacheArticle(page.url, entry);
    return entry;
  })().finally(() => { inflight.delete(key); });
  inflight.set(key, job);
  return job;
}

/** The full article for a source THIS tenant was shown — nothing else. */
export async function readCitedArticle(tenantId: string, ref: { url?: string; proofId?: string }, deps: ReadCitedArticleDeps = {}): Promise<ArticleOutcome> {
  const source = findCitedSource(tenantId, ref, deps.durable);
  if (!source) return { ok: false, status: 404, code: 'NOT_CITED', message: 'That source was not cited to you in a turn, so I will not fetch it.' };
  const url = httpUrl(source.url);
  if (!url) return { ok: false, status: 422, code: 'NO_PAGE', message: 'This source has no web page to open; its passage is on the board.' };
  if (!isCapturablePage(url)) return { ok: false, status: 422, code: 'NOT_AN_ARTICLE', message: 'This source is a data endpoint, not an article; its value is on the board.' };

  let read = getReadArticle(url);
  if (!read) {
    const fetchPage = deps.fetchPage ?? ((u: string) => fetchPublicPage(u, { reason: 'evidence reader: the operator opened a cited source', policy: { timeoutMs: 12_000 } }));
    const out = await liveRead(url, fetchPage);
    if ('ok' in out && out.ok === false) {
      return { ok: false, status: 502, code: out.code, message: `I could not read the page: ${out.reason}` };
    }
    read = out as ReadArticle;
  }
  const a = read.article;

  // The lead image as a LOCAL copy. A thumbnail already captured for this source wins; otherwise try now
  // (bounded), and an image that cannot be captured is simply absent — never hotlinked.
  let thumbnailUrl = source.thumbnailUrl ?? null;
  const imageUrl = a.leadImageUrl ?? leadImageFor(url);
  if (!thumbnailUrl && imageUrl) {
    const thumb = await captureLeadImageThumbnail(imageUrl, { fetchBytes: deps.fetchBytes });
    if (thumb.ok) { thumbnailUrl = thumb.thumbnailUrl; noteThumbnail(source.tenantId, source, thumb.thumbnailUrl); }
  }

  const limits: string[] = [];
  if (a.wordCount < 80) limits.push('Little readable text was served in this page\'s HTML — it may render its story with JavaScript, which is not run here. Open the original to see it.');
  if (read.truncated) limits.push('The page hit the read size cap, so only its beginning is shown.');
  if (a.bodySource === 'body') limits.push('This page marks no article body, so the text is the page\'s readable copy and may include navigation.');
  return {
    ok: true,
    article: {
      url,
      host: hostOf(url),
      label: source.label,
      proofId: source.proofId ?? null,
      title: a.title || source.label,
      siteName: a.siteName || hostOf(url),
      byline: a.byline,
      publishedAt: a.publishedAt,
      description: a.description,
      thumbnailUrl,
      paragraphs: a.paragraphs,
      wordCount: a.wordCount,
      readFrom: read.readFrom,
      readAt: new Date(read.readAt).toISOString(),
      injectionWarnings: detectInjectionAttempts(a.text),
      limits,
    },
  };
}

/** Test seam: forget every cache and registry entry. */
export function __resetEvidenceReaderForTests(): void {
  clearReadCache(); cited.clear(); inflight.clear();
  thumbChain = Promise.resolve(); pendingThumbBatches = 0;
}

// Re-exported for callers that hold the reader module only.
export { extractLeadImageUrl, getReadArticle, leadImageFor, type ReadArticle };
export { noteGroundingPageRead } from './evidence-read-cache.js';
