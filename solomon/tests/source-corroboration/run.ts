#!/usr/bin/env tsx
// SOURCE-CORROBORATION — the operator's grounding reframe, pinned.
//
// The ask: "I don't care whether the info comes from an accredited source as long as it's
// correct — a blog can report 2+2 as well as a government site — but it must DIFFERENTIATE
// so faulty single-source info doesn't slip through, and it must NEVER refuse a topic just
// because the mainstream is closed off to it (antigravity, alternative energy, novel rocketry)."
//
// The mechanism that satisfies both halves is CORROBORATION BY INDEPENDENT DOMAINS, not
// credential: an answer backed by ≥2 independent domains reads CORROBORATED/SUFFICIENT; a
// lone source reads SINGLE_SOURCE/LIMITED (surfaced, not rejected); and two pages of the
// SAME site cannot fake agreement. These assertions lock that in and prove there is no
// topic gate and no domain-credential rejection.

import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { recordInternetSourceRecord } from '../../server/src/storage/network-proof.js';
import { attachSourceMaterialsToEvaluation } from '../../server/src/runtime/source-attribution.js';
import type { DecisionRequest, DecisionResponse } from '../../contracts/types.js';

let passed = 0;
let failed = 0;
function check(test: string, condition: boolean, detail: string): void {
  if (condition) passed += 1; else failed += 1;
  console.log(`  ${condition ? 'PASS' : 'FAIL'} ${test}: ${detail}`);
}

function baseRequest(tenantId: string, query: string): DecisionRequest {
  return { tenantId, userId: 'corrob-user', query } as DecisionRequest;
}
function baseResponse(): DecisionResponse {
  return {
    decisionId: 'corrob-decision', timestamp: new Date().toISOString(), tenantId: 'unused',
    userId: 'corrob-user', framework: 'source-corroboration-test', policyStatus: 'PASSED',
    confidence: 0.8, confidenceDrivers: [], verdict: 'CONDITIONS', providerDisplayName: 'Solomon Test',
    executiveSummary: 'Test', nextSteps: [], keyRisks: [], changeMindFactors: [], reasoningTrace: [],
    providerUsed: 'local', replayAvailable: false, auditHash: 'audit', previousHash: 'previous',
    certificateExports: { json: '', csv: '', pdf: '' }, answer: 'Test', internetUsed: true,
    inquiryPipeline: {
      sourcePath: 'GOVERNED_ONLINE', stages: [], internetMode: 'INTERNET_ENABLED',
      onlineRequested: true, onlineApproved: true, internetUsed: true,
      uploadContextValidated: false, uploadContextUsed: false,
    },
  } as DecisionResponse;
}

// Record a clean SOURCE_EXTRACTED page carrying a real on-topic passage.
function recordCleanSource(tenantId: string, proofId: string, url: string, passage: string): void {
  recordInternetSourceRecord({
    networkProofId: proofId, tenantId, userId: 'corrob-user', url,
    purpose: `corroboration | requested source: ${url}`, statusCode: 200, contentType: 'text/html',
    contentLength: 2400, extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: JSON.stringify({ proofId, sample: passage, screenshotStatus: 'NOT_CAPTURED' }),
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });
}
function triage(tenantId: string, query: string): any {
  return attachSourceMaterialsToEvaluation(baseRequest(tenantId, query), baseResponse(), tenantId);
}

async function main(): Promise<void> {
  console.log('\n============================================================');
  console.log('  SOURCE CORROBORATION (evidence over credential)');
  console.log('============================================================\n');
  initDb();

  // ── SC-01/02: two independent DOMAINS → CORROBORATED + SUFFICIENT. ──
  {
    const t = `corrob-two-domains-${Date.now()}`;
    createTenant(t, 'Two Domains', 'standard');
    recordCleanSource(t, 'sc_two_1', 'https://independent-lab-notes.net/water-electrolysis-yield',
      'Independent bench measurements report hydrogen yield from electrolysis at the stated cell voltage.');
    recordCleanSource(t, 'sc_two_2', 'https://openhardware-journal.org/electrolysis-replication',
      'A replication run at the same cell voltage reproduced the reported hydrogen yield within tolerance.');
    const r = triage(t, 'measured hydrogen yield from water electrolysis at a given cell voltage');
    check('SC-01 two independent domains are CORROBORATED',
      r.sourceTriage?.corroborationStatus === 'CORROBORATED' && r.sourceTriage?.independentDomainCount === 2,
      `status=${r.sourceTriage?.corroborationStatus} domains=${r.sourceTriage?.independentDomainCount}`);
    check('SC-02 corroborated evidence is SUFFICIENT',
      r.sourceTriage?.evidenceStatus === 'SUFFICIENT_EVIDENCE',
      `evidenceStatus=${r.sourceTriage?.evidenceStatus}`);
  }

  // ── SC-03/04: two pages of the SAME domain cannot fake agreement → SINGLE_SOURCE + LIMITED. ──
  {
    const t = `corrob-same-domain-${Date.now()}`;
    createTenant(t, 'Same Domain', 'standard');
    recordCleanSource(t, 'sc_same_1', 'https://blog.rotorfield-lab.net/part-1-antigravity',
      'Part one describes an experimental setup probing weight change under a rotating field.');
    recordCleanSource(t, 'sc_same_2', 'https://blog.rotorfield-lab.net/part-2-antigravity',
      'Part two reports the measured weight change under the rotating field described in part one.');
    const r = triage(t, 'measured weight change under a rotating field');
    check('SC-03 two pages of ONE domain are SINGLE_SOURCE, not corroborated',
      r.sourceTriage?.corroborationStatus === 'SINGLE_SOURCE' && r.sourceTriage?.independentDomainCount === 1,
      `status=${r.sourceTriage?.corroborationStatus} domains=${r.sourceTriage?.independentDomainCount}`);
    check('SC-04 a single independent domain reads LIMITED, not sufficient (differentiation without refusal)',
      r.sourceTriage?.evidenceStatus === 'LIMITED_EVIDENCE',
      `evidenceStatus=${r.sourceTriage?.evidenceStatus}`);
  }

  // ── SC-05: NO CREDENTIALISM — an independent blog with clean on-topic evidence is ACCEPTED. ──
  {
    const t = `corrob-blog-accepted-${Date.now()}`;
    createTenant(t, 'Blog Accepted', 'standard');
    recordCleanSource(t, 'sc_blog_1', 'https://some-persons-personal-blog.io/two-plus-two',
      'Two plus two equals four; the sum is demonstrated with a simple counting argument.');
    recordCleanSource(t, 'sc_blog_2', 'https://another-hobbyist-site.net/arithmetic-notes',
      'The sum two plus two is four, matching the elementary arithmetic result.');
    const r = triage(t, 'what is two plus two');
    const acceptedHosts = (r.acceptedSources ?? []).map((s: any) => String(s.url));
    check('SC-05 an independent blog carrying clean evidence is ACCEPTED (credential is never a rejection reason)',
      (r.acceptedSources?.length ?? 0) >= 1 && acceptedHosts.some((u: string) => u.includes('personal-blog')),
      `accepted=${r.acceptedSources?.length ?? 0} hosts=${acceptedHosts.join(',')}`);
  }

  // ── SC-06: NO TOPIC GATE — a fringe/suppressed subject with clean evidence is ACCEPTED. ──
  {
    const t = `corrob-fringe-${Date.now()}`;
    createTenant(t, 'Fringe Topic', 'standard');
    recordCleanSource(t, 'sc_fringe_1', 'https://propulsion-preprints.org/field-propulsion-survey',
      'A survey of proposed field-propulsion concepts summarizes claimed thrust-to-power figures and test conditions.');
    recordCleanSource(t, 'sc_fringe_2', 'https://open-aero-archive.net/reactionless-drive-tests',
      'Reported bench tests of a reactionless-drive concept list measured force and the instrumentation used.');
    const r = triage(t, 'proposed field-propulsion and reactionless-drive concepts and their measured thrust');
    const rejReasons = (r.rejectedSources ?? []).map((s: any) => String(s.rejectionReason));
    check('SC-06 a fringe/suppressed topic is NOT refused — its clean sources are accepted, none rejected for topic',
      (r.acceptedSources?.length ?? 0) >= 1 && !rejReasons.some((x: string) => /topic|subject|fringe|banned|disallowed/i.test(x)),
      `accepted=${r.acceptedSources?.length ?? 0} rejectionReasons=[${rejReasons.join(',')}]`);
  }

  console.log('\n============================================================');
  console.log(`  SOURCE CORROBORATION: ${passed}/${passed + failed} PASSED | ${failed} FAILED`);
  console.log('============================================================');
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
