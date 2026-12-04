// CJ DROPSHIPPING PRODUCT FEED — real products, real prices, real images.
//
// Why this is the zero-capital lane: CJ ships SINGLE units. The customer pays
// first, the supplier ships one item, and no inventory is ever fronted. Alibaba
// is a wholesale instrument (MOQs of 50-500 units) and is the wrong tool for
// proving a business from nothing; this is the right one.
//
// It also fills the storefront's honest "image pending" slots — CJ supplies
// product photography, which is the single biggest visual gap in the generated
// store.
//
// Boundaries, enforced:
//  - No CJ_ACCESS_TOKEN => inert, with the exact fix stated. Never a placeholder
//    product, never a scraped listing.
//  - Prices arriving from the feed are marked priceVerified, because they came
//    from a real supplier. Anything the feed omits stays undefined.
//  - Selling price is computed from the founder's margin rule, never guessed.
//  - This is a READ lane. It cannot place an order.

import type { StorefrontProduct } from './codegen-storefront.js';

export interface CjCredentials { apiKey: string; email: string; base: string }

export type CjResolution =
  | { ok: true; credentials: CjCredentials }
  | { ok: false; state: 'CONFIG_REQUIRED'; reason: string };

const CJ_BASE = 'https://developers.cjdropshipping.com/api2.0/v1';

export function resolveCjCredentials(env: NodeJS.ProcessEnv = process.env): CjResolution {
  const apiKey = String(env.CJ_ACCESS_TOKEN ?? env.CJ_API_KEY ?? '').trim();
  const email = String(env.CJ_EMAIL ?? '').trim();
  if (!apiKey) {
    return {
      ok: false,
      state: 'CONFIG_REQUIRED',
      reason: 'CJ_ACCESS_TOKEN is not set. Sign up free at cjdropshipping.com (no business registration required), open Authorization → API, and paste the API key. I will not invent products or scrape listings.',
    };
  }
  if (!email) {
    return {
      ok: false,
      state: 'CONFIG_REQUIRED',
      // The CJ dashboard key is an API KEY, not a bearer token: it must be
      // exchanged for a short-lived access token, and the exchange is keyed by
      // the account email. Without it every call returns HTTP 401.
      reason: 'CJ_EMAIL is not set. CJ exchanges your API key for a 15-day access token and needs the account email to do it. Add CJ_EMAIL=<your cj login email>.',
    };
  }
  return { ok: true, credentials: { apiKey, email, base: String(env.CJ_API_BASE ?? CJ_BASE).trim() || CJ_BASE } };
}

/**
 * Exchange the dashboard API key for a short-lived access token. CJ issues a
 * 15-day token; it is cached in-process so a burst of product calls performs one
 * exchange, and a failed exchange is reported truthfully rather than retried blind.
 */
// Keyed by the CREDENTIALS that produced it. An unkeyed cache would hand one
// account's token to another account's request the moment the env changed.
let tokenCache: { key: string; token: string; expiresAt: number } | null = null;

/** Clear the cached access token (used by tests and on credential rotation). */
export function resetCjTokenCache(): void { tokenCache = null; }

export async function getCjAccessToken(input: {
  transport: FeedTransport;
  env?: NodeJS.ProcessEnv;
  now?: () => number;
  pacing?: PacingOptions;
}): Promise<{ ok: true; token: string } | { ok: false; reason: string }> {
  const resolution = resolveCjCredentials(input.env ?? process.env);
  if (!resolution.ok) return { ok: false, reason: resolution.reason };
  const nowMs = (input.now ?? (() => Date.now()))();
  const { apiKey, email, base } = resolution.credentials;
  const cacheKey = `${email}::${apiKey}`;
  if (tokenCache && tokenCache.key === cacheKey && tokenCache.expiresAt > nowMs + 60_000) {
    return { ok: true, token: tokenCache.token };
  }
  let response: { status: number; body: unknown };
  try {
    response = await pacedCall(input.transport, {
      url: `${base}/authentication/getAccessToken`,
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({ email, password: apiKey }),
    }, input.pacing ?? {});
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'token exchange threw' };
  }
  const body = response.body as { data?: { accessToken?: string; accessTokenExpiryDate?: string }; message?: string; result?: boolean } | undefined;
  const token = String(body?.data?.accessToken ?? '').trim();
  if (response.status < 200 || response.status >= 300 || !token) {
    return { ok: false, reason: body?.message || `CJ token exchange failed (HTTP ${response.status})` };
  }
  // Cache conservatively: 14 days, one short of CJ's 15, so it never goes stale mid-call.
  tokenCache = { key: cacheKey, token, expiresAt: nowMs + 14 * 24 * 60 * 60 * 1000 };
  return { ok: true, token };
}

// ── Rate-limit pacing ──────────────────────────────────────────────────────
// Measured against the live API: firing keyword searches back to back returned
// EMPTY product lists rather than an error, so the caller sees "no inventory"
// when the truth is "you were throttled". Silent wrong answers are worse than
// slow ones, so calls are paced and throttle responses are retried.

export interface PacingOptions {
  /** Minimum gap between outbound CJ calls. */
  minIntervalMs?: number;
  /** How many times to retry a throttled call before giving up. */
  maxRetries?: number;
  /** Injected for tests so pacing is provable without real waiting. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Observes retry backoffs specifically, distinct from routine pacing waits. */
  onBackoff?: (ms: number, attempt: number) => void;
}

export const DEFAULT_MIN_INTERVAL_MS = 1_100;
export const DEFAULT_MAX_RETRIES = 3;

let lastCallAt = 0;

/** Reset the pacing clock (tests, and after a long idle period). */
export function resetCjPacing(): void { lastCallAt = 0; }

const realSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Wait long enough that this call cannot be throttled by the previous one. */
async function pace(options: PacingOptions): Promise<void> {
  const now = (options.now ?? Date.now)();
  const minInterval = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  const waitFor = lastCallAt === 0 ? 0 : Math.max(0, minInterval - (now - lastCallAt));
  if (waitFor > 0) await (options.sleep ?? realSleep)(waitFor);
  lastCallAt = ((options.now ?? Date.now)());
}

/** CJ signals throttling by HTTP 429 or a rate-limit message in a 200 body. */
export function isThrottled(response: { status: number; body: unknown }): boolean {
  if (response.status === 429) return true;
  const message = String((response.body as { message?: string } | undefined)?.message ?? '');
  return /too many request|rate ?limit|frequenc|请求过于频繁/i.test(message);
}

/**
 * Perform a paced, retrying CJ call. Backoff doubles per attempt so a throttled
 * account recovers instead of hammering the limit.
 */
export async function pacedCall(
  transport: FeedTransport,
  request: { url: string; headers: Record<string, string>; body?: string },
  options: PacingOptions = {},
): Promise<{ status: number; body: unknown; attempts: number; throttled: boolean }> {
  const maxRetries = Math.max(0, options.maxRetries ?? DEFAULT_MAX_RETRIES);
  const sleep = options.sleep ?? realSleep;
  const baseInterval = options.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;
  let attempts = 0;
  let throttled = false;
  for (;;) {
    await pace(options);
    attempts += 1;
    const response = await transport(request);
    if (!isThrottled(response)) return { ...response, attempts, throttled };
    throttled = true;
    if (attempts > maxRetries) {
      // Do NOT return an empty product list here — the caller must be able to
      // tell "throttled" apart from "no inventory".
      return { ...response, attempts, throttled };
    }
    const backoffMs = baseInterval * Math.pow(2, attempts - 1);
    options.onBackoff?.(backoffMs, attempts);
    await sleep(backoffMs);
  }
}

export interface FeedTransport {
  (input: { url: string; headers: Record<string, string>; body?: string }): Promise<{ status: number; body: unknown }>;
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  return Number.isFinite(n) ? n : undefined;
}

/** Major-unit supplier price to integer minor units. */
export function priceToMinor(value: unknown): number | undefined {
  const n = num(value);
  if (n === undefined || n <= 0) return undefined;
  return Math.round(n * 100);
}

export interface PricingRule {
  /** Gross margin the founder requires, in basis points (5000 = 50%). */
  targetMarginBasisPoints: number;
  /** Never list below this, so pennies of margin do not become a listing. */
  minimumPriceMinor: number;
}

export const DEFAULT_PRICING: PricingRule = { targetMarginBasisPoints: 5000, minimumPriceMinor: 500 };

/**
 * Retail price from supplier cost. Deterministic arithmetic on the founder's own
 * margin rule — the sell price is never a model's guess.
 * cost / (1 - margin), rounded up to a .99 price point.
 */
export function retailPriceFor(costMinor: number, rule: PricingRule = DEFAULT_PRICING): number {
  const bp = Math.max(0, Math.min(9_500, Math.trunc(rule.targetMarginBasisPoints)));
  const raw = Math.ceil((costMinor * 10_000) / (10_000 - bp));
  const floored = Math.max(raw, rule.minimumPriceMinor);
  // Round UP to the next .99 so listings read as retail, never as a raw number.
  const dollars = Math.ceil((floored - 99) / 100);
  return Math.max(rule.minimumPriceMinor, dollars * 100 + 99);
}

export interface CjMapResult {
  product: StorefrontProduct;
  /** Supplier cost, kept server-side ONLY — never rendered publicly. */
  sourceCostMinor: number;
}

/**
 * Map one CJ item to a storefront product. Total and fail-closed: an item without
 * a usable price, id or name is rejected rather than coerced into a listing.
 */
export function mapCjItemToProduct(raw: unknown, rule: PricingRule = DEFAULT_PRICING): { ok: true; value: CjMapResult } | { ok: false; reason: string } {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'item is not an object' };
  const item = raw as Record<string, unknown>;

  const id = String(item.pid ?? item.productId ?? '').trim();
  if (!id) return { ok: false, reason: 'item has no product id' };
  const name = String(item.productNameEn ?? item.productName ?? '').trim();
  if (!name) return { ok: false, reason: `item ${id} has no name` };

  const costMinor = priceToMinor(item.sellPrice ?? item.productPrice);
  if (costMinor === undefined) return { ok: false, reason: `item ${id} has no usable supplier price` };

  const image = String(item.productImage ?? item.productImageSet ?? '').trim();
  const imageUrl = /^https?:\/\//i.test(image) ? image : undefined;

  return {
    ok: true,
    value: {
      sourceCostMinor: costMinor,
      product: {
        id: `cj-${id}`,
        name: name.slice(0, 120),
        priceMinor: retailPriceFor(costMinor, rule),
        sourceCostMinor: costMinor,
        // The price came from a real supplier feed, so it is not indicative.
        priceVerified: true,
        imageUrl,
        blurb: String(item.productDescription ?? '').replace(/<[^>]+>/g, '').trim().slice(0, 140) || undefined,
      },
    },
  };
}

export interface FeedResult {
  ok: boolean;
  products: StorefrontProduct[];
  skipped: string[];
  state: 'LIVE' | 'CONFIG_REQUIRED' | 'PROVIDER_ERROR' | 'TRANSPORT_FAILED' | 'THROTTLED';
  reason?: string;
}

/** Fetch a real product feed for a keyword. Fails closed on every unhappy path. */
/**
 * Does this product actually match what was searched for?
 *
 * CJ's keyword search matches ANY word, so "wireless earbuds" returned
 * "Comfortable Wireless Plus-size Seamless Lingerie" and "smart glasses"
 * returned "Glasses Repair Spray". Listing those under a premium tech storefront
 * is worse than listing nothing.
 *
 * The rule: EVERY significant word of the search must appear in the product
 * name. "Smart watch" must match both "smart" AND "watch", so a "smart
 * playhouse" is rejected. Strict on purpose — a missing product costs nothing,
 * an absurd one costs the store.
 */
export function productMatchesKeyword(productName: string, keyword: string): boolean {
  const name = String(productName ?? '').toLowerCase();
  const terms = String(keyword ?? '').toLowerCase().split(/\s+/).filter((t) => t.length > 2);
  if (terms.length === 0) return false;
  return terms.every((term) => {
    // Word-boundary match on the stem, so plurals count but substrings do not.
    const stem = term.replace(/(?:es|s)$/, '');
    return new RegExp(`\\b${stem}(?:e?s)?\\b`, 'i').test(name);
  });
}

export async function fetchCjProducts(input: {
  keyword: string;
  transport: FeedTransport;
  env?: NodeJS.ProcessEnv;
  limit?: number;
  rule?: PricingRule;
  pacing?: PacingOptions;
}): Promise<FeedResult> {
  const resolution = resolveCjCredentials(input.env ?? process.env);
  if (!resolution.ok) return { ok: false, products: [], skipped: [], state: 'CONFIG_REQUIRED', reason: resolution.reason };

  const keyword = String(input.keyword ?? '').trim();
  if (!keyword) return { ok: false, products: [], skipped: [], state: 'PROVIDER_ERROR', reason: 'a search keyword is required' };

  const { base } = resolution.credentials;
  // Exchange the API key for an access token FIRST — sending the raw key as a
  // bearer is what produced HTTP 401 against the live API.
  const auth = await getCjAccessToken({ transport: input.transport, env: input.env, pacing: input.pacing });
  if (!auth.ok) return { ok: false, products: [], skipped: [], state: 'PROVIDER_ERROR', reason: auth.reason };
  const accessToken = auth.token;
  const url = new URL(`${base}/product/list`);
  url.searchParams.set('pageNum', '1');
  url.searchParams.set('pageSize', String(Math.max(1, Math.min(50, Math.trunc(input.limit ?? 12)))));
  url.searchParams.set('productNameEn', keyword);

  let response: { status: number; body: unknown };
  try {
    response = await pacedCall(input.transport, { url: url.toString(), headers: { 'CJ-Access-Token': accessToken, accept: 'application/json' } }, input.pacing ?? {});
  } catch (error) {
    return { ok: false, products: [], skipped: [], state: 'TRANSPORT_FAILED', reason: error instanceof Error ? error.message : 'transport threw' };
  }
  if (isThrottled(response)) {
    // Distinct from "no products": an empty list here would read as no inventory.
    return { ok: false, products: [], skipped: [], state: 'THROTTLED', reason: 'CJ rate-limited this request after retries. The products exist; the account is being throttled. Slow the request rate or retry shortly.' };
  }
  if (response.status < 200 || response.status >= 300) {
    return { ok: false, products: [], skipped: [], state: 'PROVIDER_ERROR', reason: `CJ returned HTTP ${response.status}` };
  }

  const body = response.body as { data?: { list?: unknown[] }; result?: boolean; message?: string } | undefined;
  const list = Array.isArray(body?.data?.list) ? body!.data!.list! : null;
  if (!list) return { ok: false, products: [], skipped: [], state: 'PROVIDER_ERROR', reason: body?.message || 'CJ response contained no product list' };

  const products: StorefrontProduct[] = [];
  const skipped: string[] = [];
  // CJ lists the same item under several ids. A storefront showing the same
  // speaker twice reads as careless, which is the opposite of "premium".
  const seenNames = new Set<string>();
  for (const item of list) {
    // RELEVANCE GATE, before anything else. CJ's search matches ANY query word,
    // so "wireless earbuds" returned "Comfortable Wireless Plus-size Seamless
    // Lingerie" and "smart glasses" returned "Glasses Repair Spray". Listing
    // those on a premium storefront is worse than listing nothing: it destroys
    // credibility with the first customer who sees it.
    const name = String((item as { productNameEn?: string; productName?: string })?.productNameEn
      ?? (item as { productName?: string })?.productName ?? '');
    if (!productMatchesKeyword(name, input.keyword)) {
      skipped.push(`off-topic for "${input.keyword}": ${name.slice(0, 60)}`);
      continue;
    }
    const dedupeKey = name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (seenNames.has(dedupeKey)) { skipped.push(`duplicate listing: ${name.slice(0, 50)}`); continue; }
    const mapped = mapCjItemToProduct(item, input.rule ?? DEFAULT_PRICING);
    if (mapped.ok) { seenNames.add(dedupeKey); products.push(mapped.value.product); }
    else skipped.push(mapped.reason);
  }
  return { ok: true, products, skipped, state: 'LIVE' };
}

// ── Shipping time to the US ────────────────────────────────────────────────
// Ronin Supply rule: no product goes live without a verified shipping estimate.
// CJ prices freight per VARIANT, so the product's variant id is read first
// (product/query), then logistic/freightCalculate returns every logistics option
// with its delivery window ("logisticAging", e.g. "7-12" days) and its price.
// Same doctrine as the product feed: a window CJ did not state is never guessed.

/** Production transport: POST when a body is sent (token exchange, freight), GET otherwise. */
export const nodeFeedTransport: FeedTransport = async ({ url, headers, body }) => {
  const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers, body });
  const parsed = await response.json().catch(() => ({}));
  return { status: response.status, body: parsed };
};

export interface CjVariant {
  vid: string;
  name?: string;
  /** Supplier cost of this variant in minor units, when CJ states one. */
  costMinor?: number;
}

export interface CjProductDetail {
  pid: string;
  name: string;
  imageUrl?: string;
  costMinor?: number;
  variants: CjVariant[];
}

export type CjReadFailure = { ok: false; state: FeedResult['state']; reason: string };

async function cjAuthorizedCall(input: {
  transport: FeedTransport;
  env?: NodeJS.ProcessEnv;
  pacing?: PacingOptions;
  path: string;
  query?: Record<string, string>;
  body?: unknown;
}): Promise<{ ok: true; body: unknown } | CjReadFailure> {
  const resolution = resolveCjCredentials(input.env ?? process.env);
  if (!resolution.ok) return { ok: false, state: 'CONFIG_REQUIRED', reason: resolution.reason };
  const auth = await getCjAccessToken({ transport: input.transport, env: input.env, pacing: input.pacing });
  if (!auth.ok) return { ok: false, state: 'PROVIDER_ERROR', reason: auth.reason };
  const url = new URL(`${resolution.credentials.base}${input.path}`);
  for (const [key, value] of Object.entries(input.query ?? {})) url.searchParams.set(key, value);
  const headers: Record<string, string> = { 'CJ-Access-Token': auth.token, accept: 'application/json' };
  if (input.body !== undefined) headers['content-type'] = 'application/json';
  let response: { status: number; body: unknown };
  try {
    response = await pacedCall(input.transport, {
      url: url.toString(),
      headers,
      ...(input.body !== undefined ? { body: JSON.stringify(input.body) } : {}),
    }, input.pacing ?? {});
  } catch (error) {
    return { ok: false, state: 'TRANSPORT_FAILED', reason: error instanceof Error ? error.message : 'transport threw' };
  }
  if (isThrottled(response)) return { ok: false, state: 'THROTTLED', reason: 'CJ rate-limited this request after retries. Retry shortly.' };
  if (response.status < 200 || response.status >= 300) return { ok: false, state: 'PROVIDER_ERROR', reason: `CJ returned HTTP ${response.status}` };
  return { ok: true, body: response.body };
}

/** Read one CJ product with its variants (the freight API needs a variant id). */
export async function fetchCjProductDetail(input: {
  pid: string;
  transport: FeedTransport;
  env?: NodeJS.ProcessEnv;
  pacing?: PacingOptions;
}): Promise<{ ok: true; product: CjProductDetail } | CjReadFailure> {
  const pid = String(input.pid ?? '').trim();
  if (!pid) return { ok: false, state: 'PROVIDER_ERROR', reason: 'a CJ product id (pid) is required' };
  const call = await cjAuthorizedCall({ ...input, path: '/product/query', query: { pid } });
  if (!call.ok) return call;
  const body = call.body as { data?: Record<string, unknown>; message?: string } | undefined;
  const data = body?.data;
  if (!data || typeof data !== 'object') return { ok: false, state: 'PROVIDER_ERROR', reason: body?.message || `CJ returned no product for ${pid}` };
  const name = String(data.productNameEn ?? data.productName ?? '').trim();
  if (!name) return { ok: false, state: 'PROVIDER_ERROR', reason: `CJ product ${pid} has no name` };
  const variants: CjVariant[] = [];
  for (const raw of Array.isArray(data.variants) ? data.variants : []) {
    const v = raw as Record<string, unknown>;
    const vid = String(v?.vid ?? '').trim();
    if (!vid) continue;
    const variantName = String(v.variantNameEn ?? v.variantName ?? '').trim();
    variants.push({ vid, ...(variantName ? { name: variantName } : {}), ...(priceToMinor(v.variantSellPrice) ? { costMinor: priceToMinor(v.variantSellPrice) } : {}) });
  }
  const image = String(data.productImage ?? '').trim();
  return {
    ok: true,
    product: {
      pid,
      name: name.slice(0, 120),
      ...(/^https?:\/\//i.test(image) ? { imageUrl: image } : {}),
      ...(priceToMinor(data.sellPrice) ? { costMinor: priceToMinor(data.sellPrice) } : {}),
      variants,
    },
  };
}

export interface CjShippingOption {
  method: string;
  minDays: number;
  maxDays: number;
  costMinor: number;
}

/** "7-12" → 7..12, "5" → 5..5. Anything else is not a window and is rejected. */
export function parseLogisticAging(value: unknown): { minDays: number; maxDays: number } | null {
  const match = /^\s*(\d{1,3})\s*(?:[-~–]\s*(\d{1,3}))?\s*(?:days?)?\s*$/i.exec(String(value ?? ''));
  if (!match) return null;
  const minDays = Number(match[1]);
  const maxDays = match[2] === undefined ? minDays : Number(match[2]);
  if (minDays < 1 || maxDays < minDays) return null;
  return { minDays, maxDays };
}

/**
 * Shipping options and delivery windows for one variant to a destination. The
 * cheapest option is selected so the estimate matches the method a dropship
 * order actually ships with; every option is returned for the operator.
 */
export async function fetchCjShippingEstimate(input: {
  vid: string;
  quantity?: number;
  /** "CN" for China warehouses, "US" when CJ holds the variant in a US warehouse. */
  startCountryCode?: string;
  endCountryCode?: string;
  transport: FeedTransport;
  env?: NodeJS.ProcessEnv;
  pacing?: PacingOptions;
}): Promise<{ ok: true; origin: string; destination: string; options: CjShippingOption[]; selected: CjShippingOption; skipped: string[] } | CjReadFailure> {
  const vid = String(input.vid ?? '').trim();
  if (!vid) return { ok: false, state: 'PROVIDER_ERROR', reason: 'a CJ variant id (vid) is required for a freight quote' };
  const origin = String(input.startCountryCode ?? 'CN').trim().toUpperCase();
  const destination = String(input.endCountryCode ?? 'US').trim().toUpperCase();
  const quantity = Math.max(1, Math.trunc(input.quantity ?? 1));
  const call = await cjAuthorizedCall({
    ...input,
    path: '/logistic/freightCalculate',
    body: { startCountryCode: origin, endCountryCode: destination, products: [{ quantity, vid }] },
  });
  if (!call.ok) return call;
  const body = call.body as { data?: unknown; message?: string } | undefined;
  if (!Array.isArray(body?.data)) return { ok: false, state: 'PROVIDER_ERROR', reason: body?.message || 'CJ freight response contained no logistics options' };
  const options: CjShippingOption[] = [];
  const skipped: string[] = [];
  for (const raw of body!.data as unknown[]) {
    const item = raw as Record<string, unknown>;
    const method = String(item?.logisticName ?? '').trim();
    const window = parseLogisticAging(item?.logisticAging);
    const costMinor = num(item?.logisticPrice) === undefined ? undefined : Math.round(num(item?.logisticPrice)! * 100);
    if (!method || !window || costMinor === undefined || costMinor < 0) {
      skipped.push(`${method || 'unnamed option'}: no usable delivery window or price`);
      continue;
    }
    options.push({ method, ...window, costMinor });
  }
  if (options.length === 0) return { ok: false, state: 'PROVIDER_ERROR', reason: `CJ quoted no option with a stated delivery window from ${origin} to ${destination}` };
  const selected = [...options].sort((a, b) => a.costMinor - b.costMinor || a.maxDays - b.maxDays)[0];
  return { ok: true, origin, destination, options, selected, skipped };
}
