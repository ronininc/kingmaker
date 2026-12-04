// TEST FIXTURES ONLY. The signer/sealer/verifiers below stand in for two
// things this package must never do itself:
//   - the installation signer's key (key lifecycle = the owner's tap), and
//   - Scripture Armor's real seal (hybrid PQ armor, the armor lane's code).
// Every fixture output is watermarked `fixture: true` / FIXTURE alg labels,
// and fixture signatures verify ONLY against fixture public keys. Nothing
// here may sign or seal anything real; production paths receive the real
// interfaces by injection at assembly, or halt.
import { generateKeyPairSync, sign, verify, createHash } from 'node:crypto';

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export function fixtureKeypair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }),
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

export function fixtureSigner(privatePem) {
  return {
    fixture: true,
    sign(text) {
      return sign(null, Buffer.from(text, 'utf8'), privatePem).toString('base64');
    },
  };
}

export function fixtureVerifier(publicPem) {
  return {
    fixture: true,
    verify(text, signatureB64) {
      try {
        return verify(null, Buffer.from(text, 'utf8'), publicPem, Buffer.from(signatureB64, 'base64'));
      } catch {
        return false;
      }
    },
  };
}

// A sealer that performs NO cryptography worthy of the name: it wraps the
// manifest in a labelled envelope so package flow/targeting logic can be
// tested. The production sealer is Scripture Armor itself, injected at
// assembly; its absence is the AWAITING-ARMOR-SEAL halt.
export function fixtureSealer() {
  return {
    fixture: true,
    seal(canonicalManifest, recipientPublicIdentity) {
      return {
        alg: 'FIXTURE-NOT-ARMOR',
        fixture: true,
        recipientSha256: sha256(recipientPublicIdentity),
        body: Buffer.from(canonicalManifest, 'utf8').toString('base64'),
      };
    },
  };
}

// A device identity as the device itself would present it: the public
// identity string travels; the private half (fixture keypair here) never
// enters any request — tests assert that refusal explicitly.
export function fixtureDeviceIdentity(label) {
  const kp = fixtureKeypair();
  const publicIdentity = `fixture-device:${label}:${kp.publicPem}`;
  return {
    publicIdentity,
    identityFingerprint: sha256(publicIdentity),
    privatePem: kp.privatePem, // stays device-side; tests keep it out of requests
    signer: fixtureSigner(kp.privatePem),
    verifier: fixtureVerifier(kp.publicPem),
  };
}

export function enrollmentRequest(identity, overrides = {}) {
  return {
    deviceId: 'dev-test-1',
    displayName: 'Test Device',
    platform: 'macos',
    publicIdentity: identity.publicIdentity,
    identityFingerprint: identity.identityFingerprint,
    pairingRef: { dockId: 'dock-test-1', installationId: 'install-test' },
    requestedAt: '2026-10-30T00:00:00.000Z',
    ...overrides,
  };
}

export const INSTALL = { installationId: 'install-test', signerFingerprint: sha256('fixture-installation-signer-public') };
