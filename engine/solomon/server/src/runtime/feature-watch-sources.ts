// FEATURE WATCH — SOURCES. What the major AI companies ship, read from their own public release channels.
//
// Operator (2026-10-03): "Solomon is my flagship personal AI which is constantly closing the gap between himself
// and the major players. He should literally be asking the user for permission when he sees another company
// launch a feature he wants to use." This file is the READ half: a code-owned list of public feeds and GitHub
// release channels, deterministic RSS/Atom/GitHub parsers, and the two governed fetchers.
//
// EGRESS (tss-data-egress-security-model — research reach-out is INBOUND ONLY):
//   • RSS/Atom feeds go through governedFetch (Online Mode switch, SSRF screen, pinned sockets) AND the
//     'feature-watch' outbound channel, which is OFF until the owner names it in SOLOMON_APPROVED_OUTBOUND_CHANNELS.
//     A blocked channel or Online Mode OFF is a HELD source with one line of reason, never an error.
//   • GitHub release / repository listings ride the existing open-source maintenance lane (api.github.com only,
//     the scout's lane) with the operator's read-only token.
//   • Every request is a plain GET with a fixed User-Agent. No query string, cookie, header or body carries any
//     operator or customer data. Bodies are size-capped while streaming.
//
// Feed text is DATA. It is parsed, stripped of markup, bounded, and shown on the card as the launch's title and
// summary with its source link. It never reaches the risk classifier, the spoken line, or a build request.
import { existsSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { governedFetch, withOpenSourceMaintenanceEgress } from './internet-governance.js';
import { assertOutboundChannelAllowed } from './network-policy.js';
import { assertResearchEgressClean } from './egress-firewall.js';
import { resolveReadOnlyGithubToken, type GithubTokenReader } from './github-read-token.js';

export type FeatureWatchVendor =
  | 'openai' | 'anthropic' | 'google' | 'apple' | 'meta' | 'xai' | 'microsoft' | 'mistral' | 'qwen' | 'deepseek' | 'open-source';

export type FeatureWatchSourceKind = 'feed' | 'github-releases' | 'github-new-repos';

export interface FeatureWatchSource {
  id: string;
  vendor: FeatureWatchVendor;
  vendorName: string;
  kind: FeatureWatchSourceKind;
  /** feed: the RSS/Atom URL (https). */
  url?: string;
  /** github-releases: owner/repo. */
  repository?: string;
  /** github-new-repos: the org whose newly created repositories are launches. */
  org?: string;
  /** The feed covers more than AI (a company newsroom): keep only items that read as AI. */
  aiOnly?: boolean;
}

export const FEATURE_WATCH_CHANNEL = 'feature-watch' as const;
export const FEATURE_WATCH_USER_AGENT = 'Solomon-feature-watch/1 (read-only)';
const MAX_FEED_BYTES = 3 * 1024 * 1024;
const MAX_JSON_BYTES = 1024 * 1024;
const TITLE_MAX = 200;
const SUMMARY_MAX = 400;
const FEED_ITEMS_MAX = 60;
const TOKEN_READER: GithubTokenReader = { actorId: 'feature-watch', purpose: 'open-source-capability-scout' };

// Verified live from this host on 2026-10-03 (each returned 200 + RSS/Atom). Anthropic, Meta AI and xAI publish
// no RSS (their /rss paths 404), so their channels are GitHub releases; DeepSeek, Qwen and Meta Llama launch
// models as new repositories, so their orgs are watched for new repos.
export const FEATURE_WATCH_SOURCES: readonly FeatureWatchSource[] = [
  { id: 'openai-news', vendor: 'openai', vendorName: 'OpenAI', kind: 'feed', url: 'https://openai.com/news/rss.xml' },
  { id: 'anthropic-claude-code', vendor: 'anthropic', vendorName: 'Anthropic', kind: 'github-releases', repository: 'anthropics/claude-code' },
  { id: 'anthropic-api-sdk', vendor: 'anthropic', vendorName: 'Anthropic', kind: 'github-releases', repository: 'anthropics/anthropic-sdk-python' },
  { id: 'google-ai-blog', vendor: 'google', vendorName: 'Google', kind: 'feed', url: 'https://blog.google/technology/ai/rss/' },
  { id: 'deepmind-blog', vendor: 'google', vendorName: 'Google DeepMind', kind: 'feed', url: 'https://deepmind.google/blog/rss.xml' },
  { id: 'apple-ml', vendor: 'apple', vendorName: 'Apple', kind: 'feed', url: 'https://machinelearning.apple.com/rss.xml' },
  { id: 'apple-newsroom', vendor: 'apple', vendorName: 'Apple', kind: 'feed', url: 'https://www.apple.com/newsroom/rss-feed.rss', aiOnly: true },
  { id: 'meta-engineering', vendor: 'meta', vendorName: 'Meta', kind: 'feed', url: 'https://engineering.fb.com/feed/', aiOnly: true },
  { id: 'meta-llama-repos', vendor: 'meta', vendorName: 'Meta', kind: 'github-new-repos', org: 'meta-llama' },
  { id: 'xai-sdk', vendor: 'xai', vendorName: 'xAI', kind: 'github-releases', repository: 'xai-org/xai-sdk-python' },
  { id: 'microsoft-research', vendor: 'microsoft', vendorName: 'Microsoft', kind: 'feed', url: 'https://www.microsoft.com/en-us/research/feed/', aiOnly: true },
  { id: 'mistral-news', vendor: 'mistral', vendorName: 'Mistral', kind: 'feed', url: 'https://mistral.ai/rss.xml' },
  { id: 'mistral-sdk', vendor: 'mistral', vendorName: 'Mistral', kind: 'github-releases', repository: 'mistralai/client-python' },
  { id: 'qwen-blog', vendor: 'qwen', vendorName: 'Qwen (Alibaba)', kind: 'feed', url: 'https://qwenlm.github.io/blog/index.xml' },
  { id: 'qwen-repos', vendor: 'qwen', vendorName: 'Qwen (Alibaba)', kind: 'github-new-repos', org: 'QwenLM' },
  { id: 'deepseek-repos', vendor: 'deepseek', vendorName: 'DeepSeek', kind: 'github-new-repos', org: 'deepseek-ai' },
];

const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
const GITHUB_ORG = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const SOURCE_ID = /^[a-z0-9][a-z0-9-]{1,47}$/;
const VENDORS = new Set<FeatureWatchVendor>(['openai', 'anthropic', 'google', 'apple', 'meta', 'xai', 'microsoft', 'mistral', 'qwen', 'deepseek', 'open-source']);

/** A source the owner may add in <data>/feature-watch/sources.json — validated field by field, never trusted. */
export function validateSource(raw: unknown): FeatureWatchSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const id = String(r.id ?? '').trim();
  const vendor = String(r.vendor ?? '').trim() as FeatureWatchVendor;
  const vendorName = String(r.vendorName ?? '').replace(/[\u0000-\u001f]/g, '').trim().slice(0, 40);
  const kind = String(r.kind ?? '') as FeatureWatchSourceKind;
  if (!SOURCE_ID.test(id) || !VENDORS.has(vendor) || !vendorName) return null;
  const base = { id, vendor, vendorName, kind, aiOnly: r.aiOnly === true };
  if (kind === 'feed') {
    const url = String(r.url ?? '').trim();
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return null;
    } catch { return null; }
    return { ...base, url };
  }
  if (kind === 'github-releases') {
    const repository = String(r.repository ?? '').trim();
    return GITHUB_REPO.test(repository) ? { ...base, repository } : null;
  }
  if (kind === 'github-new-repos') {
    const org = String(r.org ?? '').trim();
    return GITHUB_ORG.test(org) ? { ...base, org } : null;
  }
  return null;
}

/** The built-in sources, minus any the owner disabled, plus any valid ones the owner added. */
export function resolveFeatureWatchSources(dataRoot: string): FeatureWatchSource[] {
  const path = join(dataRoot, 'feature-watch', 'sources.json');
  let disabled = new Set<string>();
  let extra: FeatureWatchSource[] = [];
  if (existsSync(path)) {
    try {
      const parsed = JSON.parse(readFileSync(path, 'utf8')) as { disabled?: unknown; extra?: unknown };
      if (Array.isArray(parsed.disabled)) disabled = new Set(parsed.disabled.map((v) => String(v)));
      if (Array.isArray(parsed.extra)) extra = parsed.extra.map(validateSource).filter((s): s is FeatureWatchSource => s !== null);
    } catch { /* an unreadable override file changes nothing */ }
  }
  const builtIn = FEATURE_WATCH_SOURCES.filter((s) => !disabled.has(s.id));
  const ids = new Set(builtIn.map((s) => s.id));
  return [...builtIn, ...extra.filter((s) => !ids.has(s.id) && !disabled.has(s.id))];
}

// ── Parsing (pure) ───────────────────────────────────────────────────────────────────────────────────

export interface WatchedItem {
  itemId: string;
  sourceId: string;
  vendor: FeatureWatchVendor;
  vendorName: string;
  sourceKind: FeatureWatchSourceKind;
  title: string;
  link: string;
  /** ISO time the vendor published it; null when the feed gave no usable date. */
  publishedAt: string | null;
  summary: string;
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', hellip: '…', mdash: '—', ndash: '–', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };

export function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, code: string) => {
    if (code[0] === '#') {
      const n = code[1]?.toLowerCase() === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : '';
    }
    return NAMED_ENTITIES[code.toLowerCase()] ?? whole;
  });
}

/** Markup → one line of plain text. CDATA unwrapped, scripts/styles dropped, tags removed, entities decoded. */
export function plainText(value: string): string {
  const unwrapped = value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const decodedOnce = decodeEntities(unwrapped); // escaped HTML inside RSS descriptions becomes real tags here
  return decodeEntities(
    decodedOnce
      .replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/[\u2010-\u2015\u2212]/g, '-') // "GPT‑Live‑1" (non-breaking hyphens) reads as GPT-Live-1
    .replace(/[\u0000-\u001f\u007f\u00a0\u2000-\u200b\u202f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function clip(value: string, max: number): string {
  if (value.length <= max) return value;
  const cut = value.slice(0, max);
  const lastSpace = cut.lastIndexOf(' ');
  return `${cut.slice(0, lastSpace > max * 0.6 ? lastSpace : max).trimEnd()}…`;
}

/** The first sentence or two of the description, bounded: the "short description" of a launch. */
export function shortDescription(text: string): string {
  const sentences = text.match(/[^.!?]+[.!?]+(\s|$)/g) ?? [text];
  let out = '';
  for (const sentence of sentences) {
    if (out && (out + sentence).length > SUMMARY_MAX) break;
    out += sentence;
    if (out.length >= 160) break;
  }
  return clip(out.trim() || text, SUMMARY_MAX);
}

export function safeHttpUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) return null;
    return url.toString();
  } catch { return null; }
}

function isoOrNull(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value.trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

function tag(block: string, name: string): string | null {
  const m = block.match(new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)<\\/${name}>`, 'i'));
  return m ? m[1]! : null;
}

function attr(tagText: string, name: string): string | null {
  const m = tagText.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i'));
  return m ? (m[2] ?? m[3] ?? null) : null;
}

export function itemIdFor(sourceId: string, key: string): string {
  return createHash('sha256').update(`${sourceId}\n${key}`).digest('hex').slice(0, 24);
}

function makeItem(source: FeatureWatchSource, raw: { guid: string | null; title: string; link: string | null; date: string | null; description: string }): WatchedItem | null {
  const title = clip(plainText(raw.title), TITLE_MAX);
  const link = raw.link ? safeHttpUrl(decodeEntities(raw.link)) : null;
  if (!title || !link) return null; // a launch Solomon cannot cite is not shown
  return {
    itemId: itemIdFor(source.id, (raw.guid ? plainText(raw.guid) : '') || link),
    sourceId: source.id,
    vendor: source.vendor,
    vendorName: source.vendorName,
    sourceKind: source.kind,
    title,
    link,
    publishedAt: isoOrNull(raw.date),
    summary: shortDescription(plainText(raw.description)),
  };
}

/** RSS 2.0 <item> or Atom <entry>, whichever the document carries. Newest first as the feed lists them. */
export function parseFeedXml(xml: string, source: FeatureWatchSource): WatchedItem[] {
  const body = String(xml ?? '');
  const items: WatchedItem[] = [];
  const rss = body.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  if (rss.length) {
    for (const block of rss.slice(0, FEED_ITEMS_MAX)) {
      const item = makeItem(source, {
        guid: tag(block, 'guid'),
        title: tag(block, 'title') ?? '',
        link: tag(block, 'link'),
        date: tag(block, 'pubDate') ?? tag(block, 'dc:date'),
        description: tag(block, 'description') ?? tag(block, 'content:encoded') ?? '',
      });
      if (item) items.push(item);
    }
    return items;
  }
  for (const block of (body.match(/<entry\b[\s\S]*?<\/entry>/gi) ?? []).slice(0, FEED_ITEMS_MAX)) {
    const links = block.match(/<link\b[^>]*>/gi) ?? [];
    const alternate = links.find((l) => /rel\s*=\s*["']alternate["']/i.test(l)) ?? links.find((l) => !/rel\s*=/i.test(l)) ?? links[0];
    const item = makeItem(source, {
      guid: tag(block, 'id'),
      title: tag(block, 'title') ?? '',
      link: alternate ? attr(alternate, 'href') : null,
      date: tag(block, 'published') ?? tag(block, 'updated'),
      description: tag(block, 'summary') ?? tag(block, 'content') ?? '',
    });
    if (item) items.push(item);
  }
  return items;
}

/** GET /repos/{owner}/{repo}/releases → one item per published (non-draft) release. */
export function parseGithubReleases(json: unknown, source: FeatureWatchSource): WatchedItem[] {
  if (!Array.isArray(json)) return [];
  const items: WatchedItem[] = [];
  for (const release of json.slice(0, 20)) {
    if (!release || typeof release !== 'object') continue;
    const r = release as Record<string, unknown>;
    if (r.draft === true) continue;
    const tagName = String(r.tag_name ?? '').slice(0, 80);
    const name = String(r.name ?? '').trim() || tagName;
    const repoName = String(source.repository ?? '').split('/')[1] ?? '';
    const item = makeItem(source, {
      guid: String(r.id ?? tagName),
      title: name.toLowerCase().includes(repoName.toLowerCase()) ? name : `${repoName} ${name}`.trim(),
      link: typeof r.html_url === 'string' ? r.html_url : null,
      date: typeof r.published_at === 'string' ? r.published_at : null,
      // Release notes are markdown changelogs: keep the head only, without markdown syntax.
      description: String(r.body ?? '').slice(0, 1200).replace(/[#*_`>|]+/g, ' ').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'),
    });
    if (item) items.push(item);
  }
  return items;
}

/** GET /orgs/{org}/repos?sort=created → one item per non-fork repository (a new repo is how these labs launch). */
export function parseGithubNewRepos(json: unknown, source: FeatureWatchSource): WatchedItem[] {
  if (!Array.isArray(json)) return [];
  const items: WatchedItem[] = [];
  for (const repo of json.slice(0, 30)) {
    if (!repo || typeof repo !== 'object') continue;
    const r = repo as Record<string, unknown>;
    if (r.fork === true || r.archived === true) continue;
    const item = makeItem(source, {
      guid: String(r.id ?? r.full_name ?? ''),
      title: String(r.name ?? ''),
      link: typeof r.html_url === 'string' ? r.html_url : null,
      date: typeof r.created_at === 'string' ? r.created_at : null,
      description: String(r.description ?? ''),
    });
    if (item) items.push(item);
  }
  return items;
}

// ── Fetching (governed) ──────────────────────────────────────────────────────────────────────────────

export type SourceFetchOutcome =
  | { ok: true; items: WatchedItem[] }
  | { ok: false; held: boolean; reason: string };

export interface FeatureWatchFetchDeps {
  /** One source → its items, or why it could not be read. Injected in tests (fixtures, no network). */
  fetchSource(source: FeatureWatchSource): Promise<SourceFetchOutcome>;
}

async function readBounded(response: any, max: number): Promise<string> {
  const declared = Number(response?.headers?.get?.('content-length') ?? 0);
  if (declared > max) {
    try { await response.body?.cancel?.(); } catch { /* released either way */ }
    throw new Error(`response is ${declared} bytes, over the ${max}-byte cap`);
  }
  const reader = response?.body?.getReader?.();
  if (!reader) {
    const text = String(await response.text());
    if (Buffer.byteLength(text) > max) throw new Error(`response is over the ${max}-byte cap`);
    return text;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      try { await reader.cancel(); } catch { /* released either way */ }
      throw new Error(`response passed the ${max}-byte cap`);
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function heldReason(error: unknown): { held: boolean; reason: string } {
  const message = error instanceof Error ? error.message : String(error);
  // A closed gate (Online Mode OFF, channel not approved, safe-local posture) is a HOLD, not a failure.
  const held = /FAIL_CLOSED: (Internet access is disabled|Outbound channel)/.test(message);
  return { held, reason: message.replace(/^FAIL_CLOSED:\s*/, '').slice(0, 200) };
}

const FEED_HEADERS: Readonly<Record<string, string>> = {
  'User-Agent': FEATURE_WATCH_USER_AGENT,
  Accept: 'application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.1',
};

async function fetchFeed(source: FeatureWatchSource): Promise<SourceFetchOutcome> {
  const url = String(source.url ?? '');
  try {
    assertOutboundChannelAllowed(FEATURE_WATCH_CHANNEL, url);
    // Inbound-only: the whole outgoing request (URL + headers) is scanned for operator/customer data first —
    // an owner-added feed URL carrying an email or an account id is refused, never sent.
    assertResearchEgressClean(FEATURE_WATCH_CHANNEL, { url, headers: FEED_HEADERS }, { reason: `feature-watch source ${source.id}` });
    // governedFetch follows at most 5 redirects itself, re-screening and re-pinning every hop.
    const response = await governedFetch(url, {
      method: 'GET',
      headers: { ...FEED_HEADERS },
    }, FEATURE_WATCH_CHANNEL);
    const status = Number(response?.status ?? 0);
    if (status < 200 || status >= 300) {
      try { await response.body?.cancel?.(); } catch { /* released */ }
      return { ok: false, held: false, reason: `the feed answered HTTP ${status}` };
    }
    return { ok: true, items: parseFeedXml(await readBounded(response, MAX_FEED_BYTES), source) };
  } catch (error) {
    return { ok: false, ...heldReason(error) };
  }
}

async function fetchGithub(source: FeatureWatchSource): Promise<SourceFetchOutcome> {
  const path = source.kind === 'github-releases'
    ? `/repos/${source.repository}/releases?per_page=10`
    : `/orgs/${source.org}/repos?sort=created&direction=desc&per_page=15&type=public`;
  try {
    return await withOpenSourceMaintenanceEgress(async () => {
      const token = resolveReadOnlyGithubToken(TOKEN_READER);
      const headers: Record<string, string> = {
        Accept: 'application/vnd.github+json', 'User-Agent': FEATURE_WATCH_USER_AGENT, 'X-GitHub-Api-Version': '2022-11-28',
      };
      if (token) headers.Authorization = `Bearer ${token}`;
      const response = await fetch(`https://api.github.com${path}`, { headers, redirect: 'error', signal: AbortSignal.timeout(12_000) });
      if (!response.ok) {
        try { await response.body?.cancel(); } catch { /* released */ }
        return { ok: false, held: false, reason: `GitHub answered HTTP ${response.status}` } as const;
      }
      const json = JSON.parse(await readBounded(response, MAX_JSON_BYTES)) as unknown;
      return { ok: true, items: source.kind === 'github-releases' ? parseGithubReleases(json, source) : parseGithubNewRepos(json, source) } as const;
    });
  } catch (error) {
    return { ok: false, ...heldReason(error) };
  }
}

export const governedFeatureWatchFetch: FeatureWatchFetchDeps = {
  fetchSource: (source) => (source.kind === 'feed' ? fetchFeed(source) : fetchGithub(source)),
};
