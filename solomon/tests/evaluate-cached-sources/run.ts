#!/usr/bin/env tsx
//
// EVALUATE-CACHED-SOURCES — the answer's evidence must track THIS query's acquisition,
// never a previous turn's stored sources.
//
// The reported defect: /api/evaluate returned the SAME small set of sources for EVERY query,
// because the DEFAULT runtime posture (SAFE_LOCAL / local SearXNG) retrieved real, query-specific
// sources but never recorded WHICH urls it fetched into the request. Source attribution then had
// nothing to bind the evidence store against and fell through to "the most recent accepted records
// for this tenant" — a query-agnostic set that stayed identical no matter what was asked.
//
// This suite stands up a loopback SearXNG stub that answers each query with DIFFERENT results, drives
// the true acquisition lane (acquireNativeInternetForApprovedInquiry) in SAFE_LOCAL mode, and asserts
// the answerEvidence sources track the query — and that a pre-seeded stale record never leaks in.
//
// It also proves the suite has teeth: an UN-bound request (the pre-fix shape) is shown to surface the
// stale record, which is exactly the behaviour the fix removes.

import { createServer, type Server } from 'node:http';
import { AddressInfo } from 'node:net';

const results: Array<{ test: string; pass: boolean; detail: string }> = [];
function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

// ── Loopback SearXNG stub ─────────────────────────────────────────────────────
// Answers /search?q=... with query-specific results. This is the "search" the task asks the suite
// to stub. It is a localhost-only server — no external egress — so the governance/egress boundary is
// respected exactly as the real local-search door requires.
interface StubResult { title: string; url: string; content: string; engines: string[] }
const COFFEE: StubResult[] = [
  { title: 'Coffee futures climb', url: 'https://www.reuters.com/markets/commodities/coffee-futures-2026', content: 'Arabica coffee futures rose eighteen percent this quarter on constrained Brazilian supply and lower output.', engines: ['duckduckgo'] },
  { title: 'Global coffee outlook', url: 'https://www.usda.gov/oce/commodity/coffee-outlook-2026', content: 'The department reports global coffee production down four percent year over year with tighter ending stocks.', engines: ['startpage'] },
];
const QUANTUM: StubResult[] = [
  { title: 'Quantum error correction milestone', url: 'https://www.nature.com/articles/quantum-ecc-2026', content: 'Researchers demonstrated a logical qubit with error rates below the surface-code threshold for the first time.', engines: ['google'] },
  { title: 'Quantum processor scaling', url: 'https://arxiv.org/abs/2601.01234', content: 'A superconducting processor reached one thousand physical qubits with improved coherence times and gate fidelity.', engines: ['duckduckgo'] },
];

function resultsForQuery(q: string): StubResult[] {
  const lower = q.toLowerCase();
  if (lower.includes('coffee')) return COFFEE;
  if (lower.includes('quantum')) return QUANTUM;
  return [];
}

function startStub(): Promise<{ server: Server; port: number }> {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');
      const q = url.searchParams.get('q') ?? '';
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ results: resultsForQuery(q) }));
    });
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as AddressInfo).port;
      resolve({ server, port });
    });
  });
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  EVALUATE CACHED-SOURCES REGRESSION SUITE');
  console.log('============================================================\n');

  const { server, port } = await startStub();
  // Force the default runtime posture (SAFE_LOCAL) and point the local-search door at the stub.
  process.env.SOLOMON_SAFE_LOCAL = '1';
  process.env.SOLOMON_SEARXNG_PORT = String(port);
  delete process.env.SOLOMON_OFFLINE;
  delete process.env.SOLOMON_MODE;
  delete process.env.SOLOMON_ALLOW_EXTERNAL_NETWORK;

  // Import AFTER env is set so nothing latches an unintended network mode at import time.
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { recordInternetSourceRecord } = await import('../../server/src/storage/network-proof.js');
  const { acquireNativeInternetForApprovedInquiry, prepareGovernedInquiry } = await import('../../server/src/runtime/governed-inquiry-pipeline.js');
  const { attachSourceMaterialsToEvaluation, requestedSourceUrlsFromRequest } = await import('../../server/src/runtime/source-attribution.js');
  const { rebuildEvidenceAfterSourceAttribution } = await import('../../server/src/runtime/evaluation-response.js');
  const { getNetworkPolicyMode } = await import('../../server/src/runtime/network-policy.js');
  type DecisionRequest = import('../../contracts/types.js').DecisionRequest;
  type DecisionResponse = import('../../contracts/types.js').DecisionResponse;

  initDb();
  const tenantId = `evaluate-cached-${Date.now()}`;
  createTenant(tenantId, 'Evaluate Cached Sources Tenant', 'standard');

  check('precondition: runtime resolves to SAFE_LOCAL (the default posture that leaked)', getNetworkPolicyMode() === 'SAFE_LOCAL', `mode=${getNetworkPolicyMode()}`);

  // ── The stale substrate: records from an unrelated PRIOR turn that must never leak ─────────────
  // These mirror the shape of the reported garbage (an rfc9110 reference + a stray broadcast page).
  for (const [proofId, url, sample] of [
    ['proof_stale_rfc', 'https://www.rfc-editor.org/rfc/rfc9110.txt', 'HTTP semantics reference describing methods, status codes, and header fields for the protocol.'],
    ['proof_stale_bbc', 'https://www.bbc.co.uk/news/world-12345678', 'An unrelated world news report filed for a previous, entirely different question.'],
  ] as const) {
    recordInternetSourceRecord({
      networkProofId: proofId,
      tenantId,
      userId: 'evaluate-cached-user',
      url,
      purpose: `stale prior-turn evidence | requested source: ${url}`,
      statusCode: 200,
      contentType: 'text/html',
      contentLength: 2048,
      extractionStatus: 'SOURCE_EXTRACTED',
      extractedTextSample: JSON.stringify({ proofId, sample }),
      state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
    });
  }

  function baseResponse(): DecisionResponse {
    return {
      decisionId: 'evaluate-cached-decision',
      timestamp: new Date().toISOString(),
      tenantId,
      userId: 'evaluate-cached-user',
      framework: 'evaluate-cached-test',
      policyStatus: 'PASSED',
      confidence: 0.8,
      confidenceDrivers: [],
      verdict: 'CONDITIONS',
      providerDisplayName: 'Solomon Test',
      executiveSummary: 'Test response',
      nextSteps: [],
      keyRisks: [],
      changeMindFactors: [],
      reasoningTrace: [],
      providerUsed: 'local',
      replayAvailable: false,
      auditHash: 'audit',
      previousHash: 'previous',
      certificateExports: { json: '', csv: '', pdf: '' },
      answer: 'Test response',
      internetUsed: true,
      inquiryPipeline: {
        sourcePath: 'GOVERNED_ONLINE',
        stages: [],
        internetMode: 'INTERNET_ENABLED',
        onlineRequested: true,
        onlineApproved: true,
        internetUsed: true,
        uploadContextValidated: false,
        uploadContextUsed: false,
      },
    } as DecisionResponse;
  }

  // Run one query through the REAL default-posture acquisition lane, then attribute + rebuild.
  async function runQuery(query: string): Promise<{ boundRequest: DecisionRequest; evidenceUrls: string[]; sourceUrls: string[]; answerEvidence: any }> {
    const request = { tenantId, userId: 'evaluate-cached-user', query } as DecisionRequest;
    // Drive the REAL governed pipeline: classify → prepare (which approves the SAFE_LOCAL boundary for
    // this time-sensitive query) → acquire. No hand-built pipeline state, so the stage ordering and
    // the approval gate are exercised exactly as the route does them.
    const classification = { path: 'INFORMATIONAL_REFERENCE', subtype: 'general' } as never;
    const prepared = prepareGovernedInquiry(request, classification);
    const acquired = await acquireNativeInternetForApprovedInquiry(prepared);
    const attributed = attachSourceMaterialsToEvaluation(acquired.request, baseResponse(), tenantId);
    const rebuilt = rebuildEvidenceAfterSourceAttribution(acquired.request, attributed);
    const answerEvidence = (rebuilt as any).answerEvidence;
    const evidenceUrls = (answerEvidence?.sources ?? [])
      .map((s: any) => String(s?.url ?? s?.detail ?? ''))
      .filter((u: string) => /^https?:\/\//.test(u));
    return {
      boundRequest: acquired.request,
      sourceUrls: requestedSourceUrlsFromRequest(acquired.request),
      evidenceUrls,
      answerEvidence,
    };
  }

  const coffee = await runQuery('What is the latest news on coffee prices this quarter?');
  const quantum = await runQuery('What are the most recent advances in quantum computing?');

  // ── ROOT: acquisition binds the answer to the urls IT fetched (the missing write) ──────────────
  check(
    'ROOT-01 SAFE_LOCAL acquisition records the fetched urls into the request (query binding)',
    coffee.sourceUrls.some((u) => u.includes('reuters.com/markets/commodities/coffee-futures-2026'))
      && coffee.sourceUrls.some((u) => u.includes('usda.gov/oce/commodity/coffee-outlook-2026'))
      && !coffee.sourceUrls.some((u) => u.includes('rfc-editor.org') || u.includes('bbc.co.uk')),
    `coffee sourceUrls=${coffee.sourceUrls.join(',')}`,
  );

  // ── The answerEvidence tracks the CURRENT query ────────────────────────────────────────────────
  check(
    'CACHE-01 coffee query answerEvidence cites the coffee sources',
    coffee.evidenceUrls.length >= 2
      && coffee.evidenceUrls.some((u) => u.includes('reuters.com'))
      && coffee.evidenceUrls.some((u) => u.includes('usda.gov')),
    `coffee evidence=${coffee.evidenceUrls.join(',')}`,
  );
  check(
    'CACHE-02 quantum query answerEvidence cites the quantum sources',
    quantum.evidenceUrls.length >= 2
      && quantum.evidenceUrls.some((u) => u.includes('nature.com'))
      && quantum.evidenceUrls.some((u) => u.includes('arxiv.org')),
    `quantum evidence=${quantum.evidenceUrls.join(',')}`,
  );

  // ── Two different queries → DIFFERENT, query-relevant sources (the acceptance) ──────────────────
  const disjoint = coffee.evidenceUrls.every((u) => !quantum.evidenceUrls.includes(u))
    && quantum.evidenceUrls.every((u) => !coffee.evidenceUrls.includes(u));
  check(
    'CACHE-03 two different queries return DIFFERENT source sets (no query-independent reuse)',
    disjoint && coffee.evidenceUrls.length > 0 && quantum.evidenceUrls.length > 0,
    `coffee=[${coffee.evidenceUrls.join(',')}] quantum=[${quantum.evidenceUrls.join(',')}]`,
  );

  // ── The pre-seeded stale set NEVER leaks into either answer ─────────────────────────────────────
  const stale = (urls: string[]): boolean => urls.some((u) => u.includes('rfc-editor.org') || u.includes('bbc.co.uk'));
  check(
    'CACHE-04 the stale prior-turn records do not appear in either answer',
    !stale(coffee.evidenceUrls) && !stale(quantum.evidenceUrls),
    `coffeeStale=${stale(coffee.evidenceUrls)} quantumStale=${stale(quantum.evidenceUrls)}`,
  );

  // ── Teeth: the pre-fix shape (an UN-bound request) still reuses a DIFFERENT request's fetch ────
  // Originally this asserted an un-bound request surfaces the literally-irrelevant stale seed
  // (rfc-editor.org / bbc.co.uk). That can no longer happen: collectVerifiedSourceMaterials's
  // TOPICAL RELEVANCE GATE (source-attribution.ts) independently drops zero-overlap records for
  // ANY request, bound or not, so those two unrelated pages are filtered out regardless of this
  // fix. That gate does NOT, however, help against an on-topic record fetched by a DIFFERENT
  // request: the un-bound quantum query below still surfaces the nature.com/arxiv.org sources the
  // earlier `quantum` call (a SEPARATE request) fetched, purely because they are topically
  // plausible and recent for this tenant — proving the fallback still resolves by "most recent
  // on-topic", not by "what THIS request fetched", and that ROOT-01's per-request url binding is
  // what makes `runQuery`'s bound path immune to it (CACHE-02/CACHE-03 above).
  const unbound = attachSourceMaterialsToEvaluation(
    { tenantId, userId: 'evaluate-cached-user', query: 'What are the most recent advances in quantum computing?' } as DecisionRequest,
    baseResponse(),
    tenantId,
  );
  const unboundUrls = ((unbound as any).sourceMaterials ?? []).map((s: any) => String(s?.url ?? ''));
  check(
    'CTL-01 control: an un-bound request still reuses a DIFFERENT request\'s on-topic fetch (the gap ROOT-01\'s per-request binding closes for the bound path)',
    unboundUrls.some((u: string) => u.includes('nature.com') || u.includes('arxiv.org')),
    `unboundUrls=${unboundUrls.join(',')}`,
  );

  server.close();

  const failed = results.filter((r) => !r.pass).length;
  console.log('\n============================================================');
  console.log(`  EVALUATE CACHED-SOURCES: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
