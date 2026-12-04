// THE DROPSHIPPING STORE, as an operational view.
//
// "Show me my dropshipping store" resolves to this: one evidence box per moving
// part, each probed against the REAL subsystem, plus a spoken summary generated
// from those same boxes.
//
// Every probe here reads actual state — a config resolver, a directory on disk, a
// live order map. None of them report a part as working because it exists in the
// codebase; a part is LIVE only when it can actually do its job right now.

import { existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { buildOperationalView, configRequiredPart, emptyPart, livePart, type OperationalPart, type OperationalView } from './operational-view.js';
import { resolveStripeConfig } from './stripe-checkout-adapter.js';
import { resolveCjCredentials } from './cj-product-feed.js';
import { resolveAlibabaCredentials } from './alibaba-quote-connector.js';

export interface DropshippingProbeInputs {
  /** Where CodeGen writes generated projects. */
  projectsRoot: string;
  /** Live orders from the storefront route. */
  orders: Array<{ id: string; status: string; isTestPayment: boolean; amountMinor: number }>;
  /** Supplier negotiation drafts awaiting approval. */
  draftCount: number;
  /** Ronin Supply sourcing registry, when the tenant has one. */
  sourcing?: { total: number; drafted: number; live: number; demoApproved: boolean };
  env?: NodeJS.ProcessEnv;
  now?: () => string;
}

/** Newest generated storefront on disk, or null. Reads the filesystem, not a cache. */
function newestStorefront(projectsRoot: string): { path: string; pages: number; hasProducts: boolean } | null {
  if (!existsSync(projectsRoot)) return null;
  let newest: { path: string; mtime: number } | null = null;
  for (const entry of readdirSync(projectsRoot)) {
    const dir = join(projectsRoot, entry);
    let s; try { s = statSync(dir); } catch { continue; }
    if (!s.isDirectory()) continue;
    // A storefront is identified by its own generated marker, not by guesswork.
    if (!existsSync(join(dir, 'sitemap.xml')) || !existsSync(join(dir, 'index.html'))) continue;
    if (!newest || s.mtimeMs > newest.mtime) newest = { path: dir, mtime: s.mtimeMs };
  }
  if (!newest) return null;
  const pages = readdirSync(newest.path).filter((f) => f.endsWith('.html')).length;
  let hasProducts = false;
  try {
    const home = readdirSync(newest.path).includes('index.html');
    hasProducts = home && !require('node:fs').readFileSync(join(newest.path, 'index.html'), 'utf8').includes('image pending');
  } catch { hasProducts = false; }
  return { path: newest.path, pages, hasProducts };
}

export async function buildDropshippingView(input: DropshippingProbeInputs): Promise<OperationalView> {
  const env = input.env ?? process.env;

  return buildOperationalView({
    domain: 'dropshipping store',
    now: input.now,
    probes: [
      // 1. THE STOREFRONT — does a generated store actually exist on disk?
      {
        id: 'storefront', label: 'Storefront',
        probe: (): OperationalPart => {
          const store = newestStorefront(input.projectsRoot);
          if (!store) {
            return configRequiredPart('storefront', 'Storefront', 'No storefront has been generated yet.', 'Ask Solomon to build a storefront and it will generate one.');
          }
          return livePart('storefront', 'Storefront',
            `A generated storefront with ${store.pages} pages is on disk.`,
            [{ key: 'pages', value: String(store.pages) }, { key: 'product images', value: store.hasProducts ? 'real' : 'pending' }],
            store.path);
        },
      },

      // 2. PRODUCT FEED — real products with photos, or placeholders?
      {
        id: 'products', label: 'Product feed',
        probe: (): OperationalPart => {
          const cj = resolveCjCredentials(env);
          if (!cj.ok) {
            return configRequiredPart('products', 'Product feed',
              'No supplier feed is connected, so listings show placeholder images and indicative prices.',
              'Sign up free at cjdropshipping.com (no business registration) and set CJ_ACCESS_TOKEN.');
          }
          return livePart('products', 'Product feed', 'CJ Dropshipping is connected; listings can carry real photos and supplier pricing.');
        },
      },

      // 3. CHECKOUT — can the store actually take a payment right now?
      {
        id: 'checkout', label: 'Checkout',
        probe: (): OperationalPart => {
          const stripe = resolveStripeConfig(env);
          if (!stripe.ok) {
            return configRequiredPart('checkout', 'Checkout', 'The store cannot take a payment yet.', 'Add a Stripe key: STRIPE_SECRET_KEY=sk_test_… (free, no business verification).');
          }
          const testing = stripe.config.mode === 'TEST';
          return {
            id: 'checkout', label: 'Checkout', state: 'LIVE',
            detail: testing
              ? 'Checkout works, in TEST mode. Payments complete but no real money moves.'
              : 'Checkout is LIVE. Real payments will be taken.',
            metrics: [{ key: 'mode', value: stripe.config.mode }],
          };
        },
      },

      // 4. ORDERS — the phone-free fulfilment queue.
      {
        id: 'orders', label: 'Orders',
        probe: (): OperationalPart => {
          const paid = input.orders.filter((o) => o.status === 'PAID');
          const real = paid.filter((o) => !o.isTestPayment);
          if (input.orders.length === 0) {
            return emptyPart('orders', 'Orders', 'No orders have been placed yet.');
          }
          const revenueMinor = real.reduce((sum, o) => sum + o.amountMinor, 0);
          return livePart('orders', 'Orders',
            `${input.orders.length} order(s) captured; ${paid.length} paid and awaiting fulfilment.`,
            [
              { key: 'captured', value: String(input.orders.length) },
              { key: 'awaiting fulfilment', value: String(paid.length) },
              // Test payments are NEVER counted as revenue.
              { key: 'real revenue', value: `$${(revenueMinor / 100).toFixed(2)}` },
              { key: 'test payments', value: String(paid.length - real.length) },
            ]);
        },
      },

      // 5. SUPPLIER SOURCING — can Solomon negotiate for stock?
      {
        id: 'sourcing', label: 'Supplier sourcing',
        probe: (): OperationalPart => {
          const sourced = input.sourcing;
          if (sourced && sourced.total > 0) {
            return livePart('sourcing', 'Supplier sourcing',
              sourced.demoApproved
                ? `${sourced.total} product(s) sourced with cost, US shipping time, and supplier; ${sourced.live} live.`
                : `${sourced.total} product(s) sourced; nothing goes live until you approve the three-product demo.`,
              [
                { key: 'sourced', value: String(sourced.total) },
                { key: 'listing drafts', value: String(sourced.drafted) },
                { key: 'live', value: String(sourced.live) },
                { key: 'demo', value: sourced.demoApproved ? 'approved' : 'awaiting approval' },
              ]);
          }
          const alibaba = resolveAlibabaCredentials(env);
          if (!alibaba.ok) {
            return configRequiredPart('sourcing', 'Supplier sourcing',
              'No live supplier quote feed, so negotiation runs only on quotes supplied by hand.',
              'Alibaba needs an approved Open Platform app (requires business verification). CJ is the no-registration alternative.');
          }
          return livePart('sourcing', 'Supplier sourcing', 'Live supplier quotes are available for negotiation.');
        },
      },

      // 6. NEGOTIATION DRAFTS — the morning approval queue.
      {
        id: 'drafts', label: 'Negotiation drafts',
        probe: (): OperationalPart => {
          if (input.draftCount === 0) {
            return emptyPart('drafts', 'Negotiation drafts', 'No supplier drafts are waiting for approval.', 'Drafts appear once supplier quotes are available.');
          }
          return livePart('drafts', 'Negotiation drafts', `${input.draftCount} draft(s) waiting for your approval. I never send them myself.`,
            [{ key: 'awaiting approval', value: String(input.draftCount) }]);
        },
      },
    ],
  });
}
