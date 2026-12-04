#!/usr/bin/env tsx
// Regression: the topical-relevance gate must match query terms on WORD BOUNDARIES, not raw
// substring. Before the fix, topicalOverlap() used haystack.includes(term), so a query term counted
// as present inside a longer unrelated word — 'cost' inside 'costume', 'ford' inside 'stafford' —
// reaching the 0.5 DIRECT threshold and admitting an off-topic page as governed evidence for a
// question it says nothing about.
//
// FAILING-FIRST: revert server/src/runtime/source-attribution.ts line ~649 from
//   const matchedTerms = terms.filter((term) => haystackTokens.has(term));
// back to
//   const matchedTerms = terms.filter((term) => haystack.includes(term));
// (and delete the haystackTokens line). The decoy "costume collection in Stafford" page then matches
// both 'cost' (in 'costume') and 'ford' (in 'stafford') as substrings, scores 1.0 → DIRECT, and is
// ACCEPTED — the TB-01 "decoy is not accepted" assertion fails.
import assert from 'node:assert/strict';
import { initDb } from '../../server/src/storage/db.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { recordInternetSourceRecord } from '../../server/src/storage/network-proof.js';
import { collectVerifiedSourceMaterials } from '../../server/src/runtime/source-attribution.js';

function main(): void {
  initDb();
  const tenantId = `token-boundary-${Date.now()}`;
  createTenant(tenantId, 'Token Boundary Tenant', 'standard');

  // Decoy: contains the query terms ONLY as substrings of unrelated words ('cost' inside 'costume',
  // 'ford' inside 'Stafford') — never as standalone words. It says nothing about the cost of a Ford.
  const decoyUrl = 'https://www.staffordtheatre.org/costume-collection';
  recordInternetSourceRecord({
    networkProofId: 'proof_token_boundary_decoy',
    tenantId,
    userId: 'token-boundary-user',
    url: decoyUrl,
    purpose: `token boundary decoy | requested source: ${decoyUrl}`,
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 512,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: JSON.stringify({
      proofId: 'proof_token_boundary_decoy',
      sample: 'The community theatre in Stafford unveiled its new costume collection for the autumn season, with elaborate costume designs handmade by local volunteers.',
    }),
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });

  // Genuine: genuinely about the cost of a Ford — 'cost' and 'Ford' appear as whole words.
  const genuineUrl = 'https://www.autonews.com/ownership/ford-truck-cost-analysis';
  recordInternetSourceRecord({
    networkProofId: 'proof_token_boundary_genuine',
    tenantId,
    userId: 'token-boundary-user',
    url: genuineUrl,
    purpose: `token boundary genuine | requested source: ${genuineUrl}`,
    statusCode: 200,
    contentType: 'text/html',
    contentLength: 512,
    extractionStatus: 'SOURCE_EXTRACTED',
    extractedTextSample: JSON.stringify({
      proofId: 'proof_token_boundary_genuine',
      sample: 'A full ownership cost breakdown for a Ford pickup: the total cost of a Ford truck including purchase price, fuel, and maintenance over five years.',
    }),
    state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
  });

  const materials = collectVerifiedSourceMaterials(tenantId, 5, [], 'cost of Ford');
  const decoy = materials.find((m) => m.url === decoyUrl);
  const genuine = materials.find((m) => m.url === genuineUrl);

  // TB-01: a page whose only "match" is a substring of an unrelated word does NOT reach the DIRECT
  // relevance threshold, so it is dropped by the relevance gate and never surfaced as evidence.
  assert.equal(
    decoy,
    undefined,
    `TB-01 decoy (substring-only 'costume'/'stafford') must not be accepted as evidence for 'cost of Ford' — got relevanceStatus=${decoy?.relevanceStatus ?? 'absent'}`,
  );

  // TB-02: a page that genuinely contains the whole words 'cost' and 'Ford' still reaches DIRECT.
  assert.ok(genuine, 'TB-02 genuine cost-of-Ford page must survive the relevance gate');
  assert.equal(
    genuine.relevanceStatus,
    'DIRECT',
    `TB-02 genuine page must reach DIRECT relevance — got ${genuine.relevanceStatus}`,
  );

  console.log('source-attribution token-boundary: substring-only match rejected, whole-word match DIRECT');
}

main();
