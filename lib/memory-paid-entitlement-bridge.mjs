// Non-production reference bridge for the literal email + payment-proof-only policy.
// Pending challenges live only in this object. A Worker restart/eviction loses them
// and the customer retries. Nothing here writes storage, logs, sessions or devices.
import { createHash, randomBytes as systemRandomBytes, timingSafeEqual } from 'node:crypto';
import { minimizePaidCustomerRecord, normalizeCustomerEmail } from './paid-customer-record.mjs';

const digest = (value) => createHash('sha256').update(String(value)).digest();
const same = (a, b) => { const x = digest(a), y = digest(b); return timingSafeEqual(x, y); };

export function createMemoryPaidEntitlementBridge({
  lookupPayment,
  deliverCode,
  issueEntitlement,
  now = Date.now,
  randomBytes = systemRandomBytes,
  challengeTtlMs = 5 * 60_000,
  maxPending = 1000,
} = {}) {
  if (![lookupPayment, deliverCode, issueEntitlement].every((fn) => typeof fn === 'function')) throw new Error('bridge dependencies are required');
  const pending = new Map();
  const prune = (at) => { for (const [id, item] of pending) if (item.expiresAt <= at) pending.delete(id); };

  return Object.freeze({
    async request(emailInput) {
      const email = normalizeCustomerEmail(emailInput), at = now();
      prune(at);
      if (pending.size >= maxPending) throw new Error('paid authorization temporarily unavailable');
      const record = minimizePaidCustomerRecord(await lookupPayment(email));
      if (record.email !== email || !['paid', 'active'].includes(record.proof.status)) throw new Error('current payment proof required');
      const challengeId = randomBytes(24).toString('hex');
      const code = String(randomBytes(4).readUInt32BE(0) % 100_000_000).padStart(8, '0');
      pending.set(challengeId, { email, codeDigest: digest(code), proof: record.proof, expiresAt: at + challengeTtlMs });
      try { await deliverCode(email, code); }
      catch { pending.delete(challengeId); throw new Error('code delivery failed'); }
      return Object.freeze({ challengeId, expiresAt: at + challengeTtlMs });
    },

    async redeem({ challengeId, email: emailInput, code } = {}) {
      const at = now(); prune(at);
      const item = pending.get(String(challengeId ?? ''));
      pending.delete(String(challengeId ?? '')); // one attempt, success or failure
      const email = normalizeCustomerEmail(emailInput);
      if (!item || item.expiresAt <= at || item.email !== email || !same(item.codeDigest, digest(code ?? ''))) throw new Error('challenge invalid or expired');
      const current = minimizePaidCustomerRecord(await lookupPayment(email));
      if (current.email !== email || !['paid', 'active'].includes(current.proof.status)
        || current.proof.reference !== item.proof.reference || current.proof.sha256 !== item.proof.sha256) {
        throw new Error('payment proof changed or inactive');
      }
      return issueEntitlement(Object.freeze({ email, proof: current.proof, expiresAt: Math.min(item.expiresAt, Date.parse(current.proof.expiresAt ?? new Date(item.expiresAt).toISOString())) }));
    },

    // Test/operations visibility contains counts only; never identifiers.
    status() { prune(now()); return Object.freeze({ pending: pending.size }); },
  });
}
