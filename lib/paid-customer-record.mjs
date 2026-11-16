// Ronin-controlled paid-customer persistence boundary.
//
// A payment provider may process additional data under its own terms. None of that
// raw provider payload belongs in Ronin storage. Persist only this module's exact
// output: normalized email plus bounded payment/entitlement proof.
import { createHash } from 'node:crypto';

export const PAID_CUSTOMER_RECORD_SCHEMA = 'ronin.paid-customer-record/1';

const INPUT_KEYS = new Set(['email', 'proof']);
const PROOF_KEYS = new Set(['kind', 'provider', 'reference', 'status', 'sku', 'issuedAt', 'expiresAt', 'sha256']);
const KINDS = new Set(['payment', 'entitlement']);
const STATUSES = new Set(['paid', 'active', 'pending', 'refunded', 'revoked', 'expired', 'canceled']);
const PROVIDER = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const REFERENCE = /^[A-Za-z0-9][A-Za-z0-9._:/+=@-]{2,127}$/;
const SKU = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,95}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const MAX_EVIDENCE_BYTES = 1024 * 1024;

const own = (value) => value && typeof value === 'object' && !Array.isArray(value);
const exactKeys = (value, allowed, label) => {
  if (!own(value)) throw new Error(`${label} must be an object`);
  const extra = Object.keys(value).filter((key) => !allowed.has(key));
  if (extra.length) throw new Error(`${label} contains fields Ronin must not retain: ${extra.sort().join(', ')}`);
};
const iso = (value, label, { nullable = false } = {}) => {
  if (nullable && value == null) return null;
  if (typeof value !== 'string' || !value || new Date(value).toISOString() !== value) {
    throw new Error(`${label} must be an ISO-8601 timestamp`);
  }
  return value;
};

export function normalizeCustomerEmail(value) {
  const email = String(value ?? '').trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || /[\s\u0000-\u001f\u007f]/.test(email)) throw new Error('customer email is invalid');
  const at = email.indexOf('@');
  if (at < 1 || at !== email.lastIndexOf('@') || at === email.length - 1 || !email.slice(at + 1).includes('.')) {
    throw new Error('customer email is invalid');
  }
  return email;
}

/** Hash provider evidence in memory; callers persist only the digest, never the raw payload. */
export function paymentEvidenceDigest(bytes) {
  const body = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes ?? '');
  if (!body.length || body.length > MAX_EVIDENCE_BYTES) throw new Error('payment evidence must be 1 byte to 1 MiB');
  return createHash('sha256').update(body).digest('hex');
}

export function minimizePaidCustomerRecord(input) {
  exactKeys(input, INPUT_KEYS, 'paid customer input');
  const email = normalizeCustomerEmail(input.email);
  const proof = input.proof;
  exactKeys(proof, PROOF_KEYS, 'paid customer proof');

  const kind = String(proof.kind ?? '');
  const provider = String(proof.provider ?? '').toLowerCase();
  const reference = String(proof.reference ?? '');
  const status = String(proof.status ?? '').toLowerCase();
  const sku = proof.sku == null ? null : String(proof.sku);
  const sha256 = String(proof.sha256 ?? '').toLowerCase();
  if (!KINDS.has(kind)) throw new Error('proof kind must be payment or entitlement');
  if (!PROVIDER.test(provider)) throw new Error('proof provider is invalid');
  if (!REFERENCE.test(reference)) throw new Error('proof reference is invalid');
  if (!STATUSES.has(status)) throw new Error('proof status is invalid');
  if (sku != null && !SKU.test(sku)) throw new Error('proof sku is invalid');
  if (!SHA256.test(sha256)) throw new Error('proof sha256 is invalid');
  const issuedAt = iso(proof.issuedAt, 'proof issuedAt');
  const expiresAt = iso(proof.expiresAt, 'proof expiresAt', { nullable: true });
  if (expiresAt && Date.parse(expiresAt) < Date.parse(issuedAt)) throw new Error('proof expiresAt precedes issuedAt');

  return Object.freeze({
    schema: PAID_CUSTOMER_RECORD_SCHEMA,
    email,
    proof: Object.freeze({ kind, provider, reference, status, ...(sku ? { sku } : {}), issuedAt, expiresAt, sha256 }),
  });
}

/** Email is allowed in the record, but never placed in storage keys or logs. */
export function paidCustomerStorageKey(email) {
  return `customer:${createHash('sha256').update(normalizeCustomerEmail(email)).digest('hex')}`;
}

export function assertPaidCustomerRecord(value) {
  if (!own(value) || value.schema !== PAID_CUSTOMER_RECORD_SCHEMA) throw new Error('paid customer record schema is invalid');
  exactKeys(value, new Set(['schema', 'email', 'proof']), 'paid customer record');
  return minimizePaidCustomerRecord({ email: value.email, proof: value.proof });
}

/**
 * Map Scripture Armor's existing, deliberately credential-free entitlement receipt
 * to the persistence boundary. The server-side adapter must supply the authenticated
 * account email plus an opaque evidence reference and SHA-256 from its payment record;
 * the public client receipt cannot manufacture either value.
 */
export function paidCustomerRecordFromArmorEntitlement({ email, entitlement, proofReference, proofSha256 } = {}) {
  if (!own(entitlement)
    || entitlement.schema !== 'ronin.armor-entitlement/v1'
    || entitlement.product !== 'scripture-armor'
    || !Number.isSafeInteger(entitlement.verifiedAt)
    || !own(entitlement.term)
    || !Number.isSafeInteger(entitlement.term.startsAt)
    || !Number.isSafeInteger(entitlement.term.endsAt)
    || entitlement.term.startsAt > entitlement.verifiedAt
    || entitlement.term.endsAt <= entitlement.verifiedAt) {
    throw new Error('verified Scripture Armor entitlement is required');
  }
  if (!proofReference || !proofSha256) throw new Error('server-side payment proof reference and digest are required');
  return minimizePaidCustomerRecord({
    email,
    proof: {
      kind: 'entitlement',
      provider: 'ronin',
      reference: proofReference,
      status: 'active',
      sku: 'scripture-armor.monthly',
      issuedAt: new Date(entitlement.term.startsAt * 1000).toISOString(),
      expiresAt: new Date(entitlement.term.endsAt * 1000).toISOString(),
      sha256: proofSha256,
    },
  });
}
