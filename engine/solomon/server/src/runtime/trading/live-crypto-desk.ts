// LIVE CRYPTO DESK — Solomon's $50 Robinhood pilot. OFF until the owner says otherwise, in his own words.
//
// The brain stays the CRM's PAPER copy desk (Kronos forecasts, the judge, the red line, the money rules). This desk only
// MIRRORS its crypto positions onto the owner's Robinhood account, sized down to the live grant and checked again by the
// live governor (live-crypto-governor.ts) before every order. Reconciliation, not event replay: each pass compares what
// the paper desk holds with what this desk bought, buys what is missing (if the governor allows) and sells what the paper
// desk let go — so a missed pass never doubles an order.
//
// Modes (live-crypto-ledger, latest 'mode' row; default OFF):
//   off      nothing runs.
//   dry-run  reads the real account and quotes and records the PLAN (what it would buy and sell); places nothing.
//   live     places LIMIT orders. Only reachable when: the keys are sealed (private key in Solomon's vault, API key
//            attached), a read-only verify answered from Robinhood in the last 24 h, the settings are valid, and the
//            owner typed the exact confirmation ("GO LIVE WITH $50").
//   halted   the red line was hit, or an order's outcome was unknown: everything this desk held was sold (red line) and
//            nothing more happens until the owner sets the mode again.
// Owner-only taps live in routes/live-trading.ts. Nothing here ever deposits, withdraws or borrows: the client has no
// such call.

import { randomUUID } from 'node:crypto';

import { getCredentialForInjection, listCredentialMetadata, storeCredential } from '../../storage/credentials-vault.js';
import { logger } from '../../utils/logging.js';
import { resolveRoninCrm, roninCrmOwnerTenant } from '../ronin-crm-mcp.js';
import { RobinhoodApiError, RobinhoodCryptoClient, generateRobinhoodKeypair, publicKeyFromSeed, type RobinhoodHolding, type RobinhoodKeys, type RobinhoodTradingPair } from './robinhood-crypto-client.js';
import { DEFAULT_LIVE_SETTINGS, dailySave, decideLiveBuy, liveRoom, liveStop, sellQuantity, validateLiveSettings, type LiveSettings } from './live-crypto-governor.js';
import { LiveCryptoLedger, type LiveMode } from './live-crypto-ledger.js';

export const ROBINHOOD_VAULT_SERVICE = 'robinhood-crypto';
const VAULT_ACCOUNT = 'primary';
const VERIFY_FRESH_S = 24 * 60 * 60;
const STALE_ORDER_S = 10 * 60;
const LIMIT_SLIP = 0.005;
/** The role a CRM declares on the tool that returns its paper desk (Solomon goes into CRMs agnostically). */
export const PAPER_DESK_ROLE = 'trading.paper_desk';

export const liveConfirmPhrase = (s: LiveSettings) => `GO LIVE WITH $${s.grantUsd}`;

let shared: LiveCryptoLedger | null = null;
/** The one ledger every writer in this process shares (two instances would fork the hash chain). */
export function sharedLiveLedger(): LiveCryptoLedger { return (shared ??= new LiveCryptoLedger()); }
const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

export function dayIn(tz: string, unix: number): string {
  try { return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(unix * 1000)); }
  catch { return new Date(unix * 1000).toISOString().slice(0, 10); }
}

// ── keys (sealed in the credentials vault; never in a turn, a log, the ledger or a response) ─────────────────────────
interface SealedKeys { privateSeedB64: string; apiKey: string }

export interface KeyStore {
  read(purpose: string): SealedKeys | null;
  write(keys: SealedKeys): void;
  present(): boolean;
}

export const vaultKeyStore: KeyStore = {
  present: () => {
    try { return listCredentialMetadata(ROBINHOOD_VAULT_SERVICE).some((m) => m.account === VAULT_ACCOUNT && !m.revokedAt); } catch { return false; }
  },
  read: (purpose) => {
    if (!vaultKeyStore.present()) return null;
    const c = getCredentialForInjection({ service: ROBINHOOD_VAULT_SERVICE, account: VAULT_ACCOUNT, actorId: 'live-crypto-desk', purpose });
    try { const k = JSON.parse(c.secret) as SealedKeys; return typeof k.privateSeedB64 === 'string' ? { privateSeedB64: k.privateSeedB64, apiKey: String(k.apiKey ?? '') } : null; } catch { return null; }
  },
  write: (keys) => {
    storeCredential({ service: ROBINHOOD_VAULT_SERVICE, account: VAULT_ACCOUNT, displayName: 'Robinhood Crypto (Solomon live desk)', username: 'solomon-ed25519', secret: JSON.stringify(keys), secretKind: 'api_key', loginUrl: 'https://robinhood.com/account/crypto', metadata: { publicKeyB64: publicKeyFromSeed(keys.privateSeedB64), apiKeySet: Boolean(keys.apiKey) } });
  },
};

/** Step 1 of the owner's setup: a fresh keypair. The private half is sealed; the public half is what he registers. */
export function createRobinhoodKeys(ledger: LiveCryptoLedger, store: KeyStore, actor: string, replace = false): { ok: true; publicKeyB64: string } | { ok: false; error: string } {
  if (store.present() && !replace) return { ok: false, error: 'Keys already exist. Say "replace" to make new ones (the old public key must then be removed in Robinhood).' };
  if (ledger.mode() === 'live') return { ok: false, error: 'Turn the live desk off before replacing its keys.' };
  const pair = generateRobinhoodKeypair();
  store.write({ privateSeedB64: pair.privateSeedB64, apiKey: '' });
  ledger.append({ kind: 'keys', publicKeyB64: pair.publicKeyB64, apiKeySet: false, actor });
  return { ok: true, publicKeyB64: pair.publicKeyB64 };
}

/** Step 2: the API key Robinhood shows after the public key is registered (entered through the owner's own screen). */
export function attachRobinhoodApiKey(ledger: LiveCryptoLedger, store: KeyStore, actor: string, apiKey: string): { ok: true } | { ok: false; error: string } {
  const key = String(apiKey ?? '').trim();
  if (!/^[A-Za-z0-9_-]{8,200}$/.test(key)) return { ok: false, error: 'That does not look like a Robinhood API key.' };
  const sealed = store.read('robinhood: attach the API key');
  if (!sealed) return { ok: false, error: 'Make the keypair first.' };
  store.write({ privateSeedB64: sealed.privateSeedB64, apiKey: key });
  ledger.append({ kind: 'keys', publicKeyB64: publicKeyFromSeed(sealed.privateSeedB64), apiKeySet: true, actor });
  return { ok: true };
}

export function liveSettings(ledger: LiveCryptoLedger): LiveSettings {
  // Settings saved before a field existed take its default (requireJev arrived after the first ledgers).
  return { ...DEFAULT_LIVE_SETTINGS, ...(ledger.latest('settings')?.settings ?? {}) };
}

export function setLiveSettings(ledger: LiveCryptoLedger, actor: string, next: Partial<LiveSettings>): { ok: true; settings: LiveSettings } | { ok: false; error: string } {
  const merged = { ...liveSettings(ledger), ...next };
  const bad = validateLiveSettings(merged);
  if (bad) return { ok: false, error: bad };
  ledger.append({ kind: 'settings', settings: merged, actor });
  return { ok: true, settings: merged };
}

export interface LiveDeskDeps {
  ledger: LiveCryptoLedger;
  keys: KeyStore;
  fetch?: typeof fetch;
  host?: string;
  /** Unix seconds. */
  now?: () => number;
  tz?: string;
  uuid?: () => string;
  /** The paper desk's crypto positions (null when no CRM offers one). */
  paper?: () => Promise<PaperDeskSnapshot | null>;
}

function client(deps: LiveDeskDeps, keys: RobinhoodKeys): RobinhoodCryptoClient {
  return new RobinhoodCryptoClient({ keys: () => keys, fetch: deps.fetch, host: deps.host, now: deps.now });
}

/** Read-only proof that the keys and the endpoints work against the owner's real account. Places nothing. */
export async function verifyRobinhood(deps: LiveDeskDeps, actor: string): Promise<{ ok: boolean; buyingPowerUsd: number | null; accountStatus: string | null; error: string | null }> {
  const keys = deps.keys.read('robinhood: read-only verify');
  const record = (r: { ok: boolean; buyingPowerUsd: number | null; accountStatus: string | null; error: string | null }) => { deps.ledger.append({ kind: 'verify', ...r, actor }); return r; };
  if (!keys?.apiKey) return record({ ok: false, buyingPowerUsd: null, accountStatus: null, error: keys ? 'The API key is not attached yet.' : 'No keys yet.' });
  try {
    const c = client(deps, keys);
    const account = await c.account();
    const pair = await c.tradingPair('BTC-USD');
    const bp = num(account.buying_power);
    if (!Number.isFinite(bp) || !pair?.symbol) return record({ ok: false, buyingPowerUsd: null, accountStatus: account.status ?? null, error: 'Robinhood answered, but not in the shape this desk expects — nothing will be traded.' });
    return record({ ok: true, buyingPowerUsd: bp, accountStatus: String(account.status ?? ''), error: null });
  } catch (error) {
    return record({ ok: false, buyingPowerUsd: null, accountStatus: null, error: errText(error) });
  }
}

/** The owner's mode switch. 'live' needs keys, a fresh verify, valid settings and the exact typed confirmation. */
export function setLiveMode(deps: LiveDeskDeps, actor: string, mode: LiveMode, confirm = ''): { ok: true; mode: LiveMode } | { ok: false; error: string } {
  const now = deps.now?.() ?? Math.floor(Date.now() / 1000);
  if (mode === 'halted') return { ok: false, error: 'Only the desk halts itself.' };
  if (mode === 'live' || mode === 'dry-run') {
    const sealed = deps.keys.present();
    if (!sealed) return { ok: false, error: 'Make the keypair and attach the API key first.' };
    const v = deps.ledger.latest('verify');
    if (!v?.ok || now - v.at > VERIFY_FRESH_S) return { ok: false, error: 'Run Verify first (read-only); it must have answered from Robinhood in the last 24 hours.' };
  }
  if (mode === 'live') {
    const s = liveSettings(deps.ledger);
    const bad = validateLiveSettings(s);
    if (bad) return { ok: false, error: bad };
    if (confirm !== liveConfirmPhrase(s)) return { ok: false, error: `To go live, type exactly: ${liveConfirmPhrase(s)}` };
  }
  deps.ledger.append({ kind: 'mode', mode, actor, note: mode === 'live' ? `Live with a $${liveSettings(deps.ledger).grantUsd} grant, confirmed by ${actor}.` : `Set to ${mode} by ${actor}.`, ...(mode === 'live' ? { confirmed: true } : {}) });
  return { ok: true, mode };
}

/**
 * May the trading autopilot put the desk back to LIVE without the owner typing the phrase again? Only when the owner
 * already confirmed live, and since then the settings did not change and nothing halted the desk (a red line, an
 * anomaly or an exit always needs the owner again).
 */
export function liveResumeAllowed(ledger: LiveCryptoLedger): { ok: true; confirmedSeq: number } | { ok: false; why: string } {
  const rows = ledger.all();
  let confirmed = -1;
  for (let i = rows.length - 1; i >= 0; i -= 1) { const r = rows[i]!; if (r.kind === 'mode' && r.mode === 'live' && r.confirmed) { confirmed = i; break; } }
  if (confirmed < 0) return { ok: false, why: `the owner has not confirmed live yet (type: ${liveConfirmPhrase(liveSettings(ledger))})` };
  for (const r of rows.slice(confirmed + 1)) {
    if (r.kind === 'settings') return { ok: false, why: 'the settings changed since the owner confirmed live — confirm again' };
    if (r.kind === 'mode' && r.mode === 'halted') return { ok: false, why: `the desk halted since (${r.note}) — the owner confirms again` };
  }
  return { ok: true, confirmedSeq: rows[confirmed]!.seq };
}

// ── the paper desk (any CRM that declares the role) ───────────────────────────────────────────────────────────────
/**
 * What the paper desk holds, split the way the live desk acts on it:
 *   buyable — crypto the desk opened when Kronos called it, the LIVE rules said open (not practice, not a Jev override)
 *             and, when Jev is required, a REAL Jev (never the offline stub) agreed at its own confidence floor;
 *   held    — every crypto symbol the paper desk still holds: the live desk sells only what the paper desk let go, so a
 *             judge going offline never dumps a position the paper desk still holds.
 */
export interface PaperDeskSnapshot {
  grantUsd: number;
  buyable: Array<{ symbol: string; costUsd: number }>;
  held: string[];
  excluded: Array<{ symbol: string; why: string }>;
  jev: { connected: boolean; real: boolean; label: string };
}

type PaperPosition = { symbol?: string; asset_class?: string; cost_micros?: number; practice?: unknown; rule_live?: unknown; jev?: { action?: unknown; confidence?: unknown; stub?: unknown } | null };

export function parsePaperDesk(status: unknown, opts: { requireJev: boolean }): PaperDeskSnapshot | null {
  const s = status as { account?: { bankroll_micros?: number }; positions?: PaperPosition[]; jev?: { connected?: unknown; stub?: unknown; label?: unknown; min_confidence?: unknown } } | null;
  const grant = num(s?.account?.bankroll_micros) / 1e6;
  if (!s || !Array.isArray(s.positions) || !(grant > 0)) return null;
  const jevReal = s.jev?.connected === true && s.jev?.stub !== true;
  const floor = Number.isFinite(num(s.jev?.min_confidence)) ? num(s.jev?.min_confidence) : 0.6;
  const crypto = s.positions.filter((p) => p.asset_class === 'crypto' && typeof p.symbol === 'string' && /^[A-Z0-9]{2,10}$/.test(p.symbol));
  const buyable: PaperDeskSnapshot['buyable'] = [];
  const excluded: PaperDeskSnapshot['excluded'] = [];
  for (const p of crypto) {
    const why = p.practice !== false ? 'a practice open (paper learning only)'
      : p.rule_live !== true ? 'the live rules did not say open'
        : !opts.requireJev ? null
          : !jevReal ? 'Jev is not connected (the stub never counts) — no live buy without the judge'
            : p.jev?.action !== 'open' || p.jev?.stub === true ? `Jev did not agree (${String(p.jev?.action ?? 'not asked')})`
              : !(num(p.jev?.confidence) >= floor) ? `Jev agreed below its ${floor} floor`
                : null;
    if (why) excluded.push({ symbol: p.symbol!, why });
    else buyable.push({ symbol: p.symbol!, costUsd: num(p.cost_micros) / 1e6 });
  }
  return { grantUsd: grant, buyable, held: crypto.map((p) => p.symbol!), excluded, jev: { connected: s.jev?.connected === true, real: jevReal, label: String(s.jev?.label ?? (jevReal ? 'Jev connected' : 'Jev not connected')) } };
}

export async function ownerPaperDesk(env: NodeJS.ProcessEnv = process.env): Promise<PaperDeskSnapshot | null> {
  const crm = resolveRoninCrm(roninCrmOwnerTenant(env), env);
  if (!crm) return null;
  const tool = (await crm.tools()).find((t) => (t._meta as Record<string, unknown> | undefined)?.['solomon/role'] === PAPER_DESK_ROLE);
  return tool ? parsePaperDesk(await crm.callTool(tool.name, {}), { requireJev: liveSettings(sharedLiveLedger()).requireJev }) : null;
}

// ── one pass ─────────────────────────────────────────────────────────────────────────────────────────────────────────
export interface LiveTickReport { mode: LiveMode; ran: boolean; note: string; actions: string[]; stop: string | null }

const roundTo = (value: number, increment: number, dir: 'up' | 'down') => {
  if (!(increment > 0)) return value;
  const steps = value / increment;
  return (dir === 'up' ? Math.ceil(steps - 1e-9) : Math.floor(steps + 1e-9)) * increment;
};
/** Decimal places of an increment as Robinhood writes it ("0.00000001"); a number like 1e-8 is expanded first. */
export function decimalsOf(increment: string | number): number {
  const raw = typeof increment === 'string' && !/e/i.test(increment) ? increment.trim() : Number(increment).toFixed(20).replace(/0+$/, '');
  return raw.includes('.') ? raw.split('.')[1]!.replace(/0+$/, '').length || 0 : 0;
}
const fmt = (value: number, increment: string | number, floor = 2) => value.toFixed(Math.min(18, Math.max(floor, decimalsOf(increment))));

let tickChain: Promise<unknown> = Promise.resolve();
/** One pass at a time in this process: the background loop, the owner's EXIT and a test never interleave orders. */
export function liveDeskTick(deps: LiveDeskDeps): Promise<LiveTickReport> {
  const run = tickChain.then(() => tickOnce(deps));
  tickChain = run.catch(() => undefined);
  return run;
}

async function tickOnce(deps: LiveDeskDeps): Promise<LiveTickReport> {
  const { ledger } = deps;
  const mode = ledger.mode();
  const report = (note: string, actions: string[] = [], stop: string | null = null, ran = true): LiveTickReport => ({ mode: ledger.mode(), ran, note, actions, stop });
  const stopped = mode === 'off' || mode === 'halted';
  // Off or halted, the desk still settles (and cancels) any order it left open — it never leaves one standing unwatched.
  if (stopped && !ledger.openOrders().length) return report(mode === 'off' ? 'The live desk is off.' : 'The live desk is halted until the owner sets it again.', [], null, false);
  const keys = deps.keys.read(`robinhood: ${mode} pass`);
  if (!keys?.apiKey) return report('No Robinhood keys; nothing ran.', [], null, false);
  const live = mode === 'live';
  const c = client(deps, keys);
  const now = deps.now?.() ?? Math.floor(Date.now() / 1000);
  const tz = deps.tz ?? (process.env.SOLOMON_TRADING_TZ || 'America/Phoenix');
  const today = dayIn(tz, now);
  const s = liveSettings(ledger);
  const actions: string[] = [];
  const pairs = new Map<string, RobinhoodTradingPair>();
  const pairOf = async (symbol: string) => { if (!pairs.has(symbol)) pairs.set(symbol, await c.tradingPair(symbol)); return pairs.get(symbol)!; };
  const halt = (reason: string) => { ledger.append({ kind: 'anomaly', reason }); ledger.append({ kind: 'mode', mode: 'halted', actor: 'live-crypto-desk', note: reason }); };

  // 1. Settle the orders already placed.
  if (live || stopped) {
    for (const o of ledger.openOrders()) {
      let ord;
      try { ord = await c.order(o.orderId!); } catch (error) { actions.push(`could not read order ${o.symbol}: ${errText(error)}`); continue; }
      const state = String(ord.state || '').toLowerCase();
      const qty = num(ord.filled_asset_quantity), px = num(ord.average_price);
      const terminal = ['filled', 'canceled', 'cancelled', 'failed', 'rejected', 'expired'].includes(state);
      if (terminal) {
        if (qty > 0) {
          if (!(px > 0)) { halt(`Robinhood reported ${o.symbol} ${state} with no average price — halted rather than guess.`); return report('Halted: an order could not be read.', actions, 'anomaly'); }
          ledger.append({ kind: 'fill', clientOrderId: o.clientOrderId, orderId: o.orderId!, side: o.side, symbol: o.symbol, qty, avgPrice: px, usd: qty * px, day: today });
          actions.push(`${o.side} ${o.symbol} filled ${qty} @ ${px}`);
        } else if (state === 'filled') { halt(`Robinhood reported ${o.symbol} filled with no quantity — halted rather than guess.`); return report('Halted: an order could not be read.', actions, 'anomaly'); }
        ledger.append({ kind: 'order_closed', clientOrderId: o.clientOrderId, state, note: qty > 0 ? `filled ${qty}` : state });
      } else if (stopped || now - o.at > STALE_ORDER_S) {
        try { await c.cancelOrder(o.orderId!); actions.push(`cancelled ${stopped ? 'open' : 'stale'} ${o.side} ${o.symbol}`); } catch (error) { actions.push(`could not cancel ${o.symbol}: ${errText(error)}`); }
      }
    }
  }
  if (stopped) return report(`${mode === 'off' ? 'Off' : 'Halted'}: settled the orders left open.`, actions, null);

  // 2. The account, what it holds, and marks for what this desk holds.
  const [account, holdings] = await Promise.all([c.account(), c.holdings()]);
  const buyingPower = num(account.buying_power);
  if (!Number.isFinite(buyingPower)) { if (live) halt('Robinhood returned no readable buying power — halted.'); return report('No readable buying power; nothing placed.', actions, 'anomaly'); }
  const free = new Map(holdings.map((h: RobinhoodHolding) => [`${h.asset_code}-USD`, num(h.quantity_available_for_trading)]));
  const ledgerBook0 = ledger.book(today);
  const quotes = new Map<string, { bid: number; ask: number }>();
  const quoteOf = async (symbol: string) => {
    if (!quotes.has(symbol)) { const q = await c.bestBidAsk(symbol); quotes.set(symbol, { bid: num(q.bid_inclusive_of_sell_spread), ask: num(q.ask_inclusive_of_buy_spread) }); }
    return quotes.get(symbol)!;
  };
  const marks: Record<string, number | null> = {};
  for (const p of ledgerBook0.positions) { const q = await quoteOf(p.symbol).catch(() => null); marks[p.symbol] = q && q.bid > 0 ? q.bid : null; }
  let book = ledger.book(today, marks);

  // 3. The set-aside for every closed day.
  if (s.houseMoney && s.dailySavePct > 0) {
    let cum = 0, saved = 0;
    const savedByDay = new Map(ledger.all().filter((r) => r.kind === 'save').map((r) => [(r as { day: string }).day, (r as { savedUsd: number }).savedUsd]));
    for (const [day, r] of [...book.realizedByDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
      cum += r;
      if (savedByDay.has(day)) { saved += savedByDay.get(day)!; continue; }
      if (day >= today) break;
      const amount = dailySave(r, cum, saved, s.dailySavePct);
      ledger.append({ kind: 'save', day, dayRealizedUsd: r, savedUsd: amount, note: amount ? `${day} closed $${r.toFixed(2)}: $${amount.toFixed(2)} set aside for the owner, never traded again.` : `${day} closed $${r.toFixed(2)}: nothing to set aside.` });
      saved += amount;
      if (amount) actions.push(`set aside $${amount.toFixed(2)} from ${day}`);
    }
    book = ledger.book(today, marks);
  }

  // 4. What to sell and what to buy.
  const plan: Array<{ side: 'buy' | 'sell'; symbol: string; usd?: number; reason: string }> = [];
  const stop = liveStop(book, s);
  const openSells = new Set(ledger.openOrders().filter((o) => o.side === 'sell').map((o) => o.symbol));
  if (stop && stop.kind !== 'daily') {
    for (const p of book.positions) if (!openSells.has(p.symbol)) plan.push({ side: 'sell', symbol: p.symbol, reason: stop.reason });
  } else {
    const paper = deps.paper ? await deps.paper().catch(() => null) : null;
    if (!paper) return report('No paper desk to follow (no CRM declares one) — nothing placed.', actions, stop?.kind ?? null);
    const stillHeld = new Set(paper.held.map((sym) => `${sym}-USD`));
    const targets = new Map(paper.buyable.map((p) => [`${p.symbol}-USD`, p.costUsd]));
    for (const p of book.positions) if (!stillHeld.has(p.symbol) && !openSells.has(p.symbol)) plan.push({ side: 'sell', symbol: p.symbol, reason: 'the paper desk closed it' });
    for (const x of paper.excluded) if (!book.positions.some((p) => p.symbol === `${x.symbol}-USD`)) actions.push(`not buying ${x.symbol}-USD: ${x.why}`);
    if (!stop) {
      for (const [symbol, paperCost] of targets) {
        const target = paper.grantUsd > 0 ? (paperCost * s.grantUsd) / paper.grantUsd : 0;
        const d = decideLiveBuy(book, s, { symbol, targetUsd: target, buyingPowerUsd: buyingPower - book.pendingBuyUsd });
        if (d.ok) { plan.push({ side: 'buy', symbol, usd: d.usd, reason: d.reason }); book = { ...book, pendingBuyUsd: book.pendingBuyUsd + d.usd, pendingBuySymbols: [...book.pendingBuySymbols, symbol] }; }
        else if (!/already holding/.test(d.reason)) actions.push(`no buy ${symbol}: ${d.reason}`);
      }
    }
  }

  // 5. Place (live) or record the plan (dry-run).
  const placed: string[] = [];
  for (const step of plan) {
    try {
      const pair = await pairOf(step.symbol);
      const q = await quoteOf(step.symbol);
      const quoteInc = num(pair.quote_increment), assetInc = num(pair.asset_increment);
      const quoteRaw = pair.quote_increment, assetRaw = pair.asset_increment;
      if (String(pair.status || 'tradable').toLowerCase() !== 'tradable') { actions.push(`skip ${step.symbol}: not tradable`); continue; }
      if (step.side === 'buy') {
        if (!(q.ask > 0)) { actions.push(`skip ${step.symbol}: no ask`); continue; }
        const limit = roundTo(q.ask * (1 + LIMIT_SLIP), quoteInc, 'up');
        if (step.usd! / limit < num(pair.min_order_size)) { actions.push(`skip ${step.symbol}: $${step.usd!.toFixed(2)} is under Robinhood's minimum size`); continue; }
        const limitText = fmt(limit, quoteRaw);
        const line = `buy ${step.symbol} $${step.usd!.toFixed(2)} limit ${limitText} — ${step.reason}`;
        if (!live) { placed.push(line); continue; }
        const cid = (deps.uuid ?? randomUUID)();
        const ord = await c.placeLimitOrder({ clientOrderId: cid, side: 'buy', symbol: step.symbol, limitPrice: limitText, quoteAmount: step.usd!.toFixed(2) });
        ledger.append({ kind: 'order', clientOrderId: cid, orderId: ord.id ?? null, side: 'buy', symbol: step.symbol, usd: step.usd!, qty: null, limitPrice: limitText, dryRun: false, state: String(ord.state ?? 'open'), reason: step.reason });
        placed.push(line);
      } else {
        const held = book.positions.find((p) => p.symbol === step.symbol);
        const qty = sellQuantity(held?.qty ?? 0, free.get(step.symbol) ?? 0, assetInc);
        if (!(qty > 0) || !(q.bid > 0)) { actions.push(`skip sell ${step.symbol}: nothing free to sell or no bid`); continue; }
        const limit = roundTo(q.bid * (1 - LIMIT_SLIP), quoteInc, 'down');
        const qtyText = fmt(qty, assetRaw, 0);
        const limitText = fmt(limit, quoteRaw);
        // The text is what Robinhood reads: never send a quantity that rounds to nothing or to more than the desk holds.
        if (!(Number(qtyText) > 0) || Number(qtyText) > qty + 1e-12) { actions.push(`skip sell ${step.symbol}: ${qty} does not fit Robinhood's ${assetRaw} increment`); continue; }
        const line = `sell ${step.symbol} ${qtyText} limit ${limitText} — ${step.reason}`;
        if (!live) { placed.push(line); continue; }
        const cid = (deps.uuid ?? randomUUID)();
        const ord = await c.placeLimitOrder({ clientOrderId: cid, side: 'sell', symbol: step.symbol, limitPrice: limitText, assetQuantity: qtyText });
        ledger.append({ kind: 'order', clientOrderId: cid, orderId: ord.id ?? null, side: 'sell', symbol: step.symbol, usd: null, qty: Number(qtyText), limitPrice: limitText, dryRun: false, state: String(ord.state ?? 'open'), reason: step.reason });
        placed.push(line);
      }
    } catch (error) {
      // Robinhood refusing (an HTTP answer) or this code refusing is definite: nothing was placed. Anything else (a timeout
      // or a dropped connection after sending) leaves the outcome unknown — never retried blind: halt and say so.
      const definite = error instanceof RobinhoodApiError || (error instanceof Error && /^Refused/.test(error.message));
      if (live && !definite) { halt(`An order for ${step.symbol} may or may not have reached Robinhood (${errText(error)}). Halted — check the Robinhood app before resuming.`); return report('Halted: an order outcome is unknown.', [...actions, ...placed], 'anomaly'); }
      actions.push(`${step.side} ${step.symbol} refused: ${errText(error)}`);
    }
  }
  if (stop && stop.kind === 'red_line' && live) {
    ledger.append({ kind: 'stop', stop: stop.kind, reason: stop.reason });
    ledger.append({ kind: 'mode', mode: 'halted', actor: 'live-crypto-desk', note: stop.reason });
  } else if (stop && stop.kind === 'baseline' && placed.length) {
    ledger.append({ kind: 'stop', stop: stop.kind, reason: stop.reason });
  }
  if (!live) {
    const last = ledger.latest('plan');
    if (JSON.stringify(last?.actions ?? null) !== JSON.stringify(placed)) ledger.append({ kind: 'plan', mode, actions: placed });
  }
  const room = liveRoom(book, s);
  const note = `${live ? 'LIVE' : 'DRY RUN'} · ${placed.length ? `${live ? 'placed' : 'would place'} ${placed.length}` : 'nothing to place'} · equity $${room.equityUsd.toFixed(2)} on the $${s.grantUsd} grant${room.locked ? ` · grant locked, $${room.freeUsd.toFixed(2)} house money free` : ''} · buying power $${buyingPower.toFixed(2)}`;
  if (placed.length || actions.length) logger.audit('live-crypto-desk', note, { actions: [...placed, ...actions] });
  return report(note, [...placed, ...actions], stop?.kind ?? null);
}

/** The owner's EXIT: halt (no new buys) and sell everything this desk bought, now. Coin it did not buy is untouched. */
export async function exitLiveDesk(deps: LiveDeskDeps, actor: string): Promise<LiveTickReport> {
  const mode = deps.ledger.mode();
  if (mode !== 'live') {
    deps.ledger.append({ kind: 'mode', mode: 'off', actor, note: `Exit by ${actor} (the desk was ${mode}; nothing was held live).` });
    return { mode: 'off', ran: false, note: 'Off. The desk was not live, so there was nothing to sell.', actions: [], stop: null };
  }
  deps.ledger.append({ kind: 'stop', stop: 'owner_exit', reason: `Exit by ${actor}: sell everything this desk bought.` });
  // One live pass with an owner stop in force: liveStop-style sells, no buys; then the desk is halted.
  const report = await liveDeskTick({ ...deps, paper: async () => ({ grantUsd: 1, buyable: [], held: [], excluded: [], jev: { connected: false, real: false, label: 'exit' } }) });
  if (deps.ledger.mode() !== 'halted') deps.ledger.append({ kind: 'mode', mode: 'halted', actor, note: `Exit by ${actor}: sold what the desk held; nothing more until the owner sets the mode.` });
  return { ...report, mode: deps.ledger.mode() };
}

// ── the loop ─────────────────────────────────────────────────────────────────────────────────────────────────────────
let timer: ReturnType<typeof setInterval> | null = null;
let running = false;
let lastReport: LiveTickReport | null = null;
export function liveDeskLastReport(): LiveTickReport | null { return lastReport; }

/** Start the pass (idempotent). It does nothing while the mode is off; SOLOMON_LIVE_CRYPTO=off disables it entirely. */
export function startLiveCryptoDesk(env: NodeJS.ProcessEnv = process.env): boolean {
  if (timer || String(env.SOLOMON_LIVE_CRYPTO ?? '').trim().toLowerCase() === 'off' || env.NODE_ENV === 'test') return false;
  const ledger = sharedLiveLedger();
  const pass = async () => {
    if (running || (['off', 'halted'].includes(ledger.mode()) && !ledger.openOrders().length)) return;
    running = true;
    try { lastReport = await liveDeskTick({ ledger, keys: vaultKeyStore, paper: () => ownerPaperDesk(env) }); }
    catch (error) { lastReport = { mode: ledger.mode(), ran: false, note: `The pass failed: ${errText(error)}`, actions: [], stop: null }; }
    finally { running = false; }
  };
  timer = setInterval(() => { void pass(); }, 60_000);
  timer.unref?.();
  return true;
}
export function stopLiveCryptoDesk(): void { if (timer) clearInterval(timer); timer = null; }
