import { randomBytes } from 'node:crypto';
import { readManagedSecret, storeManagedSecret } from '../runtime/control-plane/secrets-layer.js';

const RECEIPT_SCOPE = 'ingestion-quarantine/system';
const RECEIPT_SECRET_TYPE = 'promotion_receipt_hmac_v1';

export interface QuarantineReceiptAuthority {
  keyId: string;
  signingKey: string;
  persistence: 'GOVERNED_SEALED_STORAGE';
}

/**
 * Returns a domain-separated receipt authority for upload quarantine. The key
 * is generated once, sealed in governed storage, and never returned through an
 * HTTP response. It is deliberately not shared with session, connector,
 * update, or file-encryption keys.
 */
export function getQuarantineReceiptAuthority(): QuarantineReceiptAuthority {
  try {
    const managed = readManagedSecret({
      scope:RECEIPT_SCOPE,
      secretType:RECEIPT_SECRET_TYPE,
      actorId:'upload-quarantine-receipt-verifier',
    });
    return {
      keyId:managed.record.id,
      signingKey:managed.clearText,
      persistence:'GOVERNED_SEALED_STORAGE',
    };
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes(' is missing.')) throw error;
  }

  const material = randomBytes(48).toString('base64url');
  const stored = storeManagedSecret({
    scope:RECEIPT_SCOPE,
    secretType:RECEIPT_SECRET_TYPE,
    clearText:material,
    actorId:'upload-quarantine-bootstrap',
    metadata:{ purpose:'upload-quarantine-promotion-receipts', algorithm:'HMAC-SHA256', version:1 },
  });
  return {
    keyId:stored.record.id,
    signingKey:material,
    persistence:'GOVERNED_SEALED_STORAGE',
  };
}
