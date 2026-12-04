import { request as httpsRequest } from 'node:https';
import { logger } from '../utils/logging.js';
import { assertSendAllowed, CommsSendGateError, type SendAuthorization } from './comms-send-gate.js';
import { assertGmailApiHost } from './gmail-ingestion-adapter.js';
import { resolvePublicOAuthTarget } from './connector-oauth-runtime.js';
import { getGoogleWorkspaceVaultStatus, readGoogleWorkspaceAccessToken } from './google-workspace-readonly-auth.js';

// ── GMAIL SEND TRANSPORT ───────────────────────────────────────────────────────
// The one lane that actually puts a reply on the wire — and therefore the most
// safety-critical code in the comms stack. A sent email cannot be unsent, so this
// lane is gated three independent ways, ALL of which must pass before a byte moves:
//
//   1. ENABLEMENT — live sending is OFF unless the operator has deliberately turned
//      it on (COMMS_SEND_ENABLED=true, or an injected `enabled`). Building/deploying
//      the transport does NOT arm it. When off, a confirmed reply is left approved
//      and the approval is NOT consumed — nothing is sent.
//   2. THE SEND GATE — assertSendAllowed() must return: there has to be a live,
//      single-use approval whose hash matches the EXACT to+subject+body, minted from
//      an explicit current vocal "yes". It is consumed here, so one confirmation
//      sends exactly one message; a replay is refused. This is the operator's
//      "confirm everything vocally before acting" rule, enforced in code.
//   3. WRITE SCOPE — the operator's Google grant must actually include a send-capable
//      scope; a read-only connection cannot send.
//
// Delivery is at-most-once: the approval is consumed BEFORE the network POST, so a
// lost acknowledgement never double-sends — a failed send simply requires a fresh
// confirmation to retry. The building agent never sees a password: authentication is
// the same vaulted OAuth token as the read lane. Header injection is blocked (CR/LF
// stripped from To/Subject), and outbound is SSRF-pinned to gmail.googleapis.com.

const GMAIL_SEND_URL = 'https://gmail.googleapis.com/gmail/v1/users/me/messages/send';
const GMAIL_API_HOST = 'gmail.googleapis.com';
const REQUEST_TIMEOUT_MS = 20_000;
const RESPONSE_BYTE_CAP = 1_000_000;

// Scopes that authorize messages.send per Google's method reference.
const SEND_CAPABLE_SCOPES = new Set([
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/gmail.compose',
  'https://www.googleapis.com/auth/gmail.modify',
  'https://mail.google.com/',
]);

export type GmailSendPost = (raw: string, accessToken: string, threadId?: string) => Promise<{ id: string; threadId?: string }>;

/**
 * Routing metadata that threads a reply into its conversation. It is NOT part of send
 * consent — the approval hashes only to+subject+body — so a threadId or Message-ID never
 * changes what was confirmed; it only decides where the (already-approved) reply is filed.
 * All of it is derived from the operator's own inbox item being replied to.
 */
export interface ThreadingHint {
  /** Gmail thread id → placed in the send request body so the reply files into the thread. */
  threadId?: string;
  /** RFC 2822 Message-ID of the replied-to message → In-Reply-To, and appended to References. */
  inReplyTo?: string;
  /** The replied-to message's existing References chain → preserved ahead of inReplyTo. */
  references?: string;
}

export interface GmailSendDeps {
  /** Live sending switch. Defaults to COMMS_SEND_ENABLED==='true' — i.e. OFF unless armed. */
  enabled?: boolean;
  /** Resolves a send-capable access token, or throws an honest reason. */
  resolveSendToken?: (tenantId: string) => Promise<string>;
  /** The guarded POST to Gmail; injected in tests so no real mail is ever sent. */
  gmailSend?: GmailSendPost;
}

export type SendOutcome =
  | { sent: true; id: string; threadId?: string; to: string; spoken: string }
  | { sent: false; reason: string; spoken: string };

// ── pure helpers (exported for direct unit tests) ────────────────────────────────

/** Strip CR/LF so a crafted recipient or subject cannot inject extra headers (e.g. Bcc). */
export function sanitizeHeader(value: string): string {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim();
}

/** RFC 2047 B-encode a header value when it contains anything outside printable ASCII. */
export function encodeHeaderIfNeeded(value: string): string {
  const clean = sanitizeHeader(value);
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

/** Build a base64url RFC 2822 text/plain message for the Gmail `raw` field. */
export function buildMimeMessage(m: { to: string; subject: string; body: string; inReplyTo?: string; references?: string }): string {
  const headers = [
    `To: ${sanitizeHeader(m.to)}`,
    `Subject: ${encodeHeaderIfNeeded(m.subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: 8bit',
  ];
  // Threading headers. sanitizeHeader strips CR/LF, so a crafted Message-ID from an
  // inbound email cannot inject a second header. References = prior chain + the message
  // being replied to (RFC 5322); In-Reply-To names that message.
  const inReplyTo = sanitizeHeader(m.inReplyTo ?? '');
  if (inReplyTo) {
    headers.push(`In-Reply-To: ${inReplyTo}`);
    const chain = [sanitizeHeader(m.references ?? ''), inReplyTo].filter(Boolean).join(' ').trim();
    if (chain) headers.push(`References: ${chain}`);
  }
  const mime = `${headers.join('\r\n')}\r\n\r\n${String(m.body ?? '')}`;
  return Buffer.from(mime, 'utf8').toString('base64url');
}

// ── guarded transport (default gmailSend) ────────────────────────────────────────

/** POST the message to Gmail, pinned to a public address for gmail.googleapis.com. */
export async function guardedGmailSendPost(raw: string, accessToken: string, threadId?: string): Promise<{ id: string; threadId?: string }> {
  assertGmailApiHost(GMAIL_SEND_URL);
  const { target, hostname, address, family } = await resolvePublicOAuthTarget(GMAIL_SEND_URL);
  if (hostname !== GMAIL_API_HOST) throw new Error(`GMAIL_SEND_HOST_NOT_ALLOWED:${hostname}`);
  const payload = Buffer.from(JSON.stringify(threadId ? { raw, threadId } : { raw }), 'utf8');
  return new Promise((resolve, reject) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const req = httpsRequest({
      protocol: 'https:',
      hostname: address,
      family,
      port: target.port ? Number(target.port) : 443,
      path: `${target.pathname}${target.search}`,
      method: 'POST',
      headers: {
        authorization: `Bearer ${accessToken}`,
        'content-type': 'application/json',
        'content-length': String(payload.byteLength),
        accept: 'application/json',
        host: target.host,
      },
      servername: hostname,
      rejectUnauthorized: true,
      signal: controller.signal,
    }, (res) => {
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer | string) => {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        total += bytes.byteLength;
        if (total > RESPONSE_BYTE_CAP) { res.destroy(new Error('GMAIL_SEND_RESPONSE_TOO_LARGE')); return; }
        chunks.push(bytes);
      });
      res.on('error', (e) => { clearTimeout(timer); reject(e); });
      res.on('end', () => {
        clearTimeout(timer);
        const status = res.statusCode ?? 0;
        const text = Buffer.concat(chunks).toString('utf8');
        if (status < 200 || status >= 300) { reject(new Error(`GMAIL_SEND_HTTP_${status}`)); return; }
        let body: { id?: unknown; threadId?: unknown } = {};
        try { body = text ? JSON.parse(text) : {}; } catch { reject(new Error('GMAIL_SEND_BAD_RESPONSE')); return; }
        if (typeof body.id !== 'string' || !body.id) { reject(new Error('GMAIL_SEND_NO_MESSAGE_ID')); return; }
        resolve({ id: body.id, threadId: typeof body.threadId === 'string' ? body.threadId : undefined });
      });
    });
    req.on('error', (e) => { clearTimeout(timer); reject(e); });
    req.end(payload);
  });
}

/** Default token resolver: verify a send-capable scope, then read+refresh the vaulted token. */
async function defaultResolveSendToken(tenantId: string): Promise<string> {
  const status = getGoogleWorkspaceVaultStatus(tenantId, ['https://www.googleapis.com/auth/gmail.send']);
  if (!status.grantedScopes.some((s) => SEND_CAPABLE_SCOPES.has(s))) {
    throw new CommsSendGateError('NO_LIVE_APPROVAL', 'Your Google connection is read-only. Grant send permission before I can deliver replies.');
  }
  // One vaulted access token carries every granted scope; read it (with refresh) through
  // the existing token exit. The read scope is present because you have an inbox to reply to.
  return readGoogleWorkspaceAccessToken({ tenantId, serviceId: 'gmail', actorId: 'gmail-send-transport' });
}

// ── the transport ────────────────────────────────────────────────────────────────

/**
 * Deliver a confirmed reply — but only through all three gates. Returns a structured
 * outcome the comms lane speaks verbatim; it never throws for an expected refusal
 * (disabled, no approval, expired, body changed, no scope, send failed), so the caller
 * stays simple and fail-closed.
 */
export async function sendGovernedReply(input: { dispatch: SendAuthorization; tenantId: string; threading?: ThreadingHint }, deps: GmailSendDeps = {}): Promise<SendOutcome> {
  const enabled = deps.enabled ?? (process.env.COMMS_SEND_ENABLED === 'true');
  const to = String(input?.dispatch?.to ?? '');

  // GATE 1 — enablement. Checked FIRST so a disabled transport never consumes the approval.
  if (!enabled) {
    return { sent: false, reason: 'SEND_DISABLED', spoken: `That reply to ${to} is approved and ready, but live sending is switched off, so I have not sent it.` };
  }

  const resolveSendToken = deps.resolveSendToken ?? defaultResolveSendToken;
  const gmailSend = deps.gmailSend ?? guardedGmailSendPost;

  // GATE 3 — write scope + a usable token. Done BEFORE consuming the approval, so a
  // predictable "read-only" / token failure does not burn the operator's confirmation.
  let token: string;
  try { token = await resolveSendToken(input.tenantId); }
  catch (e) {
    const msg = e instanceof CommsSendGateError ? e.message : 'I could not get send permission for your Google account, so nothing was sent.';
    return { sent: false, reason: e instanceof CommsSendGateError ? e.code : 'SEND_NOT_AUTHORIZED', spoken: msg };
  }

  // GATE 2 — the send gate. Consumes the single-use approval; THROWS unless the exact
  // confirmed text has a live approval. From here the approval is spent (at-most-once).
  let authorized: SendAuthorization;
  try { authorized = assertSendAllowed(input.dispatch); }
  catch (e) {
    if (e instanceof CommsSendGateError) return { sent: false, reason: e.code, spoken: e.message };
    throw e;
  }

  try {
    const raw = buildMimeMessage({ to: authorized.to, subject: authorized.subject, body: authorized.body, inReplyTo: input.threading?.inReplyTo, references: input.threading?.references });
    const receipt = await gmailSend(raw, token, input.threading?.threadId);
    // Audit records the fact and the message id — never the body.
    logger.audit('gmail-send-transport', 'Reply sent after explicit confirmation', { to: authorized.to, approvalId: authorized.approvalId, messageId: receipt.id });
    return { sent: true, id: receipt.id, threadId: receipt.threadId, to: authorized.to, spoken: `Sent to ${authorized.to}.` };
  } catch (e) {
    logger.error('gmail-send-transport', 'Send failed after the approval was consumed', { to: authorized.to, error: e instanceof Error ? e.message : String(e) });
    return { sent: false, reason: 'SEND_FAILED', spoken: `I could not reach the mail server, so nothing was sent to ${authorized.to}. That confirmation is used up — say it again to retry.` };
  }
}
