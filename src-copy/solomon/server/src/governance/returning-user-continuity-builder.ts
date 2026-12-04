// Solomon — Returning User Continuity Builder
// Phase 1B.4 converts governance state into unfinished-obligation resume snapshots.

import {
  type BuildAuthorizationGate,
  type ContinuitySentinelEvent,
  type FinalReleaseGate,
  type LaborGovernanceReview,
  type MerchantGovernanceAuditEvent,
} from '../../../contracts/merchant-governance.js';

import {
  type ResumeItem,
  type ResumePriority,
  type ResumeWorkspaceSummary,
  type ReturningUserContinuitySnapshot,
  createResumeRecommendation,
  sortResumeItems,
} from '../../../contracts/returning-user-continuity.js';

export interface ReturningUserContinuitySource {
  userId: string;
  workspaceId: string;
  workspaceName: string;
  auditEvents: MerchantGovernanceAuditEvent[];
  continuityEvents: ContinuitySentinelEvent[];
  buildGates: Array<BuildAuthorizationGate & { id?: string; createdAt?: string }>;
  releaseGates: Array<FinalReleaseGate & { id?: string; createdAt?: string }>;
  laborReviews: Array<LaborGovernanceReview & { id?: string; createdAt?: string }>;
}

function nowIso(): string {
  return new Date().toISOString();
}

function priorityFromGateState(state: string): ResumePriority {
  if (state.includes('BLOCKED')) return 'CRITICAL';
  if (state.includes('READY') || state.includes('REVIEW') || state.includes('CHANGES')) return 'HIGH';
  return 'MEDIUM';
}

function buildGateItems(source: ReturningUserContinuitySource): ResumeItem[] {
  return source.buildGates
    .filter((gate) => gate.state !== 'AUTHORIZED')
    .map((gate) => ({
      id: `resume_build_${gate.id ?? gate.sessionObjective}`,
      workspaceId: source.workspaceId,
      workspaceName: source.workspaceName,
      title: 'Pending Build Authorization',
      category: 'PENDING_BUILD_AUTHORIZATION',
      priority: priorityFromGateState(gate.state),
      blockingLevel: 'CORPORATE_APPROVAL_REQUIRED',
      createdAt: gate.createdAt ?? nowIso(),
      updatedAt: gate.createdAt ?? nowIso(),
      summaryPlain: gate.sessionObjective,
      recommendedNextAction: 'Review the build gate and authorize, hold, or reject the proposed build.',
      riskIfIgnored: 'The product or workflow remains unbuilt and cannot advance to final review.',
      revenueImpactPlain: null,
      customerFacing: false,
    }));
}

function releaseGateItems(source: ReturningUserContinuitySource): ResumeItem[] {
  return source.releaseGates
    .filter((gate) => gate.state !== 'APPROVED_FOR_RELEASE' && gate.state !== 'RELEASED')
    .map((gate) => ({
      id: `resume_release_${gate.id ?? gate.releaseTarget}`,
      workspaceId: source.workspaceId,
      workspaceName: source.workspaceName,
      title: 'Pending Final Release Decision',
      category: gate.state === 'DRAFT' ? 'PENDING_FINAL_REVIEW' : 'PENDING_RELEASE_APPROVAL',
      priority: priorityFromGateState(gate.state),
      blockingLevel: 'CORPORATE_APPROVAL_REQUIRED',
      createdAt: gate.createdAt ?? nowIso(),
      updatedAt: gate.createdAt ?? nowIso(),
      summaryPlain: gate.releaseTarget,
      recommendedNextAction: 'Complete final release review before starting a new customer-facing output.',
      riskIfIgnored: 'Customer-facing work may stall or release without proper final inspection.',
      revenueImpactPlain: 'Potential revenue delay if this release supports sales, marketing, menu, or customer conversion.',
      customerFacing: true,
    }));
}

function continuityItems(source: ReturningUserContinuitySource): ResumeItem[] {
  return source.continuityEvents.map((event) => ({
    id: `resume_continuity_${event.id}`,
    workspaceId: source.workspaceId,
    workspaceName: source.workspaceName,
    title: `Unresolved Continuity Event: ${event.severity}`,
    category: 'UNRESOLVED_CONTINUITY_EVENT',
    priority: event.severity === 'CRITICAL' ? 'CRITICAL' : event.severity === 'HIGH' ? 'HIGH' : event.severity === 'MEDIUM' ? 'MEDIUM' : 'LOW',
    blockingLevel: event.analysisAuthorizationRequired ? 'CORPORATE_APPROVAL_REQUIRED' : 'USER_INPUT_REQUIRED',
    createdAt: event.createdAt,
    updatedAt: event.createdAt,
    summaryPlain: event.observedMetricChange,
    recommendedNextAction: event.analysisAuthorizationRequired
      ? 'Authorize continuity analysis and assign corrective action.'
      : 'Review the continuity event and confirm whether correction is required.',
    riskIfIgnored: 'Operational drift may continue without correction or accountability.',
    revenueImpactPlain: event.observedMetricChange,
    customerFacing: true,
  }));
}

function laborReviewItems(source: ReturningUserContinuitySource): ResumeItem[] {
  return source.laborReviews.map((review) => ({
    id: `resume_labor_${review.id ?? review.verdict}`,
    workspaceId: source.workspaceId,
    workspaceName: source.workspaceName,
    title: 'Unresolved Labor Review',
    category: 'UNRESOLVED_LABOR_REVIEW',
    priority: review.humanReviewRequired ? 'HIGH' : 'MEDIUM',
    blockingLevel: review.humanReviewRequired ? 'CORPORATE_APPROVAL_REQUIRED' : 'MANAGEMENT_APPROVAL_REQUIRED',
    createdAt: review.createdAt ?? nowIso(),
    updatedAt: review.createdAt ?? nowIso(),
    summaryPlain: review.reasonPlain,
    recommendedNextAction: review.humanReviewRequired
      ? 'Route to authorized human review before any labor-impacting decision.'
      : 'Apply corrective alternatives before considering labor removal.',
    riskIfIgnored: 'Worker-impacting decisions may occur without the required support-first governance path.',
    revenueImpactPlain: null,
    customerFacing: false,
  }));
}

function auditItems(source: ReturningUserContinuitySource): ResumeItem[] {
  return source.auditEvents
    .filter((event) => event.status === 'ESCALATED' || event.status === 'BLOCKED')
    .map((event) => ({
      id: `resume_audit_${event.id}`,
      workspaceId: source.workspaceId,
      workspaceName: source.workspaceName,
      title: event.status === 'ESCALATED' ? 'Escalated Governance Action' : 'Blocked Governance Action',
      category: event.status === 'ESCALATED' ? 'PENDING_FINAL_REVIEW' : 'UNFINISHED_DRAFT',
      priority: event.status === 'BLOCKED' ? 'HIGH' : 'MEDIUM',
      blockingLevel: event.approvalRequired === 'CORPORATE' ? 'CORPORATE_APPROVAL_REQUIRED' : 'USER_INPUT_REQUIRED',
      createdAt: event.timestamp,
      updatedAt: event.timestamp,
      summaryPlain: event.publicSummaryPlain,
      recommendedNextAction: event.recommendedActions[0] ?? 'Review the escalated or blocked governance action.',
      riskIfIgnored: 'The underlying workflow remains stalled or unresolved.',
      revenueImpactPlain: null,
      customerFacing: false,
    }));
}

function summarizeWorkspace(workspaceId: string, workspaceName: string, items: ResumeItem[]): ResumeWorkspaceSummary {
  const workspaceItems = items.filter((item) => item.workspaceId === workspaceId);
  const sorted = sortResumeItems(workspaceItems);
  return {
    workspaceId,
    workspaceName,
    criticalCount: workspaceItems.filter((item) => item.priority === 'CRITICAL').length,
    highCount: workspaceItems.filter((item) => item.priority === 'HIGH').length,
    mediumCount: workspaceItems.filter((item) => item.priority === 'MEDIUM').length,
    lowCount: workspaceItems.filter((item) => item.priority === 'LOW').length,
    customerFacingCount: workspaceItems.filter((item) => item.customerFacing).length,
    blockedCount: workspaceItems.filter((item) => item.blockingLevel !== 'NONE').length,
    topItem: sorted[0] ?? null,
  };
}

export function buildReturningUserContinuitySnapshot(source: ReturningUserContinuitySource): ReturningUserContinuitySnapshot {
  const items = sortResumeItems([
    ...buildGateItems(source),
    ...releaseGateItems(source),
    ...continuityItems(source),
    ...laborReviewItems(source),
    ...auditItems(source),
  ]);

  return {
    userId: source.userId,
    generatedAt: nowIso(),
    totalUnfinishedItems: items.length,
    items,
    workspaces: [summarizeWorkspace(source.workspaceId, source.workspaceName, items)],
    recommendation: createResumeRecommendation(items),
    summaryPlain: items.length > 0
      ? `You have ${items.length} unfinished obligation(s). Solomon ranked the next action by risk, revenue impact, customer visibility, and approval blockage.`
      : 'No unfinished obligations require attention right now.',
  };
}
