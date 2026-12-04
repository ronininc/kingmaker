// CHROME SESSION IMPORT ([[tss-login-portal-connector-doctrine]], operator decision 2026-09-03).
//
// The operator asked: stop making me sign in again inside Solomon's browser when I am
// ALREADY signed in in my real Chrome. Of the three ways to do that, the operator chose
// IMPORT-SESSION-ONCE: snapshot the logins that already live in the operator's real Chrome
// profile into Solomon's own per-provider persistent profile, on demand.
//
// WHY this shape and not "drive the real Chrome profile":
//   - The real profile is LOCKED (SingletonLock) while Chrome is running, and the operator
//     keeps Chrome open. Pointing Playwright at the live profile would fail or corrupt it.
//   - Driving the real profile forfeits the Patchright anti-bot-detection path the runtime
//     deliberately prefers for Clover/Shopify sign-ins.
//   Reading the operator's cookies out of a COPY of the Cookies DB and INJECTING them into
//   Solomon's own profile sidesteps both: Chrome stays open, the automation still runs on
//   Patchright, and the operator's existing session carries over so the portal comes up
//   already authenticated instead of asking them to log in again.
//
// SECURITY POSTURE:
//   - macOS only for now (the decryption is keychain-specific). Other OSes return a clear
//     unsupported result rather than a wrong one.
//   - The AES key comes from the operator's own login keychain ("Chrome Safe Storage"); the
//     first read prompts macOS for the operator's explicit approval. Solomon never stores the
//     key and never logs a decrypted cookie value.
//   - LEAST PRIVILEGE: only cookies whose host belongs to the provider being signed into are
//     ever decrypted — never the operator's whole cookie jar.
//   - The real Cookies DB is never opened in place (it is WAL-locked by the running Chrome and
//     must not be mutated); a copy is read read-only and deleted immediately after.

import { execFileSync } from 'node:child_process';
import { pbkdf2Sync, createDecipheriv, createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir, platform } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** A cookie in Playwright `context.addCookies()` shape. */
export interface ImportedCookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  expires: number; // unix seconds, or -1 for a session cookie
  sameSite: 'Strict' | 'Lax' | 'None';
}

export interface ChromeSessionImportResult {
  ok: boolean;
  imported: number;
  cookies: ImportedCookie[];
  domainScope: string;
  profile: string;
  /** Machine-readable reason, safe to log/audit. Never contains a cookie value. */
  reason: string;
}

// ── platform + profile location ────────────────────────────────────────────────
export function chromeSessionImportSupported(): boolean {
  return platform() === 'darwin';
}

/** The operator's Chrome "User Data" root. Override with SOLOMON_CHROME_USER_DATA_DIR. */
export function chromeUserDataDir(): string {
  const override = String(process.env.SOLOMON_CHROME_USER_DATA_DIR ?? '').trim();
  if (override) return override;
  return join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome');
}

/** Which profile inside the User Data root ('Default', 'Profile 1', …). Override with
 *  SOLOMON_CHROME_PROFILE, or pass per-call. Defaults to the operator's Default profile. */
export function chromeProfileName(explicit?: string): string {
  const chosen = String(explicit ?? process.env.SOLOMON_CHROME_PROFILE ?? '').trim();
  return chosen || 'Default';
}

function cookiesDbPath(profile: string): string {
  // SEC (low): the profile is joined into a filesystem path. A Chrome profile is a single
  // directory name ('Default', 'Profile 1') — never a path. Reject separators, traversal and
  // NUL so a crafted profile can never escape the Chrome User Data root to read an arbitrary
  // '.../Cookies' SQLite file (defense-in-depth; callers pass provider/tenant-derived values).
  const name = String(profile);
  if (name === '' || name.includes('/') || name.includes('\\') || name.includes('..') || name.includes('\0')) {
    throw new Error(`FAIL_CLOSED: invalid Chrome profile "${profile}".`);
  }
  // Newer Chrome moved Cookies under a Network/ subdir; older kept it at the profile root.
  const base = join(chromeUserDataDir(), name);
  const nested = join(base, 'Network', 'Cookies');
  if (existsSync(nested)) return nested;
  return join(base, 'Cookies');
}

// ── the Safe Storage key (macOS keychain) ──────────────────────────────────────
let _cachedKey: Buffer | null = null;
/**
 * Derive the AES-128 key Chrome uses for cookie encryption on macOS. The base secret is a
 * random password Chrome stored in the login keychain under "Chrome Safe Storage"; reading it
 * prompts the operator for approval the first time. Chrome then PBKDF2-derives the AES key with
 * a FIXED salt/iteration count (public constants, not secrets). Cached for the process so a
 * single import never prompts twice. Throws with a named reason the caller turns into ok:false.
 */
function safeStorageKey(): Buffer {
  if (_cachedKey) return _cachedKey;
  let secret: string;
  try {
    secret = execFileSync('security', ['find-generic-password', '-w', '-s', 'Chrome Safe Storage', '-a', 'Chrome'], {
      encoding: 'utf8',
      timeout: 20_000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch (error) {
    // Non-zero exit = the operator denied the keychain prompt, or the item is absent.
    throw new Error(`keychain_denied:${(error as Error).message.split('\n')[0].slice(0, 80)}`);
  }
  if (!secret) throw new Error('keychain_empty');
  // Chrome's fixed KDF parameters on macOS: salt "saltysalt", 1003 iterations, 16-byte AES-128.
  _cachedKey = pbkdf2Sync(secret, 'saltysalt', 1003, 16, 'sha1');
  return _cachedKey;
}

/** Reset the cached key (tests, or after a keychain change). */
export function __resetChromeKeyCacheForTests(): void { _cachedKey = null; }
/** Inject a known key so the full import path can be proven hermetically WITHOUT the keychain. */
export function __setSafeStorageKeyForTests(key: Buffer | null): void { _cachedKey = key; }

// ── cookie value decryption ────────────────────────────────────────────────────
const AES_IV = Buffer.alloc(16, 0x20); // Chrome uses 16 space bytes as the IV.

function hasControlBytes(buf: Buffer): boolean {
  for (const b of buf) { if (b < 0x09 || (b > 0x0d && b < 0x20)) return true; }
  return false;
}

/** What the caller knows about where the cookie came from — makes the M127+ prefix decision deterministic. */
export interface ChromeCookieDecryptOptions {
  /** The row's `host_key`. Chrome's prefix is exactly SHA256(host_key). */
  hostKey?: string;
  /** The Cookies DB `meta` table's `version`. Version 24+ (Chrome M127+) prefixes EVERY encrypted value. */
  dbVersion?: number;
}

/** The first Cookies DB schema version whose encrypted values carry the 32-byte SHA256(host_key) prefix. */
export const CHROME_COOKIE_HASH_PREFIX_DB_VERSION = 24;

/**
 * Decrypt one Chrome cookie's `encrypted_value`. Handles the v10/v11 macOS scheme and the
 * Chrome ≥ M127 change (Cookies DB version 24) that prepends a 32-byte SHA256(host_key) to the
 * plaintext. The prefix decision is DETERMINISTIC whenever the caller knows the source:
 *   1. `dbVersion` known → strip iff dbVersion >= 24 (Chrome prefixes every value from then on);
 *   2. else `hostKey` known and the first 32 bytes equal SHA256(hostKey) → strip;
 *   3. else (a legacy call with neither) the old heuristic: strip when the 32-byte head carries a
 *      control byte a real cookie value never does. That heuristic misses the ~3% of hashes with
 *      no control byte — ~1 in 30 imported cookies silently kept 32 garbage bytes — so the import
 *      path always passes both.
 * Returns '' on any failure so one bad cookie never aborts the whole import. EXPORTED for unit
 * tests — it is pure given (buffer, key, opts).
 */
export function decryptChromeCookieValue(encrypted: Buffer, key: Buffer, opts: ChromeCookieDecryptOptions = {}): string {
  if (!encrypted || encrypted.length === 0) return '';
  const prefix = encrypted.subarray(0, 3).toString('latin1');
  if (prefix !== 'v10' && prefix !== 'v11') {
    // Legacy/plaintext (no version tag) — Chrome stored the value unencrypted.
    return encrypted.toString('utf8');
  }
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, AES_IV);
    decipher.setAutoPadding(true);
    let plain = Buffer.concat([decipher.update(encrypted.subarray(3)), decipher.final()]);
    if (hasHostHashPrefix(plain, opts)) plain = plain.subarray(32);
    return plain.toString('utf8');
  } catch {
    return '';
  }
}

function hasHostHashPrefix(plain: Buffer, opts: ChromeCookieDecryptOptions): boolean {
  const dbVersion = Number(opts.dbVersion);
  if (opts.dbVersion !== undefined && Number.isFinite(dbVersion)) {
    return dbVersion >= CHROME_COOKIE_HASH_PREFIX_DB_VERSION && plain.length >= 32;
  }
  if (typeof opts.hostKey === 'string' && plain.length >= 32
    && plain.subarray(0, 32).equals(createHash('sha256').update(opts.hostKey, 'utf8').digest())) {
    return true;
  }
  // Legacy heuristic (no version known and no hash match).
  return plain.length > 32 && hasControlBytes(plain.subarray(0, 32));
}

/** The Cookies DB schema version from its `meta` table, or undefined when it cannot be read. */
function cookiesDbVersion(db: DatabaseSync): number | undefined {
  try {
    const row = db.prepare("SELECT value FROM meta WHERE key = 'version'").get() as { value?: unknown } | undefined;
    const version = Number(row?.value);
    return row && Number.isFinite(version) ? version : undefined;
  } catch {
    return undefined; // no meta table (not a Chrome-written DB)
  }
}

// ── host scoping ────────────────────────────────────────────────────────────────
/** eTLD+1 for the common cases (connectors are overwhelmingly .com). A tiny known-suffix guard
 *  keeps two-level public suffixes (co.uk, com.au, …) from collapsing to the suffix itself. */
export function registrableDomain(host: string): string {
  const clean = String(host || '').replace(/^\.+/, '').toLowerCase().trim();
  const labels = clean.split('.').filter(Boolean);
  if (labels.length <= 2) return clean;
  const twoLevelSuffix = /^(co|com|org|net|gov|edu|ac)\.[a-z]{2}$/;
  const lastTwo = labels.slice(-2).join('.');
  if (twoLevelSuffix.test(lastTwo)) return labels.slice(-3).join('.');
  return lastTwo;
}

function hostMatchesScope(hostKey: string, registrable: string): boolean {
  const h = String(hostKey || '').replace(/^\.+/, '').toLowerCase();
  return h === registrable || h.endsWith('.' + registrable);
}

function mapSameSite(v: number): 'Strict' | 'Lax' | 'None' {
  // Chrome stores samesite as -1 unspecified, 0 none, 1 lax, 2 strict.
  if (v === 2) return 'Strict';
  if (v === 0) return 'None';
  return 'Lax';
}

function chromeExpiryToUnix(expiresUtc: number): number {
  // Chrome expires_utc is microseconds since 1601-01-01; 0 = session cookie.
  if (!expiresUtc || expiresUtc <= 0) return -1;
  return Math.floor(expiresUtc / 1_000_000 - 11_644_473_600);
}

// ── the import ───────────────────────────────────────────────────────────────────
/**
 * Read the operator's real Chrome cookies for ONE provider's domain and return them ready for
 * `context.addCookies()`. Never throws — every failure becomes ok:false with a named reason.
 * `domainOrHost` may be a bare host (business.google.com) or registrable domain (google.com);
 * cookies for that registrable domain and its subdomains are imported, nothing else.
 */
export function importChromeCookiesForDomain(domainOrHost: string, opts?: { profile?: string }): ChromeSessionImportResult {
  const profile = chromeProfileName(opts?.profile);
  const registrable = registrableDomain(domainOrHost);
  const base: Omit<ChromeSessionImportResult, 'ok' | 'reason'> = { imported: 0, cookies: [], domainScope: registrable, profile };

  if (!chromeSessionImportSupported()) {
    return { ...base, ok: false, reason: `unsupported_platform:${platform()}` };
  }
  const dbPath = cookiesDbPath(profile);
  if (!existsSync(dbPath)) {
    return { ...base, ok: false, reason: 'chrome_cookies_not_found' };
  }

  // Copy the WAL-locked DB (plus its -wal/-shm sidecars for a consistent read) so the running
  // Chrome is never touched. Read the copy read-only, then delete the whole temp dir.
  let tmp: string | null = null;
  let db: DatabaseSync | null = null;
  try {
    tmp = mkdtempSync(join(tmpdir(), 'solomon-chrome-cookies-'));
    const copyTarget = join(tmp, 'Cookies');
    copyFileSync(dbPath, copyTarget);
    for (const sidecar of ['-wal', '-shm']) {
      if (existsSync(dbPath + sidecar)) { try { copyFileSync(dbPath + sidecar, copyTarget + sidecar); } catch { /* sidecar optional */ } }
    }

    let key: Buffer;
    try { key = safeStorageKey(); } catch (error) { return { ...base, ok: false, reason: (error as Error).message }; }

    db = new DatabaseSync(copyTarget, { readOnly: true });
    // expires_utc is microseconds since 1601-01-01; for any dated cookie the 1601-epoch offset alone
    // (~1.16e16) exceeds Number.MAX_SAFE_INTEGER, and node:sqlite THROWS rather than return an integer
    // it cannot represent exactly. Read it as TEXT and parse — the /1e6 conversion lands it back in the
    // safe range with sub-second precision, which is all a cookie expiry needs.
    const rows = db.prepare(
      'SELECT host_key, name, encrypted_value, value, path, is_secure, is_httponly, CAST(expires_utc AS TEXT) AS expires_utc, samesite FROM cookies',
    ).all() as Array<Record<string, unknown>>;

    const dbVersion = cookiesDbVersion(db);
    const cookies: ImportedCookie[] = [];
    for (const row of rows) {
      const host = String(row.host_key ?? '');
      if (!hostMatchesScope(host, registrable)) continue;
      const enc = row.encrypted_value as Uint8Array | Buffer | null;
      const encBuf = enc ? Buffer.from(enc as Uint8Array) : Buffer.alloc(0);
      let value = decryptChromeCookieValue(encBuf, key, { hostKey: host, dbVersion });
      if (!value && typeof row.value === 'string' && row.value) value = row.value; // plaintext fallback
      if (!value) continue; // undecryptable/empty — skip, never guess
      cookies.push({
        name: String(row.name ?? ''),
        value,
        domain: host, // Chrome host_key already carries the leading dot where appropriate
        path: String(row.path ?? '/') || '/',
        secure: Number(row.is_secure ?? 0) === 1,
        httpOnly: Number(row.is_httponly ?? 0) === 1,
        expires: chromeExpiryToUnix(Number(row.expires_utc ?? 0)),
        sameSite: mapSameSite(Number(row.samesite ?? -1)),
      });
    }
    return { ...base, ok: true, imported: cookies.length, cookies, reason: cookies.length ? 'imported' : 'no_cookies_for_domain' };
  } catch (error) {
    return { ...base, ok: false, reason: `read_failed:${(error as Error).message.slice(0, 80)}` };
  } finally {
    try { db?.close(); } catch { /* already closed */ }
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
}

/**
 * Count-only probe: how many cookies the operator's Chrome holds for a domain, WITHOUT
 * decrypting any value or touching the keychain. Used to report viability ("42 cookies found
 * for google.com — import?") and to verify the DB read path in isolation. Never throws.
 */
export function probeChromeCookieCount(domainOrHost: string, opts?: { profile?: string }): { ok: boolean; count: number; domainScope: string; profile: string; reason: string } {
  const profile = chromeProfileName(opts?.profile);
  const registrable = registrableDomain(domainOrHost);
  if (!chromeSessionImportSupported()) return { ok: false, count: 0, domainScope: registrable, profile, reason: `unsupported_platform:${platform()}` };
  const dbPath = cookiesDbPath(profile);
  if (!existsSync(dbPath)) return { ok: false, count: 0, domainScope: registrable, profile, reason: 'chrome_cookies_not_found' };
  let tmp: string | null = null;
  let db: DatabaseSync | null = null;
  try {
    tmp = mkdtempSync(join(tmpdir(), 'solomon-chrome-probe-'));
    const copyTarget = join(tmp, 'Cookies');
    copyFileSync(dbPath, copyTarget);
    for (const sidecar of ['-wal', '-shm']) {
      if (existsSync(dbPath + sidecar)) { try { copyFileSync(dbPath + sidecar, copyTarget + sidecar); } catch { /* optional */ } }
    }
    db = new DatabaseSync(copyTarget, { readOnly: true });
    const rows = db.prepare('SELECT host_key FROM cookies').all() as Array<Record<string, unknown>>;
    let count = 0;
    for (const row of rows) { if (hostMatchesScope(String(row.host_key ?? ''), registrable)) count += 1; }
    return { ok: true, count, domainScope: registrable, profile, reason: count ? 'ok' : 'no_cookies_for_domain' };
  } catch (error) {
    return { ok: false, count: 0, domainScope: registrable, profile, reason: `read_failed:${(error as Error).message.slice(0, 80)}` };
  } finally {
    try { db?.close(); } catch { /* already closed */ }
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* best effort */ } }
  }
}

/**
 * The hosts this Chrome profile holds cookies for — HOSTS ONLY (no names, no values, nothing decrypted). What
 * "which CRM am I signed into?" reads (crm-key-connect.ts). Reads a temp copy; [] when Chrome is not here.
 */
export function chromeSignedInHosts(opts?: { profile?: string }): string[] {
  let tmp: string | null = null;
  let db: DatabaseSync | null = null;
  try {
    const dbPath = cookiesDbPath(chromeProfileName(opts?.profile));
    if (!existsSync(dbPath)) return [];
    tmp = mkdtempSync(join(tmpdir(), 'solomon-chrome-hosts-'));
    const copy = join(tmp, 'Cookies');
    copyFileSync(dbPath, copy);
    for (const s of ['-wal', '-shm']) if (existsSync(dbPath + s)) { try { copyFileSync(dbPath + s, copy + s); } catch { /* optional */ } }
    db = new DatabaseSync(copy, { readOnly: true });
    const rows = db.prepare('SELECT DISTINCT host_key FROM cookies').all() as Array<{ host_key: unknown }>;
    return [...new Set(rows.map((r) => String(r.host_key ?? '').replace(/^\./, '').toLowerCase()).filter(Boolean))];
  } catch {
    return [];
  } finally {
    try { db?.close(); } catch { /* closed */ }
    if (tmp) { try { rmSync(tmp, { recursive: true, force: true }); } catch { /* temp */ } }
  }
}
