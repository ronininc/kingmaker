// Claude Ads — governed paid-media audit capability.
//
// Integrates the open-source "Claude Ads" paid-media audit skill
// (github.com/AgriciDaniel/claude-ads, MIT) as an IN-SERVER Solomon capability,
// meshed to existing governance rather than bolted on:
//
//   • It classifies under the existing BUSINESS_SCALING capability and emits the
//     existing `governed_business_decision` output contract — no taxonomy change.
//   • Every audit is analysis only: it produces a DRAFT wrapped in a Truth
//     Envelope (assembleTruthEnvelope) and NEVER executes.
//   • "Unknown means unknown": only metrics VERIFIED this run become grounded
//     observations. Unverified metrics are surfaced as truth-envelope unknowns and
//     as DATA_GAP findings — spend/waste is never invented from them.
//   • Any ad-account WRITE (budget/spend/campaign change) is planning only. It
//     routes through the connector permission-grant scope (`connector_write`),
//     the three-mode access model (MANAGE_CONNECTORS is CORPORATE-only), and a
//     write-authorization check (approver != requester, operator-confirmed, a
//     diff presented). The planning layer returns executed:false, always.
//   • Provider reasoning (the optional optimization-plan narrative) uses the
//     local grounded-proposal path, which fails closed with no cloud fallback.
//
// Nothing here claims a live ad-account connector exists; the live read/write
// lanes remain governed and operator-gated. This module is the deterministic,
// offline-provable governance spine the live lanes plug into.

import { randomUUID } from 'node:crypto';
import type { TruthEnvelope } from '../../../contracts/solomon-runtime-architecture.js';
import {
  assembleTruthEnvelope,
  type ContextObservation,
  type ContextSourceKind,
} from './truth-envelope-assembler.js';
import {
  canAccessMerchantGovernanceAction,
  type EvidenceStrength,
  type MerchantGovernancePermissionResult,
  type SolomonAccessMode,
} from '../../../contracts/merchant-governance.js';
import {
  getCapabilityOutputContract,
  validateCapabilityGate,
  type CapabilityGateResult,
  type OutputContractId,
  type SolomonCapabilityId,
} from './capability-taxonomy.js';
import {
  sharedConnectorPermissionGrantRuntime,
  type PermissionGrantScope,
} from './connector-permission-grants.js';
import { appendLedger } from '../storage/ledger.js';
import {
  generateGroundedProposal,
  type GenerateProposalResult,
  type SimpleSchema,
  type StructuredGenerator,
} from './grounded-proposal.js';

export const PAID_MEDIA_AUDIT_SCHEMA_VERSION = 'paid-media-audit-v1';
export const PAID_MEDIA_AUDIT_CAPABILITY_ID: SolomonCapabilityId = 'BUSINESS_SCALING';
/** Ad-account writes are connector writes; MANAGE_CONNECTORS is CORPORATE-only. */
export const PAID_MEDIA_WRITE_GOVERNANCE_ACTION = 'MANAGE_CONNECTORS' as const;
export const PAID_MEDIA_WRITE_SCOPE: PermissionGrantScope = 'connector_write';

// Governance invariants carried on the module itself (asserted by the proof and
// scannable by marker-scan proofs).
export const PAID_MEDIA_AUDIT_CONTRACT = {
  contractId: 'claude-ads-paid-media-audit-v1',
  auditIsDraftOnly: true,
  auditNeverExecutes: true,
  neverInventsAdMetrics: true,
  unverifiedMetricsAreUnknowns: true,
  writesRequireConnectorWriteScope: true,
  writesRequireOperatorConfirmation: true,
  writesRequireCorporateApproval: true,
  writesRejectSelfApproval: true,
  writesRequirePresentedDiff: true,
  planningLayerNeverExecutes: true,
  providerReasoningFailsClosed: true,
  auditRequired: true,
} as const;

export type AdPlatform =
  | 'GOOGLE'
  | 'META'
  | 'TIKTOK'
  | 'LINKEDIN'
  | 'MICROSOFT'
  | 'YOUTUBE'
  | 'AMAZON'
  | 'OTHER';

/** VERIFIED = fetched and confirmed this run. Anything else stays unknown. */
export type AdMetricState = 'VERIFIED' | 'UNVERIFIED';

export type AdMetricKind = 'SPEND' | 'CONVERSIONS' | 'CLICKS' | 'IMPRESSIONS' | 'REVENUE' | 'CTR' | 'ROAS' | 'OTHER';

export interface AdMetricObservation {
  /** Stable id, e.g. 'google/campaign-123/spend'. */
  metricKey: string;
  label: string;
  platform: AdPlatform;
  campaignId: string;
  kind: AdMetricKind;
  /** null means the value is unknown — it is never guessed. */
  value: number | null;
  unit: 'USD' | 'COUNT' | 'RATIO' | 'PERCENT';
  sourceId: string;
  sourceKind: ContextSourceKind;
  state: AdMetricState;
  observedAt?: string;
}

export type AuditFindingCategory =
  | 'WASTED_SPEND'
  | 'UNDERPERFORMING'
  | 'OPPORTUNITY'
  | 'TRACKING_GAP'
  | 'DATA_GAP';

export interface PaidMediaAuditFinding {
  id: string;
  platform: AdPlatform;
  campaignId: string;
  category: AuditFindingCategory;
  title: string;
  detail: string;
  /** Only VERIFIED metric keys ever appear here. */
  evidenceMetricKeys: string[];
  /** null when it cannot be computed from verified evidence. Never invented. */
  estimatedMonthlyWasteUsd: number | null;
  evidenceStrength: EvidenceStrength;
  confidence: number;
}

export interface PaidMediaAuditInput {
  tenantId: string;
  userId: string;
  runId: string;
  accessMode: SolomonAccessMode;
  metrics: AdMetricObservation[];
  objective?: string;
  /** Reflects the live-connector posture; a local audit over provided metrics stays local-safe. */
  externalConnectorReady?: boolean;
}

export interface PaidMediaAuditResult {
  schemaVersion: typeof PAID_MEDIA_AUDIT_SCHEMA_VERSION;
  auditId: string;
  tenantId: string;
  capabilityId: SolomonCapabilityId;
  outputContractId: OutputContractId;
  gate: CapabilityGateResult;
  /** Audits are drafts; the final release gate governs any acting on them. */
  releaseState: 'DRAFT';
  executed: false;
  truthEnvelope: TruthEnvelope;
  findings: PaidMediaAuditFinding[];
  verifiedMetricCount: number;
  unverifiedMetricKeys: string[];
  unknowns: string[];
  overallConfidence: number;
  evidenceStrength: EvidenceStrength;
  auditRef: string;
  disclosure: string;
  createdAt: string;
}

export type LedgerAppendFn = (params: {
  tenantId: string;
  userId: string;
  requestPayload: unknown;
  responsePayload: unknown;
  recordType: 'DECISION' | 'REPLAY' | 'REVIEW' | 'ACTION';
}) => string;

export interface PaidMediaAuditDeps {
  /** Injectable so the proof runs offline with no DB. Defaults to the real ledger. */
  ledgerAppend?: LedgerAppendFn;
  now?: () => string;
}

const defaultLedgerAppend: LedgerAppendFn = (params) => appendLedger(params).id;

function evidenceStrengthFromRatio(verified: number, total: number): EvidenceStrength {
  if (total === 0 || verified === 0) return 'INSUFFICIENT';
  const ratio = verified / total;
  if (ratio >= 0.85) return 'STRONG';
  if (ratio >= 0.5) return 'MODERATE';
  return 'WEAK';
}

function findMetric(
  metrics: AdMetricObservation[],
  campaignId: string,
  kind: AdMetricKind,
): AdMetricObservation | undefined {
  return metrics.find((metric) => metric.campaignId === campaignId && metric.kind === kind);
}

/**
 * Run a governed paid-media audit. Deterministic and analysis-only. Only metrics
 * marked VERIFIED become grounded evidence; unverified metrics are surfaced as
 * unknowns and never fuel an invented waste figure.
 */
export function runPaidMediaAudit(input: PaidMediaAuditInput, deps: PaidMediaAuditDeps = {}): PaidMediaAuditResult {
  if (!input.tenantId?.trim()) throw new Error('FAIL_CLOSED: paid-media audit requires tenantId');
  if (!input.runId?.trim()) throw new Error('FAIL_CLOSED: paid-media audit requires runId');
  if (!input.userId?.trim()) throw new Error('FAIL_CLOSED: paid-media audit requires userId');

  const ledgerAppend = deps.ledgerAppend ?? defaultLedgerAppend;
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();

  const verified = input.metrics.filter((metric) => metric.state === 'VERIFIED' && metric.value !== null);
  const unverified = input.metrics.filter((metric) => metric.state !== 'VERIFIED' || metric.value === null);
  const unverifiedMetricKeys = unverified.map((metric) => metric.metricKey).sort();

  // VERIFIED metrics become grounded observations for the Truth Envelope.
  const observations: ContextObservation[] = verified.map((metric) => ({
    receiptId: metric.metricKey,
    sourceId: metric.sourceId,
    sourceKind: metric.sourceKind,
    claimKey: `${metric.platform}:${metric.campaignId}:${metric.kind}`,
    statement: `${metric.label} = ${metric.value} ${metric.unit}`,
    confidence: metric.state === 'VERIFIED' ? 0.9 : 0.3,
    observedAt: metric.observedAt,
    verified: true,
  }));

  // Unverified metrics become explicit unknowns — never silently dropped, never guessed.
  const unknowns = unverified.map((metric) => ({
    question: `Verify ${metric.label} for ${metric.platform} campaign ${metric.campaignId} before using it in a conclusion.`,
    blocking: metric.kind === 'SPEND' || metric.kind === 'CONVERSIONS',
  }));

  const truthEnvelope = assembleTruthEnvelope({
    runId: input.runId,
    observations,
    assumptions: input.objective ? [{ statement: `Audit objective: ${input.objective}` }] : [],
    unknowns,
    requiredVerification: ['ad-account-live-read', 'conversion-tracking-verified'],
  });

  const findings: PaidMediaAuditFinding[] = [];
  const campaignIds = [...new Set(verified.map((metric) => metric.campaignId))].sort();

  for (const campaignId of campaignIds) {
    const spend = findMetric(verified, campaignId, 'SPEND');
    const conversions = findMetric(verified, campaignId, 'CONVERSIONS');
    const platform = spend?.platform ?? conversions?.platform ?? 'OTHER';

    // WASTED_SPEND requires BOTH spend and conversions verified. If conversions
    // are unknown, we emit a DATA_GAP finding instead of assuming zero.
    if (spend && spend.value !== null && spend.value > 0) {
      if (conversions && conversions.value !== null) {
        if (conversions.value === 0) {
          findings.push({
            id: `finding:${randomUUID()}`,
            platform,
            campaignId,
            category: 'WASTED_SPEND',
            title: `Zero-conversion spend on ${platform} campaign ${campaignId}`,
            detail: `Verified spend of ${spend.value} ${spend.unit} produced 0 verified conversions.`,
            evidenceMetricKeys: [spend.metricKey, conversions.metricKey],
            estimatedMonthlyWasteUsd: spend.unit === 'USD' ? spend.value : null,
            evidenceStrength: 'STRONG',
            confidence: 0.9,
          });
        }
      } else {
        findings.push({
          id: `finding:${randomUUID()}`,
          platform,
          campaignId,
          category: 'DATA_GAP',
          title: `Spend cannot be judged on ${platform} campaign ${campaignId}`,
          detail: `Verified spend exists but conversions are unverified. Waste is not estimated from unknown data.`,
          evidenceMetricKeys: [spend.metricKey],
          estimatedMonthlyWasteUsd: null,
          evidenceStrength: 'INSUFFICIENT',
          confidence: 0.2,
        });
      }
    }
  }

  // If we could not verify the two load-bearing metrics for any campaign at all,
  // say so plainly rather than producing a confident-looking empty audit.
  if (verified.length === 0) {
    findings.push({
      id: `finding:${randomUUID()}`,
      platform: 'OTHER',
      campaignId: 'none',
      category: 'DATA_GAP',
      title: 'No verified ad metrics available',
      detail: 'No metric was verified this run. Connect and read the ad account before any spend conclusion.',
      evidenceMetricKeys: [],
      estimatedMonthlyWasteUsd: null,
      evidenceStrength: 'INSUFFICIENT',
      confidence: 0,
    });
  }

  const evidenceStrength = evidenceStrengthFromRatio(verified.length, input.metrics.length);
  const gate = validateCapabilityGate(PAID_MEDIA_AUDIT_CAPABILITY_ID, {
    internetMode: input.externalConnectorReady ? 'ONLINE_ENABLED' : 'LOCAL_ONLY',
    externalConnectorReady: input.externalConnectorReady === true,
  });
  const outputContractId = getCapabilityOutputContract(PAID_MEDIA_AUDIT_CAPABILITY_ID).id;
  const auditId = `ads-audit:${randomUUID()}`;

  const auditRef = ledgerAppend({
    tenantId: input.tenantId,
    userId: input.userId,
    requestPayload: {
      action: 'PAID_MEDIA_AUDIT',
      capabilityId: PAID_MEDIA_AUDIT_CAPABILITY_ID,
      runId: input.runId,
      metricCount: input.metrics.length,
      verifiedMetricCount: verified.length,
    },
    responsePayload: {
      auditId,
      releaseState: 'DRAFT',
      executed: false,
      findingCount: findings.length,
      overallConfidence: truthEnvelope.confidence,
    },
    recordType: 'ACTION',
  });

  return {
    schemaVersion: PAID_MEDIA_AUDIT_SCHEMA_VERSION,
    auditId,
    tenantId: input.tenantId,
    capabilityId: PAID_MEDIA_AUDIT_CAPABILITY_ID,
    outputContractId,
    gate,
    releaseState: 'DRAFT',
    executed: false,
    truthEnvelope,
    findings,
    verifiedMetricCount: verified.length,
    unverifiedMetricKeys,
    unknowns: truthEnvelope.unknowns.map((unknown) => unknown.question),
    overallConfidence: truthEnvelope.confidence,
    evidenceStrength,
    auditRef,
    disclosure:
      'Paid-media audit is a governed DRAFT. Only metrics verified this run are used; '
      + 'unverified metrics are listed as unknowns and never counted. No ad-account change is executed by this audit.',
    createdAt: nowIso,
  };
}

// --- Ad-account write planning (never executes) ------------------------------

export interface AdAccountWriteRequest {
  tenantId: string;
  requestedBy: string;
  accessMode: SolomonAccessMode;
  connectorId: string;
  platform: AdPlatform;
  changeSummary: string;
  /** The rendered before/after the operator must see; blank => refused. */
  diffPresented: string;
  operatorConfirmed?: boolean;
  /** Must differ from requestedBy; self-approval is refused. */
  approvedBy?: string;
}

export interface AdAccountWritePlan {
  /** The planning layer NEVER executes. Both are literal false. */
  allowed: false;
  executed: false;
  requiresApproval: true;
  scope: PermissionGrantScope;
  connectorId: string;
  permission: {
    permissionRequired: boolean;
    granted: boolean;
    status: string;
    actionStillRequiresConfirmation: boolean;
  };
  accessDecision: MerchantGovernancePermissionResult;
  writeAuthorizationSatisfied: boolean;
  blockers: string[];
  auditRef: string;
  disclosure: string;
}

/**
 * Plan (never perform) an ad-account write. Returns a governed request describing
 * exactly what still gates the change: connector-write permission, CORPORATE
 * approval, and a valid write authorization (approver != requester, operator
 * confirmed, diff presented). It never executes.
 */
export function planAdAccountWrite(request: AdAccountWriteRequest, deps: PaidMediaAuditDeps = {}): AdAccountWritePlan {
  if (!request.tenantId?.trim()) throw new Error('FAIL_CLOSED: ad-account write requires tenantId');
  if (!request.connectorId?.trim()) throw new Error('FAIL_CLOSED: ad-account write requires connectorId');
  const ledgerAppend = deps.ledgerAppend ?? defaultLedgerAppend;

  const accessDecision = canAccessMerchantGovernanceAction(request.accessMode, PAID_MEDIA_WRITE_GOVERNANCE_ACTION);
  const permissionCheck = sharedConnectorPermissionGrantRuntime.check({
    tenantId: request.tenantId,
    connectorId: request.connectorId,
    requestedScope: PAID_MEDIA_WRITE_SCOPE,
  });

  const selfApproved = !!request.approvedBy && request.approvedBy === request.requestedBy;
  const diffPresented = request.diffPresented.trim().length > 0;
  const writeAuthorizationSatisfied =
    request.operatorConfirmed === true && !!request.approvedBy && !selfApproved && diffPresented;

  const blockers: string[] = [];
  if (accessDecision.decision !== 'ALLOW') {
    blockers.push(
      accessDecision.decision === 'ESCALATE'
        ? `Requires ${accessDecision.escalationMode ?? 'CORPORATE'} approval (${PAID_MEDIA_WRITE_GOVERNANCE_ACTION}).`
        : `Access mode ${request.accessMode} is not authorized for ${PAID_MEDIA_WRITE_GOVERNANCE_ACTION}.`,
    );
  }
  if (permissionCheck.permissionRequired && !permissionCheck.granted) {
    blockers.push(`Connector-write permission grant required for ${request.connectorId} (scope ${PAID_MEDIA_WRITE_SCOPE}).`);
  }
  if (!request.operatorConfirmed) blockers.push('Operator confirmation required.');
  if (!request.approvedBy) blockers.push('An approver is required.');
  if (selfApproved) blockers.push('Self-approval is not allowed; approver must differ from requester.');
  if (!diffPresented) blockers.push('A before/after diff must be presented before approval.');

  const auditRef = ledgerAppend({
    tenantId: request.tenantId,
    userId: request.requestedBy,
    requestPayload: {
      action: 'PAID_MEDIA_WRITE_REQUEST',
      connectorId: request.connectorId,
      platform: request.platform,
      changeSummary: request.changeSummary,
      accessMode: request.accessMode,
    },
    responsePayload: {
      executed: false,
      accessDecision: accessDecision.decision,
      writeAuthorizationSatisfied,
      blockers,
    },
    recordType: 'ACTION',
  });

  return {
    allowed: false,
    executed: false,
    requiresApproval: true,
    scope: PAID_MEDIA_WRITE_SCOPE,
    connectorId: request.connectorId,
    permission: {
      permissionRequired: permissionCheck.permissionRequired,
      granted: permissionCheck.granted,
      status: permissionCheck.status,
      actionStillRequiresConfirmation: permissionCheck.actionStillRequiresConfirmation,
    },
    accessDecision,
    writeAuthorizationSatisfied,
    blockers,
    auditRef,
    disclosure:
      'Ad-account write is planning only. Even when fully authorized, execution happens through the governed '
      + 'connector write lane — this planner never mutates an ad account.',
  };
}

// --- Optional local optimization-plan narrative (provider fails closed) -------

export const PAID_MEDIA_PLAN_SCHEMA: SimpleSchema = {
  type: 'object',
  required: ['summary', 'recommendations'],
  properties: {
    summary: { type: 'string' },
    recommendations: {
      type: 'array',
      items: {
        type: 'object',
        required: ['title', 'importance'],
        properties: {
          title: { type: 'string' },
          importance: { type: 'string', enum: ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW'] },
        },
      },
    },
  },
};

/**
 * Generate an optimization-plan narrative from the audit using the LOCAL
 * grounded-proposal path. Returns a proposal (executed:false) or fails closed
 * with no cloud fallback. Optional — the deterministic audit stands on its own.
 */
export async function generatePaidMediaOptimizationPlan(
  audit: PaidMediaAuditResult,
  options: { generator?: StructuredGenerator; model?: string } = {},
): Promise<GenerateProposalResult<Record<string, unknown>>> {
  const prompt =
    `Given this governed paid-media audit (draft), propose an optimization plan. `
    + `Use ONLY the findings provided; do not invent metrics.\n`
    + `Findings: ${JSON.stringify(audit.findings)}\n`
    + `Unknowns: ${JSON.stringify(audit.unknowns)}`;
  return generateGroundedProposal({
    tenantId: audit.tenantId,
    kind: 'decision_advice',
    prompt,
    schema: PAID_MEDIA_PLAN_SCHEMA,
    proposalSchemaId: 'paid-media-optimization-plan-v1',
    model: options.model,
    generator: options.generator,
  });
}
