// Enrollment + admission — how a device joins the family.
//
// Flow (mirrors the estate's existing substrate, does not replace it):
//   1. The device mints its OWN armor identity on-device (the 4.4 self-seal
//      custody pattern: identity is born on the device, private half never
//      leaves it). What travels is an enrollment REQUEST carrying only the
//      public identity + its fingerprint.
//   2. The request must name a pairing reference from the CRM dock
//      substrate (dock_registry enrollment, migration 0335 family): no
//      enrollment row, no admission — the DOCK_NOT_ENROLLED rule, applied
//      origin-side. The CRM creates that row (admin act); this module only
//      consumes its reference.
//   3. Admission = the installation's ONE signer signing the admission
//      record. Signing is a key-lifecycle act = the owner's tap. With no
//      signer injected, admission halts in the AWAITING-OWNER-SIGNATURE
//      marker state — the exact pattern of the owner-admin mint
//      (tools/grant-owner-admin.ts): the marker verifies as nothing
//      anywhere. Tests inject a fixture signer, loudly watermarked.
import { createHash } from 'node:crypto';
import { canonicalize } from './canonical.mjs';
import { assertSigner, appendLedger, getDevice, isFingerprint, putDevice } from './family-registry.mjs';

export const ADMISSION_FORMAT = 'ronin.family-admission/1';

const REQUEST_FIELDS = new Set([
  'deviceId', 'displayName', 'platform', 'publicIdentity',
  'identityFingerprint', 'pairingRef', 'requestedAt',
]);
// Anything shaped like private key material is refused by name, wherever it
// appears in the request — mirror of W1's payload-field refusal discipline.
const PRIVATE_SHAPED = /private|secret|seed|mnemonic|keymaterial|raw[-_]?key|passphrase/i;

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function validateEnrollmentRequest(req) {
  const reasons = [];
  if (!req || typeof req !== 'object' || Array.isArray(req)) {
    return { ok: false, reasons: ['request-not-an-object'] };
  }
  for (const key of Object.keys(req)) {
    if (PRIVATE_SHAPED.test(key)) reasons.push(`private-shaped-field-refused:${key}`);
    else if (!REQUEST_FIELDS.has(key)) reasons.push(`unknown-field:${key}`);
  }
  if (typeof req.deviceId !== 'string' || !req.deviceId) reasons.push('deviceId-required');
  if (typeof req.displayName !== 'string' || !req.displayName) reasons.push('displayName-required');
  if (typeof req.platform !== 'string' || !req.platform) reasons.push('platform-required');
  if (typeof req.publicIdentity !== 'string' || !req.publicIdentity) reasons.push('publicIdentity-required');
  if (!isFingerprint(req.identityFingerprint)) reasons.push('identityFingerprint-invalid');
  // The fingerprint must be the fingerprint OF the public identity — a
  // request may not claim one identity and enroll another.
  if (req.publicIdentity && isFingerprint(req.identityFingerprint)
      && sha256(req.publicIdentity) !== req.identityFingerprint) {
    reasons.push('identityFingerprint-mismatch');
  }
  if (!req.pairingRef || typeof req.pairingRef !== 'object') {
    reasons.push('pairingRef-required');
  } else {
    if (!req.pairingRef.dockId) reasons.push('pairingRef.dockId-required');
    if (!req.pairingRef.installationId) reasons.push('pairingRef.installationId-required');
  }
  return reasons.length ? { ok: false, reasons } : { ok: true };
}

export function buildAdmission(registry, req, now = new Date().toISOString()) {
  return {
    format: ADMISSION_FORMAT,
    installationId: registry.installationId,
    signerFingerprint: registry.signerFingerprint,
    deviceId: req.deviceId,
    identityFingerprint: req.identityFingerprint,
    epoch: registry.currentEpoch,
    admittedAt: now,
  };
}

// signer (optional, injected): { sign(canonicalText) -> signatureString }
// verifier (for verifyAdmission): { verify(canonicalText, signature) -> bool }
export function admitDevice(store, registry, req, { signer, now } = {}) {
  const signerRefusal = assertSigner(registry, req?.signerFingerprint);
  if (signerRefusal) return signerRefusal;

  const validation = validateEnrollmentRequest(req);
  if (!validation.ok) return { ok: false, code: 'ENROLLMENT-REFUSED', reasons: validation.reasons };

  if (req.pairingRef.installationId !== registry.installationId) {
    return { ok: false, code: 'PAIRING-INSTALLATION-MISMATCH' };
  }
  if (getDevice(registry, req.deviceId)) {
    return { ok: false, code: 'DEVICE-ALREADY-ENROLLED' };
  }

  const admission = buildAdmission(registry, req, now);
  const device = {
    deviceId: req.deviceId,
    displayName: req.displayName,
    platform: req.platform,
    publicIdentity: req.publicIdentity,
    identityFingerprint: req.identityFingerprint,
    pairingRef: { dockId: req.pairingRef.dockId, installationId: req.pairingRef.installationId },
    state: 'pending',
    enrolledAt: now || new Date().toISOString(),
    admission: null,
    coveredEpoch: 0,
    lastPackageHash: null,
    lastPackageEpoch: 0,
  };

  if (!signer) {
    // HALT AT THE KEY STEP. The admission exists as an unsigned marker; it
    // activates nothing and verifies as nothing. Named as the owner's tap,
    // never silently skipped.
    device.admission = { ...admission, signature: null, state: 'AWAITING-OWNER-SIGNATURE' };
    putDevice(store, registry, device);
    appendLedger(store, registry, 'admission-awaiting-owner-signature', { deviceId: req.deviceId });
    return { ok: true, state: 'AWAITING-OWNER-SIGNATURE', halt: 'owner-tap: installation signer must sign the admission', device };
  }

  const signature = signer.sign(canonicalize(admission));
  device.admission = { ...admission, signature };
  device.state = 'active';
  putDevice(store, registry, device);
  appendLedger(store, registry, 'device-admitted', { deviceId: req.deviceId, epoch: admission.epoch });
  return { ok: true, state: 'active', device };
}

export function verifyAdmission(registry, deviceId, { verifier } = {}) {
  const device = getDevice(registry, deviceId);
  if (!device || !device.admission) return false;
  const { signature, state, ...admission } = device.admission;
  if (!signature || state === 'AWAITING-OWNER-SIGNATURE') return false; // marker verifies as nothing
  if (admission.signerFingerprint !== registry.signerFingerprint) return false;
  if (!verifier) return false;
  return verifier.verify(canonicalize(admission), signature) === true;
}
