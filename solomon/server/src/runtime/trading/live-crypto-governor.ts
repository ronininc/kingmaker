// LIVE CRYPTO GOVERNOR — the operator's money rules, enforced on Solomon's machine before every real order. Pure.
//
// Operator, 2026-10-06: "the robot only gets 50 from me ... he can bet until he [loses] 50 bucks total then he has to
// exit ... solomon is allowed to play with any profits he makes but not with my baseline and i expect him to save 50% of
// his profits for me each day ... just make damn sure i dont end up in debt."
//   • The grant is the most ever put in, and it can never be set above LIVE_GRANT_CEILING_USD in this code.
//   • Before the desk has ever been in profit, the grant trades under the red line (max loss, default the whole grant):
//     a buy is cut so that even if everything held went to zero the loss could not pass the line.
//   • From the first closed profit, the grant is LOCKED (house money): only profit not yet set aside plays, and at
//     equity ≤ grant + set aside the desk sells everything it bought.
//   • A day closed in profit sets daily_save_pct of it aside, never traded again.
//   • No debt: a buy never spends more than the account's settled buying power (less a buffer), there is no margin,
//     no short, no derivative; a sell never sells more coin than this desk bought or than the account holds free.
// The same rules run in the CRM's paper desk (moneyRules); these are checked again here, independently, because this
// side holds the key.

export const LIVE_GRANT_CEILING_USD = 50;

export interface LiveSettings {
  grantUsd: number;
  maxLossUsd: number;
  dailyLossStopUsd: number;
  perPositionMaxUsd: number;
  maxOpenPositions: number;
  houseMoney: boolean;
  dailySavePct: number;
  minOrderUsd: number;
  /** Keep this share of buying power unspent, so a quote moving between sizing and fill cannot overdraw. */
  buyingPowerBufferPct: number;
  /** Buy only what Kronos called, the live rules passed AND a real (not stub) Jev agreed with. */
  requireJev: boolean;
}

export const DEFAULT_LIVE_SETTINGS: LiveSettings = {
  grantUsd: 50, maxLossUsd: 50, dailyLossStopUsd: 10, perPositionMaxUsd: 10, maxOpenPositions: 3,
  houseMoney: true, dailySavePct: 50, minOrderUsd: 1, buyingPowerBufferPct: 2, requireJev: true,
};

/** Settings can only tighten: the grant never passes the ceiling, a line never passes the grant. */
export function validateLiveSettings(s: LiveSettings): string | null {
  const num = (v: number) => Number.isFinite(v) && v >= 0;
  if (![s.grantUsd, s.maxLossUsd, s.dailyLossStopUsd, s.perPositionMaxUsd, s.maxOpenPositions, s.dailySavePct, s.minOrderUsd, s.buyingPowerBufferPct].every(num)) return 'Every live setting must be a number ≥ 0.';
  if (typeof s.requireJev !== 'boolean' || typeof s.houseMoney !== 'boolean') return 'requireJev and houseMoney are on/off.';
  if (s.grantUsd <= 0 || s.grantUsd > LIVE_GRANT_CEILING_USD) return `The live grant must be above $0 and at most $${LIVE_GRANT_CEILING_USD}.`;
  if (s.maxLossUsd > s.grantUsd) return 'The red line cannot be larger than the grant.';
  if (s.dailyLossStopUsd > s.grantUsd) return 'The daily line cannot be larger than the grant.';
  if (s.perPositionMaxUsd > s.grantUsd) return 'A position cannot be larger than the grant (no leverage).';
  if (s.dailySavePct > 100) return 'The daily set-aside is a percentage (0–100).';
  if (s.minOrderUsd < 1) return 'The smallest order is $1.';
  if (s.buyingPowerBufferPct > 50) return 'The buying-power buffer is at most 50%.';
  return null;
}

export interface LivePosition { symbol: string; qty: number; costUsd: number; markUsd: number | null }
export interface LiveBook {
  realizedUsd: number;
  /** The highest closed P&L ever reached: above zero once means the grant is locked. */
  peakRealizedUsd: number;
  savedUsd: number;
  dayRealizedUsd: number;
  positions: LivePosition[];
  /** Dollars committed to buy orders that are still open. */
  pendingBuyUsd: number;
  pendingBuySymbols: string[];
}

const cents = (usd: number) => Math.floor(usd * 100 + 1e-9) / 100;

export interface LiveRoom {
  locked: boolean;
  equityUsd: number;
  investedUsd: number;
  capitalUsd: number;
  freeUsd: number;
  floorUsd: number | null;
  lossUsd: number;
  roomUsd: number;
}

export function liveRoom(book: LiveBook, s: LiveSettings): LiveRoom {
  const invested = book.positions.reduce((a, p) => a + p.costUsd, 0) + book.pendingBuyUsd;
  const value = book.positions.reduce((a, p) => a + (p.markUsd == null ? p.costUsd : p.markUsd), 0) + book.pendingBuyUsd;
  const equity = s.grantUsd + book.realizedUsd + (value - invested);
  const locked = s.houseMoney && book.peakRealizedUsd > 0;
  const capital = locked ? Math.max(0, book.realizedUsd - book.savedUsd) : s.grantUsd + Math.min(0, book.realizedUsd);
  const loss = s.grantUsd - equity;
  // Worst case: everything held (and every open buy) goes to zero.
  const room = s.maxLossUsd - Math.max(0, loss) - value;
  return { locked, equityUsd: equity, investedUsd: invested, capitalUsd: capital, freeUsd: Math.max(0, capital - invested), floorUsd: locked ? s.grantUsd + book.savedUsd : null, lossUsd: loss, roomUsd: room };
}

export type LiveStop = { kind: 'red_line' | 'baseline' | 'daily'; reason: string } | null;

/** A reason to sell everything this desk holds and open nothing (null when the desk may trade). */
export function liveStop(book: LiveBook, s: LiveSettings): LiveStop {
  const r = liveRoom(book, s);
  const usd = (n: number) => `$${n.toFixed(2)}`;
  if (r.lossUsd >= s.maxLossUsd) return { kind: 'red_line', reason: `RED LINE: down ${usd(r.lossUsd)} on the ${usd(s.grantUsd)} grant (line −${usd(s.maxLossUsd)}). Sell everything, stop, and wait for the owner.` };
  if (r.floorUsd != null && (book.positions.length || book.pendingBuyUsd) && r.equityUsd <= r.floorUsd) {
    return { kind: 'baseline', reason: `BASELINE: equity ${usd(r.equityUsd)} is at or under the ${usd(s.grantUsd)} grant${book.savedUsd ? ` plus ${usd(book.savedUsd)} set aside` : ''}. Solomon plays only with profits: sell everything, open nothing.` };
  }
  if (book.dayRealizedUsd <= -s.dailyLossStopUsd) return { kind: 'daily', reason: `Daily line: ${usd(book.dayRealizedUsd)} closed today (line −${usd(s.dailyLossStopUsd)}). No new buys until tomorrow.` };
  return null;
}

export type BuyDecision = { ok: true; usd: number; binding: string; reason: string } | { ok: false; reason: string };

/** How much to buy of a symbol the paper desk holds, or why not. `buyingPowerUsd` is the account's settled buying power. */
export function decideLiveBuy(book: LiveBook, s: LiveSettings, req: { symbol: string; targetUsd: number; buyingPowerUsd: number }): BuyDecision {
  const stop = liveStop(book, s);
  if (stop) return { ok: false, reason: stop.reason };
  if (book.positions.some((p) => p.symbol === req.symbol) || book.pendingBuySymbols.includes(req.symbol)) return { ok: false, reason: `already holding ${req.symbol} (no pyramiding)` };
  if (book.positions.length + book.pendingBuySymbols.length >= s.maxOpenPositions) return { ok: false, reason: `max open positions (${s.maxOpenPositions}) reached` };
  const r = liveRoom(book, s);
  const bp = Math.max(0, req.buyingPowerUsd) * (1 - s.buyingPowerBufferPct / 100);
  const caps: Array<[string, number]> = [
    ['target', req.targetUsd], ['max position', s.perPositionMaxUsd], [r.locked ? 'house money' : 'grant', r.freeUsd], ['red line', r.roomUsd], ['buying power', bp],
  ];
  let usd = Infinity;
  let binding = '';
  for (const [name, cap] of caps) if (cap < usd) { usd = cap; binding = name; }
  usd = cents(Math.max(0, usd));
  if (usd < s.minOrderUsd) {
    const why = binding === 'buying power' ? `the account's settled buying power ($${req.buyingPowerUsd.toFixed(2)}) cannot cover it — no debt`
      : binding === 'house money' ? `house money only: $${r.freeUsd.toFixed(2)} of profit is free (the grant and the set-aside are locked)`
        : binding === 'red line' ? `red line: only $${Math.max(0, r.roomUsd).toFixed(2)} of room left (everything held counted at zero)`
          : binding === 'grant' ? `the grant is fully in play ($${r.investedUsd.toFixed(2)} out)` : `${binding} is under the $${s.minOrderUsd} minimum`;
    return { ok: false, reason: why };
  }
  return { ok: true, usd, binding, reason: `buy ${req.symbol} $${usd.toFixed(2)} (bound by ${binding})` };
}

/** How much coin a sell may carry: never more than this desk bought and never more than the account holds free. */
export function sellQuantity(ledgerQty: number, availableQty: number, assetIncrement: number): number {
  const q = Math.max(0, Math.min(ledgerQty, availableQty));
  if (!(assetIncrement > 0)) return q;
  return Math.floor(q / assetIncrement + 1e-9) * assetIncrement;
}

/** The day's set-aside: pct of the day's closed profit, never more than the unsaved profit above the grant. */
export function dailySave(dayRealizedUsd: number, realizedUsd: number, savedUsd: number, pct: number): number {
  if (dayRealizedUsd <= 0 || pct <= 0) return 0;
  return cents((Math.min(dayRealizedUsd, Math.max(0, realizedUsd - savedUsd)) * Math.min(100, pct)) / 100);
}
