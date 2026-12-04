import type {
  DecisionRequest,
  DecisionResponse,
  EvaluationIntegrityFlags,
  GetRecordResponse,
  NormalizedInput,
  RequestRoutePath,
} from '../../../contracts/types.js';
import { getGovernanceStorage } from '../storage/db.js';
import { findDecisionLedgerRecord, getLedgerRecord, verifyTenantChain } from '../storage/ledger.js';
import { normalizeInput } from './input-normalizer.js';
import { logger } from '../utils/logging.js';

interface DecisionRecordQuery {
  tenantId: string;
  decisionId?: string;
  traceId?: string;
  eventId?: string;
}

function ensureArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0)
    : [];
}

function calibrationForConfidence(score: number): string {
  if (score >= 0.9) return 'high';
  if (score >= 0.75) return 'moderate';
  if (score >= 0.6) return 'guarded';
  return 'low';
}

function deriveRequestPath(response: DecisionResponse): RequestRoutePath | undefined {
  if (response.requestPath) return response.requestPath;
  if (response.intentType === 'INFORMATIONAL' || response.intentType === 'RETRIEVAL') return 'INFORMATIONAL_REFERENCE';
  if (response.intentType === 'STRATEGY' || response.intentType === 'DIAGNOSTIC') return 'FORECASTING_ANALYSIS';
  return 'GOVERNED_INSTITUTIONAL_DECISION';
}

function buildAppliedConstraints(
  request: DecisionRequest,
  response: DecisionResponse,
  normalizedInput: NormalizedInput,
): string[] {
  const constraints = new Set<string>();
  constraints.add(`FRAMEWORK:${response.framework}`);
  constraints.add(`POLICY_STATUS:${response.policyStatus}`);
  constraints.add(`VERDICT:${response.verdict}`);
  constraints.add(`REQUEST_PATH:${deriveRequestPath(response) ?? 'UNKNOWN'}`);
  constraints.add(`REPLAY_AVAILABLE:${response.replayAvailable ? 'YES' : 'NO'}`);
  if (response.validatorApplied) constraints.add('OUTPUT_VALIDATOR_APPLIED');
  if (response.governanceApplied) constraints.add('GOVERNANCE_APPLIED');
  if (response.executionType) constraints.add(`EXECUTION_TYPE:${response.executionType}`);
  if (response.systemMode) constraints.add(`SYSTEM_MODE:${response.systemMode}`);
  if (response.inquirySourcePath) constraints.add(`INQUIRY_SOURCE_PATH:${response.inquirySourcePath}`);
  if (response.inquiryPipeline?.stages?.length) {
    constraints.add(`INQUIRY_PIPELINE_STAGES:${response.inquiryPipeline.stages.map((stage) => stage.stage).join('>')}`);
  }
  if (response.decisionType) constraints.add(`DECISION_TYPE:${response.decisionType}`);
  for (const field of normalizedInput.missing_fields ?? []) {
    constraints.add(`MISSING_FIELD:${field}`);
  }
  for (const warning of response.warningFlags ?? []) {
    constraints.add(`WARNING:${warning}`);
  }
  if (request.declaredValue !== undefined) {
    constraints.add(`DECLARED_VALUE:${request.declaredValue}`);
  }
  return [...constraints];
}

function defaultIntegrityFlags(response: DecisionResponse): EvaluationIntegrityFlags {
  return {
    failClosed: true,
    governanceApplied: response.governanceApplied ?? false,
    validatorApplied: response.validatorApplied === true,
    auditChainWritten: Boolean(response.auditHash),
    replayAvailable: response.replayAvailable,
    fallbackTriggered: response.fallbackTriggered ?? false,
    safeMode: response.systemMode === 'SAFE_MODE',
    warnings: response.warningFlags ?? [],
  };
}

function requiredMissingFields(record: Partial<GetRecordResponse>): string[] {
  const missing: string[] = [];
  if (typeof record.answer !== 'string' || record.answer.trim().length === 0) missing.push('answer');
  if (typeof record.confidence !== 'number' || Number.isNaN(record.confidence)) missing.push('confidence');
  if (!Array.isArray(record.change_mind_clause)) missing.push('change_mind_clause');
  if (!record.integrity_flags) missing.push('integrity_flags');
  if (!record.trace) missing.push('trace');
  if (!record.audit_record) missing.push('audit_record');
  if (!record.decision_record) missing.push('decision_record');

  if (!record.trace?.trace_id) missing.push('trace.trace_id');
  if (!record.trace?.decision_id) missing.push('trace.decision_id');
  if (!record.trace?.event_id) missing.push('trace.event_id');
  if (!record.audit_record?.event_id) missing.push('audit_record.event_id');
  if (!record.audit_record?.prev_hash) missing.push('audit_record.prev_hash');
  if (!record.audit_record?.new_hash) missing.push('audit_record.new_hash');
  if (!record.audit_record?.merkle_proof) missing.push('audit_record.merkle_proof');
  if (!record.audit_record?.timestamp) missing.push('audit_record.timestamp');
  if (!record.decision_record?.normalized_inputs) missing.push('decision_record.normalized_inputs');
  if (!Array.isArray(record.decision_record?.applied_constraints)) missing.push('decision_record.applied_constraints');
  if (!record.decision_record?.evaluation_path) missing.push('decision_record.evaluation_path');
  if (typeof record.decision_record?.final_answer !== 'string' || record.decision_record.final_answer.trim().length === 0) {
    missing.push('decision_record.final_answer');
  }
  if (!record.decision_record?.confidence) missing.push('decision_record.confidence');
  if (!Array.isArray(record.decision_record?.reasoning_steps) || record.decision_record.reasoning_steps.length === 0) {
    missing.push('decision_record.reasoning_steps');
  }
  if (typeof record.decision_record?.step_count !== 'number' || record.decision_record.step_count <= 0) {
    missing.push('decision_record.step_count');
  }
  return missing;
}

function buildBlockedError(message: string, meta?: Record<string, unknown>): never {
  logger.failClosed('decision-records', 'CONSTRAINT_VIOLATION: GET_RECORD_SUMMARY_FALLBACK', {
    message,
    ...(meta ?? {}),
  });
  throw new Error(`GET_RECORD_BLOCKED: ${message}`);
}

function persistRow(query: DecisionRecordQuery, record: GetRecordResponse): void {
  const storage = getGovernanceStorage();
  storage.write('storeExecutionDecisionRecord', (db) => {
    db.prepare(`
      INSERT OR REPLACE INTO decision_records (id, tenantId, decisionId, traceId, eventId, timestamp, payloadJson)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      record.trace.decision_id,
      query.tenantId,
      record.trace.decision_id,
      record.trace.trace_id,
      record.trace.event_id,
      record.trace.timestamp,
      JSON.stringify(record),
    );
  });
}

function hydrateStoredRecord(query: DecisionRecordQuery): GetRecordResponse | null {
  const storage = getGovernanceStorage();
  return storage.read('getExecutionDecisionRecord', (db) => {
    let row:
      | { payloadJson: string }
      | undefined;

    if (query.decisionId) {
      row = db.prepare('SELECT payloadJson FROM decision_records WHERE tenantId = ? AND decisionId = ?').get(query.tenantId, query.decisionId) as { payloadJson: string } | undefined;
    } else if (query.traceId) {
      row = db.prepare('SELECT payloadJson FROM decision_records WHERE tenantId = ? AND traceId = ?').get(query.tenantId, query.traceId) as { payloadJson: string } | undefined;
    } else if (query.eventId) {
      row = db.prepare('SELECT payloadJson FROM decision_records WHERE tenantId = ? AND eventId = ?').get(query.tenantId, query.eventId) as { payloadJson: string } | undefined;
    } else {
      row = db.prepare('SELECT payloadJson FROM decision_records WHERE tenantId = ? ORDER BY timestamp DESC, decisionId DESC LIMIT 1').get(query.tenantId) as { payloadJson: string } | undefined;
    }

    return row ? JSON.parse(row.payloadJson) as GetRecordResponse : null;
  });
}

export function storeExecutionDecisionRecord(
  request: DecisionRequest,
  response: DecisionResponse,
  traceId: string,
): GetRecordResponse {
  const ledgerRecord = findDecisionLedgerRecord(response.decisionId, request.tenantId);
  if (!ledgerRecord) {
    buildBlockedError('Canonical execution record cannot be written because the ledger event is missing.', {
      decisionId: response.decisionId,
      tenantId: request.tenantId,
    });
  }

  const normalizedInput = response.normalizedInput ?? normalizeInput(request);
  const answer = response.answer ?? response.executiveSummary ?? response.decision ?? response.plainSummary ?? '';
  const integrityFlags = response.integrityFlags ?? defaultIntegrityFlags(response);
  const requestPath = deriveRequestPath(response);
  const record: GetRecordResponse = {
    answer,
    confidence: response.confidence,
    change_mind_clause: ensureArray(response.changeMindFactors),
    integrity_flags: integrityFlags,
    trace: {
      trace_id: response.traceId ?? traceId,
      decision_id: response.decisionId,
      event_id: ledgerRecord.id,
      framework: response.framework,
      request_path: requestPath,
      response_subtype: response.responseSubtype,
      execution_type: response.executionType,
      timestamp: response.timestamp,
      replay_available: response.replayAvailable,
    },
    audit_record: {
      audit_verified: false,
      replay_verified: false,
      verification_mode: 'CHAIN_HASH',
      event_id: ledgerRecord.id,
      prev_hash: ledgerRecord.previousHash,
      new_hash: ledgerRecord.hash,
      merkle_proof: {
        mode: 'CHAIN_HASH',
        root_hash: ledgerRecord.hash,
        link_hashes: [ledgerRecord.previousHash, ledgerRecord.hash],
      },
      timestamp: ledgerRecord.timestamp,
    },
    decision_record: {
      decision_id: response.decisionId,
      trace_id: response.traceId ?? traceId,
      event_id: ledgerRecord.id,
      timestamp: response.timestamp,
      normalized_inputs: normalizedInput,
      applied_constraints: buildAppliedConstraints(request, response, normalizedInput),
      evaluation_path: {
        framework: response.framework,
        request_path: requestPath,
        response_subtype: response.responseSubtype,
        provider_used: response.providerUsed,
        execution_type: response.executionType,
        system_mode: response.systemMode,
        inquiry_source_path: response.inquirySourcePath,
        internet_mode: response.inquiryPipeline?.internetMode,
      },
      final_answer: answer,
      confidence: {
        score: response.confidence,
        calibration: calibrationForConfidence(response.confidence),
        drivers: response.confidenceDrivers ?? [],
      },
      change_mind_clause: ensureArray(response.changeMindFactors),
      integrity_flags: integrityFlags,
      reasoning_steps: response.reasoningTrace ?? [],
      step_count: response.reasoningTrace?.length ?? 0,
      uploaded_context: response.uploadedContext,
    },
  };

  persistRow({ tenantId: request.tenantId }, record);
  return record;
}

export function getExecutionDecisionRecord(query: DecisionRecordQuery): GetRecordResponse {
  const record = hydrateStoredRecord(query);
  if (!record) {
    buildBlockedError('No canonical decision record exists for the requested binding.', {
      tenantId: query.tenantId,
      decisionId: query.decisionId,
      traceId: query.traceId,
      eventId: query.eventId,
    });
  }

  const missing = requiredMissingFields(record);
  if (missing.length > 0) {
    buildBlockedError(`Missing required fields: ${missing.join(', ')}`, { query, missing });
  }

  if (!record.trace.replay_available) {
    buildBlockedError('Deterministic replay is unavailable for this execution record.', {
      decisionId: record.trace.decision_id,
      traceId: record.trace.trace_id,
    });
  }

  const chain = verifyTenantChain(query.tenantId);
  const ledgerRecord = getLedgerRecord(record.audit_record.event_id, query.tenantId);
  const auditVerified = chain.valid
    && ledgerRecord !== null
    && ledgerRecord.hash === record.audit_record.new_hash
    && ledgerRecord.previousHash === record.audit_record.prev_hash;

  record.audit_record.audit_verified = auditVerified;
  if (!auditVerified || !ledgerRecord) {
    buildBlockedError('Audit chain is incomplete or unverifiable for this decision record.', {
      decisionId: record.trace.decision_id,
      brokenAt: chain.brokenAt,
      eventId: record.audit_record.event_id,
    });
  }

  let persistedResponse: Record<string, unknown> = {};
  try {
    persistedResponse = JSON.parse(ledgerRecord.responsePayload) as Record<string, unknown>;
  } catch (error) {
    buildBlockedError('Persisted ledger response is unreadable.', {
      eventId: ledgerRecord.id,
      message: (error as Error).message,
    });
  }

  const responseReasoning = Array.isArray(persistedResponse.reasoningTrace) ? persistedResponse.reasoningTrace : [];
  if (responseReasoning.length === 0) {
    buildBlockedError('Full reasoning steps are unavailable for this decision record.', {
      eventId: ledgerRecord.id,
      decisionId: record.trace.decision_id,
    });
  }

  // Re-derive the answer from the ledger with the SAME precedence the standardized response
  // used (see deriveCanonicalAnswer in evaluation-response.ts): answer, then the plain-language
  // summary, then the executive summary, then the decision. Falsy entries are skipped rather
  // than only null/undefined, because an empty plainSummary is "no plain answer was produced",
  // not "the answer was the empty string".
  const replayedAnswer = String(
    persistedResponse.answer
    || persistedResponse.plainSummary
    || persistedResponse.executiveSummary
    || persistedResponse.decision
    || '',
  ).trim();

  const replayVerified =
    persistedResponse.decisionId === record.trace.decision_id
    && replayedAnswer === record.answer.trim()
    && JSON.stringify(persistedResponse.changeMindFactors ?? []) === JSON.stringify(record.change_mind_clause)
    && responseReasoning.length === record.decision_record.step_count;

  record.audit_record.replay_verified = replayVerified;
  if (!replayVerified) {
    buildBlockedError('Replay verification did not match the stored canonical execution record.', {
      decisionId: record.trace.decision_id,
      eventId: record.audit_record.event_id,
    });
  }

  return record;
}

