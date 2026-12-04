/**
 * Intent Router — handles non-DECISION intents through specialized engines.
 * Bypasses governance pipeline (no policy check, no AI provider call).
 * Still writes to ledger + generates certificates for full audit trail.
 * Decision engine is completely untouched.
 */

import type { DecisionRequest, DecisionResponse } from '../../../contracts/types.js';
import type { IntentClassification } from './intent-classifier.js';
import { buildStrategyResult } from './strategy-engine.js';
import { buildDiagnosticResult } from './diagnostic-engine.js';
import { buildGroundedInformationalResult } from './informational-engine.js';
import { isVagueInput, buildClarificationEngineResult } from './input-guard.js';
import { assertTenantExists } from '../storage/tenants.js';
import { validateDecisionRequest, inferDomain } from '../utils/validation.js';
import { appendLedger } from '../storage/ledger.js';
import { storeCertificate } from '../storage/certificates.js';
import { buildCertificate, exportJson, exportCsv, exportPdf } from '../runtime/certificate-engine.js';
import { decisionId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';

type EngineResult = {
  framework:           string;
  confidence:          number;
  confidenceDrivers:   string[];
  verdict:             'CONDITIONS' | 'ESCALATED' | 'BLOCKED';
  providerDisplayName: string;
  executiveSummary:    string;
  nextSteps:           string[];
  keyRisks:            string[];
  changeMindFactors:   string[];
  reasoningTrace:      Array<{ step: string; reasoning: string; confidence: number }>;
  rawModel:            string;
  intentType:          string;
  // Optional intent-specific extras
  recommendedDirection?: string;
  severity?:             string;
  systemAssessment?:     string;
  topicLabel?:           string;
};

export async function routeNonDecision(
  request: DecisionRequest,
  classification: IntentClassification,
): Promise<DecisionResponse> {
  // ── Step 1: Validate input (same rules as DECISION) ────────────────────────
  const errors = validateDecisionRequest(request);
  if (errors.length > 0) {
    logger.failClosed('intent-router', 'Input validation failed', errors);
    throw new Error(`FAIL_CLOSED: Input validation failed: ${errors.map((e) => `${e.field}: ${e.message}`).join('; ')}`);
  }

  // ── Step 2: Resolve framework ──────────────────────────────────────────────
  const framework = inferDomain(request.query, request.framework ?? request.domain);

  // ── Step 3: Assert tenant exists ───────────────────────────────────────────
  assertTenantExists(request.tenantId);

  // ── Step 4: Route to appropriate engine ───────────────────────────────────
  //
  // Fix 4: Vague input gate — runs before STRATEGY and INFORMATIONAL dispatch.
  // If the query lacks domain context, return a structured clarification request.
  // NEVER produce a generic knowledge-base response for vague inputs.
  //
  // DIAGNOSTIC and DECISION (handled in decision-engine.ts) are not gated here —
  // those paths already require structured signals to reach this point.
  let engineResult: EngineResult;
  switch (classification.type) {
    case 'STRATEGY':
      if (isVagueInput(request.query ?? '')) {
        logger.info('intent-router', 'Vague input intercepted before strategy engine', { tenantId: request.tenantId });
        engineResult = buildClarificationEngineResult(request.query ?? '') as unknown as EngineResult;
      } else {
        engineResult = buildStrategyResult(request, classification);
      }
      break;
    case 'DIAGNOSTIC':
      engineResult = buildDiagnosticResult(request, classification);
      break;
    case 'INFORMATIONAL':
      if (isVagueInput(request.query ?? '')) {
        logger.info('intent-router', 'Vague input intercepted before informational engine', { tenantId: request.tenantId });
        engineResult = buildClarificationEngineResult(request.query ?? '') as unknown as EngineResult;
      } else {
        // Reach out and READ before answering. routeNonDecision is already async,
        // so this costs a few seconds and buys an answer with sources instead of
        // a static topic-table entry.
        engineResult = await buildGroundedInformationalResult(request, classification);
      }
      break;
    default:
      throw new Error(`FAIL_CLOSED: Unexpected non-DECISION intent type: ${(classification as { type: string }).type}`);
  }

  logger.info('intent-router', 'Engine result generated', {
    intentType:  engineResult.intentType,
    framework:   engineResult.framework,
    verdict:     engineResult.verdict,
    tenantId:    request.tenantId,
  });

  // ── Step 5: Write to append-only ledger ────────────────────────────────────
  const id        = decisionId();
  const timestamp = new Date().toISOString();

  const responsePayload = {
    decisionId:    id,
    timestamp,
    framework:     engineResult.framework,
    intentType:    engineResult.intentType,
    policyStatus:  'PASSED',
    confidence:    engineResult.confidence,
    verdict:       engineResult.verdict,
    providerUsed:  engineResult.rawModel,
  };

  let ledgerRecord;
  try {
    ledgerRecord = appendLedger({
      tenantId:        request.tenantId,
      userId:          request.userId,
      requestPayload:  request,
      responsePayload,
      recordType:      'DECISION',
    });
  } catch (err) {
    logger.failClosed('intent-router', 'Ledger write failed', err);
    throw new Error(`FAIL_CLOSED: Ledger write failed: ${(err as Error).message}`);
  }

  // ── Step 6: Generate certificate ──────────────────────────────────────────
  const cert = buildCertificate({
    decisionId:          id,
    timestamp,
    tenantId:            request.tenantId,
    framework:           engineResult.framework,
    verdict:             engineResult.verdict,
    confidence:          engineResult.confidence,
    policyStatus:        'PASSED',
    auditHash:           ledgerRecord.hash,
    previousHash:        ledgerRecord.previousHash,
    replayAvailable:     false,
    providerUsed:        engineResult.rawModel,
    providerDisplayName: engineResult.providerDisplayName,
    executiveSummary:    engineResult.executiveSummary,
  });

  const jsonExport = exportJson(cert);
  const csvExport  = exportCsv(cert);
  let pdfPath: string | undefined;
  try {
    pdfPath = await exportPdf(cert, engineResult as Parameters<typeof exportPdf>[1]);
  } catch (err) {
    logger.warn('intent-router', 'PDF generation failed (non-fatal)', err);
  }

  storeCertificate({
    decisionId: id,
    tenantId:   request.tenantId,
    jsonPayload: jsonExport,
    csvPayload:  csvExport,
    pdfPath,
  });

  // ── Step 7: Build DecisionResponse with intent-specific extras ─────────────
  logger.audit('intent-router', 'Non-decision intent complete', {
    id,
    intentType: engineResult.intentType,
    verdict:    engineResult.verdict,
    tenantId:   request.tenantId,
  });

  return {
    decisionId:          id,
    timestamp,
    tenantId:            request.tenantId,
    userId:              request.userId,
    framework:           engineResult.framework,
    policyStatus:        'PASSED',
    confidence:          engineResult.confidence,
    confidenceDrivers:   engineResult.confidenceDrivers,
    verdict:             engineResult.verdict,
    providerDisplayName: engineResult.providerDisplayName,
    executiveSummary:    engineResult.executiveSummary,
    nextSteps:           engineResult.nextSteps,
    keyRisks:            engineResult.keyRisks,
    changeMindFactors:   engineResult.changeMindFactors,
    reasoningTrace:      engineResult.reasoningTrace,
    providerUsed:        engineResult.rawModel,
    replayAvailable:     false,
    auditHash:           ledgerRecord.hash,
    previousHash:        ledgerRecord.previousHash,
    certificateExports: {
      json: `/api/certificates/${id}/json?tenantId=${encodeURIComponent(request.tenantId)}`,
      csv:  `/api/certificates/${id}/csv?tenantId=${encodeURIComponent(request.tenantId)}`,
      pdf:  `/api/certificates/${id}/pdf?tenantId=${encodeURIComponent(request.tenantId)}`,
    },
    // Intent-specific fields (additive — existing response assertions pass unchanged)
    intentType:           engineResult.intentType,
    severity:             engineResult.severity,
    recommendedDirection: engineResult.recommendedDirection,
    systemAssessment:     engineResult.systemAssessment,
  } as DecisionResponse;
}
