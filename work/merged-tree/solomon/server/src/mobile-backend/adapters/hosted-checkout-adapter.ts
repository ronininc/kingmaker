// Hosted-checkout link builder — payment-partner agnostic.
//
// Solomon NEVER touches card data. The card is entered on the configured payment
// partner's own PCI-scoped hosted checkout page; this pure function only turns an
// order (amount, currency, tokenized order reference) into a signed, well-formed
// checkout URL that the storefront's Pay button points at. No network, no card
// data, no model: deterministic and 8GB-safe.
//
// The founder connects any hosted-checkout provider by configuring
// HOSTED_CHECKOUT_BASE (its hosted-checkout origin) and, optionally,
// HOSTED_CHECKOUT_LINK_SIGNING_SECRET. Nothing here fabricates a gateway — it
// stays inert (fail-closed) until the real base URL is configured. The
// authoritative PCI payload boundary lives in payment-account-data-boundary.ts;
// the PAN guard below is defense-in-depth so a card number can never be smuggled
// into a link.

import { createHmac } from 'node:crypto';

export interface CheckoutLinkInput {
  amountMinor: number; // integer minor units (e.g. cents)
  currency: string; // ISO-4217, e.g. USD
  orderRef: string; // tokenized order reference — NEVER card data
  base?: string; // payment partner's hosted-checkout base URL (else HOSTED_CHECKOUT_BASE)
  signingSecret?: string; // optional HMAC signing (else HOSTED_CHECKOUT_LINK_SIGNING_SECRET)
  description?: string;
}

export type CheckoutLinkResult =
  | { ok: true; url: string; signed: boolean; carriesCardData: false }
  | { ok: false; error: string };

const MAX_AMOUNT_MINOR = 99_999_999; // <= $999,999.99 sanity ceiling
const CURRENCY = /^[A-Z]{3}$/;
const ORDER_REF = /^[A-Za-z0-9._:-]{1,120}$/;

function luhnValid(run: string): boolean {
  if (run.length < 13 || run.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = run.length - 1; i >= 0; i -= 1) {
    let d = run.charCodeAt(i) - 48;
    if (alt) { d *= 2; if (d > 9) d -= 9; }
    sum += d;
    alt = !alt;
  }
  return sum % 10 === 0;
}

// Detect a Luhn-valid 13-19 digit run (a plausible card number), ignoring spaces and
// dashes. Char-code scan only, so no regex escape can be corrupted.
function looksLikePan(value: string): boolean {
  const t = String(value ?? '');
  let compact = '';
  for (let i = 0; i < t.length; i += 1) {
    const c = t.charCodeAt(i);
    if (c === 32 || c === 45) continue; // space or dash separators inside a PAN
    compact += t[i];
  }
  let run = '';
  const runs: string[] = [];
  for (let i = 0; i <= compact.length; i += 1) {
    const c = i < compact.length ? compact.charCodeAt(i) : -1;
    if (c >= 48 && c <= 57) run += compact[i];
    else { if (run.length >= 13) runs.push(run); run = ''; }
  }
  return runs.some((r) => r.length <= 19 && luhnValid(r));
}

/** Is a usable hosted-checkout base configured (https, no query/hash)? Pure env read — this is what
 *  decides whether a generated storefront's Pay button is live or honestly disabled. */
export function hostedCheckoutConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const base = String(env.HOSTED_CHECKOUT_BASE ?? '').trim();
  if (!base) return false;
  try {
    const url = new URL(base);
    return url.protocol === 'https:' && !url.search && !url.hash;
  } catch { return false; }
}

export function buildHostedCheckoutUrl(input: CheckoutLinkInput): CheckoutLinkResult {
  const base = String(input.base ?? process.env.HOSTED_CHECKOUT_BASE ?? '').trim();
  if (!base) return { ok: false, error: 'HOSTED_CHECKOUT_BASE_NOT_CONFIGURED' };
  let baseUrl: URL;
  try { baseUrl = new URL(base); } catch { return { ok: false, error: 'CHECKOUT_BASE_NOT_A_URL' }; }
  if (baseUrl.protocol !== 'https:') return { ok: false, error: 'CHECKOUT_BASE_MUST_BE_HTTPS' };
  if (baseUrl.search || baseUrl.hash) return { ok: false, error: 'CHECKOUT_BASE_MUST_HAVE_NO_QUERY_OR_HASH' };

  if (!Number.isInteger(input.amountMinor) || input.amountMinor <= 0 || input.amountMinor > MAX_AMOUNT_MINOR) {
    return { ok: false, error: 'INVALID_AMOUNT_MINOR' };
  }
  const currency = String(input.currency ?? '').toUpperCase();
  if (!CURRENCY.test(currency)) return { ok: false, error: 'INVALID_CURRENCY' };
  if (!ORDER_REF.test(String(input.orderRef ?? ''))) return { ok: false, error: 'UNSAFE_ORDER_REF' };

  // Defense-in-depth: no card-like data may ride the link, in any field.
  const description = String(input.description ?? '').slice(0, 140);
  for (const field of [input.orderRef, description]) {
    if (looksLikePan(field)) return { ok: false, error: 'CARD_DATA_REJECTED' };
  }

  const url = new URL(baseUrl.toString());
  url.searchParams.set('amount', String(input.amountMinor));
  url.searchParams.set('currency', currency);
  url.searchParams.set('order_ref', input.orderRef);
  if (description) url.searchParams.set('desc', description);

  const secret = String(input.signingSecret ?? process.env.HOSTED_CHECKOUT_LINK_SIGNING_SECRET ?? '').trim();
  let signed = false;
  if (secret) {
    const sig = createHmac('sha256', secret)
      .update(`${input.amountMinor}:${currency}:${input.orderRef}`)
      .digest('hex');
    url.searchParams.set('sig', sig);
    signed = true;
  }

  return { ok: true, url: url.toString(), signed, carriesCardData: false };
}
