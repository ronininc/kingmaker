
// SOLOMON_CUSTOMER_RESPONSE_SANITIZER_V1
function sanitizeCustomerFacingDecisionText(value: unknown): unknown {
  if (typeof value === 'string') {
    return value
      .replace(/\bcac_status\b/g, 'customer acquisition cost validation')
      .replace(/\bspend_target\b/g, 'proposed ad budget')
      .replace(/\bspend_current\b/g, 'current ad spend baseline')
      .replace(/\bmissing_fields\b/g, 'missing business metrics');
  }

  if (Array.isArray(value)) {
    return value.map((v) => sanitizeCustomerFacingDecisionText(v));
  }

  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      const safeKey = key
        .replace(/^cac_status$/, 'customerAcquisitionCostValidation')
        .replace(/^spend_target$/, 'proposedAdBudget')
        .replace(/^spend_current$/, 'currentAdSpendBaseline')
        .replace(/^missing_fields$/, 'missingBusinessMetrics');

      out[safeKey] = sanitizeCustomerFacingDecisionText(val);
    }
    return out;
  }

  return value;
}

/**
 * Decision Engine — Orchestrates the full evaluation pipeline.
 * ONLY layer that coordinates provider, policy, ledger, and certificates.
 * Never calls providers directly — uses provider abstraction only.
 * Fails closed on any error.
 */
import type { DecisionRequest, DecisionResponse, PolicyStatus, Verdict, CrmDataSourceConfig, ProviderReasoningResult } from '../../../contracts/types.js';
import { getVersionVector } from './update-engine.js';
import { runFanOut } from '../providers/fan-out.js';
import { runGovernedRetrieval } from '../providers/retrieval-runner.js';
import { enrichFromCrm } from '../enrichment/crm-adapter.js';
import { enrichFromConfiguredStorageConnectors } from '../enrichment/connector-storage.js';
import { enrichFromPersonalDataServer } from '../enrichment/personal-data-server.js';
import { adjudicateGovernedReasoning } from './adjudication-engine.js';
import { runPolicyCheck, reconcileVerdict } from './policy-engine.js';
import { computeEscalation } from './escalation-engine.js';
import { appendLedger } from '../storage/ledger.js';
import { storeCertificate } from '../storage/certificates.js';
import { createReviewQueueItem } from '../storage/reviews.js';
import { assertTenantExists } from '../storage/tenants.js';
import { recordGlobalLearningSignal, recordRuntimeMetric } from '../storage/global-learning.js';
import { buildCertificate, exportJson, exportCsv, exportPdf } from './certificate-engine.js';
import { validateDecisionRequest, inferDomain } from '../utils/validation.js';
import { validateOutput } from './output-validator.js';
import { normalizeInput, type NormalizedInput, type DecisionType } from './input-normalizer.js';
import { classifyContext } from './context-governor.js';
import { groundAnswer, renderGroundedAnswer, type GroundingResult } from '../intelligence/grounded-answer.js';
import { decisionId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { getDb, withFailClosed } from '../storage/db.js';
import { buildSharedContext } from '../intelligence/shared-context.js';
import { extractContextFieldSummary, extractContextSignals } from '../intelligence/context-signals.js';
import { applyEvidenceConfidenceCeiling } from './evaluation-response.js';
import { reasonDecisionSummary } from './decision-reasoner.js';
import { confidenceLevelLabel, reconcileStatedConfidence } from '../intelligence/stated-confidence.js';
import { operatorDecisionFrame } from '../intelligence/domain-frameworks.js';

function mergeEnrichedContexts(
  ...contexts: Array<{
    sources: Array<{ name: string; fetchedAt: string; success: boolean; data: Record<string, unknown>; errorMessage?: string }>;
    customFields: Record<string, unknown>;
    revenue?: number;
    customerTier?: string;
    riskScore?: number;
    historicalDecisions?: number;
  }>
) {
  return contexts.reduce((acc, context) => ({
    sources: [...acc.sources, ...context.sources],
    customFields: { ...acc.customFields, ...context.customFields },
    ...(context.revenue !== undefined ? { revenue: context.revenue } : {}),
    ...(context.customerTier !== undefined ? { customerTier: context.customerTier } : {}),
    ...(context.riskScore !== undefined ? { riskScore: context.riskScore } : {}),
    ...(context.historicalDecisions !== undefined ? { historicalDecisions: context.historicalDecisions } : {}),
  }), { sources: [], customFields: {} } as {
    sources: Array<{ name: string; fetchedAt: string; success: boolean; data: Record<string, unknown>; errorMessage?: string }>;
    customFields: Record<string, unknown>;
    revenue?: number;
    customerTier?: string;
    riskScore?: number;
    historicalDecisions?: number;
  });
}

function humanizeFieldName(field: string): string {
  switch (field) {
    case 'spend_target':
      return 'proposed ad budget / target spend';
    case 'spend_current':
      return 'current spend baseline';
    case 'payback_days':
      return 'payback period';
    case 'runway_months':
      return 'cash runway';
    case 'cac_status':
      return 'validated customer acquisition cost baseline';
    default:
      return field.replace(/_/g, ' ');
  }
}

/**
 * Every verdict must carry a non-empty, plain-language explanation — this is the
 * canonical answer a governance product hands to a non-expert, and an empty string
 * is a silent fail-open: it renders as "no objection" rather than as a decision.
 * `Verdict` is a closed union of four members, so the switch above is exhaustive by
 * construction — but the `never` check below still fails closed (ESCALATED-style,
 * never a silent approval) if that constraint is ever violated at runtime, e.g. by
 * data that reaches this function without having gone through the type checker.
 */
export function derivePlainSummary(verdict: Verdict, ni: NormalizedInput): string {
  switch (verdict) {
    case 'APPROVED':
      return 'Yes. This looks safe enough to do now with the information provided.';
    case 'CONDITIONS': {
      if (ni.missing_fields.length > 0 || ni.uncertaintyFlag) {
        const missing = ni.missing_fields.length > 0
          ? `Missing inputs: ${ni.missing_fields.slice(0, 2).join(', ')}.`
          : 'Some parts are still uncertain.';
        return `Conditions apply. I can analyze this with the available information, but full approval requires the missing business metrics. ${missing}`;
      }
      return 'Yes, with conditions. Follow the listed watch-outs before you commit.';
    }
    case 'ESCALATED':
      return 'A person needs to review this before you do anything.';
    case 'BLOCKED':
      return 'No. Do not do this right now.';
    default: {
      const unreachable: never = verdict;
      void unreachable;
      return 'A person needs to review this before you do anything — this decision could not be classified.';
    }
  }
}

export function ensureConditionalReasoningSections(
  aiResult: ProviderReasoningResult,
  normalizedInput: ReturnType<typeof normalizeInput>,
  uploadedContext: {
    hasFiles: boolean;
    usedInReasoning: boolean;
    signalCount: number;
  },
  query = '',
): ProviderReasoningResult {
  if (aiResult.verdict !== 'CONDITIONS') {
    return aiResult;
  }

  const shouldAnnotate =
    normalizedInput.missing_fields.length > 0 ||
    normalizedInput.uncertaintyFlag ||
    uploadedContext.usedInReasoning;

  if (!shouldAnnotate) {
    return aiResult;
  }

  const assumptions: string[] = [];
  if (normalizedInput.spend_target !== null) {
    assumptions.push(`Used ${normalizedInput.spend_target.toLocaleString('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })} as the working budget.`);
  }
  if (normalizedInput.runway_months !== null) {
    assumptions.push(`Used the stated ${normalizedInput.runway_months}-month runway as the planning boundary.`);
  }
  if (normalizedInput.payback_days === null && normalizedInput.governanceRequired) {
    assumptions.push('Payback was not provided, so the plan assumes staged release until recovery timing is confirmed.');
  }
  // CAC is an assumption only where acquisition cost is actually in play — a spend/scale/channel decision,
  // or a question about ads, marketing or winning customers. Stating it on "should I raise prices at my
  // taco truck?" (measured 2026-09-27) was boilerplate that told the operator nothing about their question.
  const acquisitionInPlay = normalizedInput.decision_type !== 'GENERAL'
    || /\b(?:cac|acquisition|acquir\w*|ads?|advertis\w*|marketing|campaigns?|paid\s+(?:search|social)|lead\s*gen\w*|ad\s+spend)\b/i.test(query);
  if (acquisitionInPlay && normalizedInput.cac_status !== 'validated') {
    assumptions.push('CAC was treated as unvalidated, so the recommendation stays conditional rather than fully approved.');
  }
  if (uploadedContext.usedInReasoning) {
    assumptions.push(`Used ${uploadedContext.signalCount} uploaded signal${uploadedContext.signalCount === 1 ? '' : 's'} from business files where relevant.`);
  } else if (uploadedContext.hasFiles) {
    assumptions.push('Uploaded files were available, but no structured signal from them changed this specific recommendation.');
  }
  if (assumptions.length === 0) {
    assumptions.push('Used the available structured inputs and kept the missing metrics as explicit uncertainty instead of blocking analysis.');
  }

  const frameNeeds = operatorDecisionFrame(query)?.needs ?? [];
  const improveAccuracy = normalizedInput.missing_fields.length > 0
    ? normalizedInput.missing_fields.map((field) => `provide ${humanizeFieldName(field)}`)
    : frameNeeds.length > 0
      ? frameNeeds.map((need) => `tell me ${need}`)
      : ['add fresh performance evidence to replace the current assumptions'];

  const confidenceLine = `Confidence Level: ${confidenceLevelLabel(aiResult.confidence)} (${Math.round(aiResult.confidence * 100)}%).`;
  const assumptionsLine = `Assumptions Used: ${assumptions.join(' ')}`;
  const improveAccuracyLine = `What would improve accuracy: ${improveAccuracy.join('; ')}.`;

  let executiveSummary = aiResult.executiveSummary;
  if (!/Assumptions Used:/i.test(executiveSummary)) executiveSummary += ` ${assumptionsLine}`;
  if (!/Confidence Level:/i.test(executiveSummary)) executiveSummary += ` ${confidenceLine}`;
  if (!/What would improve accuracy:/i.test(executiveSummary)) executiveSummary += ` ${improveAccuracyLine}`;

  const nextSteps = [...aiResult.nextSteps];
  if (!nextSteps.some((step) => /^What would improve accuracy:/i.test(step))) {
    nextSteps.push(improveAccuracyLine);
  }

  const reasoningTrace = [...aiResult.reasoningTrace];
  if (!reasoningTrace.some((step) => step.step === 'Conditional Reasoning Mode')) {
    reasoningTrace.push({
      step: 'Conditional Reasoning Mode',
      reasoning: `${assumptionsLine} ${confidenceLine} ${improveAccuracyLine}`,
      confidence: Math.max(aiResult.confidence, 0.6),
    });
  }

  return {
    ...aiResult,
    executiveSummary: executiveSummary.trim(),
    nextSteps,
    reasoningTrace,
  };
}

/**
 * Native grounding lane for factual queries routed through the decision engine.
 *
 * decision_type === 'GENERAL' means normalizeInput found no capital/scale/
 * investment signal in the query at all — this is not a governed business
 * commitment, so a factual query like "what is the current prime rate" was
 * still handed to buildGeneralResult(), a local template built for financial
 * RISK assessment. It has no notion of the question actually asked, so it
 * answered with generic risk-signal boilerplate instead of the fact.
 *
 * This reuses the same keyless, SSRF-pinned native grounding lane the
 * research route already uses (server/src/intelligence/grounded-answer.ts,
 * built on server/src/runtime/native-web-fetch.ts) to search the open web and
 * quote the sources that actually answer the question — citations included.
 *
 * Fails open by construction: any grounding failure (no network permission,
 * no search results, nothing on-topic) returns aiResult UNCHANGED. This can
 * only REPLACE boilerplate with a cited answer; it can never remove an
 * answer, and it never touches SCALE_DECISION / CAPITAL_ALLOCATION /
 * NEW_CHANNEL_TEST, which keep their existing governed reasoning untouched.
 */
export async function applyNativeGroundingForGeneralQuery(
  decisionType: DecisionType,
  query: string,
  aiResult: ProviderReasoningResult,
  grounder: (q: string) => Promise<GroundingResult> = (q) => groundAnswer(q),
): Promise<ProviderReasoningResult> {
  if (decisionType !== 'GENERAL') return aiResult;

  let grounding: GroundingResult;
  try {
    grounding = await grounder(query);
  } catch (err) {
    logger.warn('decision-engine', 'Native grounding lane failed (non-fatal, local reasoning retained)', err);
    return aiResult;
  }
  if (!grounding.grounded || grounding.sources.length === 0) return aiResult;

  return {
    ...aiResult,
    framework: 'grounded-factual-answer',
    providerDisplayName: 'Solomon Native Grounding',
    rawModel: `grounded:${grounding.searchProvider}`,
    executiveSummary: renderGroundedAnswer(grounding),
    reasoningTrace: [
      ...aiResult.reasoningTrace,
      {
        step: 'Native Grounding Lane',
        reasoning: `Answered from ${grounding.sources.length} live source(s) via ${grounding.searchProvider}: ${grounding.sources.map((s) => s.url).join(', ')}.`,
        confidence: 0.7,
      },
    ],
  };
}

export async function evaluateDecision(request: DecisionRequest): Promise<DecisionResponse> {
  // ── Step 1: Validate input ────────────────────────────────────────────────
  const errors = validateDecisionRequest(request);
  if (errors.length > 0) {
    logger.failClosed('decision-engine', 'Input validation failed', errors);
    throw new Error(`FAIL_CLOSED: Input validation failed: ${errors.map((e) => `${e.field}: ${e.message}`).join('; ')}`);
  }

  // ── Step 1.5: Normalize input — raw text must not reach decision logic ────
  // Extracts structured fields (spend, payback, runway, CAC, decision_type).
  // missing_fields and ambiguity_flags drive confidence degradation downstream.
  const normalizedInput = normalizeInput(request);
  logger.info('decision-engine', 'Input normalized', {
    decisionType:   normalizedInput.decision_type,
    missingFields:  normalizedInput.missing_fields,
    ambiguityFlags: normalizedInput.ambiguity_flags,
    tenantId:       request.tenantId,
  });

  // ── Step 2: Resolve framework/domain ─────────────────────────────────────
  const framework = inferDomain(request.query, request.framework ?? request.domain);
  logger.info('decision-engine', 'Framework resolved', { framework, tenantId: request.tenantId });

  // ── Step 3: Assert tenant exists ─────────────────────────────────────────
  const tenant = assertTenantExists(request.tenantId);

  // ── Step 3.5: CRM enrichment (fail-soft — empty context if unconfigured or all fail) ──
  const dataSources = (tenant.policyConfig as { dataSources?: CrmDataSourceConfig[] }).dataSources;
  const crmContext = await enrichFromCrm(
    dataSources ?? [],
    request.tenantId,
    request.userId,
    request.query,
  );
  const personalDataContext = await enrichFromPersonalDataServer(request.tenantId, request.userId);
  const storageConnectorContext = await enrichFromConfiguredStorageConnectors(
    request.tenantId,
    request.userId,
    request.query,
    framework,
  );
  let enrichedContext = mergeEnrichedContexts(crmContext, personalDataContext, storageConnectorContext);
  if (dataSources?.length) {
    logger.info('decision-engine', 'CRM enrichment complete', {
      sources: crmContext.sources.length,
      successful: crmContext.sources.filter((s: { success: boolean }) => s.success).length,
    });
  }
  if (personalDataContext.sources.length > 0) {
    logger.info('decision-engine', 'Personal data server enrichment complete', {
      sources: personalDataContext.sources.length,
      recordCount: personalDataContext.customFields['pds_record_count'],
    });
  }
  if (storageConnectorContext.sources.length > 0) {
    logger.info('decision-engine', 'Configured storage enrichment complete', {
      sources: storageConnectorContext.sources.length,
      successful: storageConnectorContext.sources.filter((source) => source.success).length,
    });
  }

  // ── Step 3.9: Upload context injection ───────────────────────────────────
  // Read any uploaded files for this tenant, extract financial signals, and
  // annotate the query in the exact format local provider regex patterns match.
  // Nothing is invented — annotation only appended when signals are found.
  const uploadedContextBlock = buildSharedContext(request.tenantId);
  const uploadedSignals      = extractContextSignals(uploadedContextBlock.contextText);
  const uploadedFieldSummary = extractContextFieldSummary(uploadedContextBlock.contextText, uploadedContextBlock.files);
  const uploadedContextUsedInReasoning = uploadedSignals.signalCount > 0 || uploadedFieldSummary.extractedFields.length > 0;
  const uploadedContext = {
    hasFiles: uploadedContextBlock.files.length > 0,
    usedInReasoning: uploadedContextUsedInReasoning,
    signalCount: uploadedSignals.signalCount,
    note: uploadedContextUsedInReasoning
      ? `${uploadedFieldSummary.partialExtractionUsed ? 'Partial extraction used. ' : ''}Used uploaded context from ${uploadedContextBlock.files.length} file(s) in this answer.`
      : uploadedContextBlock.files.length > 0
        ? 'Uploaded files were available, but no structured signals from them were used in this answer.'
        : 'No uploaded files were available for this answer.',
    files: uploadedContextBlock.files,
    uploadedSourceIds: uploadedFieldSummary.uploadedSourceIds,
    extractedFields: uploadedFieldSummary.extractedFields,
    ignoredFields: uploadedFieldSummary.ignoredFields,
    partialExtractionUsed: uploadedFieldSummary.partialExtractionUsed,
  };
  const annotatedQuery = uploadedSignals.queryAnnotation
    ? (request.query + uploadedSignals.queryAnnotation)
    : request.query;
  const annotatedRequest = annotatedQuery !== request.query
    ? { ...request, query: annotatedQuery }
    : request;
  if (uploadedContextBlock.hasContent) {
    logger.info('decision-engine', 'Upload context injected', {
      fileCount:   uploadedContextBlock.files.length,
      signalCount: uploadedSignals.signalCount,
      tenantId:    request.tenantId,
    });
  }

  // ── Step 3.75: Context governance — classify and gate all inputs ──────────
  // Every input is labeled with source, type, confidence, and allowed_influence.
  // Only allowed context flows into the decision engine.
  // Audit trail: contextGovernance.allowed / contextGovernance.ignored
  const governedRetrieval = await runGovernedRetrieval(annotatedRequest, enrichedContext);
  enrichedContext = governedRetrieval.enrichedContext;

  const contextGovernance = classifyContext(annotatedRequest, normalizedInput, enrichedContext);
  logger.info('decision-engine', 'Context governance complete', {
    allowedCount: contextGovernance.allowed.length,
    ignoredCount: contextGovernance.ignored.length,
    ignoredLabels: contextGovernance.ignored.map((i) => i.label),
  });

  // ── Step 4: Provider fan-out + synthesis ─────────────────────────────────
  const webSearchEnabled = process.env.SOLOMON_WEB_SEARCH_ENABLED === 'true';

  let aiResult;
  let providerExecution;
  let executionType: 'LOCAL' | 'PROVIDER' | 'MULTI';
  let systemMode: 'SAFE_MODE' | 'ACTIVE_MODE';
  let warningFlags: string[];
  let ensembleContributors: Array<{ label: string; inspected: boolean; clean: boolean }> = [];
  try {
    const fanOutResult = await runFanOut(annotatedRequest, enrichedContext, {
      requireToolCalling: webSearchEnabled,
      forceSafeMode: request.structuredInputs?.forceSafeMode === true,
    });
    aiResult = fanOutResult.aiResult;
    providerExecution = fanOutResult.providerExecution;
    executionType = fanOutResult.executionType;
    systemMode = fanOutResult.systemMode;
    warningFlags = fanOutResult.warningFlags;
    ensembleContributors = fanOutResult.ensembleContributors ?? [];
    /*
      // Single local provider — legacy path, no enrichment injection
      // Attach NOT_APPLICABLE divergenceInfo for local-only path
          summary: 'Single local provider — no multi-provider divergence analysis applicable',
    */
  } catch (err) {
    logger.failClosed('decision-engine', 'Provider call failed', err);
    throw new Error(`FAIL_CLOSED: Provider failed: ${(err as Error).message}`);
  }

  if (governedRetrieval.execution.length > 0) {
    providerExecution = {
      ...providerExecution,
      succeeded: [...governedRetrieval.execution.filter((entry) => entry.status === 'succeeded'), ...providerExecution.succeeded],
      failed: [...governedRetrieval.execution.filter((entry) => entry.status === 'failed'), ...providerExecution.failed],
      skipped: [...governedRetrieval.execution.filter((entry) => entry.status === 'skipped'), ...providerExecution.skipped],
    };
  }

  const adjudicated = adjudicateGovernedReasoning(annotatedRequest, aiResult, governedRetrieval.retrieval);
  aiResult = adjudicated.result;

  // ── Step 4.5: Output validator — FINAL AUTHORITY on all verdicts ─────────
  // validateOutput() is always applied. No output may be returned without it.
  // Layers: contradiction check → scale variable check → Rule 3a → Rule 6.
  // If validateOutput is not called, the pipeline throws before returning.
  aiResult = validateOutput(request, aiResult);
  const validatorApplied = true as const;   // proof: this line is only reached after validateOutput

  if (aiResult.reasoningTrace.some(t => t.step === 'Input Contradiction Check')) {
    logger.warn('decision-engine', 'Output contradictions detected and corrected', {
      adjustedVerdict: aiResult.verdict,
      adjustedConfidence: aiResult.confidence,
    });
  }
  if (aiResult.reasoningTrace.some(t => t.step === 'Rule 3a Hard Block')) {
    logger.warn('decision-engine', 'Rule 3a hard block applied by validator', {
      adjustedVerdict: aiResult.verdict,
    });
  }

  // ── Step 4.55: Native grounding lane for factual GENERAL queries ─────────
  // Only reachable for decision_type GENERAL (no capital/scale/investment
  // signal detected) — see applyNativeGroundingForGeneralQuery above. A real,
  // cited web answer replaces the boilerplate risk template ONLY when the
  // grounding lane actually finds one; otherwise aiResult is untouched.
  aiResult = await applyNativeGroundingForGeneralQuery(
    normalizedInput.decision_type,
    annotatedRequest.query ?? request.query,
    aiResult,
  );

  // ── Step 4.75: Capital governance enforcement ─────────────────────────────
  // When the input is classified as a capital/scale decision (governanceRequired)
  // and critical financial inputs are missing, the verdict MUST NOT be APPROVED.
  // Insufficient evidence for a capital commitment requires CONDITIONS at minimum.
  // This cannot be overridden by provider output or validator heuristics.
  if (
    normalizedInput.governanceRequired &&
    normalizedInput.missing_fields.length > 0 &&
    aiResult.verdict === 'APPROVED'
  ) {
    logger.warn('decision-engine', 'Capital governance enforcement: APPROVED → CONDITIONS', {
      decisionType: normalizedInput.decision_type,
      missingFields: normalizedInput.missing_fields,
    });
    aiResult = {
      ...aiResult,
      verdict: 'CONDITIONS' as Verdict,
      reasoningTrace: [
        ...aiResult.reasoningTrace,
        {
          step: 'Capital Governance Enforcement',
          reasoning: `${normalizedInput.decision_type} still requires additional financial inputs before full approval. Missing: ${normalizedInput.missing_fields.join(', ')}. Analysis can proceed in conditional reasoning mode, but the verdict is capped at CONDITIONS until those inputs are confirmed.`,
          confidence: 0.88,
        },
      ],
    };
  }

  // ── Step 4.8: Uncertainty enforcement ────────────────────────────────────
  // When data is insufficient or unreliable for a capital/scale decision,
  // the output must reflect that uncertainty — not minimize it.
  //
  // Rules:
  //   1. Verdict must not be APPROVED (already enforced at 4.75 for missing_fields,
  //      but uncertaintyFlag also fires for unvalidated CAC with no missing_fields).
  //   2. Forbidden language is scrubbed from executiveSummary.
  //   3. "Insufficient validated data" is injected into reasoningTrace.
  const UNCERTAINTY_GOVERNED: readonly string[] = ['SCALE_DECISION', 'CAPITAL_ALLOCATION'];
  if (normalizedInput.uncertaintyFlag && UNCERTAINTY_GOVERNED.includes(normalizedInput.decision_type)) {
    // Rule 1: cap APPROVED
    if (aiResult.verdict === 'APPROVED') {
      aiResult = { ...aiResult, verdict: 'CONDITIONS' as Verdict };
    }

    // Rule 1b: CAPITAL_ALLOCATION summary overlay.
    // Keep the provider analysis, but make the conditional posture explicit so
    // uncertainty is labeled rather than turned into a false dead-end.
    logger.warn('decision-engine', 'Capital override gate', {
      decision_type:    normalizedInput.decision_type,
      uncertaintyFlag:  normalizedInput.uncertaintyFlag,
      summaryBefore:    aiResult.executiveSummary.substring(0, 120),
    });
    if (normalizedInput.decision_type === 'CAPITAL_ALLOCATION') {
      aiResult = {
        ...aiResult,
        executiveSummary:
          `${aiResult.executiveSummary} ` +
          'Conditional reasoning is active here: I can still analyze the business case using the available budget, uploaded context, and operating constraints, but full approval stays withheld until validated acquisition economics and payback timing are confirmed.',
      };
      logger.warn('decision-engine', 'Capital override APPLIED', {
        summaryAfter: aiResult.executiveSummary.substring(0, 120),
      });
    } else {
      logger.warn('decision-engine', 'Capital override SKIPPED — not CAPITAL_ALLOCATION', {
        decision_type: normalizedInput.decision_type,
      });
    }

    // Rule 2: scrub forbidden language from executive summary and next steps.
    // Pattern order is intentional: longer/more-specific patterns run before
    // the short "proceed" catch-all to avoid double-replacement.
    const SCRUB: Array<{ pattern: RegExp; replacement: string }> = [
      {
        // "Positive indicators (...) support proceeding." — buildGeneralResult low-risk path
        pattern: /Positive\s+indicators[^.]*support\s+proceeding\./gi,
        replacement: 'Insufficient validated data — action should be deferred until data is validated.',
      },
      {
        pattern: /no\s+acute\s+risk\s+signals/gi,
        replacement: 'insufficient evidence to support scaling — risk cannot be properly assessed',
      },
      {
        pattern: /(?:reasonable|safe)\s+to\s+proceed/gi,
        replacement: 'do not proceed without validation',
      },
      {
        // "Proceed with standard documentation." / "Proceed with X."
        pattern: /\bProceed\s+with\s+[^.!?]*/gi,
        replacement: 'Do not proceed without validation',
      },
      {
        // Bare "Proceed." sentence
        pattern: /\bProceed\./g,
        replacement: 'Do not proceed without validation.',
      },
    ];

    // Summary scrub — skipped for CAPITAL_ALLOCATION because Rule 1b already
    // replaced the entire summary with the canonical uncertainty statement.
    // Running SCRUB patterns against the canonical text causes self-referential
    // double-replacement (e.g. "approved under" in the canonical string matches
    // the approval scrub pattern).
    let summary = aiResult.executiveSummary;
    if (normalizedInput.decision_type !== 'CAPITAL_ALLOCATION') {
      for (const { pattern, replacement } of SCRUB) {
        summary = summary.replace(pattern, replacement);
      }
    }

    // Scrub "proceed" from nextSteps — replace the entire step atomically.
    // Chained partial replacements risk cascading matches on intermediate strings,
    // so any step containing "proceed" is replaced wholesale with a canonical
    // validation-first instruction.
    const sanitizedNextSteps = aiResult.nextSteps.map((step) =>
      /\bproceed\b/i.test(step)
        ? 'Do not proceed without validation — action should be deferred until data is validated'
        : step,
    );

    // Rule 3: inject uncertainty reasoning (once only)
    if (!aiResult.reasoningTrace.some((t) => t.step === 'Uncertainty Enforcement')) {
      const missingNote = normalizedInput.missing_fields.length > 0
        ? ` Missing required fields: ${normalizedInput.missing_fields.join(', ')}.`
        : '';
      const cacNote = normalizedInput.cac_status !== 'validated'
        ? ` CAC is ${normalizedInput.cac_status} — acquisition economics are not confirmed.`
        : '';
      aiResult = {
        ...aiResult,
        executiveSummary: summary,
        nextSteps: sanitizedNextSteps,
        reasoningTrace: [
          ...aiResult.reasoningTrace,
          {
            step: 'Uncertainty Enforcement',
            reasoning: `Conditional reasoning applied because validated data is incomplete.${cacNote}${missingNote} Analysis can proceed with explicit assumptions, but full approval remains withheld until these inputs are confirmed.`,
            confidence: 0.88,
          },
        ],
      };
    } else {
      aiResult = { ...aiResult, executiveSummary: summary, nextSteps: sanitizedNextSteps };
    }

    logger.warn('decision-engine', 'Uncertainty enforcement applied', {
      decisionType:  normalizedInput.decision_type,
      verdict:       aiResult.verdict,
      cacStatus:     normalizedInput.cac_status,
      missingFields: normalizedInput.missing_fields,
    });
  }

  aiResult = ensureConditionalReasoningSections(aiResult, normalizedInput, uploadedContext, request.query ?? '');

  // ── Step 5: Governance policy check ──────────────────────────────────────
  const policyResult = runPolicyCheck(request, aiResult, tenant);
  const finalVerdict = reconcileVerdict(aiResult.verdict, policyResult.status);

  logger.audit('decision-engine', 'Policy and verdict determined', {
    policyStatus: policyResult.status,
    aiVerdict: aiResult.verdict,
    finalVerdict,
    tenantId: request.tenantId,
  });

  // ── Step 5.5: Derive executionType + compute deterministic escalation ────
  const escalation = computeEscalation(
    aiResult.confidence,
    finalVerdict,
    policyResult.status as PolicyStatus,
    aiResult.divergenceInfo,
    request.governanceMode,
  );

  // ── Posture standardization ───────────────────────────────────────────────
  // Applied after computeEscalation() to enforce semantic separation:
  //   HOLD  → uncertainty, risk containment, hard constraints (all blocking conditions)
  //   REVIEW → contradictions and conflicting signals only
  //   PASS  → all governance thresholds met, no uncertainty
  //
  // Priority order: HOLD > REVIEW > PASS.
  // HOLD conditions override REVIEW; REVIEW only upgrades PASS.

  // Hard constraint trace steps — any of these forces HOLD regardless of verdict
  const HARD_CONSTRAINT_STEPS = [
    'Rule 3a Hard Block',
    'Hard Risk Override',
  ] as const;
  const hasHardConstraint = aiResult.reasoningTrace.some((t) =>
    (HARD_CONSTRAINT_STEPS as readonly string[]).includes(t.step),
  );

  // Contradiction step — forces REVIEW when no HOLD condition applies
  const hasContradiction = aiResult.reasoningTrace.some(
    (t) => t.step === 'Input Contradiction Check',
  );

  const isUncertaintyHold =
    normalizedInput.uncertaintyFlag &&
    UNCERTAINTY_GOVERNED.includes(normalizedInput.decision_type);
  const isConditionalReasoningCase =
    finalVerdict === 'CONDITIONS' &&
    normalizedInput.missing_fields.length > 0 &&
    !hasHardConstraint;

  let resolvedEscalation = escalation;

  if ((isUncertaintyHold && !isConditionalReasoningCase) || hasHardConstraint) {
    // HOLD — uncertainty or hard constraint; overrides REVIEW and PASS
    if (resolvedEscalation.posture !== 'HOLD') {
      const reason = hasHardConstraint
        ? 'HOLD — hard governance constraint applied to this decision'
        : 'HOLD — insufficient validated data for capital/scale decision';
      const trigger = hasHardConstraint ? 'hard_constraint' : 'uncertainty_flag';
      resolvedEscalation = {
        ...escalation,
        posture:  'HOLD',
        reason,
        triggers: [...escalation.triggers, trigger],
      };
    }
  } else if (isConditionalReasoningCase) {
    resolvedEscalation = {
      ...escalation,
      posture: 'PASS',
      reason: 'PASS — conditional reasoning can proceed with explicit assumptions and labeled uncertainty',
      triggers: [...escalation.triggers.filter((trigger) => trigger !== 'HOLD-MEDIUM-CONFIDENCE'), 'conditional_reasoning'],
    };
  } else if (hasContradiction && resolvedEscalation.posture === 'PASS') {
    // REVIEW — contradiction detected, no HOLD condition applies
    resolvedEscalation = {
      ...escalation,
      posture:  'REVIEW',
      reason:   'REVIEW — input contradiction detected and corrected',
      triggers: [...escalation.triggers, 'contradiction_detected'],
    };
  }

  logger.info('decision-engine', 'Escalation posture computed', {
    posture: resolvedEscalation.posture,
    triggers: resolvedEscalation.triggers,
    executionType,
  });

  // ── Step 5.9: Confidence must be supported by evidence — BEFORE persistence ──
  //
  // The ceiling is also applied at standardizeEvaluationResponse (the API funnel), but applying it
  // ONLY there would create a TRUTH SPLIT: the tamper-evident ledger, the `decisions` row and the
  // signed decision certificate are all written below, so they would permanently record the
  // engine's raw claim (0.9) while the operator is shown the evidence-supported value (0.35). The
  // downloadable certificate would print 90% for a decision the console labels 35% — and the
  // AUDITED number would be the dishonest one. For a governance product that is the worst possible
  // place for the discrepancy to live, so the cap is applied here and everything downstream — API,
  // ledger, decisions table, certificate — reports one number.
  //
  // ORDERING IS LOAD-BEARING. This runs AFTER both governance gates — runPolicyCheck above and
  // computeEscalation immediately above — because it is a REPORTING correction, not a gate input.
  // It previously sat before computeEscalation, and the consequence was not local: evidence has not
  // been attached yet at this point in the pipeline (source attribution happens later, in the
  // route), so buildAnswerEvidence here sees nothing and returns `ungrounded` for EVERY
  // non-deterministic query. The escalation engine then read that constant 0.35 against a 0.55 HOLD
  // threshold and returned HOLD for every such decision, reporting "confidence threshold breached"
  // for a confidence it had never actually measured. That posture is what governanceAllowsExecution
  // reads, so the entire high-risk execution lane was unreachable product-wide. Keeping the cap
  // below the gates restores what the ceiling was built to be — the audited number is corrected,
  // and which decisions PASS is still decided by the engine's own claim. Whether an ungrounded
  // answer should ALSO trip a governance gate is a deliberate operator policy, not a side effect of
  // where a reporting fix happens to sit.
  //
  // The ceiling itself lives in applyEvidenceConfidenceCeiling so the REPLAY engine applies the
  // identical transform. It used to be inlined here, which meant a replay re-ran reasoning without
  // it and compared a raw claim against this capped, persisted number — reporting a reproducible
  // pipeline as non-deterministic.
  const ceiling = applyEvidenceConfidenceCeiling(aiResult, request.query ?? '');
  aiResult = ceiling.result;
  // The summary's "Confidence Level:" line was written before this ceiling ran; restate it at the number
  // the decision actually carries, so the certified text never contradicts its own confidence.
  aiResult = { ...aiResult, executiveSummary: reconcileStatedConfidence(aiResult.executiveSummary, aiResult.confidence) };

  // ── Reason an ADVISORY analysis from the FINAL question + verdict + confidence + evidence ──
  // Runs AFTER every governance transform (validateOutput, policy reconcile, escalation, and the
  // evidence-confidence ceiling above), so the model is handed the FINAL verdict and FINAL confidence.
  // CRITICAL: this is ADVISORY annotation, NOT the decision. It does NOT replace executiveSummary —
  // that stays the deterministic, validated, REPLAYABLE template that is the certified decision. A
  // local model cannot author the certified/ledgered/replayed narrative: its free prose is non-
  // deterministic (replay cannot reproduce it) and cannot be robustly verified against the verdict
  // (a keyword guard misses synonym contradictions), so it may only ANNOTATE the governed decision,
  // never be it. reasonedAnalysis is carried consistently into the ledger and the return below (no
  // truth split) but is EXCLUDED from the determinism guarantee and kept OUT of the certificate.
  // Fail-safe: a null result (model unavailable, as in every test) leaves the deterministic decision
  // exactly as-is, so this is purely additive.
  let reasonedAnalysis: string | undefined;
  try {
    const reasonedSummary = await reasonDecisionSummary({
      query: annotatedRequest.query,
      verdict: finalVerdict,
      confidence: aiResult.confidence,
      // Perplexity retrieval is usually unconfigured (null); the NATIVE grounding lane is what actually
      // quoted live sources into the summary. Hand those to the analysis too — measured 2026-09-23: the
      // reasoner said "I cannot pick without evidence" directly above a Forbes comparison it never saw.
      evidence: governedRetrieval.retrieval
        ?? (aiResult.framework === 'grounded-factual-answer' ? { groundedAnswer: aiResult.executiveSummary } : null),
      // A LAN placement of this analysis (a big host on the local network) is audited under this tenant.
      audit: { tenantId: request.tenantId, userId: request.userId },
    });
    if (reasonedSummary) reasonedAnalysis = reasonedSummary;
  } catch { /* additive: a reasoner failure must never break the decision */ }
  // CARRIED OUT OF THE ENGINE, not just onto the local aiResult copy. The ceiling records the
  // original claim so a later stage can recompute from it once source attribution proves the answer
  // grounded — but that only works if the value actually LEAVES here. It has to reach both the
  // ledger payload (so the audit records the claim AND the capped value, making the downstream
  // recomputation reproducible from the record) and the returned object (which is the only copy the
  // route's rebuildEvidenceAfterSourceAttribution ever sees). Undefined when nothing was capped, so
  // the field stays a truthful marker of "the ceiling lowered this" rather than noise on every row.
  const reportedPreCapConfidence = ceiling.capped ? ceiling.preCapConfidence : undefined;
  if (ceiling.capped) {
    logger.audit('decision-engine', 'Confidence capped to evidence support', {
      claimed: ceiling.preCapConfidence,
      supported: ceiling.supportedConfidence,
      sufficiency: ceiling.sufficiency,
      tenantId: request.tenantId,
    });
  }

  // Plain-language one-liner for the simple answer layer — child-readable by design.
  // Derived BEFORE the ledger write because this string is the canonical answer the
  // standardized response carries (deriveCanonicalAnswer prefers it over the executive
  // summary), and the canonical execution record is replayed against the ledger. A ledger
  // that omits the answer actually given cannot verify the record that quotes it.
  const plainSummary = derivePlainSummary(finalVerdict, normalizedInput);

  // ── Step 6: Write append-only ledger record ───────────────────────────────
  const id = decisionId();
  const timestamp = new Date().toISOString();

  const responsePayload = {
    decisionId: id,
    timestamp,
    plainSummary,
    framework: aiResult.framework,
    policyStatus: policyResult.status,
    confidence: aiResult.confidence,
    ...(reportedPreCapConfidence !== undefined ? { preCapConfidence: reportedPreCapConfidence } : {}),
    confidenceDrivers: aiResult.confidenceDrivers,
    verdict: finalVerdict,
    providerDisplayName: aiResult.providerDisplayName,
    executiveSummary: aiResult.executiveSummary,
    // Advisory, model-generated, explicitly non-deterministic — recorded for audit, never the decision.
    ...(reasonedAnalysis ? { reasonedAnalysis } : {}),
    nextSteps: aiResult.nextSteps,
    keyRisks: aiResult.keyRisks,
    changeMindFactors: aiResult.changeMindFactors,
    reasoningTrace: aiResult.reasoningTrace,
    providerUsed: aiResult.rawModel,
    policyResult,
    executionType,
    divergenceInfo: aiResult.divergenceInfo,
    escalation: resolvedEscalation,
    providerExecution,
    adjudication: adjudicated.adjudication,
    uploadedContext,
    inquirySourcePath: request.inquiryPipelineState?.sourcePath,
    inquiryPipeline: request.inquiryPipelineState,
  };

  let ledgerRecord;
  try {
    ledgerRecord = appendLedger({
      tenantId: request.tenantId,
      userId: request.userId,
      requestPayload: request,
      responsePayload,
      recordType: 'DECISION',
    });
  } catch (err) {
    logger.failClosed('decision-engine', 'Ledger write failed', err);
    throw new Error(`FAIL_CLOSED: Ledger write failed: ${(err as Error).message}`);
  }

  // ── Step 7: Write decisions table ────────────────────────────────────────
  withFailClosed('insertDecision', () => {
    const db = getDb();
    db.prepare(`
      INSERT INTO decisions (id, tenantId, userId, framework, verdict, policyStatus, confidence, providerUsed, ledgerId, auditHash, timestamp)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id, request.tenantId, request.userId, aiResult.framework,
      finalVerdict, policyResult.status, aiResult.confidence,
      aiResult.rawModel, ledgerRecord.id, ledgerRecord.hash, timestamp
    );
  });

  // ── Step 8: Generate decision certificate ────────────────────────────────
  const cert = buildCertificate({
    decisionId: id,
    timestamp,
    tenantId: request.tenantId,
    framework: aiResult.framework,
    verdict: finalVerdict,
    confidence: aiResult.confidence,
    policyStatus: policyResult.status as PolicyStatus,
    auditHash: ledgerRecord.hash,
    previousHash: ledgerRecord.previousHash,
    replayAvailable: true,
    providerUsed: aiResult.rawModel,
    providerDisplayName: aiResult.providerDisplayName,
    executiveSummary: aiResult.executiveSummary,
  });

  const jsonExport = exportJson(cert);
  const csvExport = exportCsv(cert);
  let pdfPath: string | undefined;
  try {
    pdfPath = await exportPdf(cert, aiResult);
  } catch (err) {
    logger.warn('decision-engine', 'PDF generation failed (non-fatal)', err);
  }

  storeCertificate({
    decisionId: id,
    tenantId: request.tenantId,
    jsonPayload: jsonExport,
    csvPayload: csvExport,
    pdfPath,
  });

  // ── Step 9: Enqueue human review if ESCALATED ────────────────────────────
  if (finalVerdict === 'ESCALATED') {
    try {
      createReviewQueueItem({
        decisionId: id,
        tenantId: request.tenantId,
        userId: request.userId,
        verdict: finalVerdict,
        query: request.query,
        framework: aiResult.framework,
        confidence: aiResult.confidence,
        escalationReasons: [...policyResult.escalationReasons, ...aiResult.reasoningTrace
          .filter((t) => t.confidence < 0.7)
          .map((t) => `Low confidence in step "${t.step}": ${t.confidence.toFixed(2)}`)
        ],
      });
    } catch (err) {
      logger.warn('decision-engine', 'Review queue enqueue failed (non-fatal)', err);
    }
  }

  // ── Step 10: Build and return response ───────────────────────────────────
  logger.audit('decision-engine', 'Decision complete', {
    id,
    verdict:         finalVerdict,
    tenantId:        request.tenantId,
    decisionType:    normalizedInput.decision_type,
    validatorApplied,
    rulesTriggered:  aiResult.reasoningTrace
      .filter(t => ['Rule 3a Hard Block', 'Hard Risk Override', 'Input Contradiction Check', 'Scale Variable Preservation Check'].includes(t.step))
      .map(t => t.step),
    contextUsedCount:   contextGovernance.allowed.length,
    contextIgnoredCount: contextGovernance.ignored.length,
  });

  recordRuntimeMetric({
    metricName: 'decision.outcome',
    metricScope: 'decision-engine',
    classification: 'LOCAL_ONLY',
    metricValue: 1,
    dimensions: {
      framework: aiResult.framework,
      verdict: finalVerdict,
      policyStatus: policyResult.status,
      decisionType: normalizedInput.decision_type,
      executionType,
      systemMode,
      fallbackTriggered: providerExecution.fallback !== undefined,
      uploadedContextUsed: uploadedContext.usedInReasoning,
      uploadedSignalCount: uploadedContext.signalCount,
      contextUsedCount: contextGovernance.allowed.length,
      contextIgnoredCount: contextGovernance.ignored.length,
    },
  });

  recordGlobalLearningSignal({
    classification: 'NON_PROPRIETARY_GLOBAL',
    signalType: 'decision_outcome',
    sourceArea: 'decision-engine',
    payload: {
      framework: aiResult.framework,
      verdict: finalVerdict,
      policyStatus: policyResult.status,
      decisionType: normalizedInput.decision_type,
      executionType,
      systemMode,
      fallbackTriggered: providerExecution.fallback !== undefined,
      uploadedContextUsed: uploadedContext.usedInReasoning,
      uploadedSignalCount: uploadedContext.signalCount,
      contextUsedCount: contextGovernance.allowed.length,
      contextIgnoredCount: contextGovernance.ignored.length,
      confidenceBucket: Math.round(aiResult.confidence * 10) / 10,
    },
  });

  return {
    decisionId: id,
    timestamp,
    tenantId: request.tenantId,
    userId: request.userId,
    framework: aiResult.framework,
    policyStatus: policyResult.status as PolicyStatus,
    plainSummary,
    confidence: aiResult.confidence,
    ...(reportedPreCapConfidence !== undefined ? { preCapConfidence: reportedPreCapConfidence } : {}),
    confidenceDrivers: aiResult.confidenceDrivers,
    verdict: finalVerdict,
    providerDisplayName: aiResult.providerDisplayName,
    executiveSummary: aiResult.executiveSummary,
    // Advisory, model-generated, explicitly non-deterministic — surfaced to the operator, never the decision.
    ...(reasonedAnalysis ? { reasonedAnalysis } : {}),
    nextSteps: aiResult.nextSteps,
    keyRisks: aiResult.keyRisks,
    changeMindFactors: aiResult.changeMindFactors,
    reasoningTrace: aiResult.reasoningTrace,
    providerUsed: aiResult.rawModel,
    replayAvailable: true,
    auditHash: ledgerRecord.hash,
    previousHash: ledgerRecord.previousHash,
    certificateExports: {
      json: `/api/certificates/${id}/json?tenantId=${request.tenantId}`,
      csv: `/api/certificates/${id}/csv?tenantId=${request.tenantId}`,
      pdf: `/api/certificates/${id}/pdf?tenantId=${request.tenantId}`,
    },
    executionType,
    divergenceInfo: aiResult.divergenceInfo,
    escalation: resolvedEscalation,
    runtimeVersionVector: getVersionVector(),
    // ── Governance enforcement fields ─────────────────────────────────────
    validatorApplied,
    normalizedInput,
    decisionType: normalizedInput.decision_type,
    contextUsed:    contextGovernance.allowed,
    contextIgnored: contextGovernance.ignored,
    uploadedContext,
    providerExecution,
    adjudication: adjudicated.adjudication,
    inquirySourcePath: request.inquiryPipelineState?.sourcePath,
    inquiryPipeline: request.inquiryPipelineState,
    systemMode,
    warningFlags,
    ...(ensembleContributors.length > 0 ? { ensembleContributors } : {}),
  };
}



