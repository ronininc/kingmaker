import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PAID_CUSTOMER_RECORD_SCHEMA,
  assertPaidCustomerRecord,
  minimizePaidCustomerRecord,
  paidCustomerRecordFromArmorEntitlement,
  paidCustomerStorageKey,
  paymentEvidenceDigest,
} from '../lib/paid-customer-record.mjs';
import { verifyArmorEntitlement } from '../scripture-armor/entitlement-client.mjs';

const rawEvidence = Buffer.from(JSON.stringify({
  event: 'payment.succeeded',
  email: 'OWNER@example.com',
  name: 'SENTINEL-NAME-MUST-NOT-PERSIST',
  phone: 'SENTINEL-PHONE-MUST-NOT-PERSIST',
  address: 'SENTINEL-ADDRESS-MUST-NOT-PERSIST',
}));
const proof = (overrides = {}) => ({
  kind: 'payment', provider: 'fixture-pay', reference: 'pay_123', status: 'paid', sku: 'scripture-armor.monthly',
  issuedAt: '2026-11-16T00:00:00.000Z', expiresAt: '2026-12-16T00:00:00.000Z',
  sha256: paymentEvidenceDigest(rawEvidence), ...overrides,
});

test('persists exactly normalized email and bounded proof, never raw provider identity data', () => {
  const record = minimizePaidCustomerRecord({ email: '  Owner@Example.COM ', proof: proof() });
  assert.equal(record.schema, PAID_CUSTOMER_RECORD_SCHEMA);
  assert.equal(record.email, 'owner@example.com');
  assert.deepEqual(Object.keys(record).sort(), ['email', 'proof', 'schema']);
  assert.deepEqual(Object.keys(record.proof).sort(), ['expiresAt', 'issuedAt', 'kind', 'provider', 'reference', 'sha256', 'sku', 'status']);
  const stored = JSON.stringify(record);
  for (const forbidden of ['SENTINEL-NAME', 'SENTINEL-PHONE', 'SENTINEL-ADDRESS', 'rawEvidence', 'customerId']) {
    assert.equal(stored.includes(forbidden), false);
  }
  assert.deepEqual(assertPaidCustomerRecord(JSON.parse(stored)), record);
});

test('rejects identity, profile, PR and raw-provider fields rather than silently persisting them', () => {
  for (const field of ['name', 'firstName', 'lastName', 'pr', 'phone', 'address', 'customerId', 'profile', 'metadata', 'rawProviderPayload']) {
    assert.throws(() => minimizePaidCustomerRecord({ email: 'owner@example.com', proof: proof(), [field]: `sentinel-${field}` }), /must not retain/);
    assert.throws(() => minimizePaidCustomerRecord({ email: 'owner@example.com', proof: proof({ [field]: `sentinel-${field}` }) }), /must not retain/);
  }
});

test('storage key is stable and never contains the email', () => {
  const a = paidCustomerStorageKey(' Owner@Example.com '), b = paidCustomerStorageKey('owner@example.com');
  assert.equal(a, b);
  assert.match(a, /^customer:[0-9a-f]{64}$/);
  assert.equal(a.includes('owner'), false);
  assert.equal(a.includes('@'), false);
});

test('proof is bounded, typed and time-consistent', () => {
  assert.throws(() => paymentEvidenceDigest(Buffer.alloc(0)), /1 byte/);
  assert.throws(() => paymentEvidenceDigest(Buffer.alloc(1024 * 1024 + 1)), /1 MiB/);
  assert.throws(() => minimizePaidCustomerRecord({ email: 'bad', proof: proof() }), /email/);
  assert.throws(() => minimizePaidCustomerRecord({ email: 'owner@example.com', proof: proof({ sha256: 'bad' }) }), /sha256/);
  assert.throws(() => minimizePaidCustomerRecord({ email: 'owner@example.com', proof: proof({ expiresAt: '2025-01-01T00:00:00.000Z' }) }), /precedes/);
  assert.throws(() => minimizePaidCustomerRecord({ email: 'owner@example.com', proof: proof({ status: 'unknown' }) }), /status/);
});

test('entitlement evidence uses the same minimized record boundary', () => {
  const record = minimizePaidCustomerRecord({ email: 'member@example.com', proof: proof({ kind: 'entitlement', provider: 'ronin', reference: 'ent_123', status: 'active' }) });
  assert.equal(record.proof.kind, 'entitlement');
  assert.equal(record.proof.status, 'active');
});

test('actual Armor receipt shape maps only with server-held proof evidence', async () => {
  const now = 1_800_000_000;
  const raw = Buffer.from('{"provider":"fixture","payment":"paid"}');
  const entitlement = await verifyArmorEntitlement({}, {
    now: () => now,
    requestCookie: `ronin_armor=${'a'.repeat(64)}`,
    fetchImpl: async () => Response.json({
      schema: 'ronin.armor-entitlement/v1', product: 'scripture-armor', entitled: true, verifiedAt: now,
      term: { startsAt: now - 60, endsAt: now + 3600 }, discordAccess: 'separate_verified_admission_required',
      name: 'SENTINEL-NAME', customerId: 'SENTINEL-CUSTOMER',
    }),
  });
  assert.throws(() => paidCustomerRecordFromArmorEntitlement({ email: 'member@example.com', entitlement }), /server-side payment proof/);
  const record = paidCustomerRecordFromArmorEntitlement({
    email: 'member@example.com', entitlement, proofReference: 'entitlement:fixture-123', proofSha256: paymentEvidenceDigest(raw),
  });
  assert.equal(record.email, 'member@example.com');
  assert.equal(record.proof.reference, 'entitlement:fixture-123');
  assert.equal(record.proof.sha256, paymentEvidenceDigest(raw));
  assert.equal(JSON.stringify(record).includes('SENTINEL'), false);
});
