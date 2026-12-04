// Ronin / Solomon — Data Model Contract v1
// Canonical entities for the customer-facing Solomon product and the internal Kingmaker product surface.

export type SolomonSurface = 'SOLOMON_CUSTOMER' | 'KINGMAKER_INTERNAL';

export type UserRole = 'OWNER' | 'ADMIN' | 'MANAGER' | 'EMPLOYEE' | 'FOUNDER' | 'RONIN_OPERATOR';

export type RecordStatus = 'ACTIVE' | 'PAUSED' | 'COMPLETED' | 'ARCHIVED' | 'BLOCKED';

export type ObjectiveCategory =
  | 'REVENUE'
  | 'OPERATIONS'
  | 'MARKETING'
  | 'SALES'
  | 'CUSTOMER_SUCCESS'
  | 'PRODUCT'
  | 'DEVELOPMENT'
  | 'INTERNAL_RONIN'
  | 'CUSTOM';

export interface SolomonUserV1 {
  schemaVersion: '1.0';
  userId: string;
  organizationId: string;
  displayName: string;
  email?: string;
  role: UserRole;
  preferredAddress?: string;
  defaultSurface: SolomonSurface;
  createdAt: string;
  updatedAt: string;
}

export interface SolomonOrganizationV1 {
  schemaVersion: '1.0';
  organizationId: string;
  displayName: string;
  industry?: string;
  ownerUserId: string;
  surface: SolomonSurface;
  status: RecordStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SolomonObjectiveV1 {
  schemaVersion: '1.0';
  objectiveId: string;
  organizationId: string;
  createdByUserId: string;
  title: string;
  category: ObjectiveCategory;
  currentStatePlain: string;
  targetStatePlain: string;
  successConditionsPlain: string[];
  completionConditionsPlain: string[];
  expansionOptionsPlain: string[];
  progressPercent: number;
  confidence: number;
  riskPlain: string;
  status: RecordStatus;
  createdAt: string;
  updatedAt: string;
}

export interface SolomonRecommendationV1 {
  schemaVersion: '1.0';
  recommendationId: string;
  objectiveId: string;
  organizationId: string;
  title: string;
  reasoningPlain: string;
  evidencePackageId?: string;
  expectedImpactPlain: string;
  costClass: 'FREE' | 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  riskClass: 'GREEN' | 'YELLOW' | 'RED' | 'BLACK';
  confidence: number;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'RUNNING' | 'MEASURED' | 'ARCHIVED';
  createdAt: string;
  updatedAt: string;
}

export interface SolomonWorkflowV1 {
  schemaVersion: '1.0';
  workflowId: string;
  organizationId: string;
  objectiveId?: string;
  recommendationId?: string;
  title: string;
  triggerPlain: string;
  actionsPlain: string[];
  approvalClass: 'GREEN' | 'YELLOW' | 'RED';
  status: 'DRAFT' | 'REVIEW' | 'APPROVED' | 'RUNNING' | 'COMPLETED' | 'MEASURED' | 'ARCHIVED' | 'BLOCKED';
  expectedOutcomePlain: string;
  createdAt: string;
  updatedAt: string;
}

export interface SolomonOutcomeV1 {
  schemaVersion: '1.0';
  outcomeId: string;
  organizationId: string;
  objectiveId: string;
  recommendationId?: string;
  workflowId?: string;
  expectedResultPlain: string;
  actualResultPlain: string;
  successScore: number;
  outcomeVariancePlain: string;
  confidenceDeltaPlain: string;
  replicationScore: 'LOW' | 'MEDIUM' | 'HIGH' | 'UNKNOWN';
  recordedAt: string;
}

export interface SolomonConnectorRecordV1 {
  schemaVersion: '1.0';
  connectorId: string;
  organizationId: string;
  displayName: string;
  connectorClass: 'COMMUNICATION' | 'SCHEDULING' | 'REVENUE' | 'DEVELOPMENT' | 'BUSINESS' | 'CUSTOM';
  canRead: boolean;
  canRecommend: boolean;
  canExecute: boolean;
  status: 'CONNECTED' | 'DEGRADED' | 'DISCONNECTED' | 'AWAITING_PERMISSION';
  createdAt: string;
  updatedAt: string;
}

export interface FounderReviewRecordV1 {
  schemaVersion: '1.0';
  reviewId: string;
  organizationId: string;
  requestedByUserId: string;
  requestPlain: string;
  customerFacingStatusPlain: string;
  kingmakerInternalStatusPlain: string;
  recommendedDecisionPlain?: string;
  status: 'PARKED' | 'QUEUED' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED' | 'APPEALED' | 'CLOSED';
  createdAt: string;
  updatedAt: string;
}

export function boundedPercent(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function objectiveIsComplete(objective: SolomonObjectiveV1): boolean {
  return objective.status === 'COMPLETED' || boundedPercent(objective.progressPercent) >= 100;
}

export function recommendationMayRun(recommendation: SolomonRecommendationV1): boolean {
  return recommendation.status === 'APPROVED' && recommendation.riskClass !== 'BLACK';
}
