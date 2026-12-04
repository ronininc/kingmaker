// ROBINHOOD CRYPTO CLIENT — the only code in Solomon that talks to a real money account.
//
// Operator, 2026-10-06: "i want the robin hood app to be my option ... ima give it 50 bucks ... just make damn sure i
// dont end up in debt". Robinhood's Crypto Trading API (US, launched 2024-05-30): every request is signed with an
// Ed25519 key the owner registers in Robinhood's web app; Solomon generates the pair locally and only the PUBLIC key
// ever leaves the machine. Sources: Robinhood's support/newsroom pages (read through search text only — the sandbox that
// built this could not open them) and three independent third-party clients that agree on the paths and the signature
// (hood 0.1.0, robinrust 1.0.3, the api-evangelist OpenAPI). So: NOTHING here is trusted until the owner's own
// read-only verify (live-crypto-desk verifyRobinhood) has answered from the real host.
//
// What this client can do is the whole surface: read the account, trading pairs, holdings, quotes and orders; place a
// LIMIT order; cancel an order. There is no transfer, deposit, withdrawal, margin or derivatives call — the API lists
// none for crypto, and this file has none. The host is pinned; a path outside /api/v1/crypto/ is refused.

import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto';

export const ROBINHOOD_CRYPTO_HOST = 'https://trading.robinhood.com';
const PATH_PREFIX = '/api/v1/crypto/';
// DER wrappers around a raw 32-byte Ed25519 key (RFC 8410).
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');
const SPKI_ED25519_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export interface RobinhoodKeys {
  /** The API key Robinhood shows after the owner registers Solomon's public key. */
  apiKey: string;
  /** The Ed25519 private key's 32-byte seed, base64. Lives only in Solomon's credentials vault. */
  privateSeedB64: string;
}

/** A fresh keypair: the seed goes into the vault, the public key is what the owner pastes into Robinhood. */
export function generateRobinhoodKeypair(): { privateSeedB64: string; publicKeyB64: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const seed = privateKey.export({ format: 'der', type: 'pkcs8' }).subarray(-32);
  const pub = publicKey.export({ format: 'der', type: 'spki' }).subarray(-32);
  return { privateSeedB64: Buffer.from(seed).toString('base64'), publicKeyB64: Buffer.from(pub).toString('base64') };
}

function privateKeyFromSeed(seedB64: string): KeyObject {
  const seed = Buffer.from(seedB64, 'base64');
  if (seed.length !== 32) throw new Error('The Robinhood private key is not a 32-byte Ed25519 seed.');
  return createPrivateKey({ key: Buffer.concat([PKCS8_ED25519_PREFIX, seed]), format: 'der', type: 'pkcs8' });
}

export function publicKeyFromSeed(seedB64: string): string {
  const pub = createPublicKey(privateKeyFromSeed(seedB64)).export({ format: 'der', type: 'spki' }).subarray(-32);
  return Buffer.from(pub).toString('base64');
}

/** For tests and verification: the KeyObject a base64 raw public key stands for. */
export function publicKeyObject(publicKeyB64: string): KeyObject {
  return createPublicKey({ key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(publicKeyB64, 'base64')]), format: 'der', type: 'spki' });
}

/** The signed message: api key + timestamp + path (with its query) + METHOD + body; the signature is base64. */
export function signRobinhoodRequest(input: { apiKey: string; privateSeedB64: string; timestamp: number; path: string; method: string; body: string }): string {
  const message = `${input.apiKey}${input.timestamp}${input.path}${input.method.toUpperCase()}${input.body}`;
  return sign(null, Buffer.from(message, 'utf8'), privateKeyFromSeed(input.privateSeedB64)).toString('base64');
}

export interface RobinhoodAccount { account_number: string; status: string; buying_power: string; buying_power_currency: string }
export interface RobinhoodTradingPair { symbol: string; min_order_size: string; max_order_size: string; asset_increment: string; quote_increment: string; status: string }
export interface RobinhoodHolding { asset_code: string; total_quantity: number | string; quantity_available_for_trading: number | string }
export interface RobinhoodQuote { symbol: string; price: number | string; bid_inclusive_of_sell_spread: number | string; ask_inclusive_of_buy_spread: number | string }
export interface RobinhoodOrder {
  id: string; client_order_id?: string; side: 'buy' | 'sell'; type: string; symbol: string; state: string;
  average_price?: number | string | null; filled_asset_quantity?: number | string | null; created_at?: string; updated_at?: string;
}

export class RobinhoodApiError extends Error {
  constructor(readonly status: number, message: string) { super(message); this.name = 'RobinhoodApiError'; }
}

export interface RobinhoodClientOptions {
  keys: () => RobinhoodKeys;
  fetch?: typeof fetch;
  host?: string;
  /** Unix seconds. */
  now?: () => number;
  timeoutMs?: number;
}

export class RobinhoodCryptoClient {
  private readonly host: string;
  constructor(private readonly opts: RobinhoodClientOptions) {
    const host = opts.host ?? ROBINHOOD_CRYPTO_HOST;
    // A test may point at a local fake; anything else must be Robinhood's own host.
    if (host !== ROBINHOOD_CRYPTO_HOST && !/^http:\/\/127\.0\.0\.1:\d+$/.test(host)) throw new Error(`Refused: the Robinhood client only talks to ${ROBINHOOD_CRYPTO_HOST}.`);
    this.host = host;
  }

  private async request<T>(method: 'GET' | 'POST', path: string, body?: Record<string, unknown>): Promise<T> {
    if (!path.startsWith(PATH_PREFIX)) throw new Error(`Refused: ${path} is outside ${PATH_PREFIX}.`);
    const keys = this.opts.keys();
    const text = body ? JSON.stringify(body) : '';
    const timestamp = Math.floor(this.opts.now?.() ?? Date.now() / 1000);
    const headers: Record<string, string> = {
      'x-api-key': keys.apiKey,
      'x-timestamp': String(timestamp),
      'x-signature': signRobinhoodRequest({ apiKey: keys.apiKey, privateSeedB64: keys.privateSeedB64, timestamp, path, method, body: text }),
      'content-type': 'application/json; charset=utf-8',
    };
    const res = await (this.opts.fetch ?? fetch)(this.host + path, { method, headers, body: body ? text : undefined, signal: AbortSignal.timeout(this.opts.timeoutMs ?? 15_000), redirect: 'error' });
    const raw = await res.text();
    let data: unknown = null;
    try { data = raw ? JSON.parse(raw) : null; } catch { data = null; }
    if (!res.ok) {
      const detail = data && typeof data === 'object' ? JSON.stringify(data).slice(0, 300) : raw.slice(0, 300);
      throw new RobinhoodApiError(res.status, `Robinhood answered ${res.status} for ${method} ${path.split('?')[0]}${detail ? `: ${detail}` : ''}`);
    }
    return data as T;
  }

  private static first<T>(data: unknown, what: string): T {
    const results = (data as { results?: unknown[] })?.results;
    if (Array.isArray(results)) { if (results.length) return results[0] as T; throw new Error(`Robinhood returned no ${what}.`); }
    if (data && typeof data === 'object') return data as T;
    throw new Error(`Robinhood returned an unreadable ${what}.`);
  }

  async account(): Promise<RobinhoodAccount> {
    return RobinhoodCryptoClient.first<RobinhoodAccount>(await this.request('GET', `${PATH_PREFIX}trading/accounts/`), 'account');
  }
  async tradingPair(symbol: string): Promise<RobinhoodTradingPair> {
    return RobinhoodCryptoClient.first<RobinhoodTradingPair>(await this.request('GET', `${PATH_PREFIX}trading/trading_pairs/?symbol=${encodeURIComponent(symbol)}`), `trading pair ${symbol}`);
  }
  async holdings(): Promise<RobinhoodHolding[]> {
    const data = await this.request<{ results?: RobinhoodHolding[] }>('GET', `${PATH_PREFIX}trading/holdings/`);
    return Array.isArray(data?.results) ? data.results : [];
  }
  async bestBidAsk(symbol: string): Promise<RobinhoodQuote> {
    return RobinhoodCryptoClient.first<RobinhoodQuote>(await this.request('GET', `${PATH_PREFIX}marketdata/best_bid_ask/?symbol=${encodeURIComponent(symbol)}`), `quote for ${symbol}`);
  }
  async order(id: string): Promise<RobinhoodOrder> {
    if (!/^[\w-]{1,80}$/.test(id)) throw new Error('Refused: not an order id.');
    return this.request<RobinhoodOrder>('GET', `${PATH_PREFIX}trading/orders/${id}/`);
  }
  async cancelOrder(id: string): Promise<void> {
    if (!/^[\w-]{1,80}$/.test(id)) throw new Error('Refused: not an order id.');
    await this.request('POST', `${PATH_PREFIX}trading/orders/${id}/cancel/`);
  }
  /**
   * A LIMIT order, good-till-cancelled — the only order this client places. A buy is sized in dollars
   * (quote_amount); a sell in coins (asset_quantity). The caller (the governor) has already decided it is allowed.
   */
  async placeLimitOrder(o: { clientOrderId: string; side: 'buy' | 'sell'; symbol: string; limitPrice: string; quoteAmount?: string; assetQuantity?: string }): Promise<RobinhoodOrder> {
    if (!/^[0-9a-f-]{36}$/i.test(o.clientOrderId)) throw new Error('Refused: client_order_id must be a UUID.');
    if (o.side === 'buy' && (!o.quoteAmount || o.assetQuantity)) throw new Error('Refused: a buy is sized in dollars only.');
    if (o.side === 'sell' && (!o.assetQuantity || o.quoteAmount)) throw new Error('Refused: a sell is sized in coins only.');
    const config: Record<string, string> = { limit_price: o.limitPrice, time_in_force: 'gtc' };
    if (o.quoteAmount) config.quote_amount = o.quoteAmount;
    if (o.assetQuantity) config.asset_quantity = o.assetQuantity;
    return this.request<RobinhoodOrder>('POST', `${PATH_PREFIX}trading/orders/`, { client_order_id: o.clientOrderId, side: o.side, type: 'limit', symbol: o.symbol, limit_order_config: config });
  }
}
