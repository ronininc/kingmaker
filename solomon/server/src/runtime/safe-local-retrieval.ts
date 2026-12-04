// SAFE_LOCAL RETRIEVAL — grounding a decision without opening an outbound socket.
//
// SAFE_LOCAL forbids Solomon making direct outbound connections, and that is the
// posture the operator wants kept. It does not have to mean answering business
// decisions from memory, because a self-hosted SearXNG on 127.0.0.1 is a
// BOUNDARY rather than a hole:
//
//   Solomon  ->  127.0.0.1     a literal in local-service-fetch.ts, never a
//                              hostname, so nothing derived from a query can
//                              redirect where this connects
//   SearXNG  ->  the internet
//
// Only SearXNG opens an outbound socket, and what crosses is a SEARCH TERM, not
// the operator's data. That is exactly the inbound-only shape the egress model
// already requires: pull information in, never push customer data out.
//
// ── WHAT THIS CAN AND CANNOT PROVE ───────────────────────────────────────────
//
// SearXNG returns titles, URLs and CONTENT SNIPPETS — real text from the pages,
// which the operator's own machine never fetched. Verified live: snippets run to
// 150+ characters of substantive page text.
//
// It is NOT full-page extraction. Fetching those pages would be direct egress
// and is not permitted here. So every record this lane writes is marked
// SNIPPET_ONLY and LOCAL_SEARCH_BOUNDARY in its state, and the answer built from
// it is snippet-grounded rather than document-grounded. That difference is real
// and is recorded rather than glossed — an operator betting money on an answer
// should know whether it rests on a paragraph or on a page.
//
// ── WHY IT WRITES THE SAME RECORDS AS THE DIRECT LANE ────────────────────────
//
// The attribution, triage and evidence-ceiling machinery already exists and is
// well built — it filters search-result pages, anti-bot walls, login walls and
// low-authority domains, and caps confidence to the evidence actually present.
// Writing standard InternetSourceRecords means all of that applies unchanged. A
// parallel evidence path would have needed its own copy of every one of those
// judgements, and would have drifted.

import { getNetworkPolicyMode } from './network-policy.js';
import { fetchLocalService, resolveLocalSearchService } from './local-service-fetch.js';
import { recordInternetSourceRecords } from '../storage/network-proof.js';
import { EvidenceCache, describeAge, isCacheable } from '../intelligence/evidence-cache.js';
import { recallLearnedSearch, rememberLearnedSearch } from './learned-search-store.js';
import type { InternetSourceRecord } from '../storage/network-proof.js';

/** A SearXNG result, including the snippet the plain SearchHit type discards. */
export interface LocalSearchResult {
  title: string;
  url: string;
  /** Real text from the page, supplied by the local service. */
  content: string;
  engines: string[];
}

export interface SafeLocalRetrieval {
  ok: boolean;
  results: LocalSearchResult[];
  records: InternetSourceRecord[];
  /** TRUE when the network round trip was skipped. */
  cached: boolean;
  /** How old the cached results are, in words. Empty on a live fetch. */
  age: string;
  reason: string;
}

/**
 * THE LATENCY LEVER, measured rather than assumed.
 *
 * Stage timings on the grounded answer path for "should I raise prices on my
 * lunch menu?":
 *
 *   classify     18 ms
 *   prepare     139 ms
 *   RETRIEVE   1738 ms   <- 79% of the total
 *   reason      279 ms
 *   attribute    19 ms
 *   total      2193 ms
 *
 * Everything Solomon actually DOES totals 455 ms. The engine is not slow; the
 * network is. That cannot be optimised — DuckDuckGo will not answer faster — so
 * the only route to zero is not waiting for it, and a repeat question is the case
 * where waiting is pure waste.
 *
 * The cache stores SEARCH RESULTS, not answers. Source records are still written
 * on every call, so attribution, triage and the evidence ceiling all run
 * identically whether the results were fetched or remembered — a cached answer
 * takes exactly the same governance path as a fresh one.
 *
 * isCacheable fails CLOSED on anything time-sensitive, and the age is reported in
 * words rather than hidden, because an operator may know something changed since.
 */
const searchCache = new EvidenceCache<LocalSearchResult[]>(200);

/** Exposed so a caller can report hit rate, and so tests can reset between cases. */
export function localSearchCache(): EvidenceCache<LocalSearchResult[]> {
  return searchCache;
}

/** Parse SearXNG JSON, keeping the snippet. Anything without one is not evidence. */
export function parseLocalSearchResults(body: string): LocalSearchResult[] {
  let parsed: { results?: Array<Record<string, unknown>> };
  try {
    parsed = JSON.parse(body) as { results?: Array<Record<string, unknown>> };
  } catch {
    return [];
  }
  return (parsed.results ?? [])
    .map((r) => ({
      title: String(r.title ?? '').trim(),
      url: String(r.url ?? '').trim(),
      content: String(r.content ?? '').trim(),
      engines: Array.isArray(r.engines) ? r.engines.map(String) : [],
    }))
    // A result with no snippet carries no evidence — only a claim that a page
    // exists. Keeping it would pad the record count without adding support.
    .filter((r) => r.url.length > 0 && r.content.length >= 24);
}

export interface SafeLocalRetrievalInput {
  query: string;
  tenantId: string;
  userId: string;
  purpose: string;
  limit?: number;
  env?: NodeJS.ProcessEnv;
  fetcher?: typeof fetchLocalService;
}

/**
 * Retrieve through the local boundary and write standard source records.
 *
 * REFUSES outside SAFE_LOCAL. In STANDARD the direct lane is available and is
 * strictly better — it extracts whole pages — so silently substituting a weaker
 * source of evidence there would degrade an answer for no reason.
 */
export async function retrieveViaLocalBoundary(input: SafeLocalRetrievalInput): Promise<SafeLocalRetrieval> {
  const env = input.env ?? process.env;
  const mode = getNetworkPolicyMode(env);
  if (mode !== 'SAFE_LOCAL') {
    return { ok: false, results: [], records: [], cached: false, age: '', reason: `This lane is only for SAFE_LOCAL; the policy is ${mode}, where the direct lane extracts full pages and is stronger.` };
  }
  const service = resolveLocalSearchService(env);
  if (!service.ok) {
    return { ok: false, results: [], records: [], cached: false, age: '', reason: service.reason };
  }

  const query = String(input.query ?? '').trim();
  if (!query) return { ok: false, results: [], records: [], cached: false, age: '', reason: 'No query was given, so nothing was searched for.' };

  // Look before reaching out. A repeat question costs 0 ms of network instead of
  // the 1738 ms measured above.
  const hit = searchCache.get(query);
  if (hit.hit) {
    const records = writeRecords(hit.value, input);
    return {
      ok: true,
      results: hit.value,
      records,
      cached: true,
      age: describeAge(hit.ageMs),
      reason: `Reused ${records.length} source(s) from a search performed ${describeAge(hit.ageMs)}, so no lookup was needed. The evidence takes the same governance path as a fresh fetch.`,
    };
  }

  // DURABLE TIER — the in-memory cache forgets on restart and after a few hours, so before
  // reaching out, ask the spine whether Solomon already learned this task in a prior SESSION.
  // A hit costs 0 ms of network and re-warms the in-memory cache. Fail-open by construction.
  const durable = recallLearnedSearch<LocalSearchResult[]>(input.tenantId, query);
  // Defensively apply the SAME volatility gate on durable recall: a volatile query (price/weather/news/
  // latest) must never be served from a month-old durable snapshot, even though a prior version may have
  // persisted one. isCacheable fails closed on time-sensitive markers, so these fall through to a live fetch.
  if (isCacheable(query) && durable.hit && Array.isArray(durable.results) && durable.results.length > 0) {
    searchCache.set(query, durable.results); // re-warm the fast in-memory tier
    const records = writeRecords(durable.results, input);
    return {
      ok: true,
      results: durable.results,
      records,
      cached: true,
      age: describeAge(durable.ageMs),
      reason: `Recalled ${records.length} source(s) Solomon learned ${describeAge(durable.ageMs)} ago and remembered across restarts, so no lookup was needed. The evidence takes the same governance path as a fresh fetch.`,
    };
  }

  const fetcher = input.fetcher ?? fetchLocalService;
  const response = await fetcher(`/search?q=${encodeURIComponent(query)}&format=json`, { env });
  if (!response.ok) {
    return { ok: false, results: [], records: [], cached: false, age: '', reason: response.reason ?? 'The local search service did not answer.' };
  }

  const results = parseLocalSearchResults(response.body).slice(0, Math.max(1, Math.min(input.limit ?? 8, 20)));
  if (results.length === 0) {
    return { ok: false, results: [], records: [], cached: false, age: '', reason: 'The local search service answered but returned no result carrying a usable snippet.' };
  }

  const stored = searchCache.set(query, results);
  // Persist to the spine ONLY when the in-memory gate ACCEPTED it (stored.stored). A volatile query the
  // gate refused (stored:false) must not be written to the 30-day durable cache — otherwise a restart would
  // serve a stale price/forecast/score/headline that the in-memory safety gate explicitly declined.
  if (stored.stored) rememberLearnedSearch(input.tenantId, query, results);
  const records = writeRecords(results, input);
  return {
    ok: true,
    results,
    records,
    cached: false,
    age: '',
    reason: `Retrieved ${records.length} snippet-level source(s) through 127.0.0.1:${service.config.port}. Solomon opened no outbound connection; the local service performed the lookup. Evidence is snippet-level, not full-page.${stored.stored ? '' : ` Not cached: ${stored.reason}`}`,
  };
}

/**
 * Write one source record per result. Runs on a cache hit as well as a live
 * fetch, so remembered evidence enters the attribution, triage and
 * evidence-ceiling machinery exactly as freshly-fetched evidence does.
 */
function writeRecords(results: LocalSearchResult[], input: SafeLocalRetrievalInput): InternetSourceRecord[] {
  // ONE transaction for the whole set. Eight sources previously cost sixteen
  // commits — a ledger append and an insert each — at 46ms apiece, which was the
  // entire remaining latency of a warm cache hit.
  return recordInternetSourceRecords(results.map((result) => ({
    tenantId: input.tenantId,
    userId: input.userId,
    // The RESULT's url, never the SearXNG search url — the attribution layer
    // rejects search-result pages as sources, and rightly so.
    url: result.url,
    purpose: `${input.purpose} (local search boundary, snippet only)`,
    statusCode: 200,
    contentType: 'text/plain',
    contentLength: result.content.length,
    extractionStatus: 'SOURCE_EXTRACTED' as const,
    extractedTextSample: result.content,
    // Carried on the record so a later reader can tell snippet-grounded evidence
    // from page-grounded evidence without re-deriving it.
    state: ['LOCAL_SEARCH_BOUNDARY', 'SNIPPET_ONLY', ...result.engines.slice(0, 3).map((e) => `ENGINE_${e.toUpperCase()}`)],
  })));
}
