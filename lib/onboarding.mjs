// lib/onboarding.mjs — owner email verification, password setup, and local session.
// Stores only salted hashes. Plaintext codes and passwords never touch disk or logs.
// Nothing in Kingmaker needs the account, so the sign-in never stands in the way: `later` remembers who said “Not now”.
import { createHash, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);

export const CODE_TTL_MS = 10 * 60 * 1000;
export const SETUP_TTL_MS = 15 * 60 * 1000;
export const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const MAX_ATTEMPTS = 5;
export const RESEND_COOLDOWN_MS = 60 * 1000;
export const PASSWORD_MIN = 12;
export const SCRYPT = Object.freeze({ N: 16384, r: 8, p: 1, keylen: 64 });

export const accountPath = (state) => join(state, 'onboarding-account.json');

const EMAIL_RE = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;

export function normalizeEmail(value) {
  return String(value ?? '').trim().toLowerCase();
}

export function validateEmail(value) {
  const email = normalizeEmail(value);
  if (!email || email.length > 254 || !EMAIL_RE.test(email) || email.includes('..')) return null;
  return email;
}

export function generateVerificationCode() {
  return String(randomInt(100000, 1000000));
}

export function hashWithSalt(value, salt = randomBytes(16).toString('hex')) {
  const hash = createHash('sha256').update(String(salt)).update(':').update(String(value)).digest('hex');
  return { salt, hash };
}

export function safeEqualHex(a, b) {
  try {
    const x = Buffer.from(String(a), 'hex');
    const y = Buffer.from(String(b), 'hex');
    if (x.length === 0 || x.length !== y.length) return false;
    return timingSafeEqual(x, y);
  } catch {
    return false;
  }
}

export function verifySaltedHash(value, salt, hash) {
  if (!salt || !hash) return false;
  const next = hashWithSalt(value, salt);
  return safeEqualHex(next.hash, hash);
}

export function validatePassword(password) {
  const p = String(password ?? '');
  if (p.length < PASSWORD_MIN) return { ok: false, error: 'PASSWORD_TOO_SHORT' };
  if (p.length > 256) return { ok: false, error: 'PASSWORD_TOO_LONG' };
  return { ok: true };
}

export async function hashPassword(password, salt = randomBytes(16).toString('hex')) {
  const key = await scrypt(String(password), salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return { salt, hash: Buffer.from(key).toString('hex'), algo: 'scrypt', N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p };
}

export async function verifyPassword(password, record) {
  if (!record?.salt || !record?.hash) return false;
  const key = await scrypt(String(password), record.salt, SCRYPT.keylen, {
    N: record.N || SCRYPT.N, r: record.r || SCRYPT.r, p: record.p || SCRYPT.p,
  });
  return safeEqualHex(Buffer.from(key).toString('hex'), record.hash);
}

function emptyStore() {
  return { account: null, pending: null, setup: null, sessions: [], later: null };
}

export function readStore(state) {
  try {
    const raw = JSON.parse(readFileSync(accountPath(state), 'utf8'));
    return {
      account: raw.account && typeof raw.account === 'object' ? raw.account : null,
      pending: raw.pending && typeof raw.pending === 'object' ? raw.pending : null,
      setup: raw.setup && typeof raw.setup === 'object' ? raw.setup : null,
      sessions: Array.isArray(raw.sessions) ? raw.sessions : [],
      later: raw.later && typeof raw.later === 'object' ? raw.later : null,
    };
  } catch {
    return emptyStore();
  }
}

export function writeStore(state, store) {
  mkdirSync(state, { recursive: true });
  const file = accountPath(state);
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(store)}\n`, { mode: 0o600 });
  renameSync(tmp, file);
  try { chmodSync(file, 0o600); } catch { /* best effort */ }
  return store;
}

function pruneSessions(store, now) {
  store.sessions = (store.sessions || []).filter((s) => s && s.expiresAt > now).slice(-8);
}

export function sessionFromToken(store, token, now = Date.now()) {
  if (!token || typeof token !== 'string' || token.length < 32) return null;
  const hashed = hashWithSalt(token, 'session').hash;
  pruneSessions(store, now);
  return store.sessions.find((s) => s.expiresAt > now && safeEqualHex(s.tokenHash, hashed)) || null;
}

export function issueSession(store, now = Date.now()) {
  const token = randomBytes(32).toString('base64url');
  pruneSessions(store, now);
  store.sessions.push({ tokenHash: hashWithSalt(token, 'session').hash, createdAt: now, expiresAt: now + SESSION_TTL_MS });
  return token;
}

export function onboardingStatus(state, { token = null, now = Date.now(), transport = null, skip = false } = {}) {
  const store = readStore(state);
  const session = sessionFromToken(store, token, now);
  const complete = Boolean(store.account?.email && store.account?.passwordHash);
  const needed = skip ? false : !complete;
  let step = 'email';
  if (complete && session) step = 'done';
  else if (complete) step = 'login';
  else if (store.setup && store.setup.expiresAt > now) step = 'password';
  else if (store.pending && store.pending.expiresAt > now) step = 'code';
  return {
    ok: true,
    needed,
    complete,
    authenticated: Boolean(session),
    skipped: skip === true,
    step,
    email: store.account?.email || store.pending?.email || null,
    transport: transport?.mode || null,
    liveMail: transport?.live === true,
  };
}

export function requestCode(state, emailInput, { now = Date.now(), code = generateVerificationCode() } = {}) {
  const email = validateEmail(emailInput);
  if (!email) return { ok: false, error: 'INVALID_EMAIL', status: 400 };
  const store = readStore(state);
  if (store.account?.passwordHash) return { ok: false, error: 'ACCOUNT_EXISTS', status: 409 };
  if (store.pending?.lastSentAt && now - store.pending.lastSentAt < RESEND_COOLDOWN_MS && store.pending.email === email) {
    const waitMs = RESEND_COOLDOWN_MS - (now - store.pending.lastSentAt);
    return { ok: false, error: 'RESEND_COOLDOWN', status: 429, retryAfterMs: waitMs };
  }
  const hashed = hashWithSalt(code);
  store.pending = {
    email, salt: hashed.salt, hash: hashed.hash,
    expiresAt: now + CODE_TTL_MS, attempts: 0, lastSentAt: now,
  };
  store.setup = null;
  writeStore(state, store);
  return { ok: true, email, expiresAt: store.pending.expiresAt, cooldownMs: RESEND_COOLDOWN_MS, code };
}

export function verifyCode(state, emailInput, codeInput, { now = Date.now() } = {}) {
  const email = validateEmail(emailInput);
  const code = String(codeInput ?? '').trim();
  if (!email) return { ok: false, error: 'INVALID_EMAIL', status: 400 };
  if (!/^\d{6}$/.test(code)) return { ok: false, error: 'INVALID_CODE', status: 400 };
  const store = readStore(state);
  const pending = store.pending;
  if (!pending || pending.email !== email) return { ok: false, error: 'NO_PENDING_CODE', status: 400 };
  if (pending.expiresAt <= now) {
    store.pending = null;
    writeStore(state, store);
    return { ok: false, error: 'CODE_EXPIRED', status: 400 };
  }
  if (pending.attempts >= MAX_ATTEMPTS) {
    store.pending = null;
    writeStore(state, store);
    return { ok: false, error: 'CODE_LOCKED', status: 423 };
  }
  const match = verifySaltedHash(code, pending.salt, pending.hash);
  if (!match) {
    pending.attempts += 1;
    if (pending.attempts >= MAX_ATTEMPTS) {
      store.pending = null;
      writeStore(state, store);
      return { ok: false, error: 'CODE_LOCKED', status: 423, attemptsLeft: 0 };
    }
    writeStore(state, store);
    return { ok: false, error: 'CODE_MISMATCH', status: 401, attemptsLeft: MAX_ATTEMPTS - pending.attempts };
  }
  const setupToken = randomBytes(32).toString('base64url');
  store.pending = null;
  store.setup = { email, tokenHash: hashWithSalt(setupToken, 'setup').hash, expiresAt: now + SETUP_TTL_MS };
  writeStore(state, store);
  return { ok: true, email, setupToken, expiresAt: store.setup.expiresAt };
}

export async function setPassword(state, { setupToken, password, now = Date.now() } = {}) {
  const check = validatePassword(password);
  if (!check.ok) return { ok: false, error: check.error, status: 400 };
  const store = readStore(state);
  if (store.account?.passwordHash) return { ok: false, error: 'ACCOUNT_EXISTS', status: 409 };
  const setup = store.setup;
  if (!setup || !setupToken) return { ok: false, error: 'SETUP_TOKEN_REQUIRED', status: 401 };
  if (setup.expiresAt <= now) {
    store.setup = null;
    writeStore(state, store);
    return { ok: false, error: 'SETUP_TOKEN_EXPIRED', status: 401 };
  }
  if (!verifySaltedHash(setupToken, 'setup', setup.tokenHash)) return { ok: false, error: 'SETUP_TOKEN_INVALID', status: 401 };
  const pw = await hashPassword(password);
  store.account = {
    email: setup.email,
    passwordSalt: pw.salt,
    passwordHash: pw.hash,
    algo: pw.algo, N: pw.N, r: pw.r, p: pw.p,
    createdAt: now,
  };
  store.setup = null;
  store.pending = null;
  const sessionToken = issueSession(store, now);
  writeStore(state, store);
  return { ok: true, email: store.account.email, sessionToken, expiresAt: now + SESSION_TTL_MS };
}

export async function login(state, { email: emailInput, password, now = Date.now() } = {}) {
  const email = validateEmail(emailInput);
  if (!email) return { ok: false, error: 'INVALID_EMAIL', status: 400 };
  const store = readStore(state);
  const account = store.account;
  const dummy = { salt: '00'.repeat(16), hash: '00'.repeat(64) };
  const record = account?.email === email
    ? { salt: account.passwordSalt, hash: account.passwordHash, N: account.N, r: account.r, p: account.p }
    : dummy;
  const match = await verifyPassword(password ?? '', record);
  if (!account || account.email !== email || !match) return { ok: false, error: 'LOGIN_FAILED', status: 401 };
  const sessionToken = issueSession(store, now);
  writeStore(state, store);
  return { ok: true, email, sessionToken, expiresAt: now + SESSION_TTL_MS };
}

export function logout(state, token, { now = Date.now() } = {}) {
  const store = readStore(state);
  if (token) {
    const hashed = hashWithSalt(token, 'session').hash;
    store.sessions = store.sessions.filter((s) => !safeEqualHex(s.tokenHash, hashed));
  } else {
    store.sessions = [];
  }
  pruneSessions(store, now);
  writeStore(state, store);
  return { ok: true };
}

/**
 * Called by a start before it writes anything: the first one that finds no record of the sign-in makes it. A data folder
 * that was in use by then belongs to someone who works here without a sign-in (an installed 4.6.3 that updated itself),
 * so for them it never comes up by itself.
 */
export function meetOnboarding({ state, logs }, now = Date.now()) {
  if (existsSync(accountPath(state))) return;
  const used = [join(state, 'firstrun.json'), join(state, 'chats.json'), join(logs, 'voice.log')].some((f) => existsSync(f));
  try { writeStore(state, { ...emptyStore(), later: used ? { how: 'already in use', at: now } : null }); } catch { /* no record: onboardingDue says no */ }
}

/** “Not now”: kept in the data folder for good, so neither a restart nor an update brings the sign-in back by itself. */
export function declineOnboarding(state, now = Date.now()) {
  return writeStore(state, { ...readStore(state), later: { how: 'not now', at: now } });
}

/** May the sign-in come up by itself? Not once it is finished or declined, and not without a record that can be read. */
export function onboardingDue(state) {
  try { const store = JSON.parse(readFileSync(accountPath(state), 'utf8')); return !store.account && !store.later; }
  catch { return false; }
}

export function accountExists(state) {
  return existsSync(accountPath(state)) && Boolean(readStore(state).account?.passwordHash);
}
