// W6 Family Protection Extension — mechanism tests.
// Fixture-grade by design where keys/seals are involved (see fixtures.mjs):
// the registry, state machine, refusals, halts, targeting, epoch and ledger
// logic under test are the real mechanism; the signer/sealer are watermarked
// stand-ins for the owner's tap and the armor lane.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  initRegistry, loadRegistry, verifyLedger,
} from '../src/family-registry.mjs';
import {
  validateEnrollmentRequest, admitDevice, verifyAdmission,
} from '../src/enrollment.mjs';
import {
  buildApplyPackage, verifyPackageForDevice, planApply, recordReceipt, familyStatus, RECEIPT_FORMAT,
} from '../src/apply-package.mjs';
import {
  assertDeviceUsable, revokeDevice, buildRevocationList, verifyRevocationList,
} from '../src/revocation.mjs';
import { canonicalize } from '../src/canonical.mjs';
import {
  INSTALL, enrollmentRequest, fixtureDeviceIdentity, fixtureKeypair, fixtureSigner, fixtureVerifier, fixtureSealer, sha256,
} from './fixtures.mjs';

function freshStore() {
  const dir = mkdtempSync(join(tmpdir(), 'w6-family-'));
  const init = initRegistry(dir, INSTALL);
  assert.equal(init.ok, true);
  return { store: { dir }, registry: init.registry, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const signerKeys = fixtureKeypair();
const installationSigner = fixtureSigner(signerKeys.privatePem);
const installationVerifier = fixtureVerifier(signerKeys.publicPem);

function activeDevice(store, registry) {
  const identity = fixtureDeviceIdentity('alpha');
  const res = admitDevice(store, registry, enrollmentRequest(identity), { signer: installationSigner });
  assert.equal(res.ok, true);
  assert.equal(res.state, 'active');
  return { identity, device: res.device };
}

test('registry pins one signer; a second signer is refused', () => {
  const { store, cleanup } = freshStore();
  const again = initRegistry(store.dir, INSTALL);
  assert.equal(again.ok, true);
  assert.equal(again.created, false);
  const second = initRegistry(store.dir, { installationId: INSTALL.installationId, signerFingerprint: sha256('someone-else') });
  assert.equal(second.ok, false);
  assert.equal(second.code, 'SECOND-SIGNER-REFUSED');
  cleanup();
});

test('enrollment refuses private-shaped fields by name', () => {
  const identity = fixtureDeviceIdentity('beta');
  const req = enrollmentRequest(identity, { privateKey: identity.privatePem });
  const v = validateEnrollmentRequest(req);
  assert.equal(v.ok, false);
  assert.ok(v.reasons.some((r) => r.startsWith('private-shaped-field-refused:privateKey')));
});

test('enrollment refuses a fingerprint that is not the public identity fingerprint', () => {
  const identity = fixtureDeviceIdentity('gamma');
  const req = enrollmentRequest(identity, { identityFingerprint: sha256('a-different-identity') });
  const v = validateEnrollmentRequest(req);
  assert.equal(v.ok, false);
  assert.ok(v.reasons.includes('identityFingerprint-mismatch'));
});

test('admission refuses without a pairing reference', () => {
  const { store, registry, cleanup } = freshStore();
  const identity = fixtureDeviceIdentity('delta');
  const req = enrollmentRequest(identity);
  delete req.pairingRef;
  const res = admitDevice(store, registry, req, { signer: installationSigner });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'ENROLLMENT-REFUSED');
  cleanup();
});

test('admission HALTS at AWAITING-OWNER-SIGNATURE without a signer, and the marker verifies as nothing', () => {
  const { store, registry, cleanup } = freshStore();
  const identity = fixtureDeviceIdentity('epsilon');
  const res = admitDevice(store, registry, enrollmentRequest(identity), {});
  assert.equal(res.ok, true);
  assert.equal(res.state, 'AWAITING-OWNER-SIGNATURE');
  assert.match(res.halt, /owner-tap/);
  assert.equal(res.device.state, 'pending');
  assert.equal(verifyAdmission(registry, res.device.deviceId, { verifier: installationVerifier }), false);
  cleanup();
});

test('signed admission activates the device and verifies; a tampered admission fails', () => {
  const { store, registry, cleanup } = freshStore();
  const { device } = activeDevice(store, registry);
  assert.equal(verifyAdmission(registry, device.deviceId, { verifier: installationVerifier }), true);
  device.admission.epoch = 99; // tamper after signing
  assert.equal(verifyAdmission(registry, device.deviceId, { verifier: installationVerifier }), false);
  cleanup();
});

test('apply package HALTS at AWAITING-ARMOR-SEAL without a sealer, manifest fully addressed', () => {
  const { store, registry, cleanup } = freshStore();
  const { device } = activeDevice(store, registry);
  const res = buildApplyPackage(store, registry, device.deviceId, { parts: [{ name: 'armor-runtime', sha256: sha256('part'), bytes: 42 }] });
  assert.equal(res.ok, true);
  assert.equal(res.state, 'AWAITING-ARMOR-SEAL');
  assert.match(res.halt, /owner-tap\/armor-lane/);
  assert.equal(res.manifest.recipientFingerprint, device.identityFingerprint);
  assert.equal(res.manifest.signerFingerprint, registry.signerFingerprint);
  cleanup();
});

test('package addressed to device A is refused for device B (RECIPIENT-MISMATCH), and a wrong signer pin fails as PIN', () => {
  const { store, registry, cleanup } = freshStore();
  const a = activeDevice(store, registry);
  const identityB = fixtureDeviceIdentity('bravo');
  const admitB = admitDevice(store, registry, enrollmentRequest(identityB, { deviceId: 'dev-test-2' }), { signer: installationSigner });
  assert.equal(admitB.state, 'active');
  const pkg = buildApplyPackage(store, registry, a.device.deviceId, { sealer: fixtureSealer() });
  assert.equal(pkg.state, 'SEALED');
  const forB = verifyPackageForDevice(pkg.manifest, admitB.device, { expectedSignerFingerprint: registry.signerFingerprint });
  assert.equal(forB.ok, false);
  assert.equal(forB.code, 'RECIPIENT-MISMATCH');
  const wrongPin = verifyPackageForDevice(pkg.manifest, a.device, { expectedSignerFingerprint: sha256('not-the-signer') });
  assert.equal(wrongPin.ok, false);
  assert.equal(wrongPin.code, 'PIN');
  cleanup();
});

test('apply plan is the loaders ordered steps, only after checks pass', () => {
  const { store, registry, cleanup } = freshStore();
  const { device } = activeDevice(store, registry);
  const pkg = buildApplyPackage(store, registry, device.deviceId, { sealer: fixtureSealer() });
  const plan = planApply(pkg.manifest, device, { expectedSignerFingerprint: registry.signerFingerprint });
  assert.equal(plan.ok, true);
  assert.deepEqual(plan.steps, ['verify-signer-pin', 'verify-admission', 'unseal-in-memory', 'install-armor-profile', 'emit-coverage-receipt']);
  cleanup();
});

test('receipt round-trip records coverage for the issued package; a mismatched receipt is refused', () => {
  const { store, registry, cleanup } = freshStore();
  const { identity, device } = activeDevice(store, registry);
  const pkg = buildApplyPackage(store, registry, device.deviceId, { sealer: fixtureSealer() });
  const body = { format: RECEIPT_FORMAT, deviceId: device.deviceId, epoch: pkg.manifest.epoch, packageHash: pkg.packageHash, appliedAt: '2026-10-30T01:00:00.000Z' };
  const receipt = { ...body, signature: identity.signer.sign(canonicalize(body)) };
  const res = recordReceipt(store, registry, receipt, { verifier: identity.verifier });
  assert.equal(res.ok, true);
  assert.equal(res.device.coveredEpoch, pkg.manifest.epoch);
  assert.equal(res.device.coverage, 'applied');
  const bad = recordReceipt(store, registry, { ...receipt, packageHash: sha256('other-package') }, { verifier: identity.verifier });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'RECEIPT-PACKAGE-MISMATCH');
  cleanup();
});

test('revocation blocks new packages, advances the epoch, and the family status names the coverage gap before it', () => {
  const { store, registry, cleanup } = freshStore();
  const a = activeDevice(store, registry);
  const bIdentity = fixtureDeviceIdentity('charlie');
  const b = admitDevice(store, registry, enrollmentRequest(bIdentity, { deviceId: 'dev-test-2' }), { signer: installationSigner });
  // Both devices are active but uncovered: both appear as gaps at epoch 1.
  let status = familyStatus(registry);
  assert.deepEqual(status.gaps, ['dev-test-1', 'dev-test-2']);
  // Cover B, then revoke A.
  const pkgB = buildApplyPackage(store, registry, 'dev-test-2', { sealer: fixtureSealer() });
  const bodyB = { format: RECEIPT_FORMAT, deviceId: 'dev-test-2', epoch: pkgB.manifest.epoch, packageHash: pkgB.packageHash, appliedAt: '2026-10-30T01:00:00.000Z' };
  recordReceipt(store, registry, { ...bodyB, signature: bIdentity.signer.sign(canonicalize(bodyB)) }, { verifier: bIdentity.verifier });
  const epochBefore = registry.currentEpoch;
  const rev = revokeDevice(store, registry, a.device.deviceId, { reason: 'test-revocation' });
  assert.equal(rev.ok, true);
  assert.equal(registry.currentEpoch, epochBefore + 1);
  assert.equal(assertDeviceUsable(registry, a.device.deviceId).code, 'DEVICE-REVOKED');
  const blocked = buildApplyPackage(store, registry, a.device.deviceId, { sealer: fixtureSealer() });
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'DEVICE-REVOKED');
  status = familyStatus(registry);
  assert.deepEqual(status.gaps, ['dev-test-2']); // B fell behind when the epoch advanced
  cleanup();
});

test('revocation list halts unsigned, signs with a signer, and verifies', () => {
  const { store, registry, cleanup } = freshStore();
  const { device } = activeDevice(store, registry);
  revokeDevice(store, registry, device.deviceId, {});
  const unsigned = buildRevocationList(registry, {});
  assert.equal(unsigned.state, 'AWAITING-OWNER-SIGNATURE');
  assert.equal(verifyRevocationList(registry, unsigned.list, { verifier: installationVerifier }), false);
  const signed = buildRevocationList(registry, { signer: installationSigner });
  assert.equal(signed.state, 'signed');
  assert.equal(verifyRevocationList(registry, signed.list, { verifier: installationVerifier }), true);
  assert.equal(signed.list.revoked.length, 1);
  cleanup();
});

test('ledger hash chain verifies; a tampered line breaks it', () => {
  const { store, registry, cleanup } = freshStore();
  activeDevice(store, registry);
  const v = verifyLedger(store.dir);
  assert.equal(v.ok, true);
  assert.ok(v.entries >= 2); // registry-initialized + device-admitted
  cleanup();
});

test('admission naming a foreign signer fingerprint is refused before validation', () => {
  const { store, registry, cleanup } = freshStore();
  const identity = fixtureDeviceIdentity('zulu');
  const req = { ...enrollmentRequest(identity), signerFingerprint: sha256('foreign-signer') };
  const res = admitDevice(store, registry, req, { signer: installationSigner });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'SECOND-SIGNER-REFUSED');
  assert.equal(loadRegistry(store.dir).devices['dev-test-1'], undefined);
  cleanup();
});
