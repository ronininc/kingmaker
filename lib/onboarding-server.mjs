// Loopback HTTP surface for owner onboarding. Bound to 127.0.0.1. API responses never include a live code.
import { createServer } from 'node:http';
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  declineOnboarding, login, logout, onboardingDue, onboardingStatus, readStore, requestCode, sessionFromToken, setPassword, verifyCode,
} from './onboarding.mjs';
import { createOnboardingMailer } from './onboarding-mailer.mjs';
import { buildVerificationEmail, buildWelcomeEmail } from './onboarding-welcome.mjs';
import { onboardingPageHtml } from './onboarding-ui.mjs';

export const onboardingServerFile = (state) => join(state, 'onboarding-server.json');
export const onboardingOutboxDir = (state, env = process.env) =>
  String(env.ONBOARDING_OUTBOX_DIR || '').trim() || join(state, 'onboarding-outbox');

const BODY_MAX = 8_000;
const COOKIE = 'km_session';

const MESSAGES = {
  INVALID_EMAIL: 'Enter a valid email address.',
  INVALID_CODE: 'Enter the 6-digit code from your email.',
  ACCOUNT_EXISTS: 'This Mac already has an owner account. Sign in with your password.',
  RESEND_COOLDOWN: 'Wait a moment before requesting another code.',
  NO_PENDING_CODE: 'Request a verification code first.',
  CODE_EXPIRED: 'That code has expired. Request a new one.',
  CODE_LOCKED: 'Too many attempts. Request a new code.',
  CODE_MISMATCH: 'That code did not match.',
  PASSWORD_TOO_SHORT: 'Use at least 12 characters.',
  PASSWORD_TOO_LONG: 'That password is too long.',
  SETUP_TOKEN_REQUIRED: 'Verify your email code before setting a password.',
  SETUP_TOKEN_EXPIRED: 'The setup window expired. Verify a new code.',
  SETUP_TOKEN_INVALID: 'The setup window is no longer valid. Verify a new code.',
  LOGIN_FAILED: 'Email or password did not match.',
  MAIL_FAILED: 'The code could not be sent. Try again later. You can use Kingmaker without signing in.',
  NO_MAIL_SERVICE: 'No code can be sent yet: there is no mail service. You can use Kingmaker without signing in.',
};

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 1) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = '', over = false, bytes = 0;
    req.setEncoding('utf8');
    req.on('data', (c) => {
      if (over) return;
      bytes += Buffer.byteLength(c);
      body += c;
      if (bytes > BODY_MAX) { over = true; reject(Object.assign(new Error('TOO_LARGE'), { status: 413 })); req.destroy(); }
    });
    req.on('end', () => { if (!over) resolve(body); });
    req.on('error', reject);
  });
}

function json(res, status, body, extra = {}) {
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...extra };
  res.writeHead(status, headers);
  res.end(JSON.stringify(body));
}

function html(res, status, body) {
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(body);
}

function cookieHeader(token, maxAgeSec) {
  return `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${maxAgeSec}`;
}

function originAllowed(req, port) {
  const host = String(req.headers.host || '');
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return false;
  const origin = req.headers.origin;
  if (!origin) return true;
  return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
}

function publicError(result) {
  return { ok: false, error: result.error, message: MESSAGES[result.error] || 'Request failed.', ...(result.retryAfterMs ? { retryAfterMs: result.retryAfterMs } : {}), ...(result.attemptsLeft != null ? { attemptsLeft: result.attemptsLeft } : {}) };
}

export function onboardingSkip(env = process.env) {
  return /^(1|true|skip|off)$/i.test(String(env.KINGMAKER_ONBOARDING || '').trim());
}

/**
 * @param {object} opts
 * @param {string} opts.state
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {() => number} [opts.now]
 * @param {ReturnType<typeof createOnboardingMailer>} [opts.mailer]
 * @param {(event: string, detail?: object) => void} [opts.log]
 */
export function createOnboardingServer({ state, env = process.env, now = () => Date.now(), mailer, log = () => {}, host = '127.0.0.1' } = {}) {
  if (!state) throw new Error('STATE_REQUIRED');
  const outboxDir = onboardingOutboxDir(state, env);
  const transport = mailer || createOnboardingMailer({ env, outboxDir, log });
  let server = null;

  const tokenOf = (req) => {
    const cookies = parseCookies(req.headers.cookie);
    if (cookies[COOKIE]) return cookies[COOKIE];
    const auth = /^Bearer\s+(\S+)$/.exec(String(req.headers.authorization || ''));
    return auth ? auth[1] : null;
  };

  const handler = async (req, res) => {
    const port = server?.address()?.port;
    if (!originAllowed(req, port)) return json(res, 403, { ok: false, error: 'LOOPBACK_ONLY', message: 'Onboarding is only available on this Mac.' });
    const url = new URL(req.url, 'http://127.0.0.1');
    const skip = onboardingSkip(env);

    if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/onboarding')) {
      return html(res, 200, onboardingPageHtml());
    }

    if (req.method === 'GET' && url.pathname === '/api/onboarding/status') {
      const status = onboardingStatus(state, { token: tokenOf(req), now: now(), transport: transport.status(), skip });
      return json(res, 200, status);
    }

    if (req.method === 'POST' && url.pathname === '/api/onboarding/request-code') {
      // A code in a folder nobody knows of is not a sent code. Only a developer who named the folder gets it there.
      if (!transport.status().live && !String(env.ONBOARDING_OUTBOX_DIR || '').trim()) return json(res, 503, publicError({ error: 'NO_MAIL_SERVICE' }));
      let payload = {};
      try { payload = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, e.status || 400, { ok: false, error: e.status === 413 ? 'TOO_LARGE' : 'INVALID_JSON', message: 'Send a JSON body with an email.' }); }
      const issued = requestCode(state, payload.email, { now: now() });
      if (!issued.ok) return json(res, issued.status, publicError(issued));
      const mail = buildVerificationEmail({ email: issued.email, code: issued.code });
      try {
        const sent = await transport.send({ to: issued.email, subject: mail.subject, text: mail.text, html: mail.html, attachments: mail.attachments });
        log('onboarding_code_sent', { email: issued.email, mode: sent.mode });
        return json(res, 200, {
          ok: true, email: issued.email, expiresAt: issued.expiresAt, cooldownMs: issued.cooldownMs,
          transport: sent.mode, message: sent.mode === 'outbox' ? 'Code saved in your test folder.' : 'Verification code sent.',
        });
      } catch {
        return json(res, 502, publicError({ error: 'MAIL_FAILED' }));
      }
    }

    if (req.method === 'POST' && url.pathname === '/api/onboarding/verify-code') {
      let payload = {};
      try { payload = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, e.status || 400, { ok: false, error: e.status === 413 ? 'TOO_LARGE' : 'INVALID_JSON', message: 'Send a JSON body with email and code.' }); }
      const verified = verifyCode(state, payload.email, payload.code, { now: now() });
      if (!verified.ok) return json(res, verified.status, publicError(verified));
      return json(res, 200, { ok: true, email: verified.email, setupToken: verified.setupToken, expiresAt: verified.expiresAt });
    }

    if (req.method === 'POST' && url.pathname === '/api/onboarding/set-password') {
      let payload = {};
      try { payload = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, e.status || 400, { ok: false, error: e.status === 413 ? 'TOO_LARGE' : 'INVALID_JSON', message: 'Send a JSON body with setupToken and password.' }); }
      const saved = await setPassword(state, { setupToken: payload.setupToken, password: payload.password, now: now() });
      if (!saved.ok) return json(res, saved.status, publicError(saved));
      const welcome = buildWelcomeEmail({ email: saved.email });
      let welcomeSent = false, welcomeMode = transport.status().mode;
      try {
        const sent = await transport.send({ to: saved.email, subject: welcome.subject, text: welcome.text, html: welcome.html, attachments: welcome.attachments });
        welcomeSent = true;
        welcomeMode = sent.mode;
        log('onboarding_welcome_sent', { email: saved.email, mode: sent.mode });
      } catch {
        log('onboarding_welcome_failed', { email: saved.email });
      }
      return json(res, 200, {
        ok: true, email: saved.email, authenticated: true, sessionToken: saved.sessionToken,
        welcomeEmail: { sent: welcomeSent, transport: welcomeMode, subject: welcome.subject },
        message: 'Password set. You are signed in.',
      }, { 'set-cookie': cookieHeader(saved.sessionToken, Math.floor((saved.expiresAt - now()) / 1000)) });
    }

    if (req.method === 'POST' && url.pathname === '/api/onboarding/login') {
      let payload = {};
      try { payload = JSON.parse(await readBody(req) || '{}'); } catch (e) { return json(res, e.status || 400, { ok: false, error: e.status === 413 ? 'TOO_LARGE' : 'INVALID_JSON', message: 'Send a JSON body with email and password.' }); }
      const result = await login(state, { email: payload.email, password: payload.password, now: now() });
      if (!result.ok) return json(res, result.status, publicError(result));
      return json(res, 200, { ok: true, email: result.email, authenticated: true, sessionToken: result.sessionToken }, {
        'set-cookie': cookieHeader(result.sessionToken, Math.floor((result.expiresAt - now()) / 1000)),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/onboarding/logout') {
      logout(state, tokenOf(req), { now: now() });
      return json(res, 200, { ok: true }, { 'set-cookie': `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` });
    }

    if (req.method === 'GET' && url.pathname === '/api/onboarding/session') {
      const store = readStore(state);
      const session = sessionFromToken(store, tokenOf(req), now());
      return json(res, session ? 200 : 401, { ok: Boolean(session), authenticated: Boolean(session), email: session ? store.account?.email || null : null });
    }

    return json(res, 404, { ok: false, error: 'NOT_FOUND', message: 'No such onboarding route.' });
  };

  return {
    async start() {
      if (server) return server.address().port;
      server = createServer((req, res) => { void handler(req, res).catch(() => json(res, 500, { ok: false, error: 'SERVER_ERROR', message: 'Onboarding failed.' })); });
      await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, host, resolve); });
      const port = server.address().port;
      mkdirSync(state, { recursive: true });
      writeFileSync(onboardingServerFile(state), JSON.stringify({ url: `http://127.0.0.1:${port}`, port, pid: process.pid, startedMs: now() }), { mode: 0o600 });
      try { chmodSync(onboardingServerFile(state), 0o600); } catch { /* best effort */ }
      return port;
    },
    async stop() {
      const s = server; server = null;
      try { const cur = JSON.parse(readFileSync(onboardingServerFile(state), 'utf8')); if (cur.pid === process.pid) unlinkSync(onboardingServerFile(state)); } catch { /* gone */ }
      if (s) await new Promise((r) => s.close(() => r()));
    },
    get port() { return server?.address()?.port ?? null; },
    mailer: transport,
    /**
     * What the app is told about the sign-in, for the line it asked with (lib/cli.mjs):
     *   check  it just came up       start  the button in Customize       later  “Not now”       done  finished
     *   status Customize fills in its row: no `cover`, so no window moves
     * `cover` alone puts the window over the bar: a code can really be sent, the account is not finished, and it was asked
     * for or is due by itself (onboardingDue). `mail` is left out where nobody needed to know. The app before this one went
     * by `needed` and had no way past its window: it is never told that word again. The app covers the bar only for a
     * message with exactly these fields (OnboardingOverlay.covers), so a new one here has to be made known there.
     */
    async barMessage(ask) {
      if (ask === 'later') declineOnboarding(state);
      const { complete, step } = onboardingStatus(state), port = server?.address()?.port;
      const look = !complete && (ask === 'start' || ask === 'status' || (ask === 'check' && onboardingDue(state)));
      const mail = look ? port != null && !onboardingSkip(env) && await transport.works() : undefined;
      return { onboarding: { ...(ask === 'status' ? {} : { cover: mail === true }), mail, complete, step, url: port ? `http://127.0.0.1:${port}/onboarding` : null } };
    },
  };
}

export function findOnboardingServer(state) {
  try {
    const info = JSON.parse(readFileSync(onboardingServerFile(state), 'utf8'));
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(info.url)) return null;
    if (info.pid) { try { process.kill(info.pid, 0); } catch (e) { if (e.code === 'ESRCH') return null; } }
    return info;
  } catch {
    return null;
  }
}
