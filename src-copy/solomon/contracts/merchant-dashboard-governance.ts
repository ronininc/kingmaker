// Solomon — Merchant Dashboard Governance Contracts
// Phase 1A.4 dashboard-facing models for governance visibility.
// These contracts convert raw governance records into role-safe UI sections.

import {
  type BuildAuthorizationGate,
  type ContinuitySentinelEvent,
  type ContinuitySeverity,
  type FailureLevel,
  type FinalReleaseGate,
  type LaborGovernanceReview,
  type MerchantGovernanceAuditEvent,
  type SolomonAccessMode,
} from './merchant-governance';

export type MerchantGovernanceDashboardSectionId =
  | 'CONTINUITY_ALERTS'
  | 'REVENUE_RISK'
  | 'BUILD_QUEUE'
  | 'RELEASE_QUEUE'
  | 'FAILURE_LEVEL_TIMELINE'
  | 'LABOR_REVIEWS'
  | 'PENDING_APPROVALS'
  | 'TASK_QUEUE'
  | 'APPROVAL_REQUESTS'
  | 'TRAINING_STATUS'
  | 'CUSTOMER_FOLLOW_UP_QUEUE'
  | 'ASSIGNED_TASKS'
  | 'APPROVED_SCRIPTS'
  | 'ESCALATION_REQUESTS'
  | 'AUDIT_TIMELINE';

export type MerchantGovernanceDashboardTone = 'neutral' | 'notice' | 'warning' | 'critical' | 'success' | 'blocked';
export type MerchantGovernanceDashboardPriority = 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';

export interface MerchantGovernanceDashboardCard {
  id: string;
  title: string;
  summaryPlain: string;
  tone: MerchantGovernanceDashboardTone;
  priority: MerchantGovernanceDashboardPriority;
  failureLevel?: FailureLevel;
  timestamp?: string;
  actionLabel?: string;
  actionRequiredBy?: SolomonAccessMode | null;
  blockedReason?: string | null;
}

export interface MerchantGovernanceDashboardSection {
  id: MerchantGovernanceDashboardSectionId;
  title: string;
  descriptionPlain: string;
  visibleTo: SolomonAccessMode[];
  cards: MerchantGovernanceDashboardCard[];
  emptyStatePlain: string;
}

export interface MerchantGovernanceDashboardPayload {
  workspaceId: string;
  workspaceName: string;
  renderedForMode: SolomonAccessMode;
  generatedAt: string;
  sections: MerchantGovernanceDashboardSection[];
  topAlerts: MerchantGovernanceDashboardCard[];
  pendingApprovalCount: number;
  criticalCount: number;
  failureLevelSummary: Record<FailureLevel, number>;
  accountabilitySummaryPlain: string;
  nextStepPlain: string;
}

export interface MerchantGovernanceDashboardSource {
  workspaceId: string;
  workspaceName: string;
  auditEvents: MerchantGovernanceAuditEvent[];
  continuityEvents: ContinuitySentinelEvent[];
  buildGates: Array<BuildAuthorizationGate & { id?: string; createdAt?: string }>;
  releaseGates: Array<FinalReleaseGate & { id?: string; createdAt?: string }>;
  laborReviews: Array<LaborGovernanceReview & { id?: string; createdAt?: string }>;
}

export const DASHBOARD_SECTIONS_BY_MODE: Record<SolomonAccessMode, MerchantGovernanceDashboardSectionId[]> = {
  CORPORATE: [
    'CONTINUITY_ALERTS',
    'REVENUE_RISK',
    'BUILD_QUEUE',
    'RELEASE_QUEUE',
    'FAILURE_LEVEL_TIMELINE',
    'LABOR_REVIEWS',
    'PENDING_APPROVALS',
    'AUDIT_TIMELINE',
  ],
  MANAGEMENT: [
    'TASK_QUEUE',
    'APPROVAL_REQUESTS',
    'CONTINUITY_ALERTS',
    'TRAINING_STATUS',
    'CUSTOMER_FOLLOW_UP_QUEUE',
    'FAILURE_LEVEL_TIMELINE',
    'AUDIT_TIMELINE',
  ],
  CREW_TEAM: [
    'ASSIGNED_TASKS',
    'TRAINING_STATUS',
    'APPROVED_SCRIPTS',
    'FAILURE_LEVEL_TIMELINE',
    'AUDIT_TIMELINE',
    'ESCALATION_REQUESTS',
  ],
};

export function isDashboardSectionVisibleToMode(
  sectionId: MerchantGovernanceDashboardSectionId,
  mode: SolomonAccessMode,
): boolean {
  return DASHBOARD_SECTIONS_BY_MODE[mode].includes(sectionId);
}

export function dashboardToneFromContinuitySeverity(severity: ContinuitySeverity): MerchantGovernanceDashboardTone {
  if (severity === 'CRITICAL') return 'critical';
  if (severity === 'HIGH') return 'warning';
  if (severity === 'MEDIUM') return 'notice';
  return 'neutral';
}

export function dashboardPriorityFromContinuitySeverity(severity: ContinuitySeverity): MerchantGovernanceDashboardPriority {
  if (severity === 'CRITICAL') return 'CRITICAL';
  if (severity === 'HIGH') return 'HIGH';
  if (severity === 'MEDIUM') return 'MEDIUM';
  return 'LOW';
}

export function emptyFailureLevelSummary(): Record<FailureLevel, number> {
  return {
    CORPORATE: 0,
    MANAGEMENT: 0,
    CREW_TEAM: 0,
    SYSTEM: 0,
    EXTERNAL: 0,
    MIXED: 0,
    UNKNOWN: 0,
  };
}
