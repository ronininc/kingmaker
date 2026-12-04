#!/usr/bin/env tsx
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { PortalSessionState, PortalSessionStatus } from '../../server/src/runtime/governed-browser-write-runtime.js';
import type { StoreReader, StoreStatus } from '../../server/src/runtime/store-status-aggregator.js';

// Proves the multi-store status command deck (server/src/runtime/store-status-aggregator.ts)
// with FAKE store sessions and FAKE pages — no browser, no real login. It exercises:
//   • fleet enumeration + honest empty state,
//   • the real per-provider revenue readers scraping a fake page,
//   • the concern comparator (below-baseline anomaly),
//   • honest non-fabrication (LIVE-but-unreadable → READ_FAILED; seam-pending → READ_PENDING),
//   • non-LIVE status mapping,
//   • READS ONLY (the module exposes no write path).

const TENANT = 'store-deck-tenant';

// A fake Playwright-ish page: locator(sel).first() → count()/textContent() return
// the same text for any selector, so the reader's first-hit selector wins.
function fakePage(text: string): unknown {
  return { locator: (_sel: string) => ({ first: () => ({ count: async () => 1, textContent: async () => text }) }) };
}

function session(provider: string, account: string, status: PortalSessionStatus, reason = ''): PortalSessionState {
  return { provider, tenantId: TENANT, account, status, adminUrl: null, openedAt: null, authenticatedAt: null, expiresAt: null, reason };
}

async function main(): Promise<void> {
  initMetaGovernanceTestRuntime('solomon-store-status-');
  const agg = await import('../../server/src/runtime/store-status-aggregator.js');
  const { listStoreStatuses, compareStoreConcerns, parseMoney, PROVIDER_REVENUE_READERS, defaultStoreReader } = agg;

  const h = createResultsHarness('STORE STATUS COMMAND DECK');
  h.start();

  // ── unit: money parsing ────────────────────────────────────────────────────
  const usd = parseMoney('$4,200.00');
  h.check('SS-01 parseMoney extracts amount + currency from a symboled, comma-grouped string', usd.amount === 4200 && usd.currency === 'USD', `$4,200.00 → ${JSON.stringify(usd)}`);
  const none = parseMoney('Loading…');
  h.check('SS-02 parseMoney returns no amount for non-money text (fail-soft)', none.amount == null, `"Loading…" → ${JSON.stringify(none)}`);

  // ── unit: a REAL provider reader scrapes a FAKE page ───────────────────────
  const shopReading = await PROVIDER_REVENUE_READERS.shopify({ page: fakePage('Total sales $4,200.00'), provider: 'shopify', account: 'acme' });
  h.check('SS-03 real shopify reader scrapes revenue off a fake page', shopReading.ok === true && shopReading.revenue === 4200, JSON.stringify(shopReading));
  const aliReading = await PROVIDER_REVENUE_READERS.alibaba({ page: fakePage('anything'), provider: 'alibaba', account: 'x' });
  h.check('SS-04 alibaba reader honestly reports it has no store revenue (never fabricates)', aliReading.ok === false && aliReading.revenue == null, JSON.stringify(aliReading));

  // ── unit: comparator flags below-baseline, stays quiet above it ────────────
  const flagged = compareStoreConcerns({ reading: { ok: true, revenue: 850, currency: 'USD' }, baseline: { revenueFloor: 1000, currency: 'USD' } });
  h.check('SS-05 comparator flags revenue below the stored baseline floor', flagged.length === 1 && /below the stored baseline/i.test(flagged[0]), JSON.stringify(flagged));
  const clean = compareStoreConcerns({ reading: { ok: true, revenue: 4200, currency: 'USD' }, baseline: { revenueFloor: 1000 } });
  h.check('SS-06 comparator stays silent when revenue is above the baseline floor', clean.length === 0, JSON.stringify(clean));

  // ── honest empty state ─────────────────────────────────────────────────────
  const empty = await listStoreStatuses(TENANT, { listSessions: () => [] });
  h.check('SS-07 honest empty state: no live stores → empty deck', Array.isArray(empty) && empty.length === 0, `length=${empty.length}`);

  // ── default enumeration path (real listLoginPortalSessions, no sessions on disk) ──
  const defaultFleet = await listStoreStatuses(TENANT);
  h.check('SS-08 default path enumerates the real fleet and is honestly empty with no sessions', Array.isArray(defaultFleet) && defaultFleet.length === 0, `length=${defaultFleet.length}`);

  // ── default read-through with no adapter cannot read → READ_PENDING, never fabricates ──
  const seamReading = await defaultStoreReader({ session: session('shopify', 'acme.myshopify.com', 'LIVE'), adapter: undefined, reader: async () => ({ ok: true, revenue: 1 }) });
  h.check('SS-09 default read-through returns null (READ_PENDING) when no adapter is available', seamReading === null, `seamReading=${JSON.stringify(seamReading)}`);

  // ── full fleet with injected fake pages ────────────────────────────────────
  const pages: Record<string, string> = {
    'acme.myshopify.com': 'Total sales $4,200.00',   // LIVE, above baseline → no concern
    'clover-main': 'Net Sales $850.00',              // LIVE, below baseline → concern
    'empty.myshopify.com': 'Loading…',               // LIVE, page has no figure → READ_FAILED
  };
  const readStore: StoreReader = async ({ session: s, reader }) => {
    if (s.account === 'pending-read') return null;   // simulates seam-pending → READ_PENDING
    return reader({ page: fakePage(pages[s.account] ?? ''), provider: s.provider, account: s.account });
  };
  const fleet: PortalSessionState[] = [
    session('shopify', 'acme.myshopify.com', 'LIVE'),
    session('clover', 'clover-main', 'LIVE'),
    session('alibaba', 'sourcing-1', 'LIVE'),
    session('shopify', 'empty.myshopify.com', 'LIVE'),
    session('shopify', 'pending-read', 'LIVE'),
    session('shopify', 'signing-in.myshopify.com', 'AWAITING_LOGIN', 'A sign-in browser is open.'),
    session('clover', 'stale-clover', 'EXPIRED', 'The governed session expired.'),
  ];
  const statuses = await listStoreStatuses(TENANT, {
    listSessions: () => fleet,
    readStore,
    baselines: { 'clover:clover-main': { revenueFloor: 1000, currency: 'USD' } },
  });
  const by = (provider: string, account: string): StoreStatus | undefined => statuses.find((s) => s.provider === provider && s.account === account);

  h.check('SS-10 deck reports one row per fleet store', statuses.length === fleet.length, `rows=${statuses.length}`);

  const acme = by('shopify', 'acme.myshopify.com');
  h.check('SS-11 LIVE shopify store reports read revenue with no concerns above baseline', !!acme && acme.status === 'LIVE' && acme.revenue === 4200 && acme.currency === 'USD' && acme.concerns.length === 0, JSON.stringify(acme));

  const cloverMain = by('clover', 'clover-main');
  h.check('SS-12 LIVE clover store below baseline flags a revenue concern', !!cloverMain && cloverMain.status === 'LIVE' && cloverMain.revenue === 850 && cloverMain.concerns.length === 1, JSON.stringify(cloverMain));

  const alibaba = by('alibaba', 'sourcing-1');
  h.check('SS-13 alibaba store surfaces READ_FAILED (no fabricated revenue) for a sourcing surface', !!alibaba && alibaba.status === 'READ_FAILED' && alibaba.revenue == null, JSON.stringify(alibaba));

  const emptyShop = by('shopify', 'empty.myshopify.com');
  h.check('SS-14 LIVE store whose page has no figure fails closed to READ_FAILED (never a zero)', !!emptyShop && emptyShop.status === 'READ_FAILED' && emptyShop.revenue == null, JSON.stringify(emptyShop));

  const pendingRead = by('shopify', 'pending-read');
  h.check('SS-15 LIVE store with an unwired read seam is READ_PENDING (no number claimed)', !!pendingRead && pendingRead.status === 'READ_PENDING' && pendingRead.revenue == null, JSON.stringify(pendingRead));

  const awaiting = by('shopify', 'signing-in.myshopify.com');
  h.check('SS-16 AWAITING_LOGIN session maps through with its reason as a concern', !!awaiting && awaiting.status === 'AWAITING_LOGIN' && awaiting.concerns.length === 1, JSON.stringify(awaiting));

  const expired = by('clover', 'stale-clover');
  h.check('SS-17 EXPIRED session maps through and claims no revenue', !!expired && expired.status === 'EXPIRED' && expired.revenue == null, JSON.stringify(expired));

  // ── READS ONLY: the aggregator surface exposes no write/mutate function ─────
  const surface = Object.keys(agg);
  const writeish = surface.filter((k) => /write|mutate|apply|delete|update|create|drive|open/i.test(k));
  h.check('SS-18 aggregator surface exposes no write/mutate function (READS ONLY)', writeish.length === 0, `exports=${surface.join(', ')}`);

  h.finish();
}

main().catch((error) => { console.error(error instanceof Error ? error.stack ?? error.message : 'store status aggregator test failed'); process.exit(1); });
