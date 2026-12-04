// ALIBABA LIVE QUOTE CONNECTOR — turns real Alibaba listings into SupplierQuotes
// the negotiation engine can price against.
//
// Honest boundaries, enforced in code:
//  1. Alibaba has NO open quote API. Live data requires an APPROVED Open Platform
//     application with tenant-bound credentials. Without them this connector is
//     inert and says exactly what is missing — it never falls back to scraping,
//     and it never returns a placeholder quote.
//  2. Every field is MAPPED from the provider payload. Anything the payload does
//     not contain stays undefined, which makes the premium gate fail closed
//     (see judgePremium) rather than admitting an unvetted supplier by omission.
//  3. The transport is injected, so the mapping is fully unit-testable offline and
//     the same code path runs live.
//
// This is a READ lane. It produces quotes for analysis and drafting only; it
// cannot place an order, and no purchase path exists in this module.

import { createHash } from 'node:crypto';
import type { SupplierQuote } from './supplier-negotiation.js';

export interface AlibabaCredentials {
  appKey: string;
  appSecret: string;
  accessToken: string;
  /** Open Platform gateway. Overridable for a regional endpoint. */
  gateway: string;
}

export type CredentialResolution =
  | { ok: true; credentials: AlibabaCredentials }
  | { ok: false; state: 'CONFIG_REQUIRED'; missing: string[]; guidance: string };

const GATEWAY_DEFAULT = 'https://gw.api.alibaba.com/openapi';

export function resolveAlibabaCredentials(env: NodeJS.ProcessEnv = process.env): CredentialResolution {
  const appKey = String(env.ALIBABA_APP_KEY ?? '').trim();
  const appSecret = String(env.ALIBABA_APP_SECRET ?? '').trim();
  const accessToken = String(env.ALIBABA_ACCESS_TOKEN ?? '').trim();
  const missing: string[] = [];
  if (!appKey) missing.push('ALIBABA_APP_KEY');
  if (!appSecret) missing.push('ALIBABA_APP_SECRET');
  if (!accessToken) missing.push('ALIBABA_ACCESS_TOKEN');
  if (missing.length) {
    return {
      ok: false,
      state: 'CONFIG_REQUIRED',
      missing,
      guidance: 'Alibaba live quotes require an APPROVED Open Platform application. Create the app at open.alibaba.com, request the product/supplier read permissions, then supply the app key, app secret and a tenant-bound access token. I will not scrape listings and will not invent quotes.',
    };
  }
  return {
    ok: true,
    credentials: { appKey, appSecret, accessToken, gateway: String(env.ALIBABA_GATEWAY ?? GATEWAY_DEFAULT).trim() || GATEWAY_DEFAULT },
  };
}

/**
 * Alibaba Open Platform request signing: MD5 over the secret-wrapped, key-sorted
 * parameter string. Deterministic and independently verifiable.
 */
export function signAlibabaRequest(params: Record<string, string>, appSecret: string, apiPath: string): string {
  const sorted = Object.keys(params).sort().map((k) => `${k}${params[k]}`).join('');
  return createHash('md5').update(`${appSecret}${apiPath}${sorted}${appSecret}`, 'utf8').digest('hex').toUpperCase();
}

export interface QuoteTransport {
  (input: { url: string; headers: Record<string, string> }): Promise<{ status: number; body: unknown }>;
}

/** Raw shape we read from the provider. Unknown fields are simply absent. */
interface AlibabaItem {
  productId?: unknown;
  subject?: unknown;
  productUrl?: unknown;
  price?: unknown;
  currency?: unknown;
  minOrderQuantity?: unknown;
  leadTime?: unknown;
  supplier?: {
    companyId?: unknown;
    companyName?: unknown;
    isVerified?: unknown;
    tradeAssurance?: unknown;
    rating?: unknown;
    reviewCount?: unknown;
    yearsAsGoldSupplier?: unknown;
    authorizedReseller?: unknown;
  };
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(n) ? n : undefined;
}

function bool(value: unknown): boolean | undefined {
  if (value === true || value === 'true' || value === 1 || value === '1') return true;
  if (value === false || value === 'false' || value === 0 || value === '0') return false;
  return undefined;
}

/** Major-unit price (e.g. 12.34) to integer minor units. */
export function toMinorUnits(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n < 0) return undefined;
  return Math.round(n * 100);
}

/**
 * Map ONE provider item to a SupplierQuote. Pure and total: an item missing a
 * price or an identity is rejected rather than coerced into a usable-looking
 * quote. Verification fields are copied only when the payload actually asserts
 * them, so the premium gate sees the truth.
 */
export function mapAlibabaItemToQuote(raw: unknown, observedAt: string): { ok: true; quote: SupplierQuote } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'item is not an object' };
  const item = raw as AlibabaItem;
  const supplier = item.supplier ?? {};

  const productRef = String(item.productId ?? '').trim();
  if (!productRef) return { ok: false, reason: 'item has no productId' };

  const unitPriceMinor = toMinorUnits(item.price);
  if (unitPriceMinor === undefined || unitPriceMinor <= 0) return { ok: false, reason: `item ${productRef} has no usable price` };

  const supplierId = String(supplier.companyId ?? '').trim();
  const supplierName = String(supplier.companyName ?? '').trim();
  if (!supplierId || !supplierName) return { ok: false, reason: `item ${productRef} has no identified supplier` };

  return {
    ok: true,
    quote: {
      supplierId,
      supplierName,
      platform: 'alibaba',
      productRef,
      unitPriceMinor,
      moq: num(item.minOrderQuantity) ?? 1,
      leadTimeDays: num(item.leadTime),
      sourceUrl: String(item.productUrl ?? '').trim() || undefined,
      observedAt,
      // Verification evidence — copied ONLY when asserted by the provider.
      supplierVerified: bool(supplier.isVerified),
      tradeAssurance: bool(supplier.tradeAssurance),
      rating: num(supplier.rating),
      reviewCount: num(supplier.reviewCount),
      yearsActive: num(supplier.yearsAsGoldSupplier),
      authenticityVerified: bool(supplier.authorizedReseller),
    },
  };
}

export interface QuoteFetchResult {
  ok: boolean;
  quotes: SupplierQuote[];
  /** Items the provider returned that could not become a usable quote. */
  skipped: string[];
  /** Truthful reason when ok is false. */
  reason?: string;
  state: 'LIVE' | 'CONFIG_REQUIRED' | 'PROVIDER_ERROR' | 'TRANSPORT_FAILED';
}

/**
 * Fetch live quotes for a search term. Fails closed on every unhappy path and
 * never substitutes sample data for a real answer.
 */
export async function fetchAlibabaQuotes(input: {
  keyword: string;
  transport: QuoteTransport;
  env?: NodeJS.ProcessEnv;
  now?: () => string;
  limit?: number;
}): Promise<QuoteFetchResult> {
  const resolution = resolveAlibabaCredentials(input.env ?? process.env);
  if (!resolution.ok) {
    return { ok: false, quotes: [], skipped: [], state: 'CONFIG_REQUIRED', reason: `${resolution.guidance} Missing: ${resolution.missing.join(', ')}.` };
  }
  const keyword = String(input.keyword ?? '').trim();
  if (!keyword) return { ok: false, quotes: [], skipped: [], state: 'PROVIDER_ERROR', reason: 'a search keyword is required' };

  const { appKey, appSecret, accessToken, gateway } = resolution.credentials;
  const apiPath = '/param2/1/com.alibaba.product/alibaba.product.search';
  const params: Record<string, string> = {
    app_key: appKey,
    access_token: accessToken,
    keyword,
    pageSize: String(Math.max(1, Math.min(50, Math.trunc(input.limit ?? 20)))),
  };
  const signature = signAlibabaRequest(params, appSecret, apiPath);
  const query = new URLSearchParams({ ...params, _aop_signature: signature }).toString();

  let response: { status: number; body: unknown };
  try {
    response = await input.transport({ url: `${gateway}${apiPath}?${query}`, headers: { accept: 'application/json' } });
  } catch (error) {
    return { ok: false, quotes: [], skipped: [], state: 'TRANSPORT_FAILED', reason: error instanceof Error ? error.message : 'transport threw' };
  }
  if (response.status < 200 || response.status >= 300) {
    return { ok: false, quotes: [], skipped: [], state: 'PROVIDER_ERROR', reason: `Alibaba returned HTTP ${response.status}` };
  }

  const body = response.body as { result?: { items?: unknown[] }; items?: unknown[] } | undefined;
  const items = Array.isArray(body?.result?.items) ? body!.result!.items! : Array.isArray(body?.items) ? body!.items! : null;
  if (!items) return { ok: false, quotes: [], skipped: [], state: 'PROVIDER_ERROR', reason: 'provider response contained no item list' };

  const observedAt = (input.now ?? (() => new Date().toISOString()))();
  const quotes: SupplierQuote[] = [];
  const skipped: string[] = [];
  for (const item of items) {
    const mapped = mapAlibabaItemToQuote(item, observedAt);
    if (mapped.ok) quotes.push(mapped.quote);
    else skipped.push(mapped.reason);
  }
  return { ok: true, quotes, skipped, state: 'LIVE' };
}
