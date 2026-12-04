// Fleet signatures: ed25519 with domain separation, over canonical JSON.
//
// Asymmetric on purpose (the same reasoning as update-trust.ts): an instance holds Kingmaker's PUBLIC key
// only, so a compromised instance, or the open-source code itself, gives nobody the power to forge an
// improvement. The key that signs lives with Kingmaker (here, the local stand-in's own folder), never in an
// instance's data and never in its key hierarchy.

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { canonicalJson } from './packet.js';

export const BUNDLE_SIGNATURE_DOMAIN = 'solomon.fleet-bundle.v1';
export const RECEIPT_SIGNATURE_DOMAIN = 'solomon.fleet-receipt.v1';

export interface FleetSigner { keyId: string; publicKeyPem: string; sign(domain: string, value: unknown): string }

export function keyIdOf(publicKeyPem: string): string {
  return `km_${createHash('sha256').update(publicKeyPem.trim()).digest('hex').slice(0, 16)}`;
}

const payload = (domain: string, value: unknown) => Buffer.from(`${domain}:${canonicalJson(value)}`, 'utf8');

/** Kingmaker side: load its signing key, creating it (0600) on first use. */
export function loadOrCreateFleetSigner(dir: string): FleetSigner {
  const privPath = join(dir, 'kingmaker-signing-key.pem');
  const pubPath = join(dir, 'kingmaker-signing-key.pub.pem');
  if (!existsSync(privPath)) {
    mkdirSync(dirname(privPath), { recursive: true });
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    writeFileSync(privPath, privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600 });
    chmodSync(privPath, 0o600);
    writeFileSync(pubPath, publicKey.export({ type: 'spki', format: 'pem' }));
  }
  const privateKey = createPrivateKey(readFileSync(privPath, 'utf8'));
  const publicKeyPem = createPublicKey(privateKey).export({ type: 'spki', format: 'pem' }).toString();
  return { keyId: keyIdOf(publicKeyPem), publicKeyPem, sign: (domain, value) => sign(null, payload(domain, value), privateKey).toString('base64') };
}

/** Instance side: true only for a valid ed25519 signature by exactly this public key, in this domain. */
export function verifyFleetSignature(publicKeyPem: string, domain: string, value: unknown, signatureB64: unknown): boolean {
  if (typeof signatureB64 !== 'string' || !/^[A-Za-z0-9+/]{80,100}={0,2}$/.test(signatureB64)) return false;
  try {
    const key = createPublicKey(publicKeyPem);
    if (key.asymmetricKeyType !== 'ed25519') return false;
    return verify(null, payload(domain, value), key, Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}
