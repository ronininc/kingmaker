// CHROME SEARCH — web research and platform reads in the operator's own signed-in Chrome.
//
// The search APIs and server-side scrapers get bot-blocked (2026-10-07: searxng, wikipedia, bing-rss,
// marginalia, duckduckgo-lite and mojeek all came back empty for a plain tools question, three of them
// blocked). A search results page opened in HIS Chrome is a normal person's search, and github.com search
// there runs as him: code search and private repos included, no token. research-source-mode.ts decides
// whether this runs before the APIs, after them, or never.
//
// Nothing here is per-site code. Search engines and signed-in platforms are DATA (a URL template plus which
// links count as results); one generic parser reads any of them. The operator can add his own platforms in
// <data>/browser-platforms.json without a code change.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';
import { readInBrowser, browserWebStatus, type BrowserWebPage, type BrowserWebStatus } from '../runtime/browser-web-bridge.js';
import { researchSourceMode, researchSourceModeOrigin, type ResearchSourceMode } from '../runtime/research-source-mode.js';
import type { SearchHit } from './grounded-answer.js';
import type { FetchBlocked, FetchOutcome } from '../runtime/native-web-fetch.js';

export interface BrowserSearchEngine {
  id: string;
  /** https URL with {q} where the url-encoded query goes. */
  template: string;
  /** Domains that belong to the engine itself; links into them are navigation, not results. */
  ownDomains: string[];
}

/** Built-in engines. SOLOMON_BROWSER_SEARCH_ENGINE picks one by id, or is itself a template with {q}. */
export const BROWSER_SEARCH_ENGINES: Record<string, BrowserSearchEngine> = {
  google: { id: 'google', template: 'https://www.google.com/search?q={q}&num=10&hl=en', ownDomains: ['google.com', 'googleusercontent.com', 'gstatic.com', 'googleadservices.com'] },
  bing: { id: 'bing', template: 'https://www.bing.com/search?q={q}', ownDomains: ['bing.com', 'microsoft.com', 'msn.com'] },
  duckduckgo: { id: 'duckduckgo', template: 'https://duckduckgo.com/html/?q={q}', ownDomains: ['duckduckgo.com'] },
  brave: { id: 'brave', template: 'https://search.brave.com/search?q={q}', ownDomains: ['brave.com'] },
};

export interface BrowserPlatform {
  id: string;
  name: string;
  /** Words that name the platform in a question ("github", "cloudflare"). Matched as whole words. */
  names: string[];
  hosts: string[];
  /** Search pages by kind, each an https template with {q}. The first is the default. */
  search?: Record<string, string>;
  /** On the platform's own host, which paths are results (a regex source, tested against the pathname). */
  resultPath?: string;
  /** Pages of the signed-in operator's own account, by what they show ("issues", "dashboard"). */
  pages?: Record<string, string>;
}

/** Built-in platforms. Extend without code in <data>/browser-platforms.json (an array of BrowserPlatform). */
export const BUILTIN_BROWSER_PLATFORMS: BrowserPlatform[] = [
  {
    id: 'github', name: 'GitHub', names: ['github', 'git hub'], hosts: ['github.com'],
    search: {
      repositories: 'https://github.com/search?q={q}&type=repositories',
      code: 'https://github.com/search?q={q}&type=code',
      issues: 'https://github.com/search?q={q}&type=issues',
    },
    // owner/repo and the repo's own pages. Site sections (/search, /settings, /topics …) are one segment or
    // carry a reserved first segment, which the generic parser drops when it equals a page of the site.
    resultPath: '^/(?!(?:search|settings|login|signup|join|orgs|topics|collections|trending|marketplace|sponsors|features|pricing|about|enterprise|explore|notifications|codespaces|apps|site|contact|security|solutions|resources|team|customer-stories|readme|events|new|organizations|dashboard|pulls|issues|account|logout|sessions)/)[^/]+/[^/]+(?:/(?:blob|tree|issues|pull|discussions|wiki|releases|commit)(?:/.*)?)?/?$',
    pages: {
      dashboard: 'https://github.com/',
      repositories: 'https://github.com/settings/repositories',
      issues: 'https://github.com/issues',
      'pull requests': 'https://github.com/pulls',
      notifications: 'https://github.com/notifications',
      stars: 'https://github.com/stars',
    },
  },
  { id: 'cloudflare', name: 'Cloudflare', names: ['cloudflare'], hosts: ['dash.cloudflare.com'], pages: { dashboard: 'https://dash.cloudflare.com/' } },
  { id: 'vercel', name: 'Vercel', names: ['vercel'], hosts: ['vercel.com'], pages: { dashboard: 'https://vercel.com/dashboard' } },
  { id: 'netlify', name: 'Netlify', names: ['netlify'], hosts: ['app.netlify.com'], pages: { dashboard: 'https://app.netlify.com/' } },
  {
    id: 'huggingface', name: 'Hugging Face', names: ['hugging face', 'huggingface'], hosts: ['huggingface.co'],
    search: { models: 'https://huggingface.co/models?search={q}' },
    resultPath: '^/(?!(?:models|datasets|spaces|docs|blog|settings|login|join|pricing|search)(?:/|$))[^/]+/[^/]+/?$',
    pages: { dashboard: 'https://huggingface.co/' },
  },
];

function validPlatform(value: unknown): value is BrowserPlatform {
  const p = value as BrowserPlatform;
  const https = (u: unknown) => typeof u === 'string' && /^https:\/\/[^/\s]+/.test(u);
  return Boolean(p && typeof p.id === 'string' && /^[a-z0-9-]{2,40}$/.test(p.id) && typeof p.name === 'string'
    && Array.isArray(p.names) && p.names.every((n) => typeof n === 'string' && n.length >= 3)
    && Array.isArray(p.hosts) && p.hosts.every((h) => typeof h === 'string' && /^[a-z0-9.-]+$/.test(h))
    && (!p.search || Object.values(p.search).every((t) => https(t) && t.includes('{q}')))
    && (!p.pages || Object.values(p.pages).every(https))
    && (p.resultPath === undefined || (typeof p.resultPath === 'string' && (() => { try { new RegExp(p.resultPath!); return true; } catch { return false; } })())));
}

/** Built-ins plus the operator's own (same id = his entry wins). Bad entries are skipped, never fatal. Re-read at
 *  most every 30 s: the router asks on every turn. */
const platformCache = new Map<string, { at: number; list: BrowserPlatform[] }>();
export function browserPlatforms(file = join(getDataRoot(), 'browser-platforms.json')): BrowserPlatform[] {
  const cached = platformCache.get(file);
  if (cached && Date.now() - cached.at < 30_000) return cached.list;
  let own: BrowserPlatform[] = [];
  try { if (existsSync(file)) own = (JSON.parse(readFileSync(file, 'utf8')) as unknown[]).filter(validPlatform); } catch { own = []; }
  const ids = new Set(own.map((p) => p.id));
  const list = [...own, ...BUILTIN_BROWSER_PLATFORMS.filter((p) => !ids.has(p.id))];
  platformCache.set(file, { at: Date.now(), list });
  return list;
}

export function browserSearchEngine(env: NodeJS.ProcessEnv = process.env): BrowserSearchEngine {
  const raw = String(env.SOLOMON_BROWSER_SEARCH_ENGINE ?? '').trim();
  if (BROWSER_SEARCH_ENGINES[raw.toLowerCase()]) return BROWSER_SEARCH_ENGINES[raw.toLowerCase()]!;
  if (/^https:\/\/[^/\s]+\/\S*\{q\}/.test(raw)) {
    const host = new URL(raw.replace('{q}', 'q')).hostname.replace(/^www\./, '');
    return { id: host, template: raw, ownDomains: [host] };
  }
  return BROWSER_SEARCH_ENGINES.google!;
}

const fill = (template: string, query: string, extra: Record<string, string> = {}) =>
  Object.entries({ q: query, ...extra }).reduce((url, [k, v]) => url.replaceAll(`{${k}}`, encodeURIComponent(v)), template);

const onDomain = (host: string, domains: string[]) => domains.some((d) => host === d || host.endsWith(`.${d}`));

/** A result link that points through the engine (/url?q=, /l/?uddg=, Bing's base64 u=a1…) → its target. */
export function unwrapRedirect(href: string, ownDomains: string[]): string | null {
  let url: URL;
  try { url = new URL(href); } catch { return null; }
  if (!onDomain(url.hostname.replace(/^www\./, ''), ownDomains)) return href;
  for (const key of ['q', 'url', 'u', 'uddg', 'imgurl']) {
    const value = url.searchParams.get(key);
    if (!value) continue;
    if (/^https?:\/\//i.test(value)) return value;
    if (/^a1[A-Za-z0-9_-]{8,}={0,2}$/.test(value)) {
      try {
        const decoded = Buffer.from(value.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
        if (/^https?:\/\/[^\s]+$/i.test(decoded)) return decoded;
      } catch { /* not base64 */ }
    }
  }
  return null;
}

/** Strip a result block down to its snippet: no title echo, no breadcrumb URL ("example.com › docs"). */
function snippetOf(context: string, title: string): string {
  let text = context.replace(title, ' ');
  text = text.replace(/\bhttps?:\/\/\S+/g, ' ').replace(/\b[\w.-]+\.[a-z]{2,}(?:\s*›\s*[^\s›]+)+/gi, ' ');
  return text.replace(/\s+/g, ' ').trim().slice(0, 400);
}

const NAV_TEXT = /^(?:cached|similar|more results?|next|previous|images|videos|news|maps|shopping|books|all|tools|settings|sign in|log ?in|privacy|terms|feedback|help|learn more|see more|show more|translate this page)$/i;

/** Results out of an engine's results page: links off the engine's own domains, unwrapped, with their block's text. */
export function parseBrowserSerp(page: Pick<BrowserWebPage, 'links'>, engine: BrowserSearchEngine, provider = `chrome:${engine.id}`): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (const link of page.links) {
    const target = unwrapRedirect(link.href, engine.ownDomains);
    if (!target) continue;
    let url: URL;
    try { url = new URL(target); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || onDomain(url.hostname.replace(/^www\./, ''), engine.ownDomains)) continue;
    url.hash = '';
    const title = link.text.split(/\s*\n\s*|\s{2,}/)[0]!.replace(/\s+/g, ' ').trim();
    if (title.length < 4 || NAV_TEXT.test(title) || /^https?:\/\//i.test(title)) continue;
    const key = url.href.replace(/\/$/, '');
    if (seen.has(key)) continue;
    seen.add(key);
    hits.push({ url: url.href, title: title.slice(0, 200), snippet: snippetOf(link.context, link.text), provider });
  }
  return hits;
}

/** Results out of a platform's own search page: same-host links whose path is a result path. */
export function parsePlatformSearch(page: Pick<BrowserWebPage, 'links' | 'url'>, platform: BrowserPlatform, provider = `chrome:${platform.id}`): SearchHit[] {
  const resultPath = platform.resultPath ? new RegExp(platform.resultPath) : null;
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  for (const link of page.links) {
    let url: URL;
    try { url = new URL(link.href); } catch { continue; }
    if (!platform.hosts.includes(url.hostname)) continue;
    if (resultPath && !resultPath.test(url.pathname)) continue;
    url.hash = '';
    url.search = '';
    const key = url.href.replace(/\/$/, '');
    if (seen.has(key)) continue;
    const title = (link.text || url.pathname.slice(1)).replace(/\s+/g, ' ').trim();
    if (title.length < 2 || NAV_TEXT.test(title)) continue;
    seen.add(key);
    hits.push({ url: url.href, title: title.slice(0, 200), snippet: snippetOf(link.context, link.text), provider });
  }
  return hits;
}

// GitHub-search words that only describe the ask, not the subject.
const PLATFORM_ASK_NOISE = /\b(?:find|search|look(?:\s+up)?|show|me|my|for|the|a|an|on|in|repo(?:s|sitor(?:y|ies))?|projects?|code|open[\s-]?source|tools?|libraries|library|please|any|some|good|best|that|which)\b/gi;

/** The query to type into a platform's own search box, from the compiled web query. */
export function platformQuery(query: string, platform: BrowserPlatform, question = query): string {
  let q = ` ${query} `;
  for (const name of platform.names) q = q.replace(new RegExp(`\\b${name.replace(/\s+/g, '\\s*')}\\b`, 'gi'), ' ');
  q = q.replace(PLATFORM_ASK_NOISE, ' ').replace(/\s+/g, ' ').trim();
  const owner = platform.id === 'github' ? question.match(/\b(?:by|user|owner|author|maintainer)\s+@?([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b|(?:^|\s)@([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\b/i) : null;
  const ownerName = owner ? (owner[1] ?? owner[2]) : '';
  if (ownerName && !/^(?:me|the|a|an)$/i.test(ownerName)) {
    q = `${q.replace(new RegExp(`(?:\\b(?:by|user|owner|author|maintainer)\\s+)?@?\\b${ownerName}\\b`, 'gi'), ' ').replace(/\s+/g, ' ').trim()} user:${ownerName}`.trim();
  }
  return q || query;
}

/** The platform a question is about, when it names one ("…on GitHub", "my Cloudflare dashboard", a github.com URL). */
export function platformOfQuestion(question: string, platforms = browserPlatforms()): BrowserPlatform | null {
  const text = String(question ?? '');
  for (const p of platforms) {
    if (p.hosts.some((h) => text.toLowerCase().includes(h))) return p;
    if (p.names.some((n) => new RegExp(`\\b${n.replace(/\s+/g, '\\s*')}\\b`, 'i').test(text))) return p;
  }
  return null;
}

/**
 * A question about the operator's OWN account on a platform ("my GitHub notifications", "check my Cloudflare
 * dashboard", "what's in my pull requests on GitHub") → the account page to read in his Chrome. Ownership has
 * to be ABOUT the platform: "find tools on GitHub for my game" is a search, not his account.
 */
// A change on the platform is never a page read: those stay propose → confirm → execute on their own lanes.
// "use my GitHub MCP to open an issue" is a command to a tool, not a page read.
const PLATFORM_WRITE = /\b(?:deploy|create|make|delete|remove|push|merge|close|reopen|post|send|reply|comment|fork|star|unstar|update|change|edit|add|invite|transfer|pay|buy|archive|approve|assign|rename|publish|upload|install|mark|dismiss|clear|unsubscribe|mute|block|disable|enable|revoke|rotate|submit|raise|use|run|rerun|trigger|cancel|restart|mcp)\b|\bopen\s+(?:up\s+)?(?:a|an|new)\b|\bfile\s+(?:a|an)\b/i;
const PLATFORM_READ = /\b(?:show|check|open|read|see|look\s+at|pull\s+up|list|summari[sz]e|tell\s+me|catch\s+me\s+up|status|what|what'?s|which|how\s+many|any)\b|\?\s*$/i;

export function ownPlatformPage(question: string, platforms = browserPlatforms()): { platform: BrowserPlatform; page: string; url: string } | null {
  const text = String(question ?? '');
  if (!/\b(?:my|our)\b/i.test(text) || PLATFORM_WRITE.test(text) || !PLATFORM_READ.test(text)) return null;
  const words = (s: string) => s.trim().replace(/s$/i, '').replace(/\s+/g, '\\s*');
  for (const platform of platforms) {
    if (!platform.pages) continue;
    const name = `(?:${platform.names.map(words).join('|')})`;
    const pages = Object.keys(platform.pages);
    const pageAlt = `(?:${pages.map((p) => `${words(p)}s?`).join('|')}|repos?|prs?|pull\\s*requests?)`;
    const mine = new RegExp(`\\b(?:my|our)\\s+(?:own\\s+)?${name}\\b`, 'i').test(text)
      || new RegExp(`\\b(?:my|our)\\s+(?:own\\s+)?(?:\\w+\\s+)?${pageAlt}\\b[^.?!]{0,30}\\b(?:on|in|at|from)\\s+${name}\\b`, 'i').test(text);
    if (!mine) continue;
    const named = pages.find((p) => new RegExp(`\\b${words(p)}s?\\b`, 'i').test(text))
      ?? (/\b(?:repos?|repositor(?:y|ies))\b/i.test(text) && pages.includes('repositories') ? 'repositories' : undefined)
      ?? (/\b(?:prs?|pull\s*requests?)\b/i.test(text) && pages.includes('pull requests') ? 'pull requests' : undefined)
      ?? (pages.includes('dashboard') && (/\b(?:dashboard|account|home|overview|profile|status)\b/i.test(text) || text.split(/\s+/).length <= 6) ? 'dashboard' : undefined);
    if (named) return { platform, page: named, url: platform.pages[named]! };
  }
  return null;
}

export type BrowserLaneState = 'LIVE' | 'NOT_CONNECTED' | 'OUTDATED' | 'OFF';
export interface BrowserLane {
  mode: ResearchSourceMode;
  state: BrowserLaneState;
  /** Said to the operator when research did not run through his Chrome (empty when it did, or he chose api-only). */
  note: string;
}

/** Is the Chrome lane usable for this tenant right now, and what to say when it is not. */
export function browserLane(tenantId: string | undefined, env: NodeJS.ProcessEnv = process.env, status: (t: string | undefined) => BrowserWebStatus = browserWebStatus): BrowserLane {
  const mode = researchSourceMode(tenantId, env);
  if (mode === 'api-only') return { mode, state: 'OFF', note: '' };
  const s = status(tenantId);
  // Through Hands of Horus a results page is a window opened, recognized and closed (16 s floor, links only as the
  // page shows them), while local search answers in about a second. Unless the owner CHOSE browser-first (setting or
  // env), the hands search after the providers come back empty; his Chrome still reads his own and walled pages.
  if (s.state === 'LIVE' && s.transport === 'hands' && mode === 'browser-first' && researchSourceModeOrigin(tenantId, env) === 'default') {
    return { mode: 'api-first', state: 'LIVE', note: '' };
  }
  if (s.state === 'LIVE') return { mode, state: 'LIVE', note: '' };
  return {
    mode, state: s.state,
    note: s.state === 'OUTDATED'
      ? `Your Chrome connector is connected but too old to search, so I used the search APIs instead. Reload Solomon Chrome Connector in Chrome's Manage Extensions to search as you.`
      : `Your Chrome connector isn't connected, so I searched with the API providers instead. Connect it from the Solomon Chrome Connector popup in Chrome to search where you're signed in.`,
  };
}

export interface BrowserSearchResult {
  hits: SearchHit[];
  provider: string;
  /** What was asked of Chrome, for `tried`. */
  label: string;
  /** Why nothing came back (blocked, CAPTCHA, sign-in, empty). */
  reason?: string;
  injectionWarnings: string[];
  receiptId: string | null;
}

export type BrowserReader = (url: string, purpose: 'search' | 'platform' | 'page', options?: { signal?: AbortSignal; deadlineMs?: number }) => Promise<BrowserWebPage>;
export const defaultBrowserReader = (tenantId: string): BrowserReader =>
  (url, purpose, options = {}) => readInBrowser(tenantId, url, { purpose, ...options });

/** Why a page Chrome did open still gave no results — said plainly, never guessed past. */
function emptyReason(page: BrowserWebPage, where: string): string {
  if (page.state !== 'READ') return page.reason || `${where} could not be read in Chrome.`;
  const path = (() => { try { const u = new URL(page.url); return `${u.hostname}${u.pathname}`; } catch { return ''; } })();
  if (/\/sorry\/|captcha|unusual traffic/i.test(`${path} ${page.title} ${page.text.slice(0, 400)}`)) return `${where} showed a CAPTCHA in Chrome; Solomon does not solve CAPTCHAs.`;
  if (/consent\.|before you continue/i.test(`${path} ${page.title}`)) return `${where} is showing its cookie-consent page in Chrome; choose an option there once.`;
  if (/sign in|log in/i.test(page.title)) return `${where} asks you to sign in. Sign in once in Chrome; Solomon never types passwords.`;
  return `${where} opened in Chrome but listed no results.`;
}

/** One web search in the operator's Chrome on the configured engine. */
// A results page that has not rendered in 8 s is given up on, so the API fallback still fits in the turn.
const SEARCH_READ_DEADLINE_MS = 8_000;

export async function chromeWebSearch(query: string, reader: BrowserReader, options: { env?: NodeJS.ProcessEnv; signal?: AbortSignal; limit?: number; deadlineMs?: number } = {}): Promise<BrowserSearchResult> {
  const engine = browserSearchEngine(options.env);
  const page = await reader(fill(engine.template, query), 'search', { signal: options.signal, deadlineMs: options.deadlineMs ?? SEARCH_READ_DEADLINE_MS });
  const hits = page.state === 'READ' ? parseBrowserSerp(page, engine).slice(0, Math.max(1, options.limit ?? 10)) : [];
  return { hits, provider: `chrome:${engine.id}`, label: `chrome (${engine.id})`, ...(hits.length ? {} : { reason: emptyReason(page, engine.id) }), injectionWarnings: page.injectionWarnings, receiptId: page.receiptId };
}

/** One search on a signed-in platform's own search page (GitHub: repositories by default). */
export async function chromePlatformSearch(query: string, platform: BrowserPlatform, reader: BrowserReader, options: { kind?: string; question?: string; signal?: AbortSignal; limit?: number; deadlineMs?: number } = {}): Promise<BrowserSearchResult> {
  const templates = platform.search ?? {};
  const kind = options.kind && templates[options.kind] ? options.kind : Object.keys(templates)[0];
  if (!kind) return { hits: [], provider: `chrome:${platform.id}`, label: `chrome (${platform.id})`, reason: `${platform.name} has no search page configured.`, injectionWarnings: [], receiptId: null };
  const page = await reader(fill(templates[kind]!, platformQuery(query, platform, options.question ?? query)), 'search', { signal: options.signal, deadlineMs: options.deadlineMs ?? SEARCH_READ_DEADLINE_MS });
  const hits = page.state === 'READ' ? parsePlatformSearch(page, platform).slice(0, Math.max(1, options.limit ?? 10)) : [];
  return { hits, provider: `chrome:${platform.id}`, label: `chrome (${platform.id} ${kind})`, ...(hits.length ? {} : { reason: emptyReason(page, `${platform.name} search`) }), injectionWarnings: page.injectionWarnings, receiptId: page.receiptId };
}

/** Which kind of platform search a question wants ("code that…" → code, "issue about…" → issues). */
export function platformSearchKind(question: string, platform: BrowserPlatform): string | undefined {
  const kinds = Object.keys(platform.search ?? {});
  const text = String(question ?? '');
  if (kinds.includes('code') && /\b(?:code|function|snippet|implementation|usage of|import(?:s|ed)?|calls?)\b/i.test(text) && !/\bopen[\s-]?source\b/i.test(text)) return 'code';
  if (kinds.includes('issues') && /\b(?:issues?|bugs?|pull\s*requests?|prs?)\b/i.test(text)) return 'issues';
  return kinds[0];
}

/** A page Chrome read, as an HTML document the grounding extractor can read like any fetched page. */
export function browserPageAsHtml(page: Pick<BrowserWebPage, 'title' | 'text'>): string {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const paragraphs = page.text.split(/\n+/).map((line) => line.trim()).filter(Boolean).map((line) => `<p>${esc(line)}</p>`).join('\n');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(page.title)}</title></head><body><main><article>\n${paragraphs}\n</article></main></body></html>`;
}

// Status codes that mean "not for an anonymous server fetch" (a sign-in wall, a bot wall, a rate limit) —
// exactly where the operator's signed-in Chrome sees the real page. A 404 or 500 is not retried.
const CHROME_RETRY_STATUS = new Set([401, 403, 407, 429, 451, 503, 999]);
export function chromeShouldRetry(outcome: FetchOutcome): outcome is FetchBlocked {
  return !outcome.ok && outcome.code === 'HTTP_ERROR' && CHROME_RETRY_STATUS.has(outcome.status ?? 0);
}

/**
 * A page fetcher that re-reads a page in the operator's Chrome when the server-side fetch hit a sign-in or bot
 * wall. Bounded: at most `maxReads` Chrome reads per turn, each only while the turn still has time for one.
 */
export function withChromePageFallback(
  fetcher: (url: string) => Promise<FetchOutcome>,
  reader: BrowserReader,
  options: { maxReads: number; deadlineAt: number; signal?: AbortSignal; onRead?: (page: BrowserWebPage) => void },
): (url: string) => Promise<FetchOutcome> {
  let left = options.maxReads;
  return async (url: string) => {
    const first = await fetcher(url);
    if (!chromeShouldRetry(first) || left <= 0 || options.signal?.aborted) return first;
    const budget = options.deadlineAt - Date.now() - 1_000;
    if (budget < 2_500) return first;
    left -= 1;
    const page = await reader(url, 'page', { signal: options.signal, deadlineMs: Math.min(9_000, budget) });
    options.onRead?.(page);
    if (page.state !== 'READ' || !page.text.trim()) {
      return { ...first, reason: `${first.reason} Chrome also could not read it: ${page.reason ?? 'the page had no readable text'}` };
    }
    const body = browserPageAsHtml(page);
    return { ok: true, url: page.url, requestedUrl: url, status: 200, contentType: 'text/html; charset=utf-8', body, truncated: false, redirectChain: [url, page.url].filter((u, i, all) => all.indexOf(u) === i), resolvedIp: 'signed-in-chrome', byteLength: Buffer.byteLength(body) };
  };
}
