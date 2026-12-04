// Apply package — how armor actually reaches a family device.
//
// The gap this closes: a tethered device joins the family (mesh, dock,
// pairing) but nothing ever delivers Scripture Armor's protection TO it.
// The delivery shape is taken from the estate's own proven parts:
//   - the F-03 / 4.4 armor self-seal: content sealed TO a recipient
//     identity, unsealed in memory by a loader that verifies the signer
//     pin first and fails closed (PIN / SIGNATURE / RECIPIENT / MISSING);
//   - the sealed install command (ronin.install-command/1): sealed by the
//     operator's signer to a per-recipient identity, never opened in
//     transit, opened in memory at the destination;
//   - the Discord ArmorScript rule: per-recipient seals to each member's
//     OWN identity — no shared family key, ever.
//
// So: the origin builds an apply-package manifest (armor parts + the
// family protection policy) addressed to ONE device's identity. Sealing
// the manifest payload to that identity is the armor lane's act, done
// with real armor under the owner's tap at assembly — here the sealer is
// an injected interface, and without it the package halts, manifest in
// hand, at AWAITING-ARMOR-SEAL. The device-side plan mirrors the loader:
// verify signer pin → verify admission → unseal in memory → install the
// armor profile → emit a receipt the origin records as coverage.
import { createHash } from 'node:crypto';
import { canonicalize } from './canonical.mjs';
import { appendLedger, getDevice, putDevice } from './family-registry.mjs';
import { assertDeviceUsable } from './revocation.mjs';

export const PACKAGE_FORMAT = 'ronin.family-armor/1';
export const SEALED_FORMAT = 'ronin.family-armor-sealed/1';
export const RECEIPT_FORMAT = 'ronin.family-armor-receipt/1';

// The family protection policy is DATA the armor runtime consumes at the
// device: which armor profile applies, that coverage is epoch-bound (a
// package from before a revocation epoch does not re-apply), and that the
// device's covered set is the installation's standard set. Extending the
// covered set is a policy edit here, not a code change at the device.
export const DEFAULT_POLICY = Object.freeze({
  armorProfile: 'family-standard',
  epochBound: true,
  requireSignerPin: true,
  applyMode: 'sealed-package',
  coveredSet: ['kingmaker-installation', 'method-library', 'device-local-vault'],
});

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// parts: [{ name, sha256, bytes }] — the armor runtime parts + policy the
// package carries, hashed in the manifest so a swapped part is visible
// before any seal is opened. sealer (injected, optional):
//   { seal(canonicalManifest, recipientPublicIdentity) -> envelopePayload }
export function buildApplyPackage(store, registry, deviceId, { sealer, parts = [], policy = DEFAULT_POLICY, now } = {}) {
  const usable = assertDeviceUsable(registry, deviceId);
  if (!usable.ok) return usable;
  const device = usable.device;

  const manifest = {
    format: PACKAGE_FORMAT,
    installationId: registry.installationId,
    signerFingerprint: registry.signerFingerprint,
    deviceId,
    recipientFingerprint: device.identityFingerprint,
    epoch: registry.currentEpoch,
    parts,
    policy,
    createdAt: now || new Date().toISOString(),
  };
  const packageHash = sha256(canonicalize(manifest));

  device.lastPackageHash = packageHash;
  device.lastPackageEpoch = manifest.epoch;
  putDevice(store, registry, device);

  if (!sealer) {
    // HALT AT THE SEAL STEP. The manifest is complete and addressed; the
    // seal itself is real armor work under the owner's tap, not a stub
    // that pretends to be one.
    appendLedger(store, registry, 'apply-package-awaiting-seal', { deviceId, packageHash, epoch: manifest.epoch });
    return { ok: true, state: 'AWAITING-ARMOR-SEAL', halt: 'owner-tap/armor-lane: seal this manifest to the device identity with Scripture Armor at assembly', manifest, packageHash };
  }

  const payload = sealer.seal(canonicalize(manifest), device.publicIdentity);
  const envelope = {
    format: SEALED_FORMAT,
    recipientFingerprint: device.identityFingerprint,
    packageHash,
    payload,
  };
  appendLedger(store, registry, 'apply-package-sealed', { deviceId, packageHash, epoch: manifest.epoch });
  return { ok: true, state: 'SEALED', manifest, packageHash, envelope };
}

// Device-side checks before anything is opened. Fail-closed codes mirror
// the armor loader's vocabulary.
export function verifyPackageForDevice(manifest, device, { expectedSignerFingerprint } = {}) {
  if (!manifest || manifest.format !== PACKAGE_FORMAT) return { ok: false, code: 'MISSING' };
  if (expectedSignerFingerprint && manifest.signerFingerprint !== expectedSignerFingerprint) {
    return { ok: false, code: 'PIN' };
  }
  if (manifest.recipientFingerprint !== device.identityFingerprint) {
    return { ok: false, code: 'RECIPIENT-MISMATCH' };
  }
  if (manifest.deviceId !== device.deviceId) return { ok: false, code: 'RECIPIENT-MISMATCH' };
  return { ok: true };
}

// The ordered plan the device runner executes. Steps are data here; the
// runner itself (loader + armor runtime on the device) is the installer
// lane's surface at assembly.
export function planApply(manifest, device, { expectedSignerFingerprint } = {}) {
  const check = verifyPackageForDevice(manifest, device, { expectedSignerFingerprint });
  if (!check.ok) return check;
  return {
    ok: true,
    steps: [
      'verify-signer-pin',
      'verify-admission',
      'unseal-in-memory',
      'install-armor-profile',
      'emit-coverage-receipt',
    ],
  };
}

// Origin-side coverage receipt: the device reports what it applied; the
// origin records coverage only for the exact package it issued, at the
// current epoch, from an active device. Receipt authenticity rides the
// device identity (verifier injected; fixture in tests).
export function recordReceipt(store, registry, receipt, { verifier, now } = {}) {
  if (!receipt || receipt.format !== RECEIPT_FORMAT) return { ok: false, code: 'RECEIPT-FORMAT' };
  const usable = assertDeviceUsable(registry, receipt.deviceId);
  if (!usable.ok) return usable;
  const device = usable.device;
  if (receipt.packageHash !== device.lastPackageHash) return { ok: false, code: 'RECEIPT-PACKAGE-MISMATCH' };
  if (receipt.epoch !== device.lastPackageEpoch) return { ok: false, code: 'RECEIPT-EPOCH-MISMATCH' };
  if (receipt.epoch < registry.currentEpoch && device.coveredEpoch >= registry.currentEpoch) {
    return { ok: false, code: 'RECEIPT-STALE-EPOCH' };
  }
  if (verifier) {
    const { signature, ...body } = receipt;
    if (!signature || verifier.verify(canonicalize(body), signature) !== true) {
      return { ok: false, code: 'RECEIPT-SIGNATURE' };
    }
  }
  device.coveredEpoch = receipt.epoch;
  device.coverage = 'applied';
  device.coverageAt = now || new Date().toISOString();
  putDevice(store, registry, device);
  appendLedger(store, registry, 'coverage-receipt-recorded', { deviceId: device.deviceId, epoch: receipt.epoch, packageHash: receipt.packageHash });
  return { ok: true, device };
}

export function familyStatus(registry) {
  const devices = Object.values(registry.devices).map((d) => ({
    deviceId: d.deviceId,
    displayName: d.displayName,
    platform: d.platform,
    state: d.state,
    coveredEpoch: d.coveredEpoch,
    coverage: d.coverage || 'none',
    admission: d.admission ? (d.admission.signature ? 'signed' : 'AWAITING-OWNER-SIGNATURE') : 'none',
  }));
  return {
    format: 'ronin.family-status/1',
    installationId: registry.installationId,
    signerFingerprint: registry.signerFingerprint,
    currentEpoch: registry.currentEpoch,
    devices,
    gaps: devices.filter((d) => d.state === 'active' && d.coveredEpoch < registry.currentEpoch).map((d) => d.deviceId),
  };
}
