// FACTUAL RETRIEVAL PROVIDERS — a purpose-built factual lane ahead of the scrape.
//
// The generic search lane (grounded-answer.ts SEARCH_PROVIDERS) is dominated by
// HTML scrapers of generic engines that soft-block server-side fetches and, when
// they do answer, surface stale SEO pages. That is the "Last Jedi for the latest
// Star Wars" failure: retrieval quality was set by whichever scraper happened not
// to block that minute.
//
// This module provides two fail-soft factual providers that run FIRST:
//
//   1. Wikipedia (+ optional Wikidata) — keyless. One MediaWiki search call gives
//      url + title + snippet directly, no scrape.
//   2. Tavily — a factual search API, used only when SOLOMON_TAVILY_API_KEY is set.
//      Skipped entirely (returns []) when the key is absent, so keyless still works.
//
// Both return only CANDIDATE hits. The snippet is used ONLY for the pre-fetch
// drift/relevance filter — it is never quoted as a passage. The anti-fabrication
// floor in groundAnswer (fetch → extract → score) remains the sole admit/reject.
//
// Both fail soft: any network or parse error yields [], never a throw, so the
// ladder falls through to the scrape, which falls through to NOT_GROUNDED.

import type { FetchOutcome } from './native-web-fetch.js';
import { cleanSearchSnippet } from '../intelligence/search-snippet.js';

export interface FactualHit {
  url: string;
  title: string;
  snippet: string;
}

/** GET a JSON endpoint through the SSRF-guarded transport. */
export type GetJson = (url: string) => Promise<FetchOutcome>;
/** POST a JSON body through the SSRF-guarded transport. */
export type PostJson = (url: string, body: unknown, headers?: Record<string, string>) => Promise<FetchOutcome>;

/** Strip HTML tags/entities from a MediaWiki snippet so only readable text remains. */
function stripTags(value: string): string {
  return String(value ?? '')
    .replace(/<[^>]+>/g, '')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * WIKIPEDIA — keyless. A single MediaWiki `list=search` call returns title +
 * HTML snippet per hit; the title becomes the article URL directly. Never throws:
 * a non-2xx outcome or unparseable body yields [].
 */
export async function wikipediaProvider(query: string, get: GetJson): Promise<FactualHit[]> {
  try {
    const r = await get(
      `https://en.wikipedia.org/w/api.php?action=query&list=search&srsearch=${encodeURIComponent(query)}&format=json&srlimit=5`,
    );
    if (!r.ok) return [];
    const parsed = JSON.parse(r.body) as { query?: { search?: Array<{ title?: string; snippet?: string }> } };
    return (parsed.query?.search ?? [])
      .map((e) => ({ title: String(e?.title ?? '').trim(), snippet: cleanSearchSnippet(stripTags(String(e?.snippet ?? ''))) ?? '' }))
      .filter((e) => e.title.length > 0)
      .map((e) => ({
        url: `https://en.wikipedia.org/wiki/${encodeURIComponent(e.title.replace(/\s+/g, '_'))}`,
        title: e.title,
        snippet: e.snippet,
      }));
  } catch {
    return [];
  }
}

/**
 * WIKIDATA — keyless, optional. `wbsearchentities` returns entity labels and
 * one-line descriptions, useful when the question is about "what/who is X". Same
 * shape and guards as Wikipedia; never throws.
 */
export async function wikidataProvider(query: string, get: GetJson): Promise<FactualHit[]> {
  try {
    const r = await get(
      `https://www.wikidata.org/w/api.php?action=wbsearchentities&search=${encodeURIComponent(query)}&language=en&format=json&limit=5`,
    );
    if (!r.ok) return [];
    const parsed = JSON.parse(r.body) as {
      search?: Array<{ concepturi?: string; url?: string; label?: string; description?: string }>;
    };
    return (parsed.search ?? [])
      .map((e) => ({
        url: String(e?.concepturi ?? (e?.url ? `https:${e.url}` : '')).trim(),
        title: String(e?.label ?? '').trim(),
        snippet: cleanSearchSnippet(String(e?.description ?? '')) ?? '',
      }))
      .filter((h) => /^https?:\/\//i.test(h.url) && h.title.length > 0);
  } catch {
    return [];
  }
}

/** A question about a code repository — the GitHub lane is the authority for it. */
export const REPO_INTENT = /\bgit\s?hub\b|\brepo(?:s|sitor(?:y|ies))?\b/i;

const GH_OWNER = '[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})';
const GH_REPO = '[A-Za-z0-9._-]{1,100}';
// Words that read like a repo subject but only describe the ask.
const GH_NOISE = new Set(['github', 'git', 'hub', 'repo', 'repos', 'repository', 'repositories', 'find', 'look', 'lookup', 'search', 'open', 'source', 'code', 'project', 'official', 'link', 'url', 'called', 'named', 'real', 'legit', 'actually', 'the', 'a', 'an', 'and', 'or', 'of', 'for', 'to', 'is', 'it', 'by', 'from', 'with', 'on', 'in', 'this', 'that', 'what', 'who', 'can', 'does', 'do', 'me', 'my', 'please', 'there', 'any', 'some', 'which', 'has', 'have', 'how', 'why', 'where', 'when', 'about', 'like', 'want', 'need', 'are', 'was', 'be', 'you', 'we', 'its', 'if', 'so', 'all', 'just', 'also', 'still', 'maintained']);

const BARE_PAIR_NOISE = new Set(['and/or', 'either/or', 'his/her', 'he/she', 'him/her', 'yes/no', 'true/false', 'input/output', 'read/write']);

type GhRepo = { full_name?: string; html_url?: string; description?: string | null; stargazers_count?: number; pushed_at?: string; license?: { spdx_id?: string } | null; topics?: string[] };

function repoHit(r: GhRepo): FactualHit | null {
  const name = String(r?.full_name ?? '').trim();
  if (!new RegExp(`^${GH_OWNER}/${GH_REPO}$`).test(name)) return null;
  const facts = [
    String(r.description ?? '').trim(),
    Array.isArray(r.topics) && r.topics.length ? `topics: ${r.topics.slice(0, 8).join(', ')}` : '',
    Number.isFinite(r.stargazers_count) ? `${r.stargazers_count} stars` : '',
    r.pushed_at ? `last push ${String(r.pushed_at).slice(0, 10)}` : '',
    r.license?.spdx_id && r.license.spdx_id !== 'NOASSERTION' ? `${r.license.spdx_id} license` : '',
  ].filter(Boolean).join(' · ');
  return { url: `https://github.com/${name}`, title: name, snippet: cleanSearchSnippet(facts) ?? facts };
}

/** Subject words in the order asked, minus the framing — what a repo would be named or described with. */
function repoSubjectTerms(question: string, exclude: string[] = []): string[] {
  const skip = new Set(exclude.map((w) => w.toLowerCase()));
  return [...new Set(String(question ?? '').toLowerCase().split(/[^a-z0-9]+/))]
    .filter((w) => w.length > 1 && !GH_NOISE.has(w) && !skip.has(w));
}

/** Rank an owner's repos by how many of the asked-for words their name/description/topics carry. */
function rankByTerms(repos: GhRepo[], terms: string[]): GhRepo[] {
  const score = (r: GhRepo) => {
    const text = `${r.full_name ?? ''} ${r.description ?? ''} ${(r.topics ?? []).join(' ')}`.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    return terms.filter((t) => text.includes(t)).length;
  };
  // Two shared words, not one: "made by AI" must not hand back whatever account "ai" owns.
  const floor = Math.min(2, terms.length);
  return repos.map((r) => ({ r, s: score(r) })).filter((x) => x.s > 0 && x.s >= floor).sort((a, b) => b.s - a.s).map((x) => x.r);
}

/**
 * GITHUB — keyless, repo questions only (REPO_INTENT). The open-web scrape cannot find a small repo
 * before the turn's research deadline (measured 2026-10-01: "find the github repo YouTube AI Agent
 * Studio by raunakpatil" timed out with no source, while one GitHub API call returns it). Ladder,
 * stopping at the first that finds anything — at most three API calls:
 *   1. an explicit owner/repo (or github.com/owner/repo) in the question → that repo;
 *   2. an owner named with "by/from/user/owner @x" → that owner's repos, ranked by the asked-for words;
 *   3. a keyword search on the leading subject words, widened once from 3 words to 2.
 * Hits point at the github.com repo page; the snippet (description, stars, last push) is used only
 * for the drift filter. Never throws.
 */
export async function githubProvider(question: string, get: GetJson): Promise<FactualHit[]> {
  const text = String(question ?? '');
  if (!REPO_INTENT.test(text)) return [];
  const api = async <T>(path: string): Promise<T | null> => {
    try {
      const r = await get(`https://api.github.com${path}`);
      return r.ok ? (JSON.parse(r.body) as T) : null;
    } catch {
      return null;
    }
  };
  try {
    // "github.com/o/r" always counts; a bare "o/r" only when both sides read like names ("24/7", "and/or" don't).
    const explicit = text.match(new RegExp(`github\\.com/(${GH_OWNER})/(${GH_REPO})`, 'i'))
      ?? [...text.matchAll(new RegExp(`(?:^|\\s)(${GH_OWNER})/(${GH_REPO})(?=$|[\\s,.;:!?)])`, 'g'))]
        .find((m) => [m[1]!, m[2]!].every((side) => side.length > 2 && /[a-z]/i.test(side)) && !BARE_PAIR_NOISE.has(`${m[1]}/${m[2]}`.toLowerCase()));
    if (explicit) {
      const repo = await api<GhRepo>(`/repos/${explicit[1]}/${explicit[2]!.replace(/\.+$/, '').replace(/\.git$/i, '')}`);
      const hit = repo ? repoHit(repo) : null;
      if (hit) return [hit];
    }

    const owner = text.match(new RegExp(`\\b(?:by|user|owner|author|maintainer)\\s+@?(${GH_OWNER})\\b|(?:^|\\s)@(${GH_OWNER})\\b`, 'i'));
    const ownerName = owner ? (owner[1] ?? owner[2])! : '';
    if (ownerName && !GH_NOISE.has(ownerName.toLowerCase())) {
      const found = await api<{ items?: GhRepo[] }>(`/search/repositories?q=${encodeURIComponent(`user:${ownerName}`)}&per_page=50`);
      const ranked = rankByTerms(found?.items ?? [], repoSubjectTerms(text, [ownerName]));
      const hits = ranked.map(repoHit).filter((h): h is FactualHit => h !== null).slice(0, 5);
      if (hits.length) return hits;
    }

    const subject = repoSubjectTerms(text, ownerName ? [ownerName] : []);
    for (const width of subject.length >= 3 ? [3, 2] : subject.length ? [subject.length] : []) {
      const words = subject.slice(0, width);
      const found = await api<{ items?: GhRepo[] }>(`/search/repositories?q=${encodeURIComponent(`${words.join(' ')} in:name,description`)}&per_page=5`);
      const hits = (found?.items ?? []).map(repoHit).filter((h): h is FactualHit => h !== null);
      if (hits.length) return hits;
    }
    return [];
  } catch {
    return [];
  }
}

/**
 * TAVILY — env-gated factual search API. Skipped entirely (returns []) when
 * SOLOMON_TAVILY_API_KEY is absent, so the keyless path is never a hard dependency
 * on a key. The key travels in the POST body, which is why the transport scans the
 * body for customer data before it leaves. Never throws.
 */
export async function tavilyProvider(
  query: string,
  post: PostJson,
  env: NodeJS.ProcessEnv = process.env,
): Promise<FactualHit[]> {
  const key = env.SOLOMON_TAVILY_API_KEY?.trim();
  if (!key) return [];
  try {
    const r = await post(
      'https://api.tavily.com/search',
      { api_key: key, query, max_results: 5, search_depth: 'basic' },
      { 'content-type': 'application/json' },
    );
    if (!r.ok) return [];
    const data = JSON.parse(r.body) as { results?: Array<{ url?: string; title?: string; content?: string }> };
    return (data.results ?? [])
      .map((x) => ({
        url: String(x?.url ?? '').trim(),
        title: String(x?.title ?? '').trim(),
        snippet: String(x?.content ?? '').trim(),
      }))
      .filter((h) => /^https?:\/\//i.test(h.url) && h.title.length > 0);
  } catch {
    return [];
  }
}
