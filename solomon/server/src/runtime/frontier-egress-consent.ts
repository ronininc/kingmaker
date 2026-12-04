// ── Frontier egress consent gate ─────────────────────────────────────────────────────────────
// The hostile-oracle doctrine's egress rule: reaching an external brain is data leaving the
// machine, so it is consent-gated (the operator approves the external_llm scope via the governed
// propose→confirm loop). This gate is enforced at the frontier adapters' egress point.
//
// DEFAULT-ON (never fails open): enforcement is on unless SOLOMON_FRONTIER_CONSENT_REQUIRED=0 is
// explicitly set. The check is operator-approval only — online-mode + payload sanitization are
// enforced separately by network-policy and the egress firewall.

import {
  sharedConnectorPermissionGrantRuntime,
  type ConnectorPermissionGrantRuntime,
  type PermissionGrantStatus,
} from './connector-permission-grants.js';

export function frontierConsentEnforced(): boolean {
  return (process.env.SOLOMON_FRONTIER_CONSENT_REQUIRED ?? '1').trim() !== '0';
}

export interface FrontierConsentStatus {
  enforced: boolean;
  granted: boolean;
  status: PermissionGrantStatus | 'none';
}

/** Non-throwing status: is external_llm egress to this provider currently approved? */
export function frontierEgressConsentStatus(
  input: { tenantId?: string; connectorId: string },
  runtime: ConnectorPermissionGrantRuntime = sharedConnectorPermissionGrantRuntime,
): FrontierConsentStatus {
  const check = runtime.check({ tenantId: input.tenantId, connectorId: input.connectorId, requestedScope: 'external_llm' });
  return { enforced: frontierConsentEnforced(), granted: check.granted, status: check.status };
}

/**
 * Fail closed unless an approved external_llm consent grant covers reaching this provider. A no-op
 * only when enforcement is explicitly disabled. The connectorId is the PROVIDER TYPE
 * (anthropic / openai / google / claude-code), matching the permission connector registry.
 */
export function assertFrontierEgressConsent(
  input: { tenantId?: string; connectorId: string },
  runtime: ConnectorPermissionGrantRuntime = sharedConnectorPermissionGrantRuntime,
): void {
  if (!frontierConsentEnforced()) return;
  const check = runtime.check({ tenantId: input.tenantId, connectorId: input.connectorId, requestedScope: 'external_llm' });
  if (!check.granted) {
    throw new Error(
      `FRONTIER_CONSENT_REQUIRED: reaching "${input.connectorId}" needs an approved external_llm consent grant ` +
      `(status: ${check.status}). Propose→confirm the egress scope first, or set SOLOMON_FRONTIER_CONSENT_REQUIRED=0 to disable.`,
    );
  }
}
