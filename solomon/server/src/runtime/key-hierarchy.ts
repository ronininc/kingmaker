import {
  createPrivateKey,
  createPublicKey,
  createSecretKey,
  generateKeyPairSync,
  randomBytes,
  sign as signPayload,
  timingSafeEqual,
  verify as verifyPayload,
  createHmac,
} from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { getGovernanceStorage } from '../storage/db.js';
import { getSealedSecretValue, listSealedSecretMetadata, revokeSealedSecret, storeSealedSecret } from '../storage/sealed-storage.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { resolveRuntimeSurface } from './runtime-surface.js';

type GovernanceKeyPath =
  | 'root_authority/system'
  | 'operator_master_class/diagnostic'
  | 'merchant_license/solomon'
  | 'update_signing/runtime'
  | 'database_encryption/runtime'
  | 'file_blob_encryption/runtime'
  | 'transport_certificates/runtime'
  | 'session_signing/runtime'
  | 'audit_signing/runtime'
  | 'backup_encryption/runtime';

type GovernanceKeyAlgorithm = 'ed25519' | 'hmac-sha256';
type GovernanceKeyStatus = 'ACTIVE' | 'ROTATED' | 'REVOKED';

interface GovernanceKeyRow {
  id: string;
  keyPath: GovernanceKeyPath;
  role: string;
  algorithm: GovernanceKeyAlgorithm;
  purpose: string;
  publicKey: string | null;
  secretRef: string | null;
  status: GovernanceKeyStatus;
  createdAt: string;
  activatedAt: string;
  rotatedFrom: string | null;
  revokedAt: string | null;
  metadataJson: string;
}

export interface GovernanceKeyRecord {
  id: string;
  keyPath: GovernanceKeyPath;
  role: string;
  algorithm: GovernanceKeyAlgorithm;
  purpose: string;
  publicKey: string | null;
  status: GovernanceKeyStatus;
  createdAt: string;
  activatedAt: string;
  rotatedFrom: string | null;
  revokedAt: string | null;
  metadata: Record<string, unknown>;
}

interface GovernanceKeySpec {
  keyPath: GovernanceKeyPath;
  role: string;
  algorithm: GovernanceKeyAlgorithm;
  purpose: string;
}

interface AuthorityBootstrapEntry {
  keyPath: GovernanceKeyPath;
  role: string;
  algorithm: GovernanceKeyAlgorithm;
  purpose: string;
  publicKey: string | null;
  keyId: string;
  activatedAt: string;
  metadata?: Record<string, unknown>;
}

const BASELINE_KEYS: GovernanceKeySpec[] = [
  {
    keyPath: 'root_authority/system',
    role: 'ROOT_AUTHORITY',
    algorithm: 'ed25519',
    purpose: 'Root system authority signing root',
  },
  {
    keyPath: 'operator_master_class/diagnostic',
    role: 'MASTER_CLASS',
    algorithm: 'ed25519',
    purpose: 'Operator master-class diagnostic and support issuance',
  },
  {
    keyPath: 'merchant_license/solomon',
    role: 'MERCHANT_LICENSE',
    algorithm: 'ed25519',
    purpose: 'Merchant activation and entitlement issuance for Solomon',
  },
  {
    keyPath: 'update_signing/runtime',
    role: 'UPDATE_SIGNING',
    algorithm: 'hmac-sha256',
    purpose: 'Governed update bundle signing secret',
  },
  {
    keyPath: 'database_encryption/runtime',
    role: 'DATABASE_ENCRYPTION',
    algorithm: 'hmac-sha256',
    purpose: 'Reserved database encryption root key material',
  },
  {
    keyPath: 'file_blob_encryption/runtime',
    role: 'FILE_BLOB_ENCRYPTION',
    algorithm: 'hmac-sha256',
    purpose: 'File, blob, export, temp, and cache encryption key material',
  },
  {
    keyPath: 'transport_certificates/runtime',
    role: 'TRANSPORT_CERTIFICATES',
    algorithm: 'ed25519',
    purpose: 'Transport certificate and TLS trust issuance authority',
  },
  {
    keyPath: 'session_signing/runtime',
    role: 'SESSION_SIGNING',
    algorithm: 'hmac-sha256',
    purpose: 'Server-side session token signing and verification key',
  },
  {
    keyPath: 'audit_signing/runtime',
    role: 'AUDIT_SIGNING',
    algorithm: 'hmac-sha256',
    purpose: 'Immutable audit event signing key',
  },
  {
    keyPath: 'backup_encryption/runtime',
    role: 'BACKUP_ENCRYPTION',
    algorithm: 'hmac-sha256',
    purpose: 'Backup package encryption key material',
  },
];

function nowIso(): string {
  return new Date().toISOString();
}

function mapKey(row: GovernanceKeyRow): GovernanceKeyRecord {
  return {
    id: row.id,
    keyPath: row.keyPath,
    role: row.role,
    algorithm: row.algorithm,
    purpose: row.purpose,
    publicKey: row.publicKey,
    status: row.status,
    createdAt: row.createdAt,
    activatedAt: row.activatedAt,
    rotatedFrom: row.rotatedFrom,
    revokedAt: row.revokedAt,
    metadata: JSON.parse(row.metadataJson || '{}') as Record<string, unknown>,
  };
}

function generateMaterial(spec: GovernanceKeySpec): { publicKey: string | null; secretMaterial: string } {
  if (spec.algorithm === 'ed25519') {
    const pair = generateKeyPairSync('ed25519');
    return {
      publicKey: pair.publicKey.export({ format: 'pem', type: 'spki' }).toString(),
      secretMaterial: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }).toString(),
    };
  }

  return {
    publicKey: null,
    secretMaterial: randomBytes(32).toString('hex'),
  };
}

function readActiveKeyRow(keyPath: GovernanceKeyPath): GovernanceKeyRow | null {
  return getGovernanceStorage().read('readActiveGovernanceKey', (db) => {
    const row = db.prepare(`
      SELECT * FROM governance_keys
      WHERE keyPath = ? AND status = 'ACTIVE'
      ORDER BY activatedAt DESC, id DESC
      LIMIT 1
    `).get(keyPath) as GovernanceKeyRow | undefined;
    return row ?? null;
  });
}

function authorityBootstrapPath(): string | null {
  const value = (process.env.SOLOMON_AUTHORITY_BOOTSTRAP_PATH ?? '').trim();
  return value || null;
}

function loadAuthorityBootstrapEntries(): AuthorityBootstrapEntry[] {
  const bootstrapPath = authorityBootstrapPath();
  if (!bootstrapPath || !existsSync(bootstrapPath)) {
    return [];
  }

  const raw = JSON.parse(readFileSync(bootstrapPath, 'utf8')) as {
    keys?: AuthorityBootstrapEntry[];
  };
  return Array.isArray(raw.keys) ? raw.keys : [];
}

function createVerificationAnchor(entry: AuthorityBootstrapEntry): GovernanceKeyRecord {
  return getGovernanceStorage().transaction('createGovernanceVerificationAnchor', (db) => {
    const existing = db.prepare('SELECT * FROM governance_keys WHERE id = ? LIMIT 1').get(entry.keyId) as GovernanceKeyRow | undefined;
    if (existing) {
      return mapKey(existing);
    }

    db.prepare(`
      INSERT INTO governance_keys
        (id, keyPath, role, algorithm, purpose, publicKey, secretRef, status, createdAt, activatedAt, rotatedFrom, revokedAt, metadataJson)
      VALUES (?, ?, ?, ?, ?, ?, NULL, 'ACTIVE', ?, ?, NULL, NULL, ?)
    `).run(
      entry.keyId,
      entry.keyPath,
      entry.role,
      entry.algorithm,
      entry.purpose,
      entry.publicKey,
      entry.activatedAt,
      entry.activatedAt,
      JSON.stringify({
        ...(entry.metadata ?? {}),
        verificationOnly: true,
        bootstrapSource: 'authority_manifest',
      }),
    );

    const row = db.prepare('SELECT * FROM governance_keys WHERE id = ?').get(entry.keyId) as unknown as GovernanceKeyRow;
    logger.audit('key-hierarchy', 'Verification trust anchor loaded', {
      keyId: entry.keyId,
      keyPath: entry.keyPath,
      algorithm: entry.algorithm,
    });
    return mapKey(row);
  });
}

function bootstrapVerificationTrustAnchors(): GovernanceKeyRecord[] {
  if (resolveRuntimeSurface() !== 'merchant') {
    return [];
  }

  const created: GovernanceKeyRecord[] = [];
  for (const entry of loadAuthorityBootstrapEntries()) {
    if (readActiveKeyRow(entry.keyPath)) continue;
    if (entry.algorithm !== 'ed25519' || !entry.publicKey) continue;
    created.push(createVerificationAnchor(entry));
  }
  return created;
}

function createKey(spec: GovernanceKeySpec, rotatedFrom: string | null = null): GovernanceKeyRecord {
  const timestamp = nowIso();
  const id = generateId('gkey');
  const material = generateMaterial(spec);
  const sealed = storeSealedSecret({
    scope: `governance_key:${spec.keyPath}`,
    secretType: 'private_material',
    clearText: material.secretMaterial,
    metadata: {
      keyPath: spec.keyPath,
      algorithm: spec.algorithm,
      role: spec.role,
    },
    keyId: id,
  });

  return getGovernanceStorage().transaction('createGovernanceKey', (db) => {
    db.prepare(`
      INSERT INTO governance_keys
        (id, keyPath, role, algorithm, purpose, publicKey, secretRef, status, createdAt, activatedAt, rotatedFrom, revokedAt, metadataJson)
      VALUES (?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, NULL, ?)
    `).run(
      id,
      spec.keyPath,
      spec.role,
      spec.algorithm,
      spec.purpose,
      material.publicKey,
      sealed.id,
      timestamp,
      timestamp,
      rotatedFrom,
      JSON.stringify({ bootstrap: rotatedFrom === null }),
    );

    const row = db.prepare('SELECT * FROM governance_keys WHERE id = ?').get(id) as unknown as GovernanceKeyRow;
    logger.audit('key-hierarchy', 'Governance key created', {
      keyId: id,
      keyPath: spec.keyPath,
      algorithm: spec.algorithm,
      rotatedFrom,
    });
    return mapKey(row);
  });
}

function activeSecretMaterial(row: GovernanceKeyRow): string {
  if (!row.secretRef) {
    throw new Error(`FAIL_CLOSED: Governance key ${row.keyPath} is missing sealed secret material.`);
  }
  return getSealedSecretValue(row.secretRef);
}

function activeKeyRowOrFail(keyPath: GovernanceKeyPath): GovernanceKeyRow {
  const row = readActiveKeyRow(keyPath);
  if (!row) {
    throw new Error(`FAIL_CLOSED: Governance key path is not initialized: ${keyPath}`);
  }
  return row;
}

export function bootstrapGovernanceKeyHierarchy(): GovernanceKeyRecord[] {
  const created: GovernanceKeyRecord[] = [...bootstrapVerificationTrustAnchors()];
  for (const spec of BASELINE_KEYS) {
    if (!readActiveKeyRow(spec.keyPath)) {
      created.push(createKey(spec));
    }
  }
  return created;
}

export function listGovernanceKeys(): GovernanceKeyRecord[] {
  bootstrapGovernanceKeyHierarchy();
  return getGovernanceStorage().read('listGovernanceKeys', (db) => {
    const rows = db.prepare('SELECT * FROM governance_keys ORDER BY createdAt ASC, id ASC').all() as unknown as GovernanceKeyRow[];
    return rows.map(mapKey);
  });
}

export function getGovernanceKeyRecord(keyPath: GovernanceKeyPath): GovernanceKeyRecord {
  bootstrapGovernanceKeyHierarchy();
  return mapKey(activeKeyRowOrFail(keyPath));
}

export function rotateGovernanceKey(keyPath: GovernanceKeyPath, actor: string, rationale: string): GovernanceKeyRecord {
  bootstrapGovernanceKeyHierarchy();
  const active = activeKeyRowOrFail(keyPath);
  const spec = BASELINE_KEYS.find((entry) => entry.keyPath === keyPath);
  if (!spec) {
    throw new Error(`FAIL_CLOSED: Unknown governance key path: ${keyPath}`);
  }

  getGovernanceStorage().write('rotateGovernanceKey:markPrevious', (db) => {
    db.prepare(`
      UPDATE governance_keys
      SET status = 'ROTATED', revokedAt = ?
      WHERE id = ?
    `).run(nowIso(), active.id);
  });
  if (active.secretRef) {
    revokeSealedSecret(active.secretRef, `rotated:${actor}:${rationale}`);
  }
  const next = createKey(spec, active.id);
  logger.audit('key-hierarchy', 'Governance key rotated', {
    keyPath,
    previousKeyId: active.id,
    nextKeyId: next.id,
    actor,
    rationale,
  });
  return next;
}

export function revokeGovernanceKey(keyPath: GovernanceKeyPath, actor: string, rationale: string): void {
  bootstrapGovernanceKeyHierarchy();
  const active = activeKeyRowOrFail(keyPath);
  getGovernanceStorage().write('revokeGovernanceKey', (db) => {
    db.prepare(`
      UPDATE governance_keys
      SET status = 'REVOKED', revokedAt = ?
      WHERE id = ?
    `).run(nowIso(), active.id);
  });
  if (active.secretRef) {
    revokeSealedSecret(active.secretRef, `revoked:${actor}:${rationale}`);
  }
  logger.audit('key-hierarchy', 'Governance key revoked', {
    keyPath,
    keyId: active.id,
    actor,
    rationale,
  });
}

export function signGovernedPayload(keyPath: GovernanceKeyPath, payloadSegment: string): { keyId: string; signature: string } {
  bootstrapGovernanceKeyHierarchy();
  const row = activeKeyRowOrFail(keyPath);
  const payloadBuffer = Buffer.from(payloadSegment, 'utf8');

  if (row.algorithm === 'ed25519') {
    const privateKey = createPrivateKey(activeSecretMaterial(row));
    const signature = signPayload(null, payloadBuffer, privateKey);
    return {
      keyId: row.id,
      signature: signature.toString('base64url'),
    };
  }

  const secret = createSecretKey(Buffer.from(activeSecretMaterial(row), 'hex'));
  const signature = createHmac('sha256', secret).update(payloadBuffer).digest('base64url');
  return { keyId: row.id, signature };
}

export function verifyGovernedPayload(keyPath: GovernanceKeyPath, payloadSegment: string, signature: string, keyId?: string): boolean {
  bootstrapGovernanceKeyHierarchy();
  const rows = getGovernanceStorage().read('resolveGovernanceVerificationKeys', (db) => {
    if (keyId) {
      return db.prepare(`
        SELECT * FROM governance_keys
        WHERE id = ? AND status IN ('ACTIVE', 'ROTATED')
      `).all(keyId) as unknown as GovernanceKeyRow[];
    }
    return db.prepare(`
      SELECT * FROM governance_keys
      WHERE keyPath = ? AND status IN ('ACTIVE', 'ROTATED')
      ORDER BY activatedAt DESC, id DESC
    `).all(keyPath) as unknown as GovernanceKeyRow[];
  });

  const payloadBuffer = Buffer.from(payloadSegment, 'utf8');
  for (const row of rows) {
    if (row.keyPath !== keyPath) continue;
    if (row.algorithm === 'ed25519' && row.publicKey) {
      const publicKey = createPublicKey(row.publicKey);
      if (verifyPayload(null, payloadBuffer, publicKey, Buffer.from(signature, 'base64url'))) {
        return true;
      }
      continue;
    }

    if (row.algorithm === 'hmac-sha256' && row.secretRef) {
      const secret = createSecretKey(Buffer.from(getSealedSecretValue(row.secretRef), 'hex'));
      const expected = createHmac('sha256', secret).update(payloadBuffer).digest();
      const actual = Buffer.from(signature, 'base64url');
      if (expected.length === actual.length && timingSafeEqual(expected, actual)) {
        return true;
      }
    }
  }

  return false;
}

export function getUpdateSigningSecret(): { keyId: string; secret: string } {
  bootstrapGovernanceKeyHierarchy();
  const row = activeKeyRowOrFail('update_signing/runtime');
  if (row.algorithm !== 'hmac-sha256') {
    throw new Error('FAIL_CLOSED: Update signing key is not HMAC material.');
  }
  return {
    keyId: row.id,
    secret: activeSecretMaterial(row),
  };
}

export function getFileBlobEncryptionSecret(): { keyId: string; secret: string } {
  bootstrapGovernanceKeyHierarchy();
  const row = activeKeyRowOrFail('file_blob_encryption/runtime');
  if (row.algorithm !== 'hmac-sha256') {
    throw new Error('FAIL_CLOSED: File/blob encryption key is not HMAC material.');
  }
  return {
    keyId: row.id,
    secret: activeSecretMaterial(row),
  };
}

export function getBackupEncryptionSecret(): { keyId: string; secret: string } {
  bootstrapGovernanceKeyHierarchy();
  const row = activeKeyRowOrFail('backup_encryption/runtime');
  if (row.algorithm !== 'hmac-sha256') {
    throw new Error('FAIL_CLOSED: Backup encryption key is not HMAC material.');
  }
  return {
    keyId: row.id,
    secret: activeSecretMaterial(row),
  };
}

export function getMerchantLicenseVerificationKeys(): GovernanceKeyRecord[] {
  bootstrapGovernanceKeyHierarchy();
  return listGovernanceKeys().filter((record) => record.keyPath === 'merchant_license/solomon');
}

export function getOperatorVerificationKeys(): GovernanceKeyRecord[] {
  bootstrapGovernanceKeyHierarchy();
  return listGovernanceKeys().filter((record) => record.keyPath === 'operator_master_class/diagnostic');
}

export function governanceKeySecretInventory(): { total: number; active: number } {
  const metadata = listSealedSecretMetadata();
  const keySecrets = metadata.filter((record) => record.scope.startsWith('governance_key:'));
  return {
    total: keySecrets.length,
    active: keySecrets.filter((record) => !record.revokedAt).length,
  };
}

export function verifyGovernanceKeyHierarchyIntegrity(): { valid: boolean; brokenAt: string[] } {
  bootstrapGovernanceKeyHierarchy();
  return getGovernanceStorage().read('verifyGovernanceKeyHierarchyIntegrity', (db) => {
    const rows = db.prepare('SELECT * FROM governance_keys ORDER BY createdAt ASC, id ASC').all() as unknown as GovernanceKeyRow[];
    const brokenAt: string[] = [];
    const activeByPath = new Map<GovernanceKeyPath, GovernanceKeyRow[]>();
    const activeSecretRefs = new Set<string>();

    for (const row of rows) {
      if (!BASELINE_KEYS.some((entry) => entry.keyPath === row.keyPath)) {
        brokenAt.push(row.id);
        continue;
      }
      const metadata = JSON.parse(row.metadataJson || '{}') as Record<string, unknown>;
      const verificationOnly = metadata.verificationOnly === true;

      if (!row.secretRef && !verificationOnly) {
        brokenAt.push(row.id);
        continue;
      }

      if (row.status === 'ACTIVE') {
        const active = activeByPath.get(row.keyPath) ?? [];
        active.push(row);
        activeByPath.set(row.keyPath, active);
        if (!verificationOnly) {
          const secretRow = db.prepare('SELECT id, revokedAt FROM sealed_secrets WHERE id = ? LIMIT 1').get(row.secretRef) as
            | { id: string; revokedAt: string | null }
            | undefined;
          if (!secretRow) {
            brokenAt.push(row.id);
            continue;
          }
          if (secretRow.revokedAt) {
            brokenAt.push(row.id);
            continue;
          }
          if (row.secretRef && activeSecretRefs.has(row.secretRef)) {
            brokenAt.push(row.id);
            continue;
          }
          if (row.secretRef) {
            activeSecretRefs.add(row.secretRef);
          }

          try {
            const material = getSealedSecretValue(row.secretRef!);
            if (row.algorithm === 'ed25519') {
              createPrivateKey(material);
              if (!row.publicKey) {
                brokenAt.push(row.id);
              } else {
                createPublicKey(row.publicKey);
              }
            } else if (!/^[a-f0-9]{64}$/i.test(material)) {
              brokenAt.push(row.id);
            }
          } catch {
            brokenAt.push(row.id);
          }
          continue;
        }

        try {
          if (!row.publicKey || row.algorithm !== 'ed25519') {
            brokenAt.push(row.id);
            continue;
          }
          createPublicKey(row.publicKey);
        } catch {
          brokenAt.push(row.id);
        }
      }
    }

    for (const spec of BASELINE_KEYS) {
      const active = activeByPath.get(spec.keyPath) ?? [];
      if (active.length !== 1) {
        brokenAt.push(`missing_or_duplicate:${spec.keyPath}`);
      }
    }

    return { valid: brokenAt.length === 0, brokenAt };
  });
}
