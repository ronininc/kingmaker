import { resolveRoninCrm, type RoninCrm, type RoninMarketForecast } from '../ronin-crm-mcp.js';
import { ingestKronosForecasts, heldForecasts, type KronosForecast } from './kronos-forecast-adapter.js';

// ── CRM → SOLOMON FORECAST PULL — Solomon plugs INTO the CRM, is not written to ──
//
// The relay pushes Kronos forecasts to the CRM's Markets room; the CRM is the single source of
// truth. Solomon does NOT accept a push (that would make it a second sink and pollute its context
// with whatever any sidecar sends). Instead it PULLS: it asks the CRM it is already bound to for the
// latest forecasts and holds them in the advisory store so the market-forecast lane can speak to
// them. Reading, on Solomon's terms — the direction of control that keeps the CRM authoritative.
//
// Inert and honest by construction: no CRM configured (no token) → nothing pulled, the store stays
// empty, and the lane says "none held". An un-upgraded CRM with no forecast tool → marketForecasts()
// returns [] → same. A pull is never allowed to throw into a turn.

/** Map the CRM's snake_case forecast into the adapter's KronosForecast. Advisory in, advisory out. */
export function roninForecastToKronos(f: RoninMarketForecast): KronosForecast {
  return {
    symbol: f.symbol,
    assetClass: f.asset_class,
    direction: f.direction,
    pctMove: f.pct_move,
    confidence: f.confidence,
    closeNow: f.close_now,
    closePred: f.close_pred,
    horizon: f.horizon,
    model: f.model,
    observedAt: f.observed_at,
  };
}

export interface ForecastPullDeps {
  /** Injectable for tests; defaults to the operator's real bound CRM (or null when inert). */
  resolveCrm?: (tenantId: string) => RoninCrm | null;
  env?: NodeJS.ProcessEnv;
}

/**
 * Pull the CRM's latest forecasts into the per-tenant held store. Returns the count ingested, or 0
 * when the CRM is inert, exposes no forecast tool, or errors. Never throws.
 */
export async function pullMarketForecasts(tenantId: string, deps: ForecastPullDeps = {}): Promise<number> {
  const resolve = deps.resolveCrm ?? ((t: string) => resolveRoninCrm(t, deps.env));
  const crm = resolve(tenantId);
  if (!crm) return 0; // inert — Solomon is not plugged into a CRM for this tenant.
  try {
    const forecasts = await crm.marketForecasts();
    if (!forecasts.length) return 0;
    return ingestKronosForecasts(tenantId, forecasts.map(roninForecastToKronos));
  } catch {
    return 0; // a CRM hiccup must never fail the turn that asked for a forecast.
  }
}

/**
 * Pull only when the store has nothing fresh for this tenant — the held store's 6h TTL is the cache,
 * so a forecast turn hits the CRM at most once per TTL window, not on every question. Returns the
 * number of forecasts now held (0 when still empty). Never throws.
 */
export async function refreshMarketForecastsIfStale(tenantId: string, deps: ForecastPullDeps = {}): Promise<number> {
  if (heldForecasts(tenantId).length > 0) return heldForecasts(tenantId).length; // fresh — no CRM call.
  await pullMarketForecasts(tenantId, deps);
  return heldForecasts(tenantId).length;
}
