// Trading / Finance vertical — governed capability.
//
// A governed decision/twin domain for markets: governed ANALYSIS + SIMULATION +
// operator-authorized EXECUTION. It is never an autonomous trader. Same discipline
// as the Claude Ads capability, meshed to the same real contracts:
//
//   • Analysis is a DRAFT wrapped in a Truth Envelope. Only market metrics
//     VERIFIED this run become evidence; unverified metrics are unknowns and
//     prices/PnL are never invented.
//   • Backtests/projections are SIMULATION — explicitly not reality and not
//     execution (Digital Twin doctrine).
//   • Any real brokerage order is planning-only here: routed through the
//     connector_write scope, the three-mode access model (MANAGE_CONNECTORS is
//     CORPORATE-only), and a write-authorization check (approver != requester,
//     operator-confirmed, order ticket presented). It returns executed:false
//     always — Solomon proposes, the operator disposes. No autonomous trading.
//   • No guaranteed-return / risk-free framing is ever allowed.
//   • Provider reasoning uses the local grounded-proposal path and fails closed.
//
// Maps onto the existing BUSINESS_SCALING capability + governed_business_decision
// output contract (no taxonomy change). Live market-data and brokerage
// connectors remain governed providers, operator-gated.

import { randomUUID } from 'node:crypto';
import type { TruthEnvelope } from '../../../../contracts/solomon-runtime-architecture.js';
import {
  assembleTruthEnvelope,
  type ContextObservation,
  type ContextSourceKind,
} from '../truth-envelope-assembler.js';
import {
  canAccessMerchantGovernanceAction,
  type EvidenceStrength,
  type MerchantGovernancePermissionResult,
  type SolomonAccessMode,
} from '../../../../contracts/merchant-governance.js';
import {
  getCapabilityOutputContract,
  validateCapabilityGate,
  type CapabilityGateResult,
  type OutputContractId,
  type SolomonCapabilityId,
} from '../capability-taxonomy.js';
import {
  sharedConnectorPermissionGrantRuntime,
  type PermissionGrantScope,
} from '../connector-permission-grants.js';
import { appendLedger } from '../../storage/ledger.js';
import {
  generateGroundedProposal,
  type GenerateProposalResult,
  type SimpleSchema,
  type StructuredGenerator,
} from '../grounded-proposal.js';

export const TRADING_VERTICAL_SCHEMA_VERSION = 'trading-vertical-v1';
export const TRADING_VERTICAL_CAPABILITY_ID: SolomonCapabilityId = 'BUSINESS_SCALING';
/** A brokerage order is a connector write; MANAGE_CONNECTORS is CORPORATE-only. */
export const TRADING_ORDER_GOVERNANCE_ACTION = 'MANAGE_CONNECTORS' as const;
export const TRADING_ORDER_SCOPE: PermissionGrantScope = 'connector_write';

export const TRADING_VERTICAL_CONTRACT = {
  contractId: 'solomon-trading-vertical-v1',
  analysisIsDraftOnly: true,
  analysisNeverExecutes: true,
  neverInventsMarketData: true,
  unverifiedMetricsAreUnknowns: true,
  simulationIsNotExecution: true,
  noAutonomousTrading: true,
  ordersRequireOperatorConfirmation: true,
  ordersRequireCorporateApproval: true,
  ordersRequireConnectorWriteScope: true,
  ordersRejectSelfApproval: true,
  ordersRequirePresentedTicket: true,
  noGuaranteedReturnClaims: true,
  providerReasoningFailsClosed: true,
  auditRequired: true,
} as const;

export type AssetClass = 'EQUITY' | 'ETF' | 'CRYPTO' | 'FX' | 'FUTURE' | 'OPTION' | 'OTHER';
export type MarketMetricKind = 'PRICE' | 'POSITION' | 'CASH' | 'PNL' | 'VOLATILITY' | 'VOLUME' | 'RETURN' | 'OTHER';
export type MarketMetricState = 'VERIFIED' | 'UNVERIFIED';
export type TradeSide = 'BUY' | 'SELL';

export interface MarketObservation {
  metricKey: string;
  label: string;
  assetClass: AssetClass;
  symbol: string;
  kind: MarketMetricKind;
  /** null = unknown; never guessed. */
  value: number | null;
  unit: 'USD' | 'SHARES' | 'CONTRACTS' | 'PERCENT' | 'RATIO';
  sourceId: string;
  sourceKind: ContextSourceKind;
  state: MarketMetricState;
  observedAt?: string;
}

export interface TradeIdea {
  id: string;
  symbol: string;
  assetClass: AssetClass;
  side: TradeSide;
  rationale: string;
  /** Only VERIFIED metric keys ever appear here. */
  evidenceMetricKeys: string[];
  evidenceStrength: EvidenceStrength;
  confidence: number;
}

export interface TradingAnalysisInput {
  tenantId: string;
  userId: string;
  runId: string;
  accessMode: SolomonAccessMode;
  observations: MarketObservation[];
  objective?: string;
  externalConnectorReady?: boolean;
}

export interface TradingAnalysisResult {
  schemaVersion: typeof TRADING_VERTICAL_SCHEMA_VERSION;
  analysisId: string;
  tenantId: string;
  capabilityId: SolomonCapabilityId;
  outputContractId: OutputContractId;
  gate: CapabilityGateResult;
  releaseState: 'DRAFT';
  executed: false;
  truthEnvelope: TruthEnvelope;
  ideas: TradeIdea[];
  verifiedMetricCount: number;
  unverifiedMetricKeys: string[];
  unknowns: string[];
  overallConfidence: number;
  evidenceStrength: EvidenceStrength;
  rejectedClaims: string[];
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

export interface TradingDeps {
  ledgerAppend?: LedgerAppendFn;
  now?: () => string;
}

const defaultLedgerAppend: LedgerAppendFn = (params) => appendLedger(params).id;

const GUARANTEED_RETURN = /\b(guaranteed|risk[-\s]?free|can'?t lose|cannot lose|sure thing|no risk|100%\s*(return|profit|gains?)|guaranteed\s*(return|profit|gains?))\b/i;

export function containsGuaranteedReturnClaim(text: string): boolean {
  return GUARANTEED_RETURN.test(text);
}

function evidenceStrengthFromRatio(verified: number, total: number): EvidenceStrength {
  if (total === 0 || verified === 0) return 'INSUFFICIENT';
  const ratio = verified / total;
  if (ratio >= 0.85) return 'STRONG';
  if (ratio >= 0.5) return 'MODERATE';
  return 'WEAK';
}

function findMetric(metrics: MarketObservation[], symbol: string, kind: MarketMetricKind): MarketObservation | undefined {
  return metrics.find((metric) => metric.symbol === symbol && metric.kind === kind);
}

/**
 * Governed trading analysis. Deterministic, analysis-only. Only VERIFIED market
 * metrics become evidence; unverified metrics are unknowns and are never used to
 * invent a figure. Never frames an idea as guaranteed.
 */
export function runTradingAnalysis(input: TradingAnalysisInput, deps: TradingDeps = {}): TradingAnalysisResult {
  if (!input.tenantId?.trim()) throw new Error('FAIL_CLOSED: trading analysis requires tenantId');
  if (!input.runId?.trim()) throw new Error('FAIL_CLOSED: trading analysis requires runId');
  if (!input.userId?.trim()) throw new Error('FAIL_CLOSED: trading analysis requires userId');

  const ledgerAppend = deps.ledgerAppend ?? defaultLedgerAppend;
  const nowIso = (deps.now ?? (() => new Date().toISOString()))();

  const rejectedClaims: string[] = [];
  if (input.objective && containsGuaranteedReturnClaim(input.objective)) {
    rejectedClaims.push('Refused to frame the objective as guaranteed / risk-free. Markets carry risk; no return is guaranteed.');
  }

  const verified = input.observations.filter((metric) => metric.state === 'VERIFIED' && metric.value !== null);
  const unverified = input.observations.filter((metric) => metric.state !== 'VERIFIED' || metric.value === null);
  const unverifiedMetricKeys = unverified.map((metric) => metric.metricKey).sort();

  const observations: ContextObservation[] = verified.map((metric) => ({
    receiptId: metric.metricKey,
    sourceId: metric.sourceId,
    sourceKind: metric.sourceKind,
    claimKey: `${metric.assetClass}:${metric.symbol}:${metric.kind}`,
    statement: `${metric.label} = ${metric.value} ${metric.unit}`,
    confidence: 0.9,
    observedAt: metric.observedAt,
    verified: true,
  }));

  const unknowns = unverified.map((metric) => ({
    question: `Verify ${metric.label} for ${metric.symbol} before using it in a trade conclusion.`,
    blocking: metric.kind === 'PRICE' || metric.kind === 'POSITION' || metric.kind === 'CASH',
  }));

  const truthEnvelope = assembleTruthEnvelope({
    runId: input.runId,
    observations,
    assumptions: input.objective ? [{ statement: `Trading objective: ${input.objective}` }] : [],
    unknowns,
    requiredVerification: ['market-data-live-read', 'position-reconciliation'],
  });

  const ideas: TradeIdea[] = [];
  const symbols = [...new Set(verified.map((metric) => metric.symbol))].sort();
  for (const symbol of symbols) {
    const price = findMetric(verified, symbol, 'PRICE');
    const ret = findMetric(verified, symbol, 'RETURN');
    // An idea requires BOTH a verified price and a verified return; otherwise the
    // gap is already surfaced as an unknown and no idea is invented.
    if (price && price.value !== null && ret && ret.value !== null) {
      const assetClass = price.assetClass;
      const side: TradeSide = ret.value < 0 ? 'SELL' : 'BUY';
      ideas.push({
        id: `idea:${randomUUID()}`,
        symbol,
        assetClass,
        side,
        rationale: side === 'SELL'
          ? `Verified return is ${ret.value}% at a verified price of ${price.value}; reducing exposure is one governed option to review.`
          : `Verified return is ${ret.value}% at a verified price of ${price.value}; adding cautiously is one governed option to review.`,
        evidenceMetricKeys: [price.metricKey, ret.metricKey],
        evidenceStrength: 'MODERATE',
        confidence: Math.min(0.7, truthEnvelope.confidence),
      });
    }
  }

  const evidenceStrength = evidenceStrengthFromRatio(verified.length, input.observations.length);
  const gate = validateCapabilityGate(TRADING_VERTICAL_CAPABILITY_ID, {
    internetMode: input.externalConnectorReady ? 'ONLINE_ENABLED' : 'LOCAL_ONLY',
    externalConnectorReady: input.externalConnectorReady === true,
  });
  const outputContractId = getCapabilityOutputContract(TRADING_VERTICAL_CAPABILITY_ID).id;
  const analysisId = `trade-analysis:${randomUUID()}`;

  const auditRef = ledgerAppend({
    tenantId: input.tenantId,
    userId: input.userId,
    requestPayload: { action: 'TRADING_ANALYSIS', runId: input.runId, observationCount: input.observations.length, verifiedMetricCount: verified.length },
    responsePayload: { analysisId, releaseState: 'DRAFT', executed: false, ideaCount: ideas.length, overallConfidence: truthEnvelope.confidence, rejectedClaims: rejectedClaims.length },
    recordType: 'ACTION',
  });

  return {
    schemaVersion: TRADING_VERTICAL_SCHEMA_VERSION,
    analysisId,
    tenantId: input.tenantId,
    capabilityId: TRADING_VERTICAL_CAPABILITY_ID,
    outputContractId,
    gate,
    releaseState: 'DRAFT',
    executed: false,
    truthEnvelope,
    ideas,
    verifiedMetricCount: verified.length,
    unverifiedMetricKeys,
    unknowns: truthEnvelope.unknowns.map((unknown) => unknown.question),
    overallConfidence: truthEnvelope.confidence,
    evidenceStrength,
    rejectedClaims,
    auditRef,
    disclosure:
      'Governed trading analysis DRAFT. Not investment advice and no guaranteed returns. Only metrics verified '
      + 'this run are used; unverified metrics are unknowns. No order is executed by this analysis.',
    createdAt: nowIso,
  };
}

// --- Strategy backtest (SIMULATION — never reality, never execution) ----------

export interface StrategyBacktestBar {
  timestamp: string;
  close: number;
  verified: boolean;
}

export interface StrategyBacktestInput {
  tenantId: string;
  userId: string;
  runId: string;
  strategyName: string;
  series: StrategyBacktestBar[];
}

export interface StrategyProjection {
  schemaVersion: typeof TRADING_VERTICAL_SCHEMA_VERSION;
  projectionId: string;
  kind: 'SIMULATION';
  /** A simulation is never confused with reality, and never an execution. */
  isReality: false;
  executed: false;
  strategyName: string;
  verifiedBarCount: number;
  /** null when it cannot be computed from verified bars. Never invented. */
  projectedReturnPct: number | null;
  evidenceStrength: EvidenceStrength;
  unknowns: string[];
  auditRef: string;
  disclosure: string;
}

/**
 * Run a deterministic strategy backtest as an explicit SIMULATION. Uses only
 * verified bars; if the series is not fully verified, the projection is limited
 * and the gaps are surfaced as unknowns. Never treated as reality or execution.
 */
export function runStrategyBacktest(input: StrategyBacktestInput, deps: TradingDeps = {}): StrategyProjection {
  if (!input.tenantId?.trim() || !input.runId?.trim() || !input.userId?.trim()) {
    throw new Error('FAIL_CLOSED: backtest requires tenantId, userId, runId');
  }
  const ledgerAppend = deps.ledgerAppend ?? defaultLedgerAppend;

  const verifiedBars = input.series.filter((bar) => bar.verified);
  const unverifiedCount = input.series.length - verifiedBars.length;
  const unknowns: string[] = [];
  if (unverifiedCount > 0) {
    unknowns.push(`${unverifiedCount} bar(s) are unverified and were excluded; verify the full series before relying on this projection.`);
  }

  let projectedReturnPct: number | null = null;
  if (verifiedBars.length >= 2) {
    const first = verifiedBars[0].close;
    const last = verifiedBars[verifiedBars.length - 1].close;
    projectedReturnPct = first !== 0 ? ((last - first) / first) * 100 : null;
  } else {
    unknowns.push('Fewer than two verified bars — no projection is computed (unknown stays unknown).');
  }

  const evidenceStrength = evidenceStrengthFromRatio(verifiedBars.length, input.series.length || 1);
  const projectionId = `backtest:${randomUUID()}`;
  const auditRef = ledgerAppend({
    tenantId: input.tenantId,
    userId: input.userId,
    requestPayload: { action: 'STRATEGY_BACKTEST', runId: input.runId, strategyName: input.strategyName, barCount: input.series.length, verifiedBarCount: verifiedBars.length },
    responsePayload: { projectionId, kind: 'SIMULATION', isReality: false, executed: false, projectedReturnPct },
    recordType: 'ACTION',
  });

  return {
    schemaVersion: TRADING_VERTICAL_SCHEMA_VERSION,
    projectionId,
    kind: 'SIMULATION',
    isReality: false,
    executed: false,
    strategyName: input.strategyName,
    verifiedBarCount: verifiedBars.length,
    projectedReturnPct,
    evidenceStrength,
    unknowns,
    auditRef,
    disclosure:
      'Simulation is never confused with reality. Backtested/projected performance does not guarantee future '
      + 'results, and no order is placed by a backtest.',
  };
}

// --- Brokerage order planning (never executes) -------------------------------

export interface BrokerageOrderRequest {
  tenantId: string;
  requestedBy: string;
  accessMode: SolomonAccessMode;
  connectorId: string;
  symbol: string;
  assetClass: AssetClass;
  side: TradeSide;
  quantity: number;
  orderType: 'MARKET' | 'LIMIT';
  changeSummary: string;
  /** The order ticket the operator must see; blank => refused. */
  diffPresented: string;
  rationale?: string;
  operatorConfirmed?: boolean;
  /** Must differ from requestedBy; self-approval is refused. */
  approvedBy?: string;
}

export interface BrokerageOrderPlan {
  /** The planning layer NEVER executes. Both are literal false. */
  allowed: false;
  executed: false;
  autonomousTradingBlocked: true;
  requiresApproval: true;
  scope: PermissionGrantScope;
  connectorId: string;
  permission: { permissionRequired: boolean; granted: boolean; status: string; actionStillRequiresConfirmation: boolean };
  accessDecision: MerchantGovernancePermissionResult;
  writeAuthorizationSatisfied: boolean;
  blockers: string[];
  auditRef: string;
  disclosure: string;
}

/**
 * Plan (never perform) a brokerage order. Returns a governed request describing
 * exactly what still gates the trade: connector-write permission, CORPORATE
 * approval, and a valid write authorization (approver != requester, operator
 * confirmed, ticket presented). Refuses any guaranteed-return framing. Never executes.
 */
export function planBrokerageOrder(request: BrokerageOrderRequest, deps: TradingDeps = {}): BrokerageOrderPlan {
  if (!request.tenantId?.trim()) throw new Error('FAIL_CLOSED: order requires tenantId');
  if (!request.connectorId?.trim()) throw new Error('FAIL_CLOSED: order requires connectorId');
  const ledgerAppend = deps.ledgerAppend ?? defaultLedgerAppend;

  const accessDecision = canAccessMerchantGovernanceAction(request.accessMode, TRADING_ORDER_GOVERNANCE_ACTION);
  const permissionCheck = sharedConnectorPermissionGrantRuntime.check({
    tenantId: request.tenantId,
    connectorId: request.connectorId,
    requestedScope: TRADING_ORDER_SCOPE,
  });

  const selfApproved = !!request.approvedBy && request.approvedBy === request.requestedBy;
  const ticketPresented = request.diffPresented.trim().length > 0;
  const writeAuthorizationSatisfied =
    request.operatorConfirmed === true && !!request.approvedBy && !selfApproved && ticketPresented;

  const blockers: string[] = [];
  const claimText = `${request.changeSummary} ${request.rationale ?? ''}`;
  if (containsGuaranteedReturnClaim(claimText)) {
    blockers.push('GUARANTEED_RETURN_CLAIM_REFUSED: an order may not be framed as guaranteed / risk-free.');
  }
  if (accessDecision.decision !== 'ALLOW') {
    blockers.push(
      accessDecision.decision === 'ESCALATE'
        ? `Requires ${accessDecision.escalationMode ?? 'CORPORATE'} approval (${TRADING_ORDER_GOVERNANCE_ACTION}).`
        : `Access mode ${request.accessMode} is not authorized for ${TRADING_ORDER_GOVERNANCE_ACTION}.`,
    );
  }
  if (permissionCheck.permissionRequired && !permissionCheck.granted) {
    blockers.push(`Connector-write permission grant required for ${request.connectorId} (scope ${TRADING_ORDER_SCOPE}).`);
  }
  if (!request.operatorConfirmed) blockers.push('Operator confirmation required.');
  if (!request.approvedBy) blockers.push('An approver is required.');
  if (selfApproved) blockers.push('Self-approval is not allowed; approver must differ from requester.');
  if (!ticketPresented) blockers.push('An order ticket (before/after) must be presented before approval.');

  const auditRef = ledgerAppend({
    tenantId: request.tenantId,
    userId: request.requestedBy,
    requestPayload: {
      action: 'BROKERAGE_ORDER_REQUEST',
      connectorId: request.connectorId,
      symbol: request.symbol,
      assetClass: request.assetClass,
      side: request.side,
      quantity: request.quantity,
      orderType: request.orderType,
      accessMode: request.accessMode,
    },
    responsePayload: { executed: false, accessDecision: accessDecision.decision, writeAuthorizationSatisfied, blockers },
    recordType: 'ACTION',
  });

  return {
    allowed: false,
    executed: false,
    autonomousTradingBlocked: true,
    requiresApproval: true,
    scope: TRADING_ORDER_SCOPE,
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
      'Brokerage order is planning only. Even when fully authorized, execution happens through the governed '
      + 'connector write lane under operator authority — Solomon never places a trade autonomously.',
  };
}

// --- Optional local trade-plan narrative (provider fails closed) -------------

export const TRADE_PLAN_SCHEMA: SimpleSchema = {
  type: 'object',
  required: ['summary', 'ideas'],
  properties: {
    summary: { type: 'string' },
    ideas: {
      type: 'array',
      items: {
        type: 'object',
        required: ['symbol', 'side'],
        properties: {
          symbol: { type: 'string' },
          side: { type: 'string', enum: ['BUY', 'SELL'] },
        },
      },
    },
  },
};

export async function generateTradePlanNarrative(
  analysis: TradingAnalysisResult,
  options: { generator?: StructuredGenerator; model?: string } = {},
): Promise<GenerateProposalResult<Record<string, unknown>>> {
  const prompt =
    `Given this governed trading analysis (draft), summarize a review plan. Use ONLY the ideas and evidence `
    + `provided; do not invent prices or returns and never claim a guaranteed outcome.\n`
    + `Ideas: ${JSON.stringify(analysis.ideas)}\nUnknowns: ${JSON.stringify(analysis.unknowns)}`;
  return generateGroundedProposal({
    tenantId: analysis.tenantId,
    kind: 'decision_advice',
    prompt,
    schema: TRADE_PLAN_SCHEMA,
    proposalSchemaId: 'trade-review-plan-v1',
    model: options.model,
    generator: options.generator,
  });
}
