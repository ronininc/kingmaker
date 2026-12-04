// A KRONOS FORECAST IS ADVISORY CONTEXT, NEVER CERTIFIED EVIDENCE FOR A TRADE.
//
// Kronos forecasts OHLCV candlesticks; the relay runs it and Solomon's trading vertical can
// reason over the result. These checks defend the one decision that keeps that safe: a forecast
// is a PREDICTION, so it enters as UNVERIFIED and the vertical — which promotes only VERIFIED
// observations to trade-idea evidence — can never turn a model's guess into a BUY/SELL. The
// current price it read IS a fact and enters VERIFIED. Proven not by inspecting the adapter but
// by running the forecast through the real runTradingAnalysis and checking what it did with it.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
// Resolve from THIS file, not cwd: run-all runs suites from server/, where a cwd-relative
// 'server/…' path became server/server/… and the suite could not find its own sources.
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
import { readFileSync } from 'node:fs';
process.env.NODE_ENV = 'test';
process.env.SOLOMON_DATA_DIR = join(mkdtempSync(join(tmpdir(), 'solomon-kronos-')), 'data');

import {
  kronosForecastToObservations, kronosForecastsToObservations, isUsableForecast, mapAssetClass,
  ingestKronosForecasts, heldForecast, heldForecasts, forecastAdvisoryLine,
  __resetForecastStore, __setForecastClock, type KronosForecast,
} from '../../server/src/runtime/trading/kronos-forecast-adapter.js';
import { runTradingAnalysis } from '../../server/src/runtime/trading/trading-vertical.js';

let pass = 0; let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); if (ok) pass++;
}

const BTC: KronosForecast = {
  symbol: 'btc', assetClass: 'crypto', direction: 'up', pctMove: 3.4, confidence: 0.72,
  closeNow: 61000, closePred: 63074, horizon: '24h', model: 'kronos',
};

async function main(): Promise<void> {
  console.log('\n=== KRONOS FORECAST ADAPTER ===\n');
  __resetForecastStore();

  // ── The split: current price VERIFIED, forecast UNVERIFIED ──────────────────
  const obs = kronosForecastToObservations(BTC);
  const spot = obs.find((o) => o.metricKey === 'BTC.price.now');
  const fcastClose = obs.find((o) => o.metricKey.startsWith('BTC.price.forecast'));
  const fcastMove = obs.find((o) => o.metricKey.startsWith('BTC.return.forecast'));

  check('KFA-01', spot?.state === 'VERIFIED' && spot?.value === 61000,
    'the current price is a VERIFIED fact — it is what the relay actually read');
  check('KFA-02', fcastClose?.state === 'UNVERIFIED' && fcastMove?.state === 'UNVERIFIED',
    'the predicted close AND the predicted move are both UNVERIFIED — they are a model guess');
  check('KFA-03', obs.every((o) => o.symbol === 'BTC') && spot?.assetClass === 'CRYPTO',
    'symbol is normalised and the asset class mapped');

  // ── THE LOAD-BEARING PROOF: run it through the REAL vertical ────────────────
  // A forecast must never become trade-idea evidence. Feed a big, confident UP forecast in and
  // confirm the analysis treats it as an unknown, not as a reason to trade.
  const analysis = runTradingAnalysis({
    tenantId: 'primary', userId: 'operator', runId: 'r1', accessMode: 'FULL' as any,
    observations: obs, objective: 'watch BTC',
  }, { ledgerAppend: (() => 'test-ledger-id') as any });
  check('KFA-04', analysis.executed === false && analysis.releaseState === 'DRAFT',
    'the analysis never executes — it is a draft, always');
  check('KFA-05', analysis.verifiedMetricCount === 1,
    `only the current price counts as verified (${analysis.verifiedMetricCount}), not the forecast`);
  check('KFA-06', analysis.unverifiedMetricKeys.some((k) => k.includes('forecast')),
    'the forecast metrics are surfaced as UNVERIFIED, visible but not certified');
  const forecastIsEvidence = analysis.ideas.some((idea) =>
    idea.evidenceMetricKeys.some((k) => k.includes('forecast')));
  check('KFA-07', forecastIsEvidence === false,
    'NO trade idea rests on a forecast metric — a prediction cannot manufacture a trade');

  // ── Honest input handling ───────────────────────────────────────────────────
  check('KFA-08', kronosForecastToObservations({ ...BTC, closeNow: 0 } as KronosForecast).length === 0
    && !isUsableForecast({ ...BTC, direction: 'sideways' } as any),
    'a forecast with no real price or an unknown direction is dropped, not faked');
  check('KFA-09', mapAssetClass('stock') === 'EQUITY' && mapAssetClass('nonsense') === 'OTHER',
    'asset classes map, and an unknown one is OTHER rather than a guess');
  check('KFA-10', kronosForecastsToObservations([BTC, { ...BTC, symbol: '' } as KronosForecast]).length === 3,
    'a batch keeps the usable forecasts and silently drops the unusable');

  // ── The advisory store ──────────────────────────────────────────────────────
  __resetForecastStore();
  const eth: KronosForecast = { ...BTC, symbol: 'ETH', direction: 'down', pctMove: -1.8, closeNow: 2400, closePred: 2357 };
  check('KFA-11', ingestKronosForecasts('primary', [BTC, eth]) === 2,
    'a watchlist push is ingested and counted');
  check('KFA-12', heldForecast('primary', 'btc')?.closePred === 63074 && heldForecasts('primary').length === 2,
    'a held forecast is retrievable by symbol, case-insensitively');
  check('KFA-13', heldForecast('other-tenant', 'BTC') === null,
    'forecasts are per-tenant — another tenant sees none');

  // Stale forecasts are dropped, never served.
  let now = 1_000_000;
  __setForecastClock(() => now);
  ingestKronosForecasts('primary', [BTC]);
  now += 7 * 60 * 60 * 1000; // > 6h TTL
  check('KFA-14', heldForecast('primary', 'BTC') === null && heldForecasts('primary').length === 0,
    'a forecast older than the TTL is stale and not served');
  __setForecastClock(() => Date.now());

  // ── The advisory line ALWAYS says forecast + not-advice ─────────────────────
  const line = forecastAdvisoryLine(BTC);
  check('KFA-15', /forecast/i.test(line) && /not financial advice/i.test(line) && /you decide/i.test(line),
    'the spoken line frames it as a forecast and not advice, and hands the decision to the operator');
  check('KFA-16', !/\b(buy|sell|you should|i recommend)\b/i.test(line),
    'the line never tells the operator to buy or sell');
  check('KFA-17', /no current Kronos forecast/i.test(forecastAdvisoryLine(null)),
    'no forecast is said plainly, never invented');

  // ── THE MONEY FIREWALL, structural ──────────────────────────────────────────
  // The adapter must be unable to move money: it imports nothing that places an order.
  const src = readFileSync(join(REPO_ROOT, 'server/src/runtime/trading/kronos-forecast-adapter.ts'), 'utf8');
  check('KFA-18', !/planBrokerageOrder|placeOrder|executeOrder|BrokerageOrderRequest/.test(src.replace(/\/\/[^\n]*/g, '')),
    'the adapter imports and calls nothing that places an order — a forecast has no path to money through it');

  console.log(`\n=== KRONOS FORECAST ADAPTER: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
