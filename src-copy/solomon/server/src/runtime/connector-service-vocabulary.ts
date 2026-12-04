// CONNECTOR SERVICE VOCABULARY — so I can REALIZE it needs a connector it doesn't have.
//
// The operator: "sometimes I ask Solomon to do stuff, and it's completely unable to realize
// that it needs a new connector and doesn't have one." connectorAction only knew a handful of
// built-in services (Clover, Gmail, Google *, SMS); a request naming Shopify/QuickBooks/Stripe
// resolved to nothing and fell through to a generic "which service?" or misrouted entirely.
//
// This recognizes a BROAD vocabulary of named third-party services — including ones with no
// built-in adapter — but ONLY when an action or possessive context is present, so "what is
// Shopify?" stays a research question while "sync my Shopify inventory" is understood as a
// connector task. Services flagged builtIn:false are the ones I have no adapter for yet:
// naming one lets the connector lane say "you don't have a Shopify connector set up" instead of
// failing blindly. This is the intent half of the sovereign-augmentation doctrine: notice the gap.

export interface RecognizedConnectorService {
  serviceId: string;
  label: string;
  builtIn: boolean; // true = connectorAction can already act on it; false = no adapter yet (a gap)
}

interface ServiceEntry extends RecognizedConnectorService {
  pattern: RegExp;
}

// builtIn services mirror connectorAction's own vocabulary; the rest are common operator/merchant
// services I have no adapter for yet, so naming one is recognized as a connector GAP.
const SERVICES: ServiceEntry[] = [
  { serviceId: 'clover', label: 'Clover', builtIn: true, pattern: /\bclover\b/ },
  { serviceId: 'gmail', label: 'Gmail', builtIn: true, pattern: /\b(?:gmail|inbox)\b/ },
  { serviceId: 'google_sheets', label: 'Google Sheets', builtIn: true, pattern: /\b(?:google\s+)?sheets?\b|\bspreadsheet\b/ },
  { serviceId: 'google_docs', label: 'Google Docs', builtIn: true, pattern: /\b(?:google\s+)?docs?\b/ },
  { serviceId: 'google_drive', label: 'Google Drive', builtIn: true, pattern: /\b(?:google\s+)?drive\b/ },
  { serviceId: 'google_calendar', label: 'Google Calendar', builtIn: true, pattern: /\b(?:google\s+)?calendar\b/ },
  { serviceId: 'messages_sms', label: 'Messages', builtIn: true, pattern: /\b(?:sms|imessage)\b/ },
  // No adapter yet — recognizing these is what lets Solomon name the gap.
  { serviceId: 'shopify', label: 'Shopify', builtIn: false, pattern: /\bshopify\b/ },
  { serviceId: 'woocommerce', label: 'WooCommerce', builtIn: false, pattern: /\bwoo\s*commerce\b/ },
  { serviceId: 'quickbooks', label: 'QuickBooks', builtIn: false, pattern: /\bquick\s*books\b/ },
  { serviceId: 'xero', label: 'Xero', builtIn: false, pattern: /\bxero\b/ },
  { serviceId: 'stripe', label: 'Stripe', builtIn: false, pattern: /\bstripe\b/ },
  { serviceId: 'square', label: 'Square', builtIn: false, pattern: /\bsquare\b/ },
  { serviceId: 'paypal', label: 'PayPal', builtIn: false, pattern: /\bpaypal\b/ },
  { serviceId: 'mailchimp', label: 'Mailchimp', builtIn: false, pattern: /\bmail\s*chimp\b/ },
  { serviceId: 'klaviyo', label: 'Klaviyo', builtIn: false, pattern: /\bklaviyo\b/ },
  { serviceId: 'hubspot', label: 'HubSpot', builtIn: false, pattern: /\bhub\s*spot\b/ },
  { serviceId: 'salesforce', label: 'Salesforce', builtIn: false, pattern: /\bsales\s*force\b/ },
  { serviceId: 'slack', label: 'Slack', builtIn: false, pattern: /\bslack\b/ },
  { serviceId: 'notion', label: 'Notion', builtIn: false, pattern: /\bnotion\b/ },
  { serviceId: 'airtable', label: 'Airtable', builtIn: false, pattern: /\bair\s*table\b/ },
  { serviceId: 'shipstation', label: 'ShipStation', builtIn: false, pattern: /\bship\s*station\b/ },
  { serviceId: 'etsy', label: 'Etsy', builtIn: false, pattern: /\betsy\b/ },
  { serviceId: 'ebay', label: 'eBay', builtIn: false, pattern: /\be\s*bay\b/ },
  { serviceId: 'toast', label: 'Toast', builtIn: false, pattern: /\btoast\s+(?:pos|point|register|menu|order)/ },
  { serviceId: 'lightspeed', label: 'Lightspeed', builtIn: false, pattern: /\blightspeed\b/ },
  { serviceId: 'wix', label: 'Wix', builtIn: false, pattern: /\bwix\b/ },
  { serviceId: 'squarespace', label: 'Squarespace', builtIn: false, pattern: /\bsquare\s*space\b/ },
  // ── Payment processing / gateways / merchant-services + ERP (net-new; recognized so Solomon
  //    names the gap and routes to the connector lane instead of falling through). No adapter yet. ──
  { serviceId: 'authorize_net', label: 'Authorize.Net', builtIn: false, pattern: /\bauthorize\.?\s*net\b/ },
  { serviceId: 'braintree', label: 'Braintree', builtIn: false, pattern: /\bbraintree\b/ },
  { serviceId: 'adyen', label: 'Adyen', builtIn: false, pattern: /\badyen\b/ },
  { serviceId: 'nmi', label: 'NMI', builtIn: false, pattern: /\bnmi\b/ },
  { serviceId: 'helcim', label: 'Helcim', builtIn: false, pattern: /\bhelcim\b/ },
  { serviceId: 'checkout_com', label: 'Checkout.com', builtIn: false, pattern: /\bcheckout\.com\b/ },
  { serviceId: 'worldpay', label: 'Worldpay', builtIn: false, pattern: /\bworld\s*pay\b/ },
  { serviceId: 'fiserv', label: 'Fiserv', builtIn: false, pattern: /\b(?:fiserv|first\s*data)\b/ },
  { serviceId: 'global_payments', label: 'Global Payments', builtIn: false, pattern: /\bglobal\s*payments\b/ },
  { serviceId: 'tsys', label: 'TSYS', builtIn: false, pattern: /\btsys\b/ },
  { serviceId: 'elavon', label: 'Elavon', builtIn: false, pattern: /\belavon\b/ },
  { serviceId: 'chase_paymentech', label: 'Chase Paymentech', builtIn: false, pattern: /\b(?:chase\s*paymentech|paymentech)\b/ },
  { serviceId: 'plaid', label: 'Plaid', builtIn: false, pattern: /\bplaid\b/ },
  { serviceId: 'odoo', label: 'Odoo', builtIn: false, pattern: /\bodoo\b/ },
];

// An action/possessive context — so a NAMED service becomes a connector task only when the
// operator is asking to DO something with it. "build" / "make" / "create" are deliberately
// excluded: "build a Shopify-style store" is CodeGen, not a connector call.
const CONNECTOR_ACTION = /\b(?:send|sends|post|posts|sync|syncs|update|updates|read|reads|pull|pulls|push|pushes|export|exports|import|imports|list|lists|delete|remove|schedule|draft|reply|upload|download|fetch|connect|integrate|link|log\s*in(?:to)?|refund|charge|invoice|fulfil|fulfill|ship|reconcile|sell|publish)\b/i;

/** The full recognized-service vocabulary, without the pattern regex. Read-only
 *  introspection for callers (e.g. a connector-catalog audit) that need the whole
 *  list rather than a single transcript match. */
export function listRecognizedConnectorServices(): RecognizedConnectorService[] {
  return SERVICES.map(({ serviceId, label, builtIn }) => ({ serviceId, label, builtIn }));
}

export function recognizeConnectorService(transcript: string): RecognizedConnectorService | null {
  const q = String(transcript || '').toLowerCase();
  const match = SERVICES.find((s) => s.pattern.test(q));
  if (!match) return null;
  // Require action or "my <service>" so a bare mention ("what is Shopify?") stays a question.
  const possessive = /\bmy\b/.test(q);
  if (!CONNECTOR_ACTION.test(q) && !possessive) return null;
  return { serviceId: match.serviceId, label: match.label, builtIn: match.builtIn };
}
