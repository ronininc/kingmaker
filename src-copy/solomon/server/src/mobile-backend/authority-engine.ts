import type { ConnectorActionSpec } from './connector-registry.js';
import type { AuthorityLevel } from './execution-graph.js';

export type AuthorityDecision = 'ALLOW' | 'REQUIRE_APPROVAL' | 'BLOCK' | 'OVERRIDE_ALLOWED_WITH_AUDIT';
export type AuthorityReasonCode =
  | 'WITHIN_GRANTED_SCOPE'
  | 'APPROVAL_REQUIRED_BY_CONNECTOR'
  | 'EXTERNAL_ACTION'
  | 'SPEND_AUTHORITY_REQUIRED'
  | 'AUTONOMOUS_BUDGET_NOT_GRANTED'
  | 'CONNECTOR_UNAVAILABLE'
  | 'MANUAL_ONLY'
  | 'INSUFFICIENT_AUTHORITY'
  | 'OVERRIDE_PATH_AVAILABLE';

export interface AuthorityGrant {
  tenantId: string;
  userId: string;
  level: AuthorityLevel;
  scope: string;
  expiresAt?: string;
  maxSpendCents?: number;
}

export interface AuthorityEvaluation {
  decision: AuthorityDecision;
  reasonCode: AuthorityReasonCode;
  requiredLevel: AuthorityLevel;
  grantedLevel: AuthorityLevel;
  approvalRequired: boolean;
  overrideAllowed: boolean;
  auditRequired: boolean;
  externalActionAllowed: boolean;
  spendAllowed: boolean;
  reason: string;
}

const rank: Record<AuthorityLevel, number> = {
  OBSERVE: 0,
  DRAFT: 1,
  BUILD: 2,
  DEPLOY: 3,
  SPEND: 4,
  AUTONOMOUS_BUDGET: 5,
};

function highestLevel(grants: AuthorityGrant[]): AuthorityLevel {
  if (!grants.length) return 'OBSERVE';
  return grants.reduce<AuthorityLevel>((best, grant) => (rank[grant.level] > rank[best] ? grant.level : best), 'OBSERVE');
}

function hasSpendGrant(grants: AuthorityGrant[], requiredLevel: AuthorityLevel): boolean {
  if (requiredLevel !== 'SPEND' && requiredLevel !== 'AUTONOMOUS_BUDGET') return true;
  return grants.some((grant) => grant.level === 'SPEND' || grant.level === 'AUTONOMOUS_BUDGET');
}

export function evaluateAuthority(params: {
  action: ConnectorActionSpec;
  tenantId: string;
  userId: string;
  grants?: AuthorityGrant[];
  approved?: boolean;
}): AuthorityEvaluation {
  const now = Date.now();
  const grants = (params.grants ?? []).filter((grant) => {
    if (grant.tenantId !== params.tenantId || grant.userId !== params.userId) return false;
    if (!grant.expiresAt) return true;
    const expiresAt = Date.parse(grant.expiresAt);
    return Number.isFinite(expiresAt) && expiresAt > now;
  });
  const grantedLevel = highestLevel(grants);
  const requiredLevel = params.action.authorityRequired;
  const approved = Boolean(params.approved);
  const hasLevel = rank[grantedLevel] >= rank[requiredLevel];
  const spendClass = requiredLevel === 'SPEND' || requiredLevel === 'AUTONOMOUS_BUDGET';
  const spendGrantPresent = hasSpendGrant(grants, requiredLevel);
  // Fail-CLOSED autonomous-spend gate: a spend grant alone NEVER confers autonomous budget authority.
  // Per the locked autonomy doctrine, every SPEND / AUTONOMOUS_BUDGET evaluation REQUIRES explicit
  // approval (voice-manual) until the hard-coded accuracy gate opens; the building agent never enables
  // autonomous money. spendAllowed may be true for a spend-class action only once it is explicitly approved.
  const spendAllowed = spendClass ? spendGrantPresent && approved : spendGrantPresent;

  if (params.action.capability.availability === 'CONFIG_REQUIRED' || params.action.status === 'BLOCKED') {
    return {
      decision: 'BLOCK',
      reasonCode: 'CONNECTOR_UNAVAILABLE',
      requiredLevel,
      grantedLevel,
      approvalRequired: true,
      overrideAllowed: false,
      auditRequired: true,
      externalActionAllowed: false,
      spendAllowed: false,
      reason: params.action.truthfulState,
    };
  }

  if (params.action.capability.availability === 'MANUAL_ONLY') {
    return {
      decision: 'REQUIRE_APPROVAL',
      reasonCode: 'MANUAL_ONLY',
      requiredLevel,
      grantedLevel,
      approvalRequired: true,
      overrideAllowed: true,
      auditRequired: true,
      externalActionAllowed: false,
      spendAllowed,
      reason: 'This connector is manual-only. Solomon may prepare instructions but cannot truthfully execute it directly.',
    };
  }

  if (!spendGrantPresent) {
    return {
      decision: 'REQUIRE_APPROVAL',
      reasonCode: requiredLevel === 'AUTONOMOUS_BUDGET' ? 'AUTONOMOUS_BUDGET_NOT_GRANTED' : 'SPEND_AUTHORITY_REQUIRED',
      requiredLevel,
      grantedLevel,
      approvalRequired: true,
      overrideAllowed: true,
      auditRequired: true,
      externalActionAllowed: false,
      spendAllowed: false,
      reason: 'This action requires spend authority. No active spend grant exists.',
    };
  }

  if (spendClass && !approved) {
    return {
      decision: 'REQUIRE_APPROVAL',
      reasonCode: requiredLevel === 'AUTONOMOUS_BUDGET' ? 'AUTONOMOUS_BUDGET_NOT_GRANTED' : 'SPEND_AUTHORITY_REQUIRED',
      requiredLevel,
      grantedLevel,
      approvalRequired: true,
      overrideAllowed: true,
      auditRequired: true,
      externalActionAllowed: false,
      spendAllowed: false,
      reason:
        'Spend and autonomous-budget actions require explicit per-action approval. A spend grant alone never authorizes autonomous money until the hard-coded accuracy gate opens.',
    };
  }

  if (!hasLevel) {
    return {
      decision: 'REQUIRE_APPROVAL',
      reasonCode: 'INSUFFICIENT_AUTHORITY',
      requiredLevel,
      grantedLevel,
      approvalRequired: true,
      overrideAllowed: true,
      auditRequired: true,
      externalActionAllowed: false,
      spendAllowed,
      reason: `Required authority is ${requiredLevel}; current authority is ${grantedLevel}.`,
    };
  }

  if ((params.action.approvalRequired || params.action.externalAction) && !approved) {
    return {
      decision: 'REQUIRE_APPROVAL',
      reasonCode: params.action.externalAction ? 'EXTERNAL_ACTION' : 'APPROVAL_REQUIRED_BY_CONNECTOR',
      requiredLevel,
      grantedLevel,
      approvalRequired: true,
      overrideAllowed: true,
      auditRequired: true,
      externalActionAllowed: false,
      spendAllowed,
      reason: 'External or approval-gated connector action requires explicit approval before dispatch.',
    };
  }

  return {
    decision: 'ALLOW',
    reasonCode: 'WITHIN_GRANTED_SCOPE',
    requiredLevel,
    grantedLevel,
    approvalRequired: false,
    overrideAllowed: false,
    auditRequired: true,
    externalActionAllowed: params.action.externalAction,
    spendAllowed,
    reason: 'Action is within granted authority and connector availability limits.',
  };
}

export function defaultOwnerAuthority(tenantId: string, userId: string): AuthorityGrant[] {
  return [
    { tenantId, userId, level: 'BUILD', scope: 'Prepare objective packages and internal workflow graphs.' },
    { tenantId, userId, level: 'DEPLOY', scope: 'Deploy only after explicit per-action approval.' },
  ];
}
