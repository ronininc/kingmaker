import { randomBytes, scryptSync, timingSafeEqual, createHash } from 'node:crypto';
import type {
  AuthAccountRole,
  AuthAccountState,
  AuthAccountSummary,
  AuthBootstrapStatus,
  AuthStatusPayload,
} from '../../../contracts/types.js';
import { afterGovernedCommit, getDb, withFailClosed } from './db.js';
import { noteRuntimeStatusChanged } from '../runtime/status-changes.js';
import { generateId } from '../utils/ids.js';
import { logger } from '../utils/logging.js';
import { listFilesForTenant } from './file-catalog.js';
import { listPersonalDataRecords, summarizePersonalData } from './personal-data.js';
import { assertTenantExists } from './tenants.js';
import { signGovernedPayload, verifyGovernedPayload } from '../runtime/key-hierarchy.js';

const PASSWORD_ALGO = 'scrypt-v1';
const SESSION_TTL_MS = 1000 * 60 * 60 * 8;
const LOGIN_FAILURE_LIMIT = 5;
const LOGIN_WINDOW_MS = 1000 * 60 * 15;
const LOGIN_LOCK_MS = 1000 * 60 * 15;

function primaryOwnerEmailFromEnvironment(): string {
  const configured = process.env.SOLOMON_PRIMARY_OWNER_EMAIL?.trim().toLowerCase() ?? '';
  if (!configured) return '';
  if (configured.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configured)) {
    throw new Error('FAIL_CLOSED: SOLOMON_PRIMARY_OWNER_EMAIL must be absent or a valid owner email address.');
  }
  return configured;
}

// This is an identity anchor, not an authentication bypass. The configured
// email may own the sole ROOT account, but every request still needs a valid
// password-derived, signed, unexpired Solomon session for that exact account.
export const PRIMARY_OWNER_EMAIL = primaryOwnerEmailFromEnvironment();

function appealEmailFromEnvironment(): string {
  const configured = process.env.SOLOMON_AUTH_APPEAL_EMAIL?.trim().toLowerCase() ?? '';
  if (!configured) return '';
  if (configured.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(configured)) {
    throw new Error('FAIL_CLOSED: SOLOMON_AUTH_APPEAL_EMAIL must be absent or a valid deployment appeal address.');
  }
  return configured;
}

// An appeal address is deployment identity, not product source identity. An
// unconfigured build truthfully exposes no appeal email instead of embedding a
// developer or operator's personal contact in every distributed artifact.
export const AUTH_APPEAL_EMAIL = appealEmailFromEnvironment();

type AccountRole = AuthAccountRole;
type AccountState = AuthAccountState;

interface AccountRow {
  id: string;
  username: string;
  email: string;
  passwordHash: string;
  role: AccountRole;
  accountStatus: AccountState;
  entitlementState: AccountState;
  defaultTenantId: string;
  statusReason: string | null;
  suspendedUntil: string | null;
  bannedAt: string | null;
  exportAvailable: number;
  exportExpiresAt: string | null;
  exportConsumedAt: string | null;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface SessionRow {
  id: string;
  accountId: string;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
  metadataJson: string;
}

interface LoginControlRow {
  loginKey: string;
  failedCount: number;
  firstFailedAt: string | null;
  lastFailedAt: string | null;
  lockedUntil: string | null;
  updatedAt: string;
}

interface AuthAuditRow {
  id: string;
  actorAccountId: string | null;
  targetAccountId: string | null;
  eventType: string;
  payloadJson: string;
  previousHash: string;
  eventHash: string;
  signature: string;
  keyId: string;
  createdAt: string;
}

interface SignedSessionPayload {
  version: 1;
  sessionId: string;
  accountId: string;
  expiresAt: string;
  nonce: string;
}

export interface AuthenticatedSession {
  sessionId: string;
  sessionToken: string;
  expiresAt: string;
  account: AuthAccountSummary;
}

export interface BannedExportResult {
  exportAllowed: boolean;
  exportConsumed: boolean;
  bundle?: Record<string, unknown>;
}

function timestamp(): string {
  return new Date().toISOString();
}

function normalizeUsername(value: string): string {
  return value.trim().toLowerCase();
}

function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function requireNonEmpty(value: string, label: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`FAIL_CLOSED: ${label} is required.`);
  }
  return trimmed;
}

function requireValidPassword(password: string): string {
  const trimmed = password.trim();
  if (trimmed.length < 12) {
    throw new Error('FAIL_CLOSED: Password must be at least 12 characters.');
  }
  if (!/[A-Z]/.test(password) || !/[a-z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    throw new Error('FAIL_CLOSED: Password must include uppercase, lowercase, number, and symbol.');
  }
  return password;
}

function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const derived = scryptSync(password, salt, 64);
  return `${PASSWORD_ALGO}:${salt.toString('hex')}:${derived.toString('hex')}`;
}

function verifyPassword(password: string, passwordHash: string): boolean {
  const [algo, saltHex, hashHex] = passwordHash.split(':');
  if (algo !== PASSWORD_ALGO
    || !saltHex
    || !hashHex
    || !/^[a-f0-9]{32}$/i.test(saltHex)
    || !/^[a-f0-9]{128}$/i.test(hashHex)) return false;
  const salt = Buffer.from(saltHex, 'hex');
  const expected = Buffer.from(hashHex, 'hex');
  const derived = scryptSync(password, salt, expected.length);
  return timingSafeEqual(derived, expected);
}

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function normalizeLoginKey(login: string): string {
  const trimmed = requireNonEmpty(login, 'Username or email');
  return trimmed.includes('@')
    ? normalizeEmail(trimmed)
    : normalizeUsername(trimmed);
}

function parseSignedSessionToken(sessionToken: string): SignedSessionPayload {
  const parts = sessionToken.split('.');
  if (parts.length !== 4 || parts[0] !== 'solsess') {
    throw new Error('FAIL_CLOSED: Session token format is invalid.');
  }
  const [, keyId, payloadSegment, signature] = parts;
  if (!verifyGovernedPayload('session_signing/runtime', payloadSegment, signature, keyId)) {
    throw new Error('FAIL_CLOSED: Session token signature verification failed.');
  }
  const payload = JSON.parse(Buffer.from(payloadSegment, 'base64url').toString('utf8')) as SignedSessionPayload;
  if (payload.version !== 1 || !payload.sessionId || !payload.accountId || !payload.expiresAt || !payload.nonce) {
    throw new Error('FAIL_CLOSED: Session token payload is invalid.');
  }
  return payload;
}

function buildSignedSessionToken(payload: SignedSessionPayload): string {
  const payloadSegment = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signed = signGovernedPayload('session_signing/runtime', payloadSegment);
  return `solsess.${signed.keyId}.${payloadSegment}.${signed.signature}`;
}

function mapAccount(row: AccountRow): AuthAccountSummary {
  return {
    id: row.id,
    username: row.username,
    email: row.email,
    role: row.role,
    accountStatus: row.accountStatus,
    entitlementState: row.entitlementState,
    defaultTenantId: row.defaultTenantId,
    statusReason: row.statusReason,
    suspendedUntil: row.suspendedUntil,
    bannedAt: row.bannedAt,
    exportAvailable: row.exportAvailable === 1 && row.exportConsumedAt === null,
    exportExpiresAt: row.exportExpiresAt,
    exportConsumedAt: row.exportConsumedAt,
    lastLoginAt: row.lastLoginAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    appealEmail: AUTH_APPEAL_EMAIL,
  };
}

function getAccountByIdInternal(accountId: string): AccountRow | null {
  const row = getDb().prepare(`
    SELECT * FROM auth_accounts WHERE id = ?
  `).get(accountId) as AccountRow | undefined;
  return row ?? null;
}

function getAccountByLoginInternal(login: string): AccountRow | null {
  const normalized = login.includes('@')
    ? normalizeEmail(login)
    : normalizeUsername(login);
  const row = getDb().prepare(`
    SELECT * FROM auth_accounts
    WHERE username = ? OR email = ?
    LIMIT 1
  `).get(normalized, normalized) as AccountRow | undefined;
  return row ?? null;
}

function rootOwnershipMatches(account: AccountRow): boolean {
  return account.role !== 'ROOT' || !PRIMARY_OWNER_EMAIL || account.email === PRIMARY_OWNER_EMAIL;
}

function requireRootOwnership(account: AccountRow, operation: string): void {
  if (!rootOwnershipMatches(account)) {
    throw new Error(`FAIL_CLOSED: ${operation} requires the ROOT account bound to SOLOMON_PRIMARY_OWNER_EMAIL.`);
  }
}

function touchSession(sessionId: string): void {
  withFailClosed('touchSession', () => {
    getDb().prepare(`
      UPDATE auth_sessions
      SET lastSeenAt = ?
      WHERE id = ?
    `).run(timestamp(), sessionId);
  });
}

function writeAudit(actorAccountId: string | null, targetAccountId: string | null, eventType: string, payload: Record<string, unknown>): void {
  withFailClosed('writeAuthAudit', () => {
    const createdAt = timestamp();
    const previous = getDb().prepare(`
      SELECT * FROM auth_audit_events
      ORDER BY createdAt DESC, id DESC
      LIMIT 1
    `).get() as AuthAuditRow | undefined;
    const previousHash = previous?.eventHash ?? '0'.repeat(64);
    const payloadJson = JSON.stringify(payload);
    const canonical = JSON.stringify({
      actorAccountId,
      targetAccountId,
      eventType,
      payload,
      createdAt,
      previousHash,
    });
    const eventHash = sha256Hex(canonical);
    const signed = signGovernedPayload('audit_signing/runtime', eventHash);

    getDb().prepare(`
      INSERT INTO auth_audit_events (id, actorAccountId, targetAccountId, eventType, payloadJson, previousHash, eventHash, signature, keyId, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      generateId('authaudit'),
      actorAccountId,
      targetAccountId,
      eventType,
      payloadJson,
      previousHash,
      eventHash,
      signed.signature,
      signed.keyId,
      createdAt,
    );
    afterGovernedCommit(() => noteRuntimeStatusChanged());
  });
}

function readLoginControl(loginKey: string): LoginControlRow | null {
  const row = getDb().prepare(`
    SELECT * FROM auth_login_controls WHERE loginKey = ?
  `).get(loginKey) as LoginControlRow | undefined;
  return row ?? null;
}

function resetLoginFailures(loginKey: string): void {
  withFailClosed('resetLoginFailures', () => {
    getDb().prepare(`
      DELETE FROM auth_login_controls WHERE loginKey = ?
    `).run(loginKey);
  });
}

function enforceLoginAllowed(loginKey: string): void {
  const control = readLoginControl(loginKey);
  if (!control?.lockedUntil) return;
  if (Date.parse(control.lockedUntil) > Date.now()) {
    throw new Error(`FAIL_CLOSED: Login is temporarily locked until ${control.lockedUntil}.`);
  }
  resetLoginFailures(loginKey);
}

function recordFailedLogin(loginKey: string): void {
  withFailClosed('recordFailedLogin', () => {
    const now = new Date();
    const nowIso = now.toISOString();
    const existing = readLoginControl(loginKey);
    const firstFailedAt = existing?.firstFailedAt && (now.getTime() - Date.parse(existing.firstFailedAt) <= LOGIN_WINDOW_MS)
      ? existing.firstFailedAt
      : nowIso;
    const currentCount = existing?.firstFailedAt && (now.getTime() - Date.parse(existing.firstFailedAt) <= LOGIN_WINDOW_MS)
      ? existing.failedCount
      : 0;
    const failedCount = currentCount + 1;
    const lockedUntil = failedCount >= LOGIN_FAILURE_LIMIT
      ? new Date(now.getTime() + LOGIN_LOCK_MS).toISOString()
      : null;

    getDb().prepare(`
      INSERT INTO auth_login_controls (loginKey, failedCount, firstFailedAt, lastFailedAt, lockedUntil, updatedAt)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(loginKey) DO UPDATE SET
        failedCount = excluded.failedCount,
        firstFailedAt = excluded.firstFailedAt,
        lastFailedAt = excluded.lastFailedAt,
        lockedUntil = excluded.lockedUntil,
        updatedAt = excluded.updatedAt
    `).run(loginKey, failedCount, firstFailedAt, nowIso, lockedUntil, nowIso);
  });
}

function buildSession(accountRow: AccountRow, opts: { ttlMs?: number; metadata?: Record<string, unknown> } = {}): AuthenticatedSession {
  return withFailClosed('buildAuthSession', () => {
    const now = new Date();
    const createdAt = now.toISOString();
    const sessionId = generateId('authsess');
    const expiresAt = new Date(now.getTime() + (opts.ttlMs ?? SESSION_TTL_MS)).toISOString();
    const sessionToken = buildSignedSessionToken({
      version: 1,
      sessionId,
      accountId: accountRow.id,
      expiresAt,
      nonce: randomBytes(16).toString('hex'),
    });

    getDb().prepare(`
      INSERT INTO auth_sessions (id, accountId, tokenHash, createdAt, expiresAt, lastSeenAt, revokedAt, metadataJson)
      VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
    `).run(
      sessionId,
      accountRow.id,
      hashSessionToken(sessionToken),
      createdAt,
      expiresAt,
      createdAt,
      JSON.stringify({ signer: 'session_signing/runtime', ...(opts.metadata ?? {}) }),
    );

    getDb().prepare(`
      UPDATE auth_accounts
      SET lastLoginAt = ?, updatedAt = ?
      WHERE id = ?
    `).run(createdAt, createdAt, accountRow.id);

    return {
      sessionId,
      sessionToken,
      expiresAt,
      account: mapAccount({ ...accountRow, lastLoginAt: createdAt, updatedAt: createdAt }),
    };
  });
}

function blockStatusForAdminRole(role: AccountRole, nextStatus: AccountState): void {
  if (nextStatus === 'ACTIVE') return;
  if (role === 'ROOT' || role === 'OWNER' || role === 'ADMIN' || role === 'OPERATOR' || role === 'SUPPORT') {
    throw new Error('FAIL_CLOSED: Privileged staff accounts cannot be suspended or banned through customer enforcement controls.');
  }
}

export function getAuthBootstrapStatus(): AuthBootstrapStatus {
  const row = getDb().prepare(`
    SELECT COUNT(*) as count FROM auth_accounts WHERE role = 'ROOT'
  `).get() as { count: number };

  return {
    bootstrapRequired: row.count === 0,
    hasRootAccount: row.count > 0,
    appealEmail: AUTH_APPEAL_EMAIL,
  };
}

export function getAccountById(accountId: string): AuthAccountSummary | null {
  const row = getAccountByIdInternal(accountId);
  return row ? mapAccount(row) : null;
}

export function listAccounts(): AuthAccountSummary[] {
  const rows = getDb().prepare(`
    SELECT * FROM auth_accounts ORDER BY createdAt ASC
  `).all() as unknown as AccountRow[];
  return rows.map(mapAccount);
}

export function createBootstrapRootAccount(params: {
  username: string;
  email: string;
  password: string;
}): AuthenticatedSession {
  return withFailClosed('createBootstrapRootAccount', () => {
    const bootstrap = getAuthBootstrapStatus();
    if (!bootstrap.bootstrapRequired) {
      throw new Error('FAIL_CLOSED: A ROOT account already exists. Bootstrap is closed.');
    }

    const username = normalizeUsername(requireNonEmpty(params.username, 'Admin username'));
    const email = normalizeEmail(requireNonEmpty(params.email, 'Admin email'));
    if (PRIMARY_OWNER_EMAIL && email !== PRIMARY_OWNER_EMAIL) {
      throw new Error('FAIL_CLOSED: ROOT bootstrap email does not match SOLOMON_PRIMARY_OWNER_EMAIL.');
    }
    const password = requireValidPassword(params.password);
    const now = timestamp();
    const id = generateId('acct');

    getDb().prepare(`
      INSERT INTO auth_accounts (
        id, username, email, passwordHash, role, accountStatus, entitlementState,
        defaultTenantId, statusReason, suspendedUntil, bannedAt, exportAvailable,
        exportExpiresAt, exportConsumedAt, lastLoginAt, createdAt, updatedAt
      )
      VALUES (?, ?, ?, ?, 'ROOT', 'ACTIVE', 'ACTIVE', 'primary', NULL, NULL, NULL, 0, NULL, NULL, NULL, ?, ?)
    `).run(id, username, email, hashPassword(password), now, now);

    writeAudit(null, id, 'BOOTSTRAP_ROOT_CREATED', { username, email });
    logger.audit('auth', 'Bootstrap ROOT account created', { accountId: id, username, email });

    const row = getAccountByIdInternal(id);
    if (!row) {
      throw new Error('FAIL_CLOSED: ROOT account creation did not persist.');
    }
    return buildSession(row);
  });
}

export function createManagedAccount(params: {
  actorAccountId: string;
  username: string;
  email: string;
  password: string;
  role: AccountRole;
  defaultTenantId?: string;
}): AuthAccountSummary {
  return withFailClosed('createManagedAccount', () => {
    const actor = getAccountByIdInternal(params.actorAccountId);
    if (!actor || actor.role !== 'ROOT') {
      throw new Error('FAIL_CLOSED: Only ROOT can create managed accounts.');
    }
    requireRootOwnership(actor, 'Managed account creation');

    const username = normalizeUsername(requireNonEmpty(params.username, 'Username'));
    const email = normalizeEmail(requireNonEmpty(params.email, 'Email'));
    const password = requireValidPassword(params.password);
    const allowedRoles = new Set<AccountRole>(['ROOT', 'OWNER', 'ADMIN', 'OPERATOR', 'SUPPORT', 'CUSTOMER', 'MERCHANT']);
    if (!allowedRoles.has(params.role)) {
      throw new Error(`FAIL_CLOSED: Unsupported account role: ${params.role}`);
    }
    if (params.role === 'ROOT' && PRIMARY_OWNER_EMAIL) {
      throw new Error('FAIL_CLOSED: A configured primary-owner deployment permits exactly one ROOT account. Delegate with OWNER, ADMIN, or OPERATOR instead.');
    }
    const defaultTenantId = requireNonEmpty(params.defaultTenantId ?? '', 'Default tenant');
    assertTenantExists(defaultTenantId);
    const now = timestamp();
    const id = generateId('acct');

    getDb().prepare(`
      INSERT INTO auth_accounts (
        id, username, email, passwordHash, role, accountStatus, entitlementState,
        defaultTenantId, statusReason, suspendedUntil, bannedAt, exportAvailable,
        exportExpiresAt, exportConsumedAt, lastLoginAt, createdAt, updatedAt
      )
      VALUES (?, ?, ?, ?, ?, 'ACTIVE', 'ACTIVE', ?, NULL, NULL, NULL, 0, NULL, NULL, NULL, ?, ?)
    `).run(id, username, email, hashPassword(password), params.role, defaultTenantId, now, now);

    writeAudit(actor.id, id, 'ACCOUNT_CREATED', { role: params.role, username, email, defaultTenantId });
    const row = getAccountByIdInternal(id);
    if (!row) {
      throw new Error('FAIL_CLOSED: Managed account creation did not persist.');
    }
    return mapAccount(row);
  });
}

export function loginWithCredentials(login: string, password: string): AuthenticatedSession {
  const session = withFailClosed('loginWithCredentials', () => {
    const loginKey = normalizeLoginKey(login);
    const account = getAccountByLoginInternal(loginKey);
    // Usernames and email addresses are aliases for the same account. Keying the
    // throttle by the submitted alias gives an attacker a separate guess budget
    // for each alias, so known accounts must share one account-scoped budget.
    const throttleKey = account ? `account:${account.id}` : `login:${loginKey}`;
    enforceLoginAllowed(throttleKey);
    if (!account) {
      recordFailedLogin(throttleKey);
      return null;
    }
    if (!verifyPassword(password, account.passwordHash)) {
      recordFailedLogin(throttleKey);
      return null;
    }
    requireRootOwnership(account, 'ROOT login');
    resetLoginFailures(throttleKey);
    const session = buildSession(account);
    writeAudit(account.id, account.id, 'LOGIN_SUCCESS', { role: account.role, accountStatus: account.accountStatus });
    return session;
  });
  // A failed credential check must leave its throttle mutation committed. Throwing
  // inside the governed write would roll that mutation back and disable lockout.
  if (!session) {
    throw new Error('FAIL_CLOSED: Invalid username, email, or password.');
  }
  return session;
}

export function revokeSession(sessionToken: string): void {
  withFailClosed('revokeSession', () => {
    const tokenHash = hashSessionToken(sessionToken);
    getDb().prepare(`
      UPDATE auth_sessions
      SET revokedAt = COALESCE(revokedAt, ?)
      WHERE tokenHash = ?
    `).run(timestamp(), tokenHash);
    afterGovernedCommit(() => noteRuntimeStatusChanged());
  });
}

export function resolveAuthenticatedSession(sessionToken: string | null | undefined): AuthenticatedSession | null {
  if (!sessionToken?.trim()) return null;

  let signedPayload: SignedSessionPayload;
  try {
    signedPayload = parseSignedSessionToken(sessionToken.trim());
  } catch {
    return null;
  }

  const tokenHash = hashSessionToken(sessionToken.trim());
  const row = getDb().prepare(`
    SELECT * FROM auth_sessions WHERE tokenHash = ? LIMIT 1
  `).get(tokenHash) as SessionRow | undefined;

  if (!row || row.revokedAt) return null;
  if (row.id !== signedPayload.sessionId || row.accountId !== signedPayload.accountId) return null;
  if (row.expiresAt !== signedPayload.expiresAt) return null;
  if (Date.parse(row.expiresAt) <= Date.now()) {
    withFailClosed('expireAuthSession', () => {
      getDb().prepare(`
        UPDATE auth_sessions SET revokedAt = COALESCE(revokedAt, ?) WHERE id = ?
      `).run(timestamp(), row.id);
    });
    return null;
  }

  const account = getAccountByIdInternal(row.accountId);
  if (!account) return null;
  if (!rootOwnershipMatches(account)) return null;

  touchSession(row.id);
  return {
    sessionId: row.id,
    sessionToken: sessionToken.trim(),
    expiresAt: row.expiresAt,
    account: mapAccount(account),
  };
}

// ── Sovereign local owner session ─────────────────────────────────────────────
// On a loopback, non-public-SaaS box the machine owner IS ROOT (sovereign doctrine):
// there is no SaaS customer wall to cross. getOwnerSovereignSession() returns a REAL
// ROOT session so governance stays fully intact (audit trail, permission grants,
// propose→confirm→execute, tenant isolation, the Truth Envelope all run exactly as
// before) — only the UI password prompt is removed. The deployment-profile / loopback
// fencing lives in sovereign-local-session.ts; this function only sources the owner
// account and is never reached unless that fence permits it.
let sovereignOwnerSessionCache: AuthenticatedSession | null = null;

function getPrimaryRootAccountRow(): AccountRow | null {
  const row = getDb().prepare(
    `SELECT * FROM auth_accounts WHERE role = 'ROOT' ORDER BY createdAt ASC LIMIT 1`,
  ).get() as AccountRow | undefined;
  return row ?? null;
}

function provisionSovereignOwnerAccountRow(): AccountRow | null {
  return withFailClosed('provisionSovereignOwner', () => {
    const existing = getPrimaryRootAccountRow();
    if (existing) return existing;
    const email = PRIMARY_OWNER_EMAIL || 'owner@solomon.local';
    const username = 'owner';
    // The owner never types this: local login is passwordless. A random high-entropy
    // secret keeps the credential path valid and the account unguessable.
    const password = `Sv-${randomBytes(24).toString('base64url')}9!`;
    const now = timestamp();
    const id = generateId('acct');
    getDb().prepare(`
      INSERT INTO auth_accounts (
        id, username, email, passwordHash, role, accountStatus, entitlementState,
        defaultTenantId, statusReason, suspendedUntil, bannedAt, exportAvailable,
        exportExpiresAt, exportConsumedAt, lastLoginAt, createdAt, updatedAt
      )
      VALUES (?, ?, ?, ?, 'ROOT', 'ACTIVE', 'ACTIVE', 'primary', NULL, NULL, NULL, 0, NULL, NULL, NULL, ?, ?)
    `).run(id, username, email, hashPassword(password), now, now);
    writeAudit(null, id, 'SOVEREIGN_OWNER_PROVISIONED', { username, email, mode: 'local_sovereign' });
    logger.audit('auth', 'Sovereign local owner ROOT account provisioned', { accountId: id, username, email });
    return getAccountByIdInternal(id);
  });
}

// A real ROOT session for the local machine owner. Reuses a cached session while it
// stays comfortably valid so we do not mint a session row per request.
// ── PAIRED DEVICES — home-base remote access ─────────────────────────────────────────────────────
// A device the owner paired AT the home base (the pairing code is only minted for a direct local peer)
// becomes a long-lived OWNER session tagged kind:'paired-device'. It rides the ordinary session path —
// signed token, hashed at rest, revocable, expiry enforced by resolveAuthenticatedSession — so a
// streamed device is governed exactly like the desk, and revoking it is one row.

export const PAIRED_DEVICE_TTL_MS = 1000 * 60 * 60 * 24 * 180;

export interface PairedDevice { id: string; deviceName: string; pairedAt: string; lastSeenAt: string; expiresAt: string }

export function issuePairedDeviceSession(deviceName: string): AuthenticatedSession {
  const name = String(deviceName ?? '').trim().slice(0, 60) || 'Unnamed device';
  const owner = getPrimaryRootAccountRow();
  if (!owner) throw new Error('FAIL_CLOSED: No owner account exists on this home base to pair a device to.');
  const session = buildSession(owner, { ttlMs: PAIRED_DEVICE_TTL_MS, metadata: { kind: 'paired-device', deviceName: name } });
  writeAudit(owner.id, owner.id, 'DEVICE_PAIRED', { sessionId: session.sessionId, deviceName: name });
  return session;
}

export function listPairedDevices(): PairedDevice[] {
  const rows = getDb().prepare(`
    SELECT * FROM auth_sessions WHERE revokedAt IS NULL AND json_extract(metadataJson, '$.kind') = 'paired-device'
    ORDER BY createdAt DESC
  `).all() as unknown as SessionRow[];
  return rows
    .filter((row) => Date.parse(row.expiresAt) > Date.now())
    .map((row) => ({ id: row.id, deviceName: String(JSON.parse(row.metadataJson || '{}').deviceName ?? 'Unnamed device'), pairedAt: row.createdAt, lastSeenAt: row.lastSeenAt, expiresAt: row.expiresAt }));
}

/** Revoke one paired device. Only paired-device sessions can be revoked here — never the desk's own. */
export function revokePairedDevice(sessionId: string): boolean {
  return withFailClosed('revokePairedDevice', () => {
    const result = getDb().prepare(`
      UPDATE auth_sessions SET revokedAt = COALESCE(revokedAt, ?)
      WHERE id = ? AND revokedAt IS NULL AND json_extract(metadataJson, '$.kind') = 'paired-device'
    `).run(timestamp(), String(sessionId ?? ''));
    return Number(result.changes ?? 0) > 0;
  });
}

export function getOwnerSovereignSession(): AuthenticatedSession | null {
  if (sovereignOwnerSessionCache && Date.parse(sovereignOwnerSessionCache.expiresAt) - Date.now() > 5 * 60_000) {
    const live = resolveAuthenticatedSession(sovereignOwnerSessionCache.sessionToken);
    if (live) return live;
    sovereignOwnerSessionCache = null;
  }
  const rootRow = getPrimaryRootAccountRow() ?? provisionSovereignOwnerAccountRow();
  if (!rootRow) return null;
  const session = buildSession(rootRow);
  sovereignOwnerSessionCache = session;
  return session;
}

export function updateAccountStatus(params: {
  actorAccountId: string;
  targetAccountId: string;
  nextStatus: AccountState;
  reason: string;
  suspendUntil?: string | null;
  exportWindowHours?: number;
}): AuthAccountSummary {
  return withFailClosed('updateAccountStatus', () => {
    const actor = getAccountByIdInternal(params.actorAccountId);
    if (!actor || actor.role !== 'ROOT') {
      throw new Error('FAIL_CLOSED: Only ROOT can change account status.');
    }
    requireRootOwnership(actor, 'Account status administration');

    const target = getAccountByIdInternal(params.targetAccountId);
    if (!target) {
      throw new Error('FAIL_CLOSED: Target account not found.');
    }

    blockStatusForAdminRole(target.role, params.nextStatus);
    const reason = requireNonEmpty(params.reason, 'Status reason');
    const now = timestamp();
    const exportExpiresAt = params.nextStatus === 'BANNED'
      ? new Date(Date.now() + Math.max(1, params.exportWindowHours ?? 24) * 60 * 60 * 1000).toISOString()
      : null;

    getDb().prepare(`
      UPDATE auth_accounts
      SET accountStatus = ?,
          entitlementState = ?,
          statusReason = ?,
          suspendedUntil = ?,
          bannedAt = ?,
          exportAvailable = ?,
          exportExpiresAt = ?,
          exportConsumedAt = CASE WHEN ? = 'BANNED' THEN NULL ELSE exportConsumedAt END,
          updatedAt = ?
      WHERE id = ?
    `).run(
      params.nextStatus,
      params.nextStatus,
      reason,
      params.nextStatus === 'SUSPENDED' ? (params.suspendUntil ?? null) : null,
      params.nextStatus === 'BANNED' ? now : null,
      params.nextStatus === 'BANNED' ? 1 : 0,
      exportExpiresAt,
      params.nextStatus,
      now,
      target.id,
    );

    if (params.nextStatus !== 'ACTIVE') {
      getDb().prepare(`
        UPDATE auth_sessions
        SET revokedAt = COALESCE(revokedAt, ?)
        WHERE accountId = ? AND revokedAt IS NULL
      `).run(now, target.id);
    }

    writeAudit(actor.id, target.id, 'ACCOUNT_STATUS_CHANGED', {
      nextStatus: params.nextStatus,
      reason,
      suspendUntil: params.nextStatus === 'SUSPENDED' ? (params.suspendUntil ?? null) : null,
      exportExpiresAt,
    });

    const updated = getAccountByIdInternal(target.id);
    if (!updated) {
      throw new Error('FAIL_CLOSED: Updated account not found after status change.');
    }
    return mapAccount(updated);
  });
}

export function buildAuthStatus(session: AuthenticatedSession | null): AuthStatusPayload {
  const bootstrap = getAuthBootstrapStatus();
  return {
    bootstrapRequired: bootstrap.bootstrapRequired,
    hasRootAccount: bootstrap.hasRootAccount,
    authenticated: Boolean(session),
    sessionExpiresAt: session?.expiresAt ?? null,
    account: session?.account ?? null,
    runtimeSurface: session
      ? ['ROOT', 'OWNER', 'ADMIN', 'OPERATOR', 'SUPPORT'].includes(session.account.role)
        ? 'root'
        : 'merchant'
      : 'merchant',
    appealEmail: AUTH_APPEAL_EMAIL,
  };
}

export function verifyAuthAuditIntegrity(): { valid: boolean; brokenAt: string[] } {
  return withFailClosed('verifyAuthAuditIntegrity', () => {
    const rows = getDb().prepare(`
      SELECT * FROM auth_audit_events
      ORDER BY createdAt ASC, id ASC
    `).all() as unknown as AuthAuditRow[];
    const brokenAt: string[] = [];
    let expectedPreviousHash = '0'.repeat(64);

    for (const row of rows) {
      const payload = JSON.parse(row.payloadJson || '{}') as Record<string, unknown>;
      const canonical = JSON.stringify({
        actorAccountId: row.actorAccountId,
        targetAccountId: row.targetAccountId,
        eventType: row.eventType,
        payload,
        createdAt: row.createdAt,
        previousHash: row.previousHash,
      });
      const computedHash = sha256Hex(canonical);
      if (row.previousHash !== expectedPreviousHash || row.eventHash !== computedHash) {
        brokenAt.push(row.id);
      }
      if (!row.signature || !row.keyId || !verifyGovernedPayload('audit_signing/runtime', row.eventHash, row.signature, row.keyId)) {
        brokenAt.push(row.id);
      }
      expectedPreviousHash = row.eventHash;
    }

    return { valid: brokenAt.length === 0, brokenAt };
  });
}

export function exportBannedAccountData(accountId: string): BannedExportResult {
  return withFailClosed('exportBannedAccountData', () => {
    const account = getAccountByIdInternal(accountId);
    if (!account) {
      throw new Error('FAIL_CLOSED: Account not found for export.');
    }
    if (account.accountStatus !== 'BANNED') {
      throw new Error('FAIL_CLOSED: Export is only available to banned accounts.');
    }
    if (account.exportAvailable !== 1 || account.exportConsumedAt) {
      return { exportAllowed: false, exportConsumed: true };
    }
    if (account.exportExpiresAt && Date.parse(account.exportExpiresAt) < Date.now()) {
      getDb().prepare(`
        UPDATE auth_accounts
        SET exportAvailable = 0, updatedAt = ?
        WHERE id = ?
      `).run(timestamp(), account.id);
      return { exportAllowed: false, exportConsumed: false };
    }

    const files = listFilesForTenant(account.defaultTenantId).map((file) => ({
      id: file.id,
      filename: file.filename,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      uploadedAt: file.uploadedAt,
      ingestionStatus: file.ingestionStatus,
      parseNotes: file.parseNotes,
      extractedSummary: file.extractedSummary,
    }));
    const personalDataSummary = summarizePersonalData(account.defaultTenantId, account.id);
    const personalDataRecords = listPersonalDataRecords(account.defaultTenantId, account.id, 50).map((record) => ({
      id: record.id,
      sourceLabel: record.sourceLabel,
      schemaName: record.schemaName,
      ingestFormat: record.ingestFormat,
      timestamp: record.timestamp,
    }));

    const exportedAt = timestamp();
    const bundle = {
      account: mapAccount(account),
      exportedAt,
      appealEmail: AUTH_APPEAL_EMAIL,
      tenantId: account.defaultTenantId,
      files,
      personalDataSummary,
      personalDataRecords,
    };

    getDb().prepare(`
      UPDATE auth_accounts
      SET exportConsumedAt = ?, exportAvailable = 0, updatedAt = ?
      WHERE id = ?
    `).run(exportedAt, exportedAt, account.id);

    writeAudit(account.id, account.id, 'BANNED_EXPORT_CONSUMED', {
      exportedAt,
      fileCount: files.length,
      personalDataRecordCount: personalDataRecords.length,
    });

    return {
      exportAllowed: true,
      exportConsumed: true,
      bundle,
    };
  });
}

export function resetAuthState(): void {
  withFailClosed('resetAuthState', () => {
    const db = getDb();
    db.exec('DELETE FROM auth_login_controls');
    db.exec('DELETE FROM auth_sessions');
    db.exec('DELETE FROM auth_audit_events');
    db.exec('DELETE FROM auth_accounts');
  });
}
