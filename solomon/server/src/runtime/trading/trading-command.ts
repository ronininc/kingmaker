// TRADING COMMAND — "trade", "stop trading", "how's trading" → the trading autopilot. Pure classifier + a planner.
//
// Operator, 2026-10-06: "eventually i want to tell it to trade and forget about it." Conservative, because this sits in
// front of the router and a false positive steals the turn: only explicit trading phrases are claimed ("trade" alone,
// "start trading", "trading autopilot on", "stop trading", "trading status"). "Trade show", "trade-in", "what's a trade
// war" and anything else falls through.
//   • ON is real money: only a principal that can authorize (the owner's verified voice or console) gets it; anyone
//     else hears the owner-only line and nothing changes.
//   • OFF is never gated: anyone may stop trading.
//   • STATUS is the owner's private business: owner only, like the status brief.

export type TradingIntent = 'TRADE_ON' | 'TRADE_OFF' | 'TRADE_STATUS';
export interface TradingCommand { intent: TradingIntent; matched: string }

const OFF_RE = /^\s*(?:(?:please|solomon|hey solomon)[, ]+)*(?:stop|halt|pause|kill|end|turn off|switch off|shut off|shut down)\s+(?:all\s+|the\s+)?(?:trading|the trading autopilot|trading autopilot|the trader|auto[- ]?trading)\b[\s.!]*$/i;
const ON_RE = /^\s*(?:(?:please|solomon|hey solomon|ok|okay)[, ]+)*(?:(?:start|begin|resume|turn on|switch on)\s+(?:the\s+)?(?:trading(?:\s+autopilot)?|auto[- ]?trading)|trading autopilot on|trade(?:\s+and\s+forget(?:\s+about\s+it)?)?|go\s+trade|start\s+trading\s+and\s+forget(?:\s+about\s+it)?)\b[\s.!]*$/i;
const STATUS_RE = /^\s*(?:(?:solomon|hey solomon)[, ]+)?(?:how(?:'s| is)\s+(?:the\s+)?trading(?:\s+going)?|trading\s+status|status\s+of\s+(?:the\s+)?trading|is\s+(?:the\s+)?trading\s+(?:on|running|working))\b[\s.?!]*$/i;

export function parseTradingCommand(transcript: string): TradingCommand | null {
  const t = String(transcript ?? '').trim();
  if (!t || t.length > 80) return null;
  if (OFF_RE.test(t)) return { intent: 'TRADE_OFF', matched: 'stop trading' };
  if (STATUS_RE.test(t)) return { intent: 'TRADE_STATUS', matched: 'trading status' };
  if (ON_RE.test(t)) return { intent: 'TRADE_ON', matched: 'start trading' };
  return null;
}

export interface TradingSpokenStatus { verdict: string; summary: string; fixes: string[] }

/** What Solomon says back. One or two of the open fixes, never a wall of text. */
export function spokenTradingStatus(intent: TradingIntent, s: TradingSpokenStatus): string {
  const fixes = s.fixes.slice(0, 2).join(' ');
  const more = s.fixes.length > 2 ? ` (${s.fixes.length - 2} more on the board.)` : '';
  if (intent === 'TRADE_OFF') return 'Trading is off. Kronos is stopped and the Robinhood desk places nothing new; it still settles anything it left open.';
  if (intent === 'TRADE_ON') return `Trading autopilot is on. ${s.summary}${fixes ? ` To finish: ${fixes}${more}` : ''}`;
  return `${s.summary}${fixes ? ` Open items: ${fixes}${more}` : ' Nothing is blocking it.'}`;
}

/** Who may do what: ON needs the owner (a principal that can authorize, or a ROOT session) and never an unverified
 *  voice; STATUS also opens to an owner-surface session (ROOT/OPERATOR); OFF is anyone's. */
export function tradingAllowed(intent: TradingIntent, who: { unverifiedVoice: boolean; canAuthorize: boolean; sessionRole: string | null | undefined }): boolean {
  if (intent === 'TRADE_OFF') return true;
  if (who.unverifiedVoice) return false;
  if (who.canAuthorize || who.sessionRole === 'ROOT') return true;
  return intent === 'TRADE_STATUS' && who.sessionRole === 'OPERATOR';
}

export const TRADING_OWNER_ONLY_LINE = 'Trading is the owner\'s call. I can switch it on only for the owner\'s verified voice or console.';
