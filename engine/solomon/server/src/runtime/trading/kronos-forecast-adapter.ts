import type { MarketObservation, AssetClass } from './trading-vertical.js';

// ── KRONOS FORECAST → GOVERNED MARKET OBSERVATION ────────────────────────────────
//
// Kronos (github.com/shiyu-coder/Kronos, MIT code) is a foundation model for OHLCV candlestick
// sequences. The kronos-relay.py sidecar runs it locally and forecasts a watchlist; this adapter
// is how a forecast enters SOLOMON's trading vertical without becoming something it must not be.
//
// THE ONE DECISION THAT MATTERS: a forecast is a PREDICTION about the future, not a measured
// fact. The trading vertical turns only VERIFIED observations into trade-idea evidence
// (trading-vertical.ts: `state === 'VERIFIED'`); everything else is surfaced as an advisory
// unknown that can never generate a BUY/SELL. So this adapter splits each forecast in two:
//
//   the CURRENT price (close_now, what the relay actually read from the feed) → a VERIFIED
//   PRICE observation. It is a real present fact.
//
//   the FORECAST (predicted close, direction, % move) → UNVERIFIED observations. A model's
//   guess about the future is advisory context, never certified evidence for a trade. Marking
//   it VERIFIED would let a prediction manufacture a trade idea as if it were fact, which is the
//   exact failure this split exists to make impossible.
//
// Everything downstream then inherits the vertical's guarantees: executed:false, the
// guaranteed-return-claim rejection, ledgered analysis, and — the hard floor — no autonomous
// trader. This adapter produces observations only. It imports nothing that places an order and
// has no path to planBrokerageOrder; a forecast cannot move money through it, only inform a
// human who does.

export interface KronosForecast {
  symbol: string;
  /** The relay's asset_class: "crypto" | "stock" | ... */
  assetClass: string;
  /** "up" | "down" | "flat" */
  direction: string;
  /** Predicted % move over the horizon. */
  pctMove: number;
  /** Model dispersion → a rough confidence in [0,1]. Advisory, never certified. */
  confidence: number;
  closeNow: number;
  closePred: number;
  /** e.g. "24h". */
  horizon: string;
  model: string;
  observedAt?: string;
}

const ASSET_CLASS_MAP: Record<string, AssetClass> = {
  crypto: 'CRYPTO', stock: 'EQUITY', equity: 'EQUITY', etf: 'ETF', fx: 'FX', forex: 'FX',
  future: 'FUTURE', futures: 'FUTURE', option: 'OPTION', options: 'OPTION',
};

export function mapAssetClass(raw: string): AssetClass {
  return ASSET_CLASS_MAP[String(raw ?? '').toLowerCase().trim()] ?? 'OTHER';
}

/** Is this a usable forecast, or should it be dropped rather than fabricate an observation? */
export function isUsableForecast(f: KronosForecast | null | undefined): f is KronosForecast {
  return !!f && typeof f.symbol === 'string' && f.symbol.trim().length > 0
    && Number.isFinite(f.closeNow) && f.closeNow > 0
    && Number.isFinite(f.closePred)
    && ['up', 'down', 'flat'].includes(String(f.direction).toLowerCase());
}

/**
 * Turn one Kronos forecast into governed observations: the verified current price, and the
 * UNVERIFIED forecast. The forecast observations are structurally incapable of becoming trade
 * evidence, because the vertical only promotes VERIFIED ones.
 */
export function kronosForecastToObservations(f: KronosForecast): MarketObservation[] {
  if (!isUsableForecast(f)) return [];
  const assetClass = mapAssetClass(f.assetClass);
  const symbol = f.symbol.trim().toUpperCase();
  const at = f.observedAt ?? new Date().toISOString();
  const sourceId = `kronos:${symbol}:${f.horizon}`;

  return [
    // VERIFIED: the price the relay actually read. A real present fact.
    {
      metricKey: `${symbol}.price.now`,
      label: `${symbol} current price`,
      assetClass, symbol, kind: 'PRICE',
      value: f.closeNow, unit: 'USD',
      sourceId: `${sourceId}:spot`, sourceKind: 'RUNTIME_OBSERVATION',
      state: 'VERIFIED', observedAt: at,
    },
    // UNVERIFIED: the model's predicted close. Advisory — never trade evidence.
    {
      metricKey: `${symbol}.price.forecast.${f.horizon}`,
      label: `${symbol} Kronos-forecast close (${f.horizon})`,
      assetClass, symbol, kind: 'PRICE',
      value: f.closePred, unit: 'USD',
      sourceId: `${sourceId}:close`, sourceKind: 'TWIN_STATE',
      state: 'UNVERIFIED', observedAt: at,
    },
    // UNVERIFIED: the predicted % move. Advisory.
    {
      metricKey: `${symbol}.return.forecast.${f.horizon}`,
      label: `${symbol} Kronos-forecast move (${f.horizon}, ${f.direction})`,
      assetClass, symbol, kind: 'RETURN',
      value: f.pctMove, unit: 'PERCENT',
      sourceId: `${sourceId}:move`, sourceKind: 'TWIN_STATE',
      state: 'UNVERIFIED', observedAt: at,
    },
  ];
}

/** Map a whole watchlist push into observations, dropping unusable entries rather than faking them. */
export function kronosForecastsToObservations(forecasts: readonly KronosForecast[]): MarketObservation[] {
  return forecasts.flatMap((f) => kronosForecastToObservations(f));
}

// ── The advisory store: latest forecasts Solomon can speak to ────────────────────
//
// Per-tenant, TTL-bounded, in-memory — the same shape as active-location-context. Solomon holds
// the latest watchlist so "what's the Kronos forecast on BTC" answers from held advisory context,
// never a fresh model call in the turn. A stale forecast is dropped, never served.

interface HeldForecasts { forecasts: KronosForecast[]; updatedAt: number }
const store = new Map<string, HeldForecasts>();
const TTL_MS = 6 * 60 * 60 * 1000; // 6h — a forecast older than this is stale.
let clock: () => number = () => Date.now();
export function __setForecastClock(fn: () => number): void { clock = fn; }
export function __resetForecastStore(): void { store.clear(); clock = () => Date.now(); }

/** Ingest a watchlist of forecasts for a tenant. Returns the count kept. */
export function ingestKronosForecasts(tenantId: string, forecasts: readonly KronosForecast[]): number {
  const id = String(tenantId ?? '').trim();
  if (!id) return 0;
  const usable = forecasts.filter(isUsableForecast);
  store.set(id, { forecasts: usable, updatedAt: clock() });
  return usable.length;
}

/** The forecast for one symbol, or null when none held or stale. */
export function heldForecast(tenantId: string, symbol: string): KronosForecast | null {
  const held = store.get(String(tenantId ?? '').trim());
  if (!held || clock() - held.updatedAt > TTL_MS) return null;
  const want = String(symbol ?? '').trim().toUpperCase();
  return held.forecasts.find((f) => f.symbol.trim().toUpperCase() === want) ?? null;
}

/** All held forecasts for a tenant, or [] when none / stale. */
export function heldForecasts(tenantId: string): KronosForecast[] {
  const held = store.get(String(tenantId ?? '').trim());
  if (!held || clock() - held.updatedAt > TTL_MS) return [];
  return [...held.forecasts];
}

/**
 * A spoken/typed advisory line for a forecast. ALWAYS carries the two framings that keep it
 * lawful and honest: it is a model FORECAST, and it is NOT financial advice. A forecast never
 * tells the operator to buy or sell.
 */
export function forecastAdvisoryLine(f: KronosForecast | null | undefined): string {
  if (!isUsableForecast(f)) return 'I have no current Kronos forecast for that symbol.';
  const symbol = f.symbol.trim().toUpperCase();
  const move = `${f.pctMove >= 0 ? '+' : ''}${f.pctMove}%`;
  const conf = `${Math.round(f.confidence * 100)}%`;
  return `Kronos forecasts ${symbol} ${f.direction} ${move} over ${f.horizon} (from ${f.closeNow} to ~${f.closePred}), model confidence ${conf}. This is a model forecast, not financial advice, and not a trade — you decide.`;
}
