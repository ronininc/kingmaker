import test from 'node:test';
import assert from 'node:assert/strict';
import { createMemoryPaidEntitlementBridge } from '../lib/memory-paid-entitlement-bridge.mjs';
import { paymentEvidenceDigest } from '../lib/paid-customer-record.mjs';

const EMAIL = 'member@example.test';
const proof = (patch = {}) => ({
  email: EMAIL,
  proof: {
    kind: 'payment', provider: 'fixture-pay', reference: 'payment:123', status: 'paid', sku: 'scripture-armor.monthly',
    issuedAt: '2026-11-16T00:00:00.000Z', expiresAt: '2026-12-16T00:00:00.000Z',
    sha256: paymentEvidenceDigest('signed-provider-evidence'), ...patch,
  },
});

function fixture() {
  let clock = Date.parse('2026-11-16T00:01:00.000Z'), current = proof(), delivered;
  const issued = [];
  const make = () => createMemoryPaidEntitlementBridge({
    now: () => clock,
    randomBytes: (n) => Buffer.alloc(n, n === 4 ? 7 : 3),
    lookupPayment: async () => current,
    deliverCode: async (email, code) => { delivered = { email, code }; },
    issueEntitlement: async (claim) => { issued.push(claim); return { token: 'fixture-token', expiresAt: claim.expiresAt }; },
  });
  return { make, issued, delivered: () => delivered, advance: (ms) => { clock += ms; }, setProof: (value) => { current = value; } };
}

test('redeems once with current proof and exposes no durable identity state', async () => {
  const f = fixture(), bridge = f.make(), challenge = await bridge.request(` ${EMAIL.toUpperCase()} `), sent = f.delivered();
  assert.equal(sent.email, EMAIL);
  assert.match(sent.code, /^\d{8}$/);
  assert.deepEqual(bridge.status(), { pending: 1 });
  const result = await bridge.redeem({ ...challenge, email: EMAIL, code: sent.code });
  assert.equal(result.token, 'fixture-token');
  assert.deepEqual(bridge.status(), { pending: 0 });
  await assert.rejects(() => bridge.redeem({ ...challenge, email: EMAIL, code: sent.code }), /invalid or expired/);
  assert.deepEqual(Object.keys(f.issued[0]).sort(), ['email', 'expiresAt', 'proof']);
});

test('restart, expiry, wrong code, reversal and changed evidence all fail closed', async () => {
  let f = fixture(), a = f.make(), c = await a.request(EMAIL), sent = f.delivered();
  await assert.rejects(() => f.make().redeem({ ...c, email: EMAIL, code: sent.code }), /invalid or expired/);

  f = fixture(); a = f.make(); c = await a.request(EMAIL); sent = f.delivered();
  await assert.rejects(() => a.redeem({ ...c, email: EMAIL, code: '00000000' }), /invalid or expired/);

  f = fixture(); a = f.make(); c = await a.request(EMAIL); sent = f.delivered(); f.advance(6 * 60_000);
  await assert.rejects(() => a.redeem({ ...c, email: EMAIL, code: sent.code }), /invalid or expired/);

  for (const changed of [proof({ status: 'refunded' }), proof({ reference: 'payment:other' }), proof({ sha256: 'f'.repeat(64) })]) {
    f = fixture(); a = f.make(); c = await a.request(EMAIL); sent = f.delivered(); f.setProof(changed);
    await assert.rejects(() => a.redeem({ ...c, email: EMAIL, code: sent.code }), /changed or inactive/);
  }
});

test('surplus provider identity fields are rejected before challenge retention', async () => {
  const f = fixture(); f.setProof({ ...proof(), name: 'Not Retained', customerId: 'cus_123' });
  const bridge = f.make();
  await assert.rejects(() => bridge.request(EMAIL), /must not retain/);
  assert.deepEqual(bridge.status(), { pending: 0 });
});
