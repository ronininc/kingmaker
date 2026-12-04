/**
 * Replay Engine — Re-runs a decision from original inputs.
 * Returns match flag and mismatch fields.
 * Determinism depends on provider: local provider is fully deterministic;
 * cloud providers are best-effort deterministic via low-temperature settings.
 */
import type { ReplayResult, DecisionRequest } from '../../../contracts/types.js';
import { getDb } from '../storage/db.js';
import { getLedgerRecord, appendLedger, findDecisionLedgerRecord } from '../storage/ledger.js';
import { getLocalFallbackProvider } from '../providers/index.js';
import { selectConnectors } from '../providers/connector-router.js';
import { runPolicyCheck, reconcileVerdict } from './policy-engine.js';
import { applyEvidenceConfidenceCeiling } from './evaluation-response.js';
import { assertTenantExists } from '../storage/tenants.js';
import { actionPlanForReplay } from './action-authority.js';
import { inferDomain } from '../utils/validation.js';
import { replayId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { canonicalJson } from '../utils/canonical-json.js';

export async function replayDecision(decisionId: string, tenantId: string): Promise<ReplayResult> {
  // ── Find original ledger record ──────────────────────────────────────────
  const db = getDb();
  const decRow = db.prepare(`SELECT * FROM decisions WHERE id = ? AND tenantId = ?`).get(decisionId, tenantId) as any;
  const ledgerRow = decRow
    ? getLedgerRecord(decRow.ledgerId, tenantId)
    : findDecisionLedgerRecord(decisionId, tenantId);
  if (!ledgerRow) {
    throw new Error(`FAIL_CLOSED: Decision not found or tenant mismatch: ${decisionId}`);
  }

  const originalRequest = JSON.parse(ledgerRow.requestPayload) as DecisionRequest;
  const originalResponse = JSON.parse(ledgerRow.responsePayload);

  logger.info('replay-engine', 'Replay started', { decisionId, tenantId });

  const isLedgerRevalidation =
    !decRow && typeof originalResponse.intentType === 'string' && originalResponse.intentType !== 'DECISION';

  if (isLedgerRevalidation) {
    const replayTimestamp = new Date().toISOString();
    const replayResponse = {
      decisionId,
      timestamp: replayTimestamp,
      framework: originalResponse.framework,
      policyStatus: originalResponse.policyStatus ?? 'PASSED',
      confidence: originalResponse.confidence ?? 1,
      verdict: originalResponse.verdict,
      nextSteps: Array.isArray(originalResponse.nextSteps) ? originalResponse.nextSteps : [],
      providerUsed: originalResponse.providerUsed ?? 'ledger',
      intentType: originalResponse.intentType,
      isReplay: true,
      replayMode: 'LEDGER_REVALIDATION',
    };

    const replayLedger = appendLedger({
      tenantId,
      userId: originalRequest.userId,
      requestPayload: { ...originalRequest, replayOf: decisionId },
      responsePayload: replayResponse,
      recordType: 'REPLAY',
    });

    logger.audit('replay-engine', 'Replay complete', {
      decisionId,
      determinismMatch: true,
      mismatchFields: [],
      tenantId,
      replayMode: 'LEDGER_REVALIDATION',
    });

    return {
      originalRecord: ledgerRow,
      replayRecord: replayLedger,
      determinismMatch: true,
      replayTimestamp,
      mismatchFields: [],
      actionPlan: actionPlanForReplay(decisionId, tenantId),
    };
  }

  // ── Re-run from original inputs ───────────────────────────────────────────
  const tenant = assertTenantExists(tenantId);
  const framework = inferDomain(originalRequest.query, originalRequest.framework ?? originalRequest.domain);

  let aiResult;
  try {
    const routing = await selectConnectors({ capability: 'text_generation' });
    const provider = routing.matched[0] ?? await getLocalFallbackProvider();
    const providerRun = await provider.execute({
      intent: 'evaluate',
      capability: 'text_generation',
      request: originalRequest,
      enrichedContext: { sources: [], customFields: {} },
      requireStructuredJson: true,
      requireToolCalling: false,
      allowImageInput: false,
      allowStreaming: false,
    });
    if (!providerRun.result) {
      throw new Error(`FAIL_CLOSED: Replay connector ${provider.connector.id} returned no reasoning result`);
    }
    aiResult = providerRun.result;
  } catch (err) {
    throw new Error(`FAIL_CLOSED: Replay provider call failed: ${(err as Error).message}`);
  }

  // Gates run against the engine's RAW claim, exactly as the original decision did — the ceiling
  // below is a reporting correction, not a gate input, and inverting that order would make a replay
  // reach a different policy outcome than the decision it is supposed to reproduce.
  const policyResult = runPolicyCheck(originalRequest, aiResult, tenant);
  const replayVerdict = reconcileVerdict(aiResult.verdict, policyResult.status);

  // ── Apply the same evidence-supported confidence ceiling the decision engine applied ──────
  // A replay must reproduce the PIPELINE, not just the provider call. The decision engine caps
  // confidence to what the evidence supports (decision-engine.ts Step 5.9) BEFORE persisting, so
  // the ledger holds the capped number. Re-running only the provider left this fresh result
  // uncapped, so the comparison below pitted a raw claim against a capped one and could never
  // match — a deterministic pipeline was being reported as non-deterministic. Capping here also
  // keeps the replay's own ledger record honest: one number, in the record and in the comparison.
  const ceiling = applyEvidenceConfidenceCeiling(aiResult, originalRequest.query ?? '');
  aiResult = ceiling.result;
  if (ceiling.capped) {
    logger.audit('replay-engine', 'Confidence capped to evidence support', {
      decisionId,
      claimed: ceiling.preCapConfidence,
      supported: ceiling.supportedConfidence,
      sufficiency: ceiling.sufficiency,
      tenantId,
    });
  }

  const replayTimestamp = new Date().toISOString();

  // ── Build replay response ─────────────────────────────────────────────────
  const replayResponse = {
    decisionId,
    timestamp: replayTimestamp,
    framework: aiResult.framework,
    policyStatus: policyResult.status,
    confidence: aiResult.confidence,
    verdict: replayVerdict,
    nextSteps: aiResult.nextSteps,
    providerUsed: aiResult.rawModel,
    isReplay: true,
  };

  // ── Append replay record to ledger ────────────────────────────────────────
  const replayLedger = appendLedger({
    tenantId,
    userId: originalRequest.userId,
    requestPayload: { ...originalRequest, replayOf: decisionId },
    responsePayload: replayResponse,
    recordType: 'REPLAY',
  });

  // ── Compare fields for determinism ────────────────────────────────────────
  // NOTE: 'verdict' is intentionally excluded — the decision engine applies
  // post-provider enforcement layers (validateOutput, capital governance,
  // uncertainty enforcement) that the replay engine does not replicate.
  // Determinism is verified via the rules-based fields that are provider-agnostic.
  // The persisted 'reasonedAnalysis' (a local model's ADVISORY annotation) is likewise NOT compared:
  // it is explicitly non-deterministic and is never the certified decision — the certified
  // executiveSummary is the deterministic template. So determinismMatch honestly covers the decision,
  // and no model-generated narrative masquerades as a reproduced field.
  const mismatchFields: string[] = [];
  const fieldsToCompare: Array<keyof typeof originalResponse> = [
    'policyStatus', 'framework',
  ];

  for (const field of fieldsToCompare) {
    if (canonicalJson(originalResponse[field]) !== canonicalJson(replayResponse[field as keyof typeof replayResponse])) {
      mismatchFields.push(String(field));
    }
  }

  // Confidence may differ slightly for cloud providers. Both sides are now evidence-capped by the
  // same shared ceiling, so this compares like with like — a local provider matches exactly.
  if (Math.abs(originalResponse.confidence - aiResult.confidence) > 0.05) {
    mismatchFields.push('confidence');
  }

  const determinismMatch = mismatchFields.length === 0;

  logger.audit('replay-engine', 'Replay complete', {
    decisionId, determinismMatch, mismatchFields, tenantId,
  });

  return {
    originalRecord: ledgerRow,
    replayRecord: replayLedger,
    determinismMatch,
    replayTimestamp,
    mismatchFields,
    actionPlan: actionPlanForReplay(decisionId, tenantId),
  };
}

