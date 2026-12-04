// Ronin / Solomon — Live Context + Alteration Governance Contract v1
// Internet is used for current-state acquisition, not as a private knowledge hoard.
// Local/internal state challenges live context through goals, governance, evidence, and authority.

export type LiveContextSearchScope =
  | 'WEB_CURRENT_STATE'
  | 'OFFICIAL_DOCS'
  | 'MARKET_CONTEXT'
  | 'TECHNICAL_REFERENCE'
  | 'LEGAL_REGULATORY_CONTEXT'
  | 'INDUSTRY_BENCHMARKS'
  | 'PUBLIC_MEDIA'
  | 'NONE';

export type LiveContextRetention = 'DO_NOT_STORE_RAW' | 'STORE_CITATION_ONLY' | 'STORE_SUMMARY' | 'STORE_EVIDENCE_ITEM';

export type AlterationRequestClass =
  | 'REGULAR_FIX'
  | 'BUG_REPAIR'
  | 'SAFE_ENHANCEMENT'
  | 'PRIVATE_DATA_EXPOSURE'
  | 'INTERNAL_SYSTEM_EXPOSURE'
  | 'GOVERNANCE_CHANGE'
  | 'SECURITY_SENSITIVE'
  | 'UNKNOWN';

export type AlterationDecision = 'AUTO_APPROVE_BUILD' | 'PROMPT_FOUNDER' | 'ESCALATE_FOUNDER' | 'BLOCK' | 'REQUEST_MORE_CONTEXT';

export interface LiveContextAcquisitionPlanV1 {
  schemaVersion: '1.0';
  planId: string;
  requestPlain: string;
  inferredNeedPlain: string;
  searchScopes: LiveContextSearchScope[];
  retention: LiveContextRetention;
  toolsNeededPlain: string[];
  mustPromptUserForTools: boolean;
  reasonPlain: string;
  createdAt: string;
}

export interface LiveContextEvidenceItemV1 {
  schemaVersion: '1.0';
  evidenceId: string;
  planId: string;
  sourceTitlePlain: string;
  sourceUrlPlain?: string;
  capturedSummaryPlain: string;
  retainedAs: LiveContextRetention;
  freshnessPlain: string;
  relevancePlain: string;
  createdAt: string;
}

export interface InternalContextChallengeV1 {
  schemaVersion: '1.0';
  challengeId: string;
  liveEvidenceId: string;
  internalGoalPlain: string;
  internalConstraintPlain: string;
  challengePlain: string;
  resultPlain: string;
  createdAt: string;
}

export interface AlterationGovernanceRequestV1 {
  schemaVersion: '1.0';
  alterationId: string;
  requesterUserId: string;
  organizationId: string;
  requestPlain: string;
  requestClass: AlterationRequestClass;
  affectsPersonalData: boolean;
  exposesInternalSystem: boolean;
  changesGovernance: boolean;
  securitySensitive: boolean;
  createdAt: string;
}

export interface AlterationGovernanceDecisionV1 {
  schemaVersion: '1.0';
  alterationId: string;
  decision: AlterationDecision;
  customerFacingPlain: string;
  kingmakerFacingPlain: string;
  reasonPlain: string;
}

export function decideAlterationGovernance(request: AlterationGovernanceRequestV1): AlterationGovernanceDecisionV1 {
  const dangerous = request.affectsPersonalData || request.exposesInternalSystem || request.changesGovernance || request.securitySensitive;

  if (request.requestClass === 'REGULAR_FIX' || request.requestClass === 'BUG_REPAIR') {
    if (!dangerous) {
      return {
        schemaVersion: '1.0',
        alterationId: request.alterationId,
        decision: 'AUTO_APPROVE_BUILD',
        customerFacingPlain: 'A repair workflow has been approved and queued.',
        kingmakerFacingPlain: 'Regular fix detected. Auto-approved for governed build queue.',
        reasonPlain: 'Regular fix does not expose personal data, internal systems, governance, or security-sensitive surfaces.',
      };
    }
  }

  if (request.requestClass === 'SAFE_ENHANCEMENT' && !dangerous) {
    return {
      schemaVersion: '1.0',
      alterationId: request.alterationId,
      decision: 'PROMPT_FOUNDER',
      customerFacingPlain: 'Your enhancement request has been submitted for founder review.',
      kingmakerFacingPlain: 'Safe enhancement detected. Founder decision recommended before build.',
      reasonPlain: 'Enhancement appears safe but changes product capability and should be reviewed by founder.',
    };
  }

  if (dangerous) {
    return {
      schemaVersion: '1.0',
      alterationId: request.alterationId,
      decision: 'ESCALATE_FOUNDER',
      customerFacingPlain: 'The requested alteration requires founder review. The founder will review the alteration request shortly. Thank you for your patience.',
      kingmakerFacingPlain: 'Attempt to alter Solomon without approval detected, parked and awaiting review sir.',
      reasonPlain: 'Request touches personal data, internal system exposure, governance, or security-sensitive capability.',
    };
  }

  return {
    schemaVersion: '1.0',
    alterationId: request.alterationId,
    decision: 'REQUEST_MORE_CONTEXT',
    customerFacingPlain: 'I need a little more information before this request can be routed correctly.',
    kingmakerFacingPlain: 'Alteration request unclear. More context required before classification.',
    reasonPlain: 'Request class unknown and no safe auto-approval path exists.',
  };
}

export function liveContextShouldStoreRaw(plan: LiveContextAcquisitionPlanV1): boolean {
  return false;
}
