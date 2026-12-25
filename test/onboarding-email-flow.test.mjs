import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateVerificationCode, hashPassword, hashWithSalt, login, onboardingStatus, readStore,
  requestCode, setPassword, validateEmail, verifyCode, verifyPassword, verifySaltedHash,
  CODE_TTL_MS, MAX_ATTEMPTS, RESEND_COOLDOWN_MS,
} from '../lib/onboarding.mjs';
import { createOnboardingMailer, resolveMailTransport } from '../lib/onboarding-mailer.mjs';
import { buildWelcomeEmail, TUTORIAL_SECTIONS, WELCOME_SUBJECT } from '../lib/onboarding-welcome.mjs';
import { createOnboardingServer } from '../lib/onboarding-server.mjs';
import { onboardingPageHtml } from '../lib/onboarding-ui.mjs';

const place = () => mkdtempSync(join(tmpdir(), 'km-onboard-'));

function latestOutbox(dir, subjectPart) {
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const metas = files.map((f) => JSON.parse(readFileSync(join(dir, f), 'utf8')));
  const meta = [...metas].reverse().find((m) => !subjectPart || String(m.subject).includes(subjectPart));
  assert.ok(meta, `outbox has a message matching ${subjectPart || 'any'}`);
  return {
    meta,
    html: readFileSync(join(dir, meta.files.html), 'utf8'),
    txt: readFileSync(join(dir, meta.files.txt), 'utf8'),
    eml: readFileSync(join(dir, meta.files.eml), 'utf8'),
  };
}

function codeFromOutbox(dir) {
  const mail = latestOutbox(dir, 'verification code');
  const m = /\b(\d{6})\b/.exec(mail.txt);
  assert.ok(m, 'verification mail carries a 6-digit code');
  return m[1];
}

async function withServer(fn, extra = {}) {
  const state = place();
  let now = extra.now ?? Date.now();
  const server = createOnboardingServer({
    state,
    // The mails land in a folder the developer named. Without that, and without a mail service, no code is made (see below).
    env: { ONBOARDING_OUTBOX_DIR: join(state, 'onboarding-outbox'), ...(extra.env || {}) },
    now: () => now,
    log: extra.log,
  });
  const port = await server.start();
  const url = `http://127.0.0.1:${port}`;
  const call = async (path, { method = 'GET', body, cookie } = {}) => {
    const res = await fetch(`${url}${path}`, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(cookie ? { cookie } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, json, cookie: res.headers.get('set-cookie'), text: json ? JSON.stringify(json) : '' };
  };
  try {
    await fn({ state, server, port, url, call, setNow: (t) => { now = t; }, getNow: () => now, outbox: join(state, 'onboarding-outbox') });
  } finally {
    await server.stop();
    rmSync(state, { recursive: true, force: true });
  }
}

test('email validation, 6-digit generation, and salted SHA-256 hashing', () => {
  assert.equal(validateEmail('Owner@Example.COM'), 'owner@example.com');
  assert.equal(validateEmail('not-an-email'), null);
  assert.equal(validateEmail('a@b'), null);
  const codes = new Set(Array.from({ length: 20 }, () => generateVerificationCode()));
  for (const c of codes) assert.match(c, /^\d{6}$/);
  const hashed = hashWithSalt('123456');
  assert.equal(hashed.hash.length, 64);
  assert.equal(verifySaltedHash('123456', hashed.salt, hashed.hash), true);
  assert.equal(verifySaltedHash('000000', hashed.salt, hashed.hash), false);
  assert.notEqual(hashed.hash, '123456');
});

test('request-code stores only a hash, enforces cooldown, and never writes the live code', () => {
  const state = place();
  try {
    const issued = requestCode(state, 'owner@example.com', { now: 1_000, code: '424242' });
    assert.equal(issued.ok, true);
    const store = readStore(state);
    assert.equal(store.pending.email, 'owner@example.com');
    assert.equal(store.pending.hash.length, 64);
    assert.equal(JSON.stringify(store).includes('424242'), false);
    assert.equal(statSync(join(state, 'onboarding-account.json')).mode & 0o777, 0o600);
    const again = requestCode(state, 'owner@example.com', { now: 1_000 + 1_000, code: '111111' });
    assert.equal(again.error, 'RESEND_COOLDOWN');
    const later = requestCode(state, 'owner@example.com', { now: 1_000 + RESEND_COOLDOWN_MS, code: '111111' });
    assert.equal(later.ok, true);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('verify-code expires, locks after 5 misses, and issues a single-use setup token', () => {
  const state = place();
  try {
    requestCode(state, 'owner@example.com', { now: 5_000, code: '424242' });
    const expired = verifyCode(state, 'owner@example.com', '424242', { now: 5_000 + CODE_TTL_MS + 1 });
    assert.equal(expired.error, 'CODE_EXPIRED');

    requestCode(state, 'owner@example.com', { now: 20_000, code: '424242' });
    for (let i = 0; i < MAX_ATTEMPTS - 1; i++) {
      const miss = verifyCode(state, 'owner@example.com', '000000', { now: 20_100 + i });
      assert.equal(miss.error, 'CODE_MISMATCH');
    }
    const locked = verifyCode(state, 'owner@example.com', '000000', { now: 20_200 });
    assert.equal(locked.error, 'CODE_LOCKED');
    const afterLock = verifyCode(state, 'owner@example.com', '424242', { now: 20_300 });
    assert.equal(afterLock.ok, false);

    requestCode(state, 'owner@example.com', { now: 40_000, code: '424242' });
    const ok = verifyCode(state, 'owner@example.com', '424242', { now: 40_100 });
    assert.equal(ok.ok, true);
    assert.equal(typeof ok.setupToken, 'string');
    assert.ok(ok.setupToken.length >= 32);
    const store = readStore(state);
    assert.equal(store.pending, null);
    assert.equal(JSON.stringify(store).includes(ok.setupToken), false);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('password is stored with scrypt and verifies at login', async () => {
  const hashed = await hashPassword('correct horse battery');
  assert.equal(hashed.algo, 'scrypt');
  assert.equal(await verifyPassword('correct horse battery', hashed), true);
  assert.equal(await verifyPassword('wrong password!!', hashed), false);

  const state = place();
  try {
    requestCode(state, 'owner@example.com', { now: 1, code: '424242' });
    const verified = verifyCode(state, 'owner@example.com', '424242', { now: 2 });
    const short = await setPassword(state, { setupToken: verified.setupToken, password: 'short', now: 3 });
    assert.equal(short.error, 'PASSWORD_TOO_SHORT');
    const saved = await setPassword(state, { setupToken: verified.setupToken, password: 'twelve chars!', now: 4 });
    assert.equal(saved.ok, true);
    const disk = readFileSync(join(state, 'onboarding-account.json'), 'utf8');
    assert.equal(disk.includes('twelve chars!'), false);
    assert.match(disk, /"algo":"scrypt"/);
    const reused = await setPassword(state, { setupToken: verified.setupToken, password: 'twelve chars!', now: 5 });
    assert.equal(reused.error, 'ACCOUNT_EXISTS');
    const bad = await login(state, { email: 'owner@example.com', password: 'nope nope nope', now: 6 });
    assert.equal(bad.error, 'LOGIN_FAILED');
    const good = await login(state, { email: 'owner@example.com', password: 'twelve chars!', now: 7 });
    assert.equal(good.ok, true);
    const status = onboardingStatus(state, { token: good.sessionToken, now: 8 });
    assert.equal(status.complete, true);
    assert.equal(status.authenticated, true);
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('welcome email has the subject, tutorial, diagrams, and screenshot attachments', () => {
  const mail = buildWelcomeEmail({ email: 'owner@example.com' });
  assert.equal(mail.subject, WELCOME_SUBJECT);
  assert.match(mail.subject, /thanks for setting your password/i);
  assert.match(mail.html, /your account is active/i);
  assert.match(mail.text, /Getting Started Tutorial/);
  for (const section of TUTORIAL_SECTIONS) {
    assert.match(mail.html, new RegExp(section.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
    assert.match(mail.text, new RegExp(section.title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
  }
  assert.match(mail.html, /cid:km-architecture/);
  assert.match(mail.html, /cid:km-setup-flow/);
  assert.match(mail.html, /cid:km-app-window/);
  const names = mail.attachments.map((a) => a.filename);
  assert.deepEqual(names, ['architecture.svg', 'setup-flow.svg', 'app-window.png', 'onboarding-email.png', 'approval-gates.png']);
  for (const part of mail.attachments) {
    assert.ok(part.content.length > 100, part.filename);
    assert.ok(part.cid);
  }
  assert.equal(mail.attachments.find((a) => a.filename === 'architecture.svg').content.toString('utf8').includes('Governed Execution'), true);
  assert.equal(mail.attachments.find((a) => a.filename === 'app-window.png').content.subarray(1, 4).toString(), 'PNG');
});

test('mail transport prefers Resend, then SMTP, then the local outbox', async () => {
  assert.equal(resolveMailTransport({}).mode, 'outbox');
  assert.equal(resolveMailTransport({ RESEND_API_KEY: 'rk_test', ONBOARDING_EMAIL_FROM: 'Kingmaker <a@b.c>' }).mode, 'resend');
  assert.equal(resolveMailTransport({
    SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587', SMTP_USER: 'u', SMTP_PASS: 'p', ONBOARDING_EMAIL_FROM: 'Kingmaker <a@b.c>',
  }).mode, 'smtp');

  const state = place();
  try {
    const calls = [];
    const mailer = createOnboardingMailer({
      env: { RESEND_API_KEY: 'rk_test', ONBOARDING_EMAIL_FROM: 'Kingmaker <onboard@example.com>' },
      outboxDir: join(state, 'outbox'),
      fetchImpl: async (url, init) => {
        calls.push({ url, init });
        return { ok: true, status: 200, json: async () => ({ id: 're_123' }) };
      },
    });
    assert.equal(mailer.status().mode, 'resend');
    const sent = await mailer.send({ to: 'owner@example.com', subject: 'Hi', text: 't', html: '<p>t</p>' });
    assert.equal(sent.mode, 'resend');
    assert.equal(calls[0].url, 'https://api.resend.com/emails');
    assert.equal(JSON.parse(calls[0].init.body).to[0], 'owner@example.com');
  } finally { rmSync(state, { recursive: true, force: true }); }
});

test('a mail service works when it answers and lets us in: asked without sending a mail', async () => {
  const asked = [], env = { RESEND_API_KEY: 'rk_test', ONBOARDING_EMAIL_FROM: 'Kingmaker <onboard@example.com>' };
  const works = (reply, set = env) => createOnboardingMailer({ env: set, outboxDir: 'unused', fetchImpl: async (url, init) => { asked.push(`${init.method ?? 'GET'} ${url}`); return reply(); } }).works({ withinMs: 200 });
  const answer = (status, body) => () => new Response(JSON.stringify(body), { status });
  assert.equal(await works(answer(200, {}), {}), false, 'none is set up');
  assert.deepEqual(asked, []);
  assert.equal(await works(answer(200, { data: [] })), true);
  assert.equal(await works(answer(401, { name: 'restricted_api_key' })), true, 'a key that may only send');
  assert.equal(await works(answer(401, { name: 'invalid_api_key' })), false, 'a withdrawn key');
  assert.equal(await works(() => { throw new Error('no network'); }), false);
  assert.equal(await works(() => new Promise(() => {})), false, 'no answer in time');
  assert.deepEqual([...new Set(asked)], ['GET https://api.resend.com/domains']);
});

test('the app-window page has the three onboarding steps, resend, and status feedback', () => {
  const html = onboardingPageHtml();
  for (const id of ['step-email', 'step-code', 'step-password', 'step-welcome', 'resend', 'status', 'sendCode', 'verify', 'savePassword']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  assert.match(html, /\/api\/onboarding\/request-code/);
  assert.match(html, /\/api\/onboarding\/verify-code/);
  assert.match(html, /\/api\/onboarding\/set-password/);
  assert.match(html, /\/api\/onboarding\/status/);
});

test('HTTP flow: request, verify, set password, welcome mail, session cookie, no leaked code', async () => {
  await withServer(async ({ call, outbox, state }) => {
    const status0 = await call('/api/onboarding/status');
    assert.equal(status0.status, 200);
    assert.equal(status0.json.needed, true);
    assert.equal(status0.json.complete, false);
    assert.equal(status0.json.transport, 'outbox');

    const bad = await call('/api/onboarding/request-code', { method: 'POST', body: { email: 'nope' } });
    assert.equal(bad.status, 400);
    assert.equal(bad.json.error, 'INVALID_EMAIL');

    const requested = await call('/api/onboarding/request-code', { method: 'POST', body: { email: 'owner@example.com' } });
    assert.equal(requested.status, 200);
    assert.equal(requested.json.ok, true);
    assert.equal(requested.json.transport, 'outbox');
    assert.equal('code' in requested.json, false);
    assert.equal(requested.text.includes(codeFromOutbox(outbox)), false);

    const cooldown = await call('/api/onboarding/request-code', { method: 'POST', body: { email: 'owner@example.com' } });
    assert.equal(cooldown.status, 429);

    const wrong = await call('/api/onboarding/verify-code', { method: 'POST', body: { email: 'owner@example.com', code: '000000' } });
    assert.equal(wrong.status, 401);

    const code = codeFromOutbox(outbox);
    const verified = await call('/api/onboarding/verify-code', { method: 'POST', body: { email: 'owner@example.com', code } });
    assert.equal(verified.status, 200);
    assert.ok(verified.json.setupToken);

    const weak = await call('/api/onboarding/set-password', { method: 'POST', body: { setupToken: verified.json.setupToken, password: 'short' } });
    assert.equal(weak.status, 400);

    const saved = await call('/api/onboarding/set-password', { method: 'POST', body: { setupToken: verified.json.setupToken, password: 'a strong password' } });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.authenticated, true);
    assert.match(saved.cookie || '', /km_session=/);
    assert.equal(saved.json.welcomeEmail.sent, true);
    assert.equal(saved.json.welcomeEmail.subject, WELCOME_SUBJECT);

    const welcome = latestOutbox(outbox, 'thanks for setting your password');
    assert.match(welcome.html, /Getting Started Tutorial/);
    assert.match(welcome.html, /cid:km-architecture/);
    assert.match(welcome.eml, /architecture\.svg/);
    assert.match(welcome.eml, /app-window\.png/);
    assert.equal(readdirSync(outbox).some((f) => f.endsWith('app-window.png')), true);

    const cookie = saved.cookie.split(';')[0];
    const status1 = await call('/api/onboarding/status', { cookie });
    assert.equal(status1.json.complete, true);
    assert.equal(status1.json.authenticated, true);
    assert.equal(status1.json.needed, false);

    const disk = readFileSync(join(state, 'onboarding-account.json'), 'utf8');
    assert.equal(disk.includes('a strong password'), false);
    assert.equal(disk.includes(code), false);
  });
});

// Before, the code went into a folder nobody was told of, and the window said it was written there.
test('without a mail service no code is made, and the answer says so in plain words', async () => {
  await withServer(async ({ call, outbox, state }) => {
    const refused = await call('/api/onboarding/request-code', { method: 'POST', body: { email: 'owner@example.com' } });
    assert.equal(refused.status, 503);
    assert.equal(refused.json.error, 'NO_MAIL_SERVICE');
    assert.equal(refused.json.message, 'No code can be sent yet: there is no mail service. You can use Kingmaker without signing in.');
    assert.equal(readStore(state).pending, null);
    assert.equal(existsSync(outbox), false);
  }, { env: { ONBOARDING_OUTBOX_DIR: '' } });
});

test('the CLI and app window are wired to the onboarding server', async () => {
  const { readFileSync } = await import('node:fs');
  const cli = readFileSync(new URL('../lib/cli.mjs', import.meta.url), 'utf8');
  const swift = readFileSync(new URL('../app/Kingmaker.swift', import.meta.url), 'utf8');
  assert.match(cli, /createOnboardingServer/);
  assert.match(cli, /onboarding-\(check\|status\|start\|later\|done\)/);
  assert.match(cli, /case 'onboarding'/);
  assert.match(swift, /class OnboardingOverlay/);
  for (const ask of ['check', 'status', 'start', 'later', 'done']) assert.match(swift, new RegExp(`"onboarding-${ask}"`));
  assert.match(swift, /\/api\/onboarding\/request-code/);
});

test('GET /onboarding serves the window UI', async () => {
  await withServer(async ({ url }) => {
    const res = await fetch(`${url}/onboarding`);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(html, /Enter your email/);
    assert.match(html, /Enter the 6-digit code/);
    assert.match(html, /Set app password/);
  });
});

test('HTTP verify lockout and expired code', async () => {
  await withServer(async ({ call, outbox, setNow, getNow }) => {
    await call('/api/onboarding/request-code', { method: 'POST', body: { email: 'owner@example.com' } });
    for (let i = 0; i < 4; i++) {
      const miss = await call('/api/onboarding/verify-code', { method: 'POST', body: { email: 'owner@example.com', code: '000000' } });
      assert.equal(miss.json.error, 'CODE_MISMATCH');
    }
    const locked = await call('/api/onboarding/verify-code', { method: 'POST', body: { email: 'owner@example.com', code: '000000' } });
    assert.equal(locked.status, 423);
    assert.equal(locked.json.error, 'CODE_LOCKED');

    setNow(getNow() + RESEND_COOLDOWN_MS + 1);
    await call('/api/onboarding/request-code', { method: 'POST', body: { email: 'owner@example.com' } });
    const code = codeFromOutbox(outbox);
    setNow(getNow() + CODE_TTL_MS + 1);
    const expired = await call('/api/onboarding/verify-code', { method: 'POST', body: { email: 'owner@example.com', code } });
    assert.equal(expired.json.error, 'CODE_EXPIRED');
  });
});

test('login after onboarding restores the session', async () => {
  await withServer(async ({ call, outbox }) => {
    await call('/api/onboarding/request-code', { method: 'POST', body: { email: 'owner@example.com' } });
    const verified = await call('/api/onboarding/verify-code', { method: 'POST', body: { email: 'owner@example.com', code: codeFromOutbox(outbox) } });
    await call('/api/onboarding/set-password', { method: 'POST', body: { setupToken: verified.json.setupToken, password: 'a strong password' } });
    const denied = await call('/api/onboarding/login', { method: 'POST', body: { email: 'owner@example.com', password: 'wrong password!!' } });
    assert.equal(denied.status, 401);
    const ok = await call('/api/onboarding/login', { method: 'POST', body: { email: 'owner@example.com', password: 'a strong password' } });
    assert.equal(ok.status, 200);
    const status = await call('/api/onboarding/status', { cookie: ok.cookie.split(';')[0] });
    assert.equal(status.json.authenticated, true);
  });
});
