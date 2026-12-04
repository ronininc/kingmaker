import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { existsSync, readFileSync, unlinkSync } from 'fs';
import { join } from 'path';
import { logger } from '../utils/logging.js';
import { getKeysDir } from '../utils/runtime-paths.js';
import { bootstrapGovernanceKeyHierarchy, getUpdateSigningSecret } from './key-hierarchy.js';

const ALGORITHM = 'sha256';
const LEGACY_KEY_FILE = join(getKeysDir(), 'update-signing.key');

let _signingKey: string | null = null;
let _signingKeyId: string | null = null;

export function initSigningKey(): string {
  if (_signingKey) return _signingKey;

  bootstrapGovernanceKeyHierarchy();
  const signing = getUpdateSigningSecret();
  _signingKey = signing.secret;
  _signingKeyId = signing.keyId;

  if (existsSync(LEGACY_KEY_FILE)) {
    try {
      const legacy = readFileSync(LEGACY_KEY_FILE, 'utf8').trim();
      if (legacy && legacy !== _signingKey) {
        logger.warn('update-signer', 'Legacy update signing key differs from governed key. Governed key now controls signatures.', {
          legacyKeyFile: LEGACY_KEY_FILE,
          activeKeyId: _signingKeyId,
        });
      }
      unlinkSync(LEGACY_KEY_FILE);
    } catch {
      logger.warn('update-signer', 'Legacy update signing key file could not be removed cleanly');
    }
  }

  logger.info('update-signer', 'Governed update signing key loaded', { keyId: _signingKeyId });
  return _signingKey;
}

function getKey(): string {
  if (!_signingKey) {
    throw new Error('FAIL_CLOSED: Signing key not initialized. Call initSigningKey() first.');
  }
  return _signingKey;
}

export function canonicalJson(obj: object): string {
  return JSON.stringify(obj, Object.keys(obj).sort());
}

export function signBundle(content: object): string {
  return createHmac(ALGORITHM, getKey()).update(canonicalJson(content)).digest('hex');
}

export function verifySignature(content: object, signature: string): boolean {
  try {
    const expected = createHmac(ALGORITHM, getKey()).update(canonicalJson(content)).digest('hex');
    const left = Buffer.from(expected, 'hex');
    const right = Buffer.from(signature, 'hex');
    return left.length === right.length && timingSafeEqual(left, right);
  } catch {
    return false;
  }
}

export function computeBundleHash(contentWithoutHashFields: object): string {
  return createHash(ALGORITHM).update(canonicalJson(contentWithoutHashFields)).digest('hex');
}

export function resetSigningKey(): void {
  _signingKey = null;
  _signingKeyId = null;
}

