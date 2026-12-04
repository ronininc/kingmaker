// SOLOMON PULLS FORECASTS FROM THE CRM — IT IS NOT WRITTEN TO.
//
// The relay pushes forecasts to the CRM (single source of truth). Solomon reads them from the CRM it
// is bound to and holds them for the market-forecast lane. These checks pin: the snake_case CRM shape
// maps correctly to the advisory KronosForecast; an inert CRM (no token) or a CRM error yields 0 and
// an empty store — never a throw into a turn; and the stale-refresh only calls the CRM when the store
// has nothing fresh, so the held-store TTL is the cache.

import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtempSync } from 'node:fs';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-crmpull-')), 'data');

import { RoninCrm, type McpToolCaller, type RoninMarketForecast } from '../../server/src/runtime/ronin-crm-mcp.js';
import { pullMarketForecasts, refreshMarketForecastsIfStale, roninForecastToKronos } from '../../server/src/runtime/trading/crm-market-forecast-pull.js';
import { heldForecast, heldForecasts, __resetForecastStore } from '../../server/src/runtime/trading/kronos-forecast-adapter.js';

let pass = 0; let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); if (ok) pass++;
}

const CRM_BTC: RoninMarketForecast = {
  symbol: 'BTC', asset_class: 'crypto', horizon: '24h', model: 'kronos',
  direction: 'up', pct_move: 3.4, confidence: 0.72, close_now: 61000, close_pred: 63074,
};
const CRM_ETH: RoninMarketForecast = { ...CRM_BTC, symbol: 'ETH', direction: 'down', pct_move: -1.8, close_now: 2400, close_pred: 2357 };

/** A RoninCrm whose MCP caller returns a fixed market_forecasts result (or throws). */
function fakeCrm(result: { forecasts: RoninMarketForecast[] } | Error): RoninCrm {
  const caller: McpToolCaller = {
    callTool: async (tool: string) => {
      if (result instanceof Error) throw result;
      if (tool === 'market_forecasts') return { ok: true, isError: false, result: { structuredContent: result } } as any;
      return { ok: true, isError: false, result: { structuredContent: {} } } as any;
    },
  };
  return new RoninCrm(caller);
}

async function main(): Promise<void> {
  console.log('\n=== CRM MARKET FORECAST PULL ===\n');

  // ── Mapping: snake_case CRM shape → advisory KronosForecast ──────────────────
  const k = roninForecastToKronos(CRM_BTC);
  check('CMP-01', k.symbol === 'BTC' && k.assetClass === 'crypto' && k.pctMove === 3.4 && k.closeNow === 61000 && k.closePred === 63074,
    'the CRM snake_case forecast maps field-for-field to KronosForecast');

  // ── Pull ingests into the held store ────────────────────────────────────────
  __resetForecastStore();
  const n = await pullMarketForecasts('primary', { resolveCrm: () => fakeCrm({ forecasts: [CRM_BTC, CRM_ETH] }) });
  check('CMP-02', n === 2 && heldForecast('primary', 'BTC')?.closePred === 63074 && heldForecasts('primary').length === 2,
    'a pull ingests the CRM forecasts and they are retrievable from the held store');

  // ── Inert CRM (no token) → 0, empty store, no throw ─────────────────────────
  __resetForecastStore();
  const inert = await pullMarketForecasts('primary', { resolveCrm: () => null });
  check('CMP-03', inert === 0 && heldForecasts('primary').length === 0,
    'an inert CRM pulls nothing — the store stays empty and the lane will say "none held"');

  // ── A CRM error is swallowed → 0, never thrown into a turn ───────────────────
  __resetForecastStore();
  let threw = false;
  const errN = await pullMarketForecasts('primary', { resolveCrm: () => fakeCrm(new Error('mcp 500')) }).catch(() => { threw = true; return -1; });
  check('CMP-04', errN === 0 && threw === false && heldForecasts('primary').length === 0,
    'a CRM error yields 0 and never throws into the turn');

  // ── An un-upgraded CRM (no forecast tool → empty list) → 0 ───────────────────
  __resetForecastStore();
  const empty = await pullMarketForecasts('primary', { resolveCrm: () => fakeCrm({ forecasts: [] }) });
  check('CMP-05', empty === 0 && heldForecasts('primary').length === 0,
    'a CRM with no forecasts held degrades to "none", not an error');

  // ── refreshIfStale pulls only when the store is empty (TTL is the cache) ─────
  __resetForecastStore();
  let calls = 0;
  const counting = () => { calls++; return fakeCrm({ forecasts: [CRM_BTC] }); };
  await refreshMarketForecastsIfStale('primary', { resolveCrm: counting }); // empty → pulls
  await refreshMarketForecastsIfStale('primary', { resolveCrm: counting }); // fresh → no pull
  check('CMP-06', calls === 1 && heldForecasts('primary').length === 1,
    'refresh pulls once to warm the store, then serves from it without hitting the CRM again');

  console.log(`\n=== CRM MARKET FORECAST PULL: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
