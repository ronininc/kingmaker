// STRIPE HOSTED CHECKOUT — the money lane that needs no business verification.
//
// Why this exists: Stripe TEST mode issues keys instantly with no company
// registration, so the full loop (storefront -> order -> checkout -> paid ->
// fulfilment) can be proven for real before any legal entity exists. The same
// code path serves live keys later; only the key changes.
//
// Card data NEVER touches Solomon. We create a Checkout Session server-side and
// hand the customer Stripe's hosted page. Solomon stores the order and the
// session id — never a PAN, never a CVV.
//
// Honesty rules enforced here:
//  - TEST keys are detected and reported as TEST. A test payment must never be
//    presented as real revenue.
//  - No key => inert. It refuses rather than pretending checkout is configured.
//  - The secret key is sent in an Authorization header, never in a URL.

export type StripeMode = 'TEST' | 'LIVE';

export interface StripeConfig {
  secretKey: string;
  mode: StripeMode;
  successUrl: string;
  cancelUrl: string;
}

export type StripeResolution =
  | { ok: true; config: StripeConfig }
  | { ok: false; state: 'CONFIG_REQUIRED'; reason: string };

/** Stripe key prefixes are authoritative about which world you are in. */
export function stripeModeFor(secretKey: string): StripeMode | null {
  const key = String(secretKey ?? '').trim();
  if (/^sk_test_|^rk_test_/.test(key)) return 'TEST';
  if (/^sk_live_|^rk_live_/.test(key)) return 'LIVE';
  return null;
}

export function resolveStripeConfig(env: NodeJS.ProcessEnv = process.env): StripeResolution {
  const secretKey = String(env.STRIPE_SECRET_KEY ?? '').trim();
  if (!secretKey) {
    return { ok: false, state: 'CONFIG_REQUIRED', reason: 'STRIPE_SECRET_KEY is not set. Create a free Stripe account and paste the TEST secret key (sk_test_...) to prove the checkout loop without any business verification.' };
  }
  const mode = stripeModeFor(secretKey);
  if (!mode) {
    return { ok: false, state: 'CONFIG_REQUIRED', reason: 'STRIPE_SECRET_KEY is not a recognisable Stripe secret key (expected sk_test_… or sk_live_…).' };
  }
  const base = String(env.SOLOMON_STOREFRONT_BASE_URL ?? 'http://127.0.0.1:3001').trim().replace(/\/+$/, '');
  return {
    ok: true,
    config: {
      secretKey,
      mode,
      successUrl: String(env.STRIPE_SUCCESS_URL ?? `${base}/order/success?session={CHECKOUT_SESSION_ID}`).trim(),
      cancelUrl: String(env.STRIPE_CANCEL_URL ?? `${base}/order/cancelled`).trim(),
    },
  };
}

export interface CheckoutTransport {
  (input: { url: string; headers: Record<string, string>; body: string }): Promise<{ status: number; body: unknown }>;
}

export interface CheckoutLine {
  name: string;
  amountMinor: number;
  quantity: number;
  currency?: string;
}

export type CheckoutSessionResult =
  | { ok: true; checkoutUrl: string; sessionId: string; mode: StripeMode; isTestPayment: boolean }
  | { ok: false; state: 'CONFIG_REQUIRED' | 'INVALID_ORDER' | 'PROVIDER_ERROR' | 'TRANSPORT_FAILED'; reason: string };

/** Stripe expects form-encoded bodies with indexed line-item keys. */
export function encodeCheckoutBody(lines: CheckoutLine[], config: StripeConfig, orderRef: string): string {
  const params = new URLSearchParams();
  params.set('mode', 'payment');
  params.set('success_url', config.successUrl);
  params.set('cancel_url', config.cancelUrl);
  params.set('client_reference_id', orderRef);
  lines.forEach((line, i) => {
    const currency = (line.currency ?? 'usd').toLowerCase();
    params.set(`line_items[${i}][price_data][currency]`, currency);
    params.set(`line_items[${i}][price_data][product_data][name]`, line.name);
    params.set(`line_items[${i}][price_data][unit_amount]`, String(line.amountMinor));
    params.set(`line_items[${i}][quantity]`, String(line.quantity));
  });
  return params.toString();
}

function validLines(lines: CheckoutLine[]): string | null {
  if (!Array.isArray(lines) || lines.length === 0) return 'the order has no line items';
  for (const line of lines) {
    if (!String(line?.name ?? '').trim()) return 'a line item has no product name';
    if (!Number.isInteger(line.amountMinor) || line.amountMinor <= 0) return `line "${line.name}" has an invalid amount`;
    if (!Number.isInteger(line.quantity) || line.quantity <= 0) return `line "${line.name}" has an invalid quantity`;
  }
  return null;
}

/**
 * Create a hosted Checkout Session. Returns the URL the customer is sent to.
 * Fails closed on every unhappy path — a storefront never shows a broken or
 * fabricated checkout link.
 */
export async function createCheckoutSession(input: {
  lines: CheckoutLine[];
  orderRef: string;
  transport: CheckoutTransport;
  env?: NodeJS.ProcessEnv;
}): Promise<CheckoutSessionResult> {
  const resolution = resolveStripeConfig(input.env ?? process.env);
  if (!resolution.ok) return { ok: false, state: 'CONFIG_REQUIRED', reason: resolution.reason };

  const invalid = validLines(input.lines);
  if (invalid) return { ok: false, state: 'INVALID_ORDER', reason: invalid };
  if (!String(input.orderRef ?? '').trim()) return { ok: false, state: 'INVALID_ORDER', reason: 'an order reference is required' };

  const { config } = resolution;
  let response: { status: number; body: unknown };
  try {
    response = await input.transport({
      url: 'https://api.stripe.com/v1/checkout/sessions',
      headers: {
        // The secret rides in the header, never the URL.
        authorization: `Bearer ${config.secretKey}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: encodeCheckoutBody(input.lines, config, input.orderRef),
    });
  } catch (error) {
    return { ok: false, state: 'TRANSPORT_FAILED', reason: error instanceof Error ? error.message : 'transport threw' };
  }

  if (response.status < 200 || response.status >= 300) {
    const message = (response.body as { error?: { message?: string } } | undefined)?.error?.message;
    return { ok: false, state: 'PROVIDER_ERROR', reason: message || `Stripe returned HTTP ${response.status}` };
  }
  const body = response.body as { id?: string; url?: string } | undefined;
  if (!body?.url || !body?.id) return { ok: false, state: 'PROVIDER_ERROR', reason: 'Stripe returned no checkout URL' };

  return {
    ok: true,
    checkoutUrl: body.url,
    sessionId: body.id,
    mode: config.mode,
    // A TEST payment is never real revenue and must be labelled everywhere it appears.
    isTestPayment: config.mode === 'TEST',
  };
}
