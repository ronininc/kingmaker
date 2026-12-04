// Signed manifests (Ed25519) and envelope encryption (AES-256-GCM, per-object DEK wrapped by the KEK).
//
// Invariants:
//   * A manifest is accepted only if its Ed25519 signature verifies under a signer the local node
//     already trusts. A public key carried by the manifest itself is never consulted.
//   * The plaintext sha256 is always recorded in the signed manifest; the object hash is the sha256 of
//     the bytes actually stored/replicated (ciphertext when encrypted).
//   * Ciphertext is never trusted without its GCM auth tag: decrypt() calls final() before returning
//     anything, and the result is re-hashed against the signed plaintextHash.
//   * Tenant id and plaintext hash are bound in as GCM AAD, so a ciphertext copied into another tenant
//     (or paired with another manifest) fails authentication.

import { createCipheriv, createDecipheriv, randomBytes, sign, verify } from 'node:crypto';
import { canonicalJson, fail, sha256Hex } from './core.js';
import type { ArtifactKeyProvider } from './keys.js';

export const MANIFEST_SCHEMA = 'solomon.artifact-manifest/v1';

export type ArtifactKind = 'model-weights' | 'generated-artifact' | 'other';

export interface EnvelopeEncryption {
  algorithm: 'AES-256-GCM';
  iv: string;
  authTag: string;
  dek: { algorithm: 'AES-256-GCM-KEYWRAP'; kekId: string; iv: string; authTag: string; wrapped: string };
}

export interface ArtifactManifest {
  schema: typeof MANIFEST_SCHEMA;
  tenantId: string;
  objectHash: string;
  sizeBytes: number;
  plaintextHash: string;
  plaintextSizeBytes: number;
  kind: ArtifactKind;
  name: string;
  mediaType: string;
  sensitive: boolean;
  encryption: EnvelopeEncryption | null;
  createdAt: string;
  signerKeyId: string;
}

export interface SignedManifest {
  manifest: ArtifactManifest;
  signature: string;
}

export function signManifest(manifest: Omit<ArtifactManifest, 'signerKeyId'>, keys: ArtifactKeyProvider): SignedManifest {
  const signer = keys.signingKey();
  const full: ArtifactManifest = { ...manifest, signerKeyId: signer.keyId };
  const signature = sign(null, Buffer.from(canonicalJson(full), 'utf8'), signer.privateKeyPem).toString('base64');
  return { manifest: full, signature };
}

/** Throws unless the manifest is well-formed and signed by a trusted signer. */
export function verifyManifest(signed: unknown, keys: ArtifactKeyProvider): SignedManifest {
  if (!signed || typeof signed !== 'object') fail('MANIFEST_INVALID', 'manifest envelope missing');
  const { manifest, signature } = signed as Partial<SignedManifest>;
  if (!manifest || typeof manifest !== 'object' || manifest.schema !== MANIFEST_SCHEMA) fail('MANIFEST_INVALID', 'unknown manifest schema');
  if (typeof signature !== 'string' || signature.length === 0) fail('MANIFEST_UNSIGNED', 'manifest carries no signature');
  const publicKeyPem = keys.trustedSigners().get(String(manifest.signerKeyId));
  if (!publicKeyPem) fail('MANIFEST_UNTRUSTED_SIGNER', `signer ${String(manifest.signerKeyId)} is not trusted by this node`);
  let ok = false;
  try {
    ok = verify(null, Buffer.from(canonicalJson(manifest), 'utf8'), publicKeyPem, Buffer.from(signature, 'base64'));
  } catch {
    ok = false;
  }
  if (!ok) fail('MANIFEST_SIGNATURE_INVALID', 'Ed25519 signature does not verify');
  if (manifest.sensitive && !manifest.encryption) fail('MANIFEST_INVALID', 'sensitive artifact manifest without envelope encryption');
  return { manifest: manifest as ArtifactManifest, signature };
}

function dataAad(tenantId: string, plaintextHash: string): Buffer {
  return Buffer.from(canonicalJson({ schema: MANIFEST_SCHEMA, tenantId, plaintextHash, part: 'data' }), 'utf8');
}
function wrapAad(tenantId: string, plaintextHash: string): Buffer {
  return Buffer.from(canonicalJson({ schema: MANIFEST_SCHEMA, tenantId, plaintextHash, part: 'dek' }), 'utf8');
}

export interface EncryptedPayload {
  ciphertext: Buffer;
  encryption: EnvelopeEncryption;
}

export function envelopeEncrypt(plaintext: Buffer, tenantId: string, plaintextHash: string, keys: ArtifactKeyProvider): EncryptedPayload {
  const dek = randomBytes(32);
  const iv = randomBytes(12);
  const cipher = dataCipher(tenantId, plaintextHash, dek, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const encryption: EnvelopeEncryption = {
    algorithm: 'AES-256-GCM',
    iv: iv.toString('base64'),
    authTag: cipher.getAuthTag().toString('base64'),
    dek: wrapDek(dek, tenantId, plaintextHash, keys),
  };
  dek.fill(0);
  return { ciphertext, encryption };
}

export function unwrapDek(manifest: ArtifactManifest, keys: ArtifactKeyProvider): Buffer {
  const enc = manifest.encryption;
  if (!enc) fail('NOT_ENCRYPTED', 'manifest has no envelope');
  const kek = keys.kekById(enc.dek.kekId);
  if (!kek) fail('KEK_UNAVAILABLE', `KEK ${enc.dek.kekId} is not held in this node's sealed storage`);
  try {
    const unwrap = createDecipheriv('aes-256-gcm', kek, Buffer.from(enc.dek.iv, 'base64'));
    unwrap.setAAD(wrapAad(manifest.tenantId, manifest.plaintextHash));
    unwrap.setAuthTag(Buffer.from(enc.dek.authTag, 'base64'));
    const dek = Buffer.concat([unwrap.update(Buffer.from(enc.dek.wrapped, 'base64')), unwrap.final()]);
    if (dek.length !== 32) fail('DEK_INVALID', 'unwrapped DEK has wrong length');
    return dek;
  } catch (error) {
    if ((error as { code?: string }).code === 'DEK_INVALID') throw error;
    return fail('DEK_UNWRAP_FAILED', 'wrapped DEK failed GCM authentication');
  }
}

export function dataDecipher(manifest: ArtifactManifest, dek: Buffer) {
  const enc = manifest.encryption!;
  const decipher = createDecipheriv('aes-256-gcm', dek, Buffer.from(enc.iv, 'base64'));
  decipher.setAAD(dataAad(manifest.tenantId, manifest.plaintextHash));
  decipher.setAuthTag(Buffer.from(enc.authTag, 'base64'));
  return decipher;
}

export function dataCipher(manifestTenant: string, plaintextHash: string, dek: Buffer, iv: Buffer) {
  const cipher = createCipheriv('aes-256-gcm', dek, iv);
  cipher.setAAD(dataAad(manifestTenant, plaintextHash));
  return cipher;
}

export function wrapDek(dek: Buffer, tenantId: string, plaintextHash: string, keys: ArtifactKeyProvider): EnvelopeEncryption['dek'] {
  const kek = keys.kek();
  const wrapIv = randomBytes(12);
  const wrapper = createCipheriv('aes-256-gcm', kek.key, wrapIv);
  wrapper.setAAD(wrapAad(tenantId, plaintextHash));
  const wrapped = Buffer.concat([wrapper.update(dek), wrapper.final()]);
  return { algorithm: 'AES-256-GCM-KEYWRAP', kekId: kek.kekId, iv: wrapIv.toString('base64'), authTag: wrapper.getAuthTag().toString('base64'), wrapped: wrapped.toString('base64') };
}

/** Authenticated decrypt + plaintext hash check. Never returns bytes whose tag or hash failed. */
export function envelopeDecrypt(ciphertext: Buffer, manifest: ArtifactManifest, keys: ArtifactKeyProvider): Buffer {
  const dek = unwrapDek(manifest, keys);
  let plaintext: Buffer;
  try {
    const decipher = dataDecipher(manifest, dek);
    plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch {
    return fail('CIPHERTEXT_AUTH_FAILED', 'ciphertext failed GCM authentication');
  } finally {
    dek.fill(0);
  }
  if (sha256Hex(plaintext) !== manifest.plaintextHash) fail('PLAINTEXT_HASH_MISMATCH', 'decrypted bytes do not match signed plaintext hash');
  return plaintext;
}
