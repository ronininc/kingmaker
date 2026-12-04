// Solomon — Merchant Governance Engine
// Phase 1A.2 single authority layer for merchant access, audit rendering,
// build/release gates, continuity events, and labor-last governance.

import {
  type AuditVisibilityLevel,
  type BuildAuthorizationGate,
  type ContinuitySentinelEvent,
  type ContinuitySeverity,
  type EvidenceStrength,
  type FailureLevel,
  type FinalReleaseGate,
  type FinalReleaseSuggestion,
  type LaborGovernanceReview,
  type MerchantGovernanceAction,
  type MerchantGovernanceActor,
  type MerchantGovernanceAuditEvent,
  type MerchantGovernancePermissionResult,
  type SensitiveFieldMask,
  type SolomonAccessMode,
  canAccessMerchantGovernanceAction,
  createLaborLastReview,
  getAuditVisibilityLevel,
  maskSensitiveFieldForMode,
} from '../../../contracts/merchant-governance.js';

export interface MerchantGovernanceWorkspaceRef {
  workspaceId: string;
  workspaceName: string;
}

export interface CreateAuditEventInput extends MerchantGovernanceWorkspaceRef {
  action: string;
  actor: MerchantGovernanceActor | null;
  status?: MerchantGovernanceAuditEvent['status'];
  failureLevel?: FailureLevel;
  originatingLevel?: FailureLevel;
  affectedLevel?: FailureLevel;
  observedFact: string;
  likelyContribution?: string;
  confirmedCause?: string | null;
  downstreamImpact?: string;
  recommendedActions?: string[];
  approvalRequired?: SolomonAccessMode | null;
  visibility?: AuditVisibilityLevel;
  sensitiveFields?: Record<string, SensitiveFieldMask>;
}

export interface CreateBuildGateInput {
  sessionObjective: string;
  recommendedBuild: string[];
  missingInformation?: string[];
  riskStatus?: BuildAuthorizationGate['riskStatus'];
  visibleDeliverables: string[];
  successMetrics: string[];
  authorizedBy?: MerchantGovernanceActor | null;
  authorizedAt?: string | null;
}

export interface CreateReleaseGateInput {
  releaseTarget: string;
  declaredFinalBy?: MerchantGovernanceActor | null;
  declaredFinalAt?: string | null;
  suggestions?: FinalReleaseSuggestion[];
  releaseAuthorizedBy?: MerchantGovernanceActor | null;
  releaseAuthorizedAt?: string | null;
  releaseBlockedReason?: string | null;
}

export interface CreateContinuityEventInput extends MerchantGovernanceWorkspaceRef {
  severity: ContinuitySeverity;
  failureLevel: FailureLevel;
  observedMetricChange: string;
  observedFacts: string[];
  likelyContributors?: string[];
  confirmedCause?: string | null;
  evidenceStrength: EvidenceStrength;
  recommendedActions?: FinalReleaseSuggestion[];
  createdAt?: string;
}

export interface MaskedAuditEvent extends MerchantGovernanceAuditEvent {
  renderedForMode: SolomonAccessMode;
  renderedVisibility: AuditVisibilityLevel;
}

function nowIso(): string {
  return new Date().toISOString();
}

function createId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function defaultSensitiveFieldsForMode(mode: SolomonAccessMode): Record<string, SensitiveFieldMask> {
  return {
    customerPii: maskSensitiveFieldForMode(mode, 'customerPii'),
    payroll: maskSensitiveFieldForMode(mode, 'payroll'),
    financials: maskSensitiveFieldForMode(mode, 'financials'),
    privateEmployeeNotes: maskSensitiveFieldForMode(mode, 'privateEmployeeNotes'),
    connectorCredential: maskSensitiveFieldForMode(mode, 'connectorCredential'),
    proprietaryInternal: maskSensitiveFieldForMode(mode, 'proprietaryInternal'),
  };
}

function publicAuditSummary(input: CreateAuditEventInput): string {
  const level = input.failureLevel ? ` Failure Level: ${input.failureLevel}.` : '';
  const actor = input.actor ? `${input.actor.displayName} (${input.actor.accessMode})` : 'System';
  return `${input.action} logged by ${actor}. ${input.observedFact}.${level}`;
}

export class MerchantGovernanceEngine {
  canPerformAction(
    mode: SolomonAccessMode,
    action: MerchantGovernanceAction,
  ): MerchantGovernancePermissionResult {
    return canAccessMerchantGovernanceAction(mode, action);
  }

  getAuditVisibility(mode: SolomonAccessMode): AuditVisibilityLevel {
    return getAuditVisibilityLevel(mode);
  }

  createAuditEvent(input: CreateAuditEventInput): MerchantGovernanceAuditEvent {
    const actorMode = input.actor?.accessMode ?? 'SYSTEM';
    const visibility = input.visibility ?? (input.actor ? getAuditVisibilityLevel(input.actor.accessMode) : 'PUBLIC_ACCOUNTABILITY');

    return {
      id: createId('audit'),
      workspaceId: input.workspaceId,
      workspaceName: input.workspaceName,
      action: input.action,
      actor: input.actor,
      actorMode,
      timestamp: nowIso(),
      status: input.status ?? 'LOGGED',
      failureLevel: input.failureLevel,
      originatingLevel: input.originatingLevel,
      affectedLevel: input.affectedLevel,
      observedFact: input.observedFact,
      likelyContribution: input.likelyContribution,
      confirmedCause: input.confirmedCause ?? null,
      downstreamImpact: input.downstreamImpact,
      recommendedActions: input.recommendedActions ?? [],
      approvalRequired: input.approvalRequired ?? null,
      visibility,
      sensitiveFields: input.sensitiveFields ?? defaultSensitiveFieldsForMode('CREW_TEAM'),
      publicSummaryPlain: publicAuditSummary(input),
    };
  }

  maskAuditEventForMode(event: MerchantGovernanceAuditEvent, mode: SolomonAccessMode): MaskedAuditEvent {
    const renderedVisibility = getAuditVisibilityLevel(mode);
    const maskedFields = {
      ...event.sensitiveFields,
      ...defaultSensitiveFieldsForMode(mode),
    };

    return {
      ...event,
      visibility: renderedVisibility,
      sensitiveFields: maskedFields,
      renderedForMode: mode,
      renderedVisibility,
      confirmedCause:
        mode === 'CREW_TEAM' && maskedFields.privateEmployeeNotes !== 'VISIBLE'
          ? event.confirmedCause
          : event.confirmedCause,
    };
  }

  createBuildGate(input: CreateBuildGateInput): BuildAuthorizationGate {
    const authorized = Boolean(input.authorizedBy && input.authorizedAt);

    return {
      state: authorized ? 'AUTHORIZED' : 'READY_FOR_AUTHORIZATION',
      sessionObjective: input.sessionObjective,
      recommendedBuild: input.recommendedBuild,
      missingInformation: input.missingInformation ?? [],
      riskStatus: input.riskStatus ?? 'CONDITIONAL',
      visibleDeliverables: input.visibleDeliverables,
      successMetrics: input.successMetrics,
      authorizedBy: input.authorizedBy ?? null,
      authorizedAt: input.authorizedAt ?? null,
    };
  }

  createReleaseGate(input: CreateReleaseGateInput): FinalReleaseGate {
    const approved = Boolean(input.releaseAuthorizedBy && input.releaseAuthorizedAt);
    const changesRequired = (input.suggestions ?? []).some((suggestion) => suggestion.importance === 'CRITICAL');

    return {
      state: input.releaseBlockedReason
        ? 'RELEASE_BLOCKED'
        : approved
          ? 'APPROVED_FOR_RELEASE'
          : input.declaredFinalBy
            ? changesRequired
              ? 'CHANGES_REQUIRED'
              : 'FINAL_REVIEW_REQUESTED'
            : 'DRAFT',
      releaseTarget: input.releaseTarget,
      declaredFinalBy: input.declaredFinalBy ?? null,
      declaredFinalAt: input.declaredFinalAt ?? null,
      suggestions: input.suggestions ?? [],
      releaseAuthorizedBy: input.releaseAuthorizedBy ?? null,
      releaseAuthorizedAt: input.releaseAuthorizedAt ?? null,
      releaseBlockedReason: input.releaseBlockedReason ?? null,
    };
  }

  createContinuityEvent(input: CreateContinuityEventInput): ContinuitySentinelEvent {
    return {
      id: createId('continuity'),
      workspaceId: input.workspaceId,
      workspaceName: input.workspaceName,
      severity: input.severity,
      failureLevel: input.failureLevel,
      observedMetricChange: input.observedMetricChange,
      observedFacts: input.observedFacts,
      likelyContributors: input.likelyContributors ?? [],
      confirmedCause: input.confirmedCause ?? null,
      evidenceStrength: input.evidenceStrength,
      recommendedActions: input.recommendedActions ?? [],
      corporateNotificationRequired: input.severity === 'HIGH' || input.severity === 'CRITICAL',
      analysisAuthorizationRequired: input.severity === 'HIGH' || input.severity === 'CRITICAL',
      createdAt: input.createdAt ?? nowIso(),
    };
  }

  createLaborReview(input: {
    failureLevel: FailureLevel;
    evidenceStrength: EvidenceStrength;
    severeMisconductException?: boolean;
    repeatedDocumentedFailureAfterSupport?: boolean;
  }): LaborGovernanceReview {
    return createLaborLastReview(input);
  }
}

export const merchantGovernanceEngine = new MerchantGovernanceEngine();
