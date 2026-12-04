import { createHash } from 'node:crypto';
import type { DecisionRequest, DecisionResponse } from '../../../contracts/types.js';
import { listInternetSourceRecords, type InternetSourceRecord } from '../storage/network-proof.js';

export type SourceAuthorityStatus = 'HIGH' | 'STANDARD' | 'LOW';
export type SourceFreshnessStatus = 'CURRENT' | 'RECENT' | 'STALE' | 'UNKNOWN';
export type SourceRelevanceStatus = 'DIRECT' | 'RELATED' | 'INSUFFICIENT';
export type SourceScreenshotStatus = 'CAPTURED' | 'NOT_CAPTURED' | 'FAILED' | 'UNSUPPORTED';
export type SourceScreenshotFailureReason =
  | 'timeout'
  | 'navigation failed'
  | 'blocked'
  | 'unsupported'
  | 'non-http'
  | 'capture disabled'
  | 'network off'
  | 'unknown';
export type GovernedResearchMode = 'DEFAULT' | 'DEEP_RESEARCH';
export type SourceRejectionReason =
  | 'duplicate'
  | 'syndicated duplicate'
  | 'unsupported'
  | 'SEO aggregation'
  | 'outdated'
  | 'low authority'
  | 'irrelevant'
  | 'retrieval failure'
  | 'insufficient evidence'
  | 'placeholder domain'
  | 'search result page'
  | 'reference index'
  | 'navigation page'
  | 'cookie wall'
  | 'login page'
  | 'JS failure page'
  | 'adblock warning';

export interface GovernedResearchModeConfig {
  mode: GovernedResearchMode;
  candidateDiscoveryLimit: number;
  fetchLimit: number;
  targetAcceptedEvidence: number;
  minimumAcceptedEvidence: number;
  globalTimeoutMs: number;
}

const DEFAULT_RESEARCH_MODE: GovernedResearchModeConfig = {
  mode: 'DEFAULT',
  candidateDiscoveryLimit: 25,
  fetchLimit: 15,
  targetAcceptedEvidence: 5,
  minimumAcceptedEvidence: 2,
  globalTimeoutMs: 8000,
};

const DEEP_RESEARCH_MODE: GovernedResearchModeConfig = {
  mode: 'DEEP_RESEARCH',
  candidateDiscoveryLimit: 50,
  fetchLimit: 30,
  targetAcceptedEvidence: 10,
  minimumAcceptedEvidence: 2,
  globalTimeoutMs: 18000,
};

export function resolveGovernedResearchMode(request: Pick<DecisionRequest, 'query'>): GovernedResearchModeConfig {
  const query = String(request.query ?? '');
  if (/\b(?:deep research|exhaustive comparison|contradiction analysis|comprehensive investigation)\b/i.test(query)) {
    return { ...DEEP_RESEARCH_MODE };
  }
  return { ...DEFAULT_RESEARCH_MODE };
}

export interface DecisionSourceMaterial {
  [key: string]: unknown;
  title: string;
  url: string;
  fetchedUrl: string;
  sourceHash: string;
  proofId: string;
  timestamp: string;
  extractionState: string;
  statusCode: number;
  contentLength: number;
  extractedTextSample: string;
  /** Question-bound passage isolated from the retrieved page for the evidence exhibit. */
  relevantPassage?: string;
  screenshotStatus: SourceScreenshotStatus;
  screenshotPath?: string;
  screenshotUrl?: string;
  previewUrl?: string;
  screenshotFailureReason?: SourceScreenshotFailureReason;
  publisher: string;
  authorityStatus: SourceAuthorityStatus;
  freshnessStatus: SourceFreshnessStatus;
  relevanceStatus: SourceRelevanceStatus;
  // Widened so a source whose topical relevance is INSUFFICIENT can be honestly marked REJECTED
  // instead of being forced to read ACCEPTED (see toSourceMaterial / the topical-relevance gate).
  validationStatus: 'ACCEPTED' | 'REJECTED';
  usedInFinalConclusion: boolean;
  confidenceContribution: 'SUPPORTING_EVIDENCE';
}

export interface SourceTriageEntry {
  [key: string]: unknown;
rank: number;
  title: string;
  url: string;
  publisher: string;
  retrievalTimestamp: string;
  relevanceStatus: SourceRelevanceStatus;
  authorityStatus: SourceAuthorityStatus;
  freshnessStatus: SourceFreshnessStatus;
  validationStatus: 'ACCEPTED' | 'REJECTED';
  rejectionReason?: SourceRejectionReason;
  extractedRelevantPassage: string;
  screenshotStatus: SourceScreenshotStatus;
  screenshotPath?: string;
  screenshotUrl?: string;
  previewUrl?: string;
  screenshotFailureReason?: SourceScreenshotFailureReason;
  confidenceImpact: string;
  usedInFinalConclusion: boolean;
  proofId?: string;
  sourceHash?: string;
}

export interface SourceTriageReport {
  [key: string]: unknown;
schemaVersion: 'source-triage-v1';
  generatedAt: string;
  acceptedSources: SourceTriageEntry[];
  rejectedSources: SourceTriageEntry[];
  acceptedCount: number;
  rejectedCount: number;
  independentPublisherCount: number;
  independentDomainCount: number;
  corroborationStatus: 'CORROBORATED' | 'SINGLE_SOURCE' | 'UNCORROBORATED';
  evidenceStatus: 'SUFFICIENT_EVIDENCE' | 'LIMITED_EVIDENCE' | 'NO_ACCEPTED_EVIDENCE';
  researchMode: GovernedResearchMode;
  candidateDiscoveryLimit: number;
  fetchLimit: number;
  targetAcceptedEvidence: number;
  minimumAcceptedEvidence: number;
  candidateUrlCount: number;
  retrievedPageCount: number;
  candidateUrls: string[];
  retrievedPages: string[];
  progressStages: string[];
  customerPrompt: string;
  summaryPlain: string;
}

function requestedSource(record: InternetSourceRecord): string {
  const match = record.purpose.match(/requested source:\s*(\S+)/i);
  return match?.[1]?.trim() || record.url;
}

function sourceTitle(url: string, record: InternetSourceRecord): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.replace(/^www\./i, '');
    const pathParts = parsed.pathname.split('/').filter(Boolean);
    const leaf = pathParts.at(-1);
    if (leaf && !/^(?:w|api|index)\.(?:php|html?)$/i.test(leaf)) {
      const decoded = decodeURIComponent(leaf)
        .replace(/\.[a-z0-9]{1,6}$/i, '')
        .replace(/[_-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (decoded.length >= 3) return decoded;
    }
    return host ? `Governed source: ${host}` : `Governed source ${record.id}`;
  } catch {
    return `Governed source ${record.id}`;
  }
}

function sourceHash(record: InternetSourceRecord): string {
  return createHash('sha256')
    .update([
      record.id,
      record.networkProofId ?? '',
      record.auditEventId ?? '',
      record.auditHash,
      record.extractedTextSample ?? '',
    ].join('|'))
    .digest('hex')
    .toUpperCase();
}

function decodeHtmlEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_match, code: string) => String.fromCodePoint(Number.parseInt(code, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/gi, '"')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

const SCRAPE_GARBAGE_PATTERNS: RegExp[] = [
  /\bskip\s+(?:navigation|to\s+(?:main\s+)?content)\b/gi,
  /\b(?:cookie|privacy)\s+(?:notice|settings|preferences|policy)\b/gi,
  /\b(?:accept|manage|reject)\s+(?:all\s+)?cookies\b/gi,
  /\b(?:sign\s+in|log\s+in|login|create\s+account)\b/gi,
  /\bsubscribe\s+(?:now|to continue|for access)\b/gi,
  /\b(?:advertisement|sponsored content|affiliate disclosure)\b/gi,
  /\b(?:footer|site map|navigation menu|breadcrumbs?)\b/gi,
  /\benable\s+javascript\b/gi,
  /\bdisable\s+ad\s*block(?:er)?\b/gi,
];

function sanitizeEvidenceText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const withoutMarkup = decodeHtmlEntities(value)
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ');

  let sanitized = withoutMarkup;
  for (const pattern of SCRAPE_GARBAGE_PATTERNS) {
    sanitized = sanitized.replace(pattern, ' ');
  }

  return sanitized
    .replace(/\s+/g, ' ')
    .trim();
}

function parsedEvidenceMetadata(value: unknown): Record<string, unknown> {
  if (typeof value !== 'string' || value.trim().length === 0) return {};
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function firstMetadataString(metadata: Record<string, unknown>, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = metadata[key];
    if (typeof value === 'string' && value.trim().length > 0) return sanitizeEvidenceText(value);
  }
  return undefined;
}

function screenshotStatusFromRecord(record: InternetSourceRecord): SourceScreenshotStatus {
  const metadata = parsedEvidenceMetadata(record.extractedTextSample);
  const raw = firstMetadataString(metadata, 'screenshotStatus', 'previewStatus');
  if (raw && /^(CAPTURED|NOT_CAPTURED|FAILED|UNSUPPORTED)$/i.test(raw)) {
    return raw.toUpperCase() as SourceScreenshotStatus;
  }
  const screenshotUrl = firstMetadataString(metadata, 'screenshotUrl', 'screenshotPath', 'previewUrl', 'imageUrl');
  return screenshotUrl ? 'CAPTURED' : 'NOT_CAPTURED';
}

function previewUrlFromRecord(record: InternetSourceRecord): string | undefined {
  const metadata = parsedEvidenceMetadata(record.extractedTextSample);
  return firstMetadataString(metadata, 'screenshotUrl', 'screenshotPath', 'previewUrl', 'imageUrl');
}

function screenshotPathFromRecord(record: InternetSourceRecord): string | undefined {
  const metadata = parsedEvidenceMetadata(record.extractedTextSample);
  return firstMetadataString(metadata, 'screenshotPath');
}

function screenshotFailureReasonFromRecord(record: InternetSourceRecord): SourceScreenshotFailureReason | undefined {
  const metadata = parsedEvidenceMetadata(record.extractedTextSample);
  const raw = firstMetadataString(metadata, 'screenshotFailureReason', 'previewFailureReason');
  if (raw && /^(timeout|navigation failed|blocked|unsupported|non-http|capture disabled|network off|unknown)$/i.test(raw)) {
    return raw.toLowerCase() as SourceScreenshotFailureReason;
  }
  return undefined;
}

function normalizeComparableUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim().length === 0) return null;
  try {
    const parsed = new URL(value.trim());
    parsed.hash = '';
    if (parsed.pathname === '') parsed.pathname = '/';
    return parsed.toString().replace(/\/+$/, '/');
  } catch {
    return null;
  }
}

function normalizedHost(value: unknown): string | null {
  const normalized = normalizeComparableUrl(value);
  if (!normalized) return null;
  try {
    return new URL(normalized).hostname.replace(/^www\./i, '').toLowerCase();
  } catch {
    return null;
  }
}

function isRoninOwnedUrl(value: unknown): boolean {
  const host = normalizedHost(value);
  return host === 'ronininc.org';
}

function isPlaceholderUrl(value: unknown): boolean {
  const host = normalizedHost(value);
  if (!host) return false;
  return host === 'example.com'
    || host === 'example.org'
    || host === 'example.net'
    || host === 'example'
    || host.endsWith('.example')
    || host.endsWith('.example.com')
    || host.endsWith('.example.org')
    || host.endsWith('.example.net');
}

function isSearchResultPageUrl(value: unknown): boolean {
  const host = normalizedHost(value) ?? '';
  if (!host) return false;
  try {
    const parsed = new URL(String(value));
    const pathname = parsed.pathname.toLowerCase();
    return (host === 'bing.com' && /\/(?:news\/search|search)\b/.test(pathname))
      || (host === 'google.com' && /\/search\b/.test(pathname))
      || host === 'duckduckgo.com'
      || host === 'lite.duckduckgo.com'
      || host === 'search.yahoo.com'
      || (host.endsWith('wikipedia.org') && pathname === '/w/api.php' && parsed.searchParams.get('list') === 'search');
  } catch {
    return /(?:duckduckgo|google|bing|search\.yahoo)/i.test(host);
  }
}

function isNonAuthoritativeReferenceIndex(value: unknown): boolean {
  const host = normalizedHost(value) ?? '';
  return host === 'wikipedia.org' || host.endsWith('.wikipedia.org');
}

function extractedEvidenceText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const candidate = parsed.retrievedContentSummary
      || parsed.contentSummary
      || parsed.summary
      || parsed.sample
      || parsed.text;
    if (typeof candidate === 'string') return sanitizeEvidenceText(candidate);
  } catch {
    // Plain extracted page text is allowed below.
  }
  return sanitizeEvidenceText(raw);
}

function rawEvidenceText(value: unknown): string {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  if (!raw) return '';
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const candidate = parsed.retrievedContentSummary
      || parsed.contentSummary
      || parsed.summary
      || parsed.sample
      || parsed.text;
    if (typeof candidate === 'string') return decodeHtmlEntities(candidate).replace(/\s+/g, ' ').trim();
  } catch {
    // Plain extracted page text is allowed below.
  }
  return decodeHtmlEntities(raw).replace(/\s+/g, ' ').trim();
}

function lowerEvidenceText(record: InternetSourceRecord): string {
  return rawEvidenceText(record.extractedTextSample).toLowerCase();
}

function isCookieWallRecord(record: InternetSourceRecord): boolean {
  const text = lowerEvidenceText(record);
  return /\b(?:cookie\s+(?:wall|notice|settings|preferences)|accept\s+(?:all\s+)?cookies|manage\s+cookies|privacy\s+choices)\b/i.test(text);
}

function isLoginWallRecord(record: InternetSourceRecord): boolean {
  const text = lowerEvidenceText(record);
  return /\b(?:sign\s+in\s+to\s+continue|log\s+in\s+to\s+continue|login\s+required|create\s+an\s+account\s+to\s+continue|subscriber\s+login)\b/i.test(text);
}

function isJsFailureRecord(record: InternetSourceRecord): boolean {
  const text = lowerEvidenceText(record);
  return /\b(?:enable\s+javascript|javascript\s+(?:is\s+)?disabled|requires\s+javascript|app\s+failed\s+to\s+load|client-side\s+rendering)\b/i.test(text);
}

function isAdblockWarningRecord(record: InternetSourceRecord): boolean {
  const text = lowerEvidenceText(record);
  return /\b(?:disable\s+ad\s*block(?:er)?|adblock\s+detected|turn\s+off\s+your\s+ad\s*blocker)\b/i.test(text);
}

function isNavigationPageRecord(record: InternetSourceRecord): boolean {
  const text = lowerEvidenceText(record);
  if (!text) return false;
  const navHits = [
    /\bskip\s+(?:navigation|to\s+(?:main\s+)?content)\b/i,
    /\bnavigation\s+menu\b/i,
    /\bsite\s+map\b/i,
    /\bbreadcrumbs?\b/i,
    /\bcategory\s+page\b/i,
    /\bfooter\b/i,
  ].filter((pattern) => pattern.test(text)).length;
  return navHits >= 2 && text.length < 1200;
}

function hasCleanExtractedEvidence(record: InternetSourceRecord): boolean {
  if (record.extractionStatus !== 'SOURCE_EXTRACTED') return false;
  if (isAntiBotChallengeRecord(record)) return false;
  if (isCookieWallRecord(record) || isLoginWallRecord(record) || isJsFailureRecord(record) || isAdblockWarningRecord(record) || isNavigationPageRecord(record)) return false;
  const text = extractedEvidenceText(record.extractedTextSample);
  if (text.length < 24) return false;
  if (/(?:search\s+results?|search\s+news|top\s+stories|aggregated\s+search\s+result\s+snippets|enable\s+javascript|access\s+denied|verify\s+you\s+are\s+human|skip\s+navigation|cookie\s+notice|login\s+required)/i.test(text)) {
    return false;
  }
  return true;
}

function requestAllowsRoninOwnedSource(request: DecisionRequest, requestedUrls = requestedSourceUrlsFromRequest(request)): boolean {
  return /\b(?:ronin|solomon)\b/i.test(request.query ?? '')
    || requestedUrls.some((url) => isRoninOwnedUrl(url));
}

function urlsReferToSameSource(left: unknown, right: unknown): boolean {
  const leftUrl = normalizeComparableUrl(left);
  const rightUrl = normalizeComparableUrl(right);
  if (!leftUrl || !rightUrl) return false;
  if (leftUrl === rightUrl) return true;
  const leftHost = normalizedHost(leftUrl);
  const rightHost = normalizedHost(rightUrl);
  if (!leftHost || !rightHost || leftHost !== rightHost) return false;
  try {
    const leftParsed = new URL(leftUrl);
    const rightParsed = new URL(rightUrl);
    const leftPath = leftParsed.pathname.replace(/\/+$/, '/') || '/';
    const rightPath = rightParsed.pathname.replace(/\/+$/, '/') || '/';
    if (leftPath === rightPath) {
      // Query-bearing endpoints are resources in their own right. Treating every `/w/api.php`
      // request on a host as the same source caused a live "AI this week" answer to reuse the
      // previous "capital of France" evidence. Exact query equality is required here.
      if (leftParsed.search || rightParsed.search) return leftParsed.search === rightParsed.search;
      return true;
    }
    return (leftPath === '/' || rightPath === '/') && !leftParsed.search && !rightParsed.search;
  } catch {
    return false;
  }
}

function arrayOfStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
}

export function requestedSourceUrlsFromRequest(request: DecisionRequest): string[] {
  const structuredInputs = request.structuredInputs ?? {};
  const candidates = [
    structuredInputs.sourceUrl,
    structuredInputs.targetUrl,
    structuredInputs.url,
    ...arrayOfStrings(structuredInputs.sourceUrls),
    ...arrayOfStrings(structuredInputs.targetUrls),
    ...(request.query.match(/https?:\/\/[^\s),\]]+/gi) ?? []),
  ];
  const normalized = candidates
    .map(normalizeComparableUrl)
    .filter((entry): entry is string => typeof entry === 'string');
  return [...new Set(normalized)];
}

// PROVENANCE, NOT MENTION. The urls the ACQUISITION actually FETCHED for THIS request THIS turn.
//
// requestedSourceUrlsFromRequest (above) reads urls the USER supplied — structuredInputs.sourceUrl(s)
// and any url pasted into the query text. Those are a MENTION: they say nothing about whether the
// current turn retrieved that source. This channel is different: the native acquisition lane writes
// the exact urls it fetched into structuredInputs.acquisitionFetchedUrls (see governed-inquiry-
// pipeline), and prepareGovernedInquiry STRIPS any incoming value first so a client cannot pre-seed it.
// So this set is provenance the user cannot forge — the ONLY set source attribution may treat as
// on-topic-by-retrieval and let bypass the lexical topical floor. A url a LATER question merely mentions
// is never in here, so stale same-source evidence can never be reused without a topical check.
export function acquisitionFetchedSourceUrlsFromRequest(request: DecisionRequest): string[] {
  const structuredInputs = request.structuredInputs ?? {};
  const normalized = arrayOfStrings(structuredInputs.acquisitionFetchedUrls)
    .map(normalizeComparableUrl)
    .filter((entry): entry is string => typeof entry === 'string');
  return [...new Set(normalized)];
}

function publisherFromUrl(value: unknown): string {
  const host = normalizedHost(value);
  return host ?? 'unknown publisher';
}

function assessAuthority(url: string): SourceAuthorityStatus {
  const host = normalizedHost(url) ?? '';
  if (isPlaceholderUrl(url)) return 'LOW';
  // Wikipedia is useful for discovering citations, but its own page is never accepted as the
  // factual authority. The acquisition runtime follows its external references instead.
  if (isNonAuthoritativeReferenceIndex(url)) return 'LOW';
  // Ownership, government/academic affiliation, reputation, nationality, and
  // agreement with the operator never make a claim true. A clean direct page is
  // STANDARD until claim-level evidence proves more; HIGH is not awarded from a
  // hostname. Primary records and measurements are classified downstream from
  // their actual evidence, not from institutional prestige.
  if (isSearchResultPageUrl(url)
    || host === 'msn.com'
    || host.endsWith('.msn.com')
    || /(?:search|answers?|top10|best|coupon|deals|aggregat(?:or|ion))/i.test(host)) {
    return 'LOW';
  }
  return 'STANDARD';
}

// Corroboration is measured by INDEPENDENT REGISTRABLE DOMAINS, not display-publisher
// strings — two pages of the SAME site can present different publisher names and would
// otherwise fake independent agreement. This is the "correctness over credential" signal
// the operator asked for: an answer backed by ≥2 independent domains is corroborated
// regardless of any single source's institutional standing, and a lone source is SURFACED
// as SINGLE_SOURCE rather than rejected. No source is ever refused for its domain, and no
// topic is ever gated — differentiation happens by agreement across sources, not by credential.
// Registry-operated second-level labels that sit directly under a ccTLD
// (e.g. "co.uk", "com.au", "co.kr", "or.jp", "gob.mx", "co.za"). A hand-kept
// allowlist of whole suffixes can never be complete: an unlisted suffix such as
// "co.kr" fell through and collapsed "publisher-a.co.kr" and "publisher-b.co.kr"
// to the shared "co.kr", undercounting genuinely independent domains. Matching
// the PATTERN <registry-sld>.<2-letter-ccTLD> instead resolves the whole class
// of ccTLD multipart suffixes (including every entry the old allowlist held).
// Mis-detection can only ever collapse two domains into one — it undercounts
// corroboration, never fabricates agreement — so the conservative failure mode
// is preserved. A full Public Suffix List (notably its private section, e.g.
// distinguishing project-a.github.io from project-b.github.io) is out of scope.
const CCTLD_REGISTRY_SLDS = new Set([
  'co', 'com', 'org', 'net', 'gov', 'edu', 'ac', 'or', 'ne', 'go',
  'gob', 'gouv', 'mil', 'sch', 'nom',
]);
function registrableDomainOf(url: string): string | null {
  const host = (normalizedHost(url) ?? '').replace(/^www\./i, '');
  if (!host) return null;
  const labels = host.split('.').filter(Boolean);
  if (labels.length <= 2) return host;
  const last = labels[labels.length - 1];
  const secondLast = labels[labels.length - 2];
  if (last.length === 2 && CCTLD_REGISTRY_SLDS.has(secondLast)) {
    return labels.slice(-3).join('.');
  }
  return labels.slice(-2).join('.');
}
function independentDomainCountOf(sources: Array<{ url: string }>): number {
  const domains = new Set<string>();
  for (const s of sources) {
    const d = registrableDomainOf(s.url);
    if (d) domains.add(d);
  }
  return domains.size;
}

function isAntiBotChallengeText(value: unknown): boolean {
  if (typeof value !== 'string' || value.trim().length === 0) return false;
  return /(?:unfortunately,\s*bots\s+use|complete\s+the\s+following\s+challenge|select\s+all\s+squares|captcha|verify\s+you\s+are\s+human|are\s+you\s+a\s+human|access\s+denied|bot\s+detection)/i.test(value);
}

function isAntiBotChallengeRecord(record: InternetSourceRecord): boolean {
  return isAntiBotChallengeText(record.extractedTextSample);
}

function assessFreshness(timestamp: string): SourceFreshnessStatus {
  const value = Date.parse(timestamp);
  if (!Number.isFinite(value)) return 'UNKNOWN';
  const ageDays = (Date.now() - value) / 86_400_000;
  if (ageDays <= 45) return 'CURRENT';
  if (ageDays <= 180) return 'RECENT';
  return 'STALE';
}

// Topical-relevance bands. Deliberately CONSERVATIVE. At/above DIRECT a source reads DIRECT; between
// the ACCEPTANCE FLOOR and DIRECT it reads RELATED (kept, honestly labelled); BELOW the floor it is
// INSUFFICIENT and dropped. The floor is the Wave-2 cross-query contamination fix. Previously ANY
// overlap > 0 read RELATED and was kept, so a single incidental GENERIC token accepted an unrelated
// source: a "how to boil eggs" recipe page whose snippet says "start the timer" matches the term
// "time" in "what time zone is Phoenix Arizona in" — 1 of 4 meaningful terms, score 0.25 — and used
// to be accepted as the source for the Phoenix question. Requiring a MEANINGFUL bar rejects that,
// while a genuinely on-topic source (which matches several of the query's terms) clears it easily.
const RELEVANCE_DIRECT_THRESHOLD = 0.5;
// A source clears the acceptance floor when it matches at least RELEVANCE_ACCEPT_FRACTION of the
// meaningful query terms, OR at least RELEVANCE_ACCEPT_MIN_TERMS DISTINCT meaningful terms, OR at
// least one SPECIFIC (subject) term. The min-terms escape hatch keeps genuinely on-topic sources for
// LONG queries (where a real source may cover only a fraction of many terms); the fraction keeps SHORT
// queries acceptable on partial coverage; the specific-term credit is what separates a genuine subject
// match from a contaminating generic one WHEN BOTH SCORE THE SAME. Measured on the live harness: a
// recipe page ("start the timer") and a genuine Phoenix converter page ("Phoenix is 7 hours behind
// UTC") BOTH match exactly 1 of 4 terms (score 0.25) for "what time zone is Phoenix Arizona in" — the
// only difference is WHICH term: the recipe hit the generic "time", the converter hit the subject
// "phoenix". Crediting a specific match keeps the genuine source (no over-rejection) while the generic
// single-token match stays below the floor (contamination rejected).
const RELEVANCE_ACCEPT_FRACTION = 0.34;
const RELEVANCE_ACCEPT_MIN_TERMS = 2;
// A query term is SPECIFIC (carries strong topical signal on its own) when it is a long content word
// or a proper noun, as opposed to an ultra-generic token (time, zone, cost, best) that unrelated pages
// contain incidentally. Length is a case-independent proxy for specificity; the proper-noun bonus
// rescues short proper nouns (Rome, Ohio) that the length test would miss.
const SPECIFIC_TERM_MIN_LENGTH = 6;

// Uppercase acronym SUBJECTS carried in the ORIGINAL query casing (AI, ML, EU, GDP, API, SaaS). The
// generic length>3 filter drops these — "What happened in AI this month?" loses "AI" entirely and is
// scored only on "happened"/"month", so genuinely on-topic AI-news sources that never repeat those two
// words read as INSUFFICIENT. An acronym is a high-signal subject token: a 2–5 char run written in all
// caps (or a caps-led mixed form like "SaaS"). Detecting it from the raw casing keeps ordinary short
// function words ("in", "on", "of") out — they are lowercase — so the subject is scored without
// admitting generic 2-char tokens. Returned lowercased to intersect with the (lowercased) haystack.
function acronymQueryTerms(query: string): string[] {
  const raw = String(query ?? '');
  const out = new Set<string>();
  for (const token of raw.split(/[^A-Za-z0-9]+/).filter(Boolean)) {
    if (token.length < 2 || token.length > 5) continue;
    const isAllCaps = /^[A-Z0-9]{2,5}$/.test(token) && /[A-Z]/.test(token);
    const isCapsLedMixed = /^[A-Z][A-Za-z]*[A-Z][A-Za-z]*$/.test(token); // SaaS, IoT
    if (isAllCaps || isCapsLedMixed) out.add(token.toLowerCase());
  }
  return [...out];
}

// Meaningful query terms, using the SAME tokenization sentenceFromSummary/readStructuredSourceContent
// apply (length > 3, minus STOP_TERMS) so topical scoring stays consistent across this file, PLUS any
// uppercase acronym subjects (see acronymQueryTerms) which the length filter would otherwise discard.
export function meaningfulQueryTerms(query: string): string[] {
  return [...new Set([
    ...String(query ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((term) => term.length > 3 && !STOP_TERMS.has(term)),
    ...acronymQueryTerms(query),
  ])];
}

// The subset of meaningful query terms that are SPECIFIC (see SPECIFIC_TERM_MIN_LENGTH). Proper-noun
// detection uses the ORIGINAL query casing and skips the sentence-initial token, so ordinary
// capitalization of the first word is not mistaken for a proper noun. Returned lowercased so it can be
// intersected with the (lowercased) matched terms.
function specificQueryTerms(query: string): Set<string> {
  const raw = String(query ?? '');
  const meaningful = new Set(meaningfulQueryTerms(raw));
  const tokens = raw.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const specific = new Set<string>();
  // An uppercase acronym subject (AI, ML, GDP) is inherently specific — it is the thing the question
  // is about, not an incidental generic token — so it clears the acceptance floor on a single match.
  for (const acronym of acronymQueryTerms(raw)) specific.add(acronym);
  tokens.forEach((token, index) => {
    const lower = token.toLowerCase();
    if (!meaningful.has(lower)) return;
    const isLongContentWord = token.length >= SPECIFIC_TERM_MIN_LENGTH;
    const isMidQueryProperNoun = index > 0 && /^[A-Z][a-z]{2,}$/.test(token);
    if (isLongContentWord || isMidQueryProperNoun) specific.add(lower);
  });
  return specific;
}

// The text a source's topical relevance is scored against: its URL (host + path), its title, and its
// extracted body/summary. The URL is included because an authoritative source frequently signals its
// subject in the address itself — ai.google.dev, ai.meta.com, an /ai-data-science/ path — even when
// the extracted snippet paraphrases the subject without naming it. Scoring the URL lets such a genuine
// on-topic source clear the acceptance floor on the query's subject acronym; it cannot admit a
// wall/placeholder/search page, all of which are dropped by earlier gates before relevance runs.
function relevanceHaystack(recordOrSource: InternetSourceRecord | DecisionSourceMaterial): string {
  if ('fetchedUrl' in recordOrSource) {
    return `${recordOrSource.url ?? ''} ${recordOrSource.fetchedUrl ?? ''} ${recordOrSource.title ?? ''} ${recordOrSource.extractedTextSample ?? ''} ${recordOrSource.relevantPassage ?? ''}`;
  }
  const url = requestedSource(recordOrSource);
  return `${url} ${recordOrSource.url ?? ''} ${sourceTitle(url, recordOrSource)} ${extractedEvidenceText(recordOrSource.extractedTextSample)}`;
}

// Distinct meaningful query terms matched against the source's text/title, plus the total scorable
// terms and how many of the matches were SPECIFIC (subject) terms. A query with no scorable terms
// returns matched=total=0 with score 1 (treated as on-topic) so normal questions are never over-rejected.
// Whole-word match with short inflectional tolerance. A query term matches a haystack token when they
// are equal, or the TOKEN is the term plus a short (≤2 char) inflectional suffix (cost→costs,
// engineer→engineers). The direction is ASYMMETRIC on purpose: only the haystack word may be the longer,
// inflected form. Matching the other way (a shorter haystack word as a prefix of the term) would let a
// common word ground an unrelated query — 'for' inside the text would match the term 'ford'. And the diff
// cap still rejects a longer unrelated word (cost✗costume, ford✗stafford). Terms must be ≥3 chars to
// inflect at all, so short tokens ('ai') match only exactly.
function tokenMatchesTerm(token: string, term: string): boolean {
  if (token === term) return true;
  return term.length >= 3 && token.startsWith(term) && token.length - term.length <= 2;
}
function tokenSetMatchesTerm(tokens: Set<string>, term: string): boolean {
  if (tokens.has(term)) return true;
  for (const token of tokens) if (tokenMatchesTerm(token, term)) return true;
  return false;
}

function topicalOverlap(
  recordOrSource: InternetSourceRecord | DecisionSourceMaterial,
  query: string,
): { matched: number; total: number; score: number; subjectMatched: number } {
  const terms = meaningfulQueryTerms(query);
  if (terms.length === 0) return { matched: 0, total: 0, score: 1, subjectMatched: 0 };
  const haystack = relevanceHaystack(recordOrSource).toLowerCase();
  if (!haystack.trim()) return { matched: 0, total: terms.length, score: 0, subjectMatched: 0 };
  const specific = specificQueryTerms(query);
  // Match terms on WORD BOUNDARIES, not raw substring: split the haystack into tokens with the SAME
  // tokenization the rest of this file uses (see meaningfulQueryTerms). A bare includes() counted a
  // term present inside a longer unrelated word — 'cost' inside 'costume', 'ford' inside 'stafford' —
  // admitting an off-topic page as governed evidence at the DIRECT threshold. But an exact-token match
  // is too strict: it drops legitimate inflections ('cost' vs 'costs', 'engineer' vs 'engineers').
  // tokenMatchesTerm keeps whole-word matching while allowing a SHORT inflectional suffix on either
  // side (plural/verb forms), never a mid-word coincidence.
  const haystackTokens = new Set(haystack.split(/[^a-z0-9]+/).filter(Boolean));
  const matchedTerms = terms.filter((term) => tokenSetMatchesTerm(haystackTokens, term));
  const subjectMatched = matchedTerms.filter((term) => specific.has(term)).length;
  return { matched: matchedTerms.length, total: terms.length, score: matchedTerms.length / terms.length, subjectMatched };
}

// Fraction of meaningful query terms that actually appear in the source's text/title. Retained for
// callers that only need the scalar (the DIRECT cutoff at RELEVANCE_DIRECT_THRESHOLD).
function topicalOverlapScore(recordOrSource: InternetSourceRecord | DecisionSourceMaterial, query: string): number {
  return topicalOverlap(recordOrSource, query).score;
}

// The ACCEPTANCE FLOOR (see the band constants above). A source below it is INSUFFICIENT even when it
// matched a single incidental token. A single SPECIFIC (subject) match clears the floor; a single
// GENERIC match does not. total===0 means the query had no scorable terms — treated as on-topic so a
// normal question is never over-rejected.
function meetsTopicalAcceptanceFloor(matched: number, total: number, subjectMatched: number): boolean {
  if (total === 0) return true;
  if (subjectMatched >= 1) return true;
  return matched >= RELEVANCE_ACCEPT_MIN_TERMS || matched / total >= RELEVANCE_ACCEPT_FRACTION;
}

// Map a source's topical overlap with the QUESTION to a relevance band, applying the acceptance floor.
function topicalRelevanceBand(
  recordOrSource: InternetSourceRecord | DecisionSourceMaterial,
  query: string,
): SourceRelevanceStatus {
  const { matched, total, score, subjectMatched } = topicalOverlap(recordOrSource, query);
  if (score >= RELEVANCE_DIRECT_THRESHOLD) return 'DIRECT';
  if (meetsTopicalAcceptanceFloor(matched, total, subjectMatched)) return 'RELATED';
  return 'INSUFFICIENT';
}

function assessRelevance(
  recordOrSource: InternetSourceRecord | DecisionSourceMaterial,
  requestedUrls: string[] = [],
  query = '',
  provenanceFetchedUrls: string[] = [],
): SourceRelevanceStatus {
  const url = 'fetchedUrl' in recordOrSource ? recordOrSource.url : requestedSource(recordOrSource);
  const recordUrl = 'url' in recordOrSource ? recordOrSource.url : '';
  // PROVENANCE-SCOPED DIRECT — the ONLY bypass of the topical floor.
  // provenanceFetchedUrls are the exact urls the acquisition FETCHED for THIS request THIS turn
  // (acquisitionFetchedSourceUrlsFromRequest — a channel user input / query text / a prior turn cannot
  // populate). A source retrieved FOR this question is on-topic BY PROVENANCE, so it is DIRECT even when
  // its extracted snippet paraphrases the subject without repeating the query's exact tokens (an arXiv
  // abstract on "superconducting qubits" for a "quantum computing" question — the CACHE-02 case). This
  // trusts ONLY this turn's fetch, never a url a later question merely mentions, so it cannot reuse
  // stale same-source evidence — the over-trust regression that a blanket url→DIRECT reintroduced.
  if (provenanceFetchedUrls.length > 0 && provenanceFetchedUrls.some((fetched) =>
    urlsReferToSameSource(url, fetched) || urlsReferToSameSource(recordUrl, fetched))) {
    return 'DIRECT';
  }
  if (requestedUrls.length > 0) {
    const urlMatches = requestedUrls.some((requestedUrl) =>
      urlsReferToSameSource(url, requestedUrl)
        || urlsReferToSameSource(recordUrl, requestedUrl));
    if (!urlMatches) return 'INSUFFICIENT';
    // URL identity from USER INPUT / QUERY TEXT (requestedUrls) is NECESSARY BUT NOT SUFFICIENT: the
    // topical floor STILL applies, so a later question that merely mentions a prior source's url cannot
    // silently reuse it off-topic, and the collect gate and toSourceMaterial can never disagree
    // (accepted vs INSUFFICIENT). Only PROVENANCE above — this turn's actual fetch — bypasses the floor.
    // (An empty query has no scorable terms → topicalRelevanceBand is DIRECT, so a genuine
    // "summarize this URL" turn that carries no question text keeps its URL-identity DIRECT.)
    return topicalRelevanceBand(recordOrSource, query) === 'INSUFFICIENT' ? 'INSUFFICIENT' : 'DIRECT';
  }
  // NO requested url → relevance is measured against the QUESTION TEXT, never assumed DIRECT, with the
  // ACCEPTANCE FLOOR applied. This is the keystone contamination fix: this used to keep ANY overlap
  // > 0 as RELATED, so a record whose only match was one incidental generic token (a recipe's cook
  // "timer" vs a "time zone" question) was asserted as evidence for an unrelated question. Bands:
  // strong overlap = DIRECT, meaningful partial overlap = RELATED (kept), below the floor = INSUFFICIENT.
  return topicalRelevanceBand(recordOrSource, query);
}

function recordKey(record: InternetSourceRecord): string {
  return normalizeComparableUrl(requestedSource(record)) ?? normalizeComparableUrl(record.url) ?? record.id;
}

function sourceKey(source: DecisionSourceMaterial): string {
  return normalizeComparableUrl(source.url) ?? normalizeComparableUrl(source.fetchedUrl) ?? source.proofId;
}

function evidencePassageFromRecord(record: InternetSourceRecord): string {
  const material = toSourceMaterial(record);
  return summarizeSample(material);
}

function confidenceImpact(status: 'ACCEPTED' | 'REJECTED', reason?: SourceRejectionReason): string {
  if (status === 'ACCEPTED') return 'Raises confidence only for claims supported by this retrieved evidence.';
  if (reason === 'duplicate') return 'No additional confidence; duplicate candidate was not used.';
  if (reason === 'syndicated duplicate') return 'No additional confidence; syndicated copy was not counted as independent evidence.';
  if (reason === 'retrieval failure') return 'Lowers confidence because the candidate could not be retrieved.';
  if (reason === 'outdated') return 'No current confidence contribution because freshness criteria failed.';
  if (reason === 'low authority') return 'No factual confidence contribution because authority criteria failed.';
  if (reason === 'irrelevant') return 'No confidence contribution because the passage did not match the question.';
  if (reason === 'placeholder domain') return 'No confidence contribution because placeholder/example domains are not acceptable factual sources.';
  if (reason === 'search result page') return 'No confidence contribution because search/discovery pages are not final factual authority.';
  if (reason === 'reference index') return 'No confidence contribution because reference-index prose is discovery metadata; Solomon must validate the cited publisher instead.';
  if (reason === 'navigation page') return 'No confidence contribution because navigation/menu text is not factual evidence.';
  if (reason === 'cookie wall') return 'No confidence contribution because the page returned cookie-wall text instead of usable evidence.';
  if (reason === 'login page') return 'No confidence contribution because the page required authentication.';
  if (reason === 'JS failure page') return 'No confidence contribution because the page did not render usable source content.';
  if (reason === 'adblock warning') return 'No confidence contribution because the page returned an adblock warning instead of evidence.';
  return 'No confidence contribution because validation criteria were not satisfied.';
}

function rejectionReasonForRecord(
  record: InternetSourceRecord,
  acceptedKeys: Set<string>,
  requestedUrls: string[],
  request?: DecisionRequest,
): SourceRejectionReason {
  const key = recordKey(record);
  if (acceptedKeys.has(key)) return 'duplicate';
  if (record.extractionStatus === 'INTERNET_FAILED') return 'retrieval failure';
  if (isAntiBotChallengeRecord(record)) return 'retrieval failure';
  if (isPlaceholderUrl(requestedSource(record)) || isPlaceholderUrl(record.url)) return 'placeholder domain';
  if (isSearchResultPageUrl(requestedSource(record)) || isSearchResultPageUrl(record.url)) return 'search result page';
  if (isNonAuthoritativeReferenceIndex(requestedSource(record)) || isNonAuthoritativeReferenceIndex(record.url)) return 'reference index';
  if (isCookieWallRecord(record)) return 'cookie wall';
  if (isLoginWallRecord(record)) return 'login page';
  if (isJsFailureRecord(record)) return 'JS failure page';
  if (isAdblockWarningRecord(record)) return 'adblock warning';
  if (isNavigationPageRecord(record)) return 'navigation page';
  if (request && !requestAllowsRoninOwnedSource(request, requestedUrls) && (isRoninOwnedUrl(requestedSource(record)) || isRoninOwnedUrl(record.url))) return 'irrelevant';
  if (record.extractionStatus !== 'SOURCE_EXTRACTED') return 'insufficient evidence';
  if (!hasCleanExtractedEvidence(record)) return 'insufficient evidence';
  const freshness = assessFreshness(record.timestamp);
  if (freshness === 'STALE') return 'outdated';
  const authority = assessAuthority(requestedSource(record));
  if (authority === 'LOW') return 'low authority';
  const relevance = assessRelevance(record, requestedUrls, request?.query ?? '');
  if (relevance === 'INSUFFICIENT') return 'irrelevant';
  return 'unsupported';
}

function acceptedTriageEntry(source: DecisionSourceMaterial, rank: number, question?: string): SourceTriageEntry {
  return {
    rank,
    title: source.title,
    url: source.url,
    publisher: source.publisher,
    retrievalTimestamp: source.timestamp,
    relevanceStatus: source.relevanceStatus,
    authorityStatus: source.authorityStatus,
    freshnessStatus: source.freshnessStatus,
    validationStatus: 'ACCEPTED',
    extractedRelevantPassage: source.relevantPassage || summarizeSample(source, question),
    screenshotStatus: source.screenshotStatus,
    screenshotPath: source.screenshotPath,
    screenshotUrl: source.screenshotUrl,
    previewUrl: source.previewUrl,
    screenshotFailureReason: source.screenshotFailureReason,
    confidenceImpact: confidenceImpact('ACCEPTED'),
    usedInFinalConclusion: true,
    proofId: source.proofId,
    sourceHash: source.sourceHash,
  };
}

function rejectedTriageEntry(record: InternetSourceRecord, rank: number, reason: SourceRejectionReason, requestedUrls: string[], query = ''): SourceTriageEntry {
  const url = requestedSource(record);
  return {
    rank,
    title: sourceTitle(url, record),
    url,
    publisher: publisherFromUrl(url),
    retrievalTimestamp: record.timestamp,
    relevanceStatus: assessRelevance(record, requestedUrls, query),
    authorityStatus: assessAuthority(url),
    freshnessStatus: assessFreshness(record.timestamp),
    validationStatus: 'REJECTED',
    rejectionReason: reason,
    extractedRelevantPassage: record.extractionStatus === 'SOURCE_EXTRACTED'
      ? evidencePassageFromRecord(record)
      : sanitizeEvidenceText(String(record.extractedTextSample || '')).slice(0, 420),
    screenshotStatus: screenshotStatusFromRecord(record),
    screenshotPath: screenshotPathFromRecord(record),
    screenshotUrl: previewUrlFromRecord(record),
    previewUrl: previewUrlFromRecord(record),
    screenshotFailureReason: screenshotFailureReasonFromRecord(record),
    confidenceImpact: confidenceImpact('REJECTED', reason),
    usedInFinalConclusion: false,
    proofId: record.networkProofId || record.id,
    sourceHash: sourceHash(record),
  };
}

function buildSourceTriage(
  sourceMaterials: DecisionSourceMaterial[],
  candidateRecords: InternetSourceRecord[],
  requestedUrls: string[] = [],
  request?: DecisionRequest,
  config: GovernedResearchModeConfig = DEFAULT_RESEARCH_MODE,
): SourceTriageReport {
  const acceptedKeys = new Set(sourceMaterials.map(sourceKey));
  const acceptedSources = sourceMaterials.map((source, index) => acceptedTriageEntry(source, index + 1, request?.query));
  const seenRejected = new Set<string>();
  const candidateUrls = [...new Set(candidateRecords.map((record) => requestedSource(record)).filter(Boolean))];
  const retrievedPages = [...new Set(candidateRecords.map((record) => record.url).filter(Boolean))];
  const rejectedSources = candidateRecords
    .filter((record) => !acceptedKeys.has(recordKey(record)) || record.extractionStatus !== 'SOURCE_EXTRACTED')
    .map((record) => ({ record, reason: rejectionReasonForRecord(record, acceptedKeys, requestedUrls, request) }))
    .filter(({ record, reason }) => {
      const key = `${recordKey(record)}:${reason}`;
      if (seenRejected.has(key)) return false;
      seenRejected.add(key);
      return reason !== 'unsupported' || sourceMaterials.length === 0;
    })
    .slice(0, 8)
    .map(({ record, reason }, index) => rejectedTriageEntry(record, index + 1, reason, requestedUrls, request?.query ?? ''));

  const acceptedCount = acceptedSources.length;
  const rejectedCount = rejectedSources.length;
  const independentPublisherCount = new Set(acceptedSources.map((source) => source.publisher.toLowerCase())).size;
  // Corroboration counts INDEPENDENT DOMAINS so two pages of one site cannot fake agreement.
  const independentDomainCount = independentDomainCountOf(acceptedSources);
  const corroborationStatus: 'CORROBORATED' | 'SINGLE_SOURCE' | 'UNCORROBORATED' =
    independentDomainCount >= 2 ? 'CORROBORATED' : independentDomainCount === 1 ? 'SINGLE_SOURCE' : 'UNCORROBORATED';
  // Sufficiency now requires independent-DOMAIN corroboration, not just a count of accepted
  // pages or loosely-derived publisher strings — a single blog's lone claim reads LIMITED,
  // exactly the "differentiate to avoid faulty info" the operator wants, WITHOUT credentialism.
  const evidenceStatus = acceptedCount >= config.minimumAcceptedEvidence && independentDomainCount >= config.minimumAcceptedEvidence
    ? 'SUFFICIENT_EVIDENCE'
    : acceptedCount > 0
      ? 'LIMITED_EVIDENCE'
      : 'NO_ACCEPTED_EVIDENCE';
  return {
    schemaVersion: 'source-triage-v1',
    generatedAt: new Date().toISOString(),
    acceptedSources,
    rejectedSources,
    acceptedCount,
    rejectedCount,
    independentPublisherCount,
    independentDomainCount,
    corroborationStatus,
    evidenceStatus,
    researchMode: config.mode,
    candidateDiscoveryLimit: config.candidateDiscoveryLimit,
    fetchLimit: config.fetchLimit,
    targetAcceptedEvidence: config.targetAcceptedEvidence,
    minimumAcceptedEvidence: config.minimumAcceptedEvidence,
    candidateUrlCount: Math.min(candidateUrls.length, config.candidateDiscoveryLimit),
    retrievedPageCount: Math.min(retrievedPages.length, config.fetchLimit),
    candidateUrls: candidateUrls.slice(0, config.candidateDiscoveryLimit),
    retrievedPages: retrievedPages.slice(0, config.fetchLimit),
    progressStages: [
      'Searching candidate sources...',
      `${Math.min(candidateUrls.length, config.candidateDiscoveryLimit)} candidate pages discovered...`,
      'Fetching evidence...',
      `${acceptedCount} evidence-bearing sources accepted across ${independentPublisherCount} independent publisher group(s)...`,
      `${rejectedCount} candidates rejected...`,
      'Synthesizing governed answer...',
    ],
    customerPrompt: acceptedCount > 0
      ? `Sir, I located ${acceptedCount + rejectedCount} governed source candidate(s). Only these sources satisfied Solomon's validation criteria: ${acceptedCount} accepted, ${rejectedCount} rejected or unused. Would you like Source 1, Source 2, Source 3, Source 4, Source 5, or a governed summary?`
      : 'No retrieved source candidate satisfied Solomon validation criteria. Solomon must fail closed for internet-backed claims.',
    summaryPlain: acceptedCount > 0
      ? `${acceptedCount} source(s) accepted; ${rejectedCount} source candidate(s) rejected or unused.`
      : `${rejectedCount} source candidate(s) rejected or unused; no accepted governed evidence available.`,
  };
}
function toSourceMaterial(record: InternetSourceRecord, query = '', provenanceFetchedUrls: string[] = []): DecisionSourceMaterial {
  const url = requestedSource(record);
  const previewUrl = previewUrlFromRecord(record);
  const screenshotPath = screenshotPathFromRecord(record);
  // Relevance is computed against the CURRENT question (see assessRelevance), not hardcoded DIRECT.
  // provenanceFetchedUrls (this turn's acquisition fetch) is threaded so a source retrieved FOR this
  // query scores DIRECT here exactly as it does in the collect gate — the two can never disagree.
  const relevanceStatus = assessRelevance(record, [], query, provenanceFetchedUrls);
  // A source with INSUFFICIENT topical relevance (zero query overlap — the stale-cache case) must NOT
  // read as ACCEPTED. The collect gate drops these upstream; this keeps the material itself honest.
  const relevanceAccepted = relevanceStatus !== 'INSUFFICIENT';
  return {
    title: sourceTitle(url, record),
    url,
    fetchedUrl: record.url,
    sourceHash: sourceHash(record),
    proofId: record.networkProofId || record.id,
    timestamp: record.timestamp,
    extractionState: record.extractionStatus,
    statusCode: record.statusCode,
    contentLength: record.contentLength,
    extractedTextSample: extractedEvidenceText(record.extractedTextSample),
    screenshotStatus: screenshotStatusFromRecord(record),
    screenshotPath,
    screenshotUrl: previewUrl,
    previewUrl,
    screenshotFailureReason: screenshotFailureReasonFromRecord(record),
    publisher: publisherFromUrl(url),
    authorityStatus: assessAuthority(url),
    freshnessStatus: assessFreshness(record.timestamp),
    relevanceStatus,
    validationStatus: relevanceAccepted ? 'ACCEPTED' : 'REJECTED',
    usedInFinalConclusion: relevanceAccepted,
    confidenceContribution: 'SUPPORTING_EVIDENCE',
  };
}

export function collectVerifiedSourceMaterials(
  tenantId: string,
  limit = 5,
  requestedUrls: string[] = [],
  query = '',
  provenanceFetchedUrls: string[] = [],
): DecisionSourceMaterial[] {
  const safeLimit = Math.max(1, Math.min(limit, 20));
  const normalizedRequestedUrls = requestedUrls
    .map(normalizeComparableUrl)
    .filter((entry): entry is string => typeof entry === 'string');
  const normalizedProvenanceUrls = provenanceFetchedUrls
    .map(normalizeComparableUrl)
    .filter((entry): entry is string => typeof entry === 'string');

  return listInternetSourceRecords(tenantId, 100)
    .filter((record) => record.extractionStatus === 'SOURCE_EXTRACTED')
    .filter((record) => !isAntiBotChallengeRecord(record))
    .filter((record) => hasCleanExtractedEvidence(record))
    .filter((record) => !isPlaceholderUrl(requestedSource(record)) && !isPlaceholderUrl(record.url))
    .filter((record) => !isSearchResultPageUrl(requestedSource(record)) && !isSearchResultPageUrl(record.url))
    .filter((record) => !isNonAuthoritativeReferenceIndex(requestedSource(record)) && !isNonAuthoritativeReferenceIndex(record.url))
    .filter((record) => assessAuthority(requestedSource(record)) !== 'LOW')
    .filter((record, index, records) => records.findIndex((candidate) => recordKey(candidate) === recordKey(record)) === index)
    .filter((record) => {
      if (normalizedRequestedUrls.length === 0) return true;
      const recordRequestedSource = requestedSource(record);
      return normalizedRequestedUrls.some((requestedUrl) =>
        urlsReferToSameSource(recordRequestedSource, requestedUrl)
          || urlsReferToSameSource(record.url, requestedUrl),
      );
    })
    // TOPICAL RELEVANCE GATE (keystone). When the request names no explicit source url, relevance can
    // only be judged against the QUESTION TEXT. Without this, days-old cached records from unrelated
    // turns passed the generic quality filters above and were asserted as grounded evidence. This is
    // deliberately CONSERVATIVE: only ZERO-overlap records (INSUFFICIENT) are dropped, so a genuinely
    // on-topic source (DIRECT or RELATED) for a normal question still passes. With requested urls
    // present, assessRelevance returns DIRECT for the url-matched survivors, so this is a no-op there.
    .filter((record) => assessRelevance(record, normalizedRequestedUrls, query, normalizedProvenanceUrls) !== 'INSUFFICIENT')
    .slice(0, safeLimit)
    .map((record) => toSourceMaterial(record, query, normalizedProvenanceUrls));
}

export function collectVerifiedSourceMaterialsForRequest(
  request: DecisionRequest,
  limit = 5,
): DecisionSourceMaterial[] {
  const requestedUrls = requestedSourceUrlsFromRequest(request);
  const provenanceFetchedUrls = acquisitionFetchedSourceUrlsFromRequest(request);
  const allowRoninOwned = requestAllowsRoninOwnedSource(request, requestedUrls);
  const collected = collectVerifiedSourceMaterials(
    request.tenantId,
    Math.max(limit + 10, limit),
    requestedUrls,
    request.query,
    provenanceFetchedUrls,
  )
    .filter((source) => allowRoninOwned || (!isRoninOwnedUrl(source.url) && !isRoninOwnedUrl(source.fetchedUrl)));

  // Native acquisition writes the exact URLs it fetched into this request's structuredInputs.
  // collectVerifiedSourceMaterials filters against those URLs, including the query string for API
  // endpoints, so old turns cannot leak into the current answer.
  return collected
    .slice(0, Math.max(1, Math.min(limit, 20)))
    .map((source) => ({
      ...source,
      relevantPassage: sentenceFromSummary(summarizeSample(source, request.query), request.query),
    }));
}

export function hasVerifiedSourceMaterialForRequest(request: DecisionRequest): boolean {
  return collectVerifiedSourceMaterialsForRequest(request, 1).length > 0;
}

function requestMentionsInternet(request: DecisionRequest): boolean {
  return /\b(?:internet|online|web|current|latest|recent|today|search|source|sources|benchmark|benchmarks|scrape|fetch)\b/i
    .test(request.query ?? '')
    || requestAsksRuntimeMode(request)
    || requestAsksSourceAttribution(request);
}

function requestAsksRuntimeMode(request: DecisionRequest): boolean {
  return /\b(?:what\s+mode|operating\s+mode|runtime\s+mode|runtime|local[_ -]?only|online\s+via)\b/i
    .test(request.query ?? '');
}

function requestAsksSourceAttribution(request: DecisionRequest): boolean {
  return /\b(?:where\s+did\s+you\s+get|what\s+sources|which\s+sources|sources\s+used|source\s+proof|source\s+attribution|external\s+sources|proof)\b/i
    .test(request.query ?? '');
}

function responseClaimsInternet(response: DecisionResponse): boolean {
  return response.internetUsed === true
    || response.inquiryPipeline?.internetUsed === true
    || response.inquiryPipeline?.onlineApproved === true;
}

function sourceLines(sourceMaterials: DecisionSourceMaterial[]): string {
  if (sourceMaterials.length === 0) {
    return 'No external sources used.';
  }

  return sourceMaterials
    .map((source, index) => `- Source ${index + 1}: ${source.title} (${source.publisher}); URL ${source.url}; proof ${source.proofId}`)
    .join('\n');
}

/**
 * Read what a retrieved source actually SAYS.
 *
 * This is the single chokepoint every content-producing call site funnels through, and it was the
 * reason a correctly-grounded answer still told the operator nothing. For "What is the capital of
 * France?" Solomon really did fetch Wikipedia, really did record a SOURCE_EXTRACTED proof, and the
 * words "The capital of France has been Paris since its liberation in 1944" were sitting in the
 * stored sample — but this function looked for five hardcoded top-level keys
 * (retrievedContentSummary/contentSummary/summary/sample/text), found none of them in a MediaWiki
 * body (whose top-level keys are batchcomplete/continue/query), and fell through to a sentence
 * about the proof ID. The evidence was retained, cited, and then thrown away at the last step.
 *
 * Order matters: known content SHAPES are read first, and the proof-metadata sentence survives only
 * as the last resort for a body we genuinely cannot read. That fallback is still correct — it is
 * honest about having nothing to quote — it was just being reached for content we could read fine.
 */
function summarizeSample(source: DecisionSourceMaterial, question?: string): string {
  // Read STRUCTURE from the untouched body, before any sanitising.
  //
  // extractedEvidenceText() sanitises first — it decodes HTML entities and strips `<...>` spans —
  // which is right for prose and destructive for a JSON document: decoding &quot; injects unescaped
  // quotes and tag-stripping eats across delimiters, so a perfectly good API body either failed to
  // parse (falling through and dumping RAW JSON into the answer) or parsed with mangled values
  // (truncating the snippet right before the word the operator asked for). Sanitising is applied
  // per-string inside readStructuredSourceContent instead, where it only ever touches human text.
  const untouched = typeof source.extractedTextSample === 'string' ? source.extractedTextSample.trim() : '';
  if (untouched.startsWith('{') || untouched.startsWith('[')) {
    try {
      const structured = readStructuredSourceContent(JSON.parse(untouched) as Record<string, unknown>, question);
      if (structured) return structured;
    } catch { /* not parseable as-is — fall through to the sanitised path below */ }
  }

  const raw = extractedEvidenceText(source.extractedTextSample);
  if (raw.length > 0) {
    try {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const candidate = parsed.retrievedContentSummary
        || parsed.contentSummary
        || parsed.summary
        || parsed.sample
        || parsed.text;
      if (typeof candidate === 'string' && candidate.trim().length > 0) {
        return sanitizeEvidenceText(candidate).slice(0, 420);
      }
      const structured = readStructuredSourceContent(parsed, question);
      if (structured) return structured;
      const proofId = typeof parsed.proofId === 'string' ? parsed.proofId : source.proofId;
      return `SOURCE_EXTRACTED proof ${proofId} was recorded for ${source.url}; stored local evidence is proof metadata, not a full rendering claim.`;
    } catch {
      // A body that still looks like JSON here is one we could NOT read. Emitting it raw dumped
      // `{"batchcomplete":"","continue":{...}}` straight into the operator's answer as though it
      // were a finding. Machine noise is not evidence — say plainly that we have proof, not prose.
      const looksStructured = raw.startsWith('{') || raw.startsWith('[');
      if (looksStructured) {
        return `SOURCE_EXTRACTED proof ${source.proofId} was recorded for ${source.url}; the response body could not be read as prose, so no claim is quoted from it.`;
      }
      return raw.replace(/\s+/g, ' ').slice(0, 420);
    }
  }
  return `SOURCE_EXTRACTED proof ${source.proofId} was recorded for ${source.url}; HTTP ${source.statusCode}, ${source.contentLength} bytes.`;
}

/**
 * Pull readable findings out of a known structured API body.
 *
 * Deliberately DETERMINISTIC — no model call. The source's own sentences are quoted, so the answer
 * cannot say anything the retrieved page did not say. A model paraphrase here would reintroduce
 * exactly the hallucination risk the evidence surface exists to eliminate, and would add seconds to
 * every grounded answer. Returns null when the shape is unrecognised, so the caller falls through
 * to its honest "we have proof metadata, not content" sentence rather than guessing.
 */
function readStructuredSourceContent(parsed: Record<string, unknown>, question?: string): string | null {
  // MediaWiki action=query&list=search — the current native grounding lane.
  const query = parsed.query as { search?: unknown } | undefined;
  const results = query?.search;
  if (Array.isArray(results) && results.length > 0) {
    // RANK BY THE QUESTION BEFORE TRUNCATING. Taking the search engine's own top 3 discarded the
    // entry that answers the question: for "What is the capital of France?" the article titled
    // "Paris" ("Paris is the capital and largest city of France…") comes back RANK 5 OF 5, so it
    // was thrown away before scoring ever saw it — leaving only an incidental mention inside
    // "List of capitals of France" and, worse, "Capital punishment in France", which is lexically
    // closer to the question than the answer is. Reordering only reprioritises text the source
    // itself returned; nothing is invented and nothing outside the response is introduced.
    const terms = String(question ?? '')
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((t) => t.length > 3 && !STOP_TERMS.has(t));
    const ordered = terms.length === 0
      ? results
      : [...results]
        .map((entry, index) => {
          const item = entry as { title?: unknown; snippet?: unknown };
          const hay = `${String(item?.title ?? '')} ${String(item?.snippet ?? '')}`.toLowerCase();
          // A TITLE match is the strongest signal a page is ABOUT the subject, rather than merely
          // mentioning it — that is what separates "Paris" from "Capital punishment in France".
          const titleHay = String(item?.title ?? '').toLowerCase();
          const score = terms.reduce((n, t) => n + (hay.includes(t) ? 1 : 0) + (titleHay.includes(t) ? 2 : 0), 0);
          return { entry, index, score };
        })
        .sort((a, b) => (b.score - a.score) || (a.index - b.index)) // stable: ties keep source order
        .map((r) => r.entry);

    const findings: string[] = [];
    for (const entry of ordered.slice(0, 3)) {
      const item = entry as { title?: unknown; snippet?: unknown };
      const title = sanitizeEvidenceText(String(item?.title ?? '')).trim();
      // Snippets carry search-match markup and HTML entities; sanitizeEvidenceText strips both.
      const snippet = sanitizeEvidenceText(String(item?.snippet ?? '')).replace(/\s+/g, ' ').trim();
      if (!title && !snippet) continue;
      // Each finding is TERMINATED before joining. Joined with a bare separator these ran together
      // into one unbroken block, and sentence selection downstream then saw a single enormous
      // "sentence" spanning several unrelated results — so it scored the whole block and quoted a
      // fragment from the wrong entry ("Tournai (before 486), current-day / Capital punishment in
      // France..."). Real terminators let the selector see real sentences.
      const text = snippet ? `${title}: ${snippet}` : title;
      findings.push(/[.!?]$/.test(text) ? text : `${text}.`);
    }
    if (findings.length > 0) return findings.join(' ').slice(0, 420);
  }
  return null;
}

function retrievedContentSummaryLines(sourceMaterials: DecisionSourceMaterial[]): string {
  if (sourceMaterials.length === 0) return 'No external source proof was available.';
  return sourceMaterials
    .map((source) => `- ${source.title}: ${summarizeSample(source)}`)
    .join('\n');
}

function sourceLabel(source: DecisionSourceMaterial, index: number): string {
  const publisher = source.publisher && source.publisher !== 'unknown publisher'
    ? source.publisher
    : source.title.replace(/^Governed source:\s*/i, '');
  return `Source ${index + 1} (${publisher})`;
}

function acceptedEvidenceLines(sourceMaterials: DecisionSourceMaterial[]): string {
  return sourceMaterials
    .map((source, index) => `- ${sourceLabel(source, index)}: ${summarizeSample(source)}`)
    .join('\n');
}

function rejectedEvidenceSummary(sourceTriage: SourceTriageReport): string {
  if (sourceTriage.rejectedSources.length === 0) return 'No rejected candidates were recorded.';
  const counts = new Map<string, number>();
  for (const source of sourceTriage.rejectedSources) {
    const reason = source.rejectionReason ?? 'insufficient evidence';
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([reason, count]) => `${count} ${reason}`)
    .join('; ');
}

function uniqueBullets(values: string[], max = 7): string[] {
  const seen = new Set<string>();
  const output: string[] = [];
  for (const value of values) {
    const cleaned = sanitizeEvidenceText(value).replace(/\s+/g, ' ').trim();
    if (!cleaned) continue;
    const key = cleaned.toLowerCase().slice(0, 120);
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(cleaned.length > 220 ? `${cleaned.slice(0, 219).trim()}...` : cleaned);
    if (output.length >= max) break;
  }
  return output;
}

function confidenceBandFromEvidence(sourceMaterials: DecisionSourceMaterial[], sourceTriage: SourceTriageReport): 'High' | 'Medium' | 'Low' {
  if (sourceTriage.evidenceStatus === 'LIMITED_EVIDENCE' || sourceMaterials.length < sourceTriage.minimumAcceptedEvidence) return 'Low';
  if (sourceMaterials.length >= sourceTriage.targetAcceptedEvidence && sourceTriage.rejectedCount <= sourceMaterials.length) return 'High';
  return 'Medium';
}

/**
 * Quote the sentence from a source that actually bears on the QUESTION.
 *
 * This used to take the first sentence of at least 60 characters, unconditionally. For "What is the
 * capital of France?" the retrieved Wikipedia extract reads:
 *
 *   "This is a chronological list of capitals of France . The capital of France has been Paris
 *    since its liberation in 1944. Tournai (before 486), current-day..."
 *
 * The first sentence is the throwaway one; the answer is in the second. So Solomon fetched the
 * right page, stored the right words, and then quoted the one sentence that says nothing.
 *
 * Selection is by term overlap with the question and stays DETERMINISTIC: it only ever chooses
 * among sentences the source actually wrote, never rewrites or paraphrases one. With no query, or
 * when nothing overlaps, it falls back to the original first-sentence behaviour.
 */
function sentenceFromSummary(value: string, query?: string): string {
  const cleaned = sanitizeEvidenceText(value);
  const firstSentence = () => {
    const match = cleaned.match(/^(.{60,260}?[.!?])\s/);
    return (match?.[1] ?? cleaned.slice(0, 240)).trim();
  };

  const terms = String(query ?? '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length > 3 && !STOP_TERMS.has(t));
  if (terms.length === 0) return firstSentence();

  // Split on sentence boundaries, keeping the terminator.
  const sentences = cleaned.split(/(?<=[.!?])\s+/).map((s) => s.trim()).filter((s) => s.length >= 25);
  if (sentences.length <= 1) return firstSentence();

  let best = '';
  let bestScore = 0;
  for (const sentence of sentences) {
    const lower = sentence.toLowerCase();
    // Distinct matched terms, so one repeated word cannot outrank genuine coverage.
    const relevance = terms.reduce((n, t) => (lower.includes(t) ? n + 1 : n), 0);
    if (relevance === 0) continue;
    // INFORMATION GAIN decides ties, and ties are the common case. For "What is the capital of
    // France?" both of these match the query terms equally:
    //   "This is a chronological list of capitals of France."   ← restates the question
    //   "The capital of France has been Paris since 1944."      ← answers it
    // The second carries a proper noun and a year that the question did not; the first carries
    // nothing new. Preferring novel specifics picks the sentence that actually says something.
    const novel = (sentence.match(/\b[A-Z][a-z]{2,}\b|\b\d{3,4}\b/g) ?? [])
      .filter((tok) => !terms.includes(tok.toLowerCase()))
      .length;
    const score = relevance * 10 + Math.min(novel, 8);
    if (score > bestScore) { bestScore = score; best = sentence; }
  }
  if (bestScore === 0 || !best) return firstSentence();
  return best.slice(0, 260).trim();
}

// Question words carry no topical signal — matching on them would rank every sentence equally.
const STOP_TERMS = new Set([
  'what', 'when', 'where', 'which', 'whom', 'whose', 'that', 'this', 'these', 'those',
  'about', 'into', 'from', 'with', 'have', 'has', 'been', 'being', 'does', 'did', 'doing',
  'tell', 'give', 'show', 'explain', 'there', 'their', 'they', 'them', 'then', 'than',
  // ASSISTANT-DIRECTED META + FILLER. A request like "give me a GROUNDED ANSWER about X,
  // ACTUALLY, right now, PLEASE" carries instruction-to-Solomon words that are NOT the
  // topic — but they are long content words, so without stopping them they score as
  // meaningful query terms and let a page ABOUT "grounded answers" (a GTM community, a
  // blog on why AI answers fail) contaminate a real query as DIRECT evidence. Observed
  // live: "...for my business... give me a grounded answer" grounded on pages matching
  // "grounded"/"answer"/"actually". These words are near-zero topical signal, so they
  // join the stop list; genuine topic words (business, phoenix, roster) are untouched.
  // Deliberately EXCLUDES words that are often a real subject (help, need, right, cost,
  // best, business, response/immune-response) — those are handled by the specific-term
  // and min-terms floors, not stopped here.
  'actually', 'really', 'basically', 'literally', 'honestly', 'simply', 'just',
  'please', 'kindly', 'maybe', 'perhaps', 'anyway', 'anyhow', 'alright',
  'grounded', 'answer', 'answers', 'reply', 'question', 'questions', 'summarize', 'summarise',
]);

/**
 * Does this line ASSERT something, or is it a restated question / bare headline?
 *
 * Kept deliberately simple and conservative: dropping a real finding costs one
 * bullet, while keeping a headline puts the operator's own question back in front
 * of them labelled as evidence, which is worse than saying nothing.
 */
function isAssertion(line: string): boolean {
  const text = String(line ?? '').trim();
  if (text.length < 30) return false;
  // A question is not a finding, however relevant it looks.
  if (text.endsWith('?')) return false;
  if (/^(?:how|what|why|when|where|which|who|should|can|do|does|is|are|will)\b/i.test(text)) return false;
  // Title Case With Every Word Capitalised is a headline, not a sentence.
  const words = text.split(/\s+/).filter((w) => /^[A-Za-z]/.test(w));
  if (words.length >= 4 && words.filter((w) => /^[A-Z]/.test(w)).length / words.length > 0.7) return false;
  return true;
}

function buildResearchSummaries(request: DecisionRequest, sourceMaterials: DecisionSourceMaterial[], sourceTriage: SourceTriageReport): {
  executiveSummary: string;
  narratedSummary: string;
  keyDevelopments: string[];
  confidenceBand: 'High' | 'Medium' | 'Low';
  unknowns: string;
  recommendedNextAction: string;
} {
  const question = String(request.query ?? '').trim() || 'the user question';
  const acceptedCount = sourceMaterials.length;
  const rejectedCount = sourceTriage.rejectedSources.length;
  // The question is passed through so each source is quoted on the sentence that bears on it,
  // rather than on whatever sentence happened to come first.
  // A HEADLINE IS NOT A FINDING. Snippets frequently open with the page's own
  // title, and a title is very often the question restated — "How often should I
  // raise my menu prices?" was being presented back to the operator as "a second
  // useful signal", which is the runtime asking them their own question and
  // calling it evidence. A finding has to ASSERT something.
  const keyDevelopments = uniqueBullets(
    sourceMaterials
      .map((source) => sentenceFromSummary(summarizeSample(source, request.query), request.query))
      .filter((line) => isAssertion(line)),
    7,
  );
  const confidenceBand = confidenceBandFromEvidence(sourceMaterials, sourceTriage);
  const limited = sourceTriage.evidenceStatus !== 'SUFFICIENT_EVIDENCE';
  const firstFinding = keyDevelopments[0] ?? 'Solomon retrieved source proof, but the accepted passage was too thin for a broad conclusion.';
  const secondFinding = keyDevelopments[1] ?? firstFinding;
  // Deterministic real-publisher attribution for the answer-first lead. Built from the
  // already-present sourceMaterials[].publisher (see sourceLabel/publisherFromUrl); no new
  // data, no model call, no network. The finding leads; this names where it came from.
  const primaryPublisher = sourceMaterials[0]?.publisher && sourceMaterials[0].publisher !== 'unknown publisher'
    ? sourceMaterials[0].publisher
    : sourceMaterials[0]?.title.replace(/^Governed source:\s*/i, '').trim();
  const others = Math.max(0, acceptedCount - 1);
  const attribution = primaryPublisher
    ? (others > 0 ? `${primaryPublisher} and ${others} other source${others === 1 ? '' : 's'}` : primaryPublisher)
    : `${acceptedCount} governed source${acceptedCount === 1 ? '' : 's'}`;
  const hasFinding = keyDevelopments.length > 0;
  const coverage = `${acceptedCount} source${acceptedCount === 1 ? '' : 's'} met validation criteria; ${rejectedCount} candidate${rejectedCount === 1 ? '' : 's'} were rejected or left unused.`;
  const unknowns = limited
    ? `Only ${acceptedCount} accepted source${acceptedCount === 1 ? '' : 's'} survived validation, below the normal minimum of ${sourceTriage.minimumAcceptedEvidence}.`
    : `Coverage is bounded to the ${acceptedCount} accepted sources and does not claim an exhaustive internet survey.`;
  const recommendedNextAction = limited
    ? 'Ask for deep research or provide a specific source if this needs a stronger recommendation.'
    : 'Inspect the accepted evidence cards first; request deep research only if you need a wider comparison or contradiction check.';

  // ANSWER-FIRST. The finding leads, a real-publisher attribution follows, and at
  // most one limitation clause trails it. Counts, minimums, confidence band, and
  // rejection mix are NOT dropped — they still live in evidenceBoundConclusion's
  // "Source Coverage"/"Evidence Summary"/"Validation Details" sections (fed by the
  // unchanged coverage/unknowns/confidenceBand/keyDevelopments returned below), so
  // the audit detail stays in the evidence box while the summary sentences answer.
  // A source WAS accepted → never claim "couldn't find" (that used to fire whenever every accepted
  // snippet was a headline/question that failed isAssertion, contradicting acceptedSources/grounding
  // in the same answer). If no assertive one-line finding could be pulled, say so honestly and point
  // to the evidence cards; reserve the literal "couldn't find a solid source" for the genuine
  // zero-accepted case (unreachable here — buildResearchSummaries only runs on length > 0 — but kept
  // as a defensive floor so the text can never again contradict acceptedCount).
  const thinButAccepted = !hasFinding && acceptedCount >= 1;
  const executiveSentences = hasFinding
    ? [
        firstFinding,
        `That's drawn from ${attribution}.`,
        ...(limited ? [`It's ${acceptedCount === 1 ? 'a single source' : 'a thin source set'} so far, so treat it as a starting point rather than a settled answer.`] : []),
      ]
    : thinButAccepted
      ? [`I found ${acceptedCount} source${acceptedCount === 1 ? '' : 's'} on this (${attribution}), but couldn't pull a clean one-line finding — the retrieved passages are in the evidence cards.`]
      : [`I couldn't find a solid source on that yet.`];

  const narratedSentences = hasFinding
    ? [
        firstFinding,
        `That's from ${attribution}.`,
        ...(limited ? [`It's ${acceptedCount === 1 ? 'just one source' : 'a thin set'} so far, so I'd treat it as a starting point.`] : []),
      ]
    : thinButAccepted
      ? [`I found ${acceptedCount} source${acceptedCount === 1 ? '' : 's'} on this (${attribution}), but couldn't pull a clean one-line finding — the passages are in the evidence cards.`]
      : [`I couldn't find a solid source on that yet.`];

  return {
    executiveSummary: executiveSentences.join(' '),
    narratedSummary: narratedSentences.join(' '),
    keyDevelopments,
    confidenceBand,
    unknowns,
    recommendedNextAction,
  };
}

function evidenceBoundConclusion(request: DecisionRequest, sourceMaterials: DecisionSourceMaterial[], sourceTriage: SourceTriageReport): string {
  const summaries = buildResearchSummaries(request, sourceMaterials, sourceTriage);
  const statusPrefix = sourceTriage.evidenceStatus === 'LIMITED_EVIDENCE' ? 'LIMITED EVIDENCE\n\n' : '';
  return [
    `${statusPrefix}Executive Summary`,
    summaries.executiveSummary,
    '',
    'Narrated Summary',
    summaries.narratedSummary,
    '',
    'Key Developments',
    ...(summaries.keyDevelopments.length > 0 ? summaries.keyDevelopments.map((item) => `- ${item}`) : ['- No accepted source passage was strong enough to summarize beyond the evidence metadata.']),
    '',
    'Source Coverage',
    `${summaries.confidenceBand}. Unknowns: ${summaries.unknowns}`,
    '',
    'Evidence Summary',
    `${sourceTriage.acceptedCount} accepted; ${sourceTriage.rejectedCount} rejected or unused. Rejection mix: ${rejectedEvidenceSummary(sourceTriage)}.`,
    '',
    'Recommended Next Action',
    summaries.recommendedNextAction,
    '',
    'Validation Details',
    'Collapsed by default in the evidence workspace. Open source cards or audit details for proof IDs, URLs, raw extracts, and rejection metadata.',
  ].join('\n');
}

function responseAnswer(response: DecisionResponse): string {
  return String(
    response.answer
    || response.executiveSummary
    || response.decision
    || 'Solomon completed the requested evaluation using governed source proof.',
  ).trim();
}

function requestAsksReleaseDecision(request: DecisionRequest): boolean {
  return /\bshould\s+i\s+release\s+solomon\b/i.test(request.query ?? '')
    || /\b(?:release|ship|launch)\b[\s\S]{0,80}\bsolomon\b/i.test(request.query ?? '')
    || /\bsolomon\b[\s\S]{0,80}\b(?:release|ship|launch)\b/i.test(request.query ?? '');
}

function releaseDecisionClause(baseAnswer: string): string {
  return [
    'Controlled Windows customer-test recommendation: Conditional go for a controlled Windows customer-test only.',
    'This is not approval for public SaaS, signed final release, autonomous execution, Titan, video generation, CAD/rendering, or manufacturing readiness.',
    baseAnswer,
  ].join('\n\n');
}

export function attachSourceMaterialsToEvaluation(
  request: DecisionRequest,
  response: DecisionResponse,
  tenantId: string,
): DecisionResponse {
  const asksRuntimeMode = requestAsksRuntimeMode(request);
  const asksSourceAttribution = requestAsksSourceAttribution(request);
  // ASK WHETHER RETRIEVAL HAPPENED, not whether it was predicted.
  //
  // These three conditions are all forecasts made BEFORE retrieval: does the
  // response claim internet, did the caller pass a flag, did the user say
  // "search the web". None of them asks the one thing that is already known by
  // this point — whether the governed inquiry pipeline actually went and got
  // sources.
  //
  // Measured: the SAFE_LOCAL boundary lane retrieved 5 accepted, on-topic sources
  // and set sourcePath GOVERNED_ONLINE, and this function still returned
  // internetUsed:false with sourceMaterials:[] — so evidenceBoundConclusion never
  // ran and the answer stayed "Yes. This looks safe enough to do now with the
  // information provided." Evidence was fetched, accepted, and then discarded at
  // the last step because nobody asked whether it existed.
  //
  // Same failure family as the two keyword lists upstream: a stage re-deriving by
  // heuristic a fact an earlier stage had already established.
  const pipelineRetrieved = request.inquiryPipelineState?.sourcePath === 'GOVERNED_ONLINE'
    || request.inquiryPipelineState?.onlineApproved === true;
  const wantsSourceAttribution = pipelineRetrieved
    || responseClaimsInternet(response)
    || request.structuredInputs?.requireExternalRetrieval === true
    // 'optional'/'required' turns attempted governed retrieval, so attribution
    // must run to attach every accepted source (not just one) to the evidence.
    || request.structuredInputs?.retrievalPolicy === 'required'
    || request.structuredInputs?.retrievalPolicy === 'optional'
    || requestMentionsInternet(request);

  if (!wantsSourceAttribution) {
    const researchConfig = resolveGovernedResearchMode(request);
    const sourceTriage = buildSourceTriage([], [], [], request, researchConfig);
    return {
      ...response,
      internetUsed: false,
      sourceMaterials: [],
      sourcesUsed: [],
      sourcesUsedCount: 0,
      sourceTriage,
      acceptedSources: sourceTriage.acceptedSources,
      rejectedSources: sourceTriage.rejectedSources,
      internetDisclosure: 'No external sources used.',
      inquiryPipeline: response.inquiryPipeline
        ? { ...response.inquiryPipeline, internetUsed: false }
        : response.inquiryPipeline,
    };
  }

  const requestedUrls = requestedSourceUrlsFromRequest(request);
  const researchConfig = resolveGovernedResearchMode(request);
  const candidateRecords = listInternetSourceRecords(tenantId, researchConfig.candidateDiscoveryLimit);
  const sourceMaterials = collectVerifiedSourceMaterialsForRequest(request, researchConfig.targetAcceptedEvidence);
  const sourceTriage = buildSourceTriage(sourceMaterials, candidateRecords, requestedUrls, request, researchConfig);
  const lines = sourceLines(sourceMaterials);
  if (sourceMaterials.length === 0) {
    // ROOT FIX (Wave 2): only OVERWRITE the answer with a "limited evidence" notice when the
    // answer actually DEPENDED on internet retrieval. A self-standing deterministic /
    // local-library / reasoned answer must NOT be clobbered just because retrievalPolicy
    // defaulted to 'optional' and no internet source happened to be accepted — that used to
    // destroy correct local answers (a 1.0-confidence clock reading became "could not validate
    // internet sources" at 0.2). When the answer stood on its own, preserve it and attach honest
    // empty-source evidence so the board still shows 0 accepted sources.
    // NOTE: 'pipelineRetrieved' (online was APPROVED/attempted) is intentionally NOT a dependence
    // signal. In STANDARD mode retrievalPolicy defaults to 'optional', so online is approved every
    // turn — treating that as dependence clobbered a deterministic/local answer (a clock reading)
    // the moment online was merely AVAILABLE. Depend on what the ANSWER needs, not what was tried.
    const answerDependedOnInternet = responseClaimsInternet(response)
      || request.structuredInputs?.requireExternalRetrieval === true
      || request.structuredInputs?.retrievalPolicy === 'required'
      || requestMentionsInternet(request)
      || requestedUrls.length > 0
      || asksRuntimeMode
      || asksSourceAttribution;
    if (!answerDependedOnInternet) {
      return {
        ...response,
        internetUsed: false,
        sourceMaterials: [],
        sourcesUsed: [],
        sourcesUsedCount: 0,
        sourceTriage,
        acceptedSources: sourceTriage.acceptedSources,
        rejectedSources: sourceTriage.rejectedSources,
        internetDisclosure: 'No external sources used.',
        inquiryPipeline: response.inquiryPipeline
          ? { ...response.inquiryPipeline, internetUsed: false }
          : response.inquiryPipeline,
      };
    }
    const answer = asksRuntimeMode
      ? 'Runtime mode: LOCAL_ONLY. No external sources used. I have not attached a governed source proof to this answer.'
      : asksSourceAttribution
        ? `Sources used:\n${lines}`
        : requestedUrls.length > 0
          ? `INTERNET_UNAVAILABLE: No external sources used for the requested source ${requestedUrls.join(', ')}. Solomon did not reuse older source proofs.`
        : `LIMITED EVIDENCE\n\nExecutive Summary\nSolomon could not validate the minimum ${sourceTriage.minimumAcceptedEvidence} accepted internet sources required for a normal source-backed answer. No accepted evidence survived validation, so I am not making an internet-backed factual claim.\n\nNarrated Summary\nI looked for usable evidence, but none of the retrieved candidates met Solomon's validation criteria. The honest answer is that this needs another source, a narrower query, or deep research before relying on it.\n\nEvidence Summary\n0 accepted; ${sourceTriage.rejectedCount} rejected or unused. Rejection mix: ${rejectedEvidenceSummary(sourceTriage)}.\n\nRecommended Next Action\nAsk for deep research, provide a specific public URL, or retry when retrieval is available.`;

    return {
      ...response,
      answer,
      executiveSummary: /^LIMITED EVIDENCE\b/.test(answer) ? 'Solomon could not validate enough accepted internet sources for a normal source-backed answer.' : response.executiveSummary,
      plainSummary: /^LIMITED EVIDENCE\b/.test(answer) ? 'Limited evidence. Solomon did not make an internet-backed factual claim.' : response.plainSummary,
      narratedSummary: /^LIMITED EVIDENCE\b/.test(answer)
        ? answer.split('Narrated Summary\n')[1]?.split('\n\n')[0] ?? (response as DecisionResponse & { narratedSummary?: string }).narratedSummary
        : (response as DecisionResponse & { narratedSummary?: string }).narratedSummary,
      internetUsed: false,
      sourceMaterials: [],
      sourcesUsed: [],
      sourcesUsedCount: 0,
      sourceTriage,
      acceptedSources: sourceTriage.acceptedSources,
      rejectedSources: sourceTriage.rejectedSources,
      internetDisclosure: sourceTriage.rejectedCount > 0
        ? `${sourceTriage.summaryPlain} No external sources used.`
        : 'No external sources used.',
      inquiryPipeline: response.inquiryPipeline
        ? { ...response.inquiryPipeline, internetUsed: false }
        : response.inquiryPipeline,
    };
  }

  const baseAnswer = responseAnswer(response);
  const governedBaseAnswer = requestAsksReleaseDecision(request)
    ? releaseDecisionClause(baseAnswer)
    : baseAnswer;
  const researchSummaries = buildResearchSummaries(request, sourceMaterials, sourceTriage);
  const retrievedSummary = retrievedContentSummaryLines(sourceMaterials);
  const answer = asksRuntimeMode
    ? `Runtime mode: ONLINE VIA RONIN GATEWAY. Governed source proof is active for this tenant.\n\nSources used:\n${lines}`
    : asksSourceAttribution
      ? `Sources used:\n${lines}`
      : !requestAsksReleaseDecision(request)
        ? evidenceBoundConclusion(request, sourceMaterials, sourceTriage)
        : `${evidenceBoundConclusion(request, sourceMaterials, sourceTriage)}\n\nRelease Boundary\n${governedBaseAnswer}\n\nRetrieved Content Summary\n${retrievedSummary}`;

  return {
    ...response,
    answer,
    executiveSummary: !asksRuntimeMode && !asksSourceAttribution
      ? researchSummaries.executiveSummary
      : response.executiveSummary,
    plainSummary: !asksRuntimeMode && !asksSourceAttribution
      ? researchSummaries.executiveSummary
      : response.plainSummary,
    narratedSummary: !asksRuntimeMode && !asksSourceAttribution
      ? researchSummaries.narratedSummary
      : (response as DecisionResponse & { narratedSummary?: string }).narratedSummary,
    keyPoints: !asksRuntimeMode && !asksSourceAttribution
      ? researchSummaries.keyDevelopments
      : response.keyPoints,
    uncertaintyStatement: !asksRuntimeMode && !asksSourceAttribution
      ? researchSummaries.unknowns
      : response.uncertaintyStatement,
    internetUsed: true,
    sourceMaterials,
    sourcesUsed: sourceMaterials,
    sourcesUsedCount: sourceMaterials.length,
    sourceTriage,
    acceptedSources: sourceTriage.acceptedSources,
    rejectedSources: sourceTriage.rejectedSources,
    sourceValidationPrompt: sourceTriage.customerPrompt,
    internetDisclosure: `Used ${sourceMaterials.length} governed external source(s). ${sourceTriage.summaryPlain}`,
    inquiryPipeline: response.inquiryPipeline
      ? {
          ...response.inquiryPipeline,
          internetUsed: true,
          sourcePath: 'GOVERNED_ONLINE',
        }
      : response.inquiryPipeline,
  };
}
