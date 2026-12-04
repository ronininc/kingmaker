import {
  createHash,
  createPrivateKey,
  createPublicKey,
  sign as signBytes,
  verify as verifyBytes,
} from 'node:crypto';

function normalize(value) {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, normalize(value[key])]));
  }
  return value;
}

export function canonicalReleaseAttestation(value) {
  return JSON.stringify(normalize(value));
}

function decodeKey(value, label) {
  const encoded = String(value ?? '').trim();
  if (!encoded) throw new Error(`${label}_MISSING`);
  const pem = Buffer.from(encoded, 'base64').toString('utf8');
  if (!pem.includes('-----BEGIN')) throw new Error(`${label}_INVALID`);
  return pem;
}

function unsignedPayload(attestation) {
  const { attestationSignature: _signature, ...payload } = attestation;
  return payload;
}

function publicKeyId(publicKey) {
  const der = publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(der).digest('hex');
}

export function signReleaseAttestation(payload, privateKeyBase64) {
  const privateKey = createPrivateKey(decodeKey(privateKeyBase64, 'RELEASE_ATTESTATION_PRIVATE_KEY'));
  if (privateKey.asymmetricKeyType !== 'ed25519') throw new Error('RELEASE_ATTESTATION_KEY_MUST_BE_ED25519');
  const publicKey = createPublicKey(privateKey);
  const signedPayload = {
    ...payload,
    attestationAlgorithm: 'Ed25519',
    attestationKeyId: publicKeyId(publicKey),
  };
  const message = Buffer.from(canonicalReleaseAttestation(signedPayload), 'utf8');
  return {
    ...signedPayload,
    attestationSignature: signBytes(null, message, privateKey).toString('base64url'),
  };
}

export function verifyReleaseAttestation(attestation, publicKeyBase64, { platform, sourceCommit } = {}) {
  const blockers = [];
  let publicKey = null;
  try {
    publicKey = createPublicKey(decodeKey(publicKeyBase64, 'RELEASE_ATTESTATION_PUBLIC_KEY'));
    if (publicKey.asymmetricKeyType !== 'ed25519') blockers.push('RELEASE_ATTESTATION_KEY_MUST_BE_ED25519');
  } catch (error) {
    blockers.push(error instanceof Error ? error.message : 'RELEASE_ATTESTATION_PUBLIC_KEY_INVALID');
  }

  if (!attestation || typeof attestation !== 'object' || Array.isArray(attestation)) {
    return { verified: false, blockers: [...blockers, 'PLATFORM_ATTESTATION_MISSING'] };
  }
  if (attestation.schemaVersion !== 1 || attestation.kind !== 'SOLOMON_PLATFORM_RELEASE_ATTESTATION') blockers.push('PLATFORM_ATTESTATION_SCHEMA_INVALID');
  if (attestation.platform !== platform) blockers.push('PLATFORM_ATTESTATION_PLATFORM_MISMATCH');
  if (!/^[a-f0-9]{40}$/i.test(String(attestation.sourceCommit ?? ''))) blockers.push('PLATFORM_ATTESTATION_COMMIT_INVALID');
  if (sourceCommit && attestation.sourceCommit !== sourceCommit) blockers.push('PLATFORM_ATTESTATION_COMMIT_MISMATCH');
  if (!/^[a-f0-9]{64}$/i.test(String(attestation.artifactSha256 ?? ''))) blockers.push('PLATFORM_ARTIFACT_HASH_INVALID');
  if (!Number.isSafeInteger(attestation.artifactBytes) || attestation.artifactBytes <= 0) blockers.push('PLATFORM_ARTIFACT_SIZE_INVALID');
  if (!Number.isFinite(Date.parse(String(attestation.createdAt ?? '')))) blockers.push('PLATFORM_ATTESTATION_TIMESTAMP_INVALID');
  if (!/^[a-f0-9]{64}$/i.test(String(attestation.signerIdentityDigest ?? ''))) blockers.push('PLATFORM_SIGNER_IDENTITY_INVALID');
  if (attestation.signed !== true || attestation.signatureVerified !== true) blockers.push('PLATFORM_SIGNATURE_NOT_VERIFIED');
  if (platform === 'windows') {
    if (attestation.status !== 'WINDOWS_SIGNED_RELEASE_VERIFIED') blockers.push('WINDOWS_ATTESTATION_STATUS_INVALID');
    if (attestation.verificationMethod !== 'Get-AuthenticodeSignature') blockers.push('WINDOWS_VERIFICATION_METHOD_INVALID');
    if (attestation.timestampVerified !== true) blockers.push('WINDOWS_TIMESTAMP_NOT_VERIFIED');
    if (!/^[a-f0-9]{64}$/i.test(String(attestation.timestampIdentityDigest ?? ''))) blockers.push('WINDOWS_TIMESTAMP_IDENTITY_INVALID');
  }
  if (platform === 'mac') {
    if (attestation.status !== 'MAC_SIGNED_NOTARIZED_RELEASE_VERIFIED') blockers.push('MAC_ATTESTATION_STATUS_INVALID');
    if (attestation.verificationMethod !== 'codesign+spctl+stapler') blockers.push('MAC_VERIFICATION_METHOD_INVALID');
    if (attestation.notarized !== true || attestation.notarizationVerified !== true) blockers.push('MAC_NOTARIZATION_NOT_VERIFIED');
    if (attestation.gatekeeperVerified !== true || attestation.stapledTicketVerified !== true) blockers.push('MAC_PLATFORM_TRUST_NOT_VERIFIED');
    if (!/^[a-f0-9]{64}$/i.test(String(attestation.gatekeeperProofDigest ?? ''))) blockers.push('MAC_GATEKEEPER_PROOF_INVALID');
    if (!/^[a-f0-9]{64}$/i.test(String(attestation.notarizationProofId ?? ''))) blockers.push('MAC_NOTARIZATION_PROOF_INVALID');
  }
  if (attestation.attestationAlgorithm !== 'Ed25519') blockers.push('RELEASE_ATTESTATION_ALGORITHM_INVALID');
  if (!/^[a-f0-9]{64}$/i.test(String(attestation.attestationKeyId ?? ''))) blockers.push('RELEASE_ATTESTATION_KEY_ID_INVALID');
  if (typeof attestation.attestationSignature !== 'string' || !attestation.attestationSignature) blockers.push('RELEASE_ATTESTATION_SIGNATURE_MISSING');

  if (publicKey && blockers.length === 0) {
    if (attestation.attestationKeyId !== publicKeyId(publicKey)) blockers.push('RELEASE_ATTESTATION_KEY_ID_MISMATCH');
    try {
      const message = Buffer.from(canonicalReleaseAttestation(unsignedPayload(attestation)), 'utf8');
      const signature = Buffer.from(attestation.attestationSignature, 'base64url');
      if (!verifyBytes(null, message, publicKey, signature)) blockers.push('RELEASE_ATTESTATION_SIGNATURE_INVALID');
    } catch {
      blockers.push('RELEASE_ATTESTATION_SIGNATURE_INVALID');
    }
  }
  return { verified: blockers.length === 0, blockers };
}
