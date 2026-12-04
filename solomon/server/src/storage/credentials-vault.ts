import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getVaultDir, getKeysDir } from '../utils/runtime-paths.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { openIsolatedGovernanceStorage, type IsolatedGovernanceStorage } from './db.js';

// ── THE OPERATOR'S CREDENTIAL VAULT ─────────────────────────────────────────────
// A DEDICATED, physically-isolated SQLite database holding the operator's service
// logins/passwords/API keys — separated from the governance/app DB and from Solomon's
// own governance-key sealed-storage. Its own AES-256-GCM key (defense in depth:
// compromising governance keys does NOT expose the operator's logins).
//
// HARD BOUNDARY: the plaintext secret is returned by EXACTLY ONE function,
// `getCredentialForInjection`, which exists so the RUNTIME login-injection lane can
// type it into a provider login at the moment of an operator-approved action. It is
// NEVER surfaced to the model/agent, NEVER logged, NEVER egressed. Everything else
// (listing, inventory) returns METADATA only, with the username MASKED. Fail-closed
// throughout. Governance (one-approval-gate + determinism proof, then per-action vocal
// confirmation) is enforced by the injection lane that WRAPS this store.

const VAULT_ALGORITHM = 'aes-256-gcm';
const VAULT_KEY_FILE = join(getKeysDir(), 'credentials-vault.key'); // dedicated, separate from runtime-seal.key

interface VaultCredentialRow {
  id: string;
  service: string;
  account: string;
  displayName: string;
  usernameMasked: string;
  usernameCipher: string; usernameIv: string; usernameTag: string;
  secretCipher: string; secretIv: string; secretTag: string;
  secretKind: string;
  loginUrl: string;
  metadataJson: string;
  keyId: string;
  createdAt: string; updatedAt: string;
  revokedAt: string | null;
  revokedReason: string | null;
  lastAccessAt: string | null;
}

/** Metadata view — NEVER carries the secret; username is masked. Safe to show anywhere. */
export interface VaultCredentialMetadata {
  id: string;
  service: string;
  account: string;
  displayName: string;
  usernameMasked: string;
  secretKind: string;
  loginUrl: string;
  metadata: Record<string, unknown>;
  createdAt: string; updatedAt: string;
  revokedAt: string | null;
  lastAccessAt: string | null;
}

/** The ONLY shape that carries plaintext — returned solely to the runtime injection lane. */
export interface VaultCredentialInjection {
  id: string;
  service: string;
  account: string;
  username: string;
  secret: string;
  secretKind: string;
  loginUrl: string;
}

function nowIso(): string { return new Date().toISOString(); }
function normService(s: string): string { return String(s ?? '').trim().toLowerCase(); }
function normAccount(s?: string): string { return String(s ?? 'default').trim() || 'default'; }

function localBootstrapAllowed(): boolean {
  const packaged = process.env.SOLOMON_PACKAGED_RUNTIME === '1';
  const mode = (process.env.SOLOMON_MODE ?? 'local').trim().toLowerCase();
  return !packaged && mode !== 'production';
}

function resolveVaultKey(): Buffer {
  const fromEnv = (process.env.SOLOMON_VAULT_KEY ?? '').trim();
  if (fromEnv) {
    const normalized = fromEnv.length === 64 && /^[a-f0-9]+$/i.test(fromEnv) ? Buffer.from(fromEnv, 'hex') : Buffer.from(fromEnv, 'base64');
    if (normalized.length !== 32) throw new Error('FAIL_CLOSED: SOLOMON_VAULT_KEY must resolve to exactly 32 bytes.');
    return normalized;
  }
  if (existsSync(VAULT_KEY_FILE)) {
    const key = Buffer.from(readFileSync(VAULT_KEY_FILE, 'utf8').trim(), 'hex');
    if (key.length !== 32) throw new Error('FAIL_CLOSED: Credential vault key file is invalid.');
    return key;
  }
  if (!localBootstrapAllowed()) throw new Error('FAIL_CLOSED: Credential vault key material is missing for this runtime.');
  const key = randomBytes(32);
  writeFileSync(VAULT_KEY_FILE, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
  logger.audit('credentials-vault', 'Vault key created', { fingerprint: createHash('sha256').update(key).digest('hex').slice(0, 16) });
  return key;
}

function seal(plain: string): { cipher: string; iv: string; tag: string } {
  const key = resolveVaultKey();
  const iv = randomBytes(12);
  const c = createCipheriv(VAULT_ALGORITHM, key, iv);
  const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return { cipher: enc.toString('base64'), iv: iv.toString('base64'), tag: c.getAuthTag().toString('base64') };
}

function unseal(cipher: string, iv: string, tag: string, id: string): string {
  try {
    const d = createDecipheriv(VAULT_ALGORITHM, resolveVaultKey(), Buffer.from(iv, 'base64'));
    d.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([d.update(Buffer.from(cipher, 'base64')), d.final()]).toString('utf8');
  } catch {
    throw new Error(`FAIL_CLOSED: vault credential ${id} could not be decrypted (key mismatch or tamper).`);
  }
}

function maskUsername(u: string): string {
  const s = String(u ?? '');
  if (!s) return '';
  const at = s.indexOf('@');
  if (at > 0) { const local = s.slice(0, at); return `${local.slice(0, 2)}${'*'.repeat(Math.max(1, local.length - 2))}${s.slice(at)}`; }
  return s.length <= 2 ? '*'.repeat(s.length) : `${s.slice(0, 2)}${'*'.repeat(s.length - 2)}`;
}

let _storage: IsolatedGovernanceStorage | null = null;
function vaultDbPath(): string { return join(getVaultDir(), 'credentials.db'); }
/** Absolute path to the vault DB file — for isolation checks/backups. Never the secret. */
export function vaultDatabaseFile(): string { return vaultDbPath(); }

function getStorage(): IsolatedGovernanceStorage {
  if (_storage) return _storage;
  const storage = openIsolatedGovernanceStorage(vaultDbPath());
  storage.mutate({
    tenantId: 'system',
    userId: 'credentials-vault-bootstrap',
    mutationType: 'CREDENTIALS_VAULT_SCHEMA_INITIALIZED',
    entityType: 'credentials_vault_store',
    entityId: 'vault_credentials',
    operation: 'credentialsVault.ensureSchema',
    payload: { schemaVersion: 1 },
  }, (db) => {
    db.exec(`
      CREATE TABLE IF NOT EXISTS vault_credentials (
        id TEXT PRIMARY KEY,
        service TEXT NOT NULL,
        account TEXT NOT NULL,
        displayName TEXT NOT NULL DEFAULT '',
        usernameMasked TEXT NOT NULL DEFAULT '',
        usernameCipher TEXT NOT NULL, usernameIv TEXT NOT NULL, usernameTag TEXT NOT NULL,
        secretCipher TEXT NOT NULL, secretIv TEXT NOT NULL, secretTag TEXT NOT NULL,
        secretKind TEXT NOT NULL DEFAULT 'password',
        loginUrl TEXT NOT NULL DEFAULT '',
        metadataJson TEXT NOT NULL DEFAULT '{}',
        keyId TEXT NOT NULL,
        createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL,
        revokedAt TEXT, revokedReason TEXT, lastAccessAt TEXT
      );
      CREATE UNIQUE INDEX IF NOT EXISTS ux_vault_service_account ON vault_credentials(service, account) WHERE revokedAt IS NULL;
      CREATE TABLE IF NOT EXISTS vault_access_log (
        id TEXT PRIMARY KEY,
        credentialId TEXT NOT NULL,
        service TEXT NOT NULL, account TEXT NOT NULL,
        actorId TEXT NOT NULL, purpose TEXT NOT NULL, approvalId TEXT,
        grantedAt TEXT NOT NULL
      );
    `);
  });
  _storage = storage;
  return storage;
}

function metaOf(row: VaultCredentialRow): VaultCredentialMetadata {
  return {
    id: row.id, service: row.service, account: row.account, displayName: row.displayName,
    usernameMasked: row.usernameMasked, secretKind: row.secretKind, loginUrl: row.loginUrl,
    metadata: JSON.parse(row.metadataJson || '{}') as Record<string, unknown>,
    createdAt: row.createdAt, updatedAt: row.updatedAt, revokedAt: row.revokedAt, lastAccessAt: row.lastAccessAt,
  };
}

/** Provision (or update) a credential. The operator supplies the values; this is the
 *  only writer. Returns METADATA only — never echoes the secret back. */
export function storeCredential(params: {
  service: string; account?: string; displayName?: string;
  username: string; secret: string; secretKind?: 'password' | 'api_key' | 'token';
  loginUrl?: string; metadata?: Record<string, unknown>;
}): VaultCredentialMetadata {
  const service = normService(params.service);
  const account = normAccount(params.account);
  if (!service) throw new Error('FAIL_CLOSED: credential requires a service.');
  if (!String(params.username ?? '').trim()) throw new Error('FAIL_CLOSED: credential requires a username.');
  if (!String(params.secret ?? '').trim()) throw new Error('FAIL_CLOSED: credential requires a secret.');

  const storage = getStorage();
  const u = seal(params.username);
  const s = seal(params.secret);
  const now = nowIso();
  const masked = maskUsername(params.username);
  const meta = JSON.stringify(params.metadata ?? {});
  const kind = params.secretKind ?? 'password';
  const id = storage.mutate({
    tenantId: 'system',
    userId: 'credentials-vault',
    mutationType: 'VAULT_CREDENTIAL_STORED',
    entityType: 'vault_credential',
    entityId: `${service}:${account}`,
    operation: 'credentialsVault.storeCredential',
    payload: { service, account, secretKind: kind, usernameIncluded: false, secretIncluded: false },
  }, (db) => {
    const existing = db.prepare('SELECT * FROM vault_credentials WHERE service = ? AND account = ? AND revokedAt IS NULL').get(service, account) as VaultCredentialRow | undefined;
    const rowId = existing?.id ?? generateId('vcred');
    if (existing) {
      db.prepare(`UPDATE vault_credentials SET displayName = ?, usernameMasked = ?, usernameCipher = ?, usernameIv = ?, usernameTag = ?, secretCipher = ?, secretIv = ?, secretTag = ?, secretKind = ?, loginUrl = ?, metadataJson = ?, keyId = ?, updatedAt = ? WHERE id = ?`)
        .run(params.displayName ?? existing.displayName, masked, u.cipher, u.iv, u.tag, s.cipher, s.iv, s.tag, kind, params.loginUrl ?? existing.loginUrl, meta, 'credentials-vault', now, rowId);
    } else {
      db.prepare(`INSERT INTO vault_credentials (id, service, account, displayName, usernameMasked, usernameCipher, usernameIv, usernameTag, secretCipher, secretIv, secretTag, secretKind, loginUrl, metadataJson, keyId, createdAt, updatedAt, revokedAt, revokedReason, lastAccessAt) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL)`)
        .run(rowId, service, account, params.displayName ?? '', masked, u.cipher, u.iv, u.tag, s.cipher, s.iv, s.tag, kind, params.loginUrl ?? '', meta, 'credentials-vault', now, now);
    }
    return rowId;
  }).result;
  logger.audit('credentials-vault', 'Credential stored', { service, account, id, secretKind: kind }); // NO secret value
  return storage.read('credentialsVault.readStored', (db) => metaOf(db.prepare('SELECT * FROM vault_credentials WHERE id = ?').get(id) as unknown as VaultCredentialRow));
}

/** THE ONLY reader of plaintext — for the runtime login-injection lane, behind the
 *  governance gate. Audited every call. Must NEVER be used to surface a secret to the
 *  model, a response, a log, or the network. */
export function getCredentialForInjection(params: { service: string; account?: string; actorId: string; purpose: string; approvalId?: string }): VaultCredentialInjection {
  const service = normService(params.service);
  const account = normAccount(params.account);
  if (!String(params.actorId ?? '').trim()) throw new Error('FAIL_CLOSED: vault access requires an actorId.');
  if (!String(params.purpose ?? '').trim()) throw new Error('FAIL_CLOSED: vault access requires a purpose.');

  const storage = getStorage();
  const released = storage.mutate({
    tenantId: 'system',
    userId: 'credentials-vault',
    mutationType: 'VAULT_CREDENTIAL_RELEASED_TO_INJECTION_LANE',
    entityType: 'vault_credential',
    entityId: `${service}:${account}`,
    operation: 'credentialsVault.getForInjection',
    payload: { service, account, actorId: params.actorId, purpose: params.purpose, approvalId: params.approvalId ?? null },
  }, (db) => {
    const row = db.prepare('SELECT * FROM vault_credentials WHERE service = ? AND account = ? AND revokedAt IS NULL').get(service, account) as VaultCredentialRow | undefined;
    if (!row) throw new Error(`FAIL_CLOSED: no live vault credential for ${service}/${account}.`);
    const username = unseal(row.usernameCipher, row.usernameIv, row.usernameTag, row.id);
    const secret = unseal(row.secretCipher, row.secretIv, row.secretTag, row.id);
    const now = nowIso();
    db.prepare('UPDATE vault_credentials SET lastAccessAt = ? WHERE id = ?').run(now, row.id);
    db.prepare('INSERT INTO vault_access_log (id, credentialId, service, account, actorId, purpose, approvalId, grantedAt) VALUES (?,?,?,?,?,?,?,?)')
      .run(generateId('vaccess'), row.id, service, account, params.actorId, params.purpose, params.approvalId ?? null, now);
    return { id: row.id, service, account, username, secret, secretKind: row.secretKind, loginUrl: row.loginUrl };
  }).result;
  logger.audit('credentials-vault', 'Credential released to injection lane', { service, account, id: released.id, actorId: params.actorId, purpose: params.purpose, approvalId: params.approvalId ?? null }); // NO secret value
  return released;
}

/** Metadata for every stored credential (secret NEVER included; username masked). */
export function listCredentialMetadata(service?: string): VaultCredentialMetadata[] {
  const storage = getStorage();
  return storage.read('credentialsVault.listMetadata', (db) => {
    const rows = (service
      ? db.prepare('SELECT * FROM vault_credentials ORDER BY updatedAt DESC').all().filter((r: any) => r.service === normService(service))
      : db.prepare('SELECT * FROM vault_credentials ORDER BY updatedAt DESC').all()) as unknown as VaultCredentialRow[];
    return rows.map(metaOf);
  });
}

export function revokeCredential(id: string, reason: string): void {
  const storage = getStorage();
  const changed = storage.mutate({
    tenantId: 'system',
    userId: 'credentials-vault',
    mutationType: 'VAULT_CREDENTIAL_REVOKED',
    entityType: 'vault_credential',
    entityId: id,
    operation: 'credentialsVault.revoke',
    payload: { id, reason },
  }, (db) => {
    const now = nowIso();
    const r = db.prepare('UPDATE vault_credentials SET revokedAt = ?, revokedReason = ?, updatedAt = ? WHERE id = ? AND revokedAt IS NULL').run(now, reason, now, id);
    return r.changes;
  }).result;
  if (changed === 0) throw new Error(`FAIL_CLOSED: vault credential not found or already revoked: ${id}`);
  logger.audit('credentials-vault', 'Credential revoked', { id, reason });
}

/** Prove every live credential still decrypts under the active key. */
export function verifyVaultIntegrity(): { valid: boolean; brokenAt: string[] } {
  const storage = getStorage();
  return storage.read('credentialsVault.verifyIntegrity', (db) => {
    const rows = db.prepare('SELECT * FROM vault_credentials WHERE revokedAt IS NULL').all() as unknown as VaultCredentialRow[];
    const brokenAt: string[] = [];
    for (const row of rows) {
      try { unseal(row.usernameCipher, row.usernameIv, row.usernameTag, row.id); unseal(row.secretCipher, row.secretIv, row.secretTag, row.id); }
      catch { brokenAt.push(row.id); }
    }
    return { valid: brokenAt.length === 0, brokenAt };
  });
}

export function vaultInventory(): { services: number; credentials: number; accesses: number } {
  const storage = getStorage();
  return storage.read('credentialsVault.inventory', (db) => {
    const credentials = (db.prepare('SELECT COUNT(*) AS n FROM vault_credentials WHERE revokedAt IS NULL').get() as { n: number }).n;
    const services = (db.prepare('SELECT COUNT(DISTINCT service) AS n FROM vault_credentials WHERE revokedAt IS NULL').get() as { n: number }).n;
    const accesses = (db.prepare('SELECT COUNT(*) AS n FROM vault_access_log').get() as { n: number }).n;
    return { services, credentials, accesses };
  });
}

export function listVaultAccessLog(limit = 50): Array<{ id: string; credentialId: string; service: string; account: string; actorId: string; purpose: string; approvalId: string | null; grantedAt: string }> {
  const n = Math.max(1, Math.min(Number(limit) || 50, 500));
  const storage = getStorage();
  return storage.read('credentialsVault.listAccessLog', (db) =>
    db.prepare('SELECT id, credentialId, service, account, actorId, purpose, approvalId, grantedAt FROM vault_access_log ORDER BY grantedAt DESC LIMIT ?').all(n) as any);
}

/** Test-only: drop the cached handle so the file can be reopened (e.g. after tamper). */
export function __closeVaultForTests(): void { try { _storage?.close(); } catch { /* ignore */ } _storage = null; }
