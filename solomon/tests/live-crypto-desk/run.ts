#!/usr/bin/env tsx
/**
 * LIVE CRYPTO DESK — Solomon's $50 Robinhood pilot against a FAKE Robinhood (no network, no real money).
 *
 * The fake checks every request's Ed25519 signature with the public key the owner "registered", refuses an order the
 * buying power cannot cover, and holds coin the owner bought himself (DOGE) that the desk must never touch.
 *
 *   LC-01  signing: the signature verifies with the registered public key; a changed body, path or timestamp does not
 *   LC-02  the client is pinned to Robinhood's host and /api/v1/crypto/, sizes a buy in dollars and a sell in coin only,
 *          and has no deposit / withdrawal / transfer / margin call at all
 *   LC-03  settings only tighten: grant ≤ $50, red line ≤ grant; a buy is the smallest of target, max position, grant,
 *          red-line room and settled buying power less the buffer — never more than the account can pay (no debt)
 *   LC-04  the owner's money rules: before profit the grant plays; once in profit only unsaved profit plays; at equity ≤
 *          grant + set aside the desk stops; a day's set-aside is pct of that day's profit, never more than unsaved profit
 *   LC-05  setup is the owner's: off by default; no dry-run before keys + a fresh read-only verify; the private key never
 *          leaves the key store; live only with the exact typed phrase; settings cannot change while live
 *   LC-06  dry-run reads the real account and records the PLAN once (no order is sent); an unchanged plan adds nothing
 *   LC-07  live: the paper desk's $10 BTC becomes a $10 LIMIT buy (dollars, a limit above the ask); its fill is recorded
 *          on the next pass; the owner's own DOGE is never read into the book or sold
 *   LC-08  the paper desk lets BTC go → the desk sells exactly the BTC it bought (limit under the bid), and books the P&L
 *   LC-09  past the red line (the owner tightens it under a loss on the books) the desk sells everything it bought and
 *          halts; halted, it still settles that sell and buys nothing more
 *   LC-10  an order whose outcome is unknown (the connection drops after sending) halts the desk — never retried blind;
 *          a definite refusal from Robinhood (insufficient buying power) does not
 *   LC-11  the owner's EXIT sells everything the desk bought and halts it
 *   LC-12  the ledger's hash chain verifies and holds no secret (no API key, no private key)
 *   LC-14  only positions the paper desk opened under its LIVE rules are mirrored: practice opens, other asset classes
 *          and a position from a CRM that does not say (no practice flag) are never copied
 *   LC-13  the routes, end to end: keys / API key / verify / live are ROOT-only and settings wait while live; OFF and EXIT
 *          are any operator's; the status carries no secret
 *
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/live-crypto-desk/run.ts
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verify as edVerify, randomUUID } from 'node:crypto';
import express from '../../server/node_modules/express/index.js';

import { RobinhoodCryptoClient, generateRobinhoodKeypair, publicKeyFromSeed, publicKeyObject, signRobinhoodRequest } from '../../server/src/runtime/trading/robinhood-crypto-client.js';
import { DEFAULT_LIVE_SETTINGS, decideLiveBuy, liveStop, validateLiveSettings, dailySave, type LiveBook } from '../../server/src/runtime/trading/live-crypto-governor.js';
import { LiveCryptoLedger } from '../../server/src/runtime/trading/live-crypto-ledger.js';
import { attachRobinhoodApiKey, createRobinhoodKeys, exitLiveDesk, liveDeskTick, parsePaperDesk, setLiveMode, setLiveSettings, verifyRobinhood, type KeyStore, type PaperDeskSnapshot } from '../../server/src/runtime/trading/live-crypto-desk.js';
import { createLiveTradingRouter } from '../../server/src/routes/live-trading.js';
import { FakeRobinhood, clockRef } from './fake-robinhood.js';

process.env.NODE_ENV = 'test';
const HERE = dirname(fileURLToPath(import.meta.url));
interface R { test: string; pass: boolean; detail: string }
const results: R[] = [];
const check = (test: string, pass: boolean, detail = '') => { results.push({ test, pass, detail }); console.log(`  ${pass ? 'PASS' : 'FAIL'} ${test}${detail && !pass ? ': ' + detail : ''}`); };

const now = () => clockRef.now;
class MemoryKeys implements KeyStore {
  sealed: { privateSeedB64: string; apiKey: string } | null = null;
  reads: string[] = [];
  present() { return this.sealed !== null; }
  read(purpose: string) { this.reads.push(purpose); return this.sealed ? { ...this.sealed } : null; }
  write(k: { privateSeedB64: string; apiKey: string }) { this.sealed = { ...k }; }
}

const paperOf = (buyable: Array<{ symbol: string; costUsd: number }>): PaperDeskSnapshot => ({ grantUsd: 50, buyable, held: buyable.map((p) => p.symbol), excluded: [], jev: { connected: true, real: true, label: 'test judge' } });
const book0 = (over: Partial<LiveBook> = {}): LiveBook => ({ realizedUsd: 0, peakRealizedUsd: 0, savedUsd: 0, dayRealizedUsd: 0, positions: [], pendingBuyUsd: 0, pendingBuySymbols: [], ...over });

async function main(): Promise<void> {
  // ── LC-01 ──
  const pair = generateRobinhoodKeypair();
  const sig = signRobinhoodRequest({ apiKey: 'k', privateSeedB64: pair.privateSeedB64, timestamp: 1, path: '/api/v1/crypto/trading/orders/', method: 'post', body: '{"a":1}' });
  const ok = (msg: string) => edVerify(null, Buffer.from(msg), publicKeyObject(pair.publicKeyB64), Buffer.from(sig, 'base64'));
  check('LC-01 the signature verifies with the registered public key; a changed body, path or timestamp does not',
    publicKeyFromSeed(pair.privateSeedB64) === pair.publicKeyB64 && ok('k1/api/v1/crypto/trading/orders/POST{"a":1}') && !ok('k1/api/v1/crypto/trading/orders/POST{"a":2}')
      && !ok('k1/api/v1/crypto/trading/holdings/POST{"a":1}') && !ok('k2/api/v1/crypto/trading/orders/POST{"a":1}'));

  // ── LC-02 ──
  const keysFor = () => ({ apiKey: 'x', privateSeedB64: pair.privateSeedB64 });
  let pinned = false; try { new RobinhoodCryptoClient({ keys: keysFor, host: 'https://evil.example' }); } catch { pinned = true; }
  const c = new RobinhoodCryptoClient({ keys: keysFor, host: 'http://127.0.0.1:9', fetch: (async () => Response.json({})) as typeof fetch });
  const refusals = await Promise.all([
    c.placeLimitOrder({ clientOrderId: randomUUID(), side: 'buy', symbol: 'BTC-USD', limitPrice: '1', assetQuantity: '1' }).then(() => false, () => true),
    c.placeLimitOrder({ clientOrderId: randomUUID(), side: 'sell', symbol: 'BTC-USD', limitPrice: '1', quoteAmount: '1' }).then(() => false, () => true),
    c.order('../../transfers').then(() => false, () => true),
  ]);
  const src = readFileSync(join(HERE, '../../server/src/runtime/trading/robinhood-crypto-client.ts'), 'utf8').replace(/\/\/[^\n]*/g, '');
  const methods = [...src.matchAll(/^\s+async (\w+)\(/gm)].map((m) => m[1]);
  check('LC-02 pinned host and path; a buy is dollars and a sell is coin; no deposit, withdrawal, transfer or margin call exists',
    pinned && refusals.every(Boolean) && JSON.stringify(methods) === JSON.stringify(['account', 'tradingPair', 'holdings', 'bestBidAsk', 'order', 'cancelOrder', 'placeLimitOrder'])
      && !/withdraw|deposit|transfer|margin|perpetual|leverage/i.test(src.replace(/no transfer, deposit, withdrawal, margin or derivatives/i, '')), JSON.stringify(methods));

  // ── LC-03 ──
  const S = DEFAULT_LIVE_SETTINGS;
  const caps = [
    decideLiveBuy(book0(), S, { symbol: 'BTC-USD', targetUsd: 25, buyingPowerUsd: 100 }),
    decideLiveBuy(book0(), S, { symbol: 'BTC-USD', targetUsd: 8, buyingPowerUsd: 100 }),
    decideLiveBuy(book0(), S, { symbol: 'BTC-USD', targetUsd: 10, buyingPowerUsd: 3 }),
    decideLiveBuy(book0(), S, { symbol: 'BTC-USD', targetUsd: 10, buyingPowerUsd: 0.5 }),
    decideLiveBuy(book0({ realizedUsd: -45 }), S, { symbol: 'BTC-USD', targetUsd: 10, buyingPowerUsd: 100 }),
  ];
  check('LC-03 settings only tighten; a buy is the smallest cap and never more than settled buying power (no debt)',
    validateLiveSettings({ ...S, grantUsd: 51 }) !== null && validateLiveSettings({ ...S, maxLossUsd: 60 }) !== null && validateLiveSettings({ ...S, perPositionMaxUsd: 80 }) !== null && validateLiveSettings(S) === null
      && caps[0]!.ok && (caps[0] as { usd: number }).usd === 10 && caps[1]!.ok && (caps[1] as { usd: number }).usd === 8
      && caps[2]!.ok && (caps[2] as { usd: number }).usd === 2.94 && !caps[3]!.ok && /no debt/.test((caps[3] as { reason: string }).reason)
      && caps[4]!.ok && (caps[4] as { usd: number }).usd === 5,
    JSON.stringify(caps));

  // ── LC-04 ──
  const locked = decideLiveBuy(book0({ realizedUsd: 4, peakRealizedUsd: 4, savedUsd: 2 }), S, { symbol: 'ETH-USD', targetUsd: 10, buyingPowerUsd: 100 });
  const spent = decideLiveBuy(book0({ realizedUsd: 4, peakRealizedUsd: 4, savedUsd: 2, positions: [{ symbol: 'BTC-USD', qty: 1, costUsd: 2, markUsd: 2 }] }), S, { symbol: 'ETH-USD', targetUsd: 10, buyingPowerUsd: 100 });
  const atBase = liveStop(book0({ realizedUsd: 1, peakRealizedUsd: 3, savedUsd: 1, positions: [{ symbol: 'BTC-USD', qty: 1, costUsd: 2, markUsd: 2 }] }), S);
  const redLine = liveStop(book0({ realizedUsd: -40, positions: [{ symbol: 'BTC-USD', qty: 1, costUsd: 10, markUsd: 0 }] }), S);
  check('LC-04 the money rules: house money once in profit, a stop at the baseline and at the red line, the daily set-aside',
    locked.ok && (locked as { usd: number }).usd === 2 && !spent.ok && /house money only/.test((spent as { reason: string }).reason)
      && atBase?.kind === 'baseline' && redLine?.kind === 'red_line' && dailySave(6, 6, 0, 50) === 3 && dailySave(6, 2, 0, 50) === 1 && dailySave(-1, 5, 0, 50) === 0,
    JSON.stringify({ locked, spent, atBase, redLine }));

  // ── LC-05 ──
  const dir = mkdtempSync(join(tmpdir(), 'live-desk-'));
  const ledger = new LiveCryptoLedger(join(dir, 'ledger.jsonl'), now);
  const keys = new MemoryKeys();
  const rh = new FakeRobinhood();
  let paper: PaperDeskSnapshot | null = paperOf([]);
  const deps = { ledger, keys, fetch: rh.fetch as unknown as typeof fetch, host: 'http://127.0.0.1:1', now, tz: 'UTC', paper: async () => paper };
  const early = setLiveMode(deps, 'owner', 'dry-run');
  const made = createRobinhoodKeys(ledger, keys, 'owner');
  rh.publicKeyB64 = made.ok ? made.publicKeyB64 : '';
  const again = createRobinhoodKeys(ledger, keys, 'owner');
  const noKeyVerify = await verifyRobinhood(deps, 'owner');
  const attached = attachRobinhoodApiKey(ledger, keys, 'owner', rh.apiKey);
  const verified = await verifyRobinhood(deps, 'owner');
  const noPhrase = setLiveMode(deps, 'owner', 'live', 'go live');
  const live1 = setLiveMode(deps, 'owner', 'live', 'GO LIVE WITH $50');
  const tooBig = setLiveSettings(ledger, 'owner', { grantUsd: 40 }); // a $40 grant under a $50 red line is refused
  setLiveMode(deps, 'owner', 'off');
  check('LC-05 setup is the owner\'s: off by default, keys then a read-only verify, live only with the exact phrase',
    ledger.all()[0]?.kind === 'keys' && !early.ok && made.ok && !again.ok && !noKeyVerify.ok && attached.ok && verified.ok && verified.buyingPowerUsd === 100
      && !noPhrase.ok && /GO LIVE WITH \$50/.test((noPhrase as { error: string }).error) && live1.ok && !tooBig.ok && ledger.mode() === 'off'
      && !readFileSync(join(dir, 'ledger.jsonl'), 'utf8').includes(keys.sealed!.privateSeedB64),
    JSON.stringify({ early, again, noKeyVerify, attached, verified, noPhrase, live1 }));
  // (Settings are refused while live by the route; LC-13 proves that through the routes.)

  // ── LC-06 ──
  paper = paperOf([{ symbol: 'BTC', costUsd: 10 }]);
  setLiveMode(deps, 'owner', 'dry-run');
  rh.calls.length = 0;
  const d1 = await liveDeskTick(deps);
  const d2 = await liveDeskTick(deps);
  const plans = ledger.all().filter((r) => r.kind === 'plan');
  check('LC-06 dry-run reads the real account and records the plan once; no order is sent',
    /DRY RUN/.test(d1.note) && plans.length === 1 && /^buy BTC-USD \$10\.00 limit 100500\.00/.test((plans[0] as { actions: string[] }).actions[0] ?? '')
      && !rh.calls.some((x) => x.method === 'POST') && d2.actions.length === 1 && rh.badSignatures === 0,
    JSON.stringify({ d1, plans, posts: rh.calls.filter((x) => x.method === 'POST') }));

  // ── LC-07 ──
  setLiveMode(deps, 'owner', 'live', 'GO LIVE WITH $50');
  rh.autoFill = false;
  const l1 = await liveDeskTick(deps);
  const placed = [...rh.orders.values()];
  rh.autoFill = true;
  clockRef.now += 60;
  const l2 = await liveDeskTick(deps);
  let book = ledger.book('2026-10-06');
  check('LC-07 live: a $10 LIMIT buy in dollars above the ask; the fill is booked next pass; the owner\'s DOGE is untouched',
    placed.length === 1 && placed[0]!.side === 'buy' && placed[0]!.config.quote_amount === '10.00' && placed[0]!.config.limit_price === '100500.00' && !placed[0]!.config.asset_quantity
      && /filled/.test(l2.actions.join(' ')) && book.positions.length === 1 && book.positions[0]!.symbol === 'BTC-USD' && Math.abs(book.positions[0]!.costUsd - 10) < 1e-9
      && rh.owned.DOGE === 100 && !book.positions.some((p) => p.symbol.startsWith('DOGE')),
    JSON.stringify({ l1, l2, placed, book }));

  // ── LC-08 ──
  const boughtQty = book.positions[0]!.qty;
  rh.quotes['BTC-USD'] = { bid: 110_000, ask: 110_100 };
  paper = paperOf([]);
  clockRef.now += 60;
  await liveDeskTick(deps);
  const sell = [...rh.orders.values()].find((o) => o.side === 'sell')!;
  clockRef.now += 60;
  await liveDeskTick(deps);
  book = ledger.book('2026-10-06');
  check('LC-08 the paper desk lets BTC go → the desk sells exactly what it bought, under the bid, and books the profit',
    Math.abs(Number(sell.config.asset_quantity) - boughtQty) < 1e-8 && Number(sell.config.limit_price) < 110_000 && book.positions.length === 0 && book.realizedUsd > 0.8 && book.realizedUsd < 1 && rh.owned.DOGE === 100,
    JSON.stringify({ sell, realized: book.realizedUsd }));

  // ── LC-09 ──
  // Buys are sized so the red line is only reached if everything held goes to zero; the realistic way past it is the
  // owner tightening the line under a loss already on the books. (House money is switched off here so the profit from
  // LC-08 does not lock the grant before the buy.)
  rh.quotes['BTC-USD'] = { bid: 99_900, ask: 100_000 };
  setLiveSettings(ledger, 'owner', { houseMoney: false, maxLossUsd: 50, perPositionMaxUsd: 10 });
  paper = paperOf([{ symbol: 'BTC', costUsd: 10 }]);
  clockRef.now += 60;
  await liveDeskTick(deps); // buy
  clockRef.now += 60;
  await liveDeskTick(deps); // fill
  rh.quotes['BTC-USD'] = { bid: 30_000, ask: 30_100 }; // a crash: the $10 is worth about $3
  setLiveSettings(ledger, 'owner', { maxLossUsd: 5 });
  clockRef.now += 60;
  const crash = await liveDeskTick(deps);
  const modeAfterCrash = ledger.mode();
  const sellsBefore = [...rh.orders.values()].filter((o) => o.side === 'sell').length;
  const buysBefore = [...rh.orders.values()].filter((o) => o.side === 'buy').length;
  clockRef.now += 60;
  const settle = await liveDeskTick(deps);
  book = ledger.book('2026-10-06');
  clockRef.now += 60;
  await liveDeskTick(deps);
  check('LC-09 past the red line the desk sells everything it bought and halts; halted, it settles that sell and buys nothing',
    crash.stop === 'red_line' && modeAfterCrash === 'halted' && sellsBefore === 2 && /filled/.test(settle.actions.join(' ')) && book.positions.length === 0
      && [...rh.orders.values()].filter((o) => o.side === 'buy').length === buysBefore && rh.owned.DOGE === 100,
    JSON.stringify({ crash, settle, mode: ledger.mode() }));

  // ── LC-10 ──
  setLiveSettings(ledger, 'owner', { maxLossUsd: 50 });
  rh.quotes['BTC-USD'] = { bid: 99_900, ask: 100_000 };
  await verifyRobinhood(deps, 'owner');
  setLiveMode(deps, 'owner', 'live', 'GO LIVE WITH $50');
  rh.quotes['BTC-USD'] = { bid: 99_900, ask: 100_000 };
  paper = paperOf([{ symbol: 'ETH', costUsd: 10 }]);
  const bp = rh.buyingPower;
  rh.buyingPower = 0.5; // a definite refusal path is the governor's (no debt) — and Robinhood's own 400 below
  clockRef.now += 60;
  const poor = await liveDeskTick(deps);
  rh.buyingPower = bp;
  rh.dropNextOrder = true;
  clockRef.now += 60;
  const dropped = await liveDeskTick(deps);
  const ordersAfterDrop = rh.orders.size;
  clockRef.now += 60;
  await liveDeskTick(deps);
  check('LC-10 a dropped connection after sending halts the desk (never retried); too little buying power is a plain "no"',
    ledger.mode() === 'halted' && dropped.stop === 'anomaly' && /may or may not have reached Robinhood/.test(ledger.latest('anomaly')?.reason ?? '') && rh.orders.size === ordersAfterDrop
      && /no debt/.test(poor.actions.join(' ')) && poor.stop === null,
    JSON.stringify({ poor, dropped, anomaly: ledger.latest('anomaly') }));

  // ── LC-11 ──
  await verifyRobinhood(deps, 'owner');
  setLiveMode(deps, 'owner', 'live', 'GO LIVE WITH $50');
  paper = paperOf([{ symbol: 'ETH', costUsd: 10 }]);
  clockRef.now += 60; await liveDeskTick(deps); // buy ETH
  clockRef.now += 60; await liveDeskTick(deps); // fill
  const heldBefore = ledger.book('2026-10-06').positions.length;
  clockRef.now += 60;
  const exit = await exitLiveDesk(deps, 'owner');
  clockRef.now += 60; await liveDeskTick(deps); // settle the exit sell while halted
  check('LC-11 the owner\'s EXIT sells everything the desk bought and halts it',
    heldBefore === 1 && exit.mode === 'halted' && /sell ETH-USD/.test(exit.actions.join(' ')) && ledger.book('2026-10-06').positions.length === 0 && rh.owned.DOGE === 100,
    JSON.stringify({ heldBefore, exit }));

  // ── LC-12 ──
  const text = readFileSync(join(dir, 'ledger.jsonl'), 'utf8');
  const chain = ledger.verify();
  const tampered = new LiveCryptoLedger(join(dir, 'ledger.jsonl'), now);
  tampered.all()[3] = { ...tampered.all()[3]!, actor: 'someone else' } as never;
  check('LC-12 the ledger chain verifies (and catches an edit) and holds no secret',
    chain.ok && chain.rows > 20 && !tampered.verify().ok && !text.includes(rh.apiKey) && !text.includes(keys.sealed!.privateSeedB64) && rh.badSignatures === 0,
    JSON.stringify(chain));

  // ── LC-13 ──
  const role = (r: string) => (_req: express.Request, res: express.Response, next: express.NextFunction) => { const want = String(_req.headers['x-role'] ?? ''); res.locals.authSession = { account: { id: `u-${want}`, role: want } }; return r.split(',').includes(want) ? next() : res.status(403).json({ ok: false }); };
  const rl = new LiveCryptoLedger(join(dir, 'routes.jsonl'), now);
  const app = express();
  app.use('/api/trading/live', createLiveTradingRouter({ operatorAuth: [role('ROOT,OPERATOR')], rootAuth: [role('ROOT')], ledger: () => rl, keys: new MemoryKeys(), fetch: rh.fetch as unknown as typeof fetch, host: 'http://127.0.0.1:1', now }));
  const server = app.listen(0);
  const port = (server.address() as { port: number }).port;
  const hit = async (method: string, path: string, who: string, body?: unknown) => { const r = await fetch(`http://127.0.0.1:${port}/api/trading/live${path}`, { method, headers: { 'x-role': who, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) as Record<string, unknown> }; };
  try {
    const opKeys = await hit('POST', '/keys', 'OPERATOR');
    const rootKeys = await hit('POST', '/keys', 'ROOT');
    rh.publicKeyB64 = String(rootKeys.body.public_key_b64 ?? '');
    const opMode = await hit('POST', '/mode', 'OPERATOR', { mode: 'dry-run' });
    const opVerify = await hit('POST', '/verify', 'OPERATOR');
    const apiKey = await hit('POST', '/api-key', 'ROOT', { api_key: rh.apiKey });
    const verifyR = await hit('POST', '/verify', 'ROOT');
    const liveR = await hit('POST', '/mode', 'ROOT', { mode: 'live', confirm: 'GO LIVE WITH $50' });
    const settingsLive = await hit('POST', '/settings', 'ROOT', { dailySavePct: 10 });
    const status = await hit('GET', '/status', 'OPERATOR');
    const opOff = await hit('POST', '/off', 'OPERATOR');
    const opExit = await hit('POST', '/exit', 'OPERATOR');
    const text = JSON.stringify(status.body);
    check('LC-13 the routes: keys / api key / verify / live are ROOT-only and settings wait while live; OFF and EXIT are any operator\'s; no secret in the status',
      opKeys.status === 403 && rootKeys.status === 200 && opMode.status === 403 && opVerify.status === 403 && apiKey.status === 200 && verifyR.status === 200
        && liveR.status === 200 && settingsLive.status === 409 && status.body.mode === 'live' && opOff.status === 200 && opExit.status === 200 && rl.mode() === 'off'
        && !text.includes(rh.apiKey) && !/privateSeed/.test(text),
      JSON.stringify({ opKeys: opKeys.status, rootKeys: rootKeys.status, opMode: opMode.status, apiKey: apiKey.status, verifyR: verifyR.body, liveR: liveR.body, settingsLive: settingsLive.status, opOff: opOff.status, opExit: opExit.status }));
  } finally { server.close(); }

  // ── LC-14 ──
  const parsed = parsePaperDesk({ account: { bankroll_micros: 50e6 }, positions: [
    { symbol: 'BTC', asset_class: 'crypto', cost_micros: 10e6, practice: false, rule_live: true },
    { symbol: 'ETH', asset_class: 'crypto', cost_micros: 10e6, practice: true, rule_live: false },
    { symbol: 'SOL', asset_class: 'crypto', cost_micros: 10e6 },
    { symbol: 'ADA', asset_class: 'crypto', cost_micros: 10e6, practice: false, rule_live: false },
    { symbol: 'AAPL', asset_class: 'stock', cost_micros: 10e6, practice: false, rule_live: true },
  ] }, { requireJev: false });
  check('LC-14 only live-rule crypto positions are mirrored (no practice opens, no Jev overrides, no unflagged positions, no stocks)',
    JSON.stringify(parsed?.buyable) === JSON.stringify([{ symbol: 'BTC', costUsd: 10 }]) && JSON.stringify(parsed?.held) === JSON.stringify(['BTC', 'ETH', 'SOL', 'ADA'])
      && parsed?.excluded.length === 3 && parsePaperDesk({ positions: [] }, { requireJev: false }) === null, JSON.stringify(parsed));

  const failed = results.filter((r) => !r.pass);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed.`);
  assert.equal(failed.length, 0, `live-crypto-desk checks failed: ${failed.map((r) => r.test).join('; ')}`);
  console.log('LIVE_CRYPTO_DESK_PASS\n');
}
main().catch((e) => { console.error(e); process.exitCode = 1; });
