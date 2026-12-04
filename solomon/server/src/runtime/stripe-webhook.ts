// STRIPE WEBHOOK VERIFICATION — the only thing allowed to mark an order PAID.
//
// This is the highest-value forgery target in the whole storefront: anyone who
// can convince Solomon a payment happened gets goods for free. So verification is
// deliberately strict and fail-closed at every step.
//
// Stripe signs `${timestamp}.${rawBody}` with the endpoint secret and sends
// `Stripe-Signature: t=<ts>,v1=<sig>[,v1=<sig2>]`. Three properties matter:
//
//  1. RAW BYTES. The signature covers the exact payload Stripe sent. Verifying a
//     re-serialised JSON object would fail on key order or whitespace, and
//     "fixing" that by skipping verification is how stores get robbed. The route
//     must therefore use express.raw(), not express.json().
//  2. TIMING-SAFE COMPARISON. A plain === leaks how much of the signature matched
//     and can be walked byte by byte.
//  3. REPLAY WINDOW. A valid old event, re-sent, must not re-mark an order. The
//     timestamp is checked against a tolerance.
//
// No secret configured => every event is rejected. An unverified event is never
// treated as payment.

import { createHmac, timingSafeEqual } from 'node:crypto';

export type WebhookVerdict =
  | { ok: true; event: StripeEvent }
  | { ok: false; reason: string; code: 'NO_SECRET' | 'MALFORMED_HEADER' | 'BAD_SIGNATURE' | 'STALE_TIMESTAMP' | 'BAD_PAYLOAD' };

export interface StripeEvent {
  id: string;
  type: string;
  data: { object: Record<string, unknown> };
}

/** Default tolerance, matching Stripe's own recommendation. */
export const DEFAULT_TOLERANCE_SECONDS = 300;

interface ParsedHeader { timestamp: number; signatures: string[] }

/** Parse `t=...,v1=...` — tolerating multiple v1 entries during secret rotation. */
export function parseStripeSignatureHeader(header: string): ParsedHeader | null {
  const parts = String(header ?? '').split(',').map((p) => p.trim()).filter(Boolean);
  let timestamp = NaN;
  const signatures: string[] = [];
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    const key = part.slice(0, eq);
    const value = part.slice(eq + 1);
    if (key === 't') timestamp = Number(value);
    else if (key === 'v1' && value) signatures.push(value);
  }
  if (!Number.isFinite(timestamp) || signatures.length === 0) return null;
  return { timestamp, signatures };
}

function safeEquals(a: string, b: string): boolean {
  const left = Buffer.from(a, 'utf8');
  const right = Buffer.from(b, 'utf8');
  // Length must be compared first; timingSafeEqual throws on a mismatch.
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Verify a Stripe webhook. `rawBody` MUST be the exact bytes received.
 */
export function verifyStripeWebhook(input: {
  rawBody: string | Buffer;
  signatureHeader: string;
  secret: string;
  nowSeconds?: number;
  toleranceSeconds?: number;
}): WebhookVerdict {
  const secret = String(input.secret ?? '').trim();
  if (!secret) {
    return { ok: false, code: 'NO_SECRET', reason: 'STRIPE_WEBHOOK_SECRET is not set. Without it a payment notification cannot be authenticated, so every event is rejected.' };
  }

  const parsed = parseStripeSignatureHeader(input.signatureHeader);
  if (!parsed) return { ok: false, code: 'MALFORMED_HEADER', reason: 'Stripe-Signature header is missing or malformed.' };

  const raw = typeof input.rawBody === 'string' ? input.rawBody : input.rawBody.toString('utf8');
  const expected = createHmac('sha256', secret).update(`${parsed.timestamp}.${raw}`, 'utf8').digest('hex');

  // Signature BEFORE timestamp: an attacker should learn nothing from the
  // ordering of our checks.
  if (!parsed.signatures.some((candidate) => safeEquals(candidate, expected))) {
    return { ok: false, code: 'BAD_SIGNATURE', reason: 'Signature does not match the payload. The event was not sent by Stripe, or the body was modified in transit.' };
  }

  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const tolerance = input.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  if (Math.abs(now - parsed.timestamp) > tolerance) {
    // Correctly signed but old: a replay of a genuine past event.
    return { ok: false, code: 'STALE_TIMESTAMP', reason: `Event timestamp is outside the ${tolerance}s tolerance — treated as a replay and rejected.` };
  }

  let event: StripeEvent;
  try {
    event = JSON.parse(raw) as StripeEvent;
  } catch {
    return { ok: false, code: 'BAD_PAYLOAD', reason: 'Verified payload is not valid JSON.' };
  }
  if (!event?.id || !event?.type) return { ok: false, code: 'BAD_PAYLOAD', reason: 'Verified payload is not a Stripe event.' };

  return { ok: true, event };
}

// ── Idempotency ────────────────────────────────────────────────────────────
// Stripe retries until it gets a 2xx, so the SAME event will arrive more than
// once. Without this, one payment could mark an order paid repeatedly (and later,
// trigger fulfilment more than once).
const seenEventIds = new Set<string>();
const MAX_REMEMBERED = 10_000;

export function isDuplicateEvent(eventId: string): boolean {
  return seenEventIds.has(eventId);
}

export function rememberEvent(eventId: string): void {
  if (seenEventIds.size > MAX_REMEMBERED) seenEventIds.clear();
  seenEventIds.add(eventId);
}

export function resetSeenEvents(): void { seenEventIds.clear(); }

/**
 * What a verified event means for an order. Only a genuinely completed, PAID
 * checkout marks an order paid — `complete` alone is not payment.
 */
export interface PaymentOutcome {
  kind: 'PAID' | 'FAILED' | 'IGNORED';
  orderRef: string | null;
  amountMinor: number | null;
  currency: string | null;
  /** TRUE when Stripe reports this was a test-mode event. Never real revenue. */
  isTestPayment: boolean;
  reason: string;
}

export function interpretEvent(event: StripeEvent): PaymentOutcome {
  const object = event.data?.object ?? {};
  const orderRef = typeof object.client_reference_id === 'string' ? object.client_reference_id : null;
  const amountMinor = Number.isFinite(Number(object.amount_total)) ? Number(object.amount_total) : null;
  const currency = typeof object.currency === 'string' ? object.currency.toUpperCase() : null;
  // Stripe marks test events livemode:false. Absent livemode is treated as test,
  // because assuming real revenue on missing data is the dangerous direction.
  const isTestPayment = (event as unknown as { livemode?: boolean }).livemode !== true;

  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
    // "complete" describes the session, not the money. Only paid means paid.
    if (String(object.payment_status ?? '') !== 'paid') {
      return { kind: 'IGNORED', orderRef, amountMinor, currency, isTestPayment, reason: `Session completed with payment_status "${String(object.payment_status ?? 'unknown')}" — not paid, so the order is left awaiting payment.` };
    }
    return { kind: 'PAID', orderRef, amountMinor, currency, isTestPayment, reason: 'Checkout completed and payment_status is paid.' };
  }
  if (event.type === 'checkout.session.async_payment_failed' || event.type === 'checkout.session.expired') {
    return { kind: 'FAILED', orderRef, amountMinor, currency, isTestPayment, reason: `Checkout ${event.type.split('.').pop()} — the order was not paid.` };
  }
  return { kind: 'IGNORED', orderRef, amountMinor, currency, isTestPayment, reason: `Event type ${event.type} does not affect order state.` };
}
