// RONIN SUPPLY — the shipping-delay apology.
//
// The copy below is Robbie's, word for word. It is never rewritten, trimmed, or
// "improved" without his tap: tests/ronin-supply-phase1 pins it byte-for-byte, so a
// silent edit fails the suite.
//
// Where it shows:
//   NOW   — the store's shipping policy page (codegen-storefront.ts renders it when
//           the brief carries shippingPolicy) and the order confirmation screen
//           (GET /order/success, routes/ronin-supply.ts).
//   LATER — the order confirmation email, once Robbie connects an email provider
//           (Resend / SendGrid / MailChannels). composeOrderConfirmationEmail() builds
//           it today; nothing is sent until a provider is connected.
//
// KILL CONDITION: the apology says the item ships direct from the supplier. That is
// only true for a SUPPLIER_DIRECT product, so the moment a product's fulfillment
// switches to OWN_STOCK the apology stops for that product. A product with no
// sourcing record is not known to be supplier-direct, so it never gets the apology
// either: the message is never a claim the store cannot back.

import type { FulfillmentMode } from './sourcing.js';

export const RONIN_SUPPLY_SHIPPING_APOLOGY =
  "Thanks for ordering from Ronin Supply. Honest heads-up: your item ships direct from our supplier, so it'll take a little longer than usual — we're a small operation building toward holding our own stock. We appreciate your patience, and we'll send tracking the moment it's moving. — Robbie";

/** The apology for one product, or null when it does not apply (the kill condition). */
export function shippingApologyFor(product: { fulfillment?: FulfillmentMode } | null | undefined): string | null {
  return product?.fulfillment === 'SUPPLIER_DIRECT' ? RONIN_SUPPLY_SHIPPING_APOLOGY : null;
}

/** Store-wide placements (the shipping policy page) show it while ANY product ships supplier-direct. */
export function storeShowsShippingApology(products: Array<{ fulfillment?: FulfillmentMode }>): boolean {
  return products.some((product) => product.fulfillment === 'SUPPLIER_DIRECT');
}

function escapeHtml(value: string): string {
  return String(value ?? '')
    .split('&').join('&amp;')
    .split('<').join('&lt;')
    .split('>').join('&gt;')
    .split('"').join('&quot;')
    .split("'").join('&#39;');
}

/**
 * The order confirmation screen the hosted checkout returns the customer to.
 * Self-contained (no external assets) so it renders under any CSP.
 */
export function renderOrderConfirmationHtml(input: {
  /** Omitted for an order that is not a Ronin Supply product: no store branding is assumed. */
  storeName?: string;
  orderId?: string;
  productName?: string;
  apology: string | null;
}): string {
  const store = input.storeName ? escapeHtml(input.storeName) : '';
  const lines = [
    input.productName ? `<p class="item">${escapeHtml(input.productName)}</p>` : '',
    input.orderId ? `<p class="ref">Order reference: <code>${escapeHtml(input.orderId)}</code></p>` : '',
    input.apology ? `<p class="apology" data-shipping-apology="supplier-direct">${escapeHtml(input.apology)}</p>` : '',
  ].filter(Boolean).join('\n    ');
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="robots" content="noindex" />
  <title>Order received${store ? ` | ${store}` : ''}</title>
  <style>body{margin:0;background:#0b0d10;color:#e8ecf1;font:16px/1.6 Inter,-apple-system,system-ui,"Segoe UI",Arial,sans-serif}main{max-width:640px;margin:0 auto;padding:48px 20px}h1{font-size:28px;margin:0 0 16px}.apology{border-left:3px solid #4d9bff;padding:4px 0 4px 14px;margin-top:20px}code{font-size:14px}a{color:#4d9bff}</style>
</head>
<body>
  <main>
    <h1>Order received</h1>
    ${lines}
    <p><a href="/">Back to ${store || 'the store'}</a></p>
  </main>
</body>
</html>
`;
}

// ── LATER: the order confirmation email ──────────────────────────────────────

export type OrderEmailProvider = 'RESEND' | 'SENDGRID' | 'MAILCHANNELS';

const PROVIDER_KEYS: Array<{ provider: OrderEmailProvider; envKey: string; url: string }> = [
  { provider: 'RESEND', envKey: 'RESEND_API_KEY', url: 'https://resend.com' },
  { provider: 'SENDGRID', envKey: 'SENDGRID_API_KEY', url: 'https://sendgrid.com' },
  { provider: 'MAILCHANNELS', envKey: 'MAILCHANNELS_API_KEY', url: 'https://www.mailchannels.com' },
];

export type OrderEmailReadiness =
  | { state: 'PROVIDER_NOT_CONNECTED'; autoSend: false; reason: string; connectOptions: Array<{ provider: OrderEmailProvider; envKey: string; url: string }> }
  | { state: 'PROVIDER_CONNECTED_SEND_NOT_WIRED'; autoSend: false; provider: OrderEmailProvider; reason: string };

/**
 * Is the confirmation email able to go out? Connecting a provider is Robbie's tap.
 * Even with a key present this build does not send: the provider transport and the
 * customer's email address (orders store none today) are the next step, and a
 * queued email is never reported as a sent one.
 */
export function resolveOrderEmailReadiness(env: NodeJS.ProcessEnv = process.env): OrderEmailReadiness {
  const connected = PROVIDER_KEYS.find((entry) => String(env[entry.envKey] ?? '').trim().length > 0);
  if (!connected) {
    return {
      state: 'PROVIDER_NOT_CONNECTED',
      autoSend: false,
      reason: 'No email provider is connected, so the confirmation email (with the shipping apology) is composed but not sent. Connecting Resend, SendGrid, or MailChannels is Robbie\'s tap; each has a free tier.',
      connectOptions: PROVIDER_KEYS,
    };
  }
  return {
    state: 'PROVIDER_CONNECTED_SEND_NOT_WIRED',
    autoSend: false,
    provider: connected.provider,
    reason: `${connected.provider} is connected, but the send step is not wired yet: orders do not store the customer email address. Nothing has been sent.`,
  };
}

/** The confirmation email body: the order line, then Robbie's apology when it applies. */
export function composeOrderConfirmationEmail(input: {
  orderId: string;
  productName: string;
  fulfillment?: FulfillmentMode;
}): { subject: string; text: string; includesShippingApology: boolean } {
  const apology = shippingApologyFor({ fulfillment: input.fulfillment });
  const text = [`Order ${input.orderId}: ${input.productName}`, ...(apology ? ['', apology] : [])].join('\n');
  return {
    subject: `Ronin Supply order received: ${input.productName}`,
    text,
    includesShippingApology: apology !== null,
  };
}
