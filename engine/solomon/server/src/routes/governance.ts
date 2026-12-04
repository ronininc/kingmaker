// Solomon — Governance API Route Module
// Phase 1C.2 route-ready handlers for governance dashboard, audit, resume, and continuity.
// This module is framework-light by design so it can be mounted into Express/Fastify/custom runtimes.

import { buildMerchantGovernanceDashboard } from '../governance/merchant-dashboard-builder.js';
import { merchantAuditStore } from '../governance/merchant-audit-store.js';
import { runContinuitySentinel, type ContinuitySentinelInput } from '../governance/continuity-sentinel.js';
import { buildReturningUserContinuitySnapshot, type ReturningUserContinuitySource } from '../governance/returning-user-continuity-builder.js';

import {
  type BuildAuthorizationGate,
  type ContinuitySentinelEvent,
  type FinalReleaseGate,
  type LaborGovernanceReview,
  type MerchantGovernanceAuditEvent,
  type SolomonAccessMode,
} from '../../../contracts/merchant-governance.js';

export interface GovernanceRouteContext {
  workspaceId: string;
  workspaceName: string;
  userId: string;
  mode: SolomonAccessMode;
}

export interface GovernanceRouteResponse<T> {
  ok: boolean;
  data: T;
  summaryPlain: string;
}

function emptySource(context: GovernanceRouteContext): {
  workspaceId: string;
  workspaceName: string;
  auditEvents: MerchantGovernanceAuditEvent[];
  continuityEvents: ContinuitySentinelEvent[];
  buildGates: Array<BuildAuthorizationGate & { id?: string; createdAt?: string }>;
  releaseGates: Array<FinalReleaseGate & { id?: string; createdAt?: string }>;
  laborReviews: Array<LaborGovernanceReview & { id?: string; createdAt?: string }>;
} {
  return {
    workspaceId: context.workspaceId,
    workspaceName: context.workspaceName,
    auditEvents: merchantAuditStore.listAuditEvents({ workspaceId: context.workspaceId, limit: 100 }),
    continuityEvents: merchantAuditStore.listContinuityEvents({ workspaceId: context.workspaceId, limit: 100 }),
    buildGates: [],
    releaseGates: [],
    laborReviews: [],
  };
}

export function getGovernanceDashboard(context: GovernanceRouteContext): GovernanceRouteResponse<ReturnType<typeof buildMerchantGovernanceDashboard>> {
  const source = emptySource(context);
  const dashboard = buildMerchantGovernanceDashboard({ source, mode: context.mode });
  return {
    ok: true,
    data: dashboard,
    summaryPlain: `Governance dashboard generated for ${context.workspaceName} in ${context.mode} mode.`,
  };
}

export function getGovernanceAudit(context: GovernanceRouteContext): GovernanceRouteResponse<ReturnType<typeof merchantAuditStore.listAuditEventsForMode>> {
  const events = merchantAuditStore.listAuditEventsForMode(context.mode, {
    workspaceId: context.workspaceId,
    limit: 100,
  });
  return {
    ok: true,
    data: events,
    summaryPlain: `Returned ${events.length} audit event(s) for ${context.mode} mode.`,
  };
}

export function getGovernanceTimeline(context: GovernanceRouteContext): GovernanceRouteResponse<ReturnType<typeof merchantAuditStore.listTimeline>> {
  const timeline = merchantAuditStore.listTimeline({ workspaceId: context.workspaceId, limit: 100 });
  return {
    ok: true,
    data: timeline,
    summaryPlain: `Returned ${timeline.length} governance timeline record(s).`,
  };
}

export function getGovernanceResume(context: GovernanceRouteContext): GovernanceRouteResponse<ReturnType<typeof buildReturningUserContinuitySnapshot>> {
  const source = emptySource(context) as ReturningUserContinuitySource;
  source.userId = context.userId;
  const snapshot = buildReturningUserContinuitySnapshot(source);
  return {
    ok: true,
    data: snapshot,
    summaryPlain: snapshot.summaryPlain,
  };
}

export function postGovernanceContinuity(
  context: GovernanceRouteContext,
  input: Omit<ContinuitySentinelInput, 'workspaceId' | 'workspaceName'>,
): GovernanceRouteResponse<ReturnType<typeof runContinuitySentinel>> {
  const result = runContinuitySentinel({
    ...input,
    workspaceId: context.workspaceId,
    workspaceName: context.workspaceName,
  });
  return {
    ok: true,
    data: result,
    summaryPlain: result.summaryPlain,
  };
}

export const governanceRouteManifest = {
  basePath: '/governance',
  routes: [
    'GET /governance/dashboard',
    'GET /governance/audit',
    'GET /governance/timeline',
    'GET /governance/resume',
    'POST /governance/continuity',
  ],
};
