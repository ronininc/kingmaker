// EVIDENCE READ CACHE — the article behind each page grounding KEPT as a source, extracted once.
//
// grounded-answer.ts calls noteGroundingPageRead() for every page it accepts as a source (a handful per
// turn). The page's own story (extractArticle: title, site, byline, date, lead image, paragraphs) is held
// in a small bounded LRU so the evidence reader can open it with no second fetch, and the lead image URL
// is kept (strings only, longer) so the thumbnail lane needs no page re-read. Deliberately light: this
// module imports only the extractor, because grounding imports it on its hot path.

import { extractArticle, type ExtractedArticle } from './web-page-extract.js';

export interface ReadArticle {
  article: ExtractedArticle;
  readAt: number;
  readFrom: 'grounding-read' | 'live-read';
  truncated: boolean;
}

/** A URL as a cache key: the fragment never changes the page (the capture lane even adds #:~:text=). */
export function pageKey(url: string): string {
  try { const u = new URL(url); u.hash = ''; return u.toString(); } catch { return String(url ?? ''); }
}

/** Insertion-ordered LRU write: refresh the key, drop the oldest past `max`. */
export function remember<K, V>(map: Map<K, V>, key: K, value: V, max: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > max) { const oldest = map.keys().next().value as K; map.delete(oldest); }
}

// ~32 articles x <=100k chars of text: a few MB at most on the 8 GB host.
const ARTICLE_CACHE_MAX = 32;
const articleCache = new Map<string, ReadArticle>();
const LEAD_IMAGE_MAX = 500;
const leadImageByPage = new Map<string, string>();

export function cacheArticle(url: string, entry: ReadArticle): void {
  const key = pageKey(url);
  remember(articleCache, key, entry, ARTICLE_CACHE_MAX);
  if (entry.article.leadImageUrl) remember(leadImageByPage, key, entry.article.leadImageUrl, LEAD_IMAGE_MAX);
}

/**
 * Grounding read a page and KEPT it as a source: extract its article once for the reader. Never throws,
 * never blocks the answer on anything but one regex pass over HTML grounding already holds.
 */
export function noteGroundingPageRead(url: string, html: string, options: { truncated?: boolean } = {}): void {
  try {
    if (typeof url !== 'string' || !/^https?:\/\//i.test(url) || !html) return;
    cacheArticle(url, { article: extractArticle(html, url), readAt: Date.now(), readFrom: 'grounding-read', truncated: options.truncated === true });
  } catch { /* the reader is additive; grounding never fails because of it */ }
}

export function getReadArticle(url: string): ReadArticle | null {
  const key = pageKey(url);
  const hit = articleCache.get(key);
  if (hit) remember(articleCache, key, hit, ARTICLE_CACHE_MAX);
  return hit ?? null;
}

export function leadImageFor(url: string): string | null {
  return leadImageByPage.get(pageKey(url)) ?? null;
}

export function clearReadCache(): void { articleCache.clear(); leadImageByPage.clear(); }
