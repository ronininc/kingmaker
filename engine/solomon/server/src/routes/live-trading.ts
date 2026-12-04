// /api/trading/live — the owner's controls for Solomon's $50 Robinhood pilot (runtime/trading/live-crypto-desk.ts).
// Every step that moves toward real money is the owner's (ROOT): making the keypair, attaching the API key, the
// read-only verify, settings, dry-run and live. Anyone who may operate Solomon may turn it OFF or EXIT (stopping is never
// gated). Responses never carry a secret: the private key never leaves the vault, the API key is write-only here.

import { Router, json, type Request, type RequestHandler, type Response } from 'express';
import { authSessionMiddleware, requireRoles } from '../runtime/account-auth.js';
import {
  attachRobinhoodApiKey, createRobinhoodKeys, exitLiveDesk, liveConfirmPhrase, liveDeskLastReport, liveSettings, setLiveMode, setLiveSettings,
  sharedLiveLedger, vaultKeyStore, verifyRobinhood, ownerPaperDesk, type KeyStore,
} from '../runtime/trading/live-crypto-desk.js';
import { LIVE_GRANT_CEILING_USD, liveRoom, liveStop } from '../runtime/trading/live-crypto-governor.js';
import { autopilotOff, autopilotOn, defaultAutopilotDeps, tradingChainStatus, type AutopilotDeps } from '../runtime/trading/trading-autopilot.js';
import { storeRelayToken } from '../runtime/trading/kronos-relay-token.js';
import type { LiveCryptoLedger, LiveMode } from '../runtime/trading/live-crypto-ledger.js';

export interface LiveTradingRouterOptions {
  operatorAuth?: RequestHandler[];
  rootAuth?: RequestHandler[];
  ledger?: () => LiveCryptoLedger;
  keys?: KeyStore;
  fetch?: typeof fetch;
  host?: string;
  /** Unix seconds (tests). */
  now?: () => number;
}

const actorOf = (res: Response) => String(res.locals?.authSession?.account?.id ?? 'owner');

export function createLiveTradingRouter(options: LiveTradingRouterOptions = {}): Router {
  const router = Router();
  const operatorAuth = options.operatorAuth ?? [authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR'])];
  const rootAuth = options.rootAuth ?? [authSessionMiddleware, requireRoles(['ROOT'])];
  const ledger = options.ledger ?? sharedLiveLedger;
  const keys = options.keys ?? vaultKeyStore;
  const deps = () => ({ ledger: ledger(), keys, fetch: options.fetch, host: options.host, now: options.now, paper: () => ownerPaperDesk() });
  const bad = (res: Response, error: string, status = 400) => res.status(status).json({ ok: false, error });

  router.get('/status', ...operatorAuth, (_req: Request, res: Response) => {
    const l = ledger();
    const s = liveSettings(l);
    const today = new Date().toISOString().slice(0, 10);
    const book = l.book(today);
    const keysRow = l.latest('keys');
    const recent = l.all().slice(-40).map(({ hash: _h, prev: _p, ...row }) => row);
    return res.json({
      ok: true,
      mode: l.mode(),
      settings: s,
      ceiling_usd: LIVE_GRANT_CEILING_USD,
      confirm_phrase: liveConfirmPhrase(s),
      keys: { sealed: keys.present(), public_key_b64: keysRow?.publicKeyB64 ?? null, api_key_attached: Boolean(keysRow?.apiKeySet) },
      verify: l.latest('verify'),
      book: { realized_usd: book.realizedUsd, saved_usd: book.savedUsd, positions: book.positions, pending_buy_usd: book.pendingBuyUsd },
      room: liveRoom(book, s),
      stop: liveStop(book, s),
      last_pass: liveDeskLastReport(),
      ledger: l.verify(),
      recent,
      note: 'Real money, the owner\'s $50 pilot. Off until the owner sets it; live only after a read-only verify and the exact typed confirmation. The desk mirrors the CRM paper desk\'s crypto positions, checked again here: the money rules, the red line, no margin, never more than settled buying power.',
    });
  });

  router.post('/keys', ...rootAuth, json({ limit: '4kb' }), (req: Request, res: Response) => {
    const r = createRobinhoodKeys(ledger(), keys, actorOf(res), req.body?.replace === true);
    return r.ok ? res.json({ ok: true, public_key_b64: r.publicKeyB64, next: 'In Robinhood on the web: crypto settings → API → Add key. Paste this public key, allow reading and placing crypto orders (without fee tiers), and nothing else. Robinhood then shows an API key: attach it here.' }) : bad(res, r.error, 409);
  });

  router.post('/api-key', ...rootAuth, json({ limit: '4kb' }), (req: Request, res: Response) => {
    const r = attachRobinhoodApiKey(ledger(), keys, actorOf(res), String(req.body?.api_key ?? ''));
    return r.ok ? res.json({ ok: true, next: 'Run Verify (read-only).' }) : bad(res, r.error);
  });

  router.post('/verify', ...rootAuth, async (_req: Request, res: Response) => {
    const r = await verifyRobinhood(deps(), actorOf(res));
    return res.status(r.ok ? 200 : 502).json(r);
  });

  router.post('/settings', ...rootAuth, json({ limit: '4kb' }), (req: Request, res: Response) => {
    if (ledger().mode() === 'live') return bad(res, 'Turn the desk off (or to dry-run) before changing its settings.', 409);
    const pick = ['grantUsd', 'maxLossUsd', 'dailyLossStopUsd', 'perPositionMaxUsd', 'maxOpenPositions', 'houseMoney', 'dailySavePct', 'minOrderUsd', 'buyingPowerBufferPct'] as const;
    const next: Record<string, unknown> = {};
    for (const k of pick) if (req.body?.[k] !== undefined) next[k] = k === 'houseMoney' ? req.body[k] === true : Number(req.body[k]);
    const r = setLiveSettings(ledger(), actorOf(res), next);
    return r.ok ? res.json({ ok: true, settings: r.settings }) : bad(res, r.error);
  });

  // Off is anyone's; dry-run and live are the owner's.
  router.post('/off', ...operatorAuth, (_req: Request, res: Response) => {
    const r = setLiveMode(deps(), actorOf(res), 'off');
    return r.ok ? res.json({ ok: true, mode: r.mode }) : bad(res, r.error);
  });
  router.post('/mode', ...rootAuth, json({ limit: '4kb' }), (req: Request, res: Response) => {
    const mode = String(req.body?.mode ?? '') as LiveMode;
    if (!['off', 'dry-run', 'live'].includes(mode)) return bad(res, 'Mode is off, dry-run or live.');
    const r = setLiveMode(deps(), actorOf(res), mode, String(req.body?.confirm ?? ''));
    return r.ok ? res.json({ ok: true, mode: r.mode }) : bad(res, r.error, 409);
  });

  router.post('/exit', ...operatorAuth, async (_req: Request, res: Response) => {
    try { return res.json({ ok: true, report: await exitLiveDesk(deps(), actorOf(res)) }); }
    catch (error) { return bad(res, `Exit could not reach Robinhood: ${error instanceof Error ? error.message : String(error)}. The desk is halted; check the Robinhood app.`, 502); }
  });

  return router;
}

export interface AutopilotRouterOptions {
  operatorAuth?: RequestHandler[];
  rootAuth?: RequestHandler[];
  deps?: () => AutopilotDeps;
  relayTokenStore?: (token: string, actor: string) => void;
}

/** /api/trading/autopilot — "trade" (owner) and "stop trading" (any operator), and the chain's one status. */
export function createAutopilotRouter(options: AutopilotRouterOptions = {}): Router {
  const router = Router();
  const operatorAuth = options.operatorAuth ?? [authSessionMiddleware, requireRoles(['ROOT', 'OPERATOR'])];
  const rootAuth = options.rootAuth ?? [authSessionMiddleware, requireRoles(['ROOT'])];
  const deps = options.deps ?? (() => defaultAutopilotDeps());
  router.get('/status', ...operatorAuth, async (_req: Request, res: Response) => res.json({ ok: true, ...(await tradingChainStatus(deps())) }));
  router.post('/on', ...rootAuth, async (_req: Request, res: Response) => res.json({ ok: true, ...(await autopilotOn(deps(), actorOf(res))) }));
  router.post('/off', ...operatorAuth, async (_req: Request, res: Response) => res.json({ ok: true, ...(await autopilotOff(deps(), actorOf(res))) }));
  // The Kronos relay's CRM token (the CRM's ENRICH_RUNNER_TOKEN), sealed in Solomon's vault; write-only.
  router.post('/relay-token', ...rootAuth, json({ limit: '4kb' }), (req: Request, res: Response) => {
    const token = String(req.body?.token ?? '').trim();
    if (!/^[\x21-\x7e]{16,400}$/.test(token)) return res.status(400).json({ ok: false, error: 'That does not look like a relay token.' });
    (options.relayTokenStore ?? storeRelayToken)(token, actorOf(res));
    return res.json({ ok: true, next: 'Switch the trading autopilot on (POST /api/trading/autopilot/on).' });
  });
  return router;
}

export const liveTradingRouter = createLiveTradingRouter();
export const autopilotRouter = createAutopilotRouter();
