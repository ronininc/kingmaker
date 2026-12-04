/**
 * Entitlement Engine — Runtime access tier enforcement.
 * Governs feature availability and output depth based on license mode.
 *
 * Mode is read from SOLOMON_LICENSE_MODE env var:
 *   demo        → DEMO_MODE       (5 decisions per tenant per session)
 *   evaluation  → EVALUATION_MODE (20 decisions per tenant per session)
 *   (unset)     → FULL_MODE       (no limits — dev / test default)
 *
 * Usage is tracked in-memory per tenant. Resets on server restart by design.
 * Output depth is reduced in non-FULL modes to create meaningful capability gaps.
 */
import type { DecisionResponse, DivergenceInfo } from '../../../contracts/types.js';
import {
  SESSION_LIMIT_DEMO,
  SESSION_LIMIT_EVALUATION,
  SESSION_LIMIT_FULL,
} from '../config/constants.js';
import { resolveTenantPaymentEntitlement } from './payment-entitlement-runtime.js';

export type LicenseMode = 'DEMO_MODE' | 'EVALUATION_MODE' | 'FULL_MODE';

export interface UsageState {
  used:        number;
  limit:       number;
  remaining:   number;
  isUnlimited: boolean;
}

// Per-mode session limits (decisions per tenant per server run)
const SESSION_LIMITS: Record<LicenseMode, number> = {
  DEMO_MODE:       SESSION_LIMIT_DEMO,
  EVALUATION_MODE: SESSION_LIMIT_EVALUATION,
  FULL_MODE:       SESSION_LIMIT_FULL,
};

// In-memory usage store — volatile by design
const usageMap = new Map<string, number>();

export function getLicenseMode(): LicenseMode {
  const raw = (process.env.SOLOMON_LICENSE_MODE ?? '').toLowerCase().trim();
  // The documented contract (and this file's own header) is SOLOMON_LICENSE_MODE=demo → DEMO_MODE.
  // A stray find-replace had this comparing against 'primary', so `demo` fell through to the
  // FULL_MODE default and silently DISABLED the 5-decision demo cap — the exact opposite of the
  // intended entitlement. Match the canonical string so the mode the operator set is the mode enforced.
  if (raw === 'demo')       return 'DEMO_MODE';
  if (raw === 'evaluation') return 'EVALUATION_MODE';
  return 'FULL_MODE'; // default — safe for dev/test
}

export function getUsageState(tenantId: string): UsageState {
  const mode  = getLicenseMode();
  const limit = SESSION_LIMITS[mode];
  const isUnlimited = !isFinite(limit);
  if (isUnlimited) return { used: 0, limit: -1, remaining: -1, isUnlimited: true };
  const used = usageMap.get(tenantId) ?? 0;
  return { used, limit, remaining: Math.max(0, limit - used), isUnlimited: false };
}

export interface EntitlementCheck {
  allowed:    boolean;
  mode:       LicenseMode;
  usageState: UsageState;
  paymentEntitlementEnforced?: boolean;
  paymentEntitlementState?: string;
  blocker?: string;
}

/**
 * Check entitlement and increment usage counter if allowed.
 * MUST be called exactly once per evaluation request.
 */
export function checkAndConsumeEntitlement(tenantId: string): EntitlementCheck {
  const mode  = getLicenseMode();
  const limit = SESSION_LIMITS[mode];
  const isUnlimited = !isFinite(limit);
  const paymentEntitlementEnforced = process.env.SOLOMON_ENFORCE_PAYMENT_ENTITLEMENTS === '1';
  if (paymentEntitlementEnforced) {
    try {
      const paymentEntitlement = resolveTenantPaymentEntitlement(tenantId);
      if (!paymentEntitlement.entitled) {
        return {
          allowed: false,
          mode,
          usageState: getUsageState(tenantId),
          paymentEntitlementEnforced: true,
          paymentEntitlementState: paymentEntitlement.state,
          blocker: 'PAYMENT_ENTITLEMENT_REQUIRED',
        };
      }
    } catch {
      return {
        allowed: false,
        mode,
        usageState: { used: 0, limit: isUnlimited ? -1 : limit, remaining: isUnlimited ? -1 : limit, isUnlimited },
        paymentEntitlementEnforced: true,
        paymentEntitlementState: 'UNPROVEN',
        blocker: 'PAYMENT_ENTITLEMENT_UNPROVEN',
      };
    }
  }

  if (isUnlimited) {
    return {
      allowed:    true,
      mode,
      usageState: { used: 0, limit: -1, remaining: -1, isUnlimited: true },
      paymentEntitlementEnforced,
      paymentEntitlementState: paymentEntitlementEnforced ? 'ACTIVE' : 'NOT_ENFORCED',
    };
  }

  const used = usageMap.get(tenantId) ?? 0;
  if (used >= limit) {
    return {
      allowed:    false,
      mode,
      usageState: { used, limit, remaining: 0, isUnlimited: false },
      paymentEntitlementEnforced,
      paymentEntitlementState: paymentEntitlementEnforced ? 'ACTIVE' : 'NOT_ENFORCED',
    };
  }

  usageMap.set(tenantId, used + 1);
  const newUsed = used + 1;
  return {
    allowed:    true,
    mode,
    usageState: { used: newUsed, limit, remaining: limit - newUsed, isUnlimited: false },
    paymentEntitlementEnforced,
    paymentEntitlementState: paymentEntitlementEnforced ? 'ACTIVE' : 'NOT_ENFORCED',
  };
}

/** Replay is not available in DEMO_MODE */
export function isReplayAllowed(): boolean {
  return getLicenseMode() !== 'DEMO_MODE';
}

/**
 * Apply output depth reduction based on license mode.
 *
 * FULL_MODE:       unchanged — all data flows through.
 * EVALUATION_MODE: moderate reduction — partial data.
 * DEMO_MODE:       significant reduction — useful but structurally incomplete.
 *
 * Goal: useful enough to demonstrate value, incomplete enough to require upgrade.
 */
export function applyResponseReduction(
  response: DecisionResponse,
  mode: LicenseMode,
): DecisionResponse {
  if (mode === 'FULL_MODE') return response;

  if (mode === 'DEMO_MODE') {
    const limitedDivergence: DivergenceInfo | undefined = response.divergenceInfo
      ? {
          ...response.divergenceInfo,
          confidenceGap: undefined, // never expose gap metrics in demo
          summary:       'Full divergence analysis available in licensed runtime',
        }
      : undefined;

    const limitedEscalation = response.escalation
      ? {
          posture:  response.escalation.posture,
          reason:   stripThresholdValues(response.escalation.reason),
          triggers: response.escalation.triggers,
        }
      : undefined;

    return {
      ...response,
      reasoningTrace:    response.reasoningTrace.slice(0, 2),
      keyRisks:          response.keyRisks.slice(0, 2),
      nextSteps:         response.nextSteps.slice(0, 2),
      changeMindFactors: response.changeMindFactors.slice(0, 1),
      confidenceDrivers: response.confidenceDrivers.slice(0, 2),
      divergenceInfo:    limitedDivergence,
      escalation:        limitedEscalation,
      // Hash chain truncated — full chain verification requires licensed runtime
      auditHash:    response.auditHash.slice(0, 16) + '···',
      previousHash: '[full chain requires licensed runtime]',
    };
  }

  // EVALUATION_MODE — moderate reduction
  const evalDivergence: DivergenceInfo | undefined = response.divergenceInfo
    ? { ...response.divergenceInfo, confidenceGap: undefined }
    : undefined;

  return {
    ...response,
    reasoningTrace:    response.reasoningTrace.slice(0, 5),
    keyRisks:          response.keyRisks.slice(0, 4),
    changeMindFactors: response.changeMindFactors.slice(0, 2),
    divergenceInfo:    evalDivergence,
    escalation: response.escalation
      ? { ...response.escalation, reason: stripThresholdValues(response.escalation.reason) }
      : undefined,
  };
}

/** Remove exact numeric threshold values from reason strings — moat protection */
function stripThresholdValues(reason: string): string {
  return reason.replace(/≥?\s*\d+(\.\d+)?%/g, 'governance threshold');
}
