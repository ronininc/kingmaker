// GROUNDED ANSWERS — answering from what was actually read, not from a template.
//
// The informational path went: deterministic check → detectTopic() → a hardcoded
// TOPIC_CONTENT entry. Nothing in it ever reached the internet. That is why a
// question about raising prices came back with generic reference text at high
// confidence: the answer was assembled from a static table that had never heard
// of the question.
//
// This module closes that. A question becomes: search → fetch → extract → rank
// the passages that actually address it → answer with the sources attached.
//
// ── WHY THIS CAN BEAT A BIGGER MODEL ─────────────────────────────────────────
//
// Solomon's local model is small, and it will not out-reason a frontier model.
// But a frontier model answers from memory and cannot tell you what a supplier's
// page says this morning. I can go and read it. On any question where the
// truth is published somewhere, reading beats recalling — so the answer is built
// from retrieved text with its sources, not generated and then decorated with
// citations after the fact.
//
// ── DETERMINISTIC SYNTHESIS ──────────────────────────────────────────────────
//
// Passage selection is keyword-scored, not model-generated. Per the compaction
// doctrine that keeps this identical on an 8GB laptop, and per the honesty
// doctrine: a quoted passage with a URL can be checked by the operator. A
// paragraph a 0.6B model wrote about the passage cannot.
//
// ── FAIL HONESTLY ────────────────────────────────────────────────────────────
//
// If the search returns nothing, or every page is unreadable, this returns
// NOT_GROUNDED with the reason. It NEVER falls back to a confident template —
// that silent fallback is the original defect.

import { fetchPublicPage, fetchPublicJson, type FetchOutcome } from '../runtime/native-web-fetch.js';
import { logger } from '../utils/logging.js';
import { wikipediaProvider, tavilyProvider, githubProvider, REPO_INTENT, type GetJson, type PostJson } from '../runtime/factual-retrieval-providers.js';
import { extractPage, detectInjectionAttempts } from '../runtime/web-page-extract.js';
import { noteGroundingPageRead } from '../runtime/evidence-read-cache.js';
import { EvidenceCache, ProviderPoliteness, describeAge, isCacheable } from './evidence-cache.js';
import { rankSources, describeSourceMix, assessSource } from './source-quality.js';
import { isCurrentFigureQuestion, officialFigureQuery, collapseDuplicatePassages, freshestFirst } from './answer-freshness.js';
import { detectModelRegistryQuestion, fetchModelRegistryPassages, type RegistryPassage } from './model-registry-source.js';
import { brandsOf, hasOfficialDocsHit, isOfficialDocs, isProductComparison, officialBrandOf, officialDocsQuery, officialPassageQualifies, officialPassageStrength, officialFigureStatements, nonProductTerms, preferOfficial } from './official-source.js';
import { fetchLocalService, resolveLocalSearchService } from '../runtime/local-service-fetch.js';
import { rememberLearnedAnswer, recallLearnedAnswer, forgetLearnedAnswer } from '../runtime/learned-search-store.js';
import { loadStaticModel, embed, similarity, type StaticModel } from './static-embedding.js';
import { join } from 'node:path';
import { getDataRoot } from '../utils/runtime-paths.js';
import { parseOsirisNewsItems } from '../runtime/osiris-news-parser.js';
import { answerAffinity, asksPresentRole } from './reasoning-scaffold.js';
import { subjectOfQuestion, findCanonicalArticle, attributeArticleOf, type CanonicalArticle } from './canonical-article.js';
import { parseSuperlativeAsk, superlativeRestatedQuery } from './superlative-question.js';
import { parseLatestEpisodeAsk, fetchLatestEpisodePassages, type EpisodePassage } from './latest-episode.js';
import { classifyResearchEffort, researchBudgetFor, createResearchMeter, settleResearchTurn, type ResearchBudget, type ResearchMeter, type ResearchTier } from './research-effort.js';
import { browserLane, chromePlatformSearch, chromeWebSearch, defaultBrowserReader, ownPlatformPage, platformOfQuestion, platformSearchKind, browserPlatforms, withChromePageFallback, type BrowserLane, type BrowserReader } from './browser-search.js';

export interface SearchHit {
  url: string;
  title: string;
  provider: string;
  /** Provider-supplied summary, used ONLY for the pre-fetch drift/relevance filter
   *  — never quoted as a passage. Additive: the scrape lane omits it. */
  snippet?: string;
  publishedAt?: string;
  publisherUrl?: string;
  /** The publisher ARTICLE this feed item points at, when the item itself carries it (a non-wrapper
   *  <link>, a description href, or a <source url> with a real path). Read directly — no wrapper fetch. */
  publisherArticleUrl?: string;
}

export interface GroundedPassage {
  text: string;
  url: string;
  title: string;
  /** How well this passage matches the question. */
  score: number;
  /** TRUE when this was found by searching for the case AGAINST, not for the
   *  question as asked. Confirmation bias lives in the difference. */
  fromCounterSearch?: boolean;
  /** TRUE when this passage was kept by the GRADED rung, not the strict answer
   *  floor: it is real, verbatim, attributed source text with some — but not
   *  ≥60% — coverage of the question. Only ever present on synthesized answers. */
  belowStrictFloor?: boolean;
  /** Provider timestamp for provenance comparison. Never inferred from fetch time. */
  publishedAt?: string;
  /** Discovery system that supplied the candidate; the linked publisher remains the source. */
  discoveredVia?: string;
}

export interface GroundedAnswer {
  grounded: true;
  query: string;
  /** Companies the read pages name with a ticker ("Nvidia (NVDA)", "(NYSE: AIR)"), by how many sources name them. */
  namedTickers?: NamedTicker[];
  passages: GroundedPassage[];
  sources: Array<{ url: string; title: string; publishedAt?: string; discoveredVia?: string }>;
  /** Instruction-shaped text found in fetched pages. Surfaced, never obeyed. */
  injectionWarnings: string[];
  /** Pages that were searched but could not be read, and why. */
  unread: Array<{ url: string; reason: string }>;
  searchProvider: string;
  /** Search-engine-shaped query compiled from the operator's full question. */
  compiledSearchQuery: string;
  searchKeywords: string[];
  /** Actual search queries issued, including reformulations. */
  searchQueries?: string[];
  /** The counter-queries actually issued. Empty means none were. */
  counterQueries: string[];
  /** Counter-search hits discarded as off-topic before fetching. */
  counterHitsRejected: number;
  /** What the evidence is actually made of. Empty when every source is solid. */
  sourceMix: string;
  /** TRUE only when a genuine counter-search ran. */
  searchedForCounterEvidence: boolean;
  /**
   * TRUE when this answer is grounded ONLY on search-result SUMMARIES — no page body was ever read
   * (the page-body pass yielded nothing, and the snippet fallback carried the answer). Every passage
   * is real, attributed, verbatim source text, so it is still grounded, but it is a SHALLOW read and
   * must not be presented as the full deep-read grounding a real page fetch earns. A TOP-LEVEL mirror
   * of the per-passage `belowStrictFloor` flag so consumers need not inspect every passage.
   */
  belowStrictFloor?: boolean;
  /** Set when this answer came from cache — with how old its evidence is. */
  servedFromCache?: { readAt: number; ageMs: number; description: string; tier: 'memory' | 'durable' };
  /** The proportional research budget this turn ran under and what it actually spent (research-effort.ts). */
  researchEffort?: ResearchEffortSummary;
  /** Said with the answer when research did not run through the operator's Chrome as his setting asks. */
  searchNote?: string;
}

export interface ResearchEffortSummary {
  tier: ResearchTier;
  reason: string;
  searches: number;
  discoveryRequests: number;
  reads: number;
  resolves: number;
  resolvesSaved: number;
  earlyExit: boolean;
  ms: number;
}

export interface UngroundedAnswer {
  grounded: false;
  query: string;
  /** Plain statement of why no grounded answer exists. Never a fake answer. */
  reason: string;
  unread: Array<{ url: string; reason: string }>;
  /** The searches actually issued, when the miss came AFTER a search — so the answer can say what was searched. */
  searchQueries?: string[];
  /** Candidate results the search returned before nothing in them addressed the question. */
  candidates?: number;
  researchEffort?: ResearchEffortSummary;
}

export type GroundingResult = GroundedAnswer | UngroundedAnswer;

// ── Search ───────────────────────────────────────────────────────────────────
// No API keys. These are the providers that actually answer a server-side fetch;
// most large engines bot-block one. Probed live before being chosen.

/** DuckDuckGo lite wraps results as //duckduckgo.com/l/?uddg=<encoded target>. */
export function decodeDuckDuckGoLink(href: string): string | null {
  const match = /[?&]uddg=([^&]+)/.exec(href);
  if (!match?.[1]) return null;
  try {
    const decoded = decodeURIComponent(match[1]);
    return /^https?:\/\//i.test(decoded) ? decoded : null;
  } catch {
    return null;
  }
}

function stripTags(value: string): string {
  return value.replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
}

/**
 * SearXNG's JSON API. Self-hosted metasearch: it queries Google, Bing, Brave and
 * others on the operator's behalf and merges the results, so it is unmetered and
 * needs no key. This is the only search lane that is not rate-limited by someone
 * else's business model.
 *
 * Requires `search.formats: [html, json]` in the SearXNG settings — without it
 * the service answers 403 to a JSON request, which is reported as such rather
 * than as an empty web.
 */
export { cleanSearchSnippet, PLACEHOLDER_SNIPPET } from './search-snippet.js';
import { cleanSearchSnippet } from './search-snippet.js';

export function parseSearxngResults(body: string, provider: string): SearchHit[] {
  try {
    const parsed = JSON.parse(body) as { results?: Array<{ url?: string; title?: string; content?: string }> };
    return (parsed.results ?? [])
      // `content` is the engine's own result summary. Kept as the hit snippet so it can
      // feed the pre-fetch relevance filter AND serve as the last-resort passage when the
      // page bodies cannot be read — it is never quoted as if it were fetched page text.
      .map((r) => ({ url: String(r?.url ?? '').trim(), title: String(r?.title ?? '').trim(), snippet: cleanSearchSnippet(r?.content), provider }))
      .filter((hit) => /^https?:\/\//i.test(hit.url) && hit.title.length > 0);
  } catch {
    return [];
  }
}

/** Search the operator's own SearXNG, when they are running one. */
export async function searchLocalSearxng(query: string, env?: NodeJS.ProcessEnv): Promise<{ hits: SearchHit[]; reason: string | null }> {
  const configured = resolveLocalSearchService(env);
  if (!configured.ok) return { hits: [], reason: configured.reason };
  const result = await fetchLocalService(`/search?q=${encodeURIComponent(query)}&format=json`, { env });
  if (!result.ok) {
    return {
      hits: [],
      reason: result.code === 'HTTP_ERROR'
        ? `${result.reason} If that is a 403, SearXNG needs "search.formats: [html, json]" in its settings.yml.`
        : result.reason,
    };
  }
  const hits = parseSearxngResults(result.body, 'searxng');
  return { hits, reason: hits.length === 0 ? 'SearXNG answered but returned no results for this query.' : null };
}

/** MediaWiki answers with JSON, so its titles become article URLs directly. */
export function parseWikipediaResults(body: string, provider: string): SearchHit[] {
  try {
    const parsed = JSON.parse(body) as { query?: { search?: Array<{ title?: string }> } };
    return (parsed.query?.search ?? [])
      .map((entry) => String(entry?.title ?? '').trim())
      .filter((title) => title.length > 0)
      .map((title) => ({
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(title.replace(/\s+/g, '_'))}`,
        title,
        provider,
      }));
  } catch {
    return [];
  }
}

/** A feed-embedded URL that IS a publisher article: not a Google/Bing wrapper, not page scaffolding, not
 *  a bare homepage (a Google News <source url> is usually just the site root — reading it answers nothing).
 *  A Bing click-through carrying the article in its `url=` parameter is unwrapped. */
export function publisherArticleUrlOf(raw: string): string | null {
  let candidate = String(raw ?? '').trim();
  try {
    let u = new URL(candidate);
    if (/(^|\.)bing\.com$/i.test(u.hostname)) {
      const inner = u.searchParams.get('url');
      if (!inner) return null;
      candidate = inner;
      u = new URL(candidate);
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (GOOGLE_SCAFFOLD_HOST.test(u.hostname) || ASSET_URL.test(candidate)) return null;
    if (u.pathname.replace(/\/+$/, '').length <= 1) return null;
    return candidate;
  } catch {
    return null;
  }
}

/** Structured RSS avoids the brittle search-result HTML/bot-challenge seam. */
export function parseRssResults(body: string, provider: string): SearchHit[] {
  const decode = (value: string) => value
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').trim();
  const hits: SearchHit[] = [];
  for (const item of body.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = item[1] ?? '';
    const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(block)?.[1] ?? '').replace(/<[^>]+>/g, '').trim();
    const url = decode(/<link[^>]*>([\s\S]*?)<\/link>/i.exec(block)?.[1] ?? '').trim();
    const date = Date.parse(decode(/<pubDate[^>]*>([\s\S]*?)<\/pubDate>/i.exec(block)?.[1] ?? ''));
    const publisherUrl = decode(/<source\b[^>]*url=["']([^"']+)["']/i.exec(block)?.[1] ?? '');
    // The publisher article, when the item itself names it: its own <link> (Bing), an href in its
    // description, or a <source url> that has a real path. A Google News item usually carries only
    // the wrapper + the site root, and then this stays empty and the wrapper is resolved (budgeted).
    const description = decode(/<description[^>]*>([\s\S]*?)<\/description>/i.exec(block)?.[1] ?? '');
    const descriptionHrefs = [...description.matchAll(/href=["']([^"']+)["']/gi)].map((m) => decode(m[1] ?? ''));
    const publisherArticleUrl = [url, ...descriptionHrefs, publisherUrl].map(publisherArticleUrlOf).find((u): u is string => !!u);
    if (title.length >= 8 && /^https?:\/\//i.test(url)) hits.push({ title, url, provider,
      ...(Number.isFinite(date) ? { publishedAt: new Date(date).toISOString() } : {}),
      ...(/^https?:\/\//i.test(publisherUrl) ? { publisherUrl } : {}),
      ...(publisherArticleUrl ? { publisherArticleUrl } : {}),
    });
  }
  return hits;
}

/** Result links from a search page, per provider. */
export function parseSearchResults(html: string, provider: string): SearchHit[] {
  const hits: SearchHit[] = [];
  const seen = new Set<string>();
  const anchors = html.matchAll(/<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]{0,200}?)<\/a>/gi);
  for (const match of anchors) {
    const href = match[1] ?? '';
    const title = stripTags(match[2] ?? '');
    let url: string | null = null;

    if (href.includes('uddg=')) url = decodeDuckDuckGoLink(href);
    else if (/^https?:\/\//i.test(href)) url = href;
    if (!url) continue;

    // Drop the engine's own navigation — it is never an answer to the question.
    const host = (() => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return ''; } })();
    if (!host) continue;
    if (/(?:duckduckgo|mojeek|marginalia|wikipedia\.org\/wiki\/Main_Page|startpage|searx)/i.test(host) && !/wikipedia\.org$/i.test(host)) continue;
    if (/^(?:about|blog|community|buttondown)\./i.test(host)) continue;
    if (/github\.com\/MarginaliaSearch/i.test(url)) continue;
    if (!title || title.length < 8) continue;
    if (seen.has(url)) continue;

    seen.add(url);
    hits.push({ url, title, provider });
  }
  return hits;
}

export interface SearchOptions {
  fetcher?: (url: string) => Promise<FetchOutcome>;
  limit?: number;
  env?: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  /** Preserve the original relative-time window after keyword compilation. */
  newsQuestion?: string;
  /** Injectable POST transport for the factual (Tavily) lane. Defaults to the
   *  DNS-pinned fetchPublicJson; tests inject a mock so no network is touched. */
  postJson?: PostJson;
  /**
   * True when the query names a specific real-world ENTITY rather than asking a general
   * question. An entity lookup must never be satisfied by the factual lane alone — see the
   * short-circuit below.
   */
  entityLookup?: boolean;
  /** Proportional research (research-effort.ts): at most this many distinct news queries. */
  maxQueries?: number;
  /** SIMPLE effort: discovery feeds beyond the one query (OSIRIS, Bing) run only as a REPLACEMENT when
   *  that query produced nothing usable — never in parallel as extra fan-out. */
  lean?: boolean;
  /** The tenant this search runs for: the Chrome lane searches in THAT tenant's connected Chrome. */
  tenantId?: string;
  /** The Chrome lane (browser-search.ts). Absent: the live connector for `tenantId` on a real run (no injected
   *  fetcher); null: never. Tests inject a lane + reader. */
  browser?: ChromeSearchLane | null;
}

/** The operator's Chrome as a search source: whether it is usable, and how to read a page in it. */
export interface ChromeSearchLane { lane: BrowserLane; reader: BrowserReader }

const QUERY_FILLER = new Set(['a','an','and','are','as','at','be','can','could','do','does','for','from','happen','happened','happend','hapened','happned','how','i','in','is','it','me','my','of','on','or','our','please','should','tell','that','the','this','to','was','we','what','when','where','which','who','why','will','with','would','you','your',
  // Research-instruction words describe HOW to answer, not WHAT the answer is about. "research the
  // best-reviewed taco shops in Mesa AZ and cite the sources" made 'research' the anchor term, so every
  // real review page (none titled "research") was discarded before fetch, and 'cite'/'sources' held
  // passage coverage under the floor.
  'research','researching','cite','citing','citation','citations','source','sources']);
// Profanity/vulgarity must NEVER become a search keyword or a relevance term. A frustrated
// operator ("what the fuck, show me the articles, not my fucking video generator") had "fuck"/
// "fucking" turned into the SEARCH TOPIC, so the web returned adult/sex results and Solomon
// "grounded" an answer on a Bible-sex article and a study about sex-specific pathways. Stripped
// from both the compiled query (compileSearchQuery) and the relevance terms (queryTerms).
const PROFANITY = new Set(['fuck','fucking','fucked','fucker','motherfucker','shit','shitty','bullshit','bitch','damn','goddamn','dammit','ass','asshole','crap','dick','piss','pissed','cunt','bastard','hell','wtf','stfu']);
// Wake word + greeting vocatives. "Hey Solomon, what happened in AI this week" leaked the wake
// word into the query, which then matched Evan SOLOMON (a politician) and grounded the answer on
// him instead of AI news. The assistant's own name and the address vocatives are never the topic.
const WAKE_VOCATIVE = new Set(['hey','hi','hello','yo','ok','okay','sol','solomon','assistant','kingmaker']);

// A query the web cannot answer: ambient noise or a stray fragment, not a real question. Two signals —
// (1) repeated-token garble ("buh buh buh buh" => 1 distinct / 4 = 0.25), and (2) NOTHING left once filler,
// profanity, and wake vocatives are removed ("you", "it", "hey solomon"). This guards the SHARED reach-out
// (searchWeb + groundAnswer) so NO caller — the /turn informational lane, the /evaluate decision lane, or any
// future path — can spend a 30s multi-engine search on a fragment (the live "you" -> etymonline/bing/ddg
// dive). It deliberately does NOT reject a short CONTENT term ("MMA", "NVIDIA"): those are not filler, so they
// survive and reach out normally.
export function isUnsearchableQuery(query: string): boolean {
  const words = String(query ?? '').toLowerCase().match(/[a-z0-9']+/g) ?? [];
  if (words.length === 0) return true;
  if (words.length >= 2 && new Set(words).size / words.length <= 0.34) return true;
  const content = words.filter((w) => !QUERY_FILLER.has(w) && !PROFANITY.has(w) && !WAKE_VOCATIVE.has(w));
  return content.length === 0;
}
function isNoiseToken(token: string): boolean {
  const t = token.toLowerCase();
  return QUERY_FILLER.has(t) || PROFANITY.has(t) || WAKE_VOCATIVE.has(t);
}
// Time-relative framing ("this week", "latest", "today") sets FRESHNESS — already carried into
// the SEARCH query by compileSearchQuery. It must NEVER become a TOPICAL relevance term:
// requiring the word "week" on a page made every recent-news query reject its own on-topic
// results. Stripped here so the relevance gate keys on the SUBJECT ("ai"), not the clock.
const TEMPORAL_FILLER = new Set([
  'today','tonight','yesterday','tomorrow','week','weekly','weeks','month','monthly','months',
  'year','yearly','years','day','days','now','currently','current','recent','recently','lately',
  'latest','newest','ago','soon','upcoming','update','updates','news','happening',
]);
// NEWS SET PHRASES. "the news cycle", "a news roundup", "current affairs", "the biggest stories" name the
// NEWS ITSELF — they are never a topic. Tokenized word by word, "news cycle" left "cycle" as the subject:
// "tell me what happened in the news cycle this week" searched "cycle news after:… before:…" and grounded
// a weekly digest on bicycling stories (live 2026-10-06). Each set phrase collapses to the bare word "news"
// BEFORE any tokenizing, so the subject extractor, the compiled query, the news plan and the relevance gate
// all see the same subjectless general digest. A topic stays a topic ("AI news cycle" keeps "ai").
const NEWS_SET_PHRASES: RegExp[] = [
  /\bnews[\s-]+cycles?\b/gi,
  /\bnews[\s-]+(?:round[\s-]?ups?|recaps?|digests?|summar(?:y|ies)|run[\s-]?downs?|briefings?|wrap[\s-]?ups?|highlights)\b/gi,
  /\b(?:round[\s-]?up|recap|digest|summary|run[\s-]?down|wrap[\s-]?up)\s+of\s+(?:the\s+|this\s+week'?s\s+|today'?s\s+|the\s+week'?s\s+)?news\b/gi,
  /\bcurrent\s+affairs\b/gi,
  /\b(?:the\s+)?(?:biggest|big|major|main)\s+(?:news\s+)?(?:stories|headlines)\b/gi,
];
export function normalizeNewsSetPhrases(text: string): string {
  let out = String(text ?? '');
  for (const phrase of NEWS_SET_PHRASES) out = out.replace(phrase, 'news');
  return out;
}

// Whole words only: an unbounded "\brepo" matched "report", so "give me a report on which stocks…" searched
// "… official GitHub" and every hit was a code repository (live 2026-10-07). A market or business forecast is not
// the weather.
const SEARCH_EXPANSIONS: Array<{ match: RegExp; skip?: RegExp; terms: string[] }> = [
  { match: /\b(?:price|prices|pricing|cost|costs)\b/i, terms: ['price', 'pricing', 'cost'] },
  // "open source" alone describes the software, not where to look: "open source website builder tools" + "official
  // GitHub" buried the tool round-ups under random repos. GitHub is added only when GitHub/repos are asked for.
  { match: /\b(?:repos?|repositor(?:y|ies)|source\s+code|github)\b/i, terms: ['official', 'GitHub'] },
  { match: /\b(?:release|releases|version|upgrade|update)\b/i, terms: ['latest', 'release'] },
  { match: /\b(?:weather|forecast|temperature|rain|radar)\b/i, skip: /\b(?:stocks?|shares|markets?|earnings|revenue|sales|demand|econom\w*|inflation|crypto|bitcoin|rates?|prices?|gdp|jobs)\b/i, terms: ['weather', 'forecast', 'radar'] },
  { match: /\b(?:security|vulnerability|attack|exploit)\b/i, terms: ['security', 'advisory', 'CVE'] },
];
const AUTHORITATIVE_DOMAIN_HINTS: Array<{ match: RegExp; query: string }> = [
  { match: /\bblender\b/i, query: 'site:docs.blender.org OR site:blender.org' },
  { match: /\bgodot\b/i, query: 'site:docs.godotengine.org OR site:godotengine.org' },
  { match: /\bopenaleph\b/i, query: 'site:docs.openaleph.org OR site:github.com/openaleph' },
  { match: /\bltx(?:-video)?\b/i, query: 'site:github.com/Lightricks/LTX-Video' },
  { match: /\bcogvideox\b/i, query: 'site:github.com/THUDM/CogVideo' },
];

/** Compile natural speech into syntax shared by Google-like engines and SearXNG. */
// "give me a report on X", "write a breakdown of X", "can you put together an analysis of X": the framing is how he
// asks, not what about (live 2026-10-07: "give report stocks most likely bullish…" searched the framing, found nothing).
// Only a LEADING framing clause goes; "the latest jobs report" keeps its report.
const REQUEST_FRAMING = /^(?:(?:hey\s+)?(?:solomon|ghost|sol\s+ghost)[,\s]+)?(?:(?:can|could|would)\s+you\s+|please\s+|i\s+(?:need|want)\s+(?:you\s+to\s+)?)?(?:give|get|write|make|prepare|put\s+together|create|pull|draft|do|run)\s+(?:me\s+|us\s+)?(?:a\s+|an\s+|the\s+|some\s+)?(?:quick\s+|short\s+|full\s+|detailed\s+|deep\s+|thorough\s+|brief\s+)?(?:report|rundown|run-down|breakdown|break-down|overview|analysis|summary|brief|briefing|write-?up|deep\s+dive|research)\s+(?:on|about|of|for|into|regarding)\s+/i;

const UPSIDE = /\b(?:bullish|bull|rise|rising|rally|rallies|gain|gains|upside|outperform\w*|soar\w*|climb\w*)\b/i;
const DOWNSIDE = /\b(?:bearish|bear|fall|falling|drop|dropping|decline|declining|downside|crash\w*|correction|underperform\w*|sell-?off|plunge\w*|tumble\w*)\b/i;
/**
 * Pure: the downside search for a question that asks about both directions ("bullish or fall", "rise or drop"), or null.
 * The subject is the question's own terms without the direction words; the search names the other side's vocabulary.
 */
export function twoSidedOutlookQuery(question: string, year: number = new Date().getFullYear()): string | null {
  const q = stripRequestFraming(String(question ?? ''));
  if (!UPSIDE.test(q) || !DOWNSIDE.test(q)) return null;
  const subject = queryTerms(q).filter((t) => !UPSIDE.test(t) && !DOWNSIDE.test(t)).slice(0, 4);
  // "bearish" pulls dictionary pages ("what is a bear market"); "correction outlook <year>" pulls current outlooks.
  return subject.length ? `${subject.join(' ')} downside risk correction outlook ${year}` : null;
}

export interface NamedTicker { name: string; ticker: string; sources: number; urls: string[] }
// Parenthesised capitals that are not tickers.
const NOT_TICKERS = new Set(['AI', 'ETF', 'ETFS', 'EPS', 'IPO', 'GDP', 'CEO', 'CFO', 'COO', 'CTO', 'US', 'USA', 'UK', 'EU', 'SEC', 'FDA', 'FED', 'FOMC', 'EV', 'EVS', 'ROI', 'YTD', 'ESG', 'REIT', 'REITS', 'NYSE', 'NASDAQ', 'AMEX', 'CPI', 'PCE', 'PPI', 'ATH', 'P', 'E', 'Q', 'TTM', 'FY', 'API', 'AUM', 'NAV', 'IRA', 'ROE', 'EBITDA', 'FCF', 'LLC', 'INC', 'LTD', 'NA', 'TBD', 'FAQ', 'PDF', 'NYC', 'OPEC', 'IMF', 'WHO', 'GPU', 'GPUS', 'CPU', 'SAAS', 'LLM', 'LLMS']);
const TICKER_MENTION = /((?:[A-Z][A-Za-z0-9&'.\-]*\s){0,4}[A-Z][A-Za-z0-9&'.\-]*)\s*\((?:(NYSE|NASDAQ|Nasdaq|NYSE American|NYSEARCA|AMEX|OTC|TSX)\s*:\s*)?([A-Z]{1,5}(?:\.[A-Z])?)\)/g;
// "Bureau of Labor Statistics (BLS)", "Institute for Supply Management (ISM)", "Ned Davis Research (NDR)", "Europe,
// Australasia, Far East (EAFE)": an institution's initials, not a stock (live 2026-10-08). A company whose ticker spells
// its initials ("Advanced Micro Devices (AMD)", "General Motors (GM)") is kept: its name does not end institutionally.
const INSTITUTIONAL = /^(?:statistics|management|research|institute|association|administration|agency|commission|committee|index|indices|survey|council|board|office|bureau|department|university|organi[sz]ation|union|reserve|authority|foundation|cent(?:er|re)|program(?:me)?|act|east|west|asia|europe|pacific|americas|economics|analysis)$/i;
function organisationAcronym(name: string, ticker: string): boolean {
  const words = name.split(/\s+/).filter((w) => /^[A-Z]/.test(w));
  const initials = words.map((w) => w[0]).join('').toUpperCase();
  const spellsInitials = initials.length >= 2 && (ticker === initials || ticker.endsWith(initials));
  return spellsInitials && INSTITUTIONAL.test(words[words.length - 1] ?? '');
}

/** Pure: the companies a text names with a ticker. A bare "(XYZ)" needs 2+ letters and a capitalised name before it. */
export function namedTickers(text: string): Array<{ name: string; ticker: string }> {
  const out: Array<{ name: string; ticker: string }> = [];
  for (const m of String(text ?? '').matchAll(TICKER_MENTION)) {
    const exchange = m[2]; const ticker = m[3]!;
    if (NOT_TICKERS.has(ticker) || (!exchange && ticker.length < 2)) continue;
    const name = m[1]!.trim().replace(/^(?:The|And|Or|Of|Shares|Stock|Stocks|Like|Including|Such|As|Buy|Sell|Own|With|From|For|In|On|At)\s+/g, '').trim();
    if (!name || name.length > 40 || name.toUpperCase() === ticker) continue;
    if (!exchange && organisationAcronym(name, ticker)) continue;
    out.push({ name, ticker });
  }
  return out;
}
/** Pure: mentions across pages → tickers by how many distinct pages name them, most-named first, at most `max`. */
export function aggregateTickers(mentions: Array<{ name: string; ticker: string; url: string }>, max = 12): NamedTicker[] {
  const by = new Map<string, { names: Map<string, number>; urls: string[] }>();
  for (const m of mentions) {
    const e = by.get(m.ticker) ?? { names: new Map<string, number>(), urls: [] as string[] };
    e.names.set(m.name, (e.names.get(m.name) ?? 0) + 1);
    if (!e.urls.includes(m.url)) e.urls.push(m.url);
    by.set(m.ticker, e);
  }
  return [...by.entries()]
    .map(([ticker, e]) => ({ ticker, name: [...e.names.entries()].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]![0], sources: e.urls.length, urls: e.urls }))
    .sort((a, b) => b.sources - a.sources)
    .slice(0, max);
}

/** The question without its request framing (see REQUEST_FRAMING). Pure. */
export function stripRequestFraming(text: string): string {
  const t = String(text ?? '').trim();
  const stripped = t.replace(REQUEST_FRAMING, '').trim();
  return stripped.length >= 3 ? stripped : t;
}

export function compileSearchQuery(question: string): { query: string; keywords: string[]; mappings: string[] } {
  const original = normalizeNewsSetPhrases(String(question || '').trim());
  const phrases = [...original.matchAll(/["“]([^"”]{2,80})["”]/g)].map((match) => `"${match[1]!.trim()}"`);
  // A "latest episode of <show>" ask is searched as the show's episode listing (latest-episode.ts), not as
  // the bag of words it was spoken in — "happend PBDs" found nothing about the PBD Podcast.
  const planned = parseLatestEpisodeAsk(original)?.query ?? stripRequestFraming(original);
  // Sentence punctuation is not part of a token: "this week." kept "week." as a KEYWORD (the temporal-filler
  // check never matched it with its period), and the compiled news query read "cycle week. news". Internal
  // dots, plus and hash survive ("node.js", "c++", "c#").
  // "open source" is one term: split, "source" is filler and the search read "open tools" (live 2026-10-09).
  // A relative year is searched as the year it means: "who won the Super Bowl last year" searched the words "won …
  // last year" and read the South Korean won and three dictionaries (live, 2026-10-18).
  const thisYear = new Date().getFullYear();
  const dated = planned.replace(/\blast\s+year(?:'s)?\b/gi, String(thisYear - 1)).replace(/\bthis\s+year(?:'s)?\b/gi, String(thisYear));
  const tokens = (dated.replace(/\bopen[\s-]+source\b/gi, 'open-source').match(/[A-Za-z0-9][A-Za-z0-9.+#/-]*/g) ?? [])
    .map((token) => token.replace(/[./-]+$/, ''))
    .filter(Boolean);
  const news = isRecentNewsRequest(original);
  const keywords = [...new Set(tokens.filter((token) => token.length > 1 && !isNoiseToken(token)
    && !(news && TEMPORAL_FILLER.has(token.toLowerCase()))))].slice(0, 24);
  const mapped: string[] = [];
  // Expansions follow what is asked about, never how it was asked ("give me a report on …").
  for (const rule of SEARCH_EXPANSIONS) if (rule.match.test(planned) && !rule.skip?.test(planned)) mapped.push(...rule.terms);
  const domainHints = AUTHORITATIVE_DOMAIN_HINTS.filter((rule) => rule.match.test(original)).map((rule) => rule.query);
  // Preserve time intent in the compiled query. Search-provider selection runs
  // against this compiled form; dropping "this" as filler turned "what happened
  // in AI this week" into "AI week", so the Google News lane never activated.
  const weeklyNews = news;
  const freshness = weeklyNews
    ? ['news', String(new Date().getFullYear())]
    : /\b(?:latest|current|today|recent|newest|this year|now)\b/i.test(original)
      ? [String(new Date().getFullYear())]
      : [];
  const query = [...phrases, ...keywords, ...mapped, ...freshness, ...domainHints]
    .filter((value, index, values) => values.findIndex((other) => other.toLowerCase() === value.toLowerCase()) === index)
    .join(' ').trim();
  return { query: query || original, keywords: keywords.map((token) => token.toLowerCase()), mappings: [...new Set([...mapped, ...domainHints, ...freshness])] };
}

/**
 * Providers that genuinely answer a server-side request, in order of usefulness.
 *
 * Measured, not assumed. DuckDuckGo lite answers 202 with a bot-challenge page
 * and ZERO results; Mojeek answers 200 with navigation only. Both are soft
 * blocks — a deliberate access decision by those operators, which is theirs to
 * make. They stay in the list because they may serve us again, but they are no
 * longer relied on. Marginalia at search.marginalia.nu returns real results
 * (48 hits, real trade sources); old-search.marginalia.nu, which this used to
 * call, is dead and returns a 1KB stub. That single wrong hostname was the
 * largest cause of poor retrieval.
 */
const SEARCH_PROVIDERS: Array<{ name: string; url: (q: string) => string; json?: boolean; rss?: boolean; onlyWhen?: RegExp }> = [
  // These return structured results without a membership or API key. They are
  // fast on the target Mac and do not confuse a CAPTCHA page with evidence.
  // Current-event questions use Google News first. Its RSS response is itself a
  // live headline surface, allowing evidence to render after one request rather
  // than spending the voice deadline scraping several result pages.
  { name: 'google-news-rss', url: (q) => `https://news.google.com/rss/search?q=${encodeURIComponent(`${q} when:7d`)}&hl=en-US&gl=US&ceid=US:en`, rss: true, onlyWhen: /\bnews|latest|recent|today|this\s+week|current\s+events?\b/i },
  { name: 'bing-rss', url: (q) => `https://www.bing.com/search?format=rss&q=${encodeURIComponent(q)}`, rss: true },
  { name: 'marginalia', url: (q) => `https://search.marginalia.nu/search?query=${encodeURIComponent(q)}` },
  { name: 'duckduckgo-lite', url: (q) => `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(q)}` },
  { name: 'mojeek', url: (q) => `https://www.mojeek.com/search?q=${encodeURIComponent(q)}` },
  // NOTE: the Wikipedia entry was removed here — it is superseded by the keyless
  // factual lane (wikipediaProvider) that now runs AHEAD of this scrape loop and
  // captures the snippet too. Leaving it here would duplicate the lane at lower
  // quality (title-only, buried last). `json`/parseWikipediaResults stay in place
  // for any future JSON provider and for the exported parser's tests.
];

/** Did the provider actually throttle or block us, as opposed to merely failing? */
export function isThrottleSignal(result: { ok: false; code: string; status?: number }): boolean {
  if (result.status === 429) return true;                 // explicit rate limit
  if (result.status === 403 || result.status === 401) return true; // blocked
  // A 404, a 500, a DNS hiccup or a timeout is a failure, not a refusal.
  return false;
}

const NEWS_BRIEFING_SUBJECTS = new Set(['news', 'headline', 'headlines', 'breaking', 'current', 'event', 'events', 'top', 'latest', 'briefing', 'story', 'stories', 'update', 'updates', 'world', 'happening']);

/**
 * A GENERAL news briefing — "what's the news", "news of the week", "current events", "top headlines" —
 * asks for the top news with NO topic of its own. queryTerms strips stopwords and temporal fillers,
 * leaving the SUBJECT of the ask, so a briefing reduces to only news-words while a TOPIC news query keeps
 * its topic ("latest AI news this week" -> ["ai"]). This gates the top-stories lane; a topic query stays
 * on the normal keyword path, which is the right retrieval for it.
 */
export function isGeneralNewsBriefing(query: string): boolean {
  if (!/\bnews\b|\bheadlines?\b|\bcurrent\s+events?\b/i.test(normalizeNewsSetPhrases(query))) return false;
  const subject = queryTerms(query);
  return subject.every((term) => NEWS_BRIEFING_SUBJECTS.has(term));
}

/** Current reporting is a retrieval task, not a business-advice prompt. */
export function isRecentNewsRequest(rawQuery: string): boolean {
  const query = normalizeNewsSetPhrases(rawQuery);
  // Explicit historical years must keep the ordinary historical-research path.
  if (/\b20\d\d\b/.test(query) && !query.includes(String(new Date().getFullYear()))) return false;
  return /\b(news|headlines?|current events)\b|\b(?:latest|recent) (?:developments|coverage|stories)\b/i.test(query)
    || (/\b(?:what (?:has )?happened|what'?s happening|what is happening)\b/i.test(query)
      && /\b(?:this week|last week|past week|today|yesterday|recently|last 7 days)\b/i.test(query));
}

/**
 * The SUBJECT of a news ask: what the reporting must be about. Empty for a general digest ("what happened in
 * the news cycle this week", "top headlines today") — a digest has no subject keyword, so the plan searches the
 * period's top reporting and the relevance gate has no topic to demand. Never a news word, a set-phrase
 * fragment, a clock word or the wake word.
 */
// How a news ask is PHRASED, never what it is about: "give me a news roundup", "what's going on in current
// affairs", "catch me up on the news". Filtered from the news subject only (a general search keeps them).
const NEWS_FRAMING_WORDS = new Set(['give', 'giving', 'go', 'going', 'goes', 'show', 'get', 'got', 'catch', 'fill', 'brief', 'hear', 'heard', 'know', 'need', 'want', 'read', 'say', 'said', 'up', 'us', 'everything', 'anything', 'something', 'stuff', 'things', 'thing', 'around', 'last', 'past', '7']);
export function newsSubjectTerms(question: string): string[] {
  return queryTerms(question).filter(t => !NEWS_BRIEFING_SUBJECTS.has(t) && !NEWS_FRAMING_WORDS.has(t) && !/^\d{4}$/.test(t));
}

export function buildNewsSearchPlan(question: string, now = new Date()) {
  const until = now.getTime();
  const since = new Date(until - 7 * 86_400_000);
  if (/\btoday\b/i.test(question)) since.setTime(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime());
  let end = until;
  if (/\byesterday\b/i.test(question)) {
    end = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    since.setTime(end - 86_400_000);
  } else if (/\blast week\b/i.test(question)) {
    const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    monday.setDate(monday.getDate() - (monday.getDay() + 6) % 7);
    end = monday.getTime(); since.setTime(end - 7 * 86_400_000);
  }
  const terms = newsSubjectTerms(question);
  const subject = terms.join(' ') || 'world';
  const finance = terms.length === 1 && /^(finance|financial)$/.test(terms[0]!);
  const topics = finance ? ['financial markets economy', 'stocks bonds central banks'] : [subject, `${subject} major developments`];
  const startDate = since.toISOString().slice(0, 10);
  const endDate = new Date(end + 86_400_000).toISOString().slice(0, 10);
  return { since: since.getTime(), until: end, terms,
    queries: topics.map(topic => `${topic} news after:${startDate} before:${endDate}`) };
}

/** Date and topic checks run before admitting a current-news result. No fail-open on zero matches. */
export function acceptsNewsHit(hit: SearchHit, plan: ReturnType<typeof buildNewsSearchPlan>): boolean {
  const published = Date.parse(hit.publishedAt ?? '');
  if (!Number.isFinite(published) || published < plan.since || published > plan.until) return false;
  // Event listings are not reporting about the requested period, even if crawled recently.
  if (/\/(?:events?|conferences?)\//i.test(hit.url)) return false;
  if (/\b(?:week ahead|next week|what to (?:watch|look out for)|upcoming|economic calendar)\b/i.test(hit.title)) return false;
  if (detectInjectionAttempts(`${hit.title} ${hit.snippet ?? ''}`).length > 0) return false;
  return plan.terms.length === 0 || termCoverage(`${hit.title} ${hit.snippet ?? ''}`, plan.terms) >= 0.5;
}

async function searchRecentNews(question: string, options: SearchOptions) {
  const plan = buildNewsSearchPlan(question);
  const fetcher = options.fetcher ?? ((url: string) => fetchPublicPage(url, { reason: 'current news search', signal: options.signal, policy: { timeoutMs: 4_000 } }));
  const tried: string[] = [];
  const queries: string[] = [];
  const pool: SearchHit[] = [];
  // These are independent discovery reads. Run them together so an interactive
  // answer does not burn its entire wall clock waiting for search A, search B,
  // then OSIRIS before it can follow any source. The number and quality gates are
  // unchanged; this removes serial network idle time and uses negligible CPU.
  // PROPORTIONAL RESEARCH: a SIMPLE ask sends ONE query (maxQueries) and consults OSIRIS / Bing only
  // as a replacement when that query produced nothing usable (lean). STANDARD/DEEP keep the parallel
  // discovery below. research-effort.ts.
  const planQueries = plan.queries.slice(0, Math.max(1, options.maxQueries ?? plan.queries.length));
  const lean = options.lean === true;
  const googleAllowed = !options.signal?.aborted && !politeness.isBlocked('google-news-rss');
  // A GENERAL DIGEST ("what happened in the news cycle this week") has no subject, so its answer is the
  // period's TOP STORIES — Google News's curated top-stories feed — not a keyword search: the generic
  // "world news" search matched the words themselves ("World News Day" at a preschool). The feed leads the
  // pool under the same date gate; the keyword search still runs beside it, and a SIMPLE ask only runs it
  // when the feed admitted nothing for the period (a "last week" digest falls through to the dated search).
  const digest = plan.terms.length === 0;
  const topStoriesJob = digest && googleAllowed ? (async () => {
    tried.push('google-news-top-stories');
    politeness.recordCall('google-news-rss');
    return fetchCandidate(fetcher, 'https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en');
  })() : null;
  const admitTopStories = (result: Awaited<ReturnType<typeof fetchCandidate>> | null) => {
    if (!result) return;
    const parsed = result.ok ? parseRssResults(result.body, 'google-news-rss') : [];
    const accepted = parsed.filter(hit => acceptsNewsHit(hit, plan));
    pool.push(...accepted);
    if (result.ok) politeness.recordSuccess('google-news-rss');
    else if (isThrottleSignal(result)) politeness.recordRejection('google-news-rss');
    logger.info('news-research', 'Read the top-stories feed for a general digest', { found: parsed.length, accepted: accepted.length });
  };
  if (lean && topStoriesJob) admitTopStories(await topStoriesJob);
  const searchNeeded = !(lean && pool.length > 0);
  const googleJobs = googleAllowed && searchNeeded ? planQueries.map(async (query) => {
    tried.push('google-news-rss'); queries.push(query);
    politeness.recordCall('google-news-rss');
    const result = await fetchCandidate(fetcher, `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`);
    return { query, result };
  }) : [];
  // OSIRIS's /api/news route is the article/OSINT feed. /api/live-news is only a
  // directory of 24/7 video streams and cannot answer a textual research query.
  // Treat OSIRIS as DISCOVERY: its description helps topic/date filtering, but
  // the linked record must still be fetched by groundAnswer before it becomes
  // deep evidence. A blocked OSIRIS endpoint fails soft and the ordinary news
  // providers continue.
  const runOsiris = () => (async () => {
    tried.push('osiris-news');
    return fetchCandidate(fetcher, 'https://osirisai.live/api/news');
  })();
  const osirisJob = !lean && !options.signal?.aborted ? runOsiris() : Promise.resolve(null);
  const [googleResults, parallelOsiris, parallelTopStories] = await Promise.all([Promise.all(googleJobs), osirisJob, !lean && topStoriesJob ? topStoriesJob : Promise.resolve(null)]);
  admitTopStories(parallelTopStories);
  for (const { query, result } of googleResults) {
    const parsed = result.ok ? parseRssResults(result.body, 'google-news-rss') : [];
    const accepted = parsed.filter(hit => acceptsNewsHit(hit, plan));
    pool.push(...accepted);
    if (result.ok) politeness.recordSuccess('google-news-rss');
    else if (isThrottleSignal(result)) politeness.recordRejection('google-news-rss');
    logger.info('news-research', 'Searched recent reporting', { query, found: parsed.length, accepted: accepted.length });
  }
  const osirisResult = lean
    ? (pool.length === 0 && !options.signal?.aborted ? await runOsiris() : null)
    : parallelOsiris;
  if (osirisResult?.ok) {
      let parsed: ReturnType<typeof parseOsirisNewsItems> = [];
      try { parsed = parseOsirisNewsItems(JSON.parse(osirisResult.body)); } catch { parsed = []; }
      const accepted = parsed
        .map(item => ({ url:item.url, title:item.title, snippet:item.description, publishedAt:item.publishedAt, provider:'osiris-news' } as SearchHit))
        .filter(hit => acceptsNewsHit(hit, plan));
      pool.push(...accepted);
      logger.info('news-research', 'Checked OSIRIS article discovery', { found:parsed.length, accepted:accepted.length });
  }
  // Independent provider fallback, still requiring dated reporting rather than a matching event name.
  // Lean (SIMPLE) runs it only when nothing at all was found — a replacement, not extra breadth.
  if ((lean ? pool.length === 0 : pool.length < 3) && !options.signal?.aborted && !politeness.isBlocked('bing-rss')) {
    const query = planQueries[0]!;
    tried.push('bing-rss'); queries.push(query);
    politeness.recordCall('bing-rss');
    const result = await fetchCandidate(fetcher, `https://www.bing.com/search?format=rss&q=${encodeURIComponent(query)}`);
    const parsed = result.ok ? parseRssResults(result.body, 'bing-rss') : [];
    const accepted = parsed.filter(hit => acceptsNewsHit(hit, plan));
    pool.push(...accepted);
    if (result.ok) politeness.recordSuccess('bing-rss');
    else if (isThrottleSignal(result)) politeness.recordRejection('bing-rss');
    logger.info('news-research', 'Checked another news provider', { query, found: parsed.length, accepted: accepted.length });
  }
  const seen = new Set<string>();
  const unique = pool.filter(hit => {
    const key = hit.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (seen.has(key)) return false;
    seen.add(key); return true;
  });
  const ranked = rankSources(unique.map(hit => ({ ...hit, articleUrl: hit.url, url: hit.publisherUrl ?? hit.url })), { demoteReference: true });
  const hits = selectDiverseReadSet(ranked, options.limit ?? 5).map(({ articleUrl, ...hit }) => ({ ...hit, url: articleUrl }));
  return { hits, provider: 'current-news-multi-source', tried, queries };
}

export interface WebSearchResult { hits: SearchHit[]; provider: string; tried: string[]; queries?: string[]; softBlocked?: string[]; localReason?: string | null;
  /** Said to the operator when the search did not run through his Chrome as his setting asks (research-source-mode.ts). */
  browserNote?: string }

/** The Chrome lane for this search: injected, or the live connector for the tenant on a real (un-mocked) run. */
function resolveChromeLane(options: SearchOptions): ChromeSearchLane | null {
  if (options.browser !== undefined) return options.browser;
  if (options.fetcher || !options.tenantId) return null;
  return { lane: browserLane(options.tenantId, options.env), reader: defaultBrowserReader(options.tenantId) };
}

/**
 * One search in the operator's Chrome: the platform's own search page when the question is about one
 * ("…on GitHub", any repo question), else the configured engine's results page. Platform results keep the
 * platform's order; engine results are ranked like every other provider's.
 */
async function searchInChrome(query: string, options: SearchOptions, chrome: ChromeSearchLane): Promise<{ hits: SearchHit[]; provider: string; tried: string[]; reason: string }> {
  const limit = options.limit ?? 5;
  const question = options.newsQuestion ?? query;
  const terms = queryTerms(query);
  const tried: string[] = [];
  const reasons: string[] = [];
  const onTopic = (hits: SearchHit[]) => {
    const relevant = hits.filter((h) => termCoverage(`${h.title} ${h.url} ${h.snippet ?? ''}`, terms) >= 0.25);
    return relevant.length ? relevant : hits;
  };
  const platform = platformOfQuestion(question) ?? (REPO_INTENT.test(question) ? browserPlatforms().find((p) => p.id === 'github') ?? null : null);
  if (platform?.search && !options.signal?.aborted) {
    const found = await chromePlatformSearch(query, platform, chrome.reader, { kind: platformSearchKind(question, platform), question, signal: options.signal, limit: 10 });
    tried.push(found.label);
    if (found.hits.length) return { hits: onTopic(found.hits).slice(0, limit), provider: found.provider, tried, reason: '' };
    if (found.reason) reasons.push(found.reason);
  }
  if (!options.signal?.aborted) {
    const found = await chromeWebSearch(query, chrome.reader, { env: options.env, signal: options.signal, limit: 10 });
    tried.push(found.label);
    if (found.hits.length) return { hits: rankSources(onTopic(found.hits)).slice(0, limit), provider: found.provider, tried, reason: '' };
    if (found.reason) reasons.push(found.reason);
  }
  return { hits: [], provider: 'none', tried, reason: reasons.join(' ') };
}

/**
 * Find candidate pages. The operator's own Chrome first when it is connected and his research source mode is
 * browser-first (research-source-mode.ts); the API/scrape providers after it, or first under api-first, or alone
 * under api-only. A Chrome lane that is set up but not usable is SAID (browserNote), never silently skipped.
 */
export async function searchWeb(query: string, options: SearchOptions = {}): Promise<WebSearchResult> {
  if (isUnsearchableQuery(query)) return { hits: [], provider: 'none', tried: [], localReason: 'The query has no searchable content.' };
  // Dated news has its own multi-source feed lane and the general briefing reads the top-stories feed; both stay
  // ahead of a results page.
  const newsLane = (isRecentNewsRequest(options.newsQuestion ?? query) && !isGeneralNewsBriefing(query)) || isGeneralNewsBriefing(query);
  const chrome = newsLane ? null : resolveChromeLane(options);
  if (!chrome || chrome.lane.state !== 'LIVE') {
    const found = await searchWebProviders(query, options);
    return chrome?.lane.note ? { ...found, browserNote: chrome.lane.note } : found;
  }
  if (chrome.lane.mode === 'browser-first') {
    const viaChrome = await searchInChrome(query, options, chrome);
    if (viaChrome.hits.length) return { hits: viaChrome.hits, provider: viaChrome.provider, tried: viaChrome.tried, softBlocked: [] };
    const found = await searchWebProviders(query, options);
    return { ...found, tried: [...viaChrome.tried, ...found.tried],
      browserNote: `Searching in your Chrome found nothing${viaChrome.reason ? ` (${viaChrome.reason.replace(/\.$/, '')})` : ''}, so I used the search APIs instead.` };
  }
  // api-first: Chrome only when every API/scrape provider came back empty (or with encyclopaedia namesakes only).
  const found = await searchWebProviders(query, options);
  if (found.hits.length && found.provider !== 'factual') return found;
  const viaChrome = await searchInChrome(query, options, chrome);
  if (viaChrome.hits.length) return { hits: viaChrome.hits, provider: viaChrome.provider, tried: [...found.tried, ...viaChrome.tried], softBlocked: found.softBlocked };
  return { ...found, tried: [...found.tried, ...viaChrome.tried] };
}

/** The API/scrape providers, tried in order until one yields results, so one engine blocking us does not
 *  silence the whole lane. */
async function searchWebProviders(query: string, options: SearchOptions = {}): Promise<WebSearchResult> {
  // Never fan a multi-engine web search out on a fragment with no searchable content (ambient noise, a bare
  // stop-word like "you"). This is the chokepoint every reach-out path shares — see isUnsearchableQuery.
  if (isUnsearchableQuery(query)) return { hits: [], provider: 'none', tried: [], localReason: 'The query has no searchable content.' };
  if (isRecentNewsRequest(options.newsQuestion ?? query) && !isGeneralNewsBriefing(query)) return searchRecentNews(options.newsQuestion ?? query, options);
  const fetcher = options.fetcher ?? ((url: string) => fetchPublicPage(url, { reason: 'grounded answer search', signal: options.signal }));
  const limit = options.limit ?? 5;
  let localReason: string | null = null;
  const tried: string[] = [];
  const softBlocked: string[] = [];

  // GENERAL NEWS BRIEFING lane. "what's the news / news of the week / current events / top headlines" has
  // no topic beyond news itself, so a keyword SEARCH matched the literal query as text and returned
  // "Week 1 Tracker"/"Spirit Week" junk. Google News's TOP-STORIES feed is the curated answer. Fetch it
  // directly — fast, one request, headline-level — and DO NOT apply the term-coverage drift filter the
  // other lanes use: the feed IS the top news and a briefing's only term is "news", so that filter would
  // reject every real headline. A topic news ask ("latest AI news this week") is not a briefing and takes
  // the normal path below. Falls through if the feed is blocked/unavailable — honest failure preserved.
  if (isGeneralNewsBriefing(query) && !politeness.isBlocked('google-news-rss')) {
    tried.push('google-news-top-stories');
    politeness.recordCall('google-news-rss');
    const res = await fetcher('https://news.google.com/rss?hl=en-US&gl=US&ceid=US:en');
    if (res.ok) {
      const hits = rankSources(parseRssResults(res.body, 'google-news-rss')).slice(0, limit);
      if (hits.length > 0) { politeness.recordSuccess('google-news-rss'); return { hits, provider: 'google-news-rss', tried, softBlocked }; }
      softBlocked.push('google-news-rss');
    } else if (isThrottleSignal(res)) {
      politeness.recordRejection('google-news-rss');
    }
  }

  // A question about a code repository goes to GitHub first. The engines below cannot surface a
  // small repo before the turn's research deadline (2026-10-01: a named 34-star repo timed out
  // with no source); one GitHub API call finds it. Reads the ORIGINAL question, because the owner
  // ("by raunakpatil") and an owner/repo slug are lost in the compiled keyword query.
  const repoQuestion = options.newsQuestion ?? query;
  if (REPO_INTENT.test(repoQuestion) && !options.signal?.aborted) {
    tried.push('github');
    const repoTerms = queryTerms(query);
    const hits = rankSources(
      (await githubProvider(repoQuestion, fetcher))
        .map((h) => ({ url: h.url, title: h.title, snippet: cleanSearchSnippet(h.snippet) ?? '', provider: 'github' }))
        .filter((h) => termCoverage(`${h.title} ${h.url} ${h.snippet}`, repoTerms) >= 0.25),
    ).slice(0, limit);
    if (hits.length > 0) return { hits, provider: 'github', tried, softBlocked };
  }

  // The operator's own SearXNG first, when running. It is unmetered, it is not
  // bot-blocked because it is theirs, and it reaches the engines that actually
  // index commercial content — which the public scrapers below do not.
  const local = await searchLocalSearxng(query, options.env);
  tried.push('searxng (local)');
  if (local.hits.length > 0) {
    // Rank BEFORE slicing. SearXNG returns ~36 results; taking the first 5 and
    // ranking those threw away better sources before quality was considered,
    // which is how a tipping thread beat a trade publication. Also apply the SAME
    // relevance drift filter the factual ladder uses below (this branch skipped it,
    // admitting off-topic results), and on a news/recency query DEMOTE stale
    // encyclopedic REFERENCE sources so live coverage isn't buried under a bio.
    const localTerms = queryTerms(query);
    const localIsNews = /\bnews|latest|recent|today|this\s+week|current\s+events?\b/i.test(query);
    const relevant = local.hits.filter((h) => termCoverage(`${h.title} ${h.url} ${(h as { snippet?: string }).snippet ?? ''}`, localTerms) >= 0.25);
    const pool = relevant.length > 0 ? relevant : local.hits;
    return { hits: rankSources(pool, { demoteReference: localIsNews }).slice(0, limit), provider: 'searxng', tried, softBlocked };
  }
  if (local.reason) localReason = local.reason;

  // ── The factual lane ─────────────────────────────────────────────────────────
  // Purpose-built retrieval that runs AHEAD of the generic scrape. Each provider
  // returns candidate url+title+snippet; the snippet is used ONLY for the pre-fetch
  // drift filter (termCoverage >= 0.25, mirroring the scrape gate below), never
  // quoted. Wikipedia is keyless; Tavily is skipped entirely without a key. Both
  // fail soft to [], so the ladder falls through to the scrape.
  const get: GetJson = fetcher;
  const post: PostJson = options.postJson ?? ((u, b, h) =>
    fetchPublicJson(u, { method: 'POST', body: JSON.stringify(b), headers: h, reason: 'factual retrieval', signal: options.signal }));
  const providerTerms = queryTerms(query);
  // Encyclopedic Wikipedia is SKIPPED on strong news-intent queries so a breaking-
  // news question falls to Tavily (current) then google-news-rss, not a stale hit.
  const newsIntent = /\bnews|latest|recent|today|this\s+week|current\s+events?\b/i.test(query);
  // Tavily is listed ONLY when a key exists, so an operator with no key never sees
  // it reported in `tried` — the list reflects providers actually queried, not a
  // menu of ones that would no-op. wikipediaProvider is always keyless.
  const tavilyKeyed = Boolean((options.env ?? process.env).SOLOMON_TAVILY_API_KEY?.trim());
  const factualLadder: Array<readonly [string, () => Promise<Array<{ url: string; title: string; snippet: string }>>]> = [
    ['wikipedia', () => wikipediaProvider(query, get)],
    ...(tavilyKeyed ? [['tavily', () => tavilyProvider(query, post, options.env)] as const] : []),
  ];
  // THE FACTUAL LANE MUST NOT OWN AN ENTITY LOOKUP.
  //
  // This ladder runs Wikipedia first and used to return on ANY hit, which is correct for a
  // general question ("the capital of France") and quietly fatal for a specific one. Asked about
  // the operator's Mesa arena-football client, Wikipedia matched "Central Valley Titans" and
  // "Tri Valley Titans" — real articles, wrong organisations — and returning there meant bing,
  // DuckDuckGo, mojeek, searxng and google-news were NEVER QUERIED. The open web, where a small
  // local business actually exists, was unreachable for exactly the questions that need it.
  // Measured 2026-09-23: "Valley Titans" returned 2 sources, both Wikipedia namesakes.
  //
  // So for an entity lookup the factual hits are CARRIED rather than returned: the scrape loop
  // below still runs and its results are merged, ranked together. An encyclopaedia entry about a
  // namesake is a legitimate candidate — it is just not allowed to be the only one considered.
  const carriedFactual: SearchHit[] = [];
  for (const [name, run] of factualLadder) {
    if (options.signal?.aborted) break;
    if (name === 'wikipedia' && newsIntent) continue;
    tried.push(name);
    const factual = await run();
    const hits = rankSources(
      factual
        .map((h) => ({ url: h.url, title: h.title, snippet: cleanSearchSnippet(h.snippet) ?? '', provider: name }))
        .filter((h) => termCoverage(`${h.title} ${h.url} ${h.snippet}`, providerTerms) >= 0.25),
    ).slice(0, limit);
    if (hits.length > 0) {
      // The encyclopaedia OWNS the question only when a hit covers ALL of its terms. A partial match is a
      // page about the subject, not the answer: "what currency does Japan use" took the whole "Japan" article
      // (no currency in its lead) and quoted the Self-Defense Forces; "who is the CEO of Apple" took the apple
      // FRUIT article (live, 2026-10-18). Then it is carried and ranked with the open web, like an entity lookup.
      const ownsIt = hits.some((h) => termCoverage(`${h.title} ${h.snippet}`, providerTerms) >= 0.999);
      if (!options.entityLookup && ownsIt) return { hits, provider: name, tried, softBlocked };
      carriedFactual.push(...hits);
    }
  }

  for (const provider of SEARCH_PROVIDERS) {
    if (options.signal?.aborted) break;
    if (provider.onlyWhen && !provider.onlyWhen.test(query)) continue;
    // A provider that has just rate-limited us is skipped entirely rather than
    // poked again — that is how a temporary block becomes a permanent one.
    if (politeness.isBlocked(provider.name)) { tried.push(`${provider.name} (backing off)`); continue; }
    const wait = politeness.waitFor(provider.name);
    if (wait > 0) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, wait);
        const abort = () => { clearTimeout(timer); resolve(); };
        options.signal?.addEventListener('abort', abort, { once: true });
      });
      if (options.signal?.aborted) break;
    }

    tried.push(provider.name);
    politeness.recordCall(provider.name);
    const result = await fetcher(provider.url(query));
    if (!result.ok) {
      // ONLY a genuine throttle or block earns a penalty. This previously fired
      // on every HTTP_ERROR — including 404 and 500 — and on every timeout, so
      // the BEST provider got penalty-boxed for 60s doubling to 16 minutes after
      // a transient blip, dropping every subsequent question to weaker engines.
      // That single line was the main cause of poor retrieval quality.
      if (isThrottleSignal(result)) politeness.recordRejection(provider.name);
      continue;
    }
    const parsed = provider.rss
      ? parseRssResults(result.body, provider.name)
      : provider.json
      ? parseWikipediaResults(result.body, provider.name)
      : parseSearchResults(result.body, provider.name);
    // Same reason as the local lane: quality decides what survives truncation.
    // Reject provider drift before accepting a provider. Bing RSS can answer an
    // AI-news query with dictionary pages for "happened"; accepting those hits
    // prevented the next provider from ever being tried. Reuses providerTerms
    // computed once above for the factual lane.
    const hits = rankSources(parsed.filter((hit) => termCoverage(`${hit.title} ${hit.url}`, providerTerms) >= 0.25)).slice(0, limit);
    if (hits.length > 0) {
      politeness.recordSuccess(provider.name);
      // Merge anything the factual lane carried for an entity lookup, de-duplicated by url and
      // re-ranked together, so an encyclopaedia namesake sits alongside the open-web sources
      // instead of having replaced them.
      if (carriedFactual.length) {
        const seenUrls = new Set(hits.map((hit) => hit.url));
        // A hit carrying EVERY question term reads before one carrying a single word of it: Bing RSS answered
        // "founded Microsoft" with dictionary pages for "founded", and they out-ranked the Microsoft article
        // (live, 2026-10-18). Stable sort, so within each group rankSources' order stands; nothing is dropped.
        const full = (hit: SearchHit) => (termCoverage(`${hit.title} ${hit.url} ${hit.snippet ?? ''}`, providerTerms) >= 0.999 ? 1 : 0);
        const merged = rankSources([...hits, ...carriedFactual.filter((hit) => !seenUrls.has(hit.url))])
          .sort((a, b) => full(b) - full(a))
          .slice(0, limit);
        return { hits: merged, provider: `${provider.name}+factual`, tried, softBlocked };
      }
      return { hits, provider: provider.name, tried, softBlocked };
    }
    // A 2xx carrying no parseable results is a bot challenge or an empty shell,
    // NOT evidence that the web has nothing. Recording it as a plain success
    // would let a soft block masquerade as a finished search.
    softBlocked.push(provider.name);
  }
  // Every open-web provider came back empty. Anything the factual lane carried is better than
  // nothing — it was withheld so it could not PREEMPT the open web, not so it could be thrown away.
  if (carriedFactual.length) {
    return { hits: rankSources(carriedFactual).slice(0, limit), provider: 'factual', tried, softBlocked };
  }
  return { hits: [], provider: 'none', tried, softBlocked, localReason };
}

// Shared across the process: one answer's cost should benefit the next question.
const answerCache = new EvidenceCache<GroundedAnswer>();
const politeness = new ProviderPoliteness();

export function resetGroundingCache(): void { answerCache.clear(); politeness.reset(); }
export function groundingCacheStats(): ReturnType<EvidenceCache<GroundedAnswer>['stats']> { return answerCache.stats(); }

/**
 * Fetch a candidate, treating an egress refusal as a skip rather than a fatal
 * error. fetchPublicPage THROWS when a URL trips the customer-data firewall,
 * which is right for a URL Solomon composed — but a search-result URL is
 * third-party text, and one bad candidate destroying the whole answer is a far
 * worse outcome than declining that one page. The refusal still stands; it is
 * simply recorded and stepped over.
 */
// Domains that can never be the publisher behind a news.google redirect stub — the stub's own
// scaffolding. Anything else found in the stub is the article the wrapper points at.
const GOOGLE_SCAFFOLD_HOST = /(^|\.)(google\.com|google-analytics\.com|googletagservices\.com|doubleclick\.net|googlesyndication\.com|googleadservices\.com|gstatic\.com|googleusercontent\.com|googleapis\.com|googletagmanager\.com|schema\.org|w3\.org|youtube\.com)$/i;
// A publisher ARTICLE, not page scaffolding — scripts, styles, images, fonts can never be it.
const ASSET_URL = /\.(?:js|mjs|css|png|jpe?g|gif|svg|ico|webp|woff2?|ttf|json|xml)(?:[?#]|$)/i;

export function isGoogleNewsWrapper(url: string): boolean {
  return /news\.google\.com\/rss\/articles\//i.test(String(url ?? ''));
}

// Wrappers that already failed to resolve are not tried again for a while: the 2026-09-28 log shows the
// SAME five wrappers timing out on three consecutive turns. A failed wrapper's item stays a headline.
const FAILED_WRAPPER_TTL_MS = 15 * 60_000;
const failedWrappers = new Map<string, number>();
function wrapperRecentlyFailed(url: string, now = Date.now()): boolean {
  const until = failedWrappers.get(url);
  if (until === undefined) return false;
  if (until > now) return true;
  failedWrappers.delete(url);
  return false;
}
function noteWrapperFailed(url: string, now = Date.now()): void {
  if (failedWrappers.size >= 500) failedWrappers.delete(failedWrappers.keys().next().value as string);
  failedWrappers.set(url, now + FAILED_WRAPPER_TTL_MS);
}
/** Test seam. */
export function __resetFailedWrapperMemo(): void { failedWrappers.clear(); }

/** Resolve a news.google.com/rss/articles wrapper to the PUBLISHER page it points at.
 *  Order: the fetch's own final URL after redirects (its body is kept, so the publisher page is not
 *  fetched a second time); else the first non-Google URL in the stub's HTML; else Google's splash
 *  decode. `resolved: false` means the wrapper could not be resolved — the caller SKIPS the read (it
 *  never re-fetches the wrapper as if it were the article) and the failure is remembered. */
async function resolveGoogleNewsRedirect(
  fetcher: (url: string) => Promise<FetchOutcome>,
  url: string,
  signal?: AbortSignal,
): Promise<{ url: string; resolved: boolean; page?: FetchOutcome }> {
  if (!isGoogleNewsWrapper(url)) return { url, resolved: true };
  const resolvedTo = await resolveGoogleNewsWrapperUrl(fetcher, url, signal);
  // A resolve cut short by the turn's own deadline is not evidence the wrapper is bad — only remember real failures.
  if (!resolvedTo.resolved && !signal?.aborted) noteWrapperFailed(url);
  return resolvedTo;
}

async function resolveGoogleNewsWrapperUrl(
  fetcher: (url: string) => Promise<FetchOutcome>,
  url: string,
  signal?: AbortSignal,
): Promise<{ url: string; resolved: boolean; page?: FetchOutcome }> {
  const unresolved = { url, resolved: false };
  try {
    const page = await fetcher(url);
    if (!page.ok) {
      logger.warn('news-url-resolve', `stub fetch failed — the item stays a headline`, { url: url.slice(0, 90), code: page.code, reason: page.reason });
      return unresolved;
    }
    const finalHost = (() => { try { return new URL(page.url).hostname; } catch { return ''; } })();
    if (finalHost && !GOOGLE_SCAFFOLD_HOST.test(finalHost)) return { url: page.url, resolved: true, page };
    // The stub inlines large JS blobs BEFORE the splash attributes — attribute regexes scan the
    // FULL body (cheap, anchored); only the generic URL sweep stays capped.
    const fullBody = String(page.body ?? '');
    const body = fullBody.slice(0, 200_000);
    const usable = (candidate: string): string | null => {
      const cleaned = candidate.replace(/[",'.)\\]+$/, '');
      try {
        if (!GOOGLE_SCAFFOLD_HOST.test(new URL(cleaned).hostname) && !ASSET_URL.test(cleaned)) return cleaned;
      } catch { /* not a parseable URL */ }
      return null;
    };
    // The article link lives in an anchor; scan hrefs FIRST so page assets (analytics scripts,
    // fonts) can never masquerade as the publisher. Generic URL scan only as the fallback.
    for (const match of body.matchAll(/<a\s[^>]*href="(https?:\/\/[^"]+)"/gi)) {
      const hit = usable(match[1]);
      if (hit) return { url: hit, resolved: true };
    }
    for (const candidate of body.match(/https?:\/\/[^"'\s<>\\)]+/gi) ?? []) {
      const hit = usable(candidate);
      if (hit) return { url: hit, resolved: true };
    }
    // JS-only stub (the encrypted AU_yq… id format carries no plain link): ask Google's OWN splash
    // endpoint to decode its wrapper. The POST goes to a PINNED constant news.google.com URL and
    // carries only the signature attributes Google itself put on the stub — no operator data — so
    // this stays inside the inbound-research egress doctrine.
    const sg = fullBody.match(/data-n-a-sg="([^"]+)"/)?.[1];
    const ts = fullBody.match(/data-n-a-ts="([^"]+)"/)?.[1];
    const id = fullBody.match(/data-n-a-id="([^"]+)"/)?.[1] ?? url.match(/articles\/([^?/]+)/)?.[1];
    if (!sg || !ts || !id) {
      logger.warn('news-url-resolve', `no plain link and no splash attributes — the item stays a headline`, { url: url.slice(0, 90), sg: !!sg, ts: !!ts, id: !!id, bodyBytes: fullBody.length });
      return unresolved;
    }
    const req = JSON.stringify([[['Fbv4je', JSON.stringify(['garturlreq', [['X', 'X', ['X', 'X'], null, null, 1, 1, 'US:en', null, 1, null, null, null, null, null, 0, 1], 'X', 'X', 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sg]), null, 'generic']]]);
    const res = await fetchPublicJson('https://news.google.com/_/DotsSplashUi/data/batchexecute', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
      body: 'f.req=' + encodeURIComponent(req),
      reason: 'resolve a news result to its publisher',
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(3_000)]) : AbortSignal.timeout(3_000),
    });
    if (!res.ok) {
      logger.warn('news-url-resolve', `splash decode refused — the item stays a headline`, { url: url.slice(0, 90), code: res.code });
      return unresolved;
    }
    for (const candidate of res.body.match(/https?:\\?\/\\?\/[^"\\]+/g) ?? []) {
      const hit = usable(candidate.replace(/\\\//g, '/'));
      if (hit) {
        logger.info('news-url-resolve', `resolved the wrapper to its publisher`, { publisher: hit.slice(0, 120) });
        return { url: hit, resolved: true };
      }
    }
    logger.warn('news-url-resolve', `splash decode returned no publisher URL — the item stays a headline`, { url: url.slice(0, 90) });
  } catch (error) {
    logger.warn('news-url-resolve', `resolution threw — the item stays a headline`, { url: url.slice(0, 90), error: error instanceof Error ? error.message : String(error) });
  }
  return unresolved;
}

async function fetchCandidate(
  fetcher: (url: string) => Promise<FetchOutcome>,
  url: string,
): Promise<FetchOutcome> {
  try {
    return await fetcher(url);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      code: /FAIL_CLOSED/.test(message) ? 'EGRESS_REFUSED' : 'TRANSPORT_FAILED',
      reason: message,
      url,
    } as FetchOutcome;
  }
}

// ── Searching for the case AGAINST ───────────────────────────────────────────
//
// A search engine given "should I raise prices" returns pages written to answer
// yes. Reporting "no source contradicted this" after only that search converts
// not-having-looked into evidence. So decision-shaped questions get a SECOND,
// deliberately hostile search.

const COUNTER_SUFFIXES = ['risks and downsides', 'why not to', 'mistakes and what went wrong'];

/** Strip the interrogative framing to get at the proposition itself. */
export function propositionOf(question: string): string {
  return String(question ?? '')
    .trim()
    .replace(/\?+$/, '')
    .replace(/^\s*is\s+it\s+(?:wise|worth|smart|sensible|a\s+good\s+idea)\s+(?:to\s+)?/i, '')
    .replace(/^\s*(?:should|can|could|would|do|does|is|are|will)\s+(?:i|we|you|my|our)\s+/i, '')
    .replace(/^\s*(?:what(?:'s| is| are)|how (?:do|does|can|should)\s+(?:i|we|you))\s+/i, '')
    .replace(/^\s*(?:a|an|the)\s+/i, '')
    .replace(/\bmy\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/**
 * Questions where confirmation bias actually bites. A factual lookup ("what is
 * gross margin") has no "against" to search for; a decision ("should I raise
 * prices") very much does.
 */
export function deservesCounterSearch(question: string): boolean {
  return /\b(?:should|worth it|worth doing|better to|best to|ought|is it wise|good idea)\b/i.test(String(question ?? ''));
}

/**
 * The most distinctive term in a question — the longest one, as a cheap proxy for
 * rarity. For "raise prices at my restaurant" that is "restaurant", which is the
 * word a genuinely on-topic page will carry in its title or URL.
 */
export function anchorTerm(terms: string[]): string {
  return [...terms].sort((a, b) => b.length - a.length)[0] ?? '';
}

/**
 * Is this counter-search hit actually about the same subject? A hostile query
 * drifts badly: "raise prices ... why not to" returned a page titled
 * "Veganism: Why Not", and "... risks and downsides" returned Bank of Japan
 * monetary policy. Both mention the query words incidentally. Requiring the
 * anchor term in the title or URL filters them BEFORE the fetch.
 */
export function hitIsOnTopic(hit: { url: string; title: string }, terms: string[]): boolean {
  const anchor = anchorTerm(terms);
  if (!anchor) return true;
  const haystack = `${hit.title} ${hit.url}`.toLowerCase();
  if (haystack.includes(anchor)) return true;
  // A title that covers most of the question is on-topic even without the anchor
  // word, e.g. "Menu Pricing Mistakes That Cost You Customers".
  return termCoverage(hit.title, terms) >= 0.5;
}

export function buildCounterQueries(question: string, limit = 2): string[] {
  const proposition = propositionOf(question);
  if (!proposition) return [];
  return COUNTER_SUFFIXES.slice(0, limit).map((suffix) => `${proposition} ${suffix}`);
}

/**
 * Is this sentence just the page title again? Quoting the title back as evidence
 * adds nothing. But the prefix test needs a SUBSTANTIAL title: a page titled "G"
 * made every sentence beginning with "g" look like a title echo, discarding the
 * real content.
 */
export function dropsAsTitleEcho(sentence: string, titleKey: string): boolean {
  if (!titleKey) return false;
  const key = String(sentence ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  if (key === titleKey) return true;
  // Only treat a title as a prefix when it is long enough to be distinctive AND
  // the sentence is barely more than the title itself.
  return titleKey.length >= 15 && key.startsWith(titleKey) && key.length < titleKey.length * 1.5;
}

// ── Passage ranking ──────────────────────────────────────────────────────────

const STOP_WORDS = new Set([
  'the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'for', 'with',
  'is', 'are', 'was', 'were', 'be', 'been', 'it', 'this', 'that', 'these', 'those',
  'i', 'my', 'we', 'our', 'you', 'your', 'how', 'what', 'when', 'why', 'do', 'does',
  'should', 'can', 'could', 'would', 'will', 'if', 'at', 'by', 'from', 'as', 'about',
]);

const HORIZON_PHRASE = /\b(?:(?:over|in|during|within|for)\s+)?(?:the\s+)?(?:next|coming|following|upcoming)\s+(?:(?:few|couple(?:\s+of)?|several|\d+|one|two|three|four|six|nine|twelve|eighteen)\s+)?(?:days?|weeks?|months?|quarters?|years?)\b/gi;
const HEDGE_PHRASE = /\b(?:(?:most|more|least|less)\s+)?likely\s+(?:to\s+)?\b|\bmost\s+likely\b/gi;
/** Drop a time horizon and a likelihood hedge from a question before it becomes relevance terms. Pure. */
export function stripHorizonAndHedge(text: string): string {
  return String(text ?? '').replace(HORIZON_PHRASE, ' ').replace(HEDGE_PHRASE, ' ').replace(/\s+/g, ' ').trim();
}

export function queryTerms(query: string): string[] {
  const spoken = String(query ?? '');
  // A latest-episode ask is ABOUT the show: its normalised name plus the episode nouns a page about it
  // carries — never the question's typos, possessives ("pbds") or its WHEN word (latest-episode.ts).
  const episode = parseLatestEpisodeAsk(spoken);
  if (episode) return episode.terms;
  // A news set phrase ("the news cycle") is the news itself, never a subject term (see NEWS_SET_PHRASES). The
  // request framing ("give me a report on …"), a hedge ("most likely to") and a time horizon ("over the next few
  // months") say how and when, not what: as terms they held every on-topic market page under the coverage bar
  // (live 2026-10-07: terms were give/report/most/likely/over/next/few beside stocks/bullish/fall).
  const raw = stripHorizonAndHedge(normalizeNewsSetPhrases(stripRequestFraming(spoken)));
  const filtered = [...new Set(
    raw.toLowerCase().split(/[^a-z0-9]+/)
      .filter((word) =>
        word.length > 1 &&              // keep 2-char subject tokens like "ai", "ml", "eu"
        !STOP_WORDS.has(word) &&
        !QUERY_FILLER.has(word) &&      // strips imperative/framing verbs (tell, happened, me, ...)
        !PROFANITY.has(word) &&         // profanity is never a topic — a cursed correction must not search for slurs
        !WAKE_VOCATIVE.has(word) &&     // the wake word/greeting is never a topic (kept "Evan Solomon" out of AI-news relevance)
        !TEMPORAL_FILLER.has(word)),    // strips clock words so they never gate topical relevance
  )];
  // SUBJECTLESS CURRENT-EVENTS GUARD. A pure current-events question ("latest news",
  // "news today") has EVERY token stripped as temporal filler, and its compiled form
  // ("news today 2026") reduces to nothing but the bare year. That left the pre-fetch
  // relevance filter requiring the current year on every page and the passage scorer with
  // an empty (or year-only) term list — scoring every article 0 and GUARANTEEING an
  // ungrounded answer on the exact query the news lane exists for. When the query is
  // current-events-shaped yet carries NO real subject term (only temporal words, or only a
  // bare 4-digit year), retain a broad 'news' relevance term so the gate keys on the topic
  // instead of the clock. A query that DOES carry a subject ("latest AI news" -> ['ai']) is
  // untouched — its coverage bar is not raised.
  const hasSubject = filtered.some((term) => !/^\d{4}$/.test(term));
  if (!hasSubject && /\bnews|latest|recent|today|this\s+week|current\s+events?\b/i.test(raw)) {
    return [...new Set(['news', ...filtered])];
  }
  return filtered;
}

/** Split readable text into sentences worth quoting. */
export function splitSentences(text: string): string[] {
  return String(text ?? '')
    .split(/(?<=[.!?])\s+|\n+/)
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 60 && s.length <= 400)
    // Cookie banners and signup furniture are not answers. NOTE: a bare "menu"
    // prefix was here and silently discarded "Menu prices at full-service
    // restaurants rose 4.4%..." — a real, on-topic sentence in the operator's own
    // industry. The length and punctuation filters below already exclude nav
    // labels, so this only needs to catch true boilerplate openers.
    .filter((s) => !/^(?:cookie|accept all|we use cookies|subscribe to|sign up for|skip to)\b/i.test(s))
    // A real sentence ends in sentence punctuation. Headlines and nav labels do
    // not — without this the page TITLE was being quoted back as if it were an
    // answer ("How to Raise Restaurant Prices | FoodNotify Blog").
    .filter((s) => /[.!?]["')\]]?$/.test(s))
    // Pipe-and-dash separated strings are title furniture, not prose.
    .filter((s) => !/\s[|·—]\s/.test(s))
    // Markup that survived extraction (a Wikipedia API fragment: <small id="mwOg"><a rel="mw:WikiLink" …)
    // is never a sentence anyone said.
    .filter((s) => !/<\/?[a-z][^>]*>|\\"|&[a-z]+;/i.test(s))
    // Mostly words, not a table row or symbol soup — measured against NON-SPACE characters. Against the
    // whole length (spaces included) this dropped the sentences that carry figures: "The Grand Canyon is
    // 277 miles (446 km) long … a depth of over a mile ( 6,093 feet or 1,857 meters )." is 58% letters.
    .filter((s) => {
      const letters = (s.match(/[a-z]/gi) ?? []).length;
      return letters > s.replace(/\s+/g, '').length * 0.6 && (s.match(/[a-z]{2,}/gi) ?? []).length >= 6;
    });
}

/**
 * Score a passage against the question. Coverage of distinct query terms matters
 * more than raw repetition, so a passage mentioning one keyword ten times does
 * not outrank one that actually addresses the whole question.
 */
// ── Relevance-term expansion ─────────────────────────────────────────────────
// A query often collapses to one abbreviation ("what happened in AI this week" →
// ['ai']) but the pages that answer it say "OpenAI", "GPT", "Anthropic", "artificial
// intelligence" — none of which contain the token "ai". The strict `\bai` matcher then
// scored every real passage 0 and the whole answer was discarded as "off-topic" even
// though the web had it. This table lets a term ALSO count the words real sources use.
// It ONLY changes TERM MATCHING in the relevance/coverage gates — it never lowers a score
// floor and never admits a passage that was not truly fetched, so the anti-fabrication
// floor is untouched.
// AI expansions are AI-SPECIFIC PHRASES only. A bare 'model'/'models' was here and,
// because these variants feed BOTH the pre-fetch result filter AND the passage-grounding
// coverage gate, ANY sentence about a car model, a pricing model, a fashion model, or a
// business model counted as fully covering an 'AI' query — grounding an AI answer on text
// that has nothing to do with AI. Qualify the phrase ('ai model', 'language model') so the
// generic word alone never matches; 'machine learning' already carries the un-abbreviated form.
// Two-letter US state codes → state names, for relevance matching only. Codes that are also everyday
// words or other abbreviations (in, or, me, ok, hi, oh, id, co, la, pa, ma, de, al, ga) are left out.
const US_STATE_SYNONYMS: Record<string, string[]> = { ak: ['alaska'], az: ['arizona'], ar: ['arkansas'], ca: ['california'], ct: ['connecticut'], fl: ['florida'], ia: ['iowa'], ks: ['kansas'], ky: ['kentucky'], md: ['maryland'], mi: ['michigan'], mn: ['minnesota'], ms: ['mississippi'], mo: ['missouri'], mt: ['montana'], ne: ['nebraska'], nv: ['nevada'], nh: ['new hampshire'], nj: ['new jersey'], nm: ['new mexico'], ny: ['new york'], nc: ['north carolina'], nd: ['north dakota'], ri: ['rhode island'], sc: ['south carolina'], sd: ['south dakota'], tn: ['tennessee'], tx: ['texas'], ut: ['utah'], vt: ['vermont'], va: ['virginia'], wa: ['washington'], wv: ['west virginia'], wi: ['wisconsin'], wy: ['wyoming'] };

const TERM_SYNONYMS: Record<string, string[]> = {
  finance: ['financial', 'markets', 'stocks', 'bonds', 'economy', 'economic', 'inflation', 'federal reserve', 'central bank', 'earnings', 'wall street', 'banking'],
  financial: ['finance', 'markets', 'stocks', 'bonds', 'economy', 'economic', 'inflation', 'central bank', 'earnings'],
  ai: ['artificial intelligence', 'openai', 'gpt', 'llm', 'llms', 'anthropic', 'machine learning', 'ai model', 'language model', 'chatbot', 'chatbots', 'generative'],
  ml: ['machine learning', 'artificial intelligence', 'ai model'],
  llm: ['large language model', 'ai', 'gpt', 'chatbot', 'language model'],
  eu: ['european union', 'europe', 'brussels'],
  us: ['united states', 'america', 'american'],
  usa: ['united states', 'america', 'american'],
  uk: ['united kingdom', 'britain', 'british'],
  un: ['united nations'],
  nasa: ['national aeronautics', 'space agency'],
  gdp: ['gross domestic product'],
  fed: ['federal reserve'],
  ceo: ['chief executive'],
  ev: ['electric vehicle', 'electric vehicles', 'electric car'],
  crypto: ['cryptocurrency', 'bitcoin', 'ethereum', 'blockchain'],
  // Market direction: an outlook page says "rally", "upside", "correction" far more often than "bullish"/"fall".
  stocks: ['stock', 'shares', 'equities', 'equity', 'market'],
  bullish: ['bull', 'rally', 'upside', 'outperform', 'gains', 'rise', 'buy'],
  bearish: ['bear', 'downside', 'underperform', 'decline', 'correction', 'sell-off', 'selloff', 'sell'],
  fall: ['decline', 'drop', 'downside', 'bearish', 'correction', 'sell-off', 'selloff', 'underperform'],
  // Ranking qualifier: a "best-reviewed" page says "reviews", "rated", "top-rated".
  reviewed: ['review', 'reviews', 'rated', 'rating', 'ratings', 'top rated'],
  // A query says "Mesa AZ", the page says "Mesa, Arizona".
  ...US_STATE_SYNONYMS,
};

function escapeForRegExp(value: string): string {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** A term plus the words real sources use for it (for relevance matching only). */
export function termVariants(term: string): string[] {
  const base = String(term ?? '').toLowerCase().trim();
  if (!base) return [];
  return [...new Set([base, ...(TERM_SYNONYMS[base] ?? [])])];
}

// Match a term/variant as a WHOLE TOKEN, bounded on BOTH sides, allowing only a noun INFLECTION suffix.
// A leading-boundary-only match (`\bTERM`) let a term score an unrelated longer word as a full hit
// (`ai`→`aircraft`, `us`→`users`, `car`→`career`/`carbon`). A strict both-side boundary fixes that but
// then drops the plural a passage may carry (`car`→`cars`, `restaurant`→`restaurants`) — which grounding
// relies on. A length gate can't reconcile the two (`car` needs its plural yet must not match `career`).
// So the trailing edge permits ONLY a bounded plural/possessive suffix (`s`/`es`/`'s`) before the
// boundary: `car`→`cars`✓ but `car`→`career`/`carbon`/`card`✗; `ai`→`ai`✓ but `ai`→`aircraft`✗;
// `restaurant`→`restaurants`✓. Verb inflections (`ed`/`ing`) are deliberately excluded — they re-open
// over-matches (`car`→`caring`) and no query relies on them. Boundaries use `[a-z0-9]` on the lowercased
// text, which also handles symbol-bearing variants (`gpt-4`, `c++`) where `\b` is unreliable.
const TOKEN_INFLECTION = "(?:'s|es|s)?";
function wholeTokenRegExp(variant: string, flags = ''): RegExp {
  return new RegExp(`(?<![a-z0-9])${escapeForRegExp(variant)}${TOKEN_INFLECTION}(?![a-z0-9])`, flags);
}

function termAppearsIn(term: string, lowerText: string): boolean {
  return termVariants(term).some((v) => wholeTokenRegExp(v).test(lowerText));
}

/** How many of the question's distinct terms a passage actually covers. */
export function termCoverage(passage: string, terms: string[]): number {
  if (terms.length === 0) return 0;
  const lower = String(passage ?? '').toLowerCase();
  let covered = 0;
  for (const term of terms) {
    if (termAppearsIn(term, lower)) covered += 1;
  }
  return covered / terms.length;
}

export function scorePassage(passage: string, terms: string[]): number {
  if (terms.length === 0) return 0;
  const lower = passage.toLowerCase();
  let covered = 0;
  let occurrences = 0;
  for (const term of terms) {
    let count = 0;
    for (const variant of termVariants(term)) {
      count += (lower.match(wholeTokenRegExp(variant, 'g')) ?? []).length;
    }
    if (count > 0) { covered += 1; occurrences += Math.min(count, 3); }
  }
  const coverage = covered / terms.length;
  return Number((coverage * 10 + occurrences * 0.3).toFixed(3));
}

// ── The grounding pass ───────────────────────────────────────────────────────

export interface GroundOptions {
  fetcher?: (url: string) => Promise<FetchOutcome>;
  maxPages?: number;
  maxPassages?: number;
  /** Minimum score for a passage to count as addressing the question. */
  minScore?: number;
  search?: (query: string) => Promise<{ hits: SearchHit[]; provider: string; tried: string[] }>;
  /**
   * Also search for the case AGAINST. Defaults to on for decision-shaped
   * questions, where searching only the question as asked returns sources that
   * already agree with it.
   */
  counterSearch?: boolean;
  /** Pages to read per counter-query. Kept small — this doubles the cost. */
  maxCounterPages?: number;
  /** One owner for the whole search -> page-read graph. */
  signal?: AbortSignal;
  /**
   * True when the query names a specific real-world ENTITY. Forwarded to searchWeb, where it
   * stops the factual (Wikipedia) lane short-circuiting the open web — an encyclopaedia namesake
   * must not be the only thing considered when the operator asked about their own client.
   */
entityLookup?: boolean;
  /** Test seam: resolve a question's subject to its canonical article. Defaults to the live Wikipedia title
   *  lookup, which is skipped when `search` is injected so hermetic tests make no extra fetches. */
  canonicalLookup?: (subject: string) => Promise<CanonicalArticle | null>;
  /** Skip BOTH cache tiers and re-search live — the operator's "search again, don't recall". */
  forceRefresh?: boolean;
  /** The tenant this grounding runs for. The durable answer tier is tenant-PARTITIONED, so a grounded
   *  query carrying tenant-specific text (a customer name/email) never persists to or recalls from another
   *  tenant's rows. Absent => the durable answer cache is skipped (fail-safe), never shared globally. */
  tenantId?: string;
  /** Per-page fetch timeout (ms). A voice turn sets this tight (~3s) so one slow, login-walled JS host
   *  (instagram/youtube) is dropped fast instead of holding a socket for the whole reach-out budget.
   *  Threaded onto the default page fetcher, which searchWeb also reuses. Absent => the fetcher default (15s). */
  perFetchTimeoutMs?: number;
  /** Pin the research effort instead of classifying it from the question (research-effort.ts). */
  researchTier?: ResearchTier;
  /** Override individual limits of the tier's budget (tests, deep-research callers). */
  researchBudget?: Partial<ResearchBudget>;
  /** The operator's Chrome lane (browser-search.ts). Absent: the live connector for `tenantId` on a real run;
   *  null: never. Tests inject a lane + reader. */
  browser?: ChromeSearchLane | null;
  /** When the caller stops waiting (epoch ms). Chrome page re-reads are only started while time remains. */
  deadlineAt?: number;
}

// Cache reads happen only on a real run (no injected search/fetcher) AND when the caller did not
// force a refresh. Pure so the force-bypass is testable without a live run.
export function cacheReadEnabled(options: GroundOptions): boolean {
  return !options.search && !options.fetcher && !options.forceRefresh;
}

// The operator asking, in their own words, for a FRESH read instead of a recalled answer:
// "search again", "look it up again", "fresh search", "don't use the cached answer". A false
// positive only costs one extra live search, so this errs toward honouring the ask.
const FORCE_REFRESH_PHRASE = /\b(?:search|look|check)\b[^.?!]{0,20}\bagain\b|\bfresh(?:ly)?\s+(?:search|look|read|answer|results?)\b|\b(?:don'?t|do\s+not|never)\b[^.?!]{0,15}\bcache[d]?\b|\bignore\b[^.?!]{0,10}\bcache[d]?\b|\bnot\s+(?:from\s+)?cache[d]?\b/i;
export function looksLikeForceRefresh(transcript: string): boolean {
  return FORCE_REFRESH_PHRASE.test(String(transcript || ''));
}

// The operator saying a remembered answer is WRONG and should be dropped, not just re-read:
// "forget what you learned about X", "that's wrong, forget it", "unlearn that". Distinct from a
// force-refresh (which keeps the old entry and just re-reads) — a forget EVICTS it.
const FORGET_PHRASE = /\bforget\b|\bunlearn\b|\bthat('?s| is)\s+(?:wrong|incorrect|outdated|stale|not\s+(?:right|correct))\b|\bwrong\s+answer\b/i;
export function looksLikeForgetCommand(transcript: string): boolean {
  return FORGET_PHRASE.test(String(transcript || ''));
}

// Evict a remembered answer from BOTH tiers so it cannot be recalled again — the durable answer on
// the spine and the in-memory entry. Fail-open (the store handles its own errors).
export function forgetAnswer(tenantId: string, query: string): { removed: number } {
  const durable = forgetLearnedAnswer(tenantId, query);
  const memory = answerCache.forget(query);
  return { removed: durable.removed + (memory ? 1 : 0) };
}
// The provenance an answer carries when served from a cache tier — 'memory' (this session) vs
// 'durable' (remembered across restarts), with a human age. Distinguishing them is the operator's
// "show me it was recalled, not fresh".
export function cacheServeMeta(tier: 'memory' | 'durable', ageMs: number, readAt: number): { readAt: number; ageMs: number; description: string; tier: 'memory' | 'durable' } {
  return { readAt, ageMs, description: describeAge(ageMs), tier };
}

/**
 * Answer a question from the open web, or say plainly that it could not be
 * answered. There is deliberately no template fallback.
 */
// ── ADVISORY SEMANTIC RE-RANK ────────────────────────────────────────────────
// Re-orders passages that ALREADY passed the deterministic termCoverage>=0.6 gate by
// cosine similarity to the query, using the static (no-network, no-GPU, in-process)
// embedder. STRICTLY ADVISORY: it re-orders, applies no similarity threshold, and fails
// SAFE to the incoming keyword order whenever no static model is available or ANY
// embedding fails. Static embeddings mis-handle negation/word-order, so they must never
// admit or reject a passage — the termCoverage gate upstream stays the sole admit/reject.
export type PassageEmbedder = (text: string) => Float32Array | null;

let cachedRerankModel: StaticModel | null | undefined; // undefined = not yet attempted
let lastRerankLoadAttempt = 0; // epoch ms of the last MISS — a null load is retried on an interval
const RERANK_RETRY_MS = 60_000;

function defaultPassageEmbedder(): PassageEmbedder | null {
  // Load once; a successful load is permanent. A MISS (no weights yet) is NOT cached permanently —
  // it is re-attempted at most once per interval, so running `bootstrap:embeddings` against a live
  // server activates the re-rank without a restart, yet the weights dir is not re-read every request.
  const now = Date.now();
  if (cachedRerankModel === undefined || (cachedRerankModel === null && now - lastRerankLoadAttempt >= RERANK_RETRY_MS)) {
    lastRerankLoadAttempt = now;
    cachedRerankModel = null;
    // Default to the bootstrapped weights dir so the re-rank activates automatically once
    // `npm run bootstrap:embeddings` has fetched potion-retrieval-32M there — no env needed.
    // Missing weights load as ok:false, so this stays a no-op (keyword order) until they exist.
    const dir = process.env.SOLOMON_STATIC_EMBEDDING_DIR?.trim() || join(getDataRoot(), 'models', 'static-embedding');
    try {
      const loaded = loadStaticModel(dir);
      if (loaded.ok && loaded.model) cachedRerankModel = loaded.model;
    } catch { cachedRerankModel = null; }
  }
  const model = cachedRerankModel;
  if (!model) return null;
  return (text: string) => { try { return embed(String(text ?? ''), model); } catch { return null; } };
}

/** Reset the cached embedder — tests only. */
export function __resetRerankModel(): void { cachedRerankModel = undefined; lastRerankLoadAttempt = 0; }

/**
 * Advisory semantic re-rank of already-gated passages. Never a gate: it re-orders only,
 * preserves the full set (no drops/adds), and returns the incoming (keyword) order
 * unchanged when no embedder is available or any single embedding fails.
 */
export function semanticRerank<T extends { text: string }>(
  query: string,
  passages: T[],
  embedder?: PassageEmbedder | null,
): T[] {
  // Fewer than two passages can never be reordered — return BEFORE resolving the default embedder,
  // so a re-rank that cannot change the result never loads/parses the weights file (an eager default
  // argument would have read the ~128MB model synchronously even here).
  if (passages.length < 2) return passages;
  const resolved = embedder === undefined ? defaultPassageEmbedder() : embedder;
  if (!resolved) return passages;
  let qv: Float32Array | null;
  try { qv = resolved(String(query ?? '')); } catch { return passages; }
  if (!qv) return passages;
  const vectors = passages.map((p) => { try { return resolved(String(p.text ?? '')); } catch { return null; } });
  if (vectors.some((v) => !v)) return passages; // any failure -> keep keyword order (never a partial drop)
  return passages
    .map((p, idx) => ({ p, idx, sim: similarity(qv as Float32Array, vectors[idx] as Float32Array) }))
    .sort((a, b) => (b.sim - a.sim) || (a.idx - b.idx)) // stable: ties keep keyword order
    .map((s) => s.p);
}

// ── ANSWERABILITY LEAD ────────────────────────────────────────────────────────
// The semantic re-rank orders passages by raw topical similarity, so the LEAD (the
// passage that anchors the spoken answer) is the one most SIMILAR to the question —
// which is not the same as the one that ANSWERS it. "How much did menu prices rise?"
// is most-similar to a sentence that restates the question's own words, while the
// sentence that actually carries "rose 4.4%" ranks just below. This is a LIGHT,
// deterministic answerability score: it rewards a passage for carrying the ANSWER
// SHAPE the question asks for (a figure for how-much/how-many, a date for when, a
// causal clause for why, a named entity for who) plus a direct declarative form.
// STRICTLY ADVISORY and PRESENTATION-ONLY, exactly like the official-first lead: it
// floats ONE best-answering passage to the front and preserves every other passage
// in its incoming (semantic) order — it never admits, rejects, or drops anything, so
// keyword coverage upstream stays the sole gate. Purely lexical: no model, no network.

/** How well a passage reads as a direct ANSWER to the question (not merely on-topic). */
export function answerabilityScore(query: string, passage: string): number {
  const q = String(query ?? '').toLowerCase();
  const p = String(passage ?? '');
  const trimmed = p.trim();
  if (!trimmed) return 0;
  const lower = p.toLowerCase();
  let score = 0;

  // Expected answer SHAPE, inferred from the question. A passage carrying the shape the
  // question asks for is far likelier to answer it than one that only shares its topic.
  const wantsNumber = /\bhow (?:much|many|old|far|fast|big|tall|long)\b|\bprice|\bcost|\bpercent|%|\brate\b|\bfigure\b|\bhow long\b/.test(q);
  const wantsDate = /\bwhen\b|\bwhat year\b|\bwhat date\b|\bwhat time\b/.test(q);
  const wantsWho = /\bwho\b/.test(q);
  const wantsWhy = /\bwhy\b|\bhow come\b/.test(q);
  const wantsHow = /\bhow (?:to|do|does|did|can|could|should|would)\b/.test(q);

  if (wantsNumber && /\$?\d[\d,.]*\s?(?:%|percent|percentage|million|billion|thousand|dollars?|cents?|usd|eur|gbp|years?|months?|days?|hours?)?/i.test(p)) score += 3;
  if (wantsDate && /\b(?:19|20)\d{2}\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d/i.test(p)) score += 3;
  if (wantsWho && /\b[A-Z][a-z]+\s+[A-Z][a-z]+\b/.test(p)) score += 2;               // a capitalized full name
  if (wantsWhy && /\b(?:because|due to|since|as a result|owing to|thanks to|the reason|caused by|driven by)\b/.test(lower)) score += 3;
  if (wantsHow && /\b(?:first|then|next|step|by |you can|need to|should|process|method|in order to)\b/.test(lower)) score += 2;

  // A DIRECT declarative answer states the subject then asserts. A passage that is itself a
  // question, or a title-cased fragment, answers less well than a full sentence.
  if (/[.!]["')\]]?$/.test(trimmed)) score += 1;   // ends as a statement
  if (/\?["')\]]?$/.test(trimmed)) score -= 1;      // a question is not an answer
  // Copular / definitional cue ("X is/are/means/refers to ...") reads as a direct answer.
  if (/\b(?:is|are|was|were|means|refers to|defined as|equals|amounts to)\b/.test(lower)) score += 1;

  return score;
}

/**
 * Float the single best-ANSWERING passage to the lead, preserving every other passage in its
 * incoming order (stable). Advisory and lead-only: it reorders, never drops/adds, and returns the
 * incoming order UNCHANGED when answerability does not distinguish a passage (no passage shows an
 * answer shape) or the incoming lead already is the most answerable — so it only ever REFINES the
 * lead the semantic re-rank produced, and ties keep the earlier (more-similar) passage.
 */
export function leadByAnswerability<T extends { text: string }>(query: string, passages: T[]): T[] {
  if (passages.length < 2) return passages;
  let bestIdx = 0;
  let bestScore = answerabilityScore(query, String(passages[0].text ?? ''));
  for (let i = 1; i < passages.length; i += 1) {
    const s = answerabilityScore(query, String(passages[i].text ?? ''));
    if (s > bestScore) { bestScore = s; bestIdx = i; } // strict '>' → ties keep the earlier passage
  }
  if (bestIdx === 0 || bestScore <= 0) return passages;  // nothing to promote — keep semantic order
  return [passages[bestIdx], ...passages.filter((_, i) => i !== bestIdx)];
}

/** Registrable domain (last two labels) — the unit of an independent VIEWPOINT for source diversity. */
const registrableDomain = (url?: string): string => {
  try { return new URL(String(url || '')).hostname.toLowerCase().split('.').slice(-2).join('.'); } catch { return ''; }
};

/**
 * DIVERSITY-AWARE read selection. Spread the limited read budget across DISTINCT owners (registrable
 * domains) so the evidence shows independent VIEWPOINTS — not several pages from one site (the operator's
 * "no single source; an equal spread" goal). Hits arrive ranked, so take the best source of each NEW
 * domain first, then backfill any remaining slots with the next-best regardless of domain.
 */
export function selectDiverseReadSet<T extends { url?: string }>(rankedHits: T[], max: number): T[] {
  const seen = new Set<string>();
  const oncePerDomain: T[] = [];
  const backfill: T[] = [];
  for (const hit of rankedHits) {
    const dom = registrableDomain(hit.url);
    if (dom && !seen.has(dom)) { seen.add(dom); oncePerDomain.push(hit); } else backfill.push(hit);
  }
  return [...oncePerDomain, ...backfill].slice(0, Math.max(0, max));
}

// A figure-shaped question whose read passages carry DIFFERENT figures has conflicting claims — the early
// exit then waits for a second source instead of speaking the first number it saw.
const FIGURE_ASK = /\b(?:how\s+(?:many|much|tall|high|deep|long|big|old|far)|what\s+year|when\b|population|price|cost|score|rate)\b/i;
export function passagesDisagree(question: string, passages: Array<{ text: string }>): boolean {
  if (!FIGURE_ASK.test(question)) return false;
  const figures = new Set(passages
    .map((p) => (p.text.match(/\d[\d,]*(?:\.\d+)?/)?.[0] ?? '').replace(/,/g, ''))
    .filter(Boolean));
  return figures.size >= 2;
}

/**
 * Search → read → quote, under a PROPORTIONAL research budget (research-effort.ts): the question's
 * effort tier is classified before anything is fetched, every search and page read is counted against
 * it, and ONE `research-effort` log line records what the turn actually spent.
 */
export async function groundAnswer(query: string, options: GroundOptions = {}): Promise<GroundingResult> {
  const text = String(query ?? '').trim();
  const effort = options.researchTier
    ? { tier: options.researchTier, reason: 'pinned by caller' }
    : classifyResearchEffort(text);
  const budget: ResearchBudget = { ...researchBudgetFor(effort.tier), ...(options.researchBudget ?? {}) };
  const meter = createResearchMeter(effort.tier, effort.reason, budget);
  // What the operator is told about the Chrome lane (not connected, came back empty) rides with the answer.
  const searchNotes = new Set<string>();
  const within = await groundAnswerWithin(text, options, meter, searchNotes);
  const note = [...searchNotes].join(' ');
  const result: GroundingResult = !note ? within
    : within.grounded ? { ...within, searchNote: note } : { ...within, reason: `${within.reason.replace(/\s*$/, '')} ${note}` };
  const fromCache = result.grounded && !!result.servedFromCache;
  // Nothing was searched (empty/unsearchable question, or cancelled before discovery): no research turn.
  if (!fromCache && meter.searches === 0 && meter.discoveryRequests === 0 && meter.reads === 0) return result;
  const researchEffort: ResearchEffortSummary = {
    tier: meter.tier, reason: meter.reason, searches: meter.searches, discoveryRequests: meter.discoveryRequests,
    reads: meter.reads, resolves: meter.resolves, resolvesSaved: meter.resolvesSaved, earlyExit: meter.earlyExit,
    ms: Date.now() - meter.startedAt,
  };
  const sourceUrls = result.grounded ? result.sources.map((source) => source.url) : [];
  const citedUrls = result.grounded
    ? [...new Set(result.passages.filter((p) => !p.belowStrictFloor).map((p) => p.url))]
    : [];
  settleResearchTurn(options.tenantId ?? '', {
    ...researchEffort, grounded: result.grounded, fromCache, sourceUrls, citedUrls,
    // Never capture more pages than were read (a cached answer read its cited pages on an earlier turn),
    // and never more than the tier's read budget.
    captureCap: Math.min(budget.maxReads, fromCache ? citedUrls.length : meter.reads),
  });
  return { ...result, researchEffort };
}

async function groundAnswerWithin(text: string, options: GroundOptions, meter: ResearchMeter, searchNotes: Set<string>): Promise<GroundingResult> {
  if (!text) return { grounded: false, query: text, reason: 'No question was asked.', unread: [] };
  // A fragment with no searchable content (a bare stop-word like "you", ambient garble) must not trigger a
  // reach-out — this short-circuits BEFORE any search, covering every groundAnswer caller (/turn and /evaluate).
  if (isUnsearchableQuery(text)) return { grounded: false, query: text, reason: 'That did not resolve to a searchable question.', unread: [] };

  // THE OPERATOR'S CHROME (browser-search.ts): searches, his own signed-in platform pages, and re-reads of pages
  // that wall off an anonymous server fetch. Live only on a real run; tests inject it.
  const chrome: ChromeSearchLane | null = options.browser !== undefined ? options.browser
    : (!options.search && !options.fetcher && options.tenantId ? { lane: browserLane(options.tenantId), reader: defaultBrowserReader(options.tenantId) } : null);
  // A question about his OWN account on a platform ("my GitHub notifications") is that page, read as him —
  // never a web search, never an API key. Volatile, so it is neither served from nor stored in the cache.
  const own = ownPlatformPage(text);
  if (own && chrome && chrome.lane.mode !== 'api-only') {
    if (chrome.lane.state !== 'LIVE') {
      return { grounded: false, query: text, unread: [], reason: `I read your ${own.platform.name} ${own.page} as you, in your signed-in Chrome. ${chrome.lane.state === 'OUTDATED'
        ? 'Your Chrome connector is connected but needs a reload in Chrome (Manage Extensions → reload arrow on Solomon Chrome Connector) before it can read pages.'
        : "Your Chrome connector isn't connected; connect it from the Solomon Chrome Connector popup in Chrome."} No API key is needed once it is.` };
    }
    meter.reads += 1;
    const page = await chrome.reader(own.url, 'platform', { signal: options.signal, deadlineMs: 12_000 });
    if (page.state !== 'READ' || !page.text.trim()) {
      return { grounded: false, query: text, unread: [{ url: own.url, reason: page.reason ?? 'no readable text' }],
        reason: `I opened your ${own.platform.name} ${own.page} in Chrome but could not read it: ${page.reason ?? 'the page had no readable text.'}` };
    }
    const lines = page.text.split('\n').map((line) => line.trim()).filter((line) => line.length >= 12).slice(0, Math.max(4, options.maxPassages ?? 8));
    const terms = queryTerms(text);
    const title = page.title || `${own.platform.name} ${own.page}`;
    return {
      grounded: true, query: text, unread: [],
      passages: lines.map((line) => ({ text: line, url: page.url, title, score: Math.max(options.minScore ?? 3, scorePassage(line, terms)) })),
      sources: [{ url: page.url, title }],
      injectionWarnings: page.injectionWarnings, searchProvider: `chrome:${own.platform.id}`,
      compiledSearchQuery: own.url, searchKeywords: [], searchQueries: [], counterQueries: [], counterHitsRejected: 0,
      sourceMix: `Your own ${own.platform.name} ${own.page}, read in your signed-in Chrome${page.receiptId ? ` (read receipt ${page.receiptId})` : ''}. Nothing was changed.`,
      searchedForCounterEvidence: false,
    };
  }

  const baseFetcher = options.fetcher ?? ((url: string) => fetchPublicPage(url, { reason: 'grounded answer', signal: options.signal, ...(options.perFetchTimeoutMs ? { policy: { timeoutMs: options.perFetchTimeoutMs } } : {}) }));
  // A page that walls off the anonymous fetch (sign-in, bot wall, 429) is read once more in his Chrome, at most
  // twice a turn and only while the turn still has time for it.
  const fetcher = chrome?.lane.state === 'LIVE'
    ? withChromePageFallback(baseFetcher, chrome.reader, { maxReads: 2, deadlineAt: options.deadlineAt ?? Date.now() + 15_000, signal: options.signal })
    : baseFetcher;
  const maxPages = options.maxPages ?? 6; // widened (was 3) for a DIVERSE multi-source spread; the read set is domain-diversified below and the answer-lane wall-clock still bounds total latency
  const maxPassages = options.maxPassages ?? 6;
  const minScore = options.minScore ?? 3;
  const unread: Array<{ url: string; reason: string }> = [];

  // A cached answer is served ONLY when the question is not time-sensitive, and
  // it always declares how old its evidence is.
  // The volatility rule is applied on READ too, not only on store — an answer stored before a marker was
  // added (or under an older rule) must never be served for a question about the present moment.
  if (cacheReadEnabled(options) && isCacheable(text).cacheable) {
    const cached = answerCache.get(text);
    if (cached.hit) {
      return { ...cached.value, servedFromCache: cacheServeMeta('memory', cached.ageMs, cached.readAt) };
    }
    // DURABLE TIER — the in-memory answer cache forgets on restart, so a repeated question
    // re-ran the whole search→read→synthesis path every session. Recall the remembered answer
    // from the spine, re-warm the fast tier, and declare its age. Fail-open by construction.
    const durable = recallLearnedAnswer<GroundedAnswer>(options.tenantId ?? '', text);
    if (durable.hit) {
      answerCache.set(text, durable.answer);
      return { ...durable.answer, servedFromCache: cacheServeMeta('durable', durable.ageMs, durable.storedAt) };
    }
  }

  const compiled = compileSearchQuery(text);
  // Discovery has its own tight transport budget. Passing the later page-reader
  // fetcher here accidentally gave each RSS redirect chain up to the full 7s
  // article-read timeout and consumed the whole interactive deadline before a
  // single accepted headline could be returned.
  const rawSearch = options.search ?? ((q: string) => searchWeb(q, {
    ...(options.fetcher ? { fetcher: options.fetcher } : {}),
    signal: options.signal,
    newsQuestion: text,
    // PROPORTIONAL RESEARCH: the news lane sends no more distinct queries than the budget has left, and a
    // SIMPLE ask never fans OSIRIS/Bing out in parallel (research-effort.ts).
    ...(Number.isFinite(meter.searchesLeft()) ? { maxQueries: Math.max(1, meter.searchesLeft()) } : {}),
    ...(meter.tier === 'SIMPLE' ? { lean: true } : {}),
    // A CURRENT figure also needs the open web: the factual ladder returns on Wikipedia's first hit, and
    // Wikipedia keeps a city's population in its infobox, not its prose (measured 2026-09-23 — the answer
    // quoted "Phoenix has the largest urban Native American population…" and no figure). entityLookup
    // CARRIES the factual hits and still queries the open web.
    ...(options.entityLookup || isCurrentFigureQuestion(text) ? { entityLookup: true } : {}),
    tenantId: options.tenantId,
    browser: chrome,
  }));
  // Every search is counted against the turn's budget: distinct queries issued (a same-query provider
  // fallback is not a second search) and the raw provider requests behind them.
  const search = async (q: string) => {
    const found = await rawSearch(q) as { hits: SearchHit[]; provider: string; tried: string[]; softBlocked?: string[]; queries?: string[]; browserNote?: string };
    if (found.browserNote) searchNotes.add(found.browserNote);
    meter.searches += Math.max(1, new Set(found.queries ?? [q]).size);
    meter.discoveryRequests += Math.max(1, found.tried?.length ?? 1);
    return found;
  };
  // A current figure's official-estimate search does not depend on the first pass, so it runs IN PARALLEL
  // with it (sequentially it pushed the research route past its 18s budget — measured live 2026-09-23).
  // Only when the budget has room for it alongside the first search.
  const figureQuery = isCurrentFigureQuestion(text) && meter.searchesLeft() >= 2 ? officialFigureQuery(compiled.query) : null;
  const figureSearch = figureQuery
    ? (search(figureQuery) as Promise<{ hits: SearchHit[] }>).catch(() => ({ hits: [] as SearchHit[] }))
    : null;
  // MODEL REGISTRY (model-registry-source.ts): a question naming an open-weight model reads its Hugging Face
  // record — publisher, licence, parameters, GGUF sizes — IN PARALLEL with the web search. Those facts are
  // registry fields, not blog prose; the web lane alone answered a model question from one search fragment.
  const registryQuestion = detectModelRegistryQuestion(text);
  const registryStartedAt = Date.now();
  const registrySearch: Promise<RegistryPassage[]> = registryQuestion && !options.signal?.aborted
    ? fetchModelRegistryPassages(registryQuestion, fetcher)
      .catch((error) => { logger.warn('model-registry', 'registry lookup failed', { error: error instanceof Error ? error.message : String(error) }); return [] as RegistryPassage[]; })
      .then((found) => {
        // One line per model question, so a live turn shows whether the registry record reached the answer.
        logger.info('model-registry', found.length ? 'registry record found' : 'no registry record', {
          searches: registryQuestion.searches.slice(0, 2), passages: found.length, ms: Date.now() - registryStartedAt, aborted: options.signal?.aborted === true,
        });
        return found;
      })
    : Promise.resolve([]);
  // THE SHOW'S OWN FEED (latest-episode.ts): "what happened in PBD's latest episode" reads the newest episode
  // from the show's podcast feed IN PARALLEL with the web search — the feed names it with its date; a
  // search page about the show rarely does.
  const episodeAsk = parseLatestEpisodeAsk(text);
  const episodeSearch: Promise<EpisodePassage[]> = episodeAsk && !options.signal?.aborted
    ? fetchLatestEpisodePassages(episodeAsk, fetcher)
      .catch(() => [] as EpisodePassage[])
      .then((found) => {
        logger.info('latest-episode', found.length ? 'show feed read' : 'show not found in the podcast directory', { show: episodeAsk.show, passages: found.length });
        return found;
      })
    : Promise.resolve([]);
  // CANONICAL ARTICLE (canonical-article.ts): a specific fact about a named subject is read from that
  // subject's own article, resolved by exact title IN PARALLEL with search — search ranking alone missed
  // "Grand Canyon" for "how deep is the grand canyon". Fails soft to null; search is unchanged.
  const lookupCanonical = options.canonicalLookup
    ?? (options.search ? null : (subj: string) => findCanonicalArticle(subj, (url) => fetchPublicJson(url, { reason: 'canonical article lookup', signal: options.signal }), attributeArticleOf(text)));
  const subject = lookupCanonical && /^(how|what|who|when|where|which)\b/i.test(text) ? subjectOfQuestion(text) : null;
  const canonicalLookup: Promise<CanonicalArticle | null> = subject && lookupCanonical && !options.signal?.aborted
    ? lookupCanonical(subject).catch(() => null)
    : Promise.resolve(null);
  const first = await search(compiled.query) as { hits: SearchHit[]; provider: string; tried: string[]; softBlocked?: string[]; queries?: string[] };
  const { provider, tried, softBlocked } = first;
  let { hits, queries } = first;
  // OFFICIAL SOURCES (official-source.ts): a comparison of named products whose first pass found none of
  // the makers' DOCS pages (a case study on their domain is not docs) gets ONE extra search for their
  // documentation; its hits join the candidates.
  const brands = brandsOf(text);
  // A current figure (population, rate, price…) gets ONE extra search for the official estimate
  // (answer-freshness.ts) — even when an official source already answered: live, the stale "1.7 million
  // as of July 2024" WAS the city's own .gov page, and the newer Census estimate was never searched for.
  // At most one extra query per turn; freshness then decides between the official sources.
  if (figureSearch) {
    const figure = await figureSearch;
    const seenUrls = new Set(hits.map((h) => h.url));
    const extra = (figure.hits ?? []).filter((h) => !seenUrls.has(h.url));
    if (extra.length) { hits = [...hits, ...extra]; queries = [...(queries ?? [compiled.query]), figureQuery!]; }
  }
  // SUPERLATIVE RESTATEMENT (superlative-question.ts): sources state a landform's height as its HIGHEST
  // POINT — "tallest mountain in Arizona" found only solar-system and building lists, never the pages
  // naming Humphreys Peak. Same one-extra-query budget as the figure and docs searches.
  const superlativeAsk = parseSuperlativeAsk(text) !== null;
  const restatedQuery = figureSearch ? null : superlativeRestatedQuery(text);
  // Its top hits get RESERVED read slots below (like the canonical article): ranked against the literal
  // question words they lose to the very lists that caused the miss, and are never opened.
  let restatedHits: SearchHit[] = [];
  if (restatedQuery && meter.searchesLeft() > 0 && !options.signal?.aborted) {
    try {
      const restated = await search(restatedQuery) as { hits: SearchHit[] };
      const seenUrls = new Set(hits.map((h) => h.url));
      restatedHits = (restated.hits ?? []).filter((h) => !seenUrls.has(h.url)).slice(0, 2);
      if (restatedHits.length) { hits = [...restatedHits, ...hits]; queries = [...(queries ?? [compiled.query]), restatedQuery]; }
    } catch { /* the first pass stands */ }
  }
  // TWO-SIDED OUTLOOK: "which stocks are most likely to be bullish OR to fall" asks for both directions, and one search
  // returns the upside lists only ("stocks that could rally"), leaving the downside unanswered (live 2026-10-08, sbench
  // sb-muz83nuk-qjzs). One extra search for the downside; its top hits get reserved read slots like the restatement's.
  const downsideQuery = figureSearch || restatedQuery ? null : twoSidedOutlookQuery(text);
  if (downsideQuery && meter.searchesLeft() > 0 && !options.signal?.aborted) {
    try {
      const down = await search(downsideQuery) as { hits: SearchHit[] };
      const seenUrls = new Set(hits.map((h) => h.url));
      const extra = (down.hits ?? []).filter((h) => !seenUrls.has(h.url)).slice(0, 2);
      if (extra.length) { restatedHits = [...restatedHits, ...extra]; hits = [...extra, ...hits]; queries = [...(queries ?? [compiled.query]), downsideQuery]; }
    } catch { /* the first pass stands */ }
  }
  const docsQuery = figureSearch || restatedQuery || downsideQuery ? null : (!hasOfficialDocsHit(hits, brands) ? officialDocsQuery(text) : null);
  if (docsQuery && meter.searchesLeft() > 0 && !options.signal?.aborted) {
    try {
      const docs = await search(docsQuery) as { hits: SearchHit[] };
      const seenUrls = new Set(hits.map((h) => h.url));
      const extra = (docs.hits ?? []).filter((h) => !seenUrls.has(h.url));
      if (extra.length) { hits = [...hits, ...extra]; queries = [...(queries ?? [compiled.query]), docsQuery]; }
    } catch { /* the first pass stands */ }
  }
  const softBlockedNote = softBlocked && softBlocked.length > 0
    ? ` ${softBlocked.join(' and ')} answered but returned no results, which is a bot block rather than an empty web.`
    : '';
  const registryPassages = await registrySearch;
  const episodePassages = await episodeSearch;
  if (hits.length === 0 && registryPassages.length === 0 && episodePassages.length === 0) {
    return {
      grounded: false, query: text, unread, searchQueries: queries ?? [compiled.query], candidates: 0,
      reason: `No search provider returned results for this question (tried ${tried.join(', ')}).${softBlockedNote} I will not answer from a template instead — I do not know.`,
    };
  }

  const terms = queryTerms(text);
  const passages: GroundedPassage[] = [];
  const sources: Array<{ url: string; title: string }> = [];
  const injectionWarnings: string[] = [];
  const tickerMentions: Array<{ name: string; ticker: string; url: string }> = [];

  // Google News RSS is itself a live, structured index. Its links are Google
  // redirect wrappers, so attempting to scrape them produces an empty Google
  // shell. Preserve the current headlines as headline-level evidence instead;
  // the renderer can open the live result and the answer must describe them as
  // headlines, not pretend full publisher articles were read.
  if (provider === 'current-news-multi-source') {
    const digestRead = newsSubjectTerms(text).length === 0;
    const selectedHits = hits.slice(0, maxPassages);
    const shallowFrom = (headlineHits: typeof selectedHits) => ({
      deepPassages: [] as GroundedPassage[],
      fallbackPassages: headlineHits.map((hit) => {
        const discovery = hit.provider === 'osiris-news' ? 'OSIRIS' : hit.provider;
        const indexedText=String(hit.snippet||hit.title).trim();
        return {text:`Current indexed summary: ${indexedText}.${hit.publishedAt?` Published ${hit.publishedAt.slice(0,10)}.`:''}`,url:hit.url,title:hit.title,score:scorePassage(`${hit.title} ${indexedText}`,terms),belowStrictFloor:true,publishedAt:hit.publishedAt,discoveredVia:discovery};
      }),
      newsSources: headlineHits.map((hit) => ({url:hit.url,title:hit.title,publishedAt:hit.publishedAt,discoveredVia:hit.provider === 'osiris-news' ? 'OSIRIS' : hit.provider})),
      headlineInjectionWarnings: headlineHits.flatMap((hit) => detectInjectionAttempts(hit.title).map((attempt) => `${hit.url} — ${attempt}`)),
    });

    // Publisher enrichment is valuable, but it is optional on an interactive
    // turn. If redirects or article bodies are slow, return the already accepted
    // live RSS summaries before the outer answer deadline instead of throwing
    // away dozens of real results. A deeper task can continue full page reads.
    const enrichmentController = new AbortController();
    const enrichmentSignal = options.signal ? AbortSignal.any([options.signal, enrichmentController.signal]) : enrichmentController.signal;
    const enrichmentFetcher = options.fetcher ?? ((url: string) => fetchPublicPage(url, { reason:'current news publisher enrichment', signal:enrichmentSignal, policy:{ timeoutMs:options.perFetchTimeoutMs ?? 4_000 } }));
    // PROPORTIONAL READS (research-effort.ts): only the top `readCap` headlines are followed to their
    // publisher; the rest stay headline-level evidence without a single fetch. A feed item that carries its
    // publisher article URL is read DIRECTLY (no wrapper round trip); a bare Google wrapper is resolved at
    // most once per read slot, and a wrapper that fails to resolve is SKIPPED — never re-fetched as if it
    // were the article, never retried while its failure is remembered. SIMPLE reads the first source alone
    // and stops as soon as it grounds the answer.
    const readCap = Math.min(selectedHits.length, meter.readsLeft());
    const needSources = meter.budget.earlyExitSources;
    const enrich = (async () => {
      const deepPassages:GroundedPassage[]=[];
      const fallbackPassages:GroundedPassage[]=[];
      const newsSources:GroundedAnswer['sources']=[];
      const headlineInjectionWarnings=[...shallowFrom(selectedHits).headlineInjectionWarnings];
      const headlineFallback=(hit:SearchHit)=>{
        const discovery=hit.provider==='osiris-news'?'OSIRIS':hit.provider;
        const indexedText=String(hit.snippet||hit.title).trim();
        fallbackPassages.push({text:`Current indexed summary: ${indexedText}.${hit.publishedAt?` Published ${hit.publishedAt.slice(0,10)}.`:''}`,url:hit.url,title:hit.title,score:scorePassage(`${hit.title} ${indexedText}`,terms),belowStrictFloor:true,publishedAt:hit.publishedAt,discoveredVia:discovery});
        newsSources.push({url:hit.url,title:hit.title,publishedAt:hit.publishedAt,discoveredVia:discovery});
      };
      const readOne=async(hit:SearchHit):Promise<{hit:SearchHit;page:FetchOutcome|null;skipped?:string}>=>{
        const wrapped=isGoogleNewsWrapper(hit.url);
        if(hit.publisherArticleUrl){
          if(wrapped) meter.resolvesSaved+=1;
          meter.reads+=1;
          return {hit:{...hit,url:hit.publisherArticleUrl},page:await fetchCandidate(enrichmentFetcher,hit.publisherArticleUrl)};
        }
        if(wrapped){
          if(wrapperRecentlyFailed(hit.url)){ meter.resolvesSaved+=1; return {hit,page:null,skipped:'The publisher link behind this headline failed to resolve recently; kept as a headline, not re-fetched.'}; }
          meter.resolves+=1;
          const resolved=await resolveGoogleNewsRedirect(enrichmentFetcher,hit.url,enrichmentSignal);
          if(!resolved.resolved) return {hit,page:null,skipped:'The publisher link behind this headline could not be resolved; kept as a headline, not re-fetched.'};
          meter.reads+=1;
          return {hit:{...hit,url:resolved.url},page:resolved.page??await fetchCandidate(enrichmentFetcher,resolved.url)};
        }
        meter.reads+=1;
        return {hit,page:await fetchCandidate(enrichmentFetcher,hit.url)};
      };
      let deepSources=0;
      const digest=({hit,page,skipped}:{hit:SearchHit;page:FetchOutcome|null;skipped?:string})=>{
        const discovery=hit.provider==='osiris-news'?'OSIRIS':hit.provider;
        if(page&&page.ok){
          const extracted=extractPage(page.body,page.url);
          for(const attempt of detectInjectionAttempts(extracted.text)) headlineInjectionWarnings.push(`${page.url} — ${attempt}`);
          const titleKey=extracted.title.toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
          // A general digest has no subject, so its only "term" is the word news — which scored a page's
          // footer ("© 2026 Guardian News & Media Limited") as the reporting and counted it as a full article
          // read (no longer "summary-level", so the confidence cap lifted). A digest passage must be about THE
          // STORY ITS HEADLINE NAMES; a topic digest keeps the question's subject terms.
          const headlineTerms=digestRead?queryTerms(hit.title.replace(/\s+[-–|]\s+[^-–|]+$/,'')).filter(t=>!NEWS_BRIEFING_SUBJECTS.has(t)&&!/^\d{4}$/.test(t)):[];
          const passageTerms=digestRead?headlineTerms:terms;
          const coverageFloor=digestRead?0.3:0.6;
          const scored=passageTerms.length===0?[]:splitSentences(extracted.text).filter(sentence=>!dropsAsTitleEcho(sentence,titleKey)).map(sentence=>({text:sentence,url:page.url,title:extracted.title||hit.title,score:scorePassage(sentence,passageTerms),publishedAt:hit.publishedAt,discoveredVia:discovery})).filter(p=>p.score>=minScore&&termCoverage(p.text,passageTerms)>=coverageFloor).sort((a,b)=>b.score-a.score).slice(0,2);
          if(scored.length){deepPassages.push(...scored);newsSources.push({url:page.url,title:extracted.title||hit.title,publishedAt:hit.publishedAt,discoveredVia:discovery});deepSources+=1;noteGroundingPageRead(page.url,page.body,{truncated:page.truncated});return;}
          unread.push({url:page.url,reason:'Page opened, but no passage met the question relevance floor.'});
        }else if(page) unread.push({url:hit.url,reason:`${page.code}: ${page.reason}`});
        else if(skipped) unread.push({url:hit.url,reason:skipped});
        headlineFallback(hit);
      };
      const toFollow=selectedHits.slice(0,readCap);
      const waves=needSources>0&&toFollow.length>1?[toFollow.slice(0,1),toFollow.slice(1)]:[toFollow];
      const notFollowed=selectedHits.slice(readCap);
      for(const [i,wave] of waves.entries()){
        if(i>0&&deepSources>=needSources&&!passagesDisagree(text,deepPassages)){ meter.earlyExit=true; notFollowed.unshift(...wave); break; }
        if(enrichmentSignal.aborted){ notFollowed.unshift(...wave); break; }
        for(const followed of await Promise.all(wave.map(readOne))) digest(followed);
      }
      for(const hit of notFollowed) headlineFallback(hit);
      return {deepPassages,fallbackPassages,newsSources,headlineInjectionWarnings};
    })();
    enrich.catch(()=>undefined);
    const enrichmentBudgetMs=(options.perFetchTimeoutMs??7_000)<=3_000?2_500:5_000;
    let timer:ReturnType<typeof setTimeout>|undefined;
    const enriched=await Promise.race([enrich,new Promise<null>((resolve)=>{timer=setTimeout(()=>{enrichmentController.abort('NEWS_ENRICHMENT_SOFT_DEADLINE');resolve(null);},enrichmentBudgetMs);})]);
    if(timer) clearTimeout(timer);
    const {deepPassages,fallbackPassages,newsSources,headlineInjectionWarnings}=enriched??shallowFrom(selectedHits);
    const passages=[...deepPassages,...fallbackPassages].slice(0,maxPassages);
    const shallow=deepPassages.length===0;
    const result: GroundedAnswer = {
      grounded: true,
      query: text,
      passages,
      sources: newsSources.filter(source=>passages.some(p=>p.url===source.url)),
      injectionWarnings: headlineInjectionWarnings, unread, searchProvider: provider,
      compiledSearchQuery: compiled.query, searchKeywords: compiled.keywords,
      searchQueries: queries ?? [compiled.query], belowStrictFloor: shallow,
      counterQueries: [], counterHitsRejected: 0,
      sourceMix: deepPassages.length
        ? `${deepPassages.length} publisher passage(s) read; ${fallbackPassages.length} discovery summary fallback(s). OSIRIS is a discovery source, not an authority.`
        : 'Live discovery summaries only; publisher article bodies were not successfully grounded.',
      searchedForCounterEvidence: false,
    };
    if (!options.search && !options.fetcher && answerCache.set(text, result).stored) rememberLearnedAnswer(options.tenantId ?? '', text, result);
    return result;
  }

  // The same drift gate as the counter-search. A weak provider returns pages
  // that merely CONTAIN the words — a Stack Exchange thread about tipping
  // matched "restaurant" and "prices" — and fetching them wastes the budget on
  // noise that then has to be filtered downstream anyway.
  // Rank by what the source IS before spending a fetch on it: a trade
  // publication reads before a forum thread, which reads before a listicle.
  // Nothing is dropped — ranking decides what is read FIRST, within the budget.
  // Rank first, then PREFER on-topic — but never let the pre-fetch relevance filter empty the
  // candidate set. When it would discard every hit (a broad or time-relative query whose subject
  // is a short token with no strong title anchor), fall back to the ranked full list and let the
  // passage-level coverage/score gate below — the real anti-fabrication floor — decide. Reading a
  // few extra pages costs one fetch each; discarding all of them wrongly costs the whole answer.
  // The makers' own pages for the products named in the question are read FIRST (nothing dropped).
  const rankedHits = preferOfficial(rankSources(hits), brands);
  // A maker's own docs for a product the question names is on-topic even without the question's anchor
  // word — "Migrate from Pages to Workers" never says "restaurant", yet it is what settles the question.
  // In a comparison of named products, ANY page on a maker's own site is on-topic (its pricing page is titled
  // "Stripe Pricing & Fees", never "card payments at a taco shop").
  const comparison = isProductComparison(text);
  const onTopicHits = rankedHits.filter((h) => hitIsOnTopic(h, terms) || isOfficialDocs(h.url, brands) || (comparison && officialBrandOf(h.url, brands) !== null));
  const readList = onTopicHits.length > 0 ? onTopicHits : rankedHits;
  const offTopicHits = hits.length - onTopicHits.length;
  // Fetch the candidate pages CONCURRENTLY. The network read is the slow part, and reading
  // them one-at-a-time — a serial chain of up to `maxPages` full-page (~1MB) downloads — is
  // what blew the voice research budget: grounding timed out and the boxes stayed empty even
  // though the sources were sitting right there. Fetching in parallel makes the wall-clock the
  // SLOWEST single page instead of their SUM. Extraction/scoring stays sequential below (fast,
  // pure CPU, stable order) so nothing about the anti-fabrication floor changes.
  const canonical = await canonicalLookup;
  const presentRole = asksPresentRole(text);
  const canonicalHits: SearchHit[] = [canonical, canonical?.alsoRead]
    .filter((c): c is CanonicalArticle => Boolean(c))
    .map((c) => ({ url: c.url, title: c.title, provider: 'wikipedia-canonical' }) as SearchHit);
  // "Capital of Canada" resolves to "Ottawa": on topic by construction, though its title shares no question word.
  const attributePageUrl = canonical?.viaAttribute ? canonical.url : null;
  // The subject's own article is read FIRST and always inside the page budget; any duplicate is dropped.
  const reserved = [...canonicalHits, ...restatedHits.filter((h) => !canonicalHits.some((c) => c.url === h.url))];
  const reservedUrls = new Set(reserved.map((h) => h.url));
  // PROPORTIONAL READS (research-effort.ts): the primary pass reads at most the tier's read budget,
  // keeping room for the counter-search pages a decision question will read next.
  const wantsCounterPass = (options.counterSearch ?? deservesCounterSearch(text)) && meter.searchesLeft() > 0;
  const counterReserve = wantsCounterPass && Number.isFinite(meter.budget.maxReads)
    ? Math.min(options.maxCounterPages ?? 2, Math.floor(meter.budget.maxReads / 2))
    : 0;
  const readPages = Math.max(0, Math.min(maxPages, meter.readsLeft() - counterReserve));
  const toRead = reserved.length
    ? [...reserved, ...selectDiverseReadSet(readList.filter((h) => !reservedUrls.has(h.url)), readPages)].slice(0, Math.max(readPages, Math.min(reserved.length, meter.readsLeft())))
    : selectDiverseReadSet(readList, readPages);
  // SIMPLE reads the best candidate ALONE first; the rest of the budget is read (in parallel) only when
  // that page did not ground the answer — or its figures disagree and a second source must settle it.
  const needSources = meter.budget.earlyExitSources;
  // Both canonical articles (an attribute article and the subject's own) are read together in the first wave.
  const firstWave = Math.max(1, canonicalHits.length);
  const readWaves = needSources > 0 && toRead.length > firstWave ? [toRead.slice(0, firstWave), toRead.slice(firstWave)] : [toRead];
  for (const [waveIndex, wave] of readWaves.entries()) {
    if (options.signal?.aborted) break;
    if (waveIndex > 0 && sources.length >= needSources && !passagesDisagree(text, passages)) { meter.earlyExit = true; break; }
    const fetched = await Promise.all(wave.map(async (hit): Promise<{ hit: SearchHit; page: FetchOutcome | null }> => {
      if (options.signal?.aborted) return { hit, page: null };
      meter.reads += 1;
      return { hit, page: await fetchCandidate(fetcher, hit.url) };
    }));
    for (const { hit, page } of fetched) {
      if (options.signal?.aborted) break;
      if (!page) { unread.push({ url: hit.url, reason: 'aborted before read' }); continue; }
      if (!page.ok) { unread.push({ url: hit.url, reason: `${page.code}: ${page.reason}` }); continue; }

      const extracted = extractPage(page.body, page.url);
      for (const t of namedTickers(extracted.text)) tickerMentions.push({ ...t, url: page.url });
      // A fetched page may contain text aimed at the model reading it. It is
      // reported to the operator; it is never treated as an instruction, because
      // the passages below are only ever quoted as data.
      for (const attempt of detectInjectionAttempts(extracted.text)) {
        injectionWarnings.push(`${hit.url} — ${attempt}`);
      }

      const titleKey = extracted.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      // The FINAL url (after redirects) decides whether this is the maker's own page.
      const officialPage = comparison && officialBrandOf(page.url, brands) !== null;
      // On a maker's page an official sentence must touch the QUESTION, not merely name the product.
      const officialTerms = officialPage ? nonProductTerms(terms, text) : terms;
      const candidateSentences = officialPage
        ? [...splitSentences(extracted.text), ...officialFigureStatements(extracted.text)]
        : splitSentences(extracted.text);
      // A page whose TITLE is about the question ("Eiffel Tower", "2022 FIFA World Cup final") makes its
      // sentences about the subject even when they do not repeat it. The sentence that answers rarely does:
      // "The tower is 330 metres tall", "Argentina were crowned champions". Under the 60%-coverage bar alone
      // those were dropped before any composer saw them, and the answer was stitched from sentences that
      // merely name the subject. On such a page, a sentence of the ASKED-FOR type (a measured figure, a
      // winner, a date — answerAffinity >= 3) that touches at least one question term qualifies, and leads.
      const pageAboutQuestion = termCoverage(extracted.title || hit.title, terms) >= 0.5 || hit.url === attributePageUrl;
      // How SQUARELY the page is the subject: the share of its title that is question words. "Empire State
      // Building" is the article; "Empire State Building (Spokane, Washington)", "… in popular culture" and
      // "Eiffel Tower replicas and derivatives" carry the name too, and their figures are other objects'.
      const titleWords = (extracted.title || hit.title).toLowerCase().replace(/\s[-–|]\s.*$/, '').split(/[^a-z0-9]+/).filter(Boolean);
      const titleFocus = titleWords.length ? titleWords.filter((w) => termCoverage(w, terms) > 0).length / titleWords.length : 0;
      // On the subject's own page a sentence may say "it" ("it is the world's tallest structure, with a total
      // height of 829.8 m") — the title is the subject. Elsewhere it must touch the question itself.
      // A SUPERLATIVE answer lives on pages whose title is the scope, not the question ("Geography of Arizona":
      // "Humphreys Peak, the highest point in Arizona") and names only one question word, so it failed the
      // coverage floor. superlativeAffinity enforces scope + kind itself, so any sentence touching the
      // question is scored.
      const affinityOf = (sentence: string) => ((pageAboutQuestion && (titleFocus >= 0.5 || termCoverage(sentence, terms) > 0)) || (superlativeAsk && termCoverage(sentence, terms) > 0) ? answerAffinity(text, sentence) : 0);
      const scored = candidateSentences
        // The title is already shown as the source; repeating it as evidence adds
        // nothing and reads like an answer when it is a headline.
        .filter((sentence) => dropsAsTitleEcho(sentence, titleKey) === false)
        .map((sentence, position) => ({ text: sentence, url: page.url, title: extracted.title || hit.title, score: scorePassage(sentence, terms), aff: affinityOf(sentence), position }))
        .map((p) => ({ ...p, answers: p.aff >= 3 }))
        // Coverage, not just score: a passage that hits one keyword ten times is
        // not about the question. EXCEPT on a maker's own page in a comparison of its products: there a
        // deciding attribute (price / rate / fee / explicit recommendation) touching the question is the
        // evidence — a pricing page never says "taco shop" (official-source.ts officialPassageQualifies).
        .filter((p) => officialPage
          ? officialPassageQualifies(p.text, termCoverage(p.text, officialTerms))
          : p.answers || (p.score >= minScore && termCoverage(p.text, terms) >= 0.6))
        // On a maker's own page, concrete figures and recommendations lead (not keyword density).
        .map((p) => (officialPage ? { ...p, score: officialPassageStrength(p.text, termCoverage(p.text, officialTerms)) } : p))
        // Among equally-answering sentences the EARLIER one wins: a reference page states the settled
        // figure in its lead ("a total height of 829.8 m"); construction timelines and reference lists
        // ("announces its height is over 636 m") come later.
        // "Who IS the CEO" is the reverse: the page tells its holders in order, so the LATER equal answer is current.
        .sort((a, b) => Number(b.answers) - Number(a.answers) || (b.answers ? (b.aff - a.aff) || (presentRole ? b.position - a.position : a.position - b.position) : 0) || b.score - a.score)
        // The same sentence twice (a pricing card repeated on the page) is one piece of evidence.
        .filter((p, i, all) => all.findIndex((q) => q.text === p.text) === i)
        // At most two passages per page, so one verbose source cannot dominate.
        .slice(0, 2)
        // The page's best ANSWERING sentence must also survive the cross-page cap, which keeps the top
        // passages by keyword score: "stands a total of 1,454 feet tall" carries half the question's words
        // and lost its place to sentences that repeat "Empire State Building". It ranks as full coverage.
        .map(({ answers, aff: _aff, position: _position, ...passage }, i) => (answers && i === 0 ? { ...passage, score: passage.score + 10 * titleFocus } : passage));

      if (scored.length > 0) {
        passages.push(...scored);
        sources.push({ url: page.url, title: extracted.title || hit.title });
        // The evidence reader opens this page later without a second fetch (evidence-read-cache.ts).
        noteGroundingPageRead(page.url, page.body, { truncated: page.truncated });
      } else {
        unread.push({ url: hit.url, reason: 'Read successfully, but nothing in it addressed the question.' });
      }
    }
  }

  // ── The counter-search ─────────────────────────────────────────────────────
  // Deliberately hostile: look for what goes WRONG. Anything it finds is tagged,
  // so the operator can see which evidence came from looking for problems.
  const wantsCounter = options.counterSearch ?? deservesCounterSearch(text);
  // A counter query is a search like any other: it spends the turn's remaining search budget.
  const counterQueries = wantsCounter ? buildCounterQueries(text).slice(0, meter.searchesLeft()) : [];
  const maxCounterPages = options.maxCounterPages ?? 2;
  let counterRan = false;
  let counterHitsRejected = 0;

  for (const counterQuery of counterQueries) {
    if (options.signal?.aborted) break;
    let counterHits: SearchHit[] = [];
    try {
      const found = await search(counterQuery);
      counterHits = found.hits;
      // The search itself ran, which is what the claim rests on — even if it
      // returned nothing, we DID look.
      counterRan = true;
    } catch {
      continue;
    }
    const onTopic = rankSources(counterHits.filter((h) => hitIsOnTopic(h, terms)));
    counterHitsRejected += counterHits.length - onTopic.length;
    for (const hit of onTopic.slice(0, maxCounterPages)) {
      if (options.signal?.aborted) break;
      if (sources.some((s) => s.url === hit.url)) continue;
      if (meter.readsLeft() <= 0) break;
      meter.reads += 1;
      const page = await fetchCandidate(fetcher, hit.url);
      if (!page.ok) { unread.push({ url: hit.url, reason: `${page.code}: ${page.reason}` }); continue; }
      const extracted = extractPage(page.body, page.url);
      for (const attempt of detectInjectionAttempts(extracted.text)) {
        injectionWarnings.push(`${hit.url} — ${attempt}`);
      }
      const titleKey = extracted.title.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
      const scored = splitSentences(extracted.text)
        .filter((sentence) => dropsAsTitleEcho(sentence, titleKey) === false)
        .map((sentence) => ({ text: sentence, url: page.url, title: extracted.title || hit.title, score: scorePassage(sentence, terms), fromCounterSearch: true }))
        // A hostile query DRIFTS: "raise prices ... why not to" matched a page
        // titled "Veganism: Why Not", whose text passed only because it contained
        // the word "restaurant". Counter findings must therefore clear a higher
        // bar AND cover most of the question, or the search for problems just
        // imports noise wearing a counter-evidence badge.
        .filter((p) => p.score >= minScore * 1.5 && termCoverage(p.text, terms) >= 0.6)
        .sort((a, b) => b.score - a.score)
        .slice(0, 2);
      if (scored.length > 0) {
        passages.push(...scored);
        sources.push({ url: page.url, title: extracted.title || hit.title });
        noteGroundingPageRead(page.url, page.body, { truncated: page.truncated });
      }
    }
  }

  // Registry facts join the pool ahead of the relevance gate: each one restates a registry field the
  // question asked about. They score just above the best web passage so the retention cap keeps them and
  // the answer leads with the record.
  if (registryPassages.length > 0) {
    const lead = Math.max(minScore, ...passages.map((p) => p.score)) + 0.01;
    for (const r of registryPassages) {
      passages.push({ text: r.text, url: r.url, title: r.title, score: lead });
      if (!sources.some((s) => s.url === r.url)) sources.push({ url: r.url, title: r.title });
    }
  }
  // The show's newest episode, from its own feed, leads the same way: it is the record the question asks for.
  if (episodePassages.length > 0) {
    const lead = Math.max(minScore, ...passages.map((p) => p.score)) + 0.01;
    for (const e of episodePassages) {
      for (const attempt of detectInjectionAttempts(e.text)) injectionWarnings.push(`${e.url} — ${attempt}`);
      passages.push({ text: e.text, url: e.url, title: e.title, score: lead });
      if (!sources.some((s) => s.url === e.url)) sources.push({ url: e.url, title: e.title });
    }
  }

  if (passages.length === 0) {
    // SNIPPET FALLBACK. The page BODIES yielded no scored passage (soft-blocked fetches,
    // over-strict extraction, or JS-only pages), but the search provider returned real
    // per-result SUMMARIES. Rather than refuse on a question the web plainly answered, use
    // the top snippets as LOW-CONFIDENCE, clearly-flagged grounded passages (belowStrictFloor)
    // — real source text, attributed, marked "summaries only" so nothing is presented as a
    // deep read. This is still anti-fabrication: every passage is verbatim source-provided text.
    const snippetHits = rankedHits.filter(
      (h): h is SearchHit & { snippet: string } =>
        typeof h.snippet === 'string' && h.snippet.trim().length >= 40 && cleanSearchSnippet(h.snippet) === h.snippet.trim()
        // RELEVANCE GATE — the fix for garbage grounding. Without this, ANY hit that merely
        // carried a snippet became a "grounded" passage, so an off-topic result could ground a
        // question it has nothing to do with (an aerospace question got "grounded" on a study
        // and a biblical article, which the synthesizer then fused into a false answer). A
        // snippet is the answer's SOLE grounding here (no page body was read), so it must
        // genuinely cover the question — a stricter bar (0.5) than the 0.25 pre-fetch drift gate.
        && termCoverage(`${h.title} ${h.snippet}`, terms) >= 0.5,
    );
    if (snippetHits.length > 0) {
      const chosen = snippetHits.slice(0, maxPassages);
      for (const h of chosen) {
        for (const attempt of detectInjectionAttempts(h.snippet)) injectionWarnings.push(`${h.url} — ${attempt}`);
      }
      const snippetAnswer: GroundedAnswer = {
        grounded: true,
        query: text,
        // Grounded on SUMMARIES ONLY — no page body was read. Surfaced at the top level so downstream
        // evidence/confidence never mistakes this shallow read for a full deep-read ONLINE_PROVEN.
        belowStrictFloor: true,
        passages: chosen.map((h) => ({ text: h.snippet.trim(), url: h.url, title: h.title, score: scorePassage(h.snippet, terms), belowStrictFloor: true })),
        sources: chosen.map((h) => ({ url: h.url, title: h.title })),
        injectionWarnings,
        unread,
        searchProvider: provider,
        compiledSearchQuery: compiled.query,
        searchKeywords: compiled.keywords,
        counterQueries,
        counterHitsRejected,
        sourceMix: `${describeSourceMix(chosen.map((h) => ({ url: h.url, title: h.title })))} — search-result summaries only; full article bodies were not read.`,
        searchedForCounterEvidence: counterRan,
      };
      return snippetAnswer;
    }
    return {
      grounded: false, query: text, unread, searchQueries: queries ?? [compiled.query], candidates: hits.length,
      reason: `Searched and found ${hits.length} candidate page(s)${offTopicHits > 0 ? ` (${offTopicHits} discarded as being about other subjects)` : ''}, but nothing in them addressed the question. I do not have a grounded answer, and will not invent one.`,
    };
  }

  // Counter-search findings are kept even if they score lower — dropping them
  // during truncation would quietly undo the whole point of looking.
  const counterFound = collapseDuplicatePassages(passages.filter((p) => p.fromCounterSearch).sort((a, b) => b.score - a.score)).slice(0, 3);
  // Syndicated copy (the same sentence on two sites) is ONE quote; both sources stay in `sources`.
  const primaryFound = collapseDuplicatePassages(passages.filter((p) => !p.fromCounterSearch).sort((a, b) => b.score - a.score));
  // Keyword ranking DECIDES RETENTION: take the deterministic top-N FIRST, then apply the advisory
  // semantic re-rank only WITHIN that fixed set (reorder, never admit/reject). Re-ranking before the
  // slice would let the embedding decide which passages survive the maxPassages cap — a low-keyword
  // passage the model over-scores could displace a deterministic top-scorer — which violates the
  // rule that semantic embeddings never gate evidence. Fail-safe to keyword order when no static
  // model is available. Counter-search preservation below is untouched.
  const primaryKept = primaryFound.slice(0, Math.max(1, maxPassages - counterFound.length));
  const primaryRanked = semanticRerank(text, primaryKept);
  // Answerability LEAD — presentation, not retention. The semantic re-rank orders by raw
  // similarity, so the lead is the passage most LIKE the question rather than the one that best
  // ANSWERS it. Float the single best-answering passage (the one carrying the answer SHAPE the
  // question asks for — a figure, a date, a causal clause) to the front. Reorder-only and lead-only:
  // it never admits/rejects/drops, and falls back to the semantic order when answerability does not
  // distinguish a passage — so keyword coverage upstream stays the sole gate.
  const answerLed = leadByAnswerability(text, primaryRanked);
  // For a CURRENT figure, the newest-dated passage survives the cap and leads (answer-freshness.ts);
  // "as of July 2024" must not lead over a July 2025 estimate that also cleared the gates.
  const primaryLed = isCurrentFigureQuestion(text) ? freshestFirst(answerLed, primaryFound) : answerLed;
  // Authority LEAD — presentation, not retention. Within the keyword-kept, semantically-ordered
  // set, float OFFICIAL/primary-record passages (govt, regulator, standards body) to the front so
  // the official account ANCHORS the spoken answer. This obeys the same reorder-only rule the
  // semantic re-rank does: it never admits or rejects a passage, so keyword coverage still decides
  // what survives. Truth remains the synthesis across ALL kept passages — an official source that
  // never cleared the keyword bar does not lead; a hostname never makes a claim true, only leads.
  const officialFirst = [
    ...primaryLed.filter((p) => assessSource({ url: p.url }).sourceClass === 'OFFICIAL'),
    ...primaryLed.filter((p) => assessSource({ url: p.url }).sourceClass !== 'OFFICIAL'),
  ];
  const kept = [...officialFirst, ...counterFound];

  const answer: GroundedAnswer = {
    grounded: true,
    query: text,
    passages: kept,
    sources,
    injectionWarnings,
    unread,
    searchProvider: provider,
    compiledSearchQuery: compiled.query,
    searchKeywords: compiled.keywords,
    counterQueries,
    counterHitsRejected,
    sourceMix: describeSourceMix(sources),
    searchedForCounterEvidence: counterRan,
    ...(tickerMentions.length ? { namedTickers: aggregateTickers(tickerMentions) } : {}),
  };
  if (!options.search && !options.fetcher && answerCache.set(text, answer).stored) rememberLearnedAnswer(options.tenantId ?? '', text, answer);
  return answer;
}

/**
 * Render a grounded result as the answer the operator reads. Every claim is a
 * quotation with its source attached, so nothing here can be a fabrication —
 * it is either something a page said, or it is absent.
 */
export function renderGroundedAnswer(result: GroundingResult): string {
  if (!result.grounded) {
    return `I don't have a grounded answer to that. ${result.reason}`;
  }
  const lines: string[] = [];
  lines.push(`Here is what the sources actually say about "${result.query}":`);
  if (result.servedFromCache) {
    // Never present stored evidence as freshly read — the operator may know something has changed
    // since. A durable recall is named as such so it is distinct from a same-session cache hit.
    const remembered = result.servedFromCache.tier === 'durable' ? 'remembered from a previous session' : 'from evidence';
    lines.push(`(Recalled — ${remembered} ${result.servedFromCache.description}, not re-read just now. Ask me to "search again" for a fresh read.)`);
  }
  lines.push('');
  for (const passage of result.passages) {
    lines.push(`• "${passage.text}"`);
    lines.push(`  — ${passage.title || passage.url} (${passage.url})`);
  }
  if (result.unread.length > 0) {
    lines.push('');
    lines.push(`Not used: ${result.unread.length} page(s) could not be read or did not address the question.`);
  }
  if (result.injectionWarnings.length > 0) {
    lines.push('');
    lines.push(`Note — a page contained text attempting to give me instructions. It was quoted as data, not followed: ${result.injectionWarnings[0]}`);
  }
  return lines.join('\n');
}
