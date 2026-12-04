// Solomon's deterministic STOREFRONT generator.
//
// This is a CodeGen capability, not a hand-written store: Solomon calls it to
// GENERATE an immersive, SEO-structured dropshipping storefront from a prompt +
// catalog. Pure and deterministic (no model, no network, no GPU), so it runs on any
// box and is fully unit-testable — the same doctrine as the premium static site
// generator it sits beside.
//
// What it emits:
//   - an immersive showroom (product pods you enter, per-niche sections)
//   - real technical SEO: schema.org Product/Offer JSON-LD, per-niche landing pages,
//     canonical meta, sitemap.xml, robots.txt
//   - a Pay action per product that hands off to an EXTERNAL hosted checkout
//     (see hosted-checkout-adapter.ts) — the page never touches card data
//   - an order-capture post so I can store the order + alert fulfillment
//
// Honest SEO note carried into the generated site's own docs: structured data and
// fast semantic pages earn a real shot at ranking; they are not a guarantee, and
// keyword stuffing is a penalty, not a strategy.

import { hostedCheckoutConfigured } from '../mobile-backend/adapters/hosted-checkout-adapter.js';
import { resolveStripeConfig } from './stripe-checkout-adapter.js';

/** CHECKOUT READINESS at generation time. The Pay button is LIVE only when a real hosted checkout is
 *  configured — the partner-agnostic signed link (HOSTED_CHECKOUT_BASE) or the Stripe hosted session —
 *  or the operator has explicitly backed the claim. Otherwise it renders DISABLED and says so
 *  ("Checkout not configured"). Either way the page never collects card data and nothing auto-charges:
 *  the customer is only ever handed to the provider's own page. */
export function storefrontCheckoutReady(brief: StorefrontBrief, env: NodeJS.ProcessEnv = process.env): boolean {
  return brief.claims?.checkoutConfigured === true || hostedCheckoutConfigured(env) || resolveStripeConfig(env).ok;
}

export interface StorefrontProduct {
  id: string;
  name: string;
  /** Integer minor units (cents) the customer pays. */
  priceMinor: number;
  /** Integer minor units the product is sourced for. Never rendered publicly. */
  sourceCostMinor?: number;
  /**
   * Honest market/list reference price in minor units. A deal badge is only ever
   * earned when this is genuinely higher than the price the customer pays.
   */
  referencePriceMinor?: number;
  currency?: string;
  blurb?: string;
  keywords?: string[];
  /** Supplier/product photo. Absent renders an honest "image pending" slot —
   *  the storefront never fabricates a product image. */
  imageUrl?: string;
  /**
   * TRUE when this price came from a real supplier/market source. The built-in
   * starter catalog is INDICATIVE ONLY and says so on the page, so a placeholder
   * number is never presented to a customer as a real offer.
   */
  priceVerified?: boolean;
  /** How the item reaches the customer. SUPPLIER_DIRECT is what triggers the
   *  shipping-delay notice; unset is never assumed to be supplier-direct. */
  fulfillment?: 'SUPPLIER_DIRECT' | 'OWN_STOCK';
  /** Verified delivery window, rendered on the shipping policy page. */
  shippingEstimate?: { minDays: number; maxDays: number; destination: string };
}

export interface StorefrontNiche {
  slug: string;
  title: string;
  /** Short label for the category bar; the full title is used on the page. */
  navLabel?: string;
  intro: string;
  products: StorefrontProduct[];
}

export interface StorefrontBrief {
  siteName: string;
  tagline: string;
  siteUrl: string;
  currency: string;
  niches: StorefrontNiche[];
  /**
   * CLAIMS ARE EVIDENCE-GATED. A storefront may only advertise what is actually
   * backed. Each flag must be set by the operator/runtime from real state — the
   * generator NEVER assumes any of them. Unset means the badge is not rendered,
   * because an unbacked trust badge on a live store is false advertising.
   */
  claims?: {
    /** A supplier feed is connected and these prices came from it. */
    pricesFromSupplierFeed?: boolean;
    /** Prices were compared against live market data this build. */
    marketPriceVerified?: boolean;
    /** Components were qualified against a verification process. */
    componentsVerified?: boolean;
    /** A real hosted checkout is configured (see hosted-checkout-adapter). */
    checkoutConfigured?: boolean;
  };
  /**
   * When set, the store gets a shipping policy page (shipping-policy.html, linked
   * from every footer). supplierDirectNotice is shown on it verbatim while any
   * product ships SUPPLIER_DIRECT, and disappears once none does. Unset leaves the
   * generated files exactly as before.
   */
  shippingPolicy?: { supplierDirectNotice?: string };
}

const DEFAULT_SITE_URL = 'https://ronininc.org';

function escapeHtml(value: string): string {
  return String(value ?? '')
    .split('&').join('&amp;')
    .split('<').join('&lt;')
    .split('>').join('&gt;')
    .split('"').join('&quot;')
    .split("'").join('&#39;');
}

// JSON embedded in a <script> tag must not be able to break out of it. Escaping
// <, > and & as unicode escapes keeps the payload valid JSON while making a
// "</script>" inside any string inert. Built from char codes so no source escape
// can be mangled.
const BACKSLASH = String.fromCharCode(92);
function jsonLdSafe(value: unknown): string {
  return JSON.stringify(value)
    .split('<').join(BACKSLASH + 'u003c')
    .split('>').join(BACKSLASH + 'u003e')
    .split('&').join(BACKSLASH + 'u0026');
}

function slugify(value: string): string {
  return String(value ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'section';
}

function money(minor: number, currency: string): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(Math.trunc(minor));
  const whole = Math.floor(abs / 100);
  const cents = String(abs % 100).padStart(2, '0');
  const symbol = currency === 'USD' ? '$' : '';
  return `${sign}${symbol}${whole}.${cents}`;
}

// The catalog Solomon starts from when the operator has not supplied one. Each niche
// is a real resale category with search-meaningful naming — never keyword spam.
// Raspberry Pi is deliberately absent (operator, 2026-10-06): no margin spread and
// trademark risk, so a prompt that names it never gets a Raspberry Pi category.
const NICHE_LIBRARY: Array<{ match: RegExp; niche: StorefrontNiche }> = [
  {
    match: /\b(motherboard|mainboard|mobo|chipset|atx)(?:e?s)?\b/i,
    niche: {
      slug: 'motherboards',
      navLabel: 'Motherboards',
      title: 'Motherboards & Core Components',
      intro: 'Motherboards and core PC components.',
      products: [
        { id: 'mb-atx-b650', name: 'ATX B650 Motherboard', priceMinor: 18900, blurb: 'Modern ATX board for current-generation builds.', keywords: ['b650 motherboard', 'atx motherboard'] },
        { id: 'mb-itx-b760', name: 'Mini-ITX B760 Motherboard', priceMinor: 16900, blurb: 'Compact ITX board for small-form-factor builds.', keywords: ['mini itx motherboard', 'b760'] },
      ],
    },
  },
  {
    match: /\b(smart\s*glass|ar\s*glass|xr\s*glass)(?:e?s)?\b/i,
    niche: {
      slug: 'smart-glasses',
      navLabel: 'Smart Glasses',
      title: 'Smart Glasses & Wearable Displays',
      intro: 'Smart glasses and wearable displays.',
      products: [
        { id: 'sg-display-pro', name: 'Wearable Display Glasses', priceMinor: 32900, blurb: 'Personal big-screen display in a wearable frame.', keywords: ['smart glasses', 'wearable display'] },
        { id: 'sg-audio', name: 'Audio Smart Glasses', priceMinor: 14900, blurb: 'Open-ear audio and voice assistant in everyday frames.', keywords: ['audio glasses', 'smart eyewear'] },
      ],
    },
  },
  {
    match: /\b(smart\s*watch|watch|wearable)(?:e?s)?\b/i,
    niche: {
      slug: 'smart-watches',
      navLabel: 'Smart Watches',
      title: 'Smart Watches & Fitness Wearables',
      intro: 'Smart watches and fitness wearables.',
      products: [
        { id: 'sw-amoled', name: 'AMOLED Smart Watch', priceMinor: 8900, blurb: 'Health tracking, notifications, and multi-day battery.', keywords: ['smart watch', 'amoled watch'] },
        { id: 'sw-fitness', name: 'Fitness Tracker Band', priceMinor: 4900, blurb: 'Lightweight daily activity and sleep tracking.', keywords: ['fitness tracker', 'activity band'] },
      ],
    },
  },
  {
    match: /\b(earbud|airpod|headphone|earphone)(?:e?s)?\b/i,
    niche: {
      slug: 'earbuds',
      navLabel: 'Earbuds & Audio',
      title: 'Wireless Earbuds & Audio',
      intro: 'Wireless earbuds and personal audio.',
      products: [
        { id: 'eb-anc', name: 'ANC Wireless Earbuds', priceMinor: 7900, blurb: 'Active noise cancellation with a compact charging case.', keywords: ['wireless earbuds', 'noise cancelling earbuds'] },
      ],
    },
  },
  {
    match: /\b(ipod|retro|old[- ]school|vintage|classic)(?:e?s)?\b/i,
    niche: {
      slug: 'retro-tech',
      navLabel: 'Retro Tech',
      title: 'Retro Tech & Classic iPods',
      intro: 'Retro hardware and classic iPods.',
      products: [
        { id: 'retro-ipod-classic', name: 'Classic iPod (Restored)', priceMinor: 17900, blurb: 'Restored click-wheel classic with a tested battery.', keywords: ['classic ipod', 'old school ipod', 'retro mp3 player'] },
        { id: 'retro-ipod-nano', name: 'iPod Nano (Restored)', priceMinor: 9900, blurb: 'Pocket-sized restored nano, fully functional.', keywords: ['ipod nano', 'retro ipod'] },
      ],
    },
  },
];

const FALLBACK_NICHE: StorefrontNiche = {
  slug: 'smart-tech',
  title: 'Smart Tech',
  intro: 'Smart technology.',
  products: [
    { id: 'st-featured', name: 'Featured Smart Device', priceMinor: 9900, blurb: 'A verified device from our sourcing network.', keywords: ['smart tech'] },
  ],
};

/** Derive the storefront brief deterministically from the operator's prompt. */
export function storefrontBriefFor(projectName: string, prompt: string, overrides?: Partial<StorefrontBrief>): StorefrontBrief {
  const text = String(prompt ?? '');
  const matched = NICHE_LIBRARY.filter((entry) => entry.match.test(text)).map((entry) => entry.niche);
  // A general "every kind of smart tech" ask opens the full catalog.
  const wantsAll = /\b(every|all)\b[^.]{0,40}\b(smart\s*tech|categor|kind)/i.test(text);
  const niches = wantsAll || matched.length === 0
    ? (wantsAll ? NICHE_LIBRARY.map((e) => e.niche) : [FALLBACK_NICHE])
    : matched;
  return {
    siteName: overrides?.siteName ?? (projectName || 'Storefront'),
    // NO unbacked claim in the default tagline. "Sourced at market price" is a
    // verification claim I cannot make until a supplier feed is connected.
    tagline: overrides?.tagline ?? 'Tech, clearly priced.',
    siteUrl: overrides?.siteUrl ?? DEFAULT_SITE_URL,
    currency: overrides?.currency ?? 'USD',
    niches: overrides?.niches ?? niches,
    // Claims are carried through verbatim. They are never defaulted to true —
    // an unset claim means "not backed", which renders nothing.
    claims: overrides?.claims,
    ...(overrides?.shippingPolicy ? { shippingPolicy: overrides.shippingPolicy } : {}),
  };
}

// schema.org Product/Offer JSON-LD — the structured data that actually earns rich
// results. Emitted per product, never stuffed with off-topic keywords.
// ── Guided merchandising: margin-aware ranking, computed at GENERATION time ──
//
// The orb helps a visitor find genuinely good deals, and Solomon prefers to surface
// the stock that also earns the operator the most. Two hard rules keep that honest
// and safe:
//
//   1. MARGIN NEVER SHIPS. sourceCostMinor is used here, at build time, and is never
//      written into any public file. The page receives only an opaque 1-100 rank.
//   2. MARGIN CANNOT BUY A DEAL CLAIM. A product may only carry a "save" badge when
//      referencePriceMinor is genuinely higher than the price charged. Promoting
//      high-margin stock is merchandising; calling it a discount when it is not
//      would be deceptive, so the badge is gated on a real saving, not on rank.
export function customerSavingMinor(product: StorefrontProduct): number {
  const ref = product.referencePriceMinor;
  if (typeof ref !== 'number' || !Number.isFinite(ref)) return 0;
  return ref > product.priceMinor ? Math.trunc(ref - product.priceMinor) : 0;
}

/** Opaque 1-100 promotion rank. Blends real customer value with operator margin. */
export function promotionRank(product: StorefrontProduct): number {
  const price = product.priceMinor;
  const cost = product.sourceCostMinor;
  // Unknown cost is neutral, never a penalty.
  const marginScore = typeof cost === 'number' && price > 0 && cost >= 0 && cost <= price
    ? (price - cost) / price
    : 0.5;
  const saving = customerSavingMinor(product);
  const ref = product.referencePriceMinor ?? 0;
  const valueScore = saving > 0 && ref > 0 ? Math.min(1, saving / ref) : 0;
  // Customer value carries equal weight to margin, so margin alone cannot push a
  // bad-value item to the top of the guidance list.
  const blended = 0.5 * valueScore + 0.5 * marginScore;
  return Math.max(1, Math.min(100, Math.round(blended * 100)));
}

function productJsonLd(product: StorefrontProduct, brief: StorefrontBrief, nicheSlug: string): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: product.name,
    description: product.blurb ?? product.name,
    sku: product.id,
    category: nicheSlug,
    url: `${brief.siteUrl}/${nicheSlug}.html#${product.id}`,
    offers: {
      '@type': 'Offer',
      priceCurrency: product.currency ?? brief.currency,
      price: (product.priceMinor / 100).toFixed(2),
      availability: 'https://schema.org/InStock',
      seller: { '@type': 'Organization', name: brief.siteName },
    },
  };
}

function productPod(product: StorefrontProduct, brief: StorefrontBrief, nicheSlug: string): string {
  const currency = product.currency ?? brief.currency;
  const rank = promotionRank(product);
  const saving = customerSavingMinor(product);
  // Only a REAL saving earns a badge. Rank never does.
  const badge = saving > 0
    ? `\n        <p class="pod__save">Save ${escapeHtml(money(saving, currency))} <span class="pod__was">was ${escapeHtml(money(product.referencePriceMinor ?? 0, currency))}</span></p>`
    : '';
  return `      <article class="pod" id="${escapeHtml(product.id)}" data-product="${escapeHtml(product.id)}" data-price-minor="${product.priceMinor}" data-currency="${escapeHtml(currency)}" data-rank="${rank}" data-saving-minor="${saving}" data-niche="${escapeHtml(nicheSlug)}" data-name="${escapeHtml(product.name)}" tabindex="0" aria-label="${escapeHtml(product.name)}">
        <div class="pod__media">${product.imageUrl
          ? `<img src="${escapeHtml(product.imageUrl)}" alt="${escapeHtml(product.name)}" loading="lazy" width="400" height="300">`
          : '<span class="pod__noimg">image pending</span>'}</div>
        <div class="pod__body">
          <h3 class="pod__name">${escapeHtml(product.name)}</h3>
          <p class="pod__blurb">${escapeHtml(product.blurb ?? '')}</p>
          <p class="pod__price">${escapeHtml(money(product.priceMinor, currency))}${product.priceVerified ? '' : '<span class="pod__indicative" title="Indicative price — supplier pricing not yet connected">indicative</span>'}</p>${badge}
          <div class="pod__actions">
            <button class="pod__enter" type="button" data-enter="${escapeHtml(product.id)}">Details</button>
            ${storefrontCheckoutReady(brief)
              ? `<button class="pod__buy" type="button" data-buy="${escapeHtml(product.id)}">Buy now</button>`
              : `<button class="pod__buy" type="button" data-buy="${escapeHtml(product.id)}" data-checkout="not-configured" disabled aria-disabled="true" title="Checkout not configured">Checkout not configured</button>`}
          </div>
        </div>
        <script type="application/ld+json">${jsonLdSafe(productJsonLd(product, brief, nicheSlug))}</script>
      </article>`;
}

function nicheSection(niche: StorefrontNiche, brief: StorefrontBrief, linkAll = true): string {
  return `    <section class="niche" id="${escapeHtml(niche.slug)}" aria-labelledby="${escapeHtml(niche.slug)}-h">
      <div class="wrap">
        <div class="niche__head">
          <h2 id="${escapeHtml(niche.slug)}-h">${escapeHtml(niche.title)}</h2>
          ${linkAll ? `<a class="niche__all" href="${escapeHtml(niche.slug)}.html">View all ${niche.products.length} →</a>` : ''}
        </div>
        <p class="niche__intro">${escapeHtml(niche.intro)}</p>
        <div class="pods">
${niche.products.map((p) => productPod(p, brief, niche.slug)).join('\n')}
        </div>
      </div>
    </section>`;
}

function headTags(title: string, description: string, canonical: string, storefrontId?: string): string {
  // The server-issued storefront id binds an anonymous shopper's order to the owning
  // tenant (see storefront-binding-store.ts). Emitted only when a binding was issued,
  // so a storefront generated without one is byte-identical to before.
  const bindingMeta = storefrontId
    ? `\n  <meta name="solomon-storefront-id" content="${escapeHtml(storefrontId)}" />`
    : '';
  return `  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
  <meta name="description" content="${escapeHtml(description)}" />
  <link rel="canonical" href="${escapeHtml(canonical)}" />
  <meta property="og:title" content="${escapeHtml(title)}" />
  <meta property="og:description" content="${escapeHtml(description)}" />
  <meta property="og:type" content="website" />${bindingMeta}
  <link rel="stylesheet" href="styles.css" />`;
}

// The Solomon guide orb. Fully client-side and deterministic — a hosted client
// site cannot reach the operator's Solomon box, so guidance works from the opaque
// rank/saving data precomputed at build time. It never sees a cost.
function orbMarkup(): string {
  return `  <div class="orb" id="solomon-orb">
    <button class="orb__ball" id="orb-ball" type="button" aria-expanded="false" aria-controls="orb-panel" aria-label="Ask Solomon for help finding a deal">
      <span class="orb__core" aria-hidden="true"></span>
    </button>
    <div class="orb__panel" id="orb-panel" role="dialog" aria-label="Solomon guide" hidden>
      <p class="orb__greet">Tell me what you need it for and I'll point you at the right one.</p>
      <div class="orb__actions">
        <button type="button" data-orb="deals">Show real savings</button>
        <button type="button" data-orb="picks">Top picks</button>
      </div>
      <ul class="orb__results" id="orb-results"></ul>
      <p class="orb__note" id="orb-note"></p>
      <div class="orb__chat" id="orb-chat" aria-live="polite"></div>
      <form class="orb__ask" id="orb-ask">
        <input id="orb-input" type="text" autocomplete="off" placeholder="What do you need it for?" aria-label="Ask about our products">
        <button type="submit" aria-label="Send">Ask</button>
      </form>
    </div>
  </div>`;
}

// ── Truthful claim rendering ───────────────────────────────────────────────
// A badge appears ONLY when its backing flag is set. With nothing backed the row
// is replaced by an explicit disclosure, because silence would let a customer
// assume verification that never happened.
function trustRow(brief: StorefrontBrief): string {
  const c = brief.claims ?? {};
  const badges: string[] = [];
  if (c.componentsVerified) badges.push('Components verified');
  if (c.marketPriceVerified) badges.push('Priced against live market data');
  if (c.pricesFromSupplierFeed) badges.push('Live supplier pricing');
  if (c.checkoutConfigured) badges.push('Secure hosted checkout');
  if (badges.length === 0) {
    return `      <p class="disclose" data-unbacked-claims="none-rendered">Listing prices are indicative while supplier pricing is being connected. No verification claim is made.</p>`;
  }
  return `      <div class="trust">
${badges.map((b) => `        <span>✓ ${escapeHtml(b)}</span>`).join('\n')}
      </div>`;
}

function heroSubline(brief: StorefrontBrief): string {
  const c = brief.claims ?? {};
  return c.pricesFromSupplierFeed
    ? 'Components and devices sourced through connected suppliers. Every product shows the price you pay.'
    : 'Every product shows the price you pay. Supplier pricing is being connected — listings are indicative until it is.';
}

function siteHeader(brief: StorefrontBrief, active?: string): string {
  return `  <header class="top">
    <div class="wrap">
      <div class="top__bar">
        <a class="brand" href="index.html">${escapeHtml(brief.siteName)}<span>.</span></a>
        <form class="search" role="search">
          <span aria-hidden="true">⌕</span>
          <input type="search" id="site-search" placeholder="Search ${escapeHtml(brief.niches[0]?.title ?? 'products')}…" aria-label="Search products">
        </form>
        <nav class="top__actions" aria-label="Account">
          <a href="#support">Need help?</a>
          <a href="#account">Account</a>
          <a href="#cart" data-cart-link="true">Cart</a>
        </nav>
      </div>
      <nav class="cats" aria-label="Product categories">
${brief.niches.map((n) => `        <a href="${escapeHtml(n.slug)}.html"${active === n.slug ? ' aria-current="page"' : ''}>${escapeHtml(n.navLabel ?? n.title)}</a>`).join('\n')}
      </nav>
    </div>
  </header>`;
}

function orbAndViewer(): string {
  return `  <div class="viewer" id="viewer" hidden aria-live="polite">
    <button class="viewer__close" type="button" id="viewer-close" aria-label="Close">Close</button>
    <div class="viewer__body" id="viewer-body"></div>
  </div>
${orbMarkup()}`;
}

function indexHtml(brief: StorefrontBrief, storefrontId?: string): string {
  const desc = `${brief.siteName} — ${brief.tagline}`;
  return `<!doctype html>
<html lang="en">
<head>
${headTags(brief.siteName, desc, brief.siteUrl, storefrontId)}
</head>
<body>
${siteHeader(brief)}
  <section class="hero">
    <div class="wrap">
      <h1>${escapeHtml(brief.tagline)}</h1>
      <p>${escapeHtml(heroSubline(brief))}</p>
${trustRow(brief)}
    </div>
  </section>
  <main class="showroom" aria-label="Product showroom">
${brief.niches.map((n) => nicheSection(n, brief)).join('\n')}
  </main>
${orbAndViewer()}
  <footer class="foot"><div class="wrap foot__row"><span>${escapeHtml(brief.siteName)}</span>${shippingPolicyLink(brief)}<span>Prices shown are the price you pay.</span></div></footer>
  <script src="script.js"></script>
</body>
</html>
`;
}

function nicheHtml(niche: StorefrontNiche, brief: StorefrontBrief, storefrontId?: string): string {
  const title = `${niche.title} | ${brief.siteName}`;
  return `<!doctype html>
<html lang="en">
<head>
${headTags(title, niche.intro, `${brief.siteUrl}/${niche.slug}.html`, storefrontId)}
</head>
<body>
${siteHeader(brief, niche.slug)}
  <section class="hero">
    <div class="wrap">
      <h1>${escapeHtml(niche.title)}</h1>
      <p>${escapeHtml(niche.intro)}</p>
    </div>
  </section>
  <main class="showroom">
${nicheSection(niche, brief, false)}
  </main>
${orbAndViewer()}
  <footer class="foot"><div class="wrap"><span>${escapeHtml(brief.siteName)}</span>${shippingPolicyLink(brief)}</div></footer>
  <script src="script.js"></script>
</body>
</html>
`;
}

function shippingPolicyLink(brief: StorefrontBrief): string {
  return brief.shippingPolicy ? '<a href="shipping-policy.html">Shipping policy</a>' : '';
}

function allProducts(brief: StorefrontBrief): StorefrontProduct[] {
  return brief.niches.flatMap((n) => n.products);
}

// The shipping policy page. The supplier-direct notice is the merchant's own copy,
// rendered verbatim, and only while at least one product actually ships
// supplier-direct; delivery windows are listed only where one was verified.
function shippingPolicyHtml(brief: StorefrontBrief, storefrontId?: string): string {
  const products = allProducts(brief);
  const notice = brief.shippingPolicy?.supplierDirectNotice?.trim();
  const showNotice = Boolean(notice) && products.some((p) => p.fulfillment === 'SUPPLIER_DIRECT');
  const windows = products.filter((p) => p.shippingEstimate);
  const rows = windows.map((p) => {
    const e = p.shippingEstimate!;
    const span = e.minDays === e.maxDays ? `${e.minDays} days` : `${e.minDays}-${e.maxDays} days`;
    return `          <tr><td>${escapeHtml(p.name)}</td><td>${escapeHtml(span)} to ${escapeHtml(e.destination)}</td></tr>`;
  }).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
${headTags(`Shipping policy | ${brief.siteName}`, `Shipping policy for ${brief.siteName}.`, `${brief.siteUrl}/shipping-policy.html`, storefrontId)}
</head>
<body>
${siteHeader(brief)}
  <section class="hero">
    <div class="wrap">
      <h1>Shipping policy</h1>
${showNotice ? `      <p class="shipping-notice" data-shipping-apology="supplier-direct">${escapeHtml(notice!)}</p>\n` : ''}    </div>
  </section>
  <main class="showroom">
    <section class="niche">
      <div class="wrap">
${windows.length ? `        <h2>Estimated delivery</h2>
        <table class="ship-table">
          <tbody>
${rows}
          </tbody>
        </table>` : '        <p>Delivery estimates are shown on each product.</p>'}
      </div>
    </section>
  </main>
  <footer class="foot"><div class="wrap"><span>${escapeHtml(brief.siteName)}</span></div></footer>
  <script src="script.js"></script>
</body>
</html>
`;
}

function sitemapXml(brief: StorefrontBrief): string {
  const urls = [brief.siteUrl, ...brief.niches.map((n) => `${brief.siteUrl}/${n.slug}.html`), ...(brief.shippingPolicy ? [`${brief.siteUrl}/shipping-policy.html`] : [])];
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.map((u) => `  <url><loc>${escapeHtml(u)}</loc></url>`).join('\n')}
</urlset>
`;
}

function robotsTxt(brief: StorefrontBrief): string {
  return `User-agent: *\nAllow: /\nSitemap: ${brief.siteUrl}/sitemap.xml\n`;
}

function stylesCss(): string {
  // RONIN INC DESIGN SYSTEM — tokens read from the live ronininc.org build so a
  // generated storefront is unmistakably the same brand, not a generic dark theme.
  return `:root{
  --bg:#000000; --bg1:#060607; --bg2:#0b0b0d; --bg3:#101013;
  --ink:#f4f5f7; --ink-dim:#9a9ca4; --ink-faint:#63656c;
  --line:rgba(255,255,255,.11); --line-soft:rgba(255,255,255,.06);
  --accent:#4d9bff; --accent-bright:#8ec2ff; --accent-glow:rgba(77,155,255,.40);
  --gold:#c8a24a; --danger:#e5533d; --ok:#5bd06a;
  --maxw:1200px; --pad:clamp(20px,5vw,64px);
}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--ink);font:16px/1.6 Inter,"Helvetica Neue",-apple-system,system-ui,"Segoe UI",Arial,sans-serif;-webkit-font-smoothing:antialiased}
a{color:inherit;text-decoration:none}
.wrap{max-width:var(--maxw);margin:0 auto;padding-inline:var(--pad)}

/* ── Header ─────────────────────────────────────────────── */
.top{position:sticky;top:0;z-index:40;background:rgba(0,0,0,.86);backdrop-filter:blur(14px);border-bottom:1px solid var(--line)}
.top__bar{display:flex;align-items:center;gap:20px;padding:14px 0}
.brand{font-weight:700;font-size:19px;letter-spacing:-.02em;white-space:nowrap}
.brand span{color:var(--accent)}
.search{flex:1;display:flex;align-items:center;gap:10px;background:var(--bg2);border:1px solid var(--line);border-radius:10px;padding:10px 14px;min-width:0}
.search input{flex:1;background:transparent;border:0;color:var(--ink);font:inherit;font-size:14px;outline:none;min-width:0}
.search input::placeholder{color:var(--ink-faint)}
.top__actions{display:flex;align-items:center;gap:18px;font-size:14px;color:var(--ink-dim);white-space:nowrap}
.top__actions a:hover{color:var(--ink)}
.cats{display:flex;gap:26px;padding:0 0 12px;overflow-x:auto;font-size:14px;color:var(--ink-dim);scrollbar-width:none}
.cats::-webkit-scrollbar{display:none}
.cats a{padding-bottom:8px;border-bottom:2px solid transparent;white-space:nowrap}
.cats a:hover{color:var(--ink);border-bottom-color:var(--accent)}

/* ── Hero ───────────────────────────────────────────────── */
.hero{padding:64px 0 40px;border-bottom:1px solid var(--line-soft);background:radial-gradient(1200px 400px at 50% -10%,rgba(77,155,255,.13),transparent 70%)}
.hero h1{margin:0 0 14px;font-size:clamp(32px,5.2vw,56px);line-height:1.05;letter-spacing:-.03em;font-weight:700}
.hero p{margin:0;color:var(--ink-dim);font-size:clamp(15px,1.6vw,19px);max-width:62ch}
.trust{display:flex;flex-wrap:wrap;gap:14px;margin-top:28px}
.disclose{margin:26px 0 0;font-size:12.5px;color:var(--ink-faint);border-left:2px solid var(--gold);padding-left:12px;max-width:60ch;line-height:1.55}
.pod__indicative{font-size:10px;letter-spacing:.1em;text-transform:uppercase;color:var(--ink-faint);margin-left:8px;font-weight:500;vertical-align:middle}
.trust span{font-size:12.5px;color:var(--ink-dim);border:1px solid var(--line);border-radius:999px;padding:7px 14px;background:var(--bg1)}

/* ── Product grid ───────────────────────────────────────── */
.niche{padding:52px 0;border-bottom:1px solid var(--line-soft)}
.niche__head{display:flex;align-items:baseline;justify-content:space-between;gap:16px;margin-bottom:6px;flex-wrap:wrap}
.niche h2{margin:0;font-size:clamp(20px,2.4vw,27px);letter-spacing:-.02em;font-weight:650}
.niche__all{font-size:13.5px;color:var(--accent)}
.niche__intro{color:var(--ink-dim);margin:0 0 26px;font-size:14.5px;max-width:70ch}
.pods{display:grid;gap:18px;grid-template-columns:repeat(auto-fill,minmax(232px,1fr))}
.pod{position:relative;display:flex;flex-direction:column;background:var(--bg1);border:1px solid var(--line);border-radius:14px;overflow:hidden;transition:border-color .18s,transform .18s}
.pod:hover,.pod:focus-within{border-color:rgba(77,155,255,.5);transform:translateY(-3px)}
.pod__media{aspect-ratio:4/3;background:linear-gradient(150deg,var(--bg3),var(--bg2));display:grid;place-items:center;border-bottom:1px solid var(--line-soft);overflow:hidden}
.pod__media img{width:100%;height:100%;object-fit:cover;display:block}
.pod__noimg{font-size:10.5px;letter-spacing:.14em;text-transform:uppercase;color:var(--ink-faint)}
.pod__body{display:flex;flex-direction:column;gap:7px;padding:15px 16px 17px;flex:1}
.pod__name{margin:0;font-size:14.5px;font-weight:600;line-height:1.35}
.pod__blurb{margin:0;color:var(--ink-dim);font-size:12.8px;line-height:1.5;flex:1}
.pod__price{margin:2px 0 0;font-size:19px;font-weight:680;letter-spacing:-.02em}
.pod__save{margin:0;font-size:12px;color:var(--ok);font-weight:600}
.pod__was{color:var(--ink-faint);font-weight:400;text-decoration:line-through;margin-left:6px}
.pod__ring{display:none}
.pod__actions{display:flex;gap:8px;margin-top:11px}
.pod__enter,.pod__buy{cursor:pointer;border-radius:9px;padding:9px 14px;font:inherit;font-size:13px;font-weight:600;transition:filter .15s}
.pod__enter{background:transparent;color:var(--ink-dim);border:1px solid var(--line)}
.pod__enter:hover{color:var(--ink);border-color:var(--accent)}
.pod__buy{background:var(--accent);color:#00121f;border:0;flex:1}
.pod__buy:hover{filter:brightness(1.1)}

/* ── Viewer ─────────────────────────────────────────────── */
.viewer{position:fixed;inset:0;background:rgba(0,0,0,.95);display:grid;place-items:center;padding:2rem;z-index:60}
.viewer[hidden]{display:none}
.orb__panel[hidden]{display:none}
.viewer__body{max-width:44rem;background:var(--bg1);border:1px solid var(--line);border-radius:16px;padding:28px}
.viewer__close{position:absolute;top:22px;right:22px;background:transparent;color:var(--ink);border:1px solid var(--line);border-radius:9px;padding:9px 15px;cursor:pointer;font:inherit;font-size:13px}

/* ── Footer ─────────────────────────────────────────────── */
.foot{padding:44px 0 60px;color:var(--ink-faint);font-size:13px;display:flex;justify-content:space-between;gap:18px;flex-wrap:wrap}
.foot__row{display:flex;justify-content:space-between;gap:18px;flex-wrap:wrap;width:100%}

/* ── Solomon guide orb ──────────────────────────────────── */
.orb{position:fixed;right:24px;bottom:24px;z-index:50;font-size:14px}
.orb__ball{width:56px;height:56px;border-radius:50%;border:0;cursor:pointer;background:radial-gradient(circle at 35% 30%,var(--accent-bright),var(--accent) 48%,#1c5fb0);box-shadow:0 0 28px var(--accent-glow);display:grid;place-items:center}
.orb__core{width:15px;height:15px;border-radius:50%;background:rgba(255,255,255,.92);animation:orbPulse 2.6s ease-in-out infinite}
@keyframes orbPulse{0%,100%{transform:scale(.78);opacity:.72}50%{transform:scale(1.14);opacity:1}}
.orb__panel{position:absolute;right:0;bottom:70px;width:min(23rem,84vw);background:var(--bg2);border:1px solid var(--line);border-radius:14px;padding:18px;box-shadow:0 24px 60px rgba(0,0,0,.66)}
.orb__greet{margin:0 0 12px;font-size:14px;line-height:1.5}
.orb__actions{display:flex;gap:8px;flex-wrap:wrap}
.orb__actions button{cursor:pointer;background:transparent;color:var(--accent);border:1px solid rgba(77,155,255,.42);border-radius:9px;padding:8px 13px;font:inherit;font-size:13px}
.orb__actions button:hover{background:rgba(77,155,255,.1)}
.orb__results{list-style:none;margin:14px 0 0;padding:0;display:grid;gap:8px}
.orb__results a{display:block;border:1px solid var(--line);border-radius:9px;padding:10px 12px;font-size:13px}
.orb__results a:hover{border-color:var(--accent)}
.orb__note{color:var(--ink-faint);font-size:11.5px;margin:11px 0 0;line-height:1.5}
.orb__chat{display:grid;gap:8px;margin-top:12px;max-height:230px;overflow-y:auto}
.orb__msg{font-size:13px;line-height:1.5;padding:8px 11px;border-radius:10px;max-width:92%}
.orb__msg--you{background:rgba(77,155,255,.14);color:var(--ink);justify-self:end;border:1px solid rgba(77,155,255,.25)}
.orb__msg--solomon{background:var(--bg3);color:var(--ink);border:1px solid var(--line)}
.orb__msg--pending{color:var(--ink-faint);font-style:italic}
.orb__ask{display:flex;gap:8px;margin-top:12px}
.orb__ask input{flex:1;min-width:0;background:var(--bg3);border:1px solid var(--line);border-radius:9px;padding:9px 11px;color:var(--ink);font:inherit;font-size:13px;outline:none}
.orb__ask input:focus{border-color:var(--accent)}
.orb__ask button{cursor:pointer;background:var(--accent);color:#00121f;border:0;border-radius:9px;padding:9px 14px;font:inherit;font-size:13px;font-weight:600}
@media(prefers-reduced-motion:reduce){.pod{transition:none}.orb__core{animation:none}}
`;
}

// The generated site posts the order to Solomon and then hands the customer to the
// EXTERNAL hosted checkout. No card data is ever collected by this page.
function scriptJs(): string {
  return `(function () {
  var viewer = document.getElementById('viewer');
  var body = document.getElementById('viewer-body');
  var close = document.getElementById('viewer-close');
  function pod(id) { return document.querySelector('[data-product="' + id + '"]'); }

  document.addEventListener('click', function (event) {
    var target = event.target;
    if (!target || !target.getAttribute) return;

    var enterId = target.getAttribute('data-enter');
    if (enterId && viewer && body) {
      var card = pod(enterId);
      if (card) {
        body.innerHTML = card.innerHTML;
        viewer.hidden = false;
      }
      return;
    }

    var buyId = target.getAttribute('data-buy');
    if (buyId) {
      var buyCard = pod(buyId);
      if (!buyCard) return;
      target.disabled = true;
      var bindingMeta = document.querySelector('meta[name="solomon-storefront-id"]');
      var storefrontId = (bindingMeta && bindingMeta.getAttribute('content')) || '';
      fetch('/api/storefront/orders', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: buyId,
          // The NAME is what the customer sees on the hosted checkout page. Without
          // it the line item reads as a raw product id.
          productName: buyCard.getAttribute('data-name'),
          amountMinor: Number(buyCard.getAttribute('data-price-minor')),
          currency: buyCard.getAttribute('data-currency'),
          // Server-issued binding that names the owning tenant; empty when the
          // storefront was generated without one (single-tenant local device).
          storefrontId: storefrontId
        })
      }).then(function (r) { return r.json(); }).then(function (payload) {
        // Solomon returns { ok, data: { checkoutUrl } }. The card is entered on the
        // provider's page, never here.
        var data = (payload && payload.data) || payload || {};
        if (data.checkoutUrl) { window.location.assign(data.checkoutUrl); return; }
        target.disabled = false;
        // Say what actually happened instead of a generic failure.
        alert(data.reason || 'Checkout is not configured yet. Your order was recorded.');
      }).catch(function () { target.disabled = false; });
    }
  });

  if (close) { close.addEventListener('click', function () { viewer.hidden = true; }); }

  // The header search form never submits the page anywhere. (This was an
  // inline onsubmit attribute, which a script-src 'self' CSP refuses to run.)
  Array.prototype.forEach.call(document.querySelectorAll('form.search'), function (form) {
    form.addEventListener('submit', function (event) { event.preventDefault(); });
  });

  // ── Ask Solomon ────────────────────────────────────────────────────────────
  // Posts to the governed public assistant. The assistant holds no cost, margin
  // or supplier data, so nothing sensitive can come back down this channel.
  var chat = document.getElementById('orb-chat');
  var askForm = document.getElementById('orb-ask');
  var askInput = document.getElementById('orb-input');

  function say(who, text, pending) {
    if (!chat) return null;
    var el = document.createElement('div');
    el.className = 'orb__msg orb__msg--' + who + (pending ? ' orb__msg--pending' : '');
    el.textContent = text;
    chat.appendChild(el);
    chat.scrollTop = chat.scrollHeight;
    return el;
  }

  if (askForm && askInput) {
    askForm.addEventListener('submit', function (event) {
      event.preventDefault();
      var question = String(askInput.value || '').trim();
      if (!question) return;
      say('you', question);
      askInput.value = '';
      var pending = say('solomon', 'Thinking…', true);
      fetch('/api/public-assistant/ask', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: question })
      }).then(function (r) { return r.json(); }).then(function (payload) {
        var data = (payload && payload.data) || {};
        if (pending) { pending.remove(); }
        say('solomon', data.text || 'I could not answer that just now.');
        // Render any recommended products as links into the page.
        (data.recommendations || []).forEach(function (product) {
          var a = document.createElement('a');
          a.className = 'orb__msg orb__msg--solomon';
          a.href = '#' + product.id;
          a.textContent = '→ ' + product.name;
          a.addEventListener('click', function () { if (panel) panel.hidden = true; });
          if (chat) { chat.appendChild(a); chat.scrollTop = chat.scrollHeight; }
        });
      }).catch(function () {
        if (pending) { pending.remove(); }
        say('solomon', 'I could not reach the assistant just now.');
      });
    });
  }

  // ── Solomon guide orb ──────────────────────────────────────────────────────
  // Deterministic, client-side guidance. Reads only the opaque rank Solomon
  // precomputed and the genuine saving on each pod. It never sees a cost.
  var ball = document.getElementById('orb-ball');
  var panel = document.getElementById('orb-panel');
  var results = document.getElementById('orb-results');
  var note = document.getElementById('orb-note');

  function allPods() {
    return Array.prototype.slice.call(document.querySelectorAll('[data-product]'));
  }
  function money(minor, currency) {
    var sign = minor < 0 ? '-' : '';
    var abs = Math.abs(Math.trunc(minor));
    return sign + (currency === 'USD' ? '$' : '') + Math.floor(abs / 100) + '.' + String(abs % 100).padStart(2, '0');
  }
  function render(items, emptyMessage, footer) {
    if (!results || !note) return;
    results.innerHTML = '';
    if (!items.length) { note.textContent = emptyMessage; return; }
    items.forEach(function (el) {
      var li = document.createElement('li');
      var a = document.createElement('a');
      a.href = '#' + el.id;
      var saving = Number(el.getAttribute('data-saving-minor')) || 0;
      var currency = el.getAttribute('data-currency') || 'USD';
      a.textContent = el.getAttribute('data-name') + ' — ' + money(Number(el.getAttribute('data-price-minor')) || 0, currency)
        + (saving > 0 ? ' (save ' + money(saving, currency) + ')' : '');
      a.addEventListener('click', function () { if (panel) panel.hidden = true; });
      li.appendChild(a);
      results.appendChild(li);
    });
    note.textContent = footer;
  }

  if (ball && panel) {
    ball.addEventListener('click', function () {
      var open = panel.hidden;
      panel.hidden = !open;
      ball.setAttribute('aria-expanded', String(open));
    });
  }

  document.addEventListener('click', function (event) {
    var t = event.target;
    if (!t || !t.getAttribute) return;
    var action = t.getAttribute('data-orb');
    if (!action) return;

    if (action === 'deals') {
      // ONLY genuine savings qualify as a deal. Rank cannot manufacture one.
      var deals = allPods().filter(function (el) { return (Number(el.getAttribute('data-saving-minor')) || 0) > 0; })
        .sort(function (a, b) { return (Number(b.getAttribute('data-saving-minor')) || 0) - (Number(a.getAttribute('data-saving-minor')) || 0); })
        .slice(0, 5);
      render(deals, 'No items are discounted below their usual price right now — everything here is at its normal price.', 'These are real savings against the usual price.');
      return;
    }

    if (action === 'picks') {
      var picks = allPods().sort(function (a, b) { return (Number(b.getAttribute('data-rank')) || 0) - (Number(a.getAttribute('data-rank')) || 0); }).slice(0, 5);
      // Truthful label: these are the store's recommendations, not a claim of
      // lowest price anywhere.
      render(picks, 'Nothing to show yet.', 'Picks the store recommends. Not a claim of the lowest price anywhere.');
    }
  });
})();
`;
}

function seoNotes(brief: StorefrontBrief): string {
  return `# SEO notes for ${brief.siteName}

What this build gives you (real, technical, deterministic):
- schema.org Product + Offer JSON-LD on every product (rich-result eligible)
- one semantic landing page per category with a canonical URL
- sitemap.xml + robots.txt
- fast, static, accessible markup (Core Web Vitals friendly)

What it does NOT do, honestly:
- It cannot guarantee a #1 ranking. Ranking is earned over time through content
  depth, real backlinks, and domain authority.
- Keyword stuffing is a PENALTY, not a strategy. Product keywords here describe the
  actual item; do not pad them with unrelated terms.
`;
}

/**
 * Generate the full storefront file map. Deterministic: same brief in, same files out.
 */
// ── Local preview tooling ─────────────────────────────────────────────────
// The storefront ships the same kind of local tooling the premium site does, so
// `npm run dev` (and launch-dev) actually start something, and CodeGen's validator
// can serve and render the artifact in Chromium. Without it every storefront
// generation failed validation with MODULE_NOT_FOUND on tools/serve-static.mjs.
//
// Content-Security-Policy: scripts, styles and API calls are same-origin only.
// img-src also admits https: because a real catalog carries supplier photos on a
// supplier CDN; the render verifier still blocks (and fails the page on) any
// off-origin request, so a validated build made none.
function storefrontServerTool(): string {
  return `import { createServer } from 'node:http';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const modulePath = fileURLToPath(import.meta.url);
const projectRoot = resolve(dirname(modulePath), '..');
const types = new Map([['.html','text/html; charset=utf-8'],['.css','text/css; charset=utf-8'],['.js','text/javascript; charset=utf-8'],['.svg','image/svg+xml; charset=utf-8'],['.json','application/json; charset=utf-8'],['.xml','application/xml; charset=utf-8'],['.txt','text/plain; charset=utf-8'],['.png','image/png'],['.jpg','image/jpeg'],['.jpeg','image/jpeg'],['.webp','image/webp']]);

export function createStaticServer(root = projectRoot) {
  const safeRoot = resolve(root);
  return createServer((req, res) => {
    try {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const requested = url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname).replace(/^\\/+/, '');
      const filePath = resolve(safeRoot, requested);
      if ((!filePath.startsWith(safeRoot + sep) && filePath !== safeRoot) || !existsSync(filePath) || !statSync(filePath).isFile()) { res.writeHead(404); res.end('Not found'); return; }
      res.writeHead(200, {
        'content-type': types.get(extname(filePath)) || 'application/octet-stream',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'strict-origin-when-cross-origin',
        'content-security-policy': "default-src 'self'; img-src 'self' data: https:; style-src 'self'; script-src 'self'; connect-src 'self'; form-action 'none'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'",
      });
      res.end(readFileSync(filePath));
    } catch { res.writeHead(400); res.end('Bad request'); }
  });
}

export async function startStaticServer(options = {}) {
  const server = createStaticServer(options.root || projectRoot);
  await new Promise((resolveStart, reject) => { server.once('error', reject); server.listen(Number(options.port ?? process.env.PORT ?? 4173), '127.0.0.1', resolveStart); });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('storefront preview address unavailable');
  return { server, url: 'http://127.0.0.1:' + address.port };
}

let isEntrypoint = false;
try { isEntrypoint = Boolean(process.argv[1]) && realpathSync(resolve(process.argv[1])) === realpathSync(modulePath); } catch {}
if (isEntrypoint) startStaticServer().then(({ url }) => console.log('Storefront preview listening at ' + url + ' (orders and checkout need the Solomon API; the preview has none)'));
`;
}

// Serves the storefront on an ephemeral port and fetches every page the catalog
// names, plus the stylesheet, script, catalog, sitemap and robots file.
function storefrontPreviewSmokeTool(): string {
  return `import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startStaticServer } from './serve-static.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalog = JSON.parse(readFileSync(join(projectRoot, 'catalog', 'storefront.json'), 'utf8'));
const pages = ['/', ...(catalog.niches || []).map((niche) => '/' + niche.slug + '.html')];
const assets = ['/styles.css', '/script.js', '/catalog/storefront.json', '/sitemap.xml', '/robots.txt'];
const running = await startStaticServer({ port: 0 });
try {
  const failures = [];
  for (const path of [...pages, ...assets]) {
    const response = await fetch(running.url + path);
    const body = await response.text();
    if (!response.ok) failures.push(path + ' -> HTTP ' + response.status);
    else if (pages.includes(path) && (!body.includes('<h1>') || !body.includes('data-product='))) failures.push(path + ' has no heading or no product');
  }
  if (failures.length) throw new Error('storefront preview incomplete: ' + failures.join('; '));
  console.log('STOREFRONT_PREVIEW_PASS ' + pages.length + ' page(s)');
} finally {
  await new Promise((resolveClose) => running.server.close(resolveClose));
}
`;
}

function storefrontPackageJson(brief: StorefrontBrief): string {
  return `${JSON.stringify({
    name: slugify(brief.siteName) || 'storefront',
    version: '1.0.0',
    type: 'module',
    private: true,
    scripts: { dev: 'node ./tools/serve-static.mjs', smoke: 'node ./tools/preview-smoke.mjs', test: 'node ./tools/preview-smoke.mjs' },
  }, null, 2)}\n`;
}

export function buildStorefrontFiles(projectName: string, prompt: string, overrides?: Partial<StorefrontBrief>, storefrontId?: string): Record<string, string> {
  const brief = storefrontBriefFor(projectName, prompt, overrides);
  const files: Record<string, string> = {
    'index.html': indexHtml(brief, storefrontId),
    'styles.css': stylesCss(),
    'script.js': scriptJs(),
    'sitemap.xml': sitemapXml(brief),
    'robots.txt': robotsTxt(brief),
    'SEO.md': seoNotes(brief),
    // MARGIN NEVER SHIPS applies to the catalog file too: it sits in the deployable root
    // (and the preview serves it), so the supplier cost is dropped here, at the boundary.
    'catalog/storefront.json': `${JSON.stringify(brief, (key, value) => (key === 'sourceCostMinor' ? undefined : value), 2)}\n`,
    'package.json': storefrontPackageJson(brief),
    'tools/serve-static.mjs': storefrontServerTool(),
    'tools/preview-smoke.mjs': storefrontPreviewSmokeTool(),
  };
  for (const niche of brief.niches) {
    files[`${niche.slug}.html`] = nicheHtml(niche, brief, storefrontId);
  }
  if (brief.shippingPolicy) {
    files['shipping-policy.html'] = shippingPolicyHtml(brief, storefrontId);
  }
  return files;
}
