// CHROME SESSION IMPORT — proves the import-session-once mechanism the operator chose (2026-09-03):
// snapshot the operator's existing Chrome logins into Solomon's own profile so a connector portal
// comes up already authenticated instead of asking them to sign in again.
//
// Hermetic and deterministic: it builds a Chrome-shaped Cookies SQLite DB in a temp dir, encrypts
// values exactly as Chrome does on macOS (v10 AES-128-CBC, space IV, optional M127+ 32-byte hash
// prefix), injects a KNOWN key via the test seam (never touches the real keychain), and proves the
// full path: DB copy+read -> decrypt -> Playwright cookie shape -> LEAST-PRIVILEGE domain scoping.
import { createCipheriv, createHash, pbkdf2Sync, randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  decryptChromeCookieValue, registrableDomain, importChromeCookiesForDomain, probeChromeCookieCount,
  chromeSessionImportSupported, __setSafeStorageKeyForTests, __resetChromeKeyCacheForTests,
} from '../../server/src/runtime/chrome-session-import.js';
import { createResultsHarness } from '../meta-governance/setup.js';

const h = createResultsHarness('CHROME SESSION IMPORT (import-session-once)');
h.start();

// ── crypto: exercise the exact decrypt path with a known key ──────────────────────
const AES_IV = Buffer.alloc(16, 0x20);
const KEY = pbkdf2Sync('hermetic-safe-storage-secret', 'saltysalt', 1003, 16, 'sha1');
// Chrome M127+ prefixes SHA256(host_key). The prefix is fixed per host (never random), so every check is deterministic;
// a random prefix made the legacy-heuristic check fail whenever its 32 bytes happened to hold no control byte (~1.4%).
const PREFIX_HOST = '.google.com';
const HOST_PREFIX = createHash('sha256').update(PREFIX_HOST, 'utf8').digest();
function encV10(plaintext: string, withHashPrefix: boolean | Buffer = false): Buffer {
  const c = createCipheriv('aes-128-cbc', KEY, AES_IV);
  const prefix = withHashPrefix === true ? HOST_PREFIX : withHashPrefix || null;
  const body = prefix ? Buffer.concat([prefix, Buffer.from(plaintext)]) : Buffer.from(plaintext);
  return Buffer.concat([Buffer.from('v10'), c.update(body), c.final()]);
}

h.check('registrableDomain business.google.com', registrableDomain('business.google.com') === 'google.com', 'admin host folds to eTLD+1');
h.check('registrableDomain sandbox.dev.clover.com', registrableDomain('sandbox.dev.clover.com') === 'clover.com', 'multi-label host folds');
h.check('registrableDomain example.co.uk', registrableDomain('shop.example.co.uk') === 'example.co.uk', 'two-level public suffix preserved');

h.check('decrypt v10 roundtrip', decryptChromeCookieValue(encV10('SID=abc123'), KEY) === 'SID=abc123', 'plain v10');
h.check('decrypt M127+ 32-byte prefix stripped', decryptChromeCookieValue(encV10('HSID=xyz==-_', true), KEY, { hostKey: PREFIX_HOST }) === 'HSID=xyz==-_', 'sha256(host) prefix removed (host_key known, the import path)');
h.check('decrypt M127+ prefix stripped by DB version', decryptChromeCookieValue(encV10('HSID=xyz==-_', true), KEY, { dbVersion: 24 }) === 'HSID=xyz==-_', 'Cookies DB v24+ prefixes every value');
// Legacy call (neither host nor DB version): the control-byte heuristic, on a fixed prefix that carries one.
const LEGACY_PREFIX = Buffer.concat([Buffer.from([0x00]), HOST_PREFIX.subarray(1)]);
h.check('decrypt M127+ prefix stripped by the legacy heuristic', decryptChromeCookieValue(encV10('HSID=xyz==-_', LEGACY_PREFIX), KEY) === 'HSID=xyz==-_', 'a 32-byte head with a control byte is stripped');
h.check('decrypt v11 prefix', decryptChromeCookieValue(Buffer.concat([Buffer.from('v11'), encV10('a=1').subarray(3)]), KEY) === 'a=1', 'v11 decrypts');
h.check('decrypt legacy plaintext', decryptChromeCookieValue(Buffer.from('raw'), KEY) === 'raw', 'no version tag passes through');
h.check('decrypt empty', decryptChromeCookieValue(Buffer.alloc(0), KEY) === '', 'empty -> empty');
h.check('decrypt wrong key no-throw', decryptChromeCookieValue(encV10('secret'), randomBytes(16)) === '', 'garbage key -> empty, never throws');
h.check('decrypt short value not mis-stripped', decryptChromeCookieValue(encV10('ok'), KEY) === 'ok', 'short printable value survives');

// ── hermetic Cookies DB: prove read + decrypt + shape + scoping without a real keychain ──
const root = mkdtempSync(join(tmpdir(), 'solomon-chrome-import-test-'));
const profileDir = join(root, 'Default');
mkdirSync(profileDir, { recursive: true });
const cookiesPath = join(profileDir, 'Cookies');
const db = new DatabaseSync(cookiesPath);
db.exec('CREATE TABLE cookies (host_key TEXT, name TEXT, encrypted_value BLOB, value TEXT, path TEXT, is_secure INTEGER, is_httponly INTEGER, expires_utc INTEGER, samesite INTEGER)');
const ins = db.prepare('INSERT INTO cookies (host_key,name,encrypted_value,value,path,is_secure,is_httponly,expires_utc,samesite) VALUES (?,?,?,?,?,?,?,?,?)');
// A future expiry in Chrome epoch (microseconds since 1601-01-01).
const futureChromeUtc = (Math.floor(Date.now() / 1000) + 11_644_473_600 + 3600) * 1_000_000;
ins.run('.google.com', 'SID', encV10('sid-secret', true), '', '/', 1, 1, futureChromeUtc, 2);          // secure, httpOnly, Strict
ins.run('accounts.google.com', 'HSID', encV10('hsid-secret'), '', '/', 1, 0, 0, 1);                     // session cookie (expires 0), Lax
ins.run('notgoogle.com', 'EVIL', encV10('should-not-leak'), '', '/', 0, 0, 0, 0);                        // suffix-collision decoy
ins.run('evil.com', 'OTHER', encV10('other-domain'), '', '/', 0, 0, 0, 0);                               // different domain
db.close();

class SkipDbProof extends Error {}
const prevUserData = process.env.SOLOMON_CHROME_USER_DATA_DIR;
process.env.SOLOMON_CHROME_USER_DATA_DIR = root;
__resetChromeKeyCacheForTests();
__setSafeStorageKeyForTests(KEY);

// The import reads the macOS login keychain + Chrome's macOS profile, so the runtime supports it on
// darwin only. Elsewhere, prove it FAILS CLOSED (no cookie read, no import) and SKIP the DB proof
// honestly rather than asserting a macOS-only path on a host that cannot run it.
let skipReason: string | null = null;
try {
  if (!chromeSessionImportSupported()) {
    const probe = probeChromeCookieCount('google.com');
    h.check('non-macOS probe fails closed', probe.ok === false && probe.count === 0 && probe.reason.startsWith('unsupported_platform:'), `reason=${probe.reason}`);
    const result = importChromeCookiesForDomain('business.google.com');
    h.check('non-macOS import fails closed', result.ok === false && result.imported === 0 && result.cookies.length === 0 && result.reason.startsWith('unsupported_platform:'), `reason=${result.reason}`);
    skipReason = `host is ${process.platform}, not macOS — the Cookies DB read/decrypt/scope/shape proof needs the macOS runtime path`;
    throw new SkipDbProof();
  }
  h.check('platform supported (darwin test host)', chromeSessionImportSupported() === true, 'this proof runs on macOS');

  const probe = probeChromeCookieCount('google.com');
  h.check('probe counts scoped cookies only', probe.ok && probe.count === 2, `count=${probe.count} (want 2: .google.com + accounts.google.com), reason=${probe.reason}`);

  const result = importChromeCookiesForDomain('business.google.com');
  h.check('import ok', result.ok === true, `reason=${result.reason}`);
  h.check('import scoped to google.com only', result.imported === 2, `imported=${result.imported} (evil.com + notgoogle.com excluded)`);
  const byName = new Map(result.cookies.map((c) => [c.name, c]));
  h.check('decrypted value with 32-byte prefix', byName.get('SID')?.value === 'sid-secret', `SID='${byName.get('SID')?.value}'`);
  h.check('decrypted plain value', byName.get('HSID')?.value === 'hsid-secret', `HSID='${byName.get('HSID')?.value}'`);
  h.check('no foreign-domain cookie leaked', !byName.has('EVIL') && !byName.has('OTHER'), 'suffix-collision + other domain excluded');
  const sid = byName.get('SID');
  h.check('cookie shape: secure/httpOnly/sameSite mapped', sid?.secure === true && sid?.httpOnly === true && sid?.sameSite === 'Strict', `secure=${sid?.secure} httpOnly=${sid?.httpOnly} sameSite=${sid?.sameSite}`);
  h.check('cookie shape: future expiry converted to unix seconds', typeof sid?.expires === 'number' && sid.expires > Math.floor(Date.now() / 1000), `expires=${sid?.expires}`);
  h.check('cookie shape: session cookie expires -1', byName.get('HSID')?.expires === -1, `HSID expires=${byName.get('HSID')?.expires}`);
} catch (error) {
  if (!(error instanceof SkipDbProof)) throw error;
} finally {
  __setSafeStorageKeyForTests(null);
  if (prevUserData === undefined) delete process.env.SOLOMON_CHROME_USER_DATA_DIR; else process.env.SOLOMON_CHROME_USER_DATA_DIR = prevUserData;
  try { rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
}

h.finish();
if (skipReason) {
  console.log(`SKIP chrome-session-import: ${skipReason}`);
  process.exit(2);
}
