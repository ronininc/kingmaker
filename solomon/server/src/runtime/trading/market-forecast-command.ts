// ── MARKET-FORECAST COMMAND CLASSIFIER — "what's the forecast on BTC" → an intent ──
//
// Turns a spoken/typed question about a Kronos forecast into a typed intent the turn can answer
// from the held-forecast store. Pure and deterministic: it decides WHAT was asked and for which
// symbol; it reads no store and speaks nothing.
//
// CONSERVATIVE BY CONSTRUCTION, because this is a pre-router interceptor and a false positive
// steals the turn — the same lesson the credential-login and security-scan lanes already paid for
// this session. A forecast query must carry BOTH a market-forecast anchor AND a symbol. "What's
// the weather forecast", "how's the market", "predict what he'll say" — none name a tradable
// symbol, so none are claimed. A bare "kronos forecast" with no symbol is recognised only so the
// planner can ask which symbol; it never guesses one.

export type MarketForecastIntent = 'FORECAST_QUERY' | 'NOT_A_FORECAST_QUERY';

export interface MarketForecastCommand {
  intent: MarketForecastIntent;
  /** The symbol asked about, normalised to the store's uppercased key, or null. */
  symbol: string | null;
  /** The pattern that matched, for the audit line — never a bare boolean. */
  matched: string | null;
}

const NOT: MarketForecastCommand = { intent: 'NOT_A_FORECAST_QUERY', symbol: null, matched: null };

// A market-forecast anchor: a forecast/outlook word, OR the model's own name, OR a "where is X
// headed / going to do" phrasing. Deliberately excludes bare "predict" without a market word, and
// "weather forecast" is filtered below because it carries no symbol.
const FORECAST_ANCHOR_RE = /\b(?:kronos|forecast|forecasts|forecasted|outlook|price target|prediction|predicted|projection)\b|\bwhere (?:is|are|will|'?s)\b[^.?!]{0,40}\b(?:head(?:ed|ing)?|go(?:ing)?|move|trend)\b/i;

// Common spoken names → the ticker the relay stores by. Extend as the watchlist grows; an unknown
// name simply falls through to ticker extraction, and an unknown ticker resolves to "none held".
const NAME_TO_SYMBOL: Record<string, string> = {
  bitcoin: 'BTC', btc: 'BTC', ethereum: 'ETH', eth: 'ETH', solana: 'SOL', sol: 'SOL',
  dogecoin: 'DOGE', doge: 'DOGE', cardano: 'ADA', ada: 'ADA', ripple: 'XRP', xrp: 'XRP',
  apple: 'AAPL', tesla: 'TSLA', nvidia: 'NVDA', microsoft: 'MSFT', amazon: 'AMZN',
  google: 'GOOGL', alphabet: 'GOOGL', meta: 'META', netflix: 'NFLX',
};

// Words that LOOK like tickers (2–5 uppercase letters) but are ordinary English or acronyms we must
// never treat as a symbol. Keeps "what's the KRONOS FORECAST" or "the CEO" from minting a symbol.
const TICKER_STOPWORDS = new Set([
  'A', 'I', 'AN', 'AND', 'THE', 'FOR', 'OR', 'BUT', 'NOT', 'YOU', 'ARE', 'WAS', 'CEO', 'CFO',
  'USA', 'US', 'AI', 'ML', 'API', 'URL', 'OK', 'BTW', 'FYI', 'KRONOS', 'BUY', 'SELL', 'USD',
]);

/**
 * Pull the symbol a forecast question names, normalised to the store's uppercased key, or null.
 * Order: an explicit $TICKER, then a known spoken name, then a bare ticker-shaped token adjacent to
 * the forecast language. Narrow on purpose — a spurious symbol resolves to "none held", never harm.
 */
export function extractForecastSymbol(text: string): string | null {
  const s = String(text ?? '');

  // 1) $TICKER is unambiguous.
  const dollar = s.match(/\$([A-Za-z]{1,5})\b/);
  if (dollar) return dollar[1].toUpperCase();

  // 2) A known spoken name anywhere in the text.
  for (const word of s.toLowerCase().match(/[a-z]+/g) ?? []) {
    if (NAME_TO_SYMBOL[word]) return NAME_TO_SYMBOL[word];
  }

  // 3) A bare uppercase ticker-shaped token that is not a stopword.
  for (const tok of s.match(/\b[A-Z]{2,5}\b/g) ?? []) {
    if (!TICKER_STOPWORDS.has(tok)) return tok;
  }
  return null;
}

/**
 * Classify a transcript. Returns NOT_A_FORECAST_QUERY unless it carries a forecast anchor — so the
 * router keeps every other turn. A recognised query may still have symbol === null, so the planner
 * can ask which symbol rather than the classifier guessing one.
 */
export function classifyMarketForecastCommand(transcript: string): MarketForecastCommand {
  const text = String(transcript ?? '').trim();
  if (text.length < 4) return NOT;
  if (!FORECAST_ANCHOR_RE.test(text)) return NOT;
  // "weather forecast" and kin carry no symbol; they fall out here with symbol === null AND no
  // market context. We only claim the turn when a symbol is present OR the model is named by name.
  const symbol = extractForecastSymbol(text);
  const namesKronos = /\bkronos\b/i.test(text);
  // "the latest market forecast in the crm" names no ticker but is plainly a market forecast — claim it so the
  // lane lists what is held (instead of "market" falling to the places lane). "weather/sales/revenue forecast"
  // carry no market context and still fall out.
  const marketContext = /\b(?:market|stocks?|tickers?|crypto|shares|equit(?:y|ies)|trading|portfolio|watch\s*list)\b/i.test(text)
    && !/\b(?:weather|sales|revenue|demand|cash\s*flow|budget)\s+forecast/i.test(text);
  if (!symbol && !namesKronos && !marketContext) return NOT;
  return { intent: 'FORECAST_QUERY', symbol, matched: FORECAST_ANCHOR_RE.source };
}

/** Convenience predicate for the turn seam. */
export function isMarketForecastQuery(transcript: string): boolean {
  return classifyMarketForecastCommand(transcript).intent === 'FORECAST_QUERY';
}
