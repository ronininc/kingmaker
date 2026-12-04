// CONNECTOR LANDING-PAGE REACHABILITY MANIFEST
//
// Enumerates every connector-shaped entry actually defined in this repo's
// connector catalog surfaces, and resolves (or honestly fails to resolve) a
// landing/login/base URL for each one. This module does NO network I/O — it is
// a pure introspection layer over the real registries so the manifest can never
// drift from what the code actually contains.
//
// PROVENANCE DISCIPLINE: every entry states where its landing URL came from —
//   'repo'             — read directly from a registered adapter/manifest in this codebase.
//   'well-known-public' — this repo does not encode a URL for the named third-party
//                          service (connector-service-vocabulary.ts recognizes the NAME
//                          for gap-detection only, never a login URL); the URL here is
//                          the service's own public marketing/sign-in homepage, added
//                          here for the reachability check ONLY. It is not an authoritative
//                          repo value and must never be presented as one.
//   'none'              — no usable landing URL exists at all (local-only, demo/fixture,
//                          or an abstract capability with no external surface).
//
// NO FAKE PASS: an entry with urlSource 'none' is reported as NO_LANDING_URL, never
// silently skipped and never counted as reachable.

export type ConnectorLandingCategory =
  | 'login-portal'              // server/src/connectors/login-portal-registry.ts — real governed write adapters
  | 'named-service-vocabulary'  // server/src/runtime/connector-service-vocabulary.ts — gap-detection name recognition, no adapter
  | 'reference-connector'       // server/src/connectors/reference-connectors.ts — demo/fixture connectors, explicitly NONE_DEMO_FIXTURE
  | 'system-connector'          // server/src/providers/system-connectors.ts — local-only system adapters
  | 'mobile-connector-kind'     // server/src/mobile-backend/connector-registry.ts — abstract capability kinds, not literal services
  | 'universal-descriptor';     // server/src/runtime/universal-connector-descriptor.ts — operator-provided runtime registry (SQLite), empty on a fresh checkout

export type ConnectorUrlSource = 'repo' | 'well-known-public' | 'none';

export interface ConnectorLandingEntry {
  id: string;
  label: string;
  category: ConnectorLandingCategory;
  /** repo-relative file (and, where practical, symbol) this entry was read from. */
  source: string;
  landingUrl: string | null;
  urlSource: ConnectorUrlSource;
  /** Registrable domain (eTLD+1-ish) the fetched page must land on. Null when landingUrl is null. */
  expectedDomain: string | null;
  /** False for demo/fixture/local/abstract entries that have nothing a GET could reach. */
  testable: boolean;
  notTestableReason?: string;
}

// ── well-known public URLs for services connector-service-vocabulary.ts merely
// RECOGNIZES BY NAME (gap detection — "you asked about Shopify but have no adapter
// for it") and for which this repo defines no login URL of its own. These are the
// vendor's own public homepage/sign-in page — nothing deeper, nothing account-scoped. ──
const WELL_KNOWN_PUBLIC_URL: Record<string, string> = {
  clover: 'https://www.clover.com/dashboard',
  gmail: 'https://mail.google.com/',
  google_sheets: 'https://sheets.google.com/',
  google_docs: 'https://docs.google.com/',
  google_drive: 'https://drive.google.com/',
  google_calendar: 'https://calendar.google.com/',
  shopify: 'https://www.shopify.com/login',
  woocommerce: 'https://woocommerce.com/',
  quickbooks: 'https://qbo.intuit.com/',
  xero: 'https://login.xero.com/',
  stripe: 'https://dashboard.stripe.com/login',
  square: 'https://squareup.com/login',
  paypal: 'https://www.paypal.com/signin',
  mailchimp: 'https://login.mailchimp.com/',
  klaviyo: 'https://www.klaviyo.com/login',
  hubspot: 'https://app.hubspot.com/login',
  salesforce: 'https://login.salesforce.com/',
  slack: 'https://slack.com/signin',
  notion: 'https://www.notion.com/login',
  airtable: 'https://airtable.com/login',
  shipstation: 'https://ship.shipstation.com/',
  etsy: 'https://www.etsy.com/signin',
  ebay: 'https://signin.ebay.com/',
  toast: 'https://pos.toasttab.com/',
  lightspeed: 'https://www.lightspeedhq.com/',
  wix: 'https://users.wix.com/signin',
  squarespace: 'https://account.squarespace.com/login',
  authorize_net: 'https://www.authorize.net/',
  braintree: 'https://www.braintreegateway.com/login',
  adyen: 'https://www.adyen.com/',
  nmi: 'https://www.nmi.com/',
  helcim: 'https://www.helcim.com/',
  checkout_com: 'https://www.checkout.com/',
  worldpay: 'https://www.worldpay.com/',
  fiserv: 'https://www.fiserv.com/',
  global_payments: 'https://www.globalpayments.com/',
  tsys: 'https://www.tsys.com/',
  elavon: 'https://www.elavon.com/',
  chase_paymentech: 'https://www.chase.com/business/payments',
  plaid: 'https://plaid.com/',
  odoo: 'https://www.odoo.com/',
};

// messages_sms is a local device channel (iMessage/SMS), not a web login — there is
// no landing page to resolve, by design, not by omission.
const NO_LANDING_URL_BY_DESIGN = new Set(['messages_sms']);

function registrableDomain(hostname: string): string {
  const parts = hostname.toLowerCase().split('.').filter(Boolean);
  if (parts.length <= 2) return parts.join('.');
  return parts.slice(-2).join('.');
}

function domainFor(url: string): string {
  return registrableDomain(new URL(url).hostname);
}

export async function buildConnectorLandingManifest(): Promise<ConnectorLandingEntry[]> {
  const entries: ConnectorLandingEntry[] = [];

  // ── 1. login-portal-registry.ts — the real governed write adapters ──────────
  const portalRegistry = await import('../../server/src/connectors/login-portal-registry.js');
  for (const provider of portalRegistry.listPortalProviders()) {
    const adapter = portalRegistry.getPortalAdapter(provider);
    if (!adapter) continue;
    let url: string | null = null;
    try {
      const candidate = adapter.adminUrl({ domain: '' });
      // shopify's adminUrl is domain-templated (`https://${domain}/admin`); with an
      // empty domain that yields "https:///admin", which Node's URL parser quietly
      // reinterprets as hostname "admin" (the collapsed empty netloc) rather than
      // failing to parse — so a bare hostname check does not catch it. A real landing
      // host must contain a dot (every provider here uses a dotted domain); anything
      // that doesn't is the template with no domain substituted, not a real host.
      const hostname = new URL(candidate).hostname;
      url = hostname.includes('.') ? candidate : null;
    } catch { url = null; }
    if (url) {
      entries.push({
        id: `login-portal:${provider}`,
        label: `${provider[0]!.toUpperCase()}${provider.slice(1)} (login portal)`,
        category: 'login-portal',
        source: 'server/src/connectors/login-portal-registry.ts',
        landingUrl: url,
        urlSource: 'repo',
        expectedDomain: domainFor(url),
        testable: true,
      });
    } else {
      // shopify: no repo-wide landing URL exists (per-merchant domain required), but
      // the vendor's own public login page is still a legitimate, honest fallback.
      const fallback = WELL_KNOWN_PUBLIC_URL[provider] ?? null;
      entries.push({
        id: `login-portal:${provider}`,
        label: `${provider[0]!.toUpperCase()}${provider.slice(1)} (login portal)`,
        category: 'login-portal',
        source: 'server/src/connectors/login-portal-registry.ts',
        landingUrl: fallback,
        urlSource: fallback ? 'well-known-public' : 'none',
        expectedDomain: fallback ? domainFor(fallback) : null,
        testable: Boolean(fallback),
        notTestableReason: fallback ? undefined : `${provider}'s adminUrl() is templated on a per-merchant domain; no repo-wide landing URL exists.`,
      });
    }
  }

  // ── 2. connector-service-vocabulary.ts — named-service gap-detection vocabulary ──
  const vocab = await import('../../server/src/runtime/connector-service-vocabulary.js');
  const alreadyCovered = new Set(entries.map((e) => e.id.split(':')[1]));
  for (const service of vocab.listRecognizedConnectorServices()) {
    if (alreadyCovered.has(service.serviceId)) continue; // don't double-test clover
    const url = WELL_KNOWN_PUBLIC_URL[service.serviceId] ?? null;
    const byDesign = NO_LANDING_URL_BY_DESIGN.has(service.serviceId);
    entries.push({
      id: `vocabulary:${service.serviceId}`,
      label: service.label,
      category: 'named-service-vocabulary',
      source: 'server/src/runtime/connector-service-vocabulary.ts',
      landingUrl: url,
      urlSource: url ? 'well-known-public' : 'none',
      expectedDomain: url ? domainFor(url) : null,
      testable: Boolean(url) && !byDesign,
      notTestableReason: byDesign
        ? `${service.label} is a local device channel, not a web service — there is no landing page by design.`
        : url ? undefined : `No landing URL is known for "${service.label}" (builtIn=${service.builtIn}); this repo only recognizes the NAME for connector-gap detection.`,
    });
  }

  // ── 3. reference-connectors.ts — explicitly DEMO / NONE_DEMO_FIXTURE connectors ──
  const referenceMod = await import('../../server/src/connectors/reference-connectors.js');
  for (const connector of referenceMod.referenceConnectors()) {
    const m = connector.manifest;
    entries.push({
      id: `reference:${m.id}`,
      label: m.name,
      category: 'reference-connector',
      source: 'server/src/connectors/reference-connectors.ts',
      landingUrl: null,
      urlSource: 'none',
      expectedDomain: null,
      testable: false,
      notTestableReason: `${m.name} is a reference/${m.lane} connector with transport=${m.transport} (${m.demo_notice ?? 'no live transport by design'}); it has no landing page to reach.`,
    });
  }

  // ── 4. system-connectors.ts — local-only system adapters ────────────────────
  const SYSTEM_CONNECTOR_TYPES: Array<{ type: string; label: string }> = [
    { type: 'file-ingest', label: 'Structured File Ingest' },
    { type: 'personal-data-server', label: 'Personal Data Server' },
  ];
  for (const sysConn of SYSTEM_CONNECTOR_TYPES) {
    entries.push({
      id: `system:${sysConn.type}`,
      label: sysConn.label,
      category: 'system-connector',
      source: 'server/src/providers/system-connectors.ts',
      landingUrl: null,
      urlSource: 'none',
      expectedDomain: null,
      testable: false,
      notTestableReason: `${sysConn.label} is a local system connector (no external service, no landing page).`,
    });
  }

  // ── 5. mobile-backend/connector-registry.ts — abstract capability kinds ─────
  const mobileRegistry = await import('../../server/src/mobile-backend/connector-registry.js');
  for (const capability of mobileRegistry.listConnectorCapabilities({})) {
    // A handful of these kinds map onto a service already covered above (shopify,
    // gmail, calendar->google_calendar); everything else is an internal capability
    // category (approval_gate, crm, database, manual, ...) with no external landing page.
    const aliasToVocabulary: Record<string, string> = {
      shopify: 'shopify', gmail: 'gmail', calendar: 'google_calendar', contacts: 'gmail',
    };
    const alias = aliasToVocabulary[capability.kind];
    if (alias && entries.some((e) => e.id === `vocabulary:${alias}` || e.id === `login-portal:${alias}`)) continue;
    entries.push({
      id: `mobile-kind:${capability.kind}`,
      label: capability.displayName,
      category: 'mobile-connector-kind',
      source: 'server/src/mobile-backend/connector-registry.ts',
      landingUrl: null,
      urlSource: 'none',
      expectedDomain: null,
      testable: false,
      notTestableReason: `${capability.displayName} is an abstract connector-kind capability descriptor (availability=${capability.availability}), not a literal external service with a landing page.`,
    });
  }

  // ── 6. universal-connector-descriptor.ts — operator-provided runtime registry ──
  // This is a dynamic SQLite-backed registry an operator populates by adding a real
  // login URL at runtime (generateConnectorDescriptor). It ships EMPTY on a fresh
  // checkout, so whatever it currently holds is reported honestly — never padded.
  try {
    const descriptorMod = await import('../../server/src/runtime/universal-connector-descriptor.js');
    for (const descriptor of descriptorMod.listConnectorDescriptors()) {
      entries.push({
        id: `descriptor:${descriptor.service}`,
        label: descriptor.displayName,
        category: 'universal-descriptor',
        source: 'server/src/runtime/universal-connector-descriptor.ts (operator-registered, SQLite)',
        landingUrl: descriptor.loginUrl || null,
        urlSource: descriptor.loginUrl ? 'repo' : 'none',
        expectedDomain: descriptor.loginUrl ? domainFor(descriptor.loginUrl) : null,
        testable: Boolean(descriptor.loginUrl),
        notTestableReason: descriptor.loginUrl ? undefined : 'No loginUrl was ever registered for this descriptor.',
      });
    }
  } catch {
    // The descriptor DB may not be initialized in every run context; that is not a
    // catalog gap, just an empty/uninitialized runtime registry.
  }

  return entries;
}
