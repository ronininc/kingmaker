// Solomon — Merchant Dashboard Builder
// Phase 1A.5 composes governance records into role-safe dashboard payloads.

import {
  DASHBOARD_SECTIONS_BY_MODE,
  dashboardPriorityFromContinuitySeverity,
  dashboardToneFromContinuitySeverity,
  emptyFailureLevelSummary,
  type MerchantGovernanceDashboardCard,
  type MerchantGovernanceDashboardPayload,
  type MerchantGovernanceDashboardSection,
  type MerchantGovernanceDashboardSectionId,
  type MerchantGovernanceDashboardSource,
  type MerchantGovernanceDashboardTone,
} from '../../../contracts/merchant-dashboard-governance.js';

import {
  type BuildAuthorizationGate,
  type ContinuitySentinelEvent,
  type FailureLevel,
  type FinalReleaseGate,
  type LaborGovernanceReview,
  type MerchantGovernanceAuditEvent,
  type SolomonAccessMode,
} from '../../../contracts/merchant-governance.js';

export interface BuildMerchantGovernanceDashboardInput {
  source: MerchantGovernanceDashboardSource;
  mode: SolomonAccessMode;
}

function nowIso(): string {
  return new Date().toISOString();
}

function cardId(prefix: string, fallback: string): string {
  return `${prefix}_${fallback}`.replace(/[^a-zA-Z0-9_-]/g, '_');
}

function priorityToneFromFailureLevel(level?: FailureLevel): MerchantGovernanceDashboardTone {
  if (level === 'UNKNOWN') return 'notice';
  if (level === 'MIXED') return 'warning';
  if (!level) return 'neutral';
  return 'notice';
}

function sectionTitle(sectionId: MerchantGovernanceDashboardSectionId): string {
  return sectionId
    .toLowerCase()
    .split('_')
    .map((part) => part[0]?.toUpperCase() + part.slice(1))
    .join(' ');
}

function emptyState(sectionId: MerchantGovernanceDashboardSectionId): string {
  return `No ${sectionTitle(sectionId).toLowerCase()} items are currently visible for this access mode.`;
}

function createSection(
  sectionId: MerchantGovernanceDashboardSectionId,
  mode: SolomonAccessMode,
  cards: MerchantGovernanceDashboardCard[],
): MerchantGovernanceDashboardSection {
  return {
    id: sectionId,
    title: sectionTitle(sectionId),
    descriptionPlain: `${sectionTitle(sectionId)} rendered for ${mode}.`,
    visibleTo: [mode],
    cards,
    emptyStatePlain: emptyState(sectionId),
  };
}

function auditToCard(event: MerchantGovernanceAuditEvent): MerchantGovernanceDashboardCard {
  return {
    id: cardId('audit', event.id),
    title: event.action,
    summaryPlain: event.publicSummaryPlain,
    tone: event.status === 'BLOCKED' ? 'blocked' : priorityToneFromFailureLevel(event.failureLevel),
    priority: event.status === 'BLOCKED' ? 'HIGH' : event.failureLevel === 'UNKNOWN' ? 'LOW' : 'MEDIUM',
    failureLevel: event.failureLevel,
    timestamp: event.timestamp,
    actionRequiredBy: event.approvalRequired ?? null,
    blockedReason: event.status === 'BLOCKED' ? event.observedFact : null,
  };
}

function continuityToCard(event: ContinuitySentinelEvent): MerchantGovernanceDashboardCard {
  return {
    id: cardId('continuity', event.id),
    title: `Continuity ${event.severity}`,
    summaryPlain: event.observedMetricChange,
    tone: dashboardToneFromContinuitySeverity(event.severity),
    priority: dashboardPriorityFromContinuitySeverity(event.severity),
    failureLevel: event.failureLevel,
    timestamp: event.createdAt,
    actionLabel: event.analysisAuthorizationRequired ? 'Authorize analysis' : 'Review',
    actionRequiredBy: event.corporateNotificationRequired ? 'CORPORATE' : 'MANAGEMENT',
  };
}

function buildGateToCard(gate: BuildAuthorizationGate & { id?: string; createdAt?: string }): MerchantGovernanceDashboardCard {
  return {
    id: cardId('build', gate.id ?? gate.sessionObjective),
    title: `Build Gate: ${gate.state}`,
    summaryPlain: gate.sessionObjective,
    tone: gate.state === 'BLOCKED' ? 'blocked' : gate.state === 'AUTHORIZED' ? 'success' : 'notice',
    priority: gate.state === 'BLOCKED' ? 'CRITICAL' : gate.state === 'READY_FOR_AUTHORIZATION' ? 'HIGH' : 'MEDIUM',
    timestamp: gate.createdAt,
    actionLabel: gate.state === 'READY_FOR_AUTHORIZATION' ? 'Authorize build' : 'Review build gate',
    actionRequiredBy: gate.state === 'READY_FOR_AUTHORIZATION' ? 'CORPORATE' : null,
  };
}

function releaseGateToCard(gate: FinalReleaseGate & { id?: string; createdAt?: string }): MerchantGovernanceDashboardCard {
  return {
    id: cardId('release', gate.id ?? gate.releaseTarget),
    title: `Release Gate: ${gate.state}`,
    summaryPlain: gate.releaseTarget,
    tone: gate.state === 'RELEASE_BLOCKED' ? 'blocked' : gate.state === 'APPROVED_FOR_RELEASE' ? 'success' : 'warning',
    priority: gate.state === 'RELEASE_BLOCKED' ? 'CRITICAL' : gate.state === 'CHANGES_REQUIRED' ? 'HIGH' : 'MEDIUM',
    timestamp: gate.createdAt,
    actionLabel: gate.state === 'DRAFT' ? 'Request final review' : 'Review release gate',
    actionRequiredBy: gate.state === 'APPROVED_FOR_RELEASE' ? null : 'CORPORATE',
    blockedReason: gate.releaseBlockedReason ?? null,
  };
}

function laborReviewToCard(review: LaborGovernanceReview & { id?: string; createdAt?: string }): MerchantGovernanceDashboardCard {
  return {
    id: cardId('labor', review.id ?? review.verdict),
    title: `Labor Review: ${review.verdict}`,
    summaryPlain: review.reasonPlain,
    tone: review.verdict === 'TERMINATION_LAST_RESORT_REVIEW_ONLY' ? 'critical' : 'notice',
    priority: review.humanReviewRequired ? 'HIGH' : 'MEDIUM',
    failureLevel: review.failureLevel,
    timestamp: review.createdAt,
    actionLabel: review.humanReviewRequired ? 'Human review required' : 'Apply corrective alternatives',
    actionRequiredBy: review.humanReviewRequired ? 'CORPORATE' : 'MANAGEMENT',
  };
}

function summarizeFailureLevels(source: MerchantGovernanceDashboardSource): Record<FailureLevel, number> {
  const summary = emptyFailureLevelSummary();
  for (const event of source.auditEvents) {
    if (event.failureLevel) summary[event.failureLevel] += 1;
  }
  for (const event of source.continuityEvents) {
    summary[event.failureLevel] += 1;
  }
  for (const review of source.laborReviews) {
    summary[review.failureLevel] += 1;
  }
  return summary;
}

function pendingApprovals(source: MerchantGovernanceDashboardSource): MerchantGovernanceDashboardCard[] {
  const buildCards = source.buildGates
    .filter((gate) => gate.state === 'READY_FOR_AUTHORIZATION')
    .map(buildGateToCard);

  const releaseCards = source.releaseGates
    .filter((gate) => gate.state !== 'APPROVED_FOR_RELEASE' && gate.state !== 'RELEASED')
    .map(releaseGateToCard);

  const auditCards = source.auditEvents
    .filter((event) => Boolean(event.approvalRequired))
    .map(auditToCard);

  return [...buildCards, ...releaseCards, ...auditCards];
}

export function buildMerchantGovernanceDashboard(
  input: BuildMerchantGovernanceDashboardInput,
): MerchantGovernanceDashboardPayload {
  const { source, mode } = input;
  const visibleSections = DASHBOARD_SECTIONS_BY_MODE[mode];
  const continuityCards = source.continuityEvents.map(continuityToCard);
  const auditCards = source.auditEvents.map(auditToCard);
  const buildCards = source.buildGates.map(buildGateToCard);
  const releaseCards = source.releaseGates.map(releaseGateToCard);
  const laborCards = source.laborReviews.map(laborReviewToCard);
  const approvalCards = pendingApprovals(source);

  const cardsBySection: Record<MerchantGovernanceDashboardSectionId, MerchantGovernanceDashboardCard[]> = {
    CONTINUITY_ALERTS: continuityCards,
    REVENUE_RISK: continuityCards.filter((card) => card.priority === 'HIGH' || card.priority === 'CRITICAL'),
    BUILD_QUEUE: buildCards,
    RELEASE_QUEUE: releaseCards,
    FAILURE_LEVEL_TIMELINE: [...auditCards, ...continuityCards, ...laborCards].filter((card) => Boolean(card.failureLevel)),
    LABOR_REVIEWS: laborCards,
    PENDING_APPROVALS: approvalCards,
    TASK_QUEUE: approvalCards,
    APPROVAL_REQUESTS: approvalCards,
    TRAINING_STATUS: [],
    CUSTOMER_FOLLOW_UP_QUEUE: [],
    ASSIGNED_TASKS: [],
    APPROVED_SCRIPTS: [],
    ESCALATION_REQUESTS: approvalCards.filter((card) => Boolean(card.actionRequiredBy)),
    AUDIT_TIMELINE: auditCards,
  };

  const sections = visibleSections.map((sectionId) => createSection(sectionId, mode, cardsBySection[sectionId] ?? []));
  const topAlerts = [...continuityCards, ...approvalCards, ...laborCards]
    .filter((card) => card.priority === 'HIGH' || card.priority === 'CRITICAL')
    .slice(0, 8);
  const criticalCount = [...continuityCards, ...approvalCards, ...laborCards].filter((card) => card.priority === 'CRITICAL').length;

  return {
    workspaceId: source.workspaceId,
    workspaceName: source.workspaceName,
    renderedForMode: mode,
    generatedAt: nowIso(),
    sections,
    topAlerts,
    pendingApprovalCount: approvalCards.length,
    criticalCount,
    failureLevelSummary: summarizeFailureLevels(source),
    accountabilitySummaryPlain: 'Audit visibility is universal. Sensitive details are rendered according to access mode. Failure level remains visible to every mode.',
    nextStepPlain:
      topAlerts.length > 0
        ? 'Review top alerts and resolve pending approvals before new releases.'
        : 'No high-priority governance alerts are currently visible for this mode.',
  };
}
