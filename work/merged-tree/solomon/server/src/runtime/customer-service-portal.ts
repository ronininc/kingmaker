// CUSTOMER SERVICE PORTAL — one configured destination for everything a
// customer or an order needs a human to see.
//
// Founder directive (2026-07-25): ronininc2026@gmail.com is the default customer
// service portal. That address is what the storefront publishes, what the public
// assistant hands out, and where fulfilment work is addressed.
//
// IMPORTANT HONESTY BOUNDARY: configuring the portal does NOT mean I can
// send mail. Outbound email needs a working transport (Gmail auth or SMTP) AND
// SPF/DKIM/DMARC on the sending domain, neither of which exists yet. So every
// item is queued locally with a delivery state that says exactly what happened.
// A queued notice is never reported as a sent one — an operator who believes a
// customer was emailed when they were not is worse off than one who knows.

export type DeliveryState =
  | 'QUEUED_LOCAL'      // recorded here; no transport configured to send it
  | 'SENT'              // genuinely handed to a transport that accepted it
  | 'SEND_FAILED';      // a transport existed and refused it

export type NoticeKind = 'ORDER_PAID' | 'FULFILMENT_NEEDED' | 'CUSTOMER_MESSAGE' | 'SUPPLIER_DRAFT';

export interface PortalConfig {
  /** The published support address. */
  address: string;
  /** True only when a transport is actually wired and usable. */
  canSend: boolean;
  /** Why sending is unavailable, when it is. */
  blockedReason?: string;
}

export interface PortalNotice {
  id: string;
  kind: NoticeKind;
  subject: string;
  body: string;
  /** Where this WOULD be sent / was sent. */
  to: string;
  deliveryState: DeliveryState;
  /** Truthful note about delivery — never implies a send that did not happen. */
  deliveryNote: string;
  createdAt: string;
  /** Related order, when the notice is about one. */
  orderId?: string;
}

export const DEFAULT_SUPPORT_ADDRESS = 'ronininc2026@gmail.com';

/**
 * Resolve the portal. The address is configurable but defaults to the founder's
 * stated customer-service inbox. `canSend` is derived from whether a transport is
 * genuinely configured — it is never assumed true.
 */
export function resolvePortal(env: NodeJS.ProcessEnv = process.env): PortalConfig {
  const address = String(env.SOLOMON_SUPPORT_EMAIL ?? DEFAULT_SUPPORT_ADDRESS).trim() || DEFAULT_SUPPORT_ADDRESS;
  const smtpHost = String(env.SOLOMON_SMTP_HOST ?? '').trim();
  const smtpUser = String(env.SOLOMON_SMTP_USER ?? '').trim();
  const smtpPass = String(env.SOLOMON_SMTP_PASSWORD ?? '').trim();
  if (smtpHost && smtpUser && smtpPass) {
    return { address, canSend: true };
  }
  const missing = [!smtpHost && 'SOLOMON_SMTP_HOST', !smtpUser && 'SOLOMON_SMTP_USER', !smtpPass && 'SOLOMON_SMTP_PASSWORD'].filter(Boolean);
  return {
    address,
    canSend: false,
    blockedReason: `No mail transport is configured (${missing.join(', ')}), so notices are queued locally instead of emailed. Sending customer mail from a domain also requires SPF, DKIM and DMARC records or it will be rejected or spam-filed.`,
  };
}

// The local queue. This is the phone-free fallback: with no transport, the
// operator still sees every notice on the box they control.
const notices: PortalNotice[] = [];

export function resetPortalQueue(): void { notices.length = 0; }

export function queueNotice(input: {
  id: string;
  kind: NoticeKind;
  subject: string;
  body: string;
  createdAt: string;
  orderId?: string;
  env?: NodeJS.ProcessEnv;
}): PortalNotice {
  const portal = resolvePortal(input.env);
  const notice: PortalNotice = {
    id: input.id,
    kind: input.kind,
    subject: input.subject,
    body: input.body,
    to: portal.address,
    // No transport => QUEUED_LOCAL. Never SENT.
    deliveryState: 'QUEUED_LOCAL',
    deliveryNote: portal.canSend
      ? 'A mail transport is configured; this notice is ready to send but has not been dispatched by this build.'
      : String(portal.blockedReason),
    createdAt: input.createdAt,
    orderId: input.orderId,
  };
  notices.push(notice);
  return notice;
}

export function listNotices(): PortalNotice[] {
  return [...notices].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/** Compose the fulfilment notice for a paid order. */
export function fulfilmentNotice(order: {
  id: string; productName: string; amountMinor: number; currency: string; quantity: number; isTestPayment: boolean;
}, createdAt: string, env?: NodeJS.ProcessEnv): PortalNotice {
  const amount = `${order.currency === 'USD' ? '$' : ''}${(order.amountMinor / 100).toFixed(2)}`;
  // A test payment is labelled in the SUBJECT, so it can never be mistaken for a
  // real order at a glance in a busy inbox.
  const prefix = order.isTestPayment ? '[TEST PAYMENT — NOT REVENUE] ' : '';
  return queueNotice({
    id: `notice_${order.id}`,
    kind: 'FULFILMENT_NEEDED',
    subject: `${prefix}Fulfil order ${order.id}: ${order.productName}`,
    body: [
      `${order.quantity} x ${order.productName}`,
      `Customer paid ${amount}.`,
      order.isTestPayment
        ? 'This was a TEST payment. No money moved and nothing should be shipped.'
        : 'Place the supplier order using the customer payment, then mark this order fulfilled.',
    ].join('\n'),
    createdAt,
    orderId: order.id,
    env,
  });
}
