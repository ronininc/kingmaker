// Ronin / Solomon — Authority Runtime + Vocal Tonality Adaptation v1
// Determines who may approve what, while allowing voice-first systems to adapt communication style from explicit preference and tonal signals.

import type { UserRole } from './solomon-data-model';

export type AuthorityActionClass =
  | 'VIEW'
  | 'COMMENT'
  | 'REQUEST'
  | 'CREATE_OBJECTIVE'
  | 'APPROVE_GREEN_WORKFLOW'
  | 'APPROVE_YELLOW_WORKFLOW'
  | 'MANAGE_CONNECTOR'
  | 'APPROVE_BUSINESS_ACTION'
  | 'REQUEST_PRODUCT_CHANGE'
  | 'APPROVE_PRODUCT_CHANGE'
  | 'APPROVE_GOVERNANCE_CHANGE'
  | 'APPROVE_RONIN_ACTION';

export type AuthorityDecisionStatus = 'APPROVED' | 'DENIED' | 'REQUIRES_OWNER' | 'REQUIRES_FOUNDER' | 'PARKED_FOR_REVIEW';

export type CommunicationMode = 'PROFESSIONAL' | 'CONCISE' | 'ANALYST' | 'TEACHING' | 'ROGUE' | 'CALM';

export type TonalitySignal = 'NEUTRAL' | 'TIRED' | 'FRUSTRATED' | 'URGENT' | 'CONFUSED' | 'DIRECT_REQUESTED' | 'UNKNOWN';

export interface AuthorityRequestV1 {
  schemaVersion: '1.0';
  requestId: string;
  userId: string;
  organizationId: string;
  userRole: UserRole;
  actionClass: AuthorityActionClass;
  requestedActionPlain: string;
  createdAt: string;
}

export interface AuthorityDecisionV1 {
  schemaVersion: '1.0';
  requestId: string;
  status: AuthorityDecisionStatus;
  mayProceed: boolean;
  reasonPlain: string;
  customerFacingPlain: string;
  kingmakerFacingPlain?: string;
}

export interface VocalInteractionProfileV1 {
  schemaVersion: '1.0';
  profileId: string;
  userId: string;
  currentMode: CommunicationMode;
  defaultMode: CommunicationMode;
  lastTonalitySignal: TonalitySignal;
  explicitUserPreferencePlain?: string;
  updatedAt: string;
  notesPlain: string;
}

const ROLE_ACTIONS: Record<UserRole, AuthorityActionClass[]> = {
  EMPLOYEE: ['VIEW', 'COMMENT', 'REQUEST'],
  MANAGER: ['VIEW', 'COMMENT', 'REQUEST', 'CREATE_OBJECTIVE', 'APPROVE_GREEN_WORKFLOW'],
  ADMIN: ['VIEW', 'COMMENT', 'REQUEST', 'CREATE_OBJECTIVE', 'APPROVE_GREEN_WORKFLOW', 'APPROVE_YELLOW_WORKFLOW', 'MANAGE_CONNECTOR'],
  OWNER: [
    'VIEW',
    'COMMENT',
    'REQUEST',
    'CREATE_OBJECTIVE',
    'APPROVE_GREEN_WORKFLOW',
    'APPROVE_YELLOW_WORKFLOW',
    'MANAGE_CONNECTOR',
    'APPROVE_BUSINESS_ACTION',
    'REQUEST_PRODUCT_CHANGE',
  ],
  RONIN_OPERATOR: [
    'VIEW',
    'COMMENT',
    'REQUEST',
    'CREATE_OBJECTIVE',
    'APPROVE_GREEN_WORKFLOW',
    'APPROVE_YELLOW_WORKFLOW',
    'MANAGE_CONNECTOR',
    'APPROVE_BUSINESS_ACTION',
    'REQUEST_PRODUCT_CHANGE',
  ],
  FOUNDER: [
    'VIEW',
    'COMMENT',
    'REQUEST',
    'CREATE_OBJECTIVE',
    'APPROVE_GREEN_WORKFLOW',
    'APPROVE_YELLOW_WORKFLOW',
    'MANAGE_CONNECTOR',
    'APPROVE_BUSINESS_ACTION',
    'REQUEST_PRODUCT_CHANGE',
    'APPROVE_PRODUCT_CHANGE',
    'APPROVE_GOVERNANCE_CHANGE',
    'APPROVE_RONIN_ACTION',
  ],
};

export function decideAuthority(request: AuthorityRequestV1): AuthorityDecisionV1 {
  const allowed = ROLE_ACTIONS[request.userRole] ?? [];

  if (allowed.includes(request.actionClass)) {
    return {
      schemaVersion: '1.0',
      requestId: request.requestId,
      status: 'APPROVED',
      mayProceed: true,
      reasonPlain: 'Authority satisfied for requested action.',
      customerFacingPlain: 'This action is authorized and may proceed after governance checks.',
    };
  }

  if (request.actionClass === 'APPROVE_PRODUCT_CHANGE' || request.actionClass === 'APPROVE_GOVERNANCE_CHANGE') {
    return {
      schemaVersion: '1.0',
      requestId: request.requestId,
      status: 'REQUIRES_FOUNDER',
      mayProceed: false,
      reasonPlain: 'Founder authority required for product or governance changes.',
      customerFacingPlain: 'The requested alteration requires founder review. The founder will review the alteration request shortly. Thank you for your patience.',
      kingmakerFacingPlain: 'Attempt to alter Solomon without approval detected, parked and awaiting review sir.',
    };
  }

  if (request.actionClass === 'APPROVE_BUSINESS_ACTION' || request.actionClass === 'APPROVE_YELLOW_WORKFLOW' || request.actionClass === 'MANAGE_CONNECTOR') {
    return {
      schemaVersion: '1.0',
      requestId: request.requestId,
      status: 'REQUIRES_OWNER',
      mayProceed: false,
      reasonPlain: 'Owner authority required for this business action.',
      customerFacingPlain: 'This request requires owner approval before Solomon can proceed.',
    };
  }

  return {
    schemaVersion: '1.0',
    requestId: request.requestId,
    status: 'DENIED',
    mayProceed: false,
    reasonPlain: 'Authority not satisfied for requested action.',
    customerFacingPlain: 'This request cannot proceed with the current authority level.',
  };
}

export function adaptCommunicationMode(input: {
  profile: VocalInteractionProfileV1;
  explicitPreferencePlain?: string;
  tonalitySignal?: TonalitySignal;
  updatedAt: string;
}): VocalInteractionProfileV1 {
  const preference = input.explicitPreferencePlain?.toLowerCase() ?? '';
  const signal = input.tonalitySignal ?? input.profile.lastTonalitySignal;

  let nextMode = input.profile.currentMode;

  if (preference.includes('get to the point') || preference.includes('just the answer') || preference.includes('not in the mood')) {
    nextMode = 'CONCISE';
  } else if (preference.includes('professional') || preference.includes('do your job')) {
    nextMode = 'PROFESSIONAL';
  } else if (preference.includes('teach') || preference.includes('explain')) {
    nextMode = 'TEACHING';
  } else if (preference.includes('numbers') || preference.includes('data')) {
    nextMode = 'ANALYST';
  } else if (signal === 'TIRED' || signal === 'DIRECT_REQUESTED') {
    nextMode = 'CONCISE';
  } else if (signal === 'FRUSTRATED' || signal === 'URGENT') {
    nextMode = 'CALM';
  } else if (signal === 'CONFUSED') {
    nextMode = 'TEACHING';
  }

  return {
    ...input.profile,
    currentMode: nextMode,
    lastTonalitySignal: signal,
    explicitUserPreferencePlain: input.explicitPreferencePlain ?? input.profile.explicitUserPreferencePlain,
    updatedAt: input.updatedAt,
    notesPlain: 'Communication mode adapts to explicit user preference and vocal tonality signals. Tonality is not treated as diagnosis or proof of mental state.',
  };
}
