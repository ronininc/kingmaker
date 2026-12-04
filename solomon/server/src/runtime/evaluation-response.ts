import type {
  DecisionRequest,
  DecisionResponse,
  EvaluationIntegrityFlags,
  ProviderExecutionReport,
  RequestRoutePath,
  RiskLevel,
} from '../../../contracts/types.js';
import type { RuntimeSystemState } from './system-state.js';
import {
  buildReferenceSetsFromUploadedContext,
  classifyExecutionState,
  classifyOperatorDepth,
  classifySolomonCapability,
  detectMissingResources,
  getCapabilityOutputContract,
  validateCapabilityGate,
} from './capability-taxonomy.js';
import { resolveLanguageRuntimeMetadata } from './language-runtime.js';
import { buildAnswerEvidence } from '../intelligence/answer-evidence.js';
import { verifyAnswerGrounding, type AnswerGroundingReport } from '../guardrails/answer-grounding.js';
import { buildClaimCiteCoverage, claimCoverageDisclosure } from './claim-cite-coverage.js';

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function listOfStrings(values: unknown): string[] {
  return Array.isArray(values)
    ? values.filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    : [];
}

function deriveRequestPath(response: DecisionResponse): RequestRoutePath {
  if (response.requestPath) return response.requestPath;
  switch (response.intentType) {
    case 'INFORMATIONAL':
    case 'RETRIEVAL':
      return 'INFORMATIONAL_REFERENCE';
    case 'STRATEGY':
      return 'FORECASTING_ANALYSIS';
    default:
      return 'GOVERNED_INSTITUTIONAL_DECISION';
  }
}

function applyRiskCeiling(derived: RiskLevel, ceiling: RiskLevel | undefined): RiskLevel {
  if (!ceiling) return derived;
  const rank: Record<RiskLevel, number> = { LOW: 1, MEDIUM: 2, HIGH: 3, CRITICAL: 4 };
  return rank[derived] <= rank[ceiling] ? derived : ceiling;
}

function deriveRiskLevel(response: DecisionResponse): RiskLevel {
  const requestPath = deriveRequestPath(response);
  if (requestPath === 'CASUAL_ADVISORY') {
    return applyRiskCeiling('LOW', response.riskCeiling);
  }
  if (requestPath === 'INFORMATIONAL_REFERENCE') {
    return applyRiskCeiling('LOW', response.riskCeiling);
  }
  if (requestPath === 'FORECASTING_ANALYSIS') {
    return applyRiskCeiling('MEDIUM', response.riskCeiling);
  }

  const severity = response.severity?.toUpperCase();
  if (severity === 'CRITICAL') return 'CRITICAL';
  if (severity === 'HIGH') return 'HIGH';
  if (severity === 'MEDIUM') return 'MEDIUM';
  if (severity === 'LOW') return 'LOW';

  if (response.verdict === 'BLOCKED') return 'CRITICAL';
  if (response.escalation?.posture === 'HOLD') return 'CRITICAL';
  if (response.verdict === 'ESCALATED' || response.policyStatus === 'ESCALATED') return 'HIGH';
  if (response.escalation?.posture === 'REVIEW') return 'HIGH';
  if (response.verdict === 'CONDITIONS') return applyRiskCeiling('MEDIUM', response.riskCeiling);
  return applyRiskCeiling('LOW', response.riskCeiling);
}

function deriveDecisionText(response: DecisionResponse, riskLevel: RiskLevel): string {
  const requestPath = deriveRequestPath(response);
  if (requestPath === 'CASUAL_ADVISORY' || requestPath === 'INFORMATIONAL_REFERENCE' || requestPath === 'FORECASTING_ANALYSIS') {
    return response.answer || response.executiveSummary || response.decision || `Answer provided (${riskLevel})`;
  }
  switch (response.intentType) {
    case 'RETRIEVAL':
      return `Retrieved ${response.retrievalResult?.count ?? 0} historical records`;
    case 'STRATEGY':
      return response.recommendedDirection || response.verdict;
    case 'DIAGNOSTIC':
      return response.systemAssessment || response.severity || response.verdict;
    case 'INFORMATIONAL':
      return response.systemAssessment || 'Reference answer provided';
    default:
      return `${response.verdict} (${riskLevel} risk)`;
  }
}

function deriveReasoningSummary(response: DecisionResponse): string {
  const requestPath = deriveRequestPath(response);
  if (requestPath === 'CASUAL_ADVISORY' || requestPath === 'INFORMATIONAL_REFERENCE' || requestPath === 'FORECASTING_ANALYSIS') {
    if (response.rationale?.trim()) return response.rationale.trim();
    if (response.executiveSummary?.trim()) return response.executiveSummary.trim();
  }
  if (response.executiveSummary?.trim()) return response.executiveSummary.trim();
  if (response.intentType === 'RETRIEVAL') {
    return `Retrieved ${response.retrievalResult?.count ?? 0} records from the ledger.`;
  }
  return 'Solomon completed a governed evaluation and returned a deterministic result.';
}

function derivePlainLanguageSummary(
  response: DecisionResponse,
  decision: string,
  reasoningSummary: string,
  riskLevel: RiskLevel,
  systemState: RuntimeSystemState,
): string {
  const requestPath = deriveRequestPath(response);
  if (requestPath === 'CASUAL_ADVISORY') {
    return `${decision} Confidence: ${(response.confidence * 100).toFixed(0)}%. ${reasoningSummary}`.trim();
  }
  if (requestPath === 'INFORMATIONAL_REFERENCE') {
    return `${decision} Confidence: ${(response.confidence * 100).toFixed(0)}%. ${reasoningSummary}`.trim();
  }
  if (requestPath === 'FORECASTING_ANALYSIS') {
    const uncertainty = response.uncertaintyStatement?.trim() ? ` ${response.uncertaintyStatement.trim()}` : '';
    return `${decision} Confidence: ${(response.confidence * 100).toFixed(0)}%. ${reasoningSummary}${uncertainty}`.trim();
  }
  const modeNote = systemState.systemMode === 'SAFE_MODE'
    ? 'SAFE MODE is active, so Solomon used deterministic local governance only.'
    : 'ACTIVE MODE is available, so Solomon could use healthy external providers alongside governance controls.';
  return `${decision}. Risk level: ${riskLevel}. ${reasoningSummary} ${modeNote}`.trim();
}

function deriveActionSummaryPlain(nextActions: string[]): string {
  if (nextActions.length === 0) {
    return 'No follow-up steps were listed.';
  }
  if (nextActions.length === 1) {
    return `Next step: ${nextActions[0]}`;
  }
  return `There are ${nextActions.length} follow-up steps. Start with: ${nextActions[0]}`;
}

function deriveCanonicalAnswer(response: DecisionResponse, plainLanguageSummary: string, reasoningSummary: string): string {
  const answer = response.answer
    || response.plainSummary
    || response.executiveSummary
    || response.decision
    || reasoningSummary
    || plainLanguageSummary;
  return String(answer || '').trim();
}

function deriveChangeMindClause(response: DecisionResponse): string {
  if (response.changeMindClause?.trim()) return response.changeMindClause.trim();
  const factors = listOfStrings(response.changeMindFactors);
  if (factors.length === 0) {
    return 'Change the decision only when new evidence changes the risk, cost, timing, or proof basis.';
  }
  return factors.join('; ');
}

function deriveRequiredProof(response: DecisionResponse, risks: string[]): string[] {
  const explicit = listOfStrings(response.requiredProof);
  if (explicit.length > 0) return explicit;
  const summary = `${response.executiveSummary ?? ''}\n${response.reasoning_summary ?? ''}`;
  const match = summary.match(/REQUIRED PROOF:\s*([^\n.]+(?:\.[^\n]*)?)/i);
  if (match?.[1]?.trim()) {
    return [match[1].trim()];
  }
  return risks.length > 0
    ? ['Validate the assumptions behind the listed risks before expanding commitment.']
    : ['Attach concrete evidence before claiming execution certainty.'];
}

function deriveModelUsed(response: DecisionResponse, providerExecution: ProviderExecutionReport): string {
  if (response.modelUsed?.trim()) return response.modelUsed.trim();
  const succeeded = providerExecution.succeeded.find((entry) => entry.model?.trim());
  if (succeeded?.model) return succeeded.model;
  if (providerExecution.fallback?.model) return providerExecution.fallback.model;
  if (response.providerUsed?.trim()) return response.providerUsed.trim();
  return 'DETERMINISTIC_LOCAL_GOVERNANCE';
}

function uploadedEvidenceSources(response: DecisionResponse): Array<{
  id?: string;
  filename?: string;
  summary?: string;
  status?: string;
  extractionStatus?: string;
  extractedFields?: Array<{ field?: string; value?: string | number }>;
}> {
  const context = response.uploadedContext as {
    usedInReasoning?: boolean;
    files?: Array<Record<string, unknown>>;
    extractedFields?: Array<Record<string, unknown>>;
  } | undefined;
  if (context?.usedInReasoning !== true || !Array.isArray(context.files)) return [];
  const extracted = Array.isArray(context.extractedFields) ? context.extractedFields : [];
  return context.files.map((file) => {
    const id = String(file.id ?? '');
    const filename = String(file.filename ?? '');
    return {
      id,
      filename,
      summary: String(file.summary ?? ''),
      status: String(file.status ?? ''),
      extractionStatus: String(file.extractionStatus ?? ''),
      extractedFields: extracted
        .filter((field) => String(field.sourceId ?? '') === id || String(field.sourceName ?? '') === filename)
        .map((field) => ({ field: String(field.field ?? ''), value: String(field.value ?? '') })),
    };
  });
}

/**
 * Re-derive answerEvidence (and the confidence it supports) AFTER source attribution has run.
 *
 * standardizeEvaluationResponse builds evidence at its own point in the route, but the real
 * fetched sources are attached to the response several steps LATER. Without this pass, a genuinely
 * grounded answer still reported `ungrounded` — the evidence builder simply had not been shown the
 * sources yet, and the confidence ceiling then capped a well-supported answer as if it had nothing
 * behind it. Idempotent: with no attached sources it reproduces exactly what the funnel already
 * computed, so it can never invent grounding that is not there.
 */
// The ADVISORY reasonedAnalysis (a local model's prose that DecisionCard displays and planDecision
// speaks) was never grounded here — this rebuild verified only executiveSummary + answer — so the
// model could invent a price/date/name inside it and it reached the operator uncontrolled (the
// verdict-keyword check only catches verdict contradictions, not fabricated facts). Ground it against
// the SAME corpus, treating the already-certified answer as supporting context, and DISCARD it when it
// asserts a checkable specific that nothing supports. Advisory text is additive, so dropping an
// unsupported annotation is fail-safe: it never alters the certified decision, only withholds
// unverifiable prose. Vague reasoning with no checkable specifics (NOT_APPLICABLE) is kept as-is.
// CLAIM-LEVEL CITE COVERAGE rides beside the token-level rail: which SENTENCE is cited, and by which
// source. Same admissibility rule as the rail — only PROVEN sources may cite, so an UNVERIFIED entry
// (the model's own assertion) can never count as a citation of itself. Advisory only: it never moves
// confidence; the rail's ceiling stays the single confidence authority.
export function claimCoverageFor(
  answerText: string,
  corpus: Parameters<typeof verifyAnswerGrounding>[1],
): NonNullable<DecisionResponse['claimCoverage']> {
  const proven = (Array.isArray(corpus) ? corpus : [])
    .filter((s) => s?.state === 'LOCAL_PROVEN' || s?.state === 'ONLINE_PROVEN');
  const report = buildClaimCiteCoverage(answerText, proven);
  return {
    schemaVersion: report.schemaVersion,
    applicable: report.applicable,
    coverage: report.coverage,
    checkableClaims: report.checkableClaims,
    citedClaims: report.citedClaims,
    uncitedClaims: report.uncitedClaims,
    claims: report.claims.map(({ claim, type, checkable, cited, citedBy, coverage }) => ({
      claim, type, checkable, cited, citedBy, coverage,
    })),
    disclosure: claimCoverageDisclosure(report),
    summaryPlain: report.summaryPlain,
  };
}

function withGroundedReasonedAnalysis(
  response: DecisionResponse,
  corpus: Parameters<typeof verifyAnswerGrounding>[1],
  answerText: string,
): DecisionResponse {
  const raw = (response as { reasonedAnalysis?: string | null }).reasonedAnalysis;
  if (typeof raw !== 'string' || !raw.trim()) return response;
  const report = verifyAnswerGrounding(raw, [
    ...(Array.isArray(corpus) ? corpus : []),
    // The certified answer is itself the governed, confidence-capped result, so reasonedAnalysis
    // RESTATING its specifics is fine; only specifics IT introduces beyond the answer can trigger a drop.
    { label: 'Certified decision answer', value: answerText, detail: 'certified', state: 'LOCAL_PROVEN' },
  ]);
  if (report.unsupportedClaims.length === 0) return response;
  const cleaned = { ...(response as DecisionResponse & { reasonedAnalysis?: string | null }) };
  delete cleaned.reasonedAnalysis;
  return cleaned;
}

export function rebuildEvidenceAfterSourceAttribution(
  request: DecisionRequest,
  response: DecisionResponse,
): DecisionResponse {
  const sourcesUsed = deriveSourcesUsed(response);
  const uploadedSources = uploadedEvidenceSources(response);
  const answerText = `${response.executiveSummary ?? ''} ${response.answer ?? ''}`;
  // Even with no attached sources, an advisory reasonedAnalysis that invents a specific must be
  // dropped (an empty corpus supports nothing beyond what the answer itself carries).
  if (sourcesUsed.length === 0 && uploadedSources.length === 0) return withGroundedReasonedAnalysis(response, [], answerText);
  const internetUsed = response.internetUsed === true || response.inquiryPipeline?.internetUsed === true;
  const answerEvidence = buildAnswerEvidence({
    query: request.query ?? '',
    retrievalSources: sourcesUsed as Array<{ title?: string; url?: string; domain?: string }>,
    uploadedSources,
    internetUsed,
    answerText: response.executiveSummary,
  });
  const claimed = claimedConfidence(response);

  // RE-RUN THE HALLUCINATION RAIL ON THE FINAL TEXT. standardizeEvaluationResponse checks the
  // answer as it stood at ITS point in the route, but source attribution REWRITES the summary
  // afterwards — so the funnel was checking text the operator never sees, reporting checkedCount 0
  // for answers full of names and dates. The last writer of the answer must be the last thing
  // checked, or the rail audits a draft.
  //
  // The corpus is the RETRIEVED TEXT, not the citation labels. answerEvidence.sources carries
  // display values like "Governed source: en.wikipedia.org", so checking against it flagged "1965"
  // and "1989" as unsupported when both are sitting in the fetched snippet — false alarms that
  // would train the operator to ignore the one rail meant to catch real fabrication.
  const groundingCorpus = [
    ...uploadedSources.map((source) => ({
      label: source.filename ?? 'Uploaded source',
      value: [source.summary, ...(source.extractedFields ?? []).map((field) => `${field.field}=${field.value}`)].filter(Boolean).join(' '),
      detail: source.extractionStatus || source.status || 'EXTRACTED',
      state: 'LOCAL_PROVEN',
    })),
    ...sourcesUsed.map((raw) => {
    const s = raw as { title?: unknown; url?: unknown; extractedTextSample?: unknown; sourceExtract?: unknown };
    return {
      label: String(s?.title ?? ''),
      value: String(s?.extractedTextSample ?? s?.sourceExtract ?? ''),
      detail: String(s?.url ?? ''),
      // These came back from a real governed fetch, which is what the evidence layer verified.
      state: 'ONLINE_PROVEN',
    };
    }),
  ];
  const corpus = groundingCorpus.length > 0 ? groundingCorpus : answerEvidence.sources;
  const grounding = verifyAnswerGrounding(
    `${response.executiveSummary ?? ''} ${response.answer ?? ''}`,
    corpus,
  );
  // This is the LAST writer of `confidence` in the route, so the band must be recomputed from the
  // same final number here — otherwise a confidence capped lower than the router's original label
  // leaves the words ("High confidence") and the number permanently out of step.
  const finalConfidence = Math.min(
    confidenceSupportedByEvidence(claimed, answerEvidence),
    railCeilingFor(answerEvidence, grounding),
  );
  return withGroundedReasonedAnalysis({
    ...response,
    answerEvidence,
    answerGrounding: grounding,
    claimCoverage: claimCoverageFor(answerText, corpus),
    confidence: finalConfidence,
    confidenceBand: confidenceBandLabel(finalConfidence, response.requestPath),
  }, corpus, answerText);
}

// CONFIDENCE MUST BE SUPPORTED BY EVIDENCE.
//
// Engines used to state confidence as a LITERAL — informational-engine.ts returned 0.9 for its
// GENERAL fallback, which is the branch meaning "I did not recognise this topic at all". So Solomon
// could answer "what is the capital of France" out of a business-advice template, cite nothing, and
// report 90% confidence. The number was decoration, not a measurement.
//
// A confidence is a claim about how much the answer can be TRUSTED, so it cannot exceed what the
// evidence supports. This is a CEILING, never a boost: an engine that is honestly unsure stays
// unsure, and a deterministic answer (evidence 'grounded', confidence 1) is untouched.
//
//   grounded   → unchanged. Real backing, including a deterministic local tool.
//   partial    → ≤ 0.60. Some verified backing, but not across the modalities the question needs.
//   ungrounded → ≤ 0.35. Nothing verified. The answer may still be right, but nothing here shows it.
const CONFIDENCE_CEILING: Record<string, number> = { grounded: 1, partial: 0.6, ungrounded: 0.35 };

export function confidenceSupportedByEvidence(
  claimed: number | undefined,
  evidence: { sufficiency?: string } | null | undefined,
): number {
  const raw = typeof claimed === 'number' && Number.isFinite(claimed) ? claimed : 0;
  const ceiling = CONFIDENCE_CEILING[String(evidence?.sufficiency ?? 'ungrounded')] ?? 0.35;
  return Math.max(0, Math.min(raw, ceiling));
}

/**
 * The ORIGINAL claim the ceiling must be recomputed from — never the already-capped value.
 *
 * Every stage that re-applies the ceiling has to start from what the engine actually claimed. Using
 * the current (capped) confidence instead makes the ceiling a RATCHET: an answer capped at 0.35
 * while it looked ungrounded can never climb back once source attribution proves it grounded,
 * because re-capping 0.35 against a `grounded` ceiling of 1 is a no-op. The operator is then shown a
 * number lower than the evidence in front of them supports.
 *
 * This is NOT a boost. The value returned is the engine's own claim and nothing higher, so the
 * recomputation can only ever restore ground the ceiling previously took away — an answer that is
 * still ungrounded is still capped at 0.35, and an engine that was honestly unsure stays unsure.
 * Math.max guards the one way this could leak upward: a malformed preCapConfidence BELOW the
 * current confidence would otherwise silently lower it here, outside any evidence judgement.
 */
export function claimedConfidence(
  response: { confidence?: number; preCapConfidence?: number },
): number {
  const current = typeof response.confidence === 'number' && Number.isFinite(response.confidence)
    ? response.confidence
    : 0;
  const preCap = response.preCapConfidence;
  if (typeof preCap !== 'number' || !Number.isFinite(preCap)) return current;
  return Math.max(current, preCap);
}

/**
 * The confidence ceiling set by the ANTI-HALLUCINATION rail, as one definition.
 *
 * Unsupported specifics are a stronger negative signal than thin sourcing: the answer is not just
 * under-evidenced, it asserts things nothing backs. Cap accordingly, never raise.
 *
 * This lived inline in two funnel stages and NOT in the decision engine, which is what let the
 * audited number drift above the shown one — see applyEvidenceConfidenceCeiling.
 */
export function groundingConfidenceCeiling(grounding: AnswerGroundingReport): number {
  if (grounding.verdict === 'UNGROUNDED' && grounding.checkedCount > 0) return 0.2;
  if (grounding.verdict === 'PARTIALLY_GROUNDED') return 0.5;
  return 1;
}

// The rail ceiling to apply, with ONE exemption: a deterministic-tool answer (a fixed variable →
// its own reading, e.g. a clock) IS its own proof. The anti-hallucination rail checks the answer's
// specifics against a text CORPUS, which a one-line computed reading has none of — so the rail
// false-positives UNGROUNDED and would cap a correct 1.0 reading to 0.2. Exempt deterministic_tool
// evidence; confidenceSupportedByEvidence still governs (grounded → 1) and every non-deterministic
// answer stays rail-capped normally, so an answer that asserts invented specifics is still caught.
function railCeilingFor(
  evidence: { sources?: Array<{ provenance?: string }> } | null | undefined,
  grounding: AnswerGroundingReport,
): number {
  const deterministic = Array.isArray(evidence?.sources)
    && evidence.sources.some((s) => s?.provenance === 'deterministic_tool');
  return deterministic ? 1 : groundingConfidenceCeiling(grounding);
}

/**
 * The band LABEL for a numeric confidence, so the words and the number can never disagree.
 *
 * The band was previously hardcoded from the routing PATH — every non-forecasting path read "High
 * confidence" regardless of the actual number, so an answer capped to 0.3 could still be labelled
 * high. The label must follow the FINAL number: this maps the number to a band, and for forecasting
 * never claims high confidence (capped at moderate). Non-finite input falls to 'Low confidence'.
 */
export function confidenceBandLabel(confidence: number, path?: string): string {
  const value = typeof confidence === 'number' && Number.isFinite(confidence) ? confidence : 0;
  if (value >= 0.75 && path !== 'FORECASTING_ANALYSIS') return 'High confidence';
  if (value >= 0.5) return 'Moderate confidence';
  return 'Low confidence';
}

/** Reasoning-result shape the evidence ceiling reads. Structural, so any engine result fits. */
type EvidenceCeilingSubject = {
  confidence: number;
  executiveSummary?: string;
  answer?: string;
  confidenceDrivers?: string[];
  sourcesUsed?: Array<{ title?: string; url?: string; domain?: string }>;
  internetUsed?: boolean;
};

/**
 * Applies the evidence-supported confidence ceiling to a reasoning result.
 *
 * This exists as ONE shared function because the ceiling is part of the governed pipeline, not a
 * detail of the decision engine. When only the decision engine applied it, replay compared a fresh
 * UNCAPPED provider claim (0.775) against a ledger that had stored the CAPPED value (0.35) and
 * could never match — so the replay suite reported the pipeline as non-deterministic when the
 * reasoning was in fact perfectly reproducible. A replay must re-run the same pipeline the original
 * decision went through; keeping the ceiling in one place is what makes that structurally true
 * instead of two copies that drift.
 *
 * CALLER ORDERING IS LOAD-BEARING: this is a REPORTING correction, not a gate input, so callers
 * must run their governance gates (policy check, escalation) against the raw claim FIRST and apply
 * this afterwards — see the Step 5.9 comment in decision-engine.ts for what breaks otherwise.
 *
 * BOTH ceilings live here — evidence sufficiency AND the anti-hallucination rail — because the
 * decision engine PERSISTS what this returns. The rail used to run only in the funnel stages, which
 * are downstream of the ledger write, so an answer asserting unsupported specifics was shown to the
 * operator at 0.20 while the ledger, the decisions row and the signed certificate all recorded 0.35.
 * Of those two numbers the AUDITED one was the higher, more flattering one — the exact inversion
 * commit 35e2310 exists to prevent, reintroduced through a second ceiling it did not know about.
 * A ceiling that only some stages apply is not a ceiling; it is a discrepancy generator.
 */
export function applyEvidenceConfidenceCeiling<T extends EvidenceCeilingSubject>(
  aiResult: T,
  query: string,
): {
  result: T;
  preCapConfidence: number;
  supportedConfidence: number;
  sufficiency: string;
  grounding: AnswerGroundingReport;
  capped: boolean;
} {
  const preCapConfidence = aiResult.confidence;
  const evidence = buildAnswerEvidence({
    query: query ?? '',
    retrievalSources: aiResult.sourcesUsed,
    internetUsed: aiResult.internetUsed === true,
    answerText: aiResult.executiveSummary,
  });
  const sufficiency = String(evidence.sufficiency);
  // Checked against the SAME text and the SAME evidence the funnel stages use, so a stage that
  // re-runs this on an unchanged answer reproduces the identical number rather than ratcheting.
  const grounding = verifyAnswerGrounding(
    `${aiResult.executiveSummary ?? ''} ${aiResult.answer ?? ''}`,
    evidence.sources,
  );
  const supportedConfidence = Math.min(
    confidenceSupportedByEvidence(preCapConfidence, evidence),
    railCeilingFor(evidence, grounding),
  );

  if (supportedConfidence === preCapConfidence) {
    return { result: aiResult, preCapConfidence, supportedConfidence, sufficiency, grounding, capped: false };
  }

  // Name the ceiling that actually bound it. Reporting "evidence is ungrounded" for an answer the
  // hallucination rail is what capped tells the operator to go find sources, when the real problem
  // is a specific in the text that nothing supports.
  const boundByRail = groundingConfidenceCeiling(grounding) < confidenceSupportedByEvidence(preCapConfidence, evidence);
  const driver = boundByRail
    ? `Capped from ${preCapConfidence.toFixed(2)} — ${grounding.unsupportedClaims.length} unsupported specific(s) in the answer`
    : `Capped from ${preCapConfidence.toFixed(2)} — evidence is ${sufficiency}`;

  return {
    result: {
      ...aiResult,
      confidence: supportedConfidence,
      // The engine's ORIGINAL claim, carried explicitly. Source attribution can happen later in the
      // route, so an answer that looks ungrounded here may turn out to be genuinely grounded once
      // its sources are attached — at which point the ceiling must be recomputed from this value,
      // not from the already-capped one, or a grounded answer stays pinned at a cap it no longer
      // deserves. Kept as a field rather than parsed back out of a driver string.
      preCapConfidence,
      confidenceDrivers: [...(aiResult.confidenceDrivers ?? []), driver],
    } as T,
    preCapConfidence,
    supportedConfidence,
    sufficiency,
    grounding,
    capped: true,
  };
}

function deriveSourcesUsed(response: DecisionResponse): Array<Record<string, unknown>> {
  const sourceMaterials = (response as DecisionResponse & { sourceMaterials?: Array<Record<string, unknown>> }).sourceMaterials;
  if (Array.isArray(sourceMaterials)) return sourceMaterials;
  if (Array.isArray(response.sourcesUsed)) return response.sourcesUsed;
  return [];
}

function deriveWarningSummaryPlain(warnings: string[]): string {
  if (warnings.length === 0) {
    return 'No extra warnings were raised.';
  }
  return `Warning: ${warnings[0]}`;
}

function deriveDataSourcesUsed(request: DecisionRequest, response: DecisionResponse): string[] {
  const sources = new Set<string>();
  if (request.query?.trim()) sources.add('request');

  if (response.intentType === 'RETRIEVAL') {
    sources.add('ledger');
  }

  for (const item of response.contextUsed ?? []) {
    if (item.label.startsWith('pds_')) {
      sources.add('personal-data');
      continue;
    }

    if (item.source === 'crm') {
      sources.add('crm');
      continue;
    }

    if (item.source === 'user') {
      sources.add('request');
      continue;
    }

    sources.add(item.source);
  }

  return [...sources];
}

function buildDefaultProviderExecution(systemState: RuntimeSystemState, reason: string): ProviderExecutionReport {
  return {
    totalConfigured: systemState.totalConfigured,
    totalEnabled: systemState.totalEnabled,
    invoked: [],
    succeeded: [],
    failed: [],
    skipped: systemState.enabledConnectors.map((connector) => ({
      connectorId: connector.id,
      connectorType: connector.type,
      connectorRuntimeType: connector.connectorType,
      connectorLabel: connector.label,
      providerId: connector.id,
      providerType: connector.type,
      providerLabel: connector.label,
      model: connector.model,
      status: 'skipped' as const,
      reason,
    })),
  };
}

function buildIntegrityFlags(
  response: DecisionResponse,
  systemState: RuntimeSystemState,
  warningFlags: string[],
  fallbackTriggered: boolean,
): EvaluationIntegrityFlags {
  return {
    failClosed: true,
    governanceApplied: response.governanceApplied
      ?? (deriveRequestPath(response) === 'GOVERNED_INSTITUTIONAL_DECISION'
        || deriveRequestPath(response) === 'OPERATIONAL_DECISION'),
    validatorApplied: response.validatorApplied === true,
    auditChainWritten: Boolean(response.auditHash),
    replayAvailable: response.replayAvailable,
    fallbackTriggered,
    safeMode: systemState.systemMode === 'SAFE_MODE',
    warnings: warningFlags,
  };
}

export function standardizeEvaluationResponse(
  request: DecisionRequest,
  response: DecisionResponse,
  traceId: string,
  systemState: RuntimeSystemState,
): DecisionResponse {
  const requestPath = deriveRequestPath(response);
  const providerExecution = response.providerExecution ?? buildDefaultProviderExecution(
    systemState,
    response.intentType === 'RETRIEVAL'
      ? 'Retrieval execution is local and read-only'
      : 'No provider execution required for this route',
  );
  const fallbackTriggered = Boolean(providerExecution.fallback);
  const riskLevel = deriveRiskLevel(response);
  const decision = deriveDecisionText(response, riskLevel);
  const reasoningSummary = deriveReasoningSummary(response);
  const warningFlags = unique([
    ...systemState.warningFlags,
    ...(fallbackTriggered ? ['LOCAL_FALLBACK_TRIGGERED'] : []),
    ...(providerExecution.failed.length > 0 ? ['PROVIDER_FAILURES_PRESENT'] : []),
    ...(providerExecution.skipped.length > 0 ? ['PROVIDERS_SKIPPED'] : []),
  ]);
  const providersUsed = unique([
    ...providerExecution.succeeded.map((entry) => entry.providerId),
    ...(providerExecution.fallback ? [providerExecution.fallback.providerId] : []),
  ]);
  const providersSkipped = unique([
    ...providerExecution.skipped.map((entry) => entry.providerId),
    ...providerExecution.failed.map((entry) => entry.providerId),
  ]);
  const risks = requestPath === 'FORECASTING_ANALYSIS'
    ? listOfStrings(response.keyDrivers ?? response.keyRisks)
    : requestPath === 'INFORMATIONAL_REFERENCE'
      ? listOfStrings(response.keyPoints ?? response.keyRisks)
      : requestPath === 'CASUAL_ADVISORY'
        ? listOfStrings(response.caveats ?? response.keyRisks)
        : listOfStrings(response.keyRisks);
  const nextActions = listOfStrings(response.next_actions ?? response.nextSteps);

  // The unified evidence this answer stands on, and the confidence that evidence can actually
  // support. Both are computed HERE — before the prose below renders "Confidence: N%" — because a
  // capped number and an uncapped sentence disagreeing is worse than either alone.
  const sourcesUsed = deriveSourcesUsed(response);
  const internetUsed = sourcesUsed.length > 0
    && (response.internetUsed === true || response.inquiryPipeline?.internetUsed === true);
  const answerEvidence = response.answerEvidence ?? buildAnswerEvidence({
    query: request.query ?? '',
    retrievalSources: sourcesUsed as Array<{ title?: string; url?: string; domain?: string }>,
    uploadedSources: uploadedEvidenceSources(response),
    internetUsed,
    answerText: response.executiveSummary,
  });
  // ANTI-HALLUCINATION RAIL. Check every checkable specific the answer asserts against the evidence
  // it claims to rest on. Runs at the funnel so no route can return an unchecked answer, and BEFORE
  // the confidence ceiling so an answer carrying invented specifics cannot also carry high
  // confidence. Deterministic lookup — no model judges the model.
  const grounding = verifyAnswerGrounding(
    `${response.executiveSummary ?? ''} ${response.answer ?? ''}`,
    answerEvidence.sources,
  );
  // Recomputed from the ORIGINAL claim, same as the post-attribution pass — the engine may already
  // have capped this response, and re-capping an already-capped value can only ever ratchet it down.
  const claimed = claimedConfidence(response);
  const confidence = Math.min(
    confidenceSupportedByEvidence(claimed, answerEvidence),
    railCeilingFor(answerEvidence, grounding),
  );
  // Everything downstream reads the CORRECTED confidence, never the engine's raw claim.
  const truthful = confidence === response.confidence ? response : { ...response, confidence };

  const plainLanguageSummary = derivePlainLanguageSummary(
    truthful,
    decision,
    reasoningSummary,
    riskLevel,
    systemState,
  );
  const capabilityClass = classifySolomonCapability(request);
  const outputContract = getCapabilityOutputContract(capabilityClass);
  const capabilityGate = validateCapabilityGate(capabilityClass, systemState as unknown as Record<string, unknown>);
  const operatorDepth = classifyOperatorDepth(request, {
    files: response.uploadedContext?.files ?? [],
    hasFiles: response.uploadedContext?.hasFiles === true,
  });
  const executionState = classifyExecutionState(request);
  const missingResources = detectMissingResources(request, {
    files: response.uploadedContext?.files ?? [],
    hasFiles: response.uploadedContext?.hasFiles === true,
  });
  const references = buildReferenceSetsFromUploadedContext(response.uploadedContext);
  const canonicalAnswer = deriveCanonicalAnswer(response, plainLanguageSummary, reasoningSummary);
  const changeMindClause = deriveChangeMindClause(response);
  const requiredProof = deriveRequiredProof(response, risks);
  const nextAction = response.nextAction ?? nextActions[0] ?? '';
  const memoryUsed = response.memoryUsed ?? [];
  const uploadedContextUsed = response.uploadedContextUsed
    ?? response.usedUploadedContext
    ?? Boolean(response.inquiryPipeline?.uploadContextUsed === true || response.uploadedContext?.usedInReasoning === true);
  const modelUsed = deriveModelUsed(response, providerExecution);
  const languageMetadata = response.languageMetadata ?? resolveLanguageRuntimeMetadata(request, {
    ...response,
    answer: canonicalAnswer,
    plainLanguageSummary,
    reasoning_summary: reasoningSummary,
  });

  return {
    ...response,
    answerEvidence,
    // The corrected confidence must override the spread above, or `...response` would restore the
    // engine's raw claim and quietly undo the whole point of this.
    confidence,
    // The band is the WORDS for this number — emit it HERE, the stage that computes the final
    // confidence, so the two can never disagree. The router set a band from its pre-cap value;
    // without this the spread would carry that stale 'High confidence' next to a capped 0.2.
    confidenceBand: confidenceBandLabel(confidence, requestPath),
    // Preserve the original claim whenever the ceiling lowered it. Informational/reference queries
    // route through routeRequestPath rather than evaluateDecision, so THIS is the only place their
    // pre-cap value is captured — and source attribution downstream needs it to restore confidence
    // once an answer turns out to be grounded after all.
    //
    // It carries the ORIGINAL claim, never `response.confidence`. When the engine has ALREADY capped
    // (0.76 → 0.35) and this funnel lowers further (0.35 → 0.20), writing the incoming 0.35 here
    // would overwrite the engine's 0.76 with a value that was itself a cap — rebuilding the exact
    // ratchet this field exists to prevent, one stage further down the route.
    ...(confidence !== claimed ? { preCapConfidence: claimed } : {}),
    // The hallucination report travels WITH the answer. The surface can then name the exact spans
    // nothing backs, instead of the operator having to take the whole answer or leave it.
    answerGrounding: grounding,
    claimCoverage: claimCoverageFor(`${response.executiveSummary ?? ''} ${response.answer ?? ''}`, answerEvidence.sources),
    requestPath,
    capabilityClass,
    outputContractId: outputContract.id,
    capabilityGate,
    operatorDepth,
    executionState,
    missingResources,
    imageReferenceSet: references.imageReferenceSet,
    mediaReferenceSet: references.mediaReferenceSet,
    imageReferenceDisclosure: references.disclosure,
    traceId,
    answer: canonicalAnswer,
    decision,
    reasoning_summary: reasoningSummary,
    risks,
    next_actions: nextActions,
    changeMindClause,
    requiredProof,
    nextAction,
    internetUsed,
    sourcesUsed,
    sourcesUsedCount: sourcesUsed.length,
    sourceMaterials: sourcesUsed,
    internetDisclosure: (response as DecisionResponse & { internetDisclosure?: string }).internetDisclosure
      ?? (sourcesUsed.length > 0
        ? `Used ${sourcesUsed.length} governed external source(s).`
        : 'No external sources used.'),
    memoryUsed,
    memoryDisclosure: memoryUsed.length > 0
      ? `Used ${memoryUsed.length} linked memory record(s).`
      : 'No memory records were used for this answer.',
    uploadedContextUsed,
    usedUploadedContext: uploadedContextUsed,
    uploadedSourceIds: (response as DecisionResponse & { uploadedSourceIds?: string[] }).uploadedSourceIds
      ?? (response.uploadedContext as { uploadedSourceIds?: string[] } | undefined)?.uploadedSourceIds
      ?? [],
    extractedFields: (response as DecisionResponse & { extractedFields?: Array<Record<string, unknown>> }).extractedFields
      ?? (response.uploadedContext as { extractedFields?: Array<Record<string, unknown>> } | undefined)?.extractedFields
      ?? [],
    ignoredFields: (response as DecisionResponse & { ignoredFields?: Array<Record<string, unknown>> }).ignoredFields
      ?? (response.uploadedContext as { ignoredFields?: Array<Record<string, unknown>> } | undefined)?.ignoredFields
      ?? [],
    partialExtractionUsed: (response as DecisionResponse & { partialExtractionUsed?: boolean }).partialExtractionUsed
      ?? (response.uploadedContext as { partialExtractionUsed?: boolean } | undefined)?.partialExtractionUsed
      ?? false,
    modelUsed,
    modelProvenance: modelUsed,
    languageMetadata,
    languageDisclosure: response.languageDisclosure ?? languageMetadata.disclosure,
    systemMode: systemState.systemMode,
    integrityFlags: buildIntegrityFlags(response, systemState, warningFlags, fallbackTriggered),
    plainLanguageSummary,
    decisionHighlight: decision,
    riskLevel,
    warningFlags,
    dataSourcesUsed: deriveDataSourcesUsed(request, response),
    providersUsed,
    providersSkipped,
    fallbackTriggered,
    providerExecution,
    operatorAuth: systemState.operatorAuth,
    licenseActivation: systemState.licenseActivation,
    diagnosticStatus: systemState.diagnosticStatus,
    licenseState: systemState.licenseActivation.activationState,
    diagnosticMode: systemState.diagnosticStatus.diagnosticMode,
    diagnosticExpiresAt: systemState.diagnosticStatus.diagnosticExpiresAt,
    actionSummaryPlain: deriveActionSummaryPlain(nextActions),
    warningSummaryPlain: deriveWarningSummaryPlain(warningFlags),
    statusSummaryPlain: response.statusSummaryPlain ?? plainLanguageSummary,
  };
}
