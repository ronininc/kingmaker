import { strict as assert } from 'node:assert';
import {
  confidenceSupportedByEvidence,
  claimedConfidence,
  standardizeEvaluationResponse,
  rebuildEvidenceAfterSourceAttribution,
} from '../../server/src/runtime/evaluation-response.js';
import { buildAnswerEvidence } from '../../server/src/intelligence/answer-evidence.js';
import { initDb, getDb } from '../../server/src/storage/db.js';
import { getCertificate } from '../../server/src/storage/certificates.js';
import { createTenant } from '../../server/src/storage/tenants.js';
import { recordInternetSourceRecord } from '../../server/src/storage/network-proof.js';
import { evaluateDecision } from '../../server/src/runtime/decision-engine.js';
import { attachSourceMaterialsToEvaluation } from '../../server/src/runtime/source-attribution.js';
import { resolveRuntimeSystemState } from '../../server/src/runtime/system-state.js';
import { findDecisionLedgerRecord } from '../../server/src/storage/ledger.js';

// CONFIDENCE MUST BE SUPPORTED BY EVIDENCE.
//
// The defect: engines stated confidence as a LITERAL. informational-engine.ts returned 0.9 for its
// GENERAL fallback — the branch that means "I did not recognise this topic at all" — so Solomon
// could answer out of a business-advice template, cite nothing, and report 90% confidence. The
// number was decoration, not a measurement, and it was highest exactly when Solomon knew least.
//
// The rule pinned here: confidence is a CEILING set by evidence. Never a boost.

let passed = 0;
const check = (name: string, fn: () => void) => { fn(); passed += 1; console.log(`  ok  ${name}`); };

// --- The ceiling ------------------------------------------------------------------------------
check('an ungrounded answer cannot claim high confidence', () => {
  assert.equal(confidenceSupportedByEvidence(0.9, { sufficiency: 'ungrounded' }), 0.35);
  assert.equal(confidenceSupportedByEvidence(0.92, { sufficiency: 'ungrounded' }), 0.35);
  assert.equal(confidenceSupportedByEvidence(1, { sufficiency: 'ungrounded' }), 0.35);
});

check('partially grounded answers are capped below grounded ones', () => {
  assert.equal(confidenceSupportedByEvidence(0.92, { sufficiency: 'partial' }), 0.6);
  assert.equal(confidenceSupportedByEvidence(0.5, { sufficiency: 'partial' }), 0.5, 'a ceiling never raises');
});

check('a grounded answer keeps the confidence its engine earned', () => {
  assert.equal(confidenceSupportedByEvidence(0.92, { sufficiency: 'grounded' }), 0.92);
  assert.equal(confidenceSupportedByEvidence(1, { sufficiency: 'grounded' }), 1, 'deterministic answers stay at 1.0');
});

check('it is a ceiling, never a boost — an unsure engine stays unsure', () => {
  assert.equal(confidenceSupportedByEvidence(0.1, { sufficiency: 'grounded' }), 0.1);
  assert.equal(confidenceSupportedByEvidence(0.2, { sufficiency: 'partial' }), 0.2);
});

check('missing or malformed inputs fail closed, never open', () => {
  assert.equal(confidenceSupportedByEvidence(undefined, { sufficiency: 'grounded' }), 0);
  assert.equal(confidenceSupportedByEvidence(NaN, { sufficiency: 'grounded' }), 0);
  assert.equal(confidenceSupportedByEvidence(0.9, null), 0.35, 'no evidence object ⇒ treated as ungrounded');
  assert.equal(confidenceSupportedByEvidence(0.9, { sufficiency: 'nonsense' }), 0.35);
  assert.equal(confidenceSupportedByEvidence(-5, { sufficiency: 'grounded' }), 0, 'never negative');
});

// --- End to end against the REAL evidence builder ----------------------------------------------
check('the original defect is closed: template answer + no sources ⇒ low confidence', () => {
  // "what is the capital of France" answered from a business template with nothing fetched.
  const evidence = buildAnswerEvidence({
    query: 'what is the capital of France',
    answerText: 'Solomon answers business-advice questions directly with practical levers.',
  });
  assert.equal(evidence.sufficiency, 'ungrounded');
  assert.equal(confidenceSupportedByEvidence(0.9, evidence), 0.35, 'no longer 0.9 with nothing behind it');
});

check('a deterministic answer is unaffected — it is genuinely certain', () => {
  const evidence = buildAnswerEvidence({ query: 'what time is it' });
  assert.equal(evidence.sufficiency, 'grounded');
  assert.equal(confidenceSupportedByEvidence(1, evidence), 1);
});

check('a complex question with only web hits is capped at partial', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ title: `R${i}`, url: `https://b${i}.com/p`, domain: `b${i}.com` }));
  const evidence = buildAnswerEvidence({ query: 'should I migrate to microservices', retrievalSources: many, internetUsed: true });
  assert.equal(evidence.sufficiency, 'partial');
  assert.equal(confidenceSupportedByEvidence(0.92, evidence), 0.6, '40 sources of one kind is not high confidence');
});

// --- The ceiling must not become a RATCHET ------------------------------------------------------
//
// The ceiling is applied at more than one stage, and source attribution runs LATE — several steps
// after the decision engine has already written the ledger. So an answer is routinely capped while
// it still looks ungrounded, and only afterwards do its real sources arrive.
//
// Each stage must therefore recompute from the engine's ORIGINAL claim. Recomputing from the
// already-capped value turns a ceiling into a one-way ratchet: re-capping 0.35 against a `grounded`
// ceiling of 1 is a no-op, so an answer proven grounded stays pinned at the ungrounded 0.35 it no
// longer deserves, and the operator is shown a number lower than the evidence supports.
//
// That is exactly what happened: preCapConfidence was set on the engine's local result object but
// carried in neither the ledger payload nor the returned object, so the value the recomputation
// needed was discarded at the engine boundary and every downstream reader fell back to the cap.

check('the original claim survives the cap — and is never exceeded', () => {
  assert.equal(claimedConfidence({ confidence: 0.35, preCapConfidence: 0.775 }), 0.775);
  assert.equal(claimedConfidence({ confidence: 0.35 }), 0.35, 'no pre-cap value ⇒ the current one');
  // A ceiling, never a boost. Restoring the claim cannot lift an answer past what it claimed.
  assert.equal(claimedConfidence({ confidence: 0.9, preCapConfidence: 0.9 }), 0.9);
  // Malformed or inverted inputs must not lower confidence outside an evidence judgement.
  assert.equal(claimedConfidence({ confidence: 0.5, preCapConfidence: 0.2 }), 0.5);
  assert.equal(claimedConfidence({ confidence: 0.5, preCapConfidence: NaN }), 0.5);
});

check('restoring the claim still cannot ground an ungrounded answer', () => {
  // The whole point: the recomputation reopens the ceiling, it does not remove it. An answer with
  // nothing behind it is capped at 0.35 no matter how confident the engine originally was.
  const evidence = buildAnswerEvidence({
    query: 'what is the capital of France',
    answerText: 'Solomon answers business-advice questions directly with practical levers.',
  });
  assert.equal(evidence.sufficiency, 'ungrounded');
  const claim = claimedConfidence({ confidence: 0.35, preCapConfidence: 0.775 });
  assert.equal(confidenceSupportedByEvidence(claim, evidence), 0.35, 'still capped, not restored');
});

async function engineChecks(): Promise<void> {
  initDb();
  const tenantId = `conf-coupling-${Date.now()}`;
  createTenant(tenantId, 'Confidence Coupling Tenant', 'standard');

  // Real verified sources for this tenant. Source attribution attaches these to the response LATER
  // in the route — long after evaluateDecision has capped and persisted.
  for (const [proofId, url, sample] of [
    ['proof_coupling_001', 'https://www.reuters.com/markets/coffee-prices-2026', 'Arabica coffee futures rose 18 percent this quarter on constrained Brazilian supply.'],
    ['proof_coupling_002', 'https://www.usda.gov/coffee-outlook', 'USDA reports global coffee output down 4 percent year over year.'],
    ['proof_coupling_003', 'https://www.bloomberg.com/coffee-costs', 'Wholesale roasted coffee costs climbed steadily through the first half of 2026.'],
  ] as const) {
    recordInternetSourceRecord({
      networkProofId: proofId,
      tenantId,
      userId: 'coupling-operator',
      url,
      purpose: `confidence coupling | requested source: ${url}`,
      statusCode: 200,
      contentType: 'text/html',
      contentLength: 2200,
      extractionStatus: 'SOURCE_EXTRACTED',
      extractedTextSample: JSON.stringify({ proofId, sample, screenshotStatus: 'NOT_CAPTURED' }),
      state: ['INTERNET_APPROVED', 'INTERNET_FETCH_ATTEMPTED', 'SOURCE_EXTRACTED'],
    });
  }

  const request = {
    tenantId,
    userId: 'coupling-operator',
    query: 'Based on the latest online sources, what is the current trend in wholesale coffee prices?',
    framework: 'general',
    governanceMode: 'standard' as const,
    inquiryPipelineState: { internetUsed: true, onlineApproved: true },
  };

  const raw = await evaluateDecision(request as never);

  check('the engine carries its original claim OUT, not just onto its local result', () => {
    // Before the fix this was undefined: preCapConfidence was set on the engine's local aiResult and
    // then dropped at the return boundary, so nothing downstream could ever read it.
    assert.equal(typeof raw.preCapConfidence, 'number', 'preCapConfidence must reach the caller');
    assert.ok(
      (raw.preCapConfidence as number) > raw.confidence,
      `claim ${raw.preCapConfidence} must exceed the capped ${raw.confidence}`,
    );
  });

  check('the ledger records BOTH numbers, so the correction stays reproducible from the audit', () => {
    const ledger = findDecisionLedgerRecord(raw.decisionId, tenantId);
    assert.ok(ledger, 'decision must be in the ledger');
    const payload = JSON.parse(ledger.responsePayload) as { confidence?: number; preCapConfidence?: number };
    // The audited confidence is still exactly what the engine reported — unchanged by this fix.
    assert.equal(payload.confidence, raw.confidence, 'ledger confidence must match the engine');
    // ...and the claim it was capped from is now recorded alongside it, rather than surviving only
    // as prose in a confidenceDrivers string.
    assert.equal(payload.preCapConfidence, raw.preCapConfidence, 'ledger must record the claim too');
  });

  const runtimeState = await resolveRuntimeSystemState();
  const standardized = standardizeEvaluationResponse(request as never, raw as never, 'trace-coupling', runtimeState);

  check('the funnel preserves the original claim instead of overwriting it with the cap', () => {
    // If this stage wrote its INCOMING confidence here, an engine-capped 0.775 → 0.35 followed by a
    // funnel cap 0.35 → 0.20 would record 0.35 as "the claim" — rebuilding the ratchet one stage
    // further down the route.
    assert.equal(standardized.preCapConfidence, raw.preCapConfidence);
  });

  const attributed = attachSourceMaterialsToEvaluation(request as never, standardized, tenantId);
  const rebuilt = rebuildEvidenceAfterSourceAttribution(request as never, attributed);

  check('a genuinely grounded answer is no longer pinned at the ungrounded ceiling', () => {
    assert.ok(
      ((attributed as { sourceMaterials?: unknown[] }).sourceMaterials?.length ?? 0) > 0,
      'sources must actually be attached, or this proves nothing',
    );
    assert.equal(rebuilt.answerEvidence?.sufficiency, 'grounded');
    // Before the fix: 0.35 — the ungrounded ceiling, with three verified sources sitting on the
    // response. The recomputation is still bounded by the hallucination rail, so this is a restored
    // ceiling and not a free climb back to the engine's 0.775 claim.
    assert.ok(
      rebuilt.confidence > raw.confidence,
      `grounded answer must clear the ungrounded cap (got ${rebuilt.confidence}, engine ${raw.confidence})`,
    );
    assert.ok(
      rebuilt.confidence <= (raw.preCapConfidence as number),
      'the recomputation must never exceed the engine\'s own claim',
    );
  });

  // --- The audited number must never be the flattering one ---------------------------------------
  //
  // There is more than one ceiling. The anti-hallucination rail caps an answer that asserts
  // unsupported specifics harder (0.20) than thin sourcing does (0.35) — and it used to run ONLY in
  // the funnel stages, which are downstream of the ledger write. So "What is the capital of France?"
  // answered from a business template was shown to the operator at 0.20 while the ledger, the
  // decisions row and the signed certificate all recorded 0.35.
  //
  // Of those two numbers the AUDITED one was the higher. That is the precise inversion 35e2310 was
  // written to close, reintroduced through a second ceiling that commit did not know about: a
  // downloadable certificate printing a more confident number than the console ever showed.
  const railRequest = {
    tenantId,
    userId: 'coupling-operator',
    query: 'What is the capital of France?',
    framework: 'general',
    governanceMode: 'standard' as const,
  };
  const railRaw = await evaluateDecision(railRequest as never);
  const railState = await resolveRuntimeSystemState();
  const railStandardized = standardizeEvaluationResponse(railRequest as never, railRaw as never, 'trace-rail', railState);
  const railAttributed = attachSourceMaterialsToEvaluation(railRequest as never, railStandardized, tenantId);
  const railApi = rebuildEvidenceAfterSourceAttribution(railRequest as never, railAttributed);

  check('the hallucination rail reaches the audit, not just the API response', () => {
    const grounding = (railStandardized as { answerGrounding?: { verdict?: string; checkedCount?: number } }).answerGrounding;
    // Guard the premise: if the rail does not bite for this answer, the rest proves nothing.
    assert.equal(grounding?.verdict, 'UNGROUNDED');
    assert.ok((grounding?.checkedCount ?? 0) > 0, 'the rail must have checked real specifics');

    const ledger = findDecisionLedgerRecord(railRaw.decisionId, tenantId);
    assert.ok(ledger, 'decision must be in the ledger');
    const audited = (JSON.parse(ledger.responsePayload) as { confidence?: number }).confidence;
    const row = getDb().prepare('SELECT confidence FROM decisions WHERE id = ?').get(railRaw.decisionId) as { confidence?: number } | undefined;
    const cert = getCertificate(railRaw.decisionId, tenantId);
    const certConfidence = cert ? (JSON.parse(cert.jsonPayload) as { confidence?: number }).confidence : undefined;

    // Before the fix: audited/row/certificate 0.35, API 0.20.
    assert.equal(audited, railApi.confidence, 'ledger must report the number the operator is shown');
    assert.equal(row?.confidence, railApi.confidence, 'decisions row must report it too');
    assert.equal(certConfidence, railApi.confidence, 'the signed certificate must report it too');
    // And it must be the RAIL's ceiling that bound it, not merely the evidence one.
    assert.equal(railApi.confidence, 0.2, 'the rail ceiling is what this answer earns');
  });
}

engineChecks()
  .then(() => {
    console.log(`\nconfidence-evidence coupling: ${passed}/${passed} passed`);
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
