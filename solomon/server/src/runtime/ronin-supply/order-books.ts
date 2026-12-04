// RONIN SUPPLY — the storefront order lifecycle meets the books.
//
// A verified, REAL payment for a sourced product posts the sale: revenue, plus
// COGS at FIFO cost (own stock) or the supplier's landed cost (supplier-direct).
// Test payments and products without a sourcing record are never posted; the
// reason is returned so the caller can log it. Posting is idempotent per order.

import { findStorefrontOrderByReference } from '../storefront-order-store.js';
import { postToStoreLedger } from './inventory-accounting.js';
import { landedCostMinor } from './sourcing.js';
import { getSourcedProduct } from './store.js';

export function bookPaidOrder(orderId: string): { posted: boolean; reason: string; entryId?: string } {
  const found = findStorefrontOrderByReference({ orderId });
  if (!found) return { posted: false, reason: 'order not found' };
  const { order, tenantId } = found;
  if (order.status !== 'PAID') return { posted: false, reason: `order is ${order.status}, not PAID` };
  if (order.isTestPayment) return { posted: false, reason: 'test payment: not revenue, not posted' };
  const product = getSourcedProduct(tenantId, order.productId);
  if (!product) return { posted: false, reason: `no Ronin Supply sourcing record for ${order.productId}; sale not posted to the store books` };
  const entry = postToStoreLedger(tenantId, (ledger) => ledger.postSale({
    orderId: order.id,
    productId: product.id,
    quantity: order.quantity,
    // After a verified payment this is the provider-confirmed order total.
    revenueMinor: order.amountMinor,
    fulfillment: product.fulfillment,
    supplierCostMinor: landedCostMinor(product) * order.quantity,
    isTestPayment: false,
    date: order.paidAt,
  }));
  return { posted: true, reason: `${entry.kind} posted`, entryId: entry.entryId };
}
