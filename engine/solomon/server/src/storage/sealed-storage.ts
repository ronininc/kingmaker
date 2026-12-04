import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getDataRoot, getKeysDir } from '../utils/runtime-paths.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { getGovernanceStorage } from './db.js';

const SEAL_ALGORITHM = 'aes-256-gcm';
const SEAL_KEY_FILE = join(getKeysDir(), 'runtime-seal.key');
const LEGACY_SEAL_KEY_FILE = join(getDataRoot(), 'keys', 'runtime-seal.key');

interface SealedSecretRow {
  id: string;
  scope: string;
  secretType: string;
  keyId: string;
  algorithm: string;
  cipherText: string;
  iv: string;
  authTag: string;
  metadataJson: string;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}

export interface SealedSecretRecord {
  id: string;
  scope: string;
  secretType: string;
  keyId: string;
  algorithm: string;
  metadata: Record<string, unknown>;
  createdAt: string;
  updatedAt: string;
  revokedAt: string | null;
}

function nowIso(): string {
  return new Date().toISOString();
}

function localSealBootstrapAllowed(): boolean {
  const packaged = process.env.SOLOMON_PACKAGED_RUNTIME === '1';
  const mode = (process.env.SOLOMON_MODE ?? 'local').trim().toLowerCase();
  return !packaged && mode !== 'production';
}

function resolveSealKey(): Buffer {
  const fromEnv = (process.env.SOLOMON_SEALING_KEY ?? '').trim();
  if (fromEnv) {
    const normalized = fromEnv.length === 64 && /^[a-f0-9]+$/i.test(fromEnv)
      ? Buffer.from(fromEnv, 'hex')
      : Buffer.from(fromEnv, 'base64');
    if (normalized.length !== 32) {
      throw new Error('FAIL_CLOSED: SOLOMON_SEALING_KEY must resolve to exactly 32 bytes.');
    }
    return normalized;
  }

  if (existsSync(SEAL_KEY_FILE)) {
    const key = Buffer.from(readFileSync(SEAL_KEY_FILE, 'utf8').trim(), 'hex');
    if (key.length !== 32) {
      throw new Error('FAIL_CLOSED: Runtime seal key file is invalid.');
    }
    return key;
  }

  if (existsSync(LEGACY_SEAL_KEY_FILE)) {
    const key = Buffer.from(readFileSync(LEGACY_SEAL_KEY_FILE, 'utf8').trim(), 'hex');
    if (key.length !== 32) {
      throw new Error('FAIL_CLOSED: Legacy runtime seal key file is invalid.');
    }
    writeFileSync(SEAL_KEY_FILE, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
    logger.audit('sealed-storage', 'Legacy runtime seal key migrated', {
      fingerprint: createHash('sha256').update(key).digest('hex').slice(0, 16),
    });
    return key;
  }

  if (!localSealBootstrapAllowed()) {
    throw new Error('FAIL_CLOSED: Sealed storage key material is missing for this runtime.');
  }

  const key = randomBytes(32);
  writeFileSync(SEAL_KEY_FILE, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  logger.audit('sealed-storage', 'Runtime seal key created', {
    fingerprint: createHash('sha256').update(key).digest('hex').slice(0, 16),
  });
  return key;
}

// ── Sealing-key durability guard ─────────────────────────────────────────────
// A lost sealing key is the one credential-storage failure that fails SILENTLY:
// resolveSealKey() will, in a local bootstrap-allowed runtime, mint a BRAND-NEW
// random key the moment the old runtime-seal.key is gone (env unset + file
// deleted). Every previously stored login is then sealed under a key that no
// longer exists — undecryptable, orphaned, with no error at seal time. This
// guard runs BEFORE any credential is sealed (and can be called as a startup
// check): it refuses when a durable key cannot be resolved yet sealed secrets
// already exist, and when the resolved key cannot actually decrypt them.

export type SealingKeyDurabilitySeverity = 'ok' | 'warn' | 'refuse';
export type SealingKeySource = 'env' | 'runtime-file' | 'legacy-file' | 'none';

export interface SealingKeyDurabilityStatus {
  durable: boolean;
  severity: SealingKeyDurabilitySeverity;
  keySource: SealingKeySource;
  fingerprint: string | null;
  sealedSecretCount: number;
  totalSealedSecretCount: number;
  integrityValid: boolean;
  orphanedSecretIds: string[];
  reason: string | null;
}

// Resolve the durable key WITHOUT the bootstrap side effect. resolveSealKey()
// mints and PERSISTS a fresh key when none is found — exactly the silent
// behaviour this guard must observe rather than trigger. This is read-only.
function loadDurableSealKeyWithoutBootstrap(): { key: Buffer | null; source: SealingKeySource; invalidEnv: boolean } {
  const fromEnv = (process.env.SOLOMON_SEALING_KEY ?? '').trim();
  if (fromEnv) {
    const normalized = fromEnv.length === 64 && /^[a-f0-9]+$/i.test(fromEnv)
      ? Buffer.from(fromEnv, 'hex')
      : Buffer.from(fromEnv, 'base64');
    if (normalized.length === 32) return { key: normalized, source: 'env', invalidEnv: false };
    return { key: null, source: 'env', invalidEnv: true };
  }
  if (existsSync(SEAL_KEY_FILE)) {
    try {
      const key = Buffer.from(readFileSync(SEAL_KEY_FILE, 'utf8').trim(), 'hex');
      if (key.length === 32) return { key, source: 'runtime-file', invalidEnv: false };
    } catch { /* fall through to legacy / none */ }
  }
  if (existsSync(LEGACY_SEAL_KEY_FILE)) {
    try {
      const key = Buffer.from(readFileSync(LEGACY_SEAL_KEY_FILE, 'utf8').trim(), 'hex');
      if (key.length === 32) return { key, source: 'legacy-file', invalidEnv: false };
    } catch { /* fall through to none */ }
  }
  return { key: null, source: 'none', invalidEnv: false };
}

/**
 * The honest first-run notice: where the sealing key is being created and what the operator must do to
 * keep sealed logins recoverable. The ONE source of this text: `npm run setup` / the startup check
 * print it, and the first-run UI shows it (via sealKeyFirstRunNotice → /api/onboarding/status) until
 * the owner acknowledges it. `state: 'created'` is the same notice after the first seal wrote the file.
 */
export function firstRunSealKeyNotice(keyFile: string = SEAL_KEY_FILE, state: 'creating' | 'created' = 'creating'): string {
  const lead = state === 'created'
    ? `First run: Solomon created this device's sealing key at ${keyFile} (readable by this user only). `
    : `First run: no sealing key exists on this device yet, so Solomon is creating one now at ${keyFile} (readable by this user only). `;
  return lead
    + 'It persists across restarts. Back that file up (or set SOLOMON_SEALING_KEY to your own 32-byte key before the first launch): '
    + 'logins sealed under it cannot be recovered without it.';
}

export interface SealKeyFirstRunNotice {
  /** True when Solomon mints (or minted) the key file itself — the owner has to know to back it up. */
  applies: boolean;
  keySource: SealingKeySource;
  keyFile: string;
  text: string | null;
}

/**
 * Whether the first-run sealing-key notice applies on this device, and its text. Read-only (never mints
 * a key, never touches the DB). An operator-provided SOLOMON_SEALING_KEY needs no notice: they own it.
 */
export function sealKeyFirstRunNotice(): SealKeyFirstRunNotice {
  const { source } = loadDurableSealKeyWithoutBootstrap();
  if (source === 'runtime-file') return { applies: true, keySource: source, keyFile: SEAL_KEY_FILE, text: firstRunSealKeyNotice(SEAL_KEY_FILE, 'created') };
  if (source === 'legacy-file') return { applies: true, keySource: source, keyFile: LEGACY_SEAL_KEY_FILE, text: firstRunSealKeyNotice(LEGACY_SEAL_KEY_FILE, 'created') };
  if (source === 'none' && localSealBootstrapAllowed()) return { applies: true, keySource: source, keyFile: SEAL_KEY_FILE, text: firstRunSealKeyNotice(SEAL_KEY_FILE, 'creating') };
  return { applies: false, keySource: source, keyFile: SEAL_KEY_FILE, text: null };
}

function decryptWithKey(row: SealedSecretRow, key: Buffer): boolean {
  try {
    const decipher = createDecipheriv(SEAL_ALGORITHM, key, Buffer.from(row.iv, 'base64'));
    decipher.setAuthTag(Buffer.from(row.authTag, 'base64'));
    Buffer.concat([decipher.update(Buffer.from(row.cipherText, 'base64')), decipher.final()]);
    return true;
  } catch {
    return false;
  }
}

/**
 * Inspect (read-only) whether the durable sealing key can safely seal a new
 * credential without orphaning the ones already stored. Never mints a key.
 */
export function inspectSealingKeyDurability(): SealingKeyDurabilityStatus {
  const { key, source, invalidEnv } = loadDurableSealKeyWithoutBootstrap();
  const storage = getGovernanceStorage();
  const rows = storage.read('inspectSealingKeyDurability', (db) =>
    db.prepare('SELECT * FROM sealed_secrets WHERE revokedAt IS NULL').all() as unknown as SealedSecretRow[]);
  const total = storage.read('inspectSealingKeyDurabilityTotal', (db) =>
    (db.prepare('SELECT COUNT(*) AS c FROM sealed_secrets').get() as { c: number }).c);
  const nonRevoked = rows.length;
  const fingerprint = key ? createHash('sha256').update(key).digest('hex').slice(0, 16) : null;

  if (invalidEnv) {
    return {
      durable: false, severity: 'refuse', keySource: source, fingerprint: null,
      sealedSecretCount: nonRevoked, totalSealedSecretCount: total, integrityValid: false,
      orphanedSecretIds: rows.map((row) => row.id),
      reason: 'SOLOMON_SEALING_KEY is set but does not resolve to exactly 32 bytes; sealing under it would be unrecoverable.',
    };
  }

  if (!key) {
    if (nonRevoked > 0) {
      return {
        durable: false, severity: 'refuse', keySource: 'none', fingerprint: null,
        sealedSecretCount: nonRevoked, totalSealedSecretCount: total, integrityValid: false,
        orphanedSecretIds: rows.map((row) => row.id),
        reason: `No durable sealing key resolves, but ${nonRevoked} sealed secret(s) already exist — minting a fresh key would silently orphan every stored login. Restore SOLOMON_SEALING_KEY or the runtime-seal.key file.`,
      };
    }
    if (!localSealBootstrapAllowed()) {
      return {
        durable: false, severity: 'refuse', keySource: 'none', fingerprint: null,
        sealedSecretCount: 0, totalSealedSecretCount: total, integrityValid: true,
        orphanedSecretIds: [],
        reason: 'No durable sealing key resolves and this runtime will not bootstrap one (packaged/production). Provide SOLOMON_SEALING_KEY before sealing credentials.',
      };
    }
    return {
      durable: true, severity: 'warn', keySource: 'none', fingerprint: null,
      sealedSecretCount: 0, totalSealedSecretCount: total, integrityValid: true,
      orphanedSecretIds: [],
      // First run on this device: nothing is sealed yet, so nothing can be orphaned, and the very next
      // seal creates the key file (owner-only) — which IS durable across restarts. The old wording
      // ("…Set SOLOMON_SEALING_KEY (or persist runtime-seal.key) so future restarts stay durable")
      // read as a failure on every fresh install and asked for a step that was already happening.
      reason: firstRunSealKeyNotice(),
    };
  }

  const candidates: Buffer[] = [key];
  if (existsSync(LEGACY_SEAL_KEY_FILE)) {
    try {
      const legacy = Buffer.from(readFileSync(LEGACY_SEAL_KEY_FILE, 'utf8').trim(), 'hex');
      if (legacy.length === 32 && !candidates.some((candidate) => candidate.equals(legacy))) candidates.push(legacy);
    } catch { /* ignore unreadable legacy key */ }
  }

  const orphaned: string[] = [];
  for (const row of rows) {
    if (!candidates.some((candidate) => decryptWithKey(row, candidate))) orphaned.push(row.id);
  }
  if (orphaned.length > 0) {
    return {
      durable: false, severity: 'refuse', keySource: source, fingerprint,
      sealedSecretCount: nonRevoked, totalSealedSecretCount: total, integrityValid: false,
      orphanedSecretIds: orphaned,
      reason: `The resolved sealing key cannot decrypt ${orphaned.length} stored secret(s); the durable key changed or was lost. Refusing to seal so recovery can run before orphaned logins are masked by new writes.`,
    };
  }

  return {
    durable: true, severity: 'ok', keySource: source, fingerprint,
    sealedSecretCount: nonRevoked, totalSealedSecretCount: total, integrityValid: true,
    orphanedSecretIds: [], reason: null,
  };
}

/**
 * Fail-loud durability assertion. Call at startup and before every seal so a
 * lost sealing key cannot silently orphan stored logins. Throws FAIL_CLOSED
 * when a durable key is absent-with-secrets or cannot decrypt what exists;
 * reports (informational, non-fatal) when no key exists yet and there is nothing to lose — the
 * first seal then creates it.
 */
export function assertSealingKeyDurability(): SealingKeyDurabilityStatus {
  const status = inspectSealingKeyDurability();
  if (!status.durable) {
    logger.failClosed('sealed-storage', 'Sealing-key durability check refused sealing', {
      reason: status.reason,
      keySource: status.keySource,
      orphanedSecrets: status.orphanedSecretIds.length,
    });
    throw new Error(`FAIL_CLOSED: ${status.reason}`);
  }
  if (status.severity === 'warn' && status.reason) {
    // Expected on a fresh install (see firstRunSealKeyNotice): informational, not a warning.
    logger.info('sealed-storage', status.reason, { keySource: status.keySource, keyFile: SEAL_KEY_FILE });
  }
  return status;
}

function metadataFrom(row: SealedSecretRow): SealedSecretRecord {
  return {
    id: row.id,
    scope: row.scope,
    secretType: row.secretType,
    keyId: row.keyId,
    algorithm: row.algorithm,
    metadata: JSON.parse(row.metadataJson || '{}') as Record<string, unknown>,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    revokedAt: row.revokedAt,
  };
}

function encrypt(plainText: string): { cipherText: string; iv: string; authTag: string } {
  const key = resolveSealKey();
  const iv = randomBytes(12);
  const cipher = createCipheriv(SEAL_ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return {
    cipherText: encrypted.toString('base64'),
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
  };
}

function decrypt(row: SealedSecretRow): string {
  const candidateKeys: Buffer[] = [];
  // A READ must NEVER bootstrap key material. resolveSealKey() mints and PERSISTS
  // a fresh random key when runtime-seal.key is missing in a bootstrap-allowed
  // runtime — so the first connector read after a lost key would silently write a
  // replacement, orphaning every stored secret and masking the true "key lost"
  // diagnosis as a misleading "key changed" before any durability check runs.
  // Resolve read-only instead; if nothing decrypts, fail closed below.
  const durable = loadDurableSealKeyWithoutBootstrap();
  if (durable.key) candidateKeys.push(durable.key);
  if (existsSync(LEGACY_SEAL_KEY_FILE)) {
    const key = Buffer.from(readFileSync(LEGACY_SEAL_KEY_FILE, 'utf8').trim(), 'hex');
    if (key.length === 32 && !candidateKeys.some((candidate) => candidate.equals(key))) {
      candidateKeys.push(key);
    }
  }

  for (const key of candidateKeys) {
    try {
      const decipher = createDecipheriv(SEAL_ALGORITHM, key, Buffer.from(row.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(row.authTag, 'base64'));
      const clear = Buffer.concat([
        decipher.update(Buffer.from(row.cipherText, 'base64')),
        decipher.final(),
      ]);
      return clear.toString('utf8');
    } catch {
      // Try the next candidate key.
    }
  }

  throw new Error(`FAIL_CLOSED: Sealed secret ${row.id} could not be decrypted with the active or legacy key material.`);
}

export function storeSealedSecret(params: {
  scope: string;
  secretType: string;
  clearText: string;
  metadata?: Record<string, unknown>;
  keyId?: string;
  createNewVersion?: boolean;
}): SealedSecretRecord {
  const storage = getGovernanceStorage();
  const clearText = params.clearText;
  if (!clearText.trim()) {
    storage.reject('storeSealedSecret', 'Secret material cannot be empty.', { scope: params.scope, secretType: params.secretType });
  }

  // Durability gate: prove the durable sealing key resolves and can still
  // decrypt existing secrets BEFORE we seal a new one. Without this, a lost key
  // silently mints a replacement and orphans every previously stored login.
  assertSealingKeyDurability();

  return storage.transaction('storeSealedSecret', (db) => {
    const existing = params.createNewVersion === true ? undefined : db.prepare(`
      SELECT * FROM sealed_secrets
      WHERE scope = ? AND secretType = ? AND revokedAt IS NULL
      ORDER BY updatedAt DESC, id DESC
      LIMIT 1
    `).get(params.scope, params.secretType) as SealedSecretRow | undefined;

    const sealed = encrypt(clearText);
    const id = existing?.id ?? generateId('seal');
    const timestamp = nowIso();
    const metadataJson = JSON.stringify(params.metadata ?? {});
    const keyId = params.keyId ?? 'runtime-seal';

    if (existing) {
      db.prepare(`
        UPDATE sealed_secrets
        SET keyId = ?, algorithm = ?, cipherText = ?, iv = ?, authTag = ?, metadataJson = ?, updatedAt = ?, revokedAt = NULL
        WHERE id = ?
      `).run(keyId, SEAL_ALGORITHM, sealed.cipherText, sealed.iv, sealed.authTag, metadataJson, timestamp, existing.id);
    } else {
      db.prepare(`
        INSERT INTO sealed_secrets
          (id, scope, secretType, keyId, algorithm, cipherText, iv, authTag, metadataJson, createdAt, updatedAt, revokedAt)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `).run(id, params.scope, params.secretType, keyId, SEAL_ALGORITHM, sealed.cipherText, sealed.iv, sealed.authTag, metadataJson, timestamp, timestamp);
    }

    const row = db.prepare('SELECT * FROM sealed_secrets WHERE id = ?').get(id) as unknown as SealedSecretRow;
    logger.audit('sealed-storage', 'Secret sealed', {
      scope: params.scope,
      secretType: params.secretType,
      secretId: id,
      metadata: params.metadata ?? {},
    });
    return metadataFrom(row);
  });
}

export function getSealedSecretValue(secretId: string): string {
  return getGovernanceStorage().read('getSealedSecretValue', (db) => {
    const row = db.prepare(`
      SELECT * FROM sealed_secrets
      WHERE id = ? AND revokedAt IS NULL
    `).get(secretId) as SealedSecretRow | undefined;
    if (!row) {
      throw new Error(`FAIL_CLOSED: Sealed secret not found: ${secretId}`);
    }
    return decrypt(row);
  });
}

export function getSealedSecret(params: { scope: string; secretType: string }): { record: SealedSecretRecord; clearText: string } | null {
  return getGovernanceStorage().read('getSealedSecret', (db) => {
    const row = db.prepare(`
      SELECT * FROM sealed_secrets
      WHERE scope = ? AND secretType = ? AND revokedAt IS NULL
      ORDER BY updatedAt DESC, id DESC
      LIMIT 1
    `).get(params.scope, params.secretType) as SealedSecretRow | undefined;
    if (!row) return null;
    return { record: metadataFrom(row), clearText: decrypt(row) };
  });
}

export function revokeSealedSecret(secretId: string, reason: string): void {
  getGovernanceStorage().write('revokeSealedSecret', (db) => {
    const result = db.prepare(`
      UPDATE sealed_secrets
      SET revokedAt = ?, updatedAt = ?, metadataJson = ?
      WHERE id = ? AND revokedAt IS NULL
    `).run(nowIso(), nowIso(), JSON.stringify({ revokedReason: reason }), secretId);
    if (result.changes === 0) {
      throw new Error(`FAIL_CLOSED: Sealed secret not found or already revoked: ${secretId}`);
    }
    logger.audit('sealed-storage', 'Secret revoked', { secretId, reason });
  });
}

export function listSealedSecretMetadata(scope?: string): SealedSecretRecord[] {
  return getGovernanceStorage().read('listSealedSecretMetadata', (db) => {
    const rows = (scope
      ? db.prepare('SELECT * FROM sealed_secrets WHERE scope = ? ORDER BY updatedAt DESC').all(scope)
      : db.prepare('SELECT * FROM sealed_secrets ORDER BY updatedAt DESC').all()) as unknown as SealedSecretRow[];
    return rows.map(metadataFrom);
  });
}

export function verifySealedSecretIntegrity(): { valid: boolean; brokenAt: string[] } {
  return getGovernanceStorage().read('verifySealedSecretIntegrity', (db) => {
    const rows = db.prepare('SELECT * FROM sealed_secrets ORDER BY updatedAt ASC, id ASC').all() as unknown as SealedSecretRow[];
    const brokenAt: string[] = [];
    for (const row of rows) {
      try {
        if (!row.scope.trim() || !row.secretType.trim() || !row.keyId.trim()) {
          brokenAt.push(row.id);
          continue;
        }
        if (!row.revokedAt) {
          decrypt(row);
        }
      } catch {
        brokenAt.push(row.id);
      }
    }
    return { valid: brokenAt.length === 0, brokenAt };
  });
}
