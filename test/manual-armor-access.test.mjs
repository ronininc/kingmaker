import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ARMOR_MONTHLY_PRICE_CENTS,
  ARMOR_TRIAL_DAYS,
  createManualArmorMonthlyRecord,
  createManualArmorTrialRecord,
} from '../lib/manual-armor-access.mjs';

test('trial stores only normalized email and 30-day entitlement proof', () => {
  const record = createManualArmorTrialRecord({
    email: ' Member@Example.test ', approvedAt: '2026-11-16T00:00:00.000Z', trialReference: 'trial:manual-001',
    approvalEvidence: JSON.stringify({ approved: true, name: 'MUST-NOT-PERSIST', notes: 'MUST-NOT-PERSIST' }),
  });
  assert.equal(ARMOR_TRIAL_DAYS, 30);
  assert.equal(record.email, 'member@example.test');
  assert.equal(record.proof.sku, 'scripture-armor.trial-30d');
  assert.equal(record.proof.expiresAt, '2026-12-16T00:00:00.000Z');
  assert.equal(JSON.stringify(record).includes('MUST-NOT-PERSIST'), false);
});

test('manual USD 99 monthly confirmation stores bounded proof, not wallet routing', () => {
  const record = createManualArmorMonthlyRecord({
    email: 'member@example.test', confirmedAt: '2026-12-16T00:00:00.000Z', periodEndsAt: '2027-01-16T00:00:00.000Z',
    paymentReference: 'manual-payment:001', paymentEvidence: 'operator-confirmed-receipt-bytes',
  });
  assert.equal(ARMOR_MONTHLY_PRICE_CENTS, 9900);
  assert.equal(record.proof.status, 'paid');
  assert.equal(record.proof.sku, 'scripture-armor.monthly');
  assert.deepEqual(Object.keys(record.proof).sort(), ['expiresAt', 'issuedAt', 'kind', 'provider', 'reference', 'sha256', 'sku', 'status']);
  for (const forbidden of ['cashapp', 'xmoney', 'paypal', 'routing', 'account']) assert.equal(JSON.stringify(record).toLowerCase().includes(forbidden), false);
});

test('wrong price, currency, missing evidence and overlong periods fail closed', () => {
  const base = {
    email: 'member@example.test', confirmedAt: '2026-12-16T00:00:00.000Z', periodEndsAt: '2027-01-16T00:00:00.000Z',
    paymentReference: 'manual-payment:001', paymentEvidence: 'receipt',
  };
  assert.throws(() => createManualArmorMonthlyRecord({ ...base, amountCents: 9800 }), /USD 99/);
  assert.throws(() => createManualArmorMonthlyRecord({ ...base, currency: 'EUR' }), /USD 99/);
  assert.throws(() => createManualArmorMonthlyRecord({ ...base, paymentEvidence: '' }), /1 byte/);
  assert.throws(() => createManualArmorMonthlyRecord({ ...base, periodEndsAt: '2027-02-16T00:00:00.000Z' }), /32 days/);
});
