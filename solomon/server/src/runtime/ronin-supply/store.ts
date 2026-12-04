// RONIN SUPPLY — durable records.
//
// Sourced products, demos, Robbie's demo approval, and the store's accounting
// journal live in one isolated, tenant-scoped node store (storage/db.ts
// putNodeRecord/getNodeRecords), so they survive a restart without touching the
// governance monolith's schema.

import { getNodeRecords, putNodeRecord } from '../../storage/db.js';
import type { DemoApproval, SourcedProduct, SourcingDemo } from './sourcing.js';

export const RONIN_SUPPLY_NODE = 'ronin-supply';

const PRODUCT = 'sourced_product';
const DEMO = 'sourcing_demo';
const APPROVAL = 'demo_approval';

export function saveSourcedProduct(product: SourcedProduct): SourcedProduct {
  putNodeRecord(RONIN_SUPPLY_NODE, { tenantId: product.tenantId, kind: PRODUCT, key: product.id, value: product });
  return product;
}

export function getSourcedProduct(tenantId: string, productId: string): SourcedProduct | null {
  return getNodeRecords<SourcedProduct>(RONIN_SUPPLY_NODE, { tenantId, kind: PRODUCT, key: productId })[0] ?? null;
}

export function listSourcedProducts(tenantId: string): SourcedProduct[] {
  return getNodeRecords<SourcedProduct>(RONIN_SUPPLY_NODE, { tenantId, kind: PRODUCT })
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}

export function saveSourcingDemo(demo: SourcingDemo): SourcingDemo {
  putNodeRecord(RONIN_SUPPLY_NODE, { tenantId: demo.tenantId, kind: DEMO, key: demo.demoId, value: demo });
  return demo;
}

export function getSourcingDemo(tenantId: string, demoId: string): SourcingDemo | null {
  return getNodeRecords<SourcingDemo>(RONIN_SUPPLY_NODE, { tenantId, kind: DEMO, key: demoId })[0] ?? null;
}

/** One approval per tenant: once Robbie has seen the demo, the store may go live. */
export function saveDemoApproval(approval: DemoApproval): DemoApproval {
  putNodeRecord(RONIN_SUPPLY_NODE, { tenantId: approval.tenantId, kind: APPROVAL, key: 'store', value: approval });
  return approval;
}

export function getDemoApproval(tenantId: string): DemoApproval | null {
  return getNodeRecords<DemoApproval>(RONIN_SUPPLY_NODE, { tenantId, kind: APPROVAL, key: 'store' })[0] ?? null;
}
