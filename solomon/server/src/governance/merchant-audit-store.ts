// Solomon — Merchant Audit Store
// Phase 1A.3 in-memory governance persistence layer.
// This store intentionally preserves governance objects without exposing
// proprietary execution internals.

import {
  type BuildAuthorizationGate,
  type ContinuitySentinelEvent,
  type EvidenceStrength,
  type FailureLevel,
  type FinalReleaseGate,
  type LaborGovernanceReview,
  type MerchantGovernanceAuditEvent,
  type SolomonAccessMode,
} from '../../../contracts/merchant-governance.js';

import {
  type MaskedAuditEvent,
  merchantGovernanceEngine,
} from './merchant-governance-engine.js';

export type MerchantGovernanceRecordKind =
  | 'AUDIT_EVENT'
  | 'CONTINUITY_EVENT'
  | 'BUILD_GATE'
  | 'RELEASE_GATE'
  | 'LABOR_REVIEW';

export interface MerchantGovernanceTimelineRecord {
  id: string;
  kind: MerchantGovernanceRecordKind;
  workspaceId: string;
  workspaceName: string;
  createdAt: string;
  failureLevel?: FailureLevel;
  evidenceStrength?: EvidenceStrength;
  summaryPlain: string;
}

export interface MerchantAuditStoreFilter {
  workspaceId?: string;
  actorId?: string;
  failureLevel?: FailureLevel;
  mode?: SolomonAccessMode;
  limit?: number;
}

function nowIso(): string {
  return new Date().toISOString();
}

function byNewest<T extends { createdAt?: string; timestamp?: string }>(a: T, b: T): number {
  const aTime = a.createdAt ?? a.timestamp ?? '';
  const bTime = b.createdAt ?? b.timestamp ?? '';
  return bTime.localeCompare(aTime);
}

export class MerchantAuditStore {
  private auditEvents: MerchantGovernanceAuditEvent[] = [];
  private continuityEvents: ContinuitySentinelEvent[] = [];
  private buildGates: Array<BuildAuthorizationGate & { id: string; workspaceId: string; workspaceName: string; createdAt: string }> = [];
  private releaseGates: Array<FinalReleaseGate & { id: string; workspaceId: string; workspaceName: string; createdAt: string }> = [];
  private laborReviews: Array<LaborGovernanceReview & { id: string; workspaceId: string; workspaceName: string; createdAt: string }> = [];

  addAuditEvent(event: MerchantGovernanceAuditEvent): MerchantGovernanceAuditEvent {
    this.auditEvents.push(event);
    return event;
  }

  addContinuityEvent(event: ContinuitySentinelEvent): ContinuitySentinelEvent {
    this.continuityEvents.push(event);
    return event;
  }

  addBuildGate(input: BuildAuthorizationGate & { workspaceId: string; workspaceName: string }): BuildAuthorizationGate & { id: string; workspaceId: string; workspaceName: string; createdAt: string } {
    const record = {
      ...input,
      id: `build_gate_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      createdAt: nowIso(),
    };
    this.buildGates.push(record);
    return record;
  }

  addReleaseGate(input: FinalReleaseGate & { workspaceId: string; workspaceName: string }): FinalReleaseGate & { id: string; workspaceId: string; workspaceName: string; createdAt: string } {
    const record = {
      ...input,
      id: `release_gate_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      createdAt: nowIso(),
    };
    this.releaseGates.push(record);
    return record;
  }

  addLaborReview(input: LaborGovernanceReview & { workspaceId: string; workspaceName: string }): LaborGovernanceReview & { id: string; workspaceId: string; workspaceName: string; createdAt: string } {
    const record = {
      ...input,
      id: `labor_review_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`,
      createdAt: nowIso(),
    };
    this.laborReviews.push(record);
    return record;
  }

  listAuditEvents(filter: MerchantAuditStoreFilter = {}): MerchantGovernanceAuditEvent[] {
    return this.auditEvents
      .filter((event) => !filter.workspaceId || event.workspaceId === filter.workspaceId)
      .filter((event) => !filter.actorId || event.actor?.id === filter.actorId)
      .filter((event) => !filter.failureLevel || event.failureLevel === filter.failureLevel)
      .sort(byNewest)
      .slice(0, filter.limit ?? 100);
  }

  listAuditEventsForMode(mode: SolomonAccessMode, filter: MerchantAuditStoreFilter = {}): MaskedAuditEvent[] {
    return this.listAuditEvents(filter).map((event) => merchantGovernanceEngine.maskAuditEventForMode(event, mode));
  }

  listContinuityEvents(filter: MerchantAuditStoreFilter = {}): ContinuitySentinelEvent[] {
    return this.continuityEvents
      .filter((event) => !filter.workspaceId || event.workspaceId === filter.workspaceId)
      .filter((event) => !filter.failureLevel || event.failureLevel === filter.failureLevel)
      .sort(byNewest)
      .slice(0, filter.limit ?? 100);
  }

  listTimeline(filter: MerchantAuditStoreFilter = {}): MerchantGovernanceTimelineRecord[] {
    const auditRecords: MerchantGovernanceTimelineRecord[] = this.listAuditEvents(filter).map((event) => ({
      id: event.id,
      kind: 'AUDIT_EVENT',
      workspaceId: event.workspaceId,
      workspaceName: event.workspaceName,
      createdAt: event.timestamp,
      failureLevel: event.failureLevel,
      summaryPlain: event.publicSummaryPlain,
    }));

    const continuityRecords: MerchantGovernanceTimelineRecord[] = this.listContinuityEvents(filter).map((event) => ({
      id: event.id,
      kind: 'CONTINUITY_EVENT',
      workspaceId: event.workspaceId,
      workspaceName: event.workspaceName,
      createdAt: event.createdAt,
      failureLevel: event.failureLevel,
      evidenceStrength: event.evidenceStrength,
      summaryPlain: `Continuity ${event.severity}: ${event.observedMetricChange}`,
    }));

    const buildRecords: MerchantGovernanceTimelineRecord[] = this.buildGates
      .filter((gate) => !filter.workspaceId || gate.workspaceId === filter.workspaceId)
      .map((gate) => ({
        id: gate.id,
        kind: 'BUILD_GATE',
        workspaceId: gate.workspaceId,
        workspaceName: gate.workspaceName,
        createdAt: gate.createdAt,
        summaryPlain: `Build gate ${gate.state}: ${gate.sessionObjective}`,
      }));

    const releaseRecords: MerchantGovernanceTimelineRecord[] = this.releaseGates
      .filter((gate) => !filter.workspaceId || gate.workspaceId === filter.workspaceId)
      .map((gate) => ({
        id: gate.id,
        kind: 'RELEASE_GATE',
        workspaceId: gate.workspaceId,
        workspaceName: gate.workspaceName,
        createdAt: gate.createdAt,
        summaryPlain: `Release gate ${gate.state}: ${gate.releaseTarget}`,
      }));

    const laborRecords: MerchantGovernanceTimelineRecord[] = this.laborReviews
      .filter((review) => !filter.workspaceId || review.workspaceId === filter.workspaceId)
      .filter((review) => !filter.failureLevel || review.failureLevel === filter.failureLevel)
      .map((review) => ({
        id: review.id,
        kind: 'LABOR_REVIEW',
        workspaceId: review.workspaceId,
        workspaceName: review.workspaceName,
        createdAt: review.createdAt,
        failureLevel: review.failureLevel,
        evidenceStrength: review.evidenceStrength,
        summaryPlain: `Labor review ${review.verdict}: ${review.reasonPlain}`,
      }));

    return [
      ...auditRecords,
      ...continuityRecords,
      ...buildRecords,
      ...releaseRecords,
      ...laborRecords,
    ]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, filter.limit ?? 100);
  }

  clearForTests(): void {
    this.auditEvents = [];
    this.continuityEvents = [];
    this.buildGates = [];
    this.releaseGates = [];
    this.laborReviews = [];
  }
}

export const merchantAuditStore = new MerchantAuditStore();
