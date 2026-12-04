// Solomon — Continuity Sentinel Runtime
// Phase 1C.1 detects operational drift and records governed continuity events.

import {
  type ContinuitySentinelEvent,
  type ContinuitySeverity,
  type EvidenceStrength,
  type FailureLevel,
  type FinalReleaseSuggestion,
} from '../../../contracts/merchant-governance.js';

import { merchantAuditStore } from './merchant-audit-store.js';
import { merchantGovernanceEngine } from './merchant-governance-engine.js';

export interface ContinuityMetricDelta {
  id: string;
  label: string;
  value: number;
  unit: 'percent' | 'count' | 'minutes' | 'hours' | 'days' | 'currency' | 'ratio';
  direction: 'UP' | 'DOWN' | 'UNCHANGED';
  negativeWhen: 'UP' | 'DOWN';
  failureLevel: FailureLevel;
  evidenceStrength?: EvidenceStrength;
  note?: string;
}

export interface ContinuitySentinelInput {
  workspaceId: string;
  workspaceName: string;
  metrics: ContinuityMetricDelta[];
  createdAt?: string;
}

export interface ContinuitySentinelResult {
  createdEvents: ContinuitySentinelEvent[];
  highestSeverity: ContinuitySeverity | null;
  corporateNotificationRequired: boolean;
  summaryPlain: string;
}

function severityFromMetric(metric: ContinuityMetricDelta): ContinuitySeverity | null {
  const adverse = metric.direction === metric.negativeWhen;
  if (!adverse) return null;

  const magnitude = Math.abs(metric.value);

  if (metric.unit === 'percent') {
    if (magnitude >= 25) return 'CRITICAL';
    if (magnitude >= 15) return 'HIGH';
    if (magnitude >= 8) return 'MEDIUM';
    return 'LOW';
  }

  if (metric.unit === 'days') {
    if (magnitude >= 7) return 'CRITICAL';
    if (magnitude >= 3) return 'HIGH';
    if (magnitude >= 1) return 'MEDIUM';
    return 'LOW';
  }

  if (metric.unit === 'count') {
    if (magnitude >= 20) return 'CRITICAL';
    if (magnitude >= 10) return 'HIGH';
    if (magnitude >= 3) return 'MEDIUM';
    return 'LOW';
  }

  if (metric.unit === 'currency') {
    if (magnitude >= 1000) return 'CRITICAL';
    if (magnitude >= 500) return 'HIGH';
    if (magnitude >= 100) return 'MEDIUM';
    return 'LOW';
  }

  if (magnitude >= 10) return 'HIGH';
  if (magnitude >= 3) return 'MEDIUM';
  return 'LOW';
}

function rankSeverity(severity: ContinuitySeverity): number {
  if (severity === 'CRITICAL') return 4;
  if (severity === 'HIGH') return 3;
  if (severity === 'MEDIUM') return 2;
  return 1;
}

function correctiveSuggestion(metric: ContinuityMetricDelta, severity: ContinuitySeverity): FinalReleaseSuggestion {
  return {
    id: `continuity_fix_${metric.id}`,
    title: `Correct ${metric.label}`,
    detail: metric.note ?? `Investigate ${metric.label} and assign corrective ownership at ${metric.failureLevel} level.`,
    importance: severity === 'CRITICAL' ? 'CRITICAL' : severity === 'HIGH' ? 'HIGH' : severity === 'MEDIUM' ? 'MEDIUM' : 'LOW',
    feasibility: 'MODERATE',
    riskIfIgnored: severity === 'CRITICAL' ? 'CRITICAL' : severity === 'HIGH' ? 'HIGH' : 'MEDIUM',
    expectedImpact: severity === 'LOW' ? 'LOW' : severity === 'MEDIUM' ? 'MEDIUM' : 'HIGH',
  };
}

function metricToObservedChange(metric: ContinuityMetricDelta): string {
  const direction = metric.direction.toLowerCase();
  return `${metric.label} moved ${direction} by ${Math.abs(metric.value)} ${metric.unit}.`;
}

export function runContinuitySentinel(input: ContinuitySentinelInput): ContinuitySentinelResult {
  const createdEvents: ContinuitySentinelEvent[] = [];

  for (const metric of input.metrics) {
    const severity = severityFromMetric(metric);
    if (!severity) continue;

    const event = merchantGovernanceEngine.createContinuityEvent({
      workspaceId: input.workspaceId,
      workspaceName: input.workspaceName,
      severity,
      failureLevel: metric.failureLevel,
      observedMetricChange: metricToObservedChange(metric),
      observedFacts: [metricToObservedChange(metric)],
      likelyContributors: metric.note ? [metric.note] : [],
      confirmedCause: null,
      evidenceStrength: metric.evidenceStrength ?? 'MODERATE',
      recommendedActions: [correctiveSuggestion(metric, severity)],
      createdAt: input.createdAt,
    });

    merchantAuditStore.addContinuityEvent(event);
    merchantAuditStore.addAuditEvent(merchantGovernanceEngine.createAuditEvent({
      workspaceId: input.workspaceId,
      workspaceName: input.workspaceName,
      action: 'Continuity Sentinel Event Created',
      actor: null,
      status: severity === 'CRITICAL' || severity === 'HIGH' ? 'ESCALATED' : 'LOGGED',
      failureLevel: metric.failureLevel,
      originatingLevel: metric.failureLevel,
      affectedLevel: metric.failureLevel,
      observedFact: metricToObservedChange(metric),
      likelyContribution: metric.note,
      downstreamImpact: 'Continuity monitoring detected operational drift requiring review.',
      recommendedActions: [correctiveSuggestion(metric, severity).detail],
      approvalRequired: severity === 'CRITICAL' || severity === 'HIGH' ? 'CORPORATE' : null,
    }));

    createdEvents.push(event);
  }

  const highestSeverity = createdEvents
    .map((event) => event.severity)
    .sort((a, b) => rankSeverity(b) - rankSeverity(a))[0] ?? null;

  return {
    createdEvents,
    highestSeverity,
    corporateNotificationRequired: createdEvents.some((event) => event.corporateNotificationRequired),
    summaryPlain:
      createdEvents.length > 0
        ? `Continuity Sentinel created ${createdEvents.length} event(s). Highest severity: ${highestSeverity}.`
        : 'Continuity Sentinel found no adverse metric movement requiring a governance event.',
  };
}
