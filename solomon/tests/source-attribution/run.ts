#!/usr/bin/env tsx
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { recordInternetSourceRecord } from '../../server/src/storage/network-proof.js';
import { attachSourceMaterialsToEvaluation, resolveGovernedResearchMode } from '../../server/src/runtime/source-attribution.js';
import type { DecisionRequest, DecisionResponse } from '../../contracts/types.js';

interface Result {
  test: string;
  pass: boolean;
  detail: string;
}

const results: Result[] = [];

function check(test: string, condition: boolean, detail: string): void {
  results.push({ test, pass: condition, detail });
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function baseRequest(tenantId: string, query: string): DecisionRequest {
  return {
    tenantId,
    userId: 'source-test-user',
    query,
  } as DecisionRequest;
}

function baseResponse(internetUsed: boolean): DecisionResponse {
  return {
    decisionId: 'source-test-decision',
    timestamp: new Date().toISOString(),
    tenantId: 'unused',
    userId: 'source-test-user',
    framework: 'source-attribution-test',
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
    internetUsed,
    inquiryPipeline: {
      sourcePath: internetUsed ? 'GOVERNED_ONLINE' : 'LOCAL_ONLY',
      stages: [],
      internetMode: internetUsed ? 'INTERNET_ENABLED' : 'LOCAL_ONLY',
      onlineRequested: internetUsed,
      onlineApproved: internetUsed,
      internetUsed,
      uploadContextValidated: false,
      uploadContextUsed: false,
    },
  } as DecisionResponse;
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOLOMON SOURCE ATTRIBUTION REGRESSION SUITE');
  console.log('============================================================\n');

  initDb();
  const tenantId = `source-hotfix-${Date.now()}`;
  const noSourceTenantId = `source-local-${Date.now()}`;
  createTenant(tenantId, 'Source Attribution Tenant', 'standard');
  createTenant(noSourceTenantId, 'Source Local Tenant', 'standard');

  const record = recordInternetSourceRecord({
    networkProofId: 'proof_hotfix_source_001',
    tenantId,
    userId: 'source-test-user',
    url: 'https://openai.com/news/ai-monthly-updates',
    purpose: 'hotfix source attribution | requested source: https://openai.com/news/ai-monthly-updates',
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 1256,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: JSON.stringify({ proofId: 'proof_hotfix_source_001', sample: 'OpenAI announced model and product updates that shaped the AI market this month.' }),
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });
  for (const source of [
    ['proof_hotfix_source_002', 'https://anthropic.com/news/research-updates', 'Anthropic published safety and research updates relevant to enterprise AI adoption this month.'],
    ['proof_hotfix_source_003', 'https://ai.google.dev/gemini-updates', 'Google shared Gemini platform updates, developer tooling, and model capability changes.'],
    ['proof_hotfix_source_004', 'https://microsoft.com/en-us/ai/blog/agent-updates', 'Microsoft reported AI assistant and cloud integration updates for business users.'],
    ['proof_hotfix_source_005', 'https://nvidia.com/en-us/ai-data-science/blog/inference-updates', 'NVIDIA highlighted inference, chips, and infrastructure demand tied to AI deployment.'],
  ] as const) {
    recordInternetSourceRecord({
      networkProofId: source[0],
      tenantId,
      userId: 'source-test-user',
      url: source[1],
      purpose: `hotfix source attribution | requested source: ${source[1]}`,
      statusCode: 200,
      contentType: 'text/html',
      contentLength: 2200,
      extractionStatus: 'SOURCE_EXTRACTED',
      extractedTextSample: JSON.stringify({ proofId: source[0], sample: source[2], screenshotStatus: 'NOT_CAPTURED' }),
      state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
    });
  }
  recordInternetSourceRecord({
    networkProofId: 'proof_hotfix_source_antibot_001',
    tenantId,
    userId: 'source-test-user',
    url: 'https://lite.duckduckgo.com/lite/?q=restaurant+ad+benchmarks',
    purpose: 'hotfix source attribution anti-bot candidate',
    statusCode: 202,
    contentType: 'text/html',
    contentLength: 14251,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: 'DuckDuckGo Unfortunately, bots use DuckDuckGo too. Please complete the following challenge to confirm this search was made by a human. Select all squares containing a duck.',
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });
  recordInternetSourceRecord({
    networkProofId: 'proof_hotfix_source_lowauth_001',
    tenantId,
    userId: 'source-test-user',
    url: 'https://www.bing.com/news/search?q=restaurant+ad+benchmarks',
    purpose: 'hotfix source attribution low-authority search candidate',
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 245000,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: 'Restaurant ad benchmarks - Search News. Top stories and aggregated search result snippets from multiple publishers.',
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });
  recordInternetSourceRecord({
    networkProofId: 'proof_hotfix_source_rejected_001',
    tenantId,
    userId: 'source-test-user',
    url: 'https://content-farm.bad/restaurant-ad-benchmarks',
    purpose: 'hotfix source attribution candidate',
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 72,
    extractionStatus: 'SOURCE_REJECTED',
    extractedTextSample: 'Thin SEO aggregation page without a matching evidence passage.',
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_REJECTED'],
  });
  recordInternetSourceRecord({
    networkProofId: 'proof_hotfix_source_ronin_001',
    tenantId,
    userId: 'source-test-user',
    url: 'https://www.ronininc.org/',
    purpose: 'hotfix source attribution own-site irrelevant candidate | requested source: https://www.ronininc.org/',
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 4096,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: 'Ronin Inc Solomon release page. Product downloads and release notes.',
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });
  recordInternetSourceRecord({
    networkProofId: 'proof_hotfix_source_placeholder_001',
    tenantId,
    userId: 'source-test-user',
    url: 'https://example.org/',
    purpose: 'hotfix source attribution placeholder candidate | requested source: https://example.org/',
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 1256,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: 'Example Domain This domain is for use in illustrative examples in documents.',
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });
  recordInternetSourceRecord({
    networkProofId: 'proof_hotfix_source_cookie_001',
    tenantId,
    userId: 'source-test-user',
    url: 'https://news.example-ai-site.com/cookie-wall',
    purpose: 'hotfix source attribution cookie wall candidate | requested source: https://news.example-ai-site.com/cookie-wall',
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 1256,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: 'Cookie notice Accept all cookies Manage cookies Privacy choices before reading the article.',
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });

  const attributed = attachSourceMaterialsToEvaluation(
    baseRequest(tenantId, 'What happened in AI this month?'),
    baseResponse(true),
    tenantId,
  );

  const source = attributed.sourceMaterials?.[0] as Record<string, unknown> | undefined;
  const sourceTriage = attributed.sourceTriage as Record<string, unknown> | undefined;
  const acceptedSources = attributed.acceptedSources as Array<Record<string, unknown>> | undefined;
  const rejectedSources = attributed.rejectedSources as Array<Record<string, unknown>> | undefined;
  const accepted = acceptedSources?.find((entry) => String(entry.url).includes('openai.com'));
  const rejectedSeo = rejectedSources?.find((entry) => String(entry.url).includes('content-farm.bad'));
  const rejectedAntiBot = rejectedSources?.find((entry) => String(entry.url).includes('duckduckgo.com'));
  const rejectedLowAuthority = rejectedSources?.find((entry) => String(entry.url).includes('bing.com'));
  const rejectedRonin = rejectedSources?.find((entry) => String(entry.url).includes('ronininc.org'));
  const rejectedPlaceholder = rejectedSources?.find((entry) => String(entry.url).includes('example.org'));
  const rejectedCookieWall = rejectedSources?.find((entry) => String(entry.url).includes('cookie-wall'));

  check(
    'SRC-01 verified online decision includes source materials',
    attributed.internetUsed === true
      && Array.isArray(attributed.sourceMaterials)
      && attributed.sourceMaterials.length === 5
      && typeof source?.title === 'string'
      && attributed.sourceMaterials.some((entry: any) => entry.url === 'https://openai.com/news/ai-monthly-updates')
      && attributed.sourceMaterials.some((entry: any) => entry.fetchedUrl === record.url),
    `internetUsed=${attributed.internetUsed} sources=${attributed.sourceMaterials?.length ?? 0}`,
  );
  check(
    'SRC-02 source materials include proof id and hash',
    typeof source?.proofId === 'string'
      && String(source.proofId).length > 0
      && typeof source?.sourceHash === 'string'
      && String(source.sourceHash).length === 64
      && source.extractionState === 'SOURCE_EXTRACTED',
    `proof=${source?.proofId ?? 'missing'} hash=${source?.sourceHash ?? 'missing'}`,
  );
  check(
    'SRC-03 source triage exposes accepted and rejected evidence sets',
    sourceTriage?.schemaVersion === 'source-triage-v1'
      && Array.isArray(acceptedSources)
      && acceptedSources.length === 5
      && Array.isArray(rejectedSources)
      && rejectedSources.length >= 6
      && typeof attributed.sourceValidationPrompt === 'string'
      && attributed.sourceValidationPrompt.includes('Only these sources satisfied Solomon')
      && attributed.sourceValidationPrompt.includes('Source 5'),
    `accepted=${acceptedSources?.length ?? 0} rejected=${rejectedSources?.length ?? 0}`,
  );
  check(
    'SRC-04 accepted source includes governed validation metadata',
    accepted?.validationStatus === 'ACCEPTED'
      && accepted.usedInFinalConclusion === true
      && accepted.url === 'https://openai.com/news/ai-monthly-updates'
      && typeof accepted.publisher === 'string'
      && typeof accepted.retrievalTimestamp === 'string'
      && typeof accepted.relevanceStatus === 'string'
      && typeof accepted.authorityStatus === 'string'
      && typeof accepted.freshnessStatus === 'string'
      && typeof accepted.extractedRelevantPassage === 'string'
      && typeof accepted.confidenceImpact === 'string'
      && accepted.screenshotStatus === 'NOT_CAPTURED',
    `acceptedStatus=${accepted?.validationStatus ?? 'missing'} used=${String(accepted?.usedInFinalConclusion ?? 'missing')}`,
  );
  check(
    'SRC-04B accepted source materials carry honest screenshot metadata',
    Array.isArray(attributed.sourceMaterials)
      && attributed.sourceMaterials.length === 5
      && attributed.sourceMaterials.every((entry: any) => /^(CAPTURED|NOT_CAPTURED|FAILED|UNSUPPORTED)$/.test(String(entry.screenshotStatus)))
      && attributed.sourceMaterials.every((entry: any) => entry.screenshotStatus !== 'CAPTURED' || (typeof entry.previewUrl === 'string' && entry.previewUrl.length > 0 && typeof entry.screenshotPath === 'string' && entry.screenshotPath.length > 0))
      && attributed.sourceMaterials.every((entry: any) => !['FAILED', 'UNSUPPORTED'].includes(String(entry.screenshotStatus)) || typeof entry.screenshotFailureReason === 'string'),
    `statuses=${(attributed.sourceMaterials ?? []).map((entry: any) => entry.screenshotStatus).join(',')}`,
  );
  check(
    'SRC-05 rejected SEO source includes rejection reason and remains unused',
    rejectedSeo?.validationStatus === 'REJECTED'
      && rejectedSeo.usedInFinalConclusion === false
      && rejectedSeo.rejectionReason === 'insufficient evidence'
      && rejectedSeo.url === 'https://content-farm.bad/restaurant-ad-benchmarks'
      && typeof rejectedSeo.publisher === 'string'
      && typeof rejectedSeo.retrievalTimestamp === 'string'
      && typeof rejectedSeo.confidenceImpact === 'string',
    `rejectedStatus=${rejectedSeo?.validationStatus ?? 'missing'} reason=${String(rejectedSeo?.rejectionReason ?? 'missing')}`,
  );
  check(
    'SRC-06 anti-bot challenge source is rejected as retrieval failure and remains unused',
    rejectedAntiBot?.validationStatus === 'REJECTED'
      && rejectedAntiBot.usedInFinalConclusion === false
      && rejectedAntiBot.rejectionReason === 'retrieval failure'
      && String(rejectedAntiBot.url).includes('duckduckgo.com')
      && typeof rejectedAntiBot.publisher === 'string'
      && typeof rejectedAntiBot.retrievalTimestamp === 'string'
      && typeof rejectedAntiBot.confidenceImpact === 'string',
    `rejectedStatus=${rejectedAntiBot?.validationStatus ?? 'missing'} reason=${String(rejectedAntiBot?.rejectionReason ?? 'missing')}`,
  );
  check(
    'SRC-07 low-authority search source is rejected and remains unused',
    rejectedLowAuthority?.validationStatus === 'REJECTED'
      && rejectedLowAuthority.usedInFinalConclusion === false
      && rejectedLowAuthority.rejectionReason === 'search result page'
      && String(rejectedLowAuthority.url).includes('bing.com')
      && typeof rejectedLowAuthority.publisher === 'string'
      && typeof rejectedLowAuthority.retrievalTimestamp === 'string'
      && typeof rejectedLowAuthority.confidenceImpact === 'string',
    `rejectedStatus=${rejectedLowAuthority?.validationStatus ?? 'missing'} reason=${String(rejectedLowAuthority?.rejectionReason ?? 'missing')}`,
  );
  check(
    'SRC-08 owned Ronin/Solomon site is rejected for unrelated internet questions',
    rejectedRonin?.validationStatus === 'REJECTED'
      && rejectedRonin.usedInFinalConclusion === false
      && rejectedRonin.rejectionReason === 'irrelevant'
      && String(rejectedRonin.url).includes('ronininc.org'),
    `rejectedStatus=${rejectedRonin?.validationStatus ?? 'missing'} reason=${String(rejectedRonin?.rejectionReason ?? 'missing')}`,
  );
  check(
    'SRC-09 placeholder/example domains are rejected and remain unused',
    rejectedPlaceholder?.validationStatus === 'REJECTED'
      && rejectedPlaceholder.usedInFinalConclusion === false
      && rejectedPlaceholder.rejectionReason === 'placeholder domain'
      && String(rejectedPlaceholder.url).includes('example.org'),
    `rejectedStatus=${rejectedPlaceholder?.validationStatus ?? 'missing'} reason=${String(rejectedPlaceholder?.rejectionReason ?? 'missing')}`,
  );
  check(
    'SRC-10 internet-backed answer is bound to accepted/rejected evidence metadata and avoids generic boilerplate',
    typeof attributed.answer === 'string'
      && attributed.answer.includes('Executive Summary')
      && attributed.answer.includes('Narrated Summary')
      && attributed.answer.includes('Key Developments')
      && attributed.answer.includes('Evidence Summary')
      && attributed.answer.includes('Recommended Next Action')
      && !attributed.answer.includes('Internet-backed decision synthesis')
      && !/Skip Navigation|Cookie notice|Accept all cookies|Login prompt/i.test(attributed.answer)
      && !/Business Growth Framework|generic business|generic governance template/i.test(attributed.answer)
      && !attributed.answer.includes('Decision: Test response'),
    `answerPreview=${String(attributed.answer ?? '').slice(0, 180)}`,
  );
  check(
    'SRC-11 governed search mode uses default limits and target evidence count',
    sourceTriage?.researchMode === 'DEFAULT'
      && sourceTriage.candidateDiscoveryLimit === 25
      && sourceTriage.fetchLimit === 15
      && sourceTriage.targetAcceptedEvidence === 5
      && sourceTriage.minimumAcceptedEvidence === 2
      && sourceTriage.evidenceStatus === 'SUFFICIENT_EVIDENCE'
      && Array.isArray(sourceTriage.progressStages)
      && sourceTriage.progressStages.some((stage: unknown) => String(stage).includes('candidate pages discovered')),
    `mode=${String(sourceTriage?.researchMode ?? 'missing')} target=${String(sourceTriage?.targetAcceptedEvidence ?? 'missing')}`,
  );
  check(
    'SRC-12 explicit deep research expands candidate and fetch limits internally',
    (() => {
      const mode = resolveGovernedResearchMode(baseRequest(tenantId, 'Run deep research on AI infrastructure this month.'));
      return mode.mode === 'DEEP_RESEARCH'
        && mode.candidateDiscoveryLimit === 50
        && mode.fetchLimit === 30
        && mode.targetAcceptedEvidence === 10;
    })(),
    'deep research mode resolves to 50 candidates, 30 fetches, target 10 accepted',
  );
  check(
    'SRC-13 cookie wall candidates are rejected with explicit reason',
    rejectedCookieWall?.validationStatus === 'REJECTED'
      && rejectedCookieWall.usedInFinalConclusion === false
      && rejectedCookieWall.rejectionReason === 'cookie wall',
    `reason=${String(rejectedCookieWall?.rejectionReason ?? 'missing')}`,
  );

  const localOnly = attachSourceMaterialsToEvaluation(
    baseRequest(noSourceTenantId, 'Give a local-only restaurant ad decision.'),
    baseResponse(false),
    noSourceTenantId,
  );
  check(
    'SRC-14 local-only mode does not invent source attribution',
    localOnly.internetUsed === false
      && Array.isArray(localOnly.sourceMaterials)
      && localOnly.sourceMaterials.length === 0
      && Array.isArray(localOnly.acceptedSources)
      && localOnly.acceptedSources.length === 0
      && Array.isArray(localOnly.rejectedSources)
      && localOnly.rejectedSources.length === 0
      && localOnly.internetDisclosure === 'No external sources used.',
    `internetUsed=${localOnly.internetUsed} disclosure=${localOnly.internetDisclosure ?? 'missing'}`,
  );

  const limitedTenantId = `source-limited-${Date.now()}`;
  createTenant(limitedTenantId, 'Source Limited Tenant', 'standard');
  recordInternetSourceRecord({
    networkProofId: 'proof_limited_source_001',
    tenantId: limitedTenantId,
    userId: 'source-test-user',
    url: 'https://openai.com/news/single-ai-update',
    purpose: 'limited source attribution | requested source: https://openai.com/news/single-ai-update',
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 1256,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: 'One usable source survived validation, which is not enough for the normal minimum evidence threshold.',
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });
  const limited = attachSourceMaterialsToEvaluation(
    baseRequest(limitedTenantId, 'What happened in AI this month?'),
    baseResponse(true),
    limitedTenantId,
  );
  check(
    'SRC-15 fewer than two accepted sources returns LIMITED EVIDENCE',
    limited.internetUsed === true
      && Array.isArray(limited.sourceMaterials)
      && limited.sourceMaterials.length === 1
      && String(limited.answer).startsWith('LIMITED EVIDENCE')
      && (limited.sourceTriage as Record<string, unknown>)?.evidenceStatus === 'LIMITED_EVIDENCE',
    `sources=${limited.sourceMaterials?.length ?? 0} status=${String((limited.sourceTriage as Record<string, unknown>)?.evidenceStatus ?? 'missing')}`,
  );

  const queryBoundTenantId = `source-query-bound-${Date.now()}`;
  createTenant(queryBoundTenantId, 'Source Query Binding Tenant', 'standard');
  for (const [topic, passage] of [
    ['ai-week', 'This week in AI included a new governed research release.'],
    ['capital-france', 'Paris is the capital of France.'],
  ] as const) {
    const url = `https://knowledge.openai.com/api/evidence?topic=${topic}`;
    recordInternetSourceRecord({
      networkProofId: `proof_query_bound_${topic}`,
      tenantId: queryBoundTenantId,
      userId: 'source-test-user',
      url,
      purpose: `query-bound source attribution | requested source: ${url}`,
      statusCode: 200,
      contentType: 'application/json',
      contentLength: 512,
      extractionStatus: 'SOURCE_EXTRACTED',
      extractedTextSample: JSON.stringify({ sample: passage }),
      state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
    });
  }
  const queryBoundRequest = {
    ...baseRequest(queryBoundTenantId, 'What happened in AI this week?'),
    structuredInputs: {
      sourceUrl: 'https://knowledge.openai.com/api/evidence?topic=ai-week',
      sourceUrls: ['https://knowledge.openai.com/api/evidence?topic=ai-week'],
    },
  };
  const queryBound = attachSourceMaterialsToEvaluation(
    queryBoundRequest,
    baseResponse(true),
    queryBoundTenantId,
  );
  check(
    'SRC-16 query-bearing source endpoints cannot reuse evidence from a previous question',
    Array.isArray(queryBound.sourceMaterials)
      && queryBound.sourceMaterials.length === 1
      && String(queryBound.sourceMaterials[0]?.url).includes('topic=ai-week')
      && !JSON.stringify(queryBound.sourceMaterials).includes('capital-france')
      && !String(queryBound.answer).includes('Paris is the capital'),
    `sources=${(queryBound.sourceMaterials ?? []).map((entry) => entry.url).join(',')}`,
  );

  const referenceIndexTenantId = `source-reference-index-${Date.now()}`;
  createTenant(referenceIndexTenantId, 'Source Reference Index Tenant', 'standard');
  for (const [proofId, url, passage] of [
    ['proof_wikipedia_reference_001', 'https://en.wikipedia.org/wiki/Paris', 'Paris is the capital and largest city of France.'],
    ['proof_wikipedia_reference_002', 'https://en.wikipedia.org/wiki/France', 'France has Paris as its capital.'],
  ] as const) {
    recordInternetSourceRecord({
      networkProofId: proofId,
      tenantId: referenceIndexTenantId,
      userId: 'source-test-user',
      url,
      purpose: `Wikipedia citation-discovery bridge | requested source: ${url}`,
      statusCode: 200,
      contentType: 'text/html',
      contentLength: 4096,
      extractionStatus: 'SOURCE_EXTRACTED',
      extractedTextSample: passage,
      state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
    });
  }
  const referenceIndexResult = attachSourceMaterialsToEvaluation(
    baseRequest(referenceIndexTenantId, 'What is the capital of France?'),
    baseResponse(true),
    referenceIndexTenantId,
  );
  check(
    'SRC-17 Wikipedia pages are discovery indexes, never accepted factual grounding',
    referenceIndexResult.internetUsed === false
      && Array.isArray(referenceIndexResult.sourceMaterials)
      && referenceIndexResult.sourceMaterials.length === 0
      && Array.isArray(referenceIndexResult.rejectedSources)
      && referenceIndexResult.rejectedSources.length === 2
      && referenceIndexResult.rejectedSources.every((entry: any) => entry.rejectionReason === 'reference index')
      && !String(referenceIndexResult.answer).includes('Paris is the capital'),
    `accepted=${referenceIndexResult.sourceMaterials?.length ?? 0} rejected=${referenceIndexResult.rejectedSources?.length ?? 0}`,
  );

  // Answer-first grounded summaries: the finding leads, a real-publisher attribution
  // follows, counts/audit prose no longer front-run the answer. Reuses the 5-source
  // `attributed` (SUFFICIENT_EVIDENCE) and single-source `limited` (LIMITED_EVIDENCE)
  // results already computed above — no live network.
  const lead = (s: string) => s.split(/(?<=[.!?])\s+/)[0].trim();
  const attributedNarrated = String(attributed.narratedSummary ?? '');
  const attributedExec = String(attributed.executiveSummary ?? '');
  const attributedKeyPoint0 = String((attributed.keyPoints ?? [])[0] ?? '');
  const attributedPrimaryPublisher = String((attributed.sourceMaterials?.[0] as Record<string, unknown> | undefined)?.publisher ?? '');
  check(
    'SRC-ANSWER-FIRST-1 sufficient-evidence summaries lead with the finding, not the audit',
    !/^I found\b/i.test(lead(attributedNarrated))
      && !/^\d/.test(lead(attributedNarrated))
      && !/^Only\b/i.test(lead(attributedNarrated))
      && !/^LIMITED\b/i.test(lead(attributedNarrated))
      && lead(attributedNarrated) === attributedKeyPoint0
      && lead(attributedExec) === attributedKeyPoint0
      && !attributedNarrated.includes('inspect Source')
      && !attributedNarrated.includes('usable reference')
      && !attributedNarrated.includes('set aside')
      && !attributedNarrated.includes('below the normal minimum')
      && attributedPrimaryPublisher.length > 0
      && attributedNarrated.includes(attributedPrimaryPublisher),
    `lead=${JSON.stringify(lead(attributedNarrated))} publisher=${attributedPrimaryPublisher}`,
  );

  const limitedNarrated = String(limited.narratedSummary ?? '');
  const limitedLead = lead(limitedNarrated);
  const limitedRemainder = limitedNarrated.slice(limitedLead.length);
  check(
    'SRC-ANSWER-FIRST-2 limited-evidence summary leads with the finding; limitation trails; LIMITED prefix intact',
    !/^\d/.test(limitedLead)
      && !/^Only\b/i.test(limitedLead)
      && !/^LIMITED\b/i.test(limitedLead)
      && !/single|one source|starting point/i.test(limitedLead)
      && /single|one source|starting point/i.test(limitedRemainder)
      && String(limited.answer).startsWith('LIMITED EVIDENCE'),
    `lead=${JSON.stringify(limitedLead)} answerStart=${String(limited.answer).slice(0, 20)}`,
  );

  const failed = results.filter((result) => !result.pass).length;
  console.log('\n============================================================');
  console.log(`  SOURCE ATTRIBUTION: ${results.length - failed}/${results.length} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
