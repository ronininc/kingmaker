import type {
  DecisionRequest, PolicyResult, Verdict, ProviderReasoningResult
} from '../../../contracts/types.js';
import type { Tenant, TenantPolicyConfig } from '../storage/tenants.js';
import { logger } from '../utils/logging.js';

/**
 * Policy Engine — enforces governance rules AFTER AI reasoning.
 * If policy fails, verdict MUST become ESCALATED or BLOCKED.
 * System FAILS CLOSED — any ambiguity resolves to stricter outcome.
 */
export function runPolicyCheck(
  request: DecisionRequest,
  aiResult: ProviderReasoningResult,
  tenant: Tenant
): PolicyResult {
  const passed: string[] = [];
  const failed: string[] = [];
  const escalationReasons: string[] = [];
  const blockedReasons: string[] = [];
  const policy = tenant.policyConfig as TenantPolicyConfig;
  const mode = request.governanceMode ?? tenant.governanceMode ?? 'standard';

  // ── Rule 1: Restricted mode — BLOCK ALL ──────────────────────────────────
  if (mode === 'restricted') {
    blockedReasons.push('POLICY_RESTRICTED_MODE: Governance mode is RESTRICTED — all decisions require manual authorization');
    failed.push('RESTRICTED_MODE_BLOCK');
    logger.audit('policy', 'RESTRICTED_MODE_BLOCK applied', { tenantId: request.tenantId });
    return { status: 'BLOCKED', failedRules: failed, passedRules: passed, escalationReasons, blockedReasons };
  }

  // ── Rule 2: Required fields present ─────────────────────────────────────
  if (!request.query || request.query.trim().length === 0) {
    blockedReasons.push('POLICY_REQUIRED_FIELD: query is required and must be substantive');
    failed.push('REQUIRED_FIELD_QUERY');
  } else {
    passed.push('REQUIRED_FIELD_QUERY');
  }

  // ── Rule 3: Declared value thresholds ───────────────────────────────────
  const value = request.declaredValue ?? 0;
  const hardBlockValue = policy.blockAboveValue ?? 10_000_000;
  const escalateValue = policy.maxDeclaredValue ?? 1_000_000;

  if (value > hardBlockValue) {
    blockedReasons.push(`POLICY_VALUE_HARD_BLOCK: Declared value $${value.toLocaleString()} exceeds hard block threshold $${hardBlockValue.toLocaleString()}`);
    failed.push('VALUE_HARD_BLOCK');
  } else {
    passed.push('VALUE_HARD_BLOCK_CHECK');
  }

  if (value > escalateValue && value <= hardBlockValue) {
    escalationReasons.push(`POLICY_VALUE_ESCALATE: Declared value $${value.toLocaleString()} exceeds escalation threshold $${escalateValue.toLocaleString()}`);
    failed.push('VALUE_ESCALATE');
  } else if (value <= escalateValue) {
    passed.push('VALUE_ESCALATION_CHECK');
  }

  // ── Rule 4: Confidence threshold ────────────────────────────────────────
  const minConfidence = policy.requireApprovalThreshold ?? 0.6;
  if (aiResult.confidence < minConfidence) {
    escalationReasons.push(`POLICY_LOW_CONFIDENCE: AI confidence ${aiResult.confidence.toFixed(2)} is below threshold ${minConfidence.toFixed(2)}`);
    failed.push('CONFIDENCE_THRESHOLD');
  } else {
    passed.push('CONFIDENCE_THRESHOLD');
  }

  // ── Rule 5: Strict mode — escalate anything not clearly APPROVED ─────────
  if (mode === 'strict' && aiResult.verdict !== 'APPROVED') {
    escalationReasons.push('POLICY_STRICT_MODE: Strict mode requires human review for non-APPROVED verdicts');
    failed.push('STRICT_MODE_ESCALATE');
  } else if (mode !== 'strict') {
    passed.push('STRICT_MODE_CHECK');
  }

  // ── Rule 6: Domain-specific restrictions ─────────────────────────────────
  const restricted = policy.restrictedDomains ?? [];
  if (restricted.includes(aiResult.framework)) {
    blockedReasons.push(`POLICY_RESTRICTED_DOMAIN: Domain "${aiResult.framework}" is restricted for this tenant`);
    failed.push('RESTRICTED_DOMAIN');
  } else {
    passed.push('RESTRICTED_DOMAIN_CHECK');
  }

  // ── Rule 7: Structured inputs required (if configured) ───────────────────
  if (policy.requireStructuredInputs && (!request.structuredInputs || Object.keys(request.structuredInputs).length === 0)) {
    escalationReasons.push('POLICY_STRUCTURED_INPUTS: This tenant requires structured inputs for all decisions');
    failed.push('REQUIRED_STRUCTURED_INPUTS');
  } else {
    passed.push('STRUCTURED_INPUTS_CHECK');
  }

  // ── Determine final policy status ────────────────────────────────────────
  const hasBlock = blockedReasons.length > 0;
  const hasEscalation = escalationReasons.length > 0;

  let status: 'PASSED' | 'ESCALATED' | 'BLOCKED';
  if (hasBlock) {
    status = 'BLOCKED';
  } else if (hasEscalation) {
    status = 'ESCALATED';
  } else {
    status = 'PASSED';
  }

  logger.audit('policy', `Policy result: ${status}`, {
    tenantId: request.tenantId,
    failedRules: failed,
    passedRules: passed,
  });

  return { status, failedRules: failed, passedRules: passed, escalationReasons, blockedReasons };
}

/**
 * Override verdict based on policy outcome.
 * Policy always wins — AI cannot approve what policy blocks.
 */
export function reconcileVerdict(aiVerdict: Verdict, policyStatus: 'PASSED' | 'ESCALATED' | 'BLOCKED'): Verdict {
  if (policyStatus === 'BLOCKED') return 'BLOCKED';
  if (policyStatus === 'ESCALATED' && (aiVerdict === 'APPROVED' || aiVerdict === 'CONDITIONS')) {
    return 'ESCALATED';
  }
  return aiVerdict;
}
