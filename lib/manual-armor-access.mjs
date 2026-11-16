// Current Scripture Armor commercial policy without a payment processor:
// 30-day email-bound trial, then manually confirmed USD 99 monthly access.
// Only the minimized record is returned; raw evidence is hashed in memory.
import { minimizePaidCustomerRecord, paymentEvidenceDigest } from './paid-customer-record.mjs';

export const ARMOR_TRIAL_DAYS = 30;
export const ARMOR_MONTHLY_PRICE_CENTS = 9900;
export const ARMOR_MONTHLY_CURRENCY = 'USD';
const DAY_MS = 86_400_000;

const isoAt = (value, label) => {
  const at = value instanceof Date ? value : new Date(value);
  if (!Number.isFinite(at.getTime())) throw new Error(`${label} is invalid`);
  return at.toISOString();
};
const ref = (value, label) => {
  const out = String(value ?? '').trim();
  if (!out) throw new Error(`${label} is required`);
  return out;
};

export function createManualArmorTrialRecord({ email, approvedAt, trialReference, approvalEvidence } = {}) {
  const issuedAt = isoAt(approvedAt, 'trial approvedAt');
  const expiresAt = new Date(Date.parse(issuedAt) + ARMOR_TRIAL_DAYS * DAY_MS).toISOString();
  return minimizePaidCustomerRecord({
    email,
    proof: {
      kind: 'entitlement', provider: 'ronin-manual', reference: ref(trialReference, 'trial reference'), status: 'active',
      sku: 'scripture-armor.trial-30d', issuedAt, expiresAt, sha256: paymentEvidenceDigest(approvalEvidence),
    },
  });
}

export function createManualArmorMonthlyRecord({
  email, confirmedAt, periodEndsAt, paymentReference, paymentEvidence,
  amountCents = ARMOR_MONTHLY_PRICE_CENTS, currency = ARMOR_MONTHLY_CURRENCY,
} = {}) {
  if (amountCents !== ARMOR_MONTHLY_PRICE_CENTS || currency !== ARMOR_MONTHLY_CURRENCY) {
    throw new Error('manual payment must be confirmed as USD 99 monthly');
  }
  const issuedAt = isoAt(confirmedAt, 'payment confirmedAt'), expiresAt = isoAt(periodEndsAt, 'payment periodEndsAt');
  const duration = Date.parse(expiresAt) - Date.parse(issuedAt);
  if (duration <= 0 || duration > 32 * DAY_MS) throw new Error('manual payment period must be positive and no longer than 32 days');
  return minimizePaidCustomerRecord({
    email,
    proof: {
      kind: 'payment', provider: 'ronin-manual', reference: ref(paymentReference, 'payment reference'), status: 'paid',
      sku: 'scripture-armor.monthly', issuedAt, expiresAt, sha256: paymentEvidenceDigest(paymentEvidence),
    },
  });
}
