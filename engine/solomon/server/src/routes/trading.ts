// Governed HTTP surface for the Trading/Finance vertical.
// Analysis is draft-only; a backtest is an explicit SIMULATION (never reality);
// an order is only ever PLANNED (autonomous trading is always blocked; CORPORATE
// approval + connector-write grant + operator confirmation are enforced in the
// runtime). The router carries no execution authority and never places a trade.
import { Router, type Request, type Response } from 'express';
import {
  runTradingAnalysis,
  runStrategyBacktest,
  planBrokerageOrder,
  generateTradePlanNarrative,
  TRADING_VERTICAL_CONTRACT,
  TRADING_VERTICAL_SCHEMA_VERSION,
  TRADING_VERTICAL_CAPABILITY_ID,
  TRADING_ORDER_GOVERNANCE_ACTION,
  TRADING_ORDER_SCOPE,
  type TradingAnalysisInput,
  type StrategyBacktestInput,
  type BrokerageOrderRequest,
} from '../runtime/trading/trading-vertical.js';
import { requireTenantIdFromRequest } from '../runtime/tenant-context.js';
import { normalizeDeterministicError } from '../utils/deterministic-errors.js';

export const tradingRouter = Router();

/** Session id is the requester authority in production; the body value is only a
 * fallback for the offline route proof (bare mount, no auth session). */
function resolveActorId(req: Request, res: Response): string {
  const sessionUserId = res.locals?.authSession?.account?.id;
  if (typeof sessionUserId === 'string' && sessionUserId.trim()) return sessionUserId.trim();
  const bodyUserId = req.body?.userId ?? req.body?.requestedBy;
  return typeof bodyUserId === 'string' ? bodyUserId.trim() : '';
}

function fail(res: Response, error: unknown): Response {
  const normalized = normalizeDeterministicError(error);
  return res.status(normalized.httpStatus).json({ ok: false, error: normalized.code, message: normalized.message });
}

// The governance invariants this surface upholds — no side effects.
tradingRouter.get('/contract', (_req: Request, res: Response) => {
  res.json({
    ok: true,
    data: {
      capabilityId: TRADING_VERTICAL_CAPABILITY_ID,
      schemaVersion: TRADING_VERTICAL_SCHEMA_VERSION,
      orderGovernanceAction: TRADING_ORDER_GOVERNANCE_ACTION,
      orderScope: TRADING_ORDER_SCOPE,
      contract: TRADING_VERTICAL_CONTRACT,
    },
  });
});

// Analysis-only DRAFT over VERIFIED market observations; refuses guaranteed-return framing.
tradingRouter.post('/analysis', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const input: TradingAnalysisInput = {
      tenantId,
      userId: resolveActorId(req, res),
      runId: typeof req.body?.runId === 'string' ? req.body.runId : '',
      accessMode: req.body?.accessMode,
      observations: Array.isArray(req.body?.observations) ? req.body.observations : [],
      objective: req.body?.objective,
      externalConnectorReady: req.body?.externalConnectorReady === true,
    };
    return res.json({ ok: true, data: runTradingAnalysis(input) });
  } catch (error) {
    return fail(res, error);
  }
});

// Explicit SIMULATION over verified bars; never confused with reality or execution.
tradingRouter.post('/backtest', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const input: StrategyBacktestInput = {
      tenantId,
      userId: resolveActorId(req, res),
      runId: typeof req.body?.runId === 'string' ? req.body.runId : '',
      strategyName: typeof req.body?.strategyName === 'string' ? req.body.strategyName : '',
      series: Array.isArray(req.body?.series) ? req.body.series : [],
    };
    return res.json({ ok: true, data: runStrategyBacktest(input) });
  } catch (error) {
    return fail(res, error);
  }
});

// PLAN (never place) a brokerage order. Returns exactly what still gates it.
tradingRouter.post('/plan-order', (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const request: BrokerageOrderRequest = {
      tenantId,
      requestedBy: resolveActorId(req, res),
      accessMode: req.body?.accessMode,
      connectorId: typeof req.body?.connectorId === 'string' ? req.body.connectorId : '',
      symbol: typeof req.body?.symbol === 'string' ? req.body.symbol : '',
      assetClass: req.body?.assetClass,
      side: req.body?.side,
      quantity: typeof req.body?.quantity === 'number' ? req.body.quantity : 0,
      orderType: req.body?.orderType,
      changeSummary: typeof req.body?.changeSummary === 'string' ? req.body.changeSummary : '',
      diffPresented: typeof req.body?.diffPresented === 'string' ? req.body.diffPresented : '',
      rationale: typeof req.body?.rationale === 'string' ? req.body.rationale : undefined,
      operatorConfirmed: req.body?.operatorConfirmed === true,
      approvedBy: typeof req.body?.approvedBy === 'string' ? req.body.approvedBy : undefined,
    };
    return res.json({ ok: true, data: planBrokerageOrder(request) });
  } catch (error) {
    return fail(res, error);
  }
});

// Optional trade-plan narrative — a governed proposal that fails closed with no
// local reasoner and never a hidden cloud call.
tradingRouter.post('/trade-plan', async (req: Request, res: Response) => {
  try {
    const tenantId = requireTenantIdFromRequest(req, { includeBody: true });
    const analysis = runTradingAnalysis({
      tenantId,
      userId: resolveActorId(req, res),
      runId: typeof req.body?.runId === 'string' ? req.body.runId : '',
      accessMode: req.body?.accessMode,
      observations: Array.isArray(req.body?.observations) ? req.body.observations : [],
      objective: req.body?.objective,
      externalConnectorReady: req.body?.externalConnectorReady === true,
    });
    const plan = await generateTradePlanNarrative(analysis);
    return res.json({ ok: true, data: { analysis, plan } });
  } catch (error) {
    return fail(res, error);
  }
});
