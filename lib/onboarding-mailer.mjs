// lib/onboarding-mailer.mjs — pluggable delivery for Kingmaker onboarding mail.
//
// Transport, first match:
//   resend  RESEND_API_KEY and ONBOARDING_EMAIL_FROM
//   smtp    SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS, ONBOARDING_EMAIL_FROM
//   outbox  local/dev fallback: writes .eml, .html, .txt and metadata under the outbox folder
//
// Status reports the mode. Logs never include a verification code, a password, or a message body.
import { mkdirSync, writeFileSync } from 'node:fs';
import { connect as netConnect } from 'node:net';
import { connect as tlsConnect } from 'node:tls';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';

const LOOPBACK = /^(127\.0\.0\.1|localhost|::1)$/i;

export function resolveMailTransport(env = process.env) {
  const from = String(env.ONBOARDING_EMAIL_FROM || '').trim();
  if (String(env.RESEND_API_KEY || '').trim() && from) return { mode: 'resend', from };
  if (String(env.SMTP_HOST || '').trim() && String(env.SMTP_PORT || '').trim()
      && String(env.SMTP_USER || '').trim() && String(env.SMTP_PASS || '').trim() && from) {
    return { mode: 'smtp', from };
  }
  return { mode: 'outbox', from: from || 'Kingmaker <onboarding@localhost>' };
}

function encodeHeader(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').slice(0, 500);
}

function b64(buf) {
  return Buffer.from(buf).toString('base64').replace(/(.{76})/g, '$1\r\n');
}

/** RFC 5322 message with optional CID inline parts. */
export function buildMimeMessage({ from, to, subject, text, html, attachments = [], date = new Date(), messageId }) {
  const mixed = `mix_${randomBytes(8).toString('hex')}`;
  const related = `rel_${randomBytes(8).toString('hex')}`;
  const alt = `alt_${randomBytes(8).toString('hex')}`;
  const id = messageId || `<${randomBytes(12).toString('hex')}@kingmaker.local>`;
  const lines = [
    `From: ${encodeHeader(from)}`,
    `To: ${encodeHeader(to)}`,
    `Subject: ${encodeHeader(subject)}`,
    `Date: ${date.toUTCString()}`,
    `Message-ID: ${id}`,
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${mixed}"`,
    '',
    `--${mixed}`,
    `Content-Type: multipart/related; boundary="${related}"`,
    '',
    `--${related}`,
    `Content-Type: multipart/alternative; boundary="${alt}"`,
    '',
    `--${alt}`,
    'Content-Type: text/plain; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(text ?? ''),
    `--${alt}`,
    'Content-Type: text/html; charset=utf-8',
    'Content-Transfer-Encoding: 8bit',
    '',
    String(html ?? ''),
    `--${alt}--`,
  ];
  for (const part of attachments) {
    const cid = String(part.cid || '').replace(/[<>]/g, '');
    const filename = String(part.filename || 'asset').replace(/["\r\n]/g, '');
    const type = String(part.contentType || 'application/octet-stream');
    lines.push(`--${related}`);
    lines.push(`Content-Type: ${type}; name="${filename}"`);
    lines.push('Content-Transfer-Encoding: base64');
    if (cid) lines.push(`Content-ID: <${cid}>`);
    lines.push(`Content-Disposition: inline; filename="${filename}"`);
    lines.push('');
    lines.push(b64(part.content));
  }
  lines.push(`--${related}--`);
  lines.push(`--${mixed}--`);
  lines.push('');
  return { messageId: id, raw: lines.join('\r\n') };
}

function readSmtp(socket) {
  return new Promise((resolve, reject) => {
    let buf = '';
    const onData = (chunk) => {
      buf += chunk.toString('utf8');
      const lines = buf.split(/\r?\n/).filter(Boolean);
      if (!lines.length) return;
      const last = lines[lines.length - 1];
      if (/^\d{3} /.test(last)) {
        socket.off('data', onData);
        socket.off('error', onErr);
        resolve({ code: Number(last.slice(0, 3)), text: buf });
      }
    };
    const onErr = (err) => { socket.off('data', onData); reject(err); };
    socket.on('data', onData);
    socket.on('error', onErr);
  });
}

function smtpWrite(socket, line) {
  socket.write(`${line}\r\n`);
}

async function smtpExpect(socket, command, ok) {
  if (command != null) smtpWrite(socket, command);
  const reply = await readSmtp(socket);
  if (!ok.includes(reply.code)) {
    const err = new Error(`SMTP_${reply.code}`);
    err.code = `SMTP_${reply.code}`;
    throw err;
  }
  return reply;
}

function openSocket({ host, port, tls }) {
  return new Promise((resolve, reject) => {
    const sock = tls
      ? tlsConnect({ host, port, servername: LOOPBACK.test(host) ? undefined : host }, () => resolve(sock))
      : netConnect({ host, port }, () => resolve(sock));
    sock.setTimeout(15_000, () => { sock.destroy(); reject(new Error('SMTP_TIMEOUT')); });
    sock.once('error', reject);
  });
}

/** Connects, goes over to TLS and signs in, then `use(socket)`; hangs up whatever happens. */
async function withSmtp(env, use) {
  const host = String(env.SMTP_HOST).trim();
  const port = Number(env.SMTP_PORT);
  const user = String(env.SMTP_USER);
  const pass = String(env.SMTP_PASS);
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('SMTP_CONFIG');
  let socket = await openSocket({ host, port, tls: port === 465 });
  try {
    await smtpExpect(socket, null, [220]);
    await smtpExpect(socket, `EHLO kingmaker.local`, [250]);
    if (port !== 465) {
      await smtpExpect(socket, 'STARTTLS', [220]);
      socket = await new Promise((resolve, reject) => {
        const secured = tlsConnect({ socket, servername: LOOPBACK.test(host) ? undefined : host }, () => resolve(secured));
        secured.once('error', reject);
      });
      await smtpExpect(socket, `EHLO kingmaker.local`, [250]);
    }
    await smtpExpect(socket, 'AUTH LOGIN', [334]);
    await smtpExpect(socket, Buffer.from(user).toString('base64'), [334]);
    await smtpExpect(socket, Buffer.from(pass).toString('base64'), [235]);
    await use(socket);
    smtpWrite(socket, 'QUIT');
  } finally {
    socket.end();
  }
}

const sendSmtp = ({ env, from, to, raw }) => withSmtp(env, async (socket) => {
  const fromAddr = /<([^>]+)>/.exec(from)?.[1] || from;
  await smtpExpect(socket, `MAIL FROM:<${fromAddr}>`, [250]);
  await smtpExpect(socket, `RCPT TO:<${to}>`, [250, 251]);
  await smtpExpect(socket, 'DATA', [354]);
  socket.write(`${raw.replace(/^\./gm, '..')}\r\n.\r\n`);
  await smtpExpect(socket, null, [250]);
});

/** Is the key good? A key that may only send mail is refused this list, under a name of its own. */
async function resendAnswers({ env, fetchImpl }) {
  const res = await fetchImpl('https://api.resend.com/domains', { headers: { authorization: `Bearer ${String(env.RESEND_API_KEY || '').trim()}` } });
  return res.ok || (await res.json()).name === 'restricted_api_key';
}

async function sendResend({ env, fetchImpl, from, to, subject, text, html, attachments }) {
  const key = String(env.RESEND_API_KEY || '').trim();
  const body = {
    from, to: [to], subject, text, html,
    attachments: attachments.map((a) => ({
      filename: a.filename,
      content: Buffer.from(a.content).toString('base64'),
      content_id: a.cid || undefined,
      content_type: a.contentType || undefined,
    })),
  };
  const res = await fetchImpl('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) {
    const err = new Error(`RESEND_${res.status}`);
    err.code = `RESEND_${res.status}`;
    throw err;
  }
  const json = await res.json().catch(() => ({}));
  return { id: json.id || null };
}

function writeOutbox({ outboxDir, id, from, to, subject, text, html, raw, attachments, at }) {
  mkdirSync(outboxDir, { recursive: true, mode: 0o700 });
  const base = join(outboxDir, id);
  writeFileSync(`${base}.eml`, raw, { mode: 0o600 });
  writeFileSync(`${base}.html`, html, { mode: 0o600 });
  writeFileSync(`${base}.txt`, text, { mode: 0o600 });
  for (const part of attachments) {
    const name = String(part.filename || 'asset').replace(/[^A-Za-z0-9._-]/g, '_');
    writeFileSync(`${base}-${name}`, part.content, { mode: 0o600 });
  }
  const meta = {
    id, from, to, subject, at, transport: 'outbox',
    files: { eml: `${id}.eml`, html: `${id}.html`, txt: `${id}.txt` },
    attachments: attachments.map((a) => ({ filename: a.filename, cid: a.cid || null, contentType: a.contentType || null })),
  };
  writeFileSync(`${base}.json`, `${JSON.stringify(meta, null, 2)}\n`, { mode: 0o600 });
  return meta;
}

/**
 * @param {object} opts
 * @param {NodeJS.ProcessEnv} [opts.env]
 * @param {string} opts.outboxDir
 * @param {typeof fetch} [opts.fetchImpl]
 * @param {() => Date} [opts.now]
 * @param {(event: string, detail?: object) => void} [opts.log]
 */
export function createOnboardingMailer({ env = process.env, outboxDir, fetchImpl = fetch, now = () => new Date(), log = () => {} } = {}) {
  if (!outboxDir) throw new Error('OUTBOX_DIR_REQUIRED');
  const transport = () => resolveMailTransport(env);

  return {
    status() {
      const t = transport();
      return { mode: t.mode, from: t.from, live: t.mode !== 'outbox' };
    },
    /**
     * Would a code really arrive? Being set up says nothing: the service may be gone or its key withdrawn, and a window
     * that cannot send its code must not come up. Asks it to let us in and sends no mail. No answer in time is a no.
     */
    async works({ withinMs = 6_000 } = {}) {
      const { mode } = transport();
      if (mode === 'outbox') return false;
      let timer;
      const answer = (mode === 'resend' ? resendAnswers({ env, fetchImpl }) : withSmtp(env, () => {}).then(() => true)).catch(() => false);
      const late = new Promise((done) => { timer = setTimeout(done, withinMs, false); });
      return Promise.race([answer, late]).finally(() => clearTimeout(timer));
    },
    async send({ to, subject, text, html, attachments = [] }) {
      const t = transport();
      const at = now();
      const id = `mail_${at.getTime().toString(36)}_${randomBytes(4).toString('hex')}`;
      const mime = buildMimeMessage({ from: t.from, to, subject, text, html, attachments, date: at });
      try {
        if (t.mode === 'resend') {
          const sent = await sendResend({ env, fetchImpl, from: t.from, to, subject, text, html, attachments });
          log('onboarding_mail', { id, mode: t.mode, to, subject, providerId: sent.id });
          return { ok: true, id, mode: t.mode, providerId: sent.id };
        }
        if (t.mode === 'smtp') {
          await sendSmtp({ env, from: t.from, to, raw: mime.raw });
          log('onboarding_mail', { id, mode: t.mode, to, subject });
          return { ok: true, id, mode: t.mode };
        }
        writeOutbox({ outboxDir, id, from: t.from, to, subject, text, html, raw: mime.raw, attachments, at: at.toISOString() });
        log('onboarding_mail', { id, mode: 'outbox', to, subject });
        return { ok: true, id, mode: 'outbox', outboxDir };
      } catch (error) {
        log('onboarding_mail_failed', { id, mode: t.mode, to, subject, error: String(error?.code || error?.message || error).slice(0, 80) });
        throw error;
      }
    },
  };
}
