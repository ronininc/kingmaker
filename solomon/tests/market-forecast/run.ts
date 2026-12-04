// A FORECAST QUESTION IS ANSWERED FROM HELD ADVISORY CONTEXT — NEVER FABRICATED, NEVER A TRADE.
//
// The market-forecast lane lets the operator ask "what's the Kronos forecast on BTC" and hear the
// held advisory line back. These checks pin two things: the classifier is CONSERVATIVE (a pre-router
// interceptor that steals a turn is the hijack this session has already fixed twice), and every
// answer the planner speaks is either the governed advisory line (forecast + not-advice, never
// buy/sell) or an honest "I don't hold that" — a forecast is never invented, and the lane cannot
// place a trade because it only reads the store.

import {
  classifyMarketForecastCommand, extractForecastSymbol, isMarketForecastQuery,
} from '../../server/src/runtime/trading/market-forecast-command.js';
import { planMarketForecastTurn } from '../../server/src/runtime/trading/market-forecast-turn.js';
import type { KronosForecast } from '../../server/src/runtime/trading/kronos-forecast-adapter.js';

let pass = 0; let planned = 0;
function check(id: string, ok: boolean, detail: string): void {
  planned++; console.log(`  ${ok ? 'PASS' : 'FAIL'} ${id} ${detail}`); if (ok) pass++;
}

const BTC: KronosForecast = {
  symbol: 'BTC', assetClass: 'crypto', direction: 'up', pctMove: 3.4, confidence: 0.72,
  closeNow: 61000, closePred: 63074, horizon: '24h', model: 'kronos',
};
const ETH: KronosForecast = { ...BTC, symbol: 'ETH', direction: 'down', pctMove: -1.8, closeNow: 2400, closePred: 2357 };

// A store stub so the planner is provable without ingesting anything.
const heldMap = new Map<string, KronosForecast>([['BTC', BTC], ['ETH', ETH]]);
const deps = {
  tenantId: 'primary',
  held: ((_t: string, s: string) => heldMap.get(s.toUpperCase()) ?? null),
  heldAll: ((_t: string) => [...heldMap.values()]),
};
const emptyDeps = { tenantId: 'primary', held: () => null, heldAll: () => [] as KronosForecast[] };

async function main(): Promise<void> {
  console.log('\n=== MARKET FORECAST LANE ===\n');

  // ── The classifier recognises real forecast questions ───────────────────────
  check('MFQ-01', classifyMarketForecastCommand('what\'s the Kronos forecast on BTC').intent === 'FORECAST_QUERY'
    && classifyMarketForecastCommand('what\'s the Kronos forecast on BTC').symbol === 'BTC',
    'an explicit forecast question names the symbol');
  check('MFQ-02', classifyMarketForecastCommand('what is the forecast for bitcoin').symbol === 'BTC',
    'a spoken coin name maps to its ticker');
  check('MFQ-03', classifyMarketForecastCommand('where is $TSLA headed').symbol === 'TSLA',
    'a $TICKER and a "where is X headed" phrasing are recognised');
  check('MFQ-04', classifyMarketForecastCommand('give me the outlook on NVDA').symbol === 'NVDA',
    'a bare ticker adjacent to forecast language is a symbol');

  // ── CONSERVATIVE: ordinary talk is NOT a forecast query ─────────────────────
  for (const t of [
    'what is the weather forecast tomorrow',   // forecast, but no symbol
    'how is the market doing today',           // market, but no symbol/anchor
    'predict what he will say in the meeting',  // predict, no symbol
    'what is the capital of France',
    'the CEO gave an outlook for the USA',     // outlook + uppercase, but only stopwords
    'design a poster for the trading desk',
  ]) {
    check('MFQ-05', isMarketForecastQuery(t) === false, `not a forecast query: "${t}"`);
  }

  // ── Symbol extraction ───────────────────────────────────────────────────────
  check('MFQ-06', extractForecastSymbol('forecast on $aapl please') === 'AAPL', '$ticker wins and upper-cases');
  check('MFQ-07', extractForecastSymbol('the outlook for ethereum') === 'ETH', 'a known name resolves');
  check('MFQ-08', extractForecastSymbol('what is the forecast') === null, 'no symbol means none');
  check('MFQ-09', extractForecastSymbol('is the CEO OK with AI') === null, 'stopword-shaped tokens are not symbols');

  // ── PLANNER: a held symbol speaks the governed advisory line ────────────────
  const btcPlan = planMarketForecastTurn('what\'s the Kronos forecast on BTC', deps);
  check('MFQ-10', btcPlan.handled && /forecast/i.test(btcPlan.spoken ?? '') && /not financial advice/i.test(btcPlan.spoken ?? ''),
    'a held forecast is spoken as a forecast and framed as not advice');
  check('MFQ-11', !/\b(buy|sell|you should|i recommend)\b/i.test(btcPlan.spoken ?? ''),
    'the answer never tells the operator to buy or sell');
  check('MFQ-12', /BTC/.test(btcPlan.spoken ?? '') && /63074|63,074/.test(btcPlan.spoken ?? ''),
    'the answer carries the symbol and the predicted level');

  // ── PLANNER: a symbol not held is answered honestly, never invented ─────────
  const dogePlan = planMarketForecastTurn('forecast on DOGE', deps);
  check('MFQ-13', dogePlan.handled && /no current Kronos forecast for DOGE/i.test(dogePlan.spoken ?? ''),
    'a symbol not held is said plainly');
  check('MFQ-14', /BTC, ETH|ETH, BTC/.test(dogePlan.spoken ?? ''),
    'and the answer names what IS held, so the operator can ask about the watchlist');

  // ── PLANNER: no symbol asks which one, listing the watchlist ────────────────
  const noSym = planMarketForecastTurn('what does kronos forecast', deps);
  check('MFQ-15', noSym.handled && /which symbol/i.test(noSym.spoken ?? '') && /BTC/.test(noSym.spoken ?? ''),
    'a forecast question with no symbol asks which one and lists the held symbols');

  // ── PLANNER: an empty store is honest ───────────────────────────────────────
  const empty = planMarketForecastTurn('what\'s the Kronos forecast on BTC', emptyDeps);
  check('MFQ-16', empty.handled && /no current Kronos forecast for BTC/i.test(empty.spoken ?? ''),
    'with nothing held, a specific symbol is answered "none held", never faked');
  const emptyNoSym = planMarketForecastTurn('what does kronos forecast', emptyDeps);
  check('MFQ-17', emptyNoSym.handled && /no current Kronos forecasts held|run the relay/i.test(emptyNoSym.spoken ?? ''),
    'with nothing held and no symbol, it says so and points at the relay');

  // ── Non-forecast turns are not claimed ──────────────────────────────────────
  check('MFQ-18', planMarketForecastTurn('what happened in AI this week', deps).handled === false,
    'a non-forecast turn is not claimed — the router keeps it');

  console.log(`\n=== MARKET FORECAST LANE: ${pass}/${planned} passed ===\n`);
  if (pass !== planned) { console.error(`INCOMPLETE: ${pass}/${planned}`); process.exit(1); }
}

main().catch((e) => { console.error(e); process.exit(1); });
