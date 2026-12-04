import { classifyMarketForecastCommand, type MarketForecastCommand } from './market-forecast-command.js';
import { heldForecast, heldForecasts, forecastAdvisoryLine, type KronosForecast } from './kronos-forecast-adapter.js';

// ── MARKET-FORECAST TURN — answer a forecast question from HELD advisory context ──
//
// Glue between the spoken question and the held-forecast store. Kept out of the 2,000-line turn
// service so its routing is provable on its own. The whole lane is READ-ONLY and ADVISORY: it never
// runs the model in the turn, never places a trade, and every answer it speaks is produced by
// forecastAdvisoryLine — which always frames the output as a model forecast and NOT financial
// advice, and never says buy or sell. A forecast Solomon does not hold is said plainly, never
// invented (the store returns null; the advisory line says so).
//
// The routing:
//   FORECAST_QUERY, symbol held      → speak the advisory line for that symbol.
//   FORECAST_QUERY, symbol not held  → say so honestly, and name what IS held so the operator can
//                                      ask about a symbol on the watchlist.
//   FORECAST_QUERY, no symbol        → ask which symbol, listing what is held.
//   NOT_A_FORECAST_QUERY             → not claimed; the router keeps the turn.

export interface MarketForecastTurnPlan {
  handled: boolean;
  spoken: string | null;
  symbol: string | null;
  intent: MarketForecastCommand['intent'];
}

export interface MarketForecastTurnDeps {
  tenantId: string;
  /** Injectable for tests; defaults to the real per-tenant held-forecast store. */
  held?: (tenantId: string, symbol: string) => KronosForecast | null;
  heldAll?: (tenantId: string) => KronosForecast[];
}

/** A short "here's what I do hold" clause, or '' when the store is empty. */
function heldSymbolsClause(forecasts: KronosForecast[]): string {
  if (!forecasts.length) return '';
  const symbols = [...new Set(forecasts.map((f) => f.symbol.trim().toUpperCase()))];
  return ` I currently hold Kronos forecasts for ${symbols.join(', ')}.`;
}

/** Plan a market-forecast turn: recognise the question, answer it from held advisory context. */
export function planMarketForecastTurn(transcript: string, deps: MarketForecastTurnDeps): MarketForecastTurnPlan {
  const command = classifyMarketForecastCommand(transcript);
  const base = { handled: false as boolean, spoken: null as string | null, symbol: command.symbol, intent: command.intent };
  if (command.intent === 'NOT_A_FORECAST_QUERY') return base;

  const held = deps.held ?? heldForecast;
  const heldAll = deps.heldAll ?? heldForecasts;
  const all = heldAll(deps.tenantId);

  // No symbol → ask which one, and tell them what is on the watchlist.
  if (!command.symbol) {
    const clause = heldSymbolsClause(all);
    return {
      ...base, handled: true,
      spoken: clause
        ? `Which symbol's Kronos forecast do you want?${clause}`
        : 'Which symbol do you want a forecast for? I have no current Kronos forecasts held — run the relay and I will hold the latest watchlist.',
    };
  }

  const forecast = held(deps.tenantId, command.symbol);
  if (!forecast) {
    // Honest: not held. Never invent one. Point at what IS held.
    const clause = heldSymbolsClause(all);
    return {
      ...base, handled: true,
      spoken: `I have no current Kronos forecast for ${command.symbol}.${clause}`,
    };
  }

  // Held → the governed advisory line does the framing (forecast, not advice, never buy/sell).
  return { ...base, handled: true, spoken: forecastAdvisoryLine(forecast) };
}
