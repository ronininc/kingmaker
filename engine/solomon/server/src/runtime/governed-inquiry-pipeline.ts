import type {
  DecisionRequest,
  DecisionResponse,
  InquiryPipelineStage,
  InquiryPipelineStageRecord,
  InquiryPipelineState,
  InquirySourcePath,
} from '../../../contracts/types.js';
import type { RequestRouteClassification } from '../intelligence/request-path-classifier.js';
import type { SharedContextBlock } from '../intelligence/shared-context.js';
import { buildSharedContext } from '../intelligence/shared-context.js';
import { detectUploadAnalysisIntent, detectSelfReferentialRuntimeQuery } from '../intelligence/request-path-classifier.js';
import { searchLocalSearxng } from '../intelligence/grounded-answer.js';
import { resolvePerplexityRoutingMode } from '../providers/perplexity/execute.js';
import {
  applyEvidencePriorityMetadata,
  resolveEvidencePriority,
  sourcePathForEvidence,
} from './evidence-priority.js';
import { getNetworkPolicyMode } from './network-policy.js';
import { getRuntimePreferences } from './runtime-preferences.js';
import { performGovernedInternetAcquisition } from './internet-governance.js';
import { fetchPublicPage } from './native-web-fetch.js';
import { detectOperatorStake } from '../intelligence/operator-stake.js';
import { resolveLocalSearchService } from './local-service-fetch.js';
import { retrieveViaLocalBoundary } from './safe-local-retrieval.js';
import {
  hasVerifiedSourceMaterialForRequest,
  requestedSourceUrlsFromRequest,
  resolveGovernedResearchMode,
} from './source-attribution.js';

const STAGE_ORDER: InquiryPipelineStage[] = [
  'INQUIRY_INTAKE',
  'GOVERNANCE_PASS',
  'UPLOADED_CONTEXT_VALIDATED',
  'INTERNET_REQUEST_APPROVED',
  'INTERNET_RESULT_GOVERNED',
  'ANSWER_RETURNED',
];

export interface PreparedInquiryPipeline {
  request: DecisionRequest;
  classification: RequestRouteClassification;
  uploadedContext: SharedContextBlock;
  pipeline: InquiryPipelineState;
}

interface NativeInternetTarget {
  url: string;
  reason: string;
  /** Other query-relevant SearXNG hits beyond the primary target, passed to acquisition as
   * discovery seeds so ranking can prefer a publisher that ANSWERS the question over a tangential
   * citation of the top article. Empty for the non-SearXNG lanes. */
  seedUrls?: string[];
}

function failClosed(message: string): never {
  throw new Error(`FAIL_CLOSED: Governed inquiry pipeline ${message}`);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function cloneStructuredInputs(request: DecisionRequest): Record<string, unknown> {
  return isObject(request.structuredInputs) ? { ...request.structuredInputs } : {};
}

function requestedSourceFromRecord(record: { url: string; purpose?: string }): string {
  const match = String(record.purpose ?? '').match(/requested source:\s*(\S+)/i);
  return match?.[1]?.trim() || record.url;
}

function stageIndex(stage: InquiryPipelineStage): number {
  return STAGE_ORDER.indexOf(stage);
}

export function createInquiryPipelineState(sourcePath: InquirySourcePath = 'LOCAL_ONLY'): InquiryPipelineState {
  return {
    sourcePath,
    stages: [],
    internetMode: getRuntimePreferences().internetMode,
    onlineRequested: false,
    onlineApproved: false,
    internetUsed: false,
    uploadContextValidated: false,
    uploadContextUsed: false,
  };
}

export function recordInquiryPipelineStage(
  pipeline: InquiryPipelineState,
  stage: InquiryPipelineStage,
  detail: string,
): InquiryPipelineState {
  if (stageIndex(stage) === -1) {
    failClosed(`encountered an unknown stage "${stage}".`);
  }

  const previousStage = pipeline.stages[pipeline.stages.length - 1]?.stage;
  const allowedPreviousStages: Record<InquiryPipelineStage, Array<InquiryPipelineStage | undefined>> = {
    INQUIRY_INTAKE: [undefined],
    GOVERNANCE_PASS: ['INQUIRY_INTAKE'],
    UPLOADED_CONTEXT_VALIDATED: ['GOVERNANCE_PASS'],
    INTERNET_REQUEST_APPROVED: ['UPLOADED_CONTEXT_VALIDATED'],
    INTERNET_RESULT_GOVERNED: ['INTERNET_REQUEST_APPROVED'],
    ANSWER_RETURNED: ['UPLOADED_CONTEXT_VALIDATED', 'INTERNET_REQUEST_APPROVED', 'INTERNET_RESULT_GOVERNED'],
  };

  if (!allowedPreviousStages[stage].includes(previousStage)) {
    failClosed(
      `executed stage "${stage}" out of order. Previous stage was "${previousStage ?? 'start'}".`,
    );
  }

  const stageRecord: InquiryPipelineStageRecord = {
    stage,
    order: pipeline.stages.length + 1,
    timestamp: new Date().toISOString(),
    detail,
  };

  return {
    ...pipeline,
    stages: [...pipeline.stages, stageRecord],
  };
}

function validateUploadedContextBlock(block: SharedContextBlock): SharedContextBlock {
  if (!block || typeof block !== 'object') {
    failClosed('could not validate uploaded context because the context block was missing.');
  }
  if (!Array.isArray(block.files)) {
    failClosed('could not validate uploaded context because the file manifest was malformed.');
  }
  if (typeof block.hasContent !== 'boolean' || typeof block.contextText !== 'string') {
    failClosed('could not validate uploaded context because required context fields were malformed.');
  }
  if (block.hasContent && block.contextText.trim().length === 0) {
    failClosed('reported extracted upload context but provided no validated content.');
  }
  if (!block.hasContent && block.contextText.trim().length > 0) {
    failClosed('reported no upload content while still carrying injected upload text.');
  }

  for (const file of block.files) {
    if (!file || typeof file !== 'object') {
      failClosed('contains a malformed file manifest entry.');
    }
    if (typeof file.id !== 'string' || file.id.trim().length === 0) {
      failClosed('contains an upload file without a stable id.');
    }
    if (typeof file.filename !== 'string' || file.filename.trim().length === 0) {
      failClosed('contains an upload file without a filename.');
    }
    if (typeof file.summary !== 'string') {
      failClosed(`contains an upload file "${file.filename}" without a summary.`);
    }
    if (!['EXTRACTED', 'PARTIALLY_EXTRACTED', 'CATALOGED_ONLY'].includes(file.status)) {
      failClosed(`contains upload file "${file.filename}" with unsupported status "${String(file.status)}".`);
    }
  }

  return block;
}

function explicitOnlineRequest(request: DecisionRequest): boolean {
  const structuredInputs = request.structuredInputs;
  return Boolean(
    structuredInputs?.requireExternalRetrieval === true
      || structuredInputs?.retrievalPolicy === 'required'
      || structuredInputs?.retrievalProvider === 'perplexity'
      || structuredInputs?.providerPreference === 'perplexity'
      || request.tags?.includes('perplexity'),
  );
}

// retrievalPolicy: 'optional' — which the Decision Console sends on EVERY turn —
// means "attempt governed retrieval so the answer can be grounded in multiple
// real sources, but degrade to an honest ungrounded answer if nothing is found".
// It therefore ENABLES the retrieval attempt (approval gate) but, unlike
// explicitOnlineRequest, must NEVER cause the finalize step to fail the turn when
// no evidence was reached (see the explicitRequiredInternet branch below). This
// is why 'one source' appeared: 'optional' never triggered an attempt at all, so
// the board fell back to the single "model reasoning" source.
function retrievalAttemptRequested(request: DecisionRequest): boolean {
  return explicitOnlineRequest(request) || request.structuredInputs?.retrievalPolicy === 'optional';
}

function nativeSearchQuery(query: string): string {
  const raw = query.replace(/[?!.,;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  const compressed = raw
    .replace(/\b(?:what|who|where|when|why|how|is|are|was|were|be|being|been|do|does|did|doing|happened|happening|the|a|an|in|on|about|tell|me)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return (compressed.length >= 8 ? compressed : raw).slice(0, 180);
}

function nativeSearchUrl(query: string): string {
  // MediaWiki's open search API — chosen by MEASUREMENT, not preference. A governed acquisition is
  // a single keyless server-side fetch with no cookie jar and no JavaScript, and almost no consumer
  // search engine will serve that:
  //
  //   bing.com/news/search      → 302 to a Microsoft consent page. Every "grounded" answer was
  //                               really grounded on go.microsoft.com — a real fetch, a real audit
  //                               hash, and completely worthless as evidence. This was the bug.
  //   html.duckduckgo.com       → 202 bot-challenge page, no results
  //   lite.duckduckgo.com       → 202 bot-challenge page, no results
  //   api.duckduckgo.com        → 202 bot-challenge page, no results
  //   en.wikipedia.org/w/api.php → 200 with real, parseable search results
  //
  // So this is a DISCOVERY lane that actually works without a key. Wikipedia is never accepted as
  // factual authority: the acquisition runtime opens result pages only to extract their external
  // citations, then validates the cited publisher pages. If those citations cannot substantiate
  // the claim, the inquiry fails closed instead of grounding on Wikipedia prose.
  const params = new URLSearchParams({
    action: 'query',
    list: 'search',
    srsearch: nativeSearchQuery(query),
    srlimit: '5',
    format: 'json',
    origin: '*',
  });
  return `https://en.wikipedia.org/w/api.php?${params.toString()}`;
}

// KEY-LESS current-events discovery via Google News RSS. Wikipedia's srsearch (below) is
// encyclopedic and cannot answer "what happened this week"; SearXNG needs Docker. Google News
// RSS is a cookie-less server-side GET that works with neither, and — exactly like SearXNG or
// a Wikipedia search page — is used ONLY as a link index. Its own page is never accepted as a
// factual source (news.google.com is registered as a discovery host, so the acquisition runtime
// rejects the RSS page and grounds only on the real dated publisher pages it points to).
function googleNewsDiscoveryUrl(query: string): string {
  const params = new URLSearchParams({
    q: String(query ?? '').trim().slice(0, 256),
    hl: 'en-US',
    gl: 'US',
    ceid: 'US:en',
  });
  return `https://news.google.com/rss/search?${params.toString()}`;
}

/** Decode the handful of XML/HTML entities that appear inside RSS URLs. */
function decodeRssEntities(value: string): string {
  return String(value)
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>');
}

/** A real publisher URL, or null when the candidate is Google itself (a link index,
 * never a factual authority) or otherwise not an external http(s) target. */
function normalizeGoogleNewsPublisherUrl(raw: string): string | null {
  try {
    const url = new URL(decodeRssEntities(String(raw).trim()));
    if (!['http:', 'https:'].includes(url.protocol)) return null;
    const host = url.hostname.replace(/^www\./i, '').toLowerCase();
    // Google News is the INDEX, never the source. Drop Google-owned hosts so only the
    // cited publishers survive as candidates (the acquisition path double-checks this
    // via isDiscoveryOrAggregatorHost, so this is defence in depth, not the only guard).
    if (
      host === 'google.com'
      || host.endsWith('.google.com')
      || host === 'googleusercontent.com'
      || host.endsWith('.googleusercontent.com')
    ) return null;
    url.hash = '';
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * Parse a Google News RSS document into candidate publisher URLs. Each <item> carries a
 * Google-wrapped <link> plus a <source url="…"> pointing at the real publisher; we prefer a
 * direct (non-Google) <link> and fall back to the <source> publisher when the link is wrapped.
 * The returned URLs are handed to performGovernedInternetAcquisition as discovery seeds — it
 * fetches and validates each real page, exactly as it does for SearXNG hits.
 */
function parseGoogleNewsPublisherUrls(xml: string, limit = 8): string[] {
  if (!xml || xml.trim().length === 0) return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  const itemPattern = /<item\b[\s\S]*?<\/item>/gi;
  let item: RegExpExecArray | null;
  while ((item = itemPattern.exec(xml)) && urls.length < limit) {
    const block = item[0];
    const candidates: string[] = [];
    const linkText = /<link\b[^>]*>\s*([\s\S]*?)\s*<\/link>/i.exec(block)?.[1];
    if (linkText) candidates.push(linkText);
    const sourceUrl = /<source\b[^>]*\burl\s*=\s*["']([^"']+)["']/i.exec(block)?.[1];
    if (sourceUrl) candidates.push(sourceUrl);
    for (const candidate of candidates) {
      const normalized = normalizeGoogleNewsPublisherUrl(candidate);
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        urls.push(normalized);
        break; // one best publisher URL per news item
      }
    }
  }
  return urls;
}

async function selectNativeInternetTarget(request: DecisionRequest): Promise<NativeInternetTarget> {
  const requested = requestedSourceUrlsFromRequest(request);
  if (requested[0]) {
    return { url: requested[0], reason: 'explicit requested source URL' };
  }

  const query = request.query.toLowerCase();
  if (/\bshould\s+i\s+release\s+solomon\b|\bsolomon\b[\s\S]{0,80}\b(?:release|ship|launch)\b/i.test(request.query)) {
    return { url: 'https://www.ronininc.org/', reason: 'Solomon release question source' };
  }
  // RFC/HTTP-standard questions ONLY — a specific, unambiguous documentation topic. Tightened from
  // the old /http|rfc|protocol/ which collapsed ANY query containing "protocol" (diplomatic protocol,
  // a protocol droid) onto the HTTP RFC. A bare "protocol"/"http" no longer matches.
  if (/\brfc\s?\d{3,5}\b|\bhttp(?:\/\d|\s+(?:semantics|status\s*code|header|method|protocol))\b|\b(?:web|internet)\s+standard\b/i.test(query)) {
    return { url: 'https://www.rfc-editor.org/rfc/rfc9110.txt', reason: 'stable public documentation source' };
  }

  // DISCOVERY via the operator's local SearXNG when it is up: it returns query-RELEVANT result URLs
  // (proven: "tallest mountain in Japan" -> Mount Fuji / WorldAtlas / "List of mountains of Japan by
  // height"), far better than the keyless Wikipedia srsearch fallback below (which returned irrelevant
  // sources for general subjects). Fetch the top result as a FULL page in STANDARD mode so the
  // acquisition can extract + validate its external citations exactly as before — SearXNG stays a
  // DISCOVERY source only, never accepted as factual authority. Falls through cleanly if SearXNG is
  // down/absent/empty.
  try {
    const local = await searchLocalSearxng(request.query);
    const hitUrls = (local.hits || [])
      .map((hit) => String(hit?.url || '').trim())
      .filter((url) => /^https?:\/\//i.test(url));
    const top = hitUrls[0];
    if (top) {
      // Carry the next several hits as discovery seeds. When the top hit is a Wikipedia article
      // (its prose is never accepted, so acquisition would otherwise fall back to its tangential
      // citations), these give ranking the real publishers search already found.
      const seedUrls = [...new Set(hitUrls.slice(1))].slice(0, 6);
      return {
        url: top,
        reason: `local SearXNG top result for the question (${(local.hits || [])[0]?.provider ?? 'searxng'})`,
        seedUrls,
      };
    }
  } catch { /* SearXNG unavailable — use the keyless discovery lane below */ }

  // KEY-LESS current-events discovery via Google News RSS, AHEAD of the encyclopedic
  // Wikipedia srsearch fallback. Wikipedia cannot answer "what are the latest AI
  // infrastructure developments this week?"; Google News RSS can, and needs no key and
  // no Docker/SearXNG. Its RSS page is a link INDEX only — the primary target is the RSS
  // URL (a registered discovery host, so its own prose is rejected as authority) and the
  // parsed publisher URLs ride as discovery seeds that the acquisition runtime fetches +
  // validates as the real dated sources. Falls through cleanly if unreachable/empty.
  try {
    const rssUrl = googleNewsDiscoveryUrl(request.query);
    const rss = await fetchPublicPage(rssUrl, {
      reason: 'Google News RSS keyless current-events discovery',
      policy: { timeoutMs: 6000 },
    });
    if (rss.ok) {
      const publisherUrls = parseGoogleNewsPublisherUrls(rss.body);
      if (publisherUrls.length > 0) {
        return {
          url: rssUrl,
          reason: 'Google News RSS keyless current-events discovery index (real publishers validated downstream)',
          seedUrls: publisherUrls.slice(0, 6),
        };
      }
    }
  } catch { /* Google News discovery unavailable — use the keyless Wikipedia srsearch fallback below */ }

  return { url: nativeSearchUrl(request.query), reason: 'native public web search page for the user question' };
}

function shouldApproveInternet(
  request: DecisionRequest,
  classification: RequestRouteClassification,
  uploadedContext: SharedContextBlock,
): { approved: boolean; detail: string } {
  const query = request.query.toLowerCase();

  // A self-referential runtime/meta question ("what do you need us to change so
  // you boot reliably, stop the readiness loop, and coordinate your engines?") is
  // answered from Solomon's own introspection, never the internet — the web knows
  // nothing about this operator's Solomon instance, and reaching out returns
  // garbage. Kept LOCAL in EVERY network mode, ahead of the mode/stake gates and
  // the console's default 'optional' retrieval signal, using the SAME detector
  // the classifier uses so routing and gating agree.
  if (detectSelfReferentialRuntimeQuery(request.query ?? '')) {
    return {
      approved: false,
      detail:
        "Self-referential runtime questions about Solomon's own boot, readiness, or engine coordination are answered from local introspection and are not permitted to trigger governed internet retrieval.",
    };
  }

  // Approval eligibility includes 'optional' so the console's default turns
  // actually reach out for sources; the required/fail-closed signal at finalize
  // stays explicitOnlineRequest (retrievalAttemptRequested is a superset).
  const explicitRequest = retrievalAttemptRequested(request);
  const keywordResearchSignal = /\b(latest|current|recent|today|yesterday|happened|outlook|forecast|likelihood|chance|probability|market|inflation|rates|regulation|pricing)\b/.test(query);

  // A CONSEQUENTIAL BUSINESS DECISION IS ITSELF A RESEARCH SIGNAL.
  //
  // The keyword list above is about the WORLD moving — "latest", "forecast",
  // "rates". It never fires for "should I raise prices on my lunch menu?", so a
  // question where the operator's money is at stake was answered entirely from
  // the model, with no benchmark, no comparable and no source. Measured before
  // this change: sourcesUsed [], internetUsed undefined, and the engine's own
  // evidence ceiling correctly capping a claimed 0.763 down to 0.35 with
  // sufficiency "ungrounded" — the runtime knew it was guessing and approved
  // the decision anyway.
  //
  // Operator stake is the right trigger precisely because it is the case where
  // being wrong costs the operator money. It is also narrow: detectOperatorStake
  // returns CLEAR only for a pending first-person choice or possession of a
  // business thing, so "what should we eat for dinner tonight?" does not qualify
  // — and the casual-advisory refusal above still runs first regardless.
  const stake = detectOperatorStake(request.query ?? '');
  const strongResearchSignal = keywordResearchSignal || stake.dominatesCasual;
  const requestedSourceUrls = requestedSourceUrlsFromRequest(request);
  const verifiedSourceProofAvailable = requestedSourceUrls.length > 0 && hasVerifiedSourceMaterialForRequest(request);

  const mode = getNetworkPolicyMode();
  if (mode !== 'STANDARD') {
    if ((explicitRequest || strongResearchSignal) && verifiedSourceProofAvailable) {
      return {
        approved: true,
        detail: `Governance approved use of an existing tenant-scoped source proof in ${mode}; no new outbound retrieval is permitted by this step.`,
      };
    }

    // ── THE LOCAL SEARCH BOUNDARY ────────────────────────────────────────────
    //
    // SAFE_LOCAL forbids Solomon opening outbound connections. It does NOT have
    // to mean answering business decisions from memory, because a self-hosted
    // SearXNG on 127.0.0.1 is a boundary rather than a hole:
    //
    //   Solomon  ->  127.0.0.1 (a LITERAL in local-service-fetch.ts, never a
    //                hostname, so nothing derived from a query can redirect it)
    //   SearXNG  ->  the internet
    //
    // Only SearXNG opens an outbound socket, and it sends a search term rather
    // than anything of the operator's. That is the same inbound-only shape the
    // egress model already requires: pull information in, never push customer
    // data out. Direct outbound from Solomon stays blocked in SAFE_LOCAL exactly
    // as before — this widens nothing.
    //
    // The evidence is honestly WEAKER than STANDARD gives. SearXNG returns
    // titles, URLs and snippets; fetching the pages themselves would be direct
    // egress and is not permitted here. So an answer grounded this way is
    // snippet-level, and the detail says so rather than implying full-text
    // support the runtime did not obtain.
    if (mode === 'SAFE_LOCAL' && (explicitRequest || strongResearchSignal)) {
      const localSearch = resolveLocalSearchService();
      if (localSearch.ok) {
        return {
          approved: true,
          detail: `Governance approved retrieval through the local search boundary on 127.0.0.1:${localSearch.config.port} in SAFE_LOCAL. Solomon opens no outbound connection; the local service performs the lookup and returns search results only, so the evidence is snippet-level rather than full-page.`,
        };
      }
      // Named precisely, because "no evidence" and "no search service running"
      // are different problems with different fixes.
      return {
        approved: false,
        detail: `Network policy is SAFE_LOCAL and no local search service is available (${localSearch.reason}), so this inquiry stayed local. Start SearXNG and set SOLOMON_SEARXNG_PORT to ground decisions without opening outbound access.`,
      };
    }
    return {
      approved: false,
      detail: `Network policy is ${mode}, so governed internet retrieval is not permitted.`,
    };
  }

  if (classification.path === 'CASUAL_ADVISORY') {
    return {
      approved: false,
      detail: 'Casual advisory prompts are not permitted to trigger governed internet retrieval.',
    };
  }

  if (classification.path === 'UPLOADED_CONTEXT_ANALYSIS' && uploadedContext.files.length > 0) {
    return {
      approved: false,
      detail: 'Upload-analysis prompts must stay bound to validated local evidence and cannot jump to internet retrieval.',
    };
  }

  if (!explicitRequest && !strongResearchSignal) {
    return {
      approved: false,
      detail: 'Governance kept this inquiry local because it did not establish a strong enough external-research signal.',
    };
  }

  return {
    approved: true,
    detail: verifiedSourceProofAvailable
      ? `Governance approved tenant-scoped source proof use for ${classification.path}.`
      : stake.dominatesCasual && !keywordResearchSignal
        // Named distinctly so the audit shows WHY retrieval ran — a decision
        // grounded because the operator had money at stake is a different fact
        // from one grounded because they said "latest".
        ? `Governance approved internet retrieval for ${classification.path}: ${stake.reason}`
        : `Governance approved internet retrieval for ${classification.path}.`,
  };
}

// The reach-out (discovery + acquisition) is PASSED researchMode.globalTimeoutMs as an
// ADVISORY budget, but measured ~42s against an 8-18s budget on a news query (2026-09-03):
// the SearXNG discovery + multi-candidate fetch chain does not hard-stop at that number, so
// every interactive/voice turn blew its budget AND grounded nothing anyway. These helpers
// HARD-ENFORCE it — the reach-out is raced against an outer deadline, and on overrun the
// turn falls into the SAME honest "no accepted evidence" path it takes on a genuine miss,
// within budget, while the abandoned reach-out finishes in the background (its records still
// land). Kill-switch/tune via SOLOMON_REACHOUT_HARD_BUDGET_MS (<= 0 restores advisory-only).
type GovernedAcquisitionResult = Awaited<ReturnType<typeof performGovernedInternetAcquisition>>;
function reachOutHardBudgetMs(advisoryGlobalTimeoutMs: number): number {
  const pin = Number(process.env.SOLOMON_REACHOUT_HARD_BUDGET_MS);
  if (Number.isFinite(pin)) return Math.floor(pin); // 0 or negative disables enforcement
  // The research mode's own budget + a small margin for ranking/record I/O, hard-capped so a
  // voice turn (submit budget ~45s, minus starved STT) still returns with room to speak.
  return Math.max(4_000, Math.min(advisoryGlobalTimeoutMs + 4_000, 22_000));
}
async function acquireWithinReachOutBudget(work: Promise<GovernedAcquisitionResult>, budgetMs: number): Promise<GovernedAcquisitionResult> {
  work.catch(() => { /* background completion; the honest no-evidence path already answered */ });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), budgetMs); });
  try {
    const outcome = await Promise.race([work, deadline]);
    if (outcome === null) {
      return { ok: false, state: [], sourceRecord: null, error: `reach-out exceeded the enforced ${budgetMs}ms budget` } as unknown as GovernedAcquisitionResult;
    }
    return outcome;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function acquireNativeInternetForApprovedInquiry(
  prepared: PreparedInquiryPipeline,
): Promise<PreparedInquiryPipeline> {
  const pipeline = prepared.request.inquiryPipelineState ?? prepared.pipeline;
  if (!pipeline.onlineApproved) return prepared;
  const requestedSourceUrls = requestedSourceUrlsFromRequest(prepared.request);
  if (requestedSourceUrls.length > 0 && hasVerifiedSourceMaterialForRequest(prepared.request)) return prepared;

  // SAFE_LOCAL takes the boundary lane instead of the direct one.
  // performGovernedInternetAcquisition fetches DIRECTLY, which SAFE_LOCAL blocks
  // — so before this, approval was granted and then nothing was ever retrieved:
  // sourcePath stayed LOCAL_ONLY with no sources attached, which is the worst
  // shape available (the pipeline reports an approval that produced nothing).
  if (getNetworkPolicyMode() === 'SAFE_LOCAL') {
    const local = await retrieveViaLocalBoundary({
      query: prepared.request.query ?? '',
      tenantId: prepared.request.tenantId,
      userId: prepared.request.userId,
      purpose: `evaluate native internet retrieval: ${prepared.classification.path}/${prepared.classification.subtype}`,
    });
    const localPipeline = recordInquiryPipelineStage(
      pipeline,
      'INTERNET_RESULT_GOVERNED',
      local.reason,
    );
    const settledPipeline = local.ok
      ? { ...localPipeline, sourcePath: 'GOVERNED_ONLINE' as const }
      : localPipeline;

    // BIND THE ANSWER TO WHAT THIS TURN ACTUALLY FETCHED.
    //
    // The direct lane (below) records the exact URLs it retrieved into
    // structuredInputs.sourceUrls, and source attribution filters the evidence store against those
    // URLs so a previous turn's sources can never leak into this answer. The SAFE_LOCAL lane — the
    // DEFAULT runtime posture — retrieved real, query-specific sources but wrote NONE of their URLs
    // down. Downstream collection then had nothing to bind to and fell through to "the most recent
    // accepted records for this tenant", which returned the SAME stale set for EVERY query. Recording
    // the URLs just fetched (already governed and already stored as InternetSourceRecords) only
    // NARROWS the evidence to this turn — it never widens it, and it never relaxes a validation filter.
    if (local.ok && local.records.length > 0) {
      const structuredInputs = cloneStructuredInputs(prepared.request);
      const fetchedUrls = local.records
        .map((record) => record.url)
        .filter((url): url is string => typeof url === 'string' && url.trim().length > 0);
      const priorSourceUrls = Array.isArray(structuredInputs.sourceUrls)
        ? structuredInputs.sourceUrls.filter((value): value is string => typeof value === 'string')
        : [];
      const sourceUrls = [...new Set([...fetchedUrls, ...priorSourceUrls])];
      const primarySourceUrl = fetchedUrls[0];
      const boundRequest: DecisionRequest = {
        ...prepared.request,
        structuredInputs: {
          ...structuredInputs,
          ...(primarySourceUrl ? { sourceUrl: primarySourceUrl } : {}),
          sourceUrls,
          // PROVENANCE CHANNEL: strictly the urls THIS turn's acquisition fetched — NOT merged with any
          // prior/user-supplied sourceUrls. source-attribution trusts only this set to bypass the lexical
          // topical floor, so a genuinely-retrieved source whose snippet paraphrases the subject is kept,
          // while a url a later question merely mentions is never treated as retrieved. prepareGovernedInquiry
          // strips any incoming value so a client cannot forge provenance.
          acquisitionFetchedUrls: [...new Set(fetchedUrls)],
          nativeInternetRetrieval: {
            ...(primarySourceUrl ? { sourceUrl: primarySourceUrl } : {}),
            reason: local.reason,
            extractionState: 'SOURCE_EXTRACTED',
            retrievalLane: 'LOCAL_SEARCH_BOUNDARY',
            snippetOnly: true,
            cached: local.cached,
            sourceCount: fetchedUrls.length,
          },
        },
        inquiryPipelineState: settledPipeline,
      };
      return { ...prepared, pipeline: settledPipeline, request: boundRequest };
    }

    return {
      ...prepared,
      pipeline: settledPipeline,
      request: { ...prepared.request, inquiryPipelineState: settledPipeline },
    };
  }

  const researchMode = resolveGovernedResearchMode(prepared.request);
  // HARD-ENFORCE the reach-out budget (see reachOutHardBudgetMs / acquireWithinReachOutBudget
  // above): discovery + acquisition are raced against an outer deadline so a news/research turn
  // returns within the interactive/voice budget with whatever it grounded, instead of grinding
  // ~40-60s and grounding nothing. On overrun `target` may be unset (the deadline fired during
  // discovery) — synthesize one so the honest no-evidence path can still name what was
  // attempted; on success selectNativeInternetTarget has assigned it.
  const hardBudgetMs = reachOutHardBudgetMs(researchMode.globalTimeoutMs);
  let target: Awaited<ReturnType<typeof selectNativeInternetTarget>> | null = null;
  const acquisition = (async (): Promise<GovernedAcquisitionResult> => {
    target = await selectNativeInternetTarget(prepared.request);
    return performGovernedInternetAcquisition({
      tenantId: prepared.request.tenantId,
      userId: prepared.request.userId,
      url: target.url,
      // Thread the operator's REAL question so acquisition scores discovered candidates
      // against what was actually asked, instead of grounding on the first citation that
      // extracted cleanly (a tangential source). selectNativeInternetTarget discovers WHERE
      // to look; this tells acquisition WHAT the answer must address.
      question: prepared.request.query,
      // The remaining SearXNG hits, so ranking can ground on a publisher that answers the
      // question instead of a tangential citation of the top (often Wikipedia) result.
      discoverySeedUrls: target.seedUrls,
      purpose: `evaluate native internet retrieval: ${prepared.classification.path}/${prepared.classification.subtype}; ${target.reason}`,
      operatorApproved: true,
      timeoutMs: researchMode.globalTimeoutMs,
      candidateDiscoveryLimit: researchMode.candidateDiscoveryLimit,
      fetchLimit: researchMode.fetchLimit,
      targetAcceptedEvidence: researchMode.targetAcceptedEvidence,
      globalTimeoutMs: researchMode.globalTimeoutMs,
    });
  })();
  const proof = hardBudgetMs > 0 ? await acquireWithinReachOutBudget(acquisition, hardBudgetMs) : await acquisition;
  if (!target) {
    target = { url: '', reason: `reach-out exceeded the enforced ${hardBudgetMs}ms budget before a source was selected` };
  }

  if (!proof.ok || !proof.sourceRecord) {
    // A governed refusal is not a runtime crash. The truth envelope needs to
    // preserve “we looked and found no relevant evidence” as an explicit
    // unknown so confidence remains capped and the operator can choose deeper
    // research or provide a source. Fail closed on USING evidence, not on
    // returning an honest evidence gap.
    const detail = `Governed internet retrieval produced no accepted evidence: ${proof.error ?? 'no SOURCE_EXTRACTED proof was recorded'}`;
    const governedNoResult = recordInquiryPipelineStage(pipeline, 'INTERNET_RESULT_GOVERNED', detail);
    const structuredInputs = cloneStructuredInputs(prepared.request);
    const request = {
      ...prepared.request,
      structuredInputs: {
        ...structuredInputs,
        nativeInternetRetrieval: {
          discoverySourceUrl: target.url,
          reason: target.reason,
          extractionState: 'SOURCE_REJECTED',
          failureReason: proof.error ?? 'No relevant source was accepted.',
          researchMode: researchMode.mode,
        },
      },
      inquiryPipelineState: governedNoResult,
    };
    return { ...prepared, request, pipeline: governedNoResult };
  }

  const structuredInputs = cloneStructuredInputs(prepared.request);
  const proofRecords = [
    ...((proof.sourceRecords ?? []) as Array<{ url: string; purpose?: string }>),
    proof.sourceRecord,
  ].filter((record, index, records): record is { url: string; purpose?: string } => {
    return !!record && records.findIndex((candidate) => candidate?.url === record.url) === index;
  });
  const proofSourceUrls = proofRecords.map(requestedSourceFromRecord);
  const primarySourceUrl = requestedSourceFromRecord(proof.sourceRecord);
  const sourceUrls = [
    target.url,
    ...proofSourceUrls,
    ...(
      Array.isArray(structuredInputs.sourceUrls)
        ? structuredInputs.sourceUrls.filter((value): value is string => typeof value === 'string')
        : []
    ),
  ];
  const nextRequest: DecisionRequest = {
    ...prepared.request,
    structuredInputs: {
      ...structuredInputs,
      sourceUrl: primarySourceUrl,
      sourceUrls: [...new Set(sourceUrls)],
      // PROVENANCE CHANNEL — strictly the urls this turn's acquisition actually fetched (the proof
      // records + the discovery target), never merged with prior/user-supplied sourceUrls. See the
      // SAFE_LOCAL branch above and source-attribution's acquisitionFetchedSourceUrlsFromRequest.
      acquisitionFetchedUrls: [...new Set([primarySourceUrl, target.url, ...proofSourceUrls].filter(
        (value): value is string => typeof value === 'string' && value.trim().length > 0))],
      nativeInternetRetrieval: {
        sourceUrl: primarySourceUrl,
        discoverySourceUrl: target.url,
        reason: target.reason,
        proofId: proof.sourceRecord.networkProofId || proof.sourceRecord.id,
        extractionState: proof.sourceRecord.extractionStatus,
        researchMode: researchMode.mode,
        candidateDiscoveryLimit: researchMode.candidateDiscoveryLimit,
        fetchLimit: researchMode.fetchLimit,
        targetAcceptedEvidence: researchMode.targetAcceptedEvidence,
        minimumAcceptedEvidence: researchMode.minimumAcceptedEvidence,
      },
    },
    inquiryPipelineState: pipeline,
  };

  return {
    ...prepared,
    request: nextRequest,
    pipeline,
  };
}

export function prepareGovernedInquiry(
  request: DecisionRequest,
  classification: RequestRouteClassification,
  preloadedContext?: SharedContextBlock,
): PreparedInquiryPipeline {
  let pipeline = createInquiryPipelineState('LOCAL_ONLY');
  pipeline = recordInquiryPipelineStage(pipeline, 'INQUIRY_INTAKE', 'Inquiry accepted into the governed pipeline.');
  pipeline = recordInquiryPipelineStage(
    pipeline,
    'GOVERNANCE_PASS',
    `Inquiry classified as ${classification.path}/${classification.subtype} before any answer generation.`,
  );

  const explicitUploadIntent = detectUploadAnalysisIntent(request.query);
  const uploadedContext = validateUploadedContextBlock(preloadedContext ?? buildSharedContext(request.tenantId));
  if (explicitUploadIntent && uploadedContext.files.length === 0) {
    failClosed('blocked because the inquiry explicitly requested uploaded-file analysis, but no validated uploaded context exists.');
  }

  const uploadInfluence = classification.path === 'UPLOADED_CONTEXT_ANALYSIS' || explicitUploadIntent;
  pipeline = {
    ...recordInquiryPipelineStage(
      pipeline,
      'UPLOADED_CONTEXT_VALIDATED',
      uploadedContext.files.length > 0
        ? `Validated ${uploadedContext.files.length} uploaded file(s) before routing the answer.`
        : 'No uploaded files were available, and none were allowed to influence the answer.',
    ),
    uploadContextValidated: true,
    uploadContextUsed: uploadInfluence && uploadedContext.files.length > 0,
    sourcePath: uploadInfluence && uploadedContext.files.length > 0 ? 'LOCAL_PLUS_UPLOAD' : 'LOCAL_ONLY',
  };

  const routingMode = resolvePerplexityRoutingMode(request);
  const onlineRequested = routingMode !== 'disabled';
  const approval = onlineRequested
    ? shouldApproveInternet(request, classification, uploadedContext)
    : { approved: false, detail: 'No governed internet retrieval was requested for this inquiry.' };

  const structuredInputs = cloneStructuredInputs(request);
  // FORGERY GUARD: acquisitionFetchedUrls is a provenance channel that ONLY the acquisition lane may
  // write (source-attribution lets it bypass the topical floor). Strip any incoming value at intake so a
  // client cannot pre-seed it and have a url it merely names treated as if this turn fetched it. The
  // acquisition rewrites it after this stage with the urls it actually retrieved.
  delete structuredInputs.acquisitionFetchedUrls;
  const requestedSourceUrls = requestedSourceUrlsFromRequest(request);
  const verifiedSourceProofAvailable = requestedSourceUrls.length > 0 && hasVerifiedSourceMaterialForRequest(request);
  if (!approval.approved) {
    structuredInputs.disableExternalRetrieval = true;
    if (routingMode === 'required' || explicitOnlineRequest(request)) {
      failClosed(approval.detail);
    }
  } else if (verifiedSourceProofAvailable) {
    structuredInputs.disableExternalRetrieval = true;
  }

  if (approval.approved) {
    pipeline = {
      ...recordInquiryPipelineStage(pipeline, 'INTERNET_REQUEST_APPROVED', approval.detail),
      onlineRequested: true,
      onlineApproved: true,
      internetMode: getRuntimePreferences().internetMode,
    };
  } else {
    pipeline = {
      ...pipeline,
      onlineRequested,
      onlineApproved: false,
      internetMode: getRuntimePreferences().internetMode,
    };
  }

  return {
    request: {
      ...request,
      structuredInputs,
      inquiryPipelineState: pipeline,
    },
    classification,
    uploadedContext,
    pipeline,
  };
}

export function finalizeGovernedInquiry(
  request: DecisionRequest,
  response: DecisionResponse,
): DecisionResponse {
  const pipeline = request.inquiryPipelineState;
  if (!pipeline) {
    failClosed('cannot finalize because no pipeline state was attached to the request.');
  }
  if (pipeline.stages.length < 3) {
    failClosed('cannot finalize because required pipeline stages were not completed.');
  }

  const succeededProviders = response.providerExecution?.succeeded ?? [];
  const providerInternetUsed = succeededProviders.some((entry) => entry.providerType === 'perplexity');
  const sourceProofInternetUsed = pipeline.onlineApproved && hasVerifiedSourceMaterialForRequest(request);
  const internetUsed = providerInternetUsed || sourceProofInternetUsed;
  const explicitRequiredInternet = explicitOnlineRequest(request);
  if (internetUsed && !pipeline.onlineApproved) {
    failClosed('recorded internet retrieval usage without prior governance approval.');
  }
  const evidencePriority = resolveEvidencePriority(
    response,
    internetUsed,
    [
      response.answer,
      response.executiveSummary,
      JSON.stringify((response as DecisionResponse & { sourceMaterials?: unknown }).sourceMaterials ?? []),
    ].filter(Boolean).join('\n'),
  );
  const sourcePath: InquirySourcePath = sourcePathForEvidence(evidencePriority);

  let nextPipeline: InquiryPipelineState = {
    ...pipeline,
    sourcePath,
    internetUsed,
    uploadContextUsed: evidencePriority.uploadedFilesUsed,
  };

  // Acquisition through the local network boundary already adjudicates the
  // returned bytes and records INTERNET_RESULT_GOVERNED. Finalization owns the
  // transition only when acquisition has not recorded it yet. Re-recording the
  // same stage is not harmless bookkeeping: the ordered state machine correctly
  // rejects it and used to turn a successful governed lookup into a 422.
  const internetResultAlreadyGoverned = nextPipeline.stages.some(
    (entry) => entry.stage === 'INTERNET_RESULT_GOVERNED',
  );

  if (pipeline.onlineApproved && providerInternetUsed) {
    if (!response.adjudication?.applied) {
      failClosed('approved internet retrieval but no governance re-check over returned internet material was recorded.');
    }
    if (!internetResultAlreadyGoverned) {
      nextPipeline = recordInquiryPipelineStage(
        nextPipeline,
        'INTERNET_RESULT_GOVERNED',
        'Governed internet material was adjudicated before answer return.',
      );
    }
  } else if (pipeline.onlineApproved && sourceProofInternetUsed) {
    if (!internetResultAlreadyGoverned) {
      nextPipeline = recordInquiryPipelineStage(
        nextPipeline,
        'INTERNET_RESULT_GOVERNED',
        'Tenant-scoped governed source proof was verified before answer return.',
      );
    }
  } else if (pipeline.onlineApproved && explicitRequiredInternet) {
    if (!internetUsed) {
      failClosed('approved internet retrieval but no governed internet execution was recorded.');
    }
  }

  nextPipeline = recordInquiryPipelineStage(
    nextPipeline,
    'ANSWER_RETURNED',
    `Answer returned through ${sourcePath}.`,
  );

  return applyEvidencePriorityMetadata({
    ...response,
    governanceApplied: true,
    integrityFlags: response.integrityFlags
      ? {
          ...response.integrityFlags,
          governanceApplied: true,
        }
      : response.integrityFlags,
    inquirySourcePath: sourcePath,
    inquiryPipeline: nextPipeline,
  }, evidencePriority) as DecisionResponse;
}
