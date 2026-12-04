import type { MerchantTwinSnapshot } from '../../../contracts/types.js';
import { getGovernanceStorage } from '../storage/db.js';
import { getMerchantAssetSummary } from '../storage/merchant-assets.js';
import { getCrmCoreSnapshot } from './crm-core.js';
import { paymentShadowStatus } from './payment-shadow-runtime.js';

interface MerchantTwinRow { id: string; tenantId: string; merchantName: string; businessType: string; operationalGoal: string; decisionOwner: string; successMetric: string; createdAt: string; updatedAt: string }
export interface MerchantTwinInput { merchantName: string; businessType: string; operationalGoal: string; decisionOwner: string; successMetric: string }

function clean(value: unknown, field: string): string {
  const result = String(value ?? '').trim();
  if (!result || result.length > 240) throw new Error(`FAIL_CLOSED: Merchant Twin ${field} is required and must be 240 characters or fewer.`);
  return result;
}

export function saveMerchantTwin(tenantId: string, input: MerchantTwinInput): MerchantTwinSnapshot {
  const next = { merchantName: clean(input.merchantName, 'merchantName'), businessType: clean(input.businessType, 'businessType'), operationalGoal: clean(input.operationalGoal, 'operationalGoal'), decisionOwner: clean(input.decisionOwner, 'decisionOwner'), successMetric: clean(input.successMetric, 'successMetric') };
  const now = new Date().toISOString();
  getGovernanceStorage().transaction('saveMerchantTwin', (db) => {
    const existing = db.prepare('SELECT id, createdAt FROM merchant_twins WHERE tenantId = ?').get(tenantId) as { id: string; createdAt: string } | undefined;
    const id = existing?.id ?? `merchant_${Buffer.from(tenantId).toString('hex').slice(0, 24)}`;
    db.prepare('INSERT INTO merchant_twins (id, tenantId, merchantName, businessType, operationalGoal, decisionOwner, successMetric, createdAt, updatedAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(tenantId) DO UPDATE SET merchantName=excluded.merchantName, businessType=excluded.businessType, operationalGoal=excluded.operationalGoal, decisionOwner=excluded.decisionOwner, successMetric=excluded.successMetric, updatedAt=excluded.updatedAt').run(id, tenantId, next.merchantName, next.businessType, next.operationalGoal, next.decisionOwner, next.successMetric, existing?.createdAt ?? now, now);
  });
  return buildMerchantTwin(tenantId);
}

export function buildMerchantTwin(tenantId: string): MerchantTwinSnapshot {
  const row = getGovernanceStorage().read('getMerchantTwin', (db) => db.prepare('SELECT * FROM merchant_twins WHERE tenantId = ?').get(tenantId) as MerchantTwinRow | undefined);
  const payments = paymentShadowStatus(tenantId) as any;
  const crm = getCrmCoreSnapshot(tenantId);
  const assets = getMerchantAssetSummary(tenantId);
  const reconciliationRequired = Number(payments.reconciliationRequired ?? 0);
  const blockers: string[] = [];
  if (!row) blockers.push('MERCHANT_IDENTITY_REQUIRED');
  if (Number(payments.eventCount ?? 0) === 0) blockers.push('PAYMENT_EVIDENCE_REQUIRED');
  if (!payments.chainValid) blockers.push('PAYMENT_EVIDENCE_CHAIN_INVALID');
  if (reconciliationRequired > 0) blockers.push('PAYMENT_RECONCILIATION_REQUIRED');
  blockers.push('PRODUCTION_CONNECTOR_WRITES_NOT_AUTHORIZED', 'PRODUCTION_FINANCIAL_WRITES_NOT_AUTHORIZED');
  const status: MerchantTwinSnapshot['status'] = !row ? 'NOT_CONFIGURED' : Number(payments.eventCount ?? 0) === 0 ? 'NEEDS_EVIDENCE' : reconciliationRequired > 0 || !payments.chainValid ? 'NEEDS_RECONCILIATION' : 'SHADOW_READY';
  return {
    objectType: 'MERCHANT', status, tenantId,
    identity: row ? { merchantName: row.merchantName, businessType: row.businessType, operationalGoal: row.operationalGoal, decisionOwner: row.decisionOwner, successMetric: row.successMetric } : null,
    evidence: { paymentEvents: Number(payments.eventCount ?? 0), tokenizedPayments: Number(payments.paymentCount ?? 0), reconciliationRequired, chainValid: Boolean(payments.chainValid), crmCustomers: crm.recentCustomers.length, setupAssets: assets.totalAssets },
    authority: { financial: 'READ_ONLY_SHADOW', connectorWrites: false, autonomousExecution: false },
    evidenceSticker: { label: row?.merchantName ?? 'Merchant identity required', description: `${Number(payments.eventCount ?? 0)} signed payment event(s), ${crm.recentCustomers.length} CRM customer(s), ${reconciliationRequired} reconciliation issue(s).`, inspectPath: '/api/merchant/twin' },
    blockers, updatedAt: row?.updatedAt ?? null,
  };
}
