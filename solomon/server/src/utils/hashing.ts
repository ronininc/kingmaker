import { createHash } from 'crypto';
import { canonicalJson } from './canonical-json.js';

export const GENESIS_HASH = '0000000000000000000000000000000000000000000000000000000000000000';

/**
 * Hash a canonical payload using SHA-256.
 * Throws if hashing fails — never silently returns a fake hash.
 */
export function sha256(payload: unknown): string {
  const canonical = canonicalJson(payload);
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Compute a chained hash: sha256(previousHash + canonicalPayload).
 */
export function chainedHash(previousHash: string, payload: unknown): string {
  const canonical = canonicalJson(payload);
  return createHash('sha256')
    .update(previousHash + '|' + canonical, 'utf8')
    .digest('hex');
}

/**
 * Verify that a record's hash matches recomputation.
 * Returns true if valid, false if tampered.
 */
export function verifyHash(
  previousHash: string,
  payload: unknown,
  expectedHash: string
): boolean {
  try {
    const computed = chainedHash(previousHash, payload);
    return computed === expectedHash;
  } catch {
    return false;
  }
}

