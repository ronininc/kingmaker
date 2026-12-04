// lib/issuer.mjs — the issuer: an active CRM membership in, a signed addon.k-office entitlement out.
//
// The envelope is the Phase 4 pattern K Office's entitled path already verifies (its lib/entitlement.mjs
// is the contract; nothing on that side changes):
//   envelope { payload, sig, alg: 'ES256' } — payload is the claims JSON as a string; sig is ECDSA
//   P-256 SHA-256 (ASN.1/DER) over the payload's exact UTF-8 bytes, standard base64.
//   claims   { schema: 'ronin.entitlement/1', issuer, sku: 'addon.k-office', installId, deviceSha256,
//              grantedAt, expiresAt, order } — expiry is REQUIRED by the verifier; here it is always
//              the membership's own period end (judgeMembership), never a day longer.
//
// KEY HANDLING (the no-sight law, 2026-11-05): the issuer takes the install-cert private key ONLY as
// a file path. The key is read inside the signing call, used, and dropped; it is never printed,
// logged, copied, or returned. The issuer refuses a key that is not an ECDSA P-256 key. Before any
// envelope leaves, it must verify against the configured install-cert PUBLIC key — an envelope the
// pinned verifier would refuse is never emitted (the mint tool's discipline, kept).
import { createPrivateKey, createPublicKey, createSign, verify as cryptoVerify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { judgeMembership, orderRefFor } from './membership.mjs';

export const K_OFFICE_SKU = 'addon.k-office';
export const ENTITLEMENT_SCHEMA = 'ronin.entitlement/1';
export const ENTITLEMENT_ISSUER = 'ronin-crm-membership-bridge';

const INSTALL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;
const DEVICE_RE = /^[0-9a-f]{16,64}$/i;

/**
 * Issue an entitlement envelope for one installation from one membership.
 *   membership   — a CRM membership record (judged here; anything but active+in-period refuses)
 *   installId    — the K Office installation's id (the pair from its install-identity.json)
 *   deviceSha256 — the installation's device hash (full binding is required by this bridge)
 *   keyPath      — path to the install-cert private key (PKCS#8/SEC1 PEM, EC P-256). Read in-call only.
 *   publicKeyPem — the install-cert public key PEM the envelope must self-verify against
 *   now          — clock injection for tests
 * Returns { envelope, claims } or throws an Error whose message is the refusal (no key material, ever).
 */
export function issueForMembership({ membership, installId, deviceSha256, keyPath, publicKeyPem, now = Date.now }) {
  const judged = judgeMembership(membership, { now });
  if (!judged.ok) throw new Error(`issuance refused: ${judged.reason}`);
  if (!INSTALL_RE.test(String(installId || ''))) throw new Error('issuance refused: installId must be 3-64 letters, digits, . _ or -');
  if (!DEVICE_RE.test(String(deviceSha256 || ''))) throw new Error('issuance refused: deviceSha256 must be 16-64 hex characters (full binding is required)');

  let key;
  try { key = createPrivateKey(readFileSync(keyPath)); }
  catch { throw new Error('issuance refused: the install-cert private key could not be read at the configured path'); }
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error('issuance refused: the configured key is not an ECDSA P-256 key (ES256)');
  }

  const at = now();
  const claims = {
    schema: ENTITLEMENT_SCHEMA,
    issuer: ENTITLEMENT_ISSUER,
    sku: K_OFFICE_SKU,
    installId: String(installId),
    deviceSha256: String(deviceSha256).toLowerCase(),
    grantedAt: new Date(at).toISOString(),
    expiresAt: judged.expiresAt,
    order: orderRefFor(judged.ref),
  };
  const payload = JSON.stringify(claims);
  const sig = createSign('sha256').update(Buffer.from(payload, 'utf8')).sign({ key, dsaEncoding: 'der' }).toString('base64');
  const envelope = { payload, sig, alg: 'ES256' };

  // Self-verify against the pinned public key before anything leaves: what K Office would refuse,
  // this issuer never emits.
  if (!verifyEnvelope(envelope, publicKeyPem)) {
    throw new Error('issuance refused: the minted envelope does not verify against the configured install-cert public key — the signing key is not the pinned cert. Nothing emitted.');
  }
  return { envelope, claims };
}

/** ES256 verification, byte-for-byte the pinned verifier's check (payload string, DER sig, base64). */
export function verifyEnvelope(envelope, publicKeyPem) {
  try {
    if (!envelope || envelope.alg !== 'ES256' || typeof envelope.payload !== 'string' || typeof envelope.sig !== 'string') return false;
    return cryptoVerify('sha256', Buffer.from(envelope.payload, 'utf8'), { key: createPublicKey(publicKeyPem), dsaEncoding: 'der' }, Buffer.from(envelope.sig.trim(), 'base64'));
  } catch { return false; }
}
