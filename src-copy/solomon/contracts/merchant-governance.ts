// Solomon — Merchant Governance Contracts
// Phase 1A canonical contracts for merchant access, audit visibility,
// release gates, continuity events, CodeGen/fabrication routing, and labor-last governance.

export type SolomonAccessMode = 'CORPORATE' | 'MANAGEMENT' | 'CREW_TEAM';

export type FailureLevel =
  | 'CORPORATE'
  | 'MANAGEMENT'
  | 'CREW_TEAM'
  | 'SYSTEM'
  | 'EXTERNAL'
  | 'MIXED'
  | 'UNKNOWN';

export type AuditVisibilityLevel = 'PUBLIC_ACCOUNTABILITY' | 'OPERATIONAL_DETAIL' | 'CORPORATE_DETAIL';
export type SensitiveFieldMask = 'VISIBLE' | 'MASKED' | 'RESTRICTED' | 'NEVER_DISPLAY';

export type MerchantGovernanceAction =
  | 'VIEW_AUDIT_LOG'
  | 'VIEW_SENSITIVE_AUDIT_DETAIL'
  | 'VIEW_COMPANY_FINANCIALS'
  | 'VIEW_CRM_ANALYTICS'
  | 'ENTER_CRM_CUSTOMER'
  | 'SEND_PREAPPROVED_SMS'
  | 'DRAFT_SMS_CAMPAIGN'
  | 'APPROVE_SMS_CAMPAIGN'
  | 'REQUEST_BUILD'
  | 'APPROVE_BUILD'
  | 'REQUEST_RELEASE'
  | 'APPROVE_RELEASE'
  | 'REQUEST_CODEGEN'
  | 'APPROVE_CODEGEN_EXECUTION'
  | 'REQUEST_FABRICATION'
  | 'APPROVE_FABRICATION_EXECUTION'
  | 'MANAGE_CONNECTORS'
  | 'EXPORT_DATA'
  | 'MANAGE_USERS'
  | 'VIEW_PAYROLL'
  | 'EDIT_SCHEDULE'
  | 'VIEW_TRAINING'
  | 'COMPLETE_TRAINING'
  | 'VIEW_PROPRIETARY_INTERNALS';

export type MerchantGovernanceDecision = 'ALLOW' | 'BLOCK' | 'ESCALATE';

export interface MerchantGovernancePermissionResult {
  decision: MerchantGovernanceDecision;
  mode: SolomonAccessMode;
  action: MerchantGovernanceAction;
  reasonPlain: string;
  escalationMode?: SolomonAccessMode;
}

export interface MerchantGovernanceActor {
  id: string;
  displayName: string;
  accessMode: SolomonAccessMode;
}

export interface MerchantGovernanceAuditEvent {
  id: string;
  workspaceId: string;
  workspaceName: string;
  action: string;
  actor: MerchantGovernanceActor | null;
  actorMode: SolomonAccessMode | 'SYSTEM';
  timestamp: string;
  status: 'LOGGED' | 'APPROVED' | 'BLOCKED' | 'ESCALATED' | 'FAILED' | 'COMPLETED';
  failureLevel?: FailureLevel;
  originatingLevel?: FailureLevel;
  affectedLevel?: FailureLevel;
  observedFact: string;
  likelyContribution?: string;
  confirmedCause?: string | null;
  downstreamImpact?: string;
  recommendedActions: string[];
  approvalRequired?: SolomonAccessMode | null;
  visibility: AuditVisibilityLevel;
  sensitiveFields: Record<string, SensitiveFieldMask>;
  publicSummaryPlain: string;
}

export type BuildGateState = 'NOT_REQUESTED' | 'READY_FOR_AUTHORIZATION' | 'AUTHORIZED' | 'BLOCKED' | 'ON_HOLD';
export type ReleaseGateState = 'DRAFT' | 'FINAL_REVIEW_REQUESTED' | 'CHANGES_REQUIRED' | 'APPROVED_FOR_RELEASE' | 'RELEASE_BLOCKED' | 'RELEASED';

export interface BuildAuthorizationGate {
  state: BuildGateState;
  sessionObjective: string;
  recommendedBuild: string[];
  missingInformation: string[];
  riskStatus: 'ACCEPTABLE' | 'CONDITIONAL' | 'BLOCKED';
  visibleDeliverables: string[];
  successMetrics: string[];
  authorizedBy?: MerchantGovernanceActor | null;
  authorizedAt?: string | null;
}

export type SuggestionImportance = 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
export type SuggestionFeasibility = 'EASY' | 'MODERATE' | 'HARD';
export type SuggestionRiskIfIgnored = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type SuggestionExpectedImpact = 'LOW' | 'MEDIUM' | 'HIGH';

export interface FinalReleaseSuggestion {
  id: string;
  title: string;
  detail: string;
  importance: SuggestionImportance;
  feasibility: SuggestionFeasibility;
  riskIfIgnored: SuggestionRiskIfIgnored;
  expectedImpact: SuggestionExpectedImpact;
}

export interface FinalReleaseGate {
  state: ReleaseGateState;
  releaseTarget: string;
  declaredFinalBy?: MerchantGovernanceActor | null;
  declaredFinalAt?: string | null;
  suggestions: FinalReleaseSuggestion[];
  releaseAuthorizedBy?: MerchantGovernanceActor | null;
  releaseAuthorizedAt?: string | null;
  releaseBlockedReason?: string | null;
}

export type CodeGenGovernanceState =
  | 'PLAN_ONLY'
  | 'DRAFT_BUILD'
  | 'TEST_BUILD'
  | 'FINAL_RELEASE_REVIEW'
  | 'RELEASE_APPROVED';

export type FabricationGovernanceState =
  | 'CONCEPT_ONLY'
  | 'DESIGN_DRAFT'
  | 'SAFETY_REVIEW'
  | 'FABRICATION_READY'
  | 'FABRICATION_APPROVED';

export type ContinuitySeverity = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
export type EvidenceStrength = 'STRONG' | 'MODERATE' | 'WEAK' | 'INSUFFICIENT';

export interface ContinuitySentinelEvent {
  id: string;
  workspaceId: string;
  workspaceName: string;
  severity: ContinuitySeverity;
  failureLevel: FailureLevel;
  observedMetricChange: string;
  observedFacts: string[];
  likelyContributors: string[];
  confirmedCause?: string | null;
  evidenceStrength: EvidenceStrength;
  recommendedActions: FinalReleaseSuggestion[];
  corporateNotificationRequired: boolean;
  analysisAuthorizationRequired: boolean;
  createdAt: string;
}

export type LaborGovernanceVerdict =
  | 'NO_ACTION_MONITOR'
  | 'CLARIFY_EXPECTATIONS'
  | 'SUPPORT_TRAINING_REQUIRED'
  | 'CORRECTIVE_PLAN_REQUIRED'
  | 'REASSIGNMENT_REVIEW'
  | 'REDUCE_EXPOSURE_TEMPORARILY'
  | 'FORMAL_HUMAN_REVIEW_REQUIRED'
  | 'TERMINATION_LAST_RESORT_REVIEW_ONLY';

export interface LaborGovernanceReview {
  verdict: LaborGovernanceVerdict;
  failureLevel: FailureLevel;
  evidenceStrength: EvidenceStrength;
  workerRemovalFirstLineBlocked: true;
  alternativesRequired: string[];
  severeMisconductException: boolean;
  humanReviewRequired: boolean;
  reasonPlain: string;
}

export const ACCESS_MODE_LABELS: Record<SolomonAccessMode, string> = {
  CORPORATE: 'Corporate Mode',
  MANAGEMENT: 'Management Mode',
  CREW_TEAM: 'Crew / Team Mode',
};

const CORPORATE_ACTIONS: ReadonlySet<MerchantGovernanceAction> = new Set([
  'VIEW_AUDIT_LOG',
  'VIEW_SENSITIVE_AUDIT_DETAIL',
  'VIEW_COMPANY_FINANCIALS',
  'VIEW_CRM_ANALYTICS',
  'ENTER_CRM_CUSTOMER',
  'SEND_PREAPPROVED_SMS',
  'DRAFT_SMS_CAMPAIGN',
  'APPROVE_SMS_CAMPAIGN',
  'REQUEST_BUILD',
  'APPROVE_BUILD',
  'REQUEST_RELEASE',
  'APPROVE_RELEASE',
  'REQUEST_CODEGEN',
  'APPROVE_CODEGEN_EXECUTION',
  'REQUEST_FABRICATION',
  'APPROVE_FABRICATION_EXECUTION',
  'MANAGE_CONNECTORS',
  'EXPORT_DATA',
  'MANAGE_USERS',
  'VIEW_PAYROLL',
  'EDIT_SCHEDULE',
  'VIEW_TRAINING',
  'COMPLETE_TRAINING',
]);

const MANAGEMENT_ACTIONS: ReadonlySet<MerchantGovernanceAction> = new Set([
  'VIEW_AUDIT_LOG',
  'VIEW_SENSITIVE_AUDIT_DETAIL',
  'VIEW_CRM_ANALYTICS',
  'ENTER_CRM_CUSTOMER',
  'SEND_PREAPPROVED_SMS',
  'DRAFT_SMS_CAMPAIGN',
  'REQUEST_BUILD',
  'REQUEST_RELEASE',
  'REQUEST_CODEGEN',
  'REQUEST_FABRICATION',
  'EDIT_SCHEDULE',
  'VIEW_TRAINING',
  'COMPLETE_TRAINING',
]);

const CREW_TEAM_ACTIONS: ReadonlySet<MerchantGovernanceAction> = new Set([
  'VIEW_AUDIT_LOG',
  'ENTER_CRM_CUSTOMER',
  'SEND_PREAPPROVED_SMS',
  'VIEW_TRAINING',
  'COMPLETE_TRAINING',
]);

const CORPORATE_ONLY_ACTIONS: ReadonlySet<MerchantGovernanceAction> = new Set([
  'APPROVE_SMS_CAMPAIGN',
  'APPROVE_BUILD',
  'APPROVE_RELEASE',
  'APPROVE_CODEGEN_EXECUTION',
  'APPROVE_FABRICATION_EXECUTION',
  'MANAGE_CONNECTORS',
  'EXPORT_DATA',
  'MANAGE_USERS',
  'VIEW_COMPANY_FINANCIALS',
  'VIEW_PAYROLL',
]);

export function canAccessMerchantGovernanceAction(
  mode: SolomonAccessMode,
  action: MerchantGovernanceAction,
): MerchantGovernancePermissionResult {
  if (action === 'VIEW_PROPRIETARY_INTERNALS') {
    return {
      decision: 'BLOCK',
      mode,
      action,
      reasonPlain: 'Proprietary Solomon internals are sealed for every customer-facing access mode.',
    };
  }

  const allowed =
    mode === 'CORPORATE'
      ? CORPORATE_ACTIONS.has(action)
      : mode === 'MANAGEMENT'
        ? MANAGEMENT_ACTIONS.has(action)
        : CREW_TEAM_ACTIONS.has(action);

  if (allowed) {
    return {
      decision: 'ALLOW',
      mode,
      action,
      reasonPlain: `${ACCESS_MODE_LABELS[mode]} may perform ${action}.`,
    };
  }

  if (CORPORATE_ONLY_ACTIONS.has(action)) {
    return {
      decision: 'ESCALATE',
      mode,
      action,
      escalationMode: 'CORPORATE',
      reasonPlain: `${action} requires Corporate Mode approval.`,
    };
  }

  return {
    decision: 'BLOCK',
    mode,
    action,
    reasonPlain: `${ACCESS_MODE_LABELS[mode]} is not authorized for ${action}.`,
  };
}

export function getAuditVisibilityLevel(mode: SolomonAccessMode): AuditVisibilityLevel {
  if (mode === 'CORPORATE') return 'CORPORATE_DETAIL';
  if (mode === 'MANAGEMENT') return 'OPERATIONAL_DETAIL';
  return 'PUBLIC_ACCOUNTABILITY';
}

export function maskSensitiveFieldForMode(
  mode: SolomonAccessMode,
  field: 'customerPii' | 'payroll' | 'financials' | 'privateEmployeeNotes' | 'connectorCredential' | 'proprietaryInternal',
): SensitiveFieldMask {
  if (field === 'connectorCredential' || field === 'proprietaryInternal') return 'NEVER_DISPLAY';
  if (mode === 'CORPORATE') return 'VISIBLE';
  if (mode === 'MANAGEMENT') {
    return field === 'customerPii' || field === 'privateEmployeeNotes' ? 'MASKED' : 'RESTRICTED';
  }
  return 'MASKED';
}

export function isFailureLevelVisibleToMode(_mode: SolomonAccessMode, _failureLevel: FailureLevel): true {
  return true;
}

export function createLaborLastReview(input: {
  failureLevel: FailureLevel;
  evidenceStrength: EvidenceStrength;
  severeMisconductException?: boolean;
  repeatedDocumentedFailureAfterSupport?: boolean;
}): LaborGovernanceReview {
  const severe = input.severeMisconductException === true;
  const repeated = input.repeatedDocumentedFailureAfterSupport === true;

  if (severe || repeated) {
    return {
      verdict: 'FORMAL_HUMAN_REVIEW_REQUIRED',
      failureLevel: input.failureLevel,
      evidenceStrength: input.evidenceStrength,
      workerRemovalFirstLineBlocked: true,
      alternativesRequired: [
        'Preserve audit evidence.',
        'Escalate to authorized human reviewer.',
        'Check legal/compliance requirements before action.',
      ],
      severeMisconductException: severe,
      humanReviewRequired: true,
      reasonPlain: 'Worker removal may only be reviewed by an authorized human after evidence and lawful process are checked.',
    };
  }

  return {
    verdict: 'SUPPORT_TRAINING_REQUIRED',
    failureLevel: input.failureLevel,
    evidenceStrength: input.evidenceStrength,
    workerRemovalFirstLineBlocked: true,
    alternativesRequired: [
      'Clarify expectations and success metric.',
      'Verify instructions, tools, and training were available.',
      'Check whether Corporate, Management, System, or External failure contributed.',
      'Offer retraining, reassignment, workflow redesign, schedule adjustment, or automation support before labor removal.',
    ],
    severeMisconductException: false,
    humanReviewRequired: false,
    reasonPlain: 'Termination or layoff is blocked as a first-line recommendation. Solomon must present corrective alternatives first.',
  };
}
