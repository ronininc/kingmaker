import {
  listLoginPortalSessions,
  type PortalProviderAdapter,
  type PortalSessionState,
  type PortalSessionStatus,
} from './governed-browser-write-runtime.js';
import { LOGIN_PORTAL_ADAPTERS } from '../connectors/login-portal-registry.js';

// ── Multi-store STATUS command deck (READS ONLY — never writes) ──────────────
// One place that enumerates the WHOLE live store fleet (every provider, every
// account) through the SAME governed login-portal runtime the connectors write
// through, and, for each store that is actually LIVE, reads back a revenue/status
// snapshot through that store's own governed session. It reuses the fleet
// enumeration (listLoginPortalSessions) rather than inventing a second registry.
//
// Two hard rules keep this honest:
//   1. It never fabricates a number. A LIVE store whose revenue could not be read
//      reports READ_FAILED (or READ_PENDING when the governed-session read seam is
//      not wired yet) — not a zero, not a guess.
//   2. It performs NO writes. Merchant writes remain voice-gated and live only in
//      the write runtime; this deck is a pure observer.

export type StoreStatusLevel =
  | 'LIVE'                 // session live AND a revenue figure was read
  | 'AWAITING_LOGIN'       // sign-in window open, operator has not finished
  | 'EXPIRED'              // session aged out; re-open the portal
  | 'BROWSER_UNAVAILABLE'  // managed browser runtime not installed
  | 'OFFLINE'              // no session on record for this store
  | 'READ_PENDING'         // session live, but the governed-session read seam is not wired yet
  | 'READ_FAILED';         // session live, read attempted, but no figure came back

export interface StoreStatus {
  provider: string;
  account: string;
  displayName: string;
  status: StoreStatusLevel;
  revenue?: number;
  currency?: string;
  concerns: string[];
  lastReadAt: string;
}

// One provider's revenue/status reader. It is handed a live page (through the
// governed session) and extracts a money figure — best-effort and FAIL CLOSED,
// exactly like the write ops. `page` is a Playwright Page, typed `unknown` across
// the lazy-import boundary; readers cast at the edge.
export interface RevenueReadContext { page: unknown; provider: string; account: string; }
export interface StoreRevenueReading {
  ok: boolean;
  revenue?: number;
  currency?: string;
  raw?: string;
  reason?: string;
}
export type ProviderRevenueReader = (ctx: RevenueReadContext) => Promise<StoreRevenueReading>;

// The read-through unit. Given a live session it must obtain that store's page and
// run `reader` against it. Injectable so a test can prove the whole deck with a
// FAKE page and no real login. The default implementation feature-detects the
// governed-session read that lands in the login-portal runtime (see below).
export type StoreReader = (input: {
  session: PortalSessionState;
  adapter: PortalProviderAdapter | undefined;
  reader: ProviderRevenueReader;
}) => Promise<StoreRevenueReading | null>;

// A per-store baseline the concern comparator checks against. Deliberately tiny —
// the real comparator (below) will pull far richer signals.
export interface StoreBaseline {
  revenueFloor?: number;
  currency?: string;
  note?: string;
  /** The store's own recent revenue reads, oldest→newest — drives sudden-drop + stall detection.
   *  Optional: a baseline without it keeps the floor-only behaviour. */
  recentRevenue?: number[];
  /** Percent drop vs the prior read that counts as a concern (default 25). */
  dropThresholdPct?: number;
}

export interface StoreStatusDeps {
  /** Enumerate the fleet. Defaults to the live login-portal sessions across every adapter. */
  listSessions?: (tenantId: string) => PortalSessionState[] | Promise<PortalSessionState[]>;
  /** Obtain a live page for a store and run the reader. Defaults to the governed-session read seam. */
  readStore?: StoreReader;
  /** Per-provider revenue readers. Defaults to PROVIDER_REVENUE_READERS. */
  readers?: Record<string, ProviderRevenueReader>;
  /** Per-store baselines, keyed by `${provider}:${account}`. */
  baselines?: Record<string, StoreBaseline>;
}

const CURRENCY_BY_SYMBOL: Record<string, string> = { '$': 'USD', '£': 'GBP', '€': 'EUR', '¥': 'JPY' };
const CURRENCY_CODE = /\b(USD|GBP|EUR|JPY|CAD|AUD|CHF|CNY|INR)\b/;

/** Parse a money string like "$4,200.00" or "USD 1200" into an amount + currency. Fail-soft. */
export function parseMoney(raw: string): { amount?: number; currency?: string } {
  const text = String(raw ?? '');
  let currency: string | undefined;
  const code = text.match(CURRENCY_CODE);
  if (code) currency = code[1];
  else for (const sym of Object.keys(CURRENCY_BY_SYMBOL)) if (text.includes(sym)) { currency = CURRENCY_BY_SYMBOL[sym]; break; }
  const digits = text.replace(/[^0-9.,-]/g, '');
  if (!/[0-9]/.test(digits)) return { currency };
  const amount = Number(digits.replace(/,/g, ''));
  return Number.isFinite(amount) ? { amount, currency } : { currency };
}

function formatMoney(amount?: number, currency?: string): string {
  if (amount == null || !Number.isFinite(amount)) return 'unknown';
  const n = amount.toLocaleString(undefined, { minimumFractionDigits: 0, maximumFractionDigits: 2 });
  return currency ? `${n} ${currency}` : n;
}

/** Best-effort: try each selector; parse the first that yields a money figure. Fails closed. */
async function readMoneyFromPage(page: unknown, selectors: string[]): Promise<StoreRevenueReading> {
  const p = page as any;
  for (const sel of selectors) {
    try {
      const loc = p?.locator?.(sel)?.first?.();
      if (!loc) continue;
      const count = await loc.count?.();
      if (!count) continue;
      const raw = String((await loc.textContent?.()) ?? '').trim();
      const { amount, currency } = parseMoney(raw);
      if (amount != null) return { ok: true, revenue: amount, currency, raw };
    } catch { /* try next selector */ }
  }
  return { ok: false, reason: 'No revenue figure was found on the dashboard (admin UI/locale may differ). Nothing was claimed.' };
}

// Per-provider revenue readers. Selectors are best-effort admin-UI probes; each
// FAILS CLOSED. Alibaba is a sourcing/RFQ surface with no store revenue, so it
// reports that honestly rather than inventing a figure.
export const PROVIDER_REVENUE_READERS: Record<string, ProviderRevenueReader> = {
  shopify: (ctx) => readMoneyFromPage(ctx.page, [
    '[data-testid="total-sales-value"]',
    '[data-testid="total-sales"]',
    '[aria-label*="Total sales"]',
    '.total-sales-value',
    'text=/total sales/i',
  ]),
  clover: (ctx) => readMoneyFromPage(ctx.page, [
    '[data-testid="net-sales-value"]',
    '[data-testid="net-sales"]',
    '[aria-label*="Net Sales"]',
    '.reporting-net-sales',
    'text=/net sales/i',
  ]),
  alibaba: async () => ({ ok: false, reason: 'Alibaba is a sourcing/RFQ surface; it has no store revenue to read.' }),
};

const noReaderRegistered: ProviderRevenueReader = async (ctx) => ({ ok: false, reason: `No revenue reader is registered for provider "${ctx.provider}" yet.` });

/**
 * Default read-through: obtain the store's page through its governed login-portal
 * session and run the reader.
 *
 * SEAM (task #17): the login-portal write runtime is growing a read-through helper
 *   readThroughGovernedSession({ provider, adapter, tenantId, read })
 * that opens the store's PERSISTED headless profile, hands the live page to `read`,
 * and returns its result. We feature-detect it so this deck lights up the instant
 * that lands — and until then a LIVE store honestly returns READ_PENDING (via a
 * null reading) rather than a fabricated number. Reads only; never writes.
 */
export const defaultStoreReader: StoreReader = async ({ session, adapter, reader }) => {
  if (!adapter) return null; // no adapter for this provider → cannot read → READ_PENDING (never fabricate)
  try {
    const runtime = (await import('./governed-browser-write-runtime.js')) as Record<string, unknown>;
    const readThrough = runtime['readThroughGovernedSession'];
    if (typeof readThrough !== 'function') return null; // seam not wired yet → READ_PENDING
    // readThroughGovernedSession returns a GovernedReadResult { ok, data, reason, status };
    // the reader's revenue figure lives in `data`. Extract it on success; fail closed otherwise.
    const result = await (readThrough as (input: unknown) => Promise<unknown>)({
      provider: session.provider,
      adapter,
      tenantId: session.tenantId,
      read: (page: unknown) => reader({ page, provider: session.provider, account: session.account }),
    }) as { ok?: boolean; data?: StoreRevenueReading | null; reason?: string; status?: string } | null;
    if (!result) return null;
    if (result.ok && result.data) return result.data;
    return { ok: false, reason: result.reason ?? `Governed session read returned no figure (${result.status ?? 'unknown'}); nothing was claimed.` };
  } catch (error) {
    return { ok: false, reason: `Governed session read failed: ${(error as Error).message}. Nothing was claimed.` };
  }
};

/**
 * Concern comparator. Flags anomalies against a store's baseline. Pure + side-effect free (READS ONLY).
 *
 * Implemented signals:
 *   • static revenue floor, and
 *   • (1) the store's OWN historical trend — sudden drop + stall — from baseline.recentRevenue.
 * TODO(real-comparator): still to cross-check, each with its own data source:
 *   (2) live market/benchmark signals via the native internet reach-out lane,
 *   (3) an operator targets doc (Google Sheet — needs the Google connector key),
 *   (4) inventory levels — stockouts and pricing drift.
 * Wire those in HERE and keep this function pure.
 */
export function compareStoreConcerns(input: { reading: StoreRevenueReading; baseline?: StoreBaseline }): string[] {
  const concerns: string[] = [];
  const { reading, baseline } = input;
  const currency = reading.currency;
  if (baseline?.revenueFloor != null && reading.revenue != null && reading.revenue < baseline.revenueFloor) {
    concerns.push(
      `Revenue ${formatMoney(reading.revenue, currency)} is below the stored baseline floor of ` +
      `${formatMoney(baseline.revenueFloor, baseline.currency ?? currency)}.`,
    );
  }

  // (1) OWN historical trend. baseline.recentRevenue is oldest→newest prior reads; these checks run
  // only when history is present, so a baseline without it keeps exactly today's floor-only behaviour.
  const history = Array.isArray(baseline?.recentRevenue)
    ? baseline!.recentRevenue.filter((v) => typeof v === 'number' && Number.isFinite(v))
    : [];
  if (reading.revenue != null && history.length >= 1) {
    const prev = history[history.length - 1];
    const dropPct = Number.isFinite(baseline?.dropThresholdPct as number) ? Math.max(0, Number(baseline!.dropThresholdPct)) : 25;
    if (prev > 0 && reading.revenue < prev * (1 - dropPct / 100)) {
      const downPct = Math.round((1 - reading.revenue / prev) * 100);
      concerns.push(
        `Revenue ${formatMoney(reading.revenue, currency)} is down ${downPct}% from the prior read of ` +
        `${formatMoney(prev, baseline?.currency ?? currency)} — a sudden drop.`,
      );
    }
    // Stall: the last two prior reads plus this one all sit within 0.5% of each other.
    if (history.length >= 2) {
      const window = [history[history.length - 2], history[history.length - 1], reading.revenue];
      const max = Math.max(...window);
      const min = Math.min(...window);
      if (max > 0 && max - min <= max * 0.005) {
        concerns.push(
          `Revenue has held flat at ${formatMoney(reading.revenue, currency)} across the last ${window.length} reads — a possible stalled store.`,
        );
      }
    }
  }
  return concerns;
}

function mapNonLiveStatus(status: PortalSessionStatus): StoreStatusLevel {
  switch (status) {
    case 'AWAITING_LOGIN': return 'AWAITING_LOGIN';
    case 'EXPIRED': return 'EXPIRED';
    case 'BROWSER_UNAVAILABLE': return 'BROWSER_UNAVAILABLE';
    default: return 'OFFLINE';
  }
}

function prettyProvider(provider: string): string {
  return provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : provider;
}
function storeDisplayName(session: PortalSessionState): string {
  const account = session.account && session.account !== 'default' ? session.account : '(default account)';
  return `${prettyProvider(session.provider)} · ${account}`;
}

async function buildOneStoreStatus(
  session: PortalSessionState,
  ctx: { readStore: StoreReader; readers: Record<string, ProviderRevenueReader>; baselines?: Record<string, StoreBaseline> },
): Promise<StoreStatus> {
  const base = {
    provider: session.provider,
    account: session.account,
    displayName: storeDisplayName(session),
    concerns: [] as string[],
    lastReadAt: new Date().toISOString(),
  };

  if (session.status !== 'LIVE') {
    return { ...base, status: mapNonLiveStatus(session.status), concerns: [session.reason].filter((r): r is string => Boolean(r)) };
  }

  const adapter = LOGIN_PORTAL_ADAPTERS[session.provider];
  const reader = ctx.readers[session.provider] ?? noReaderRegistered;
  let reading: StoreRevenueReading | null;
  try {
    reading = await ctx.readStore({ session, adapter, reader });
  } catch (error) {
    reading = { ok: false, reason: `Store read threw: ${(error as Error).message}. Nothing was claimed.` };
  }

  if (reading == null) {
    return { ...base, status: 'READ_PENDING', concerns: ['Session is live; the governed-session revenue read is not wired yet, so no figure is claimed.'] };
  }
  if (reading.ok !== true) {
    return { ...base, status: 'READ_FAILED', concerns: [reading.reason ?? 'Revenue could not be read; nothing was claimed.'] };
  }

  const baseline = ctx.baselines?.[`${session.provider}:${session.account}`];
  const concerns = compareStoreConcerns({ reading, baseline });
  return { ...base, status: 'LIVE', revenue: reading.revenue, currency: reading.currency, concerns };
}

/**
 * Enumerate the whole live store fleet and, for every LIVE store, read back a
 * revenue/status snapshot through its governed session. Honest empty state: when
 * no stores are on record this returns []. READS ONLY.
 */
export async function listStoreStatuses(tenantId: string, deps: StoreStatusDeps = {}): Promise<StoreStatus[]> {
  const listSessions = deps.listSessions ?? ((t: string) => listLoginPortalSessions(t, Object.values(LOGIN_PORTAL_ADAPTERS)));
  const readStore = deps.readStore ?? defaultStoreReader;
  const readers = deps.readers ?? PROVIDER_REVENUE_READERS;

  const sessions = await listSessions(tenantId);
  const statuses: StoreStatus[] = [];
  for (const session of sessions) {
    statuses.push(await buildOneStoreStatus(session, { readStore, readers, baselines: deps.baselines }));
  }
  return statuses;
}
