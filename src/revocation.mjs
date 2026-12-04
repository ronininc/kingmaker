// Revocation — how a device leaves the family, and what that stops.
//
// Honest boundary, stated in the design and enforced in the code's shape:
// revocation stops the FUTURE — no new admissions, no new apply packages,
// no standing in any fail-closed check. It cannot un-seal material a device
// already holds; that limit is named, never papered over. Each revocation
// advances the family epoch, so packages minted after a revocation are
// visibly of a later epoch than anything the revoked device was issued.
//
// The revocation LIST is what other parties (the CRM dock hub, sibling
// family devices) consume. Publishing it is a signing act = owner's tap:
// without an injected signer the list halts at AWAITING-OWNER-SIGNATURE
// and verifies as nothing, same as admission.
import { appendLedger, getDevice, putDevice, saveRegistry } from './family-registry.mjs';
import { canonicalize } from './canonical.mjs';

export const REVOCATION_LIST_FORMAT = 'ronin.family-revocations/1';

// The fail-closed check every consumer path runs first.
export function assertDeviceUsable(registry, deviceId) {
  const device = getDevice(registry, deviceId);
  if (!device) return { ok: false, code: 'DEVICE-UNKNOWN' };
  if (device.state === 'revoked') return { ok: false, code: 'DEVICE-REVOKED', device };
  if (device.state !== 'active') return { ok: false, code: 'DEVICE-NOT-ACTIVE', device };
  return { ok: true, device };
}

export function revokeDevice(store, registry, deviceId, { reason = 'owner-order', now } = {}) {
  const device = getDevice(registry, deviceId);
  if (!device) return { ok: false, code: 'DEVICE-UNKNOWN' };
  if (device.state === 'revoked') return { ok: false, code: 'DEVICE-ALREADY-REVOKED' };
  device.state = 'revoked';
  device.revokedAt = now || new Date().toISOString();
  device.revocationReason = reason;
  putDevice(store, registry, device);
  appendLedger(store, registry, 'device-revoked', { deviceId, reason });
  registry.currentEpoch += 1;
  saveRegistry(store, registry);
  appendLedger(store, registry, 'epoch-advanced', { epoch: registry.currentEpoch, cause: `revoked:${deviceId}` });
  return { ok: true, device, epoch: registry.currentEpoch };
}

export function buildRevocationList(registry, { signer, now } = {}) {
  const revoked = Object.values(registry.devices)
    .filter((d) => d.state === 'revoked')
    .map((d) => ({
      deviceId: d.deviceId,
      identityFingerprint: d.identityFingerprint,
      revokedAt: d.revokedAt,
      reason: d.revocationReason,
    }));
  const list = {
    format: REVOCATION_LIST_FORMAT,
    installationId: registry.installationId,
    signerFingerprint: registry.signerFingerprint,
    epoch: registry.currentEpoch,
    issuedAt: now || new Date().toISOString(),
    revoked,
  };
  if (!signer) {
    return { ok: true, state: 'AWAITING-OWNER-SIGNATURE', halt: 'owner-tap: installation signer must sign the revocation list before it is published', list: { ...list, signature: null } };
  }
  const signature = signer.sign(canonicalize(list));
  return { ok: true, state: 'signed', list: { ...list, signature } };
}

export function verifyRevocationList(registry, signedList, { verifier } = {}) {
  if (!signedList || signedList.format !== REVOCATION_LIST_FORMAT) return false;
  if (signedList.signerFingerprint !== registry.signerFingerprint) return false;
  if (signedList.installationId !== registry.installationId) return false;
  const { signature, ...list } = signedList;
  if (!signature || !verifier) return false;
  return verifier.verify(canonicalize(list), signature) === true;
}
