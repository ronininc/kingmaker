// Proof of the Gmail send transport — the one lane that puts a reply on the wire.
// It sends ONLY through all three gates: enablement (off by default), the single-use
// send gate (exact-text approval), and a send-capable scope. Delivery is at-most-once
// (the approval is consumed before the POST). Header injection is blocked. No test ever
// touches real Gmail: the token and the POST are injected.
import { createResultsHarness } from '../meta-governance/setup.js';
import { proposeReply, resolveSendConfirmation, assertSendAllowed, CommsSendGateError, __resetSendGateForTests, type SendAuthorization } from '../../server/src/runtime/comms-send-gate.js';
import { sendGovernedReply, buildMimeMessage, encodeHeaderIfNeeded, sanitizeHeader, type GmailSendPost } from '../../server/src/runtime/gmail-send-transport.js';

const h = createResultsHarness('GMAIL SEND TRANSPORT');
h.start();
const decode = (b64url: string) => Buffer.from(b64url, 'base64url').toString('utf8');

function mint(cid: string, body = 'The invoice is paid, thanks.'): SendAuthorization {
  proposeReply({ conversationId: cid, to: 'maria@lacarreta.com', subject: 'Re: Invoice overdue', body });
  const r = resolveSendConfirmation(cid, 'yes send it');
  if (r.status !== 'CONFIRMED') throw new Error(`mint failed: ${r.status}`);
  return { to: r.to, subject: r.subject, body: r.body, approvalId: r.approvalId, conversationId: cid };
}
const okToken = async () => 'ya29.send-token';
const approvalIntact = (d: SendAuthorization) => { try { assertSendAllowed(d); return true; } catch { return false; } };

async function main(): Promise<void> {
  // ── pure MIME helpers ──
  const raw = buildMimeMessage({ to: 'maria@lacarreta.com', subject: 'Re: Invoice overdue', body: 'Paid.\nThanks.' });
  const mime = decode(raw);
  h.check('GS-01 buildMimeMessage → base64url RFC 2822 with To/Subject and body after a blank line',
    /^To: maria@lacarreta\.com\r\n/m.test(mime) && /\r\nSubject: Re: Invoice overdue\r\n/.test(mime) && /\r\n\r\nPaid\.\nThanks\.$/.test(mime), JSON.stringify(mime));
  h.check('GS-02 header injection blocked: CR/LF in To cannot smuggle a Bcc header line',
    (() => { const m = decode(buildMimeMessage({ to: 'maria@lacarreta.com\r\nBcc: evil@attacker.com', subject: 'hi', body: 'x' })); return !/(^|\r\n)Bcc:/i.test(m) && /^To: maria@lacarreta\.com Bcc: evil@attacker\.com\r\n/m.test(m); })(),
    sanitizeHeader('maria@lacarreta.com\r\nBcc: evil@attacker.com'));
  h.check('GS-03 encodeHeaderIfNeeded: ASCII stays raw, non-ASCII is RFC 2047 B-encoded',
    encodeHeaderIfNeeded('Re: Invoice') === 'Re: Invoice' && encodeHeaderIfNeeded('Re: Café ☕') === `=?UTF-8?B?${Buffer.from('Re: Café ☕', 'utf8').toString('base64')}?=`, encodeHeaderIfNeeded('Re: Café ☕'));

  // ── GATE 1: disabled by default → nothing sent, approval NOT consumed ──
  __resetSendGateForTests();
  let sendCalls = 0;
  const spySend: GmailSendPost = async (r) => { sendCalls++; return { id: 'should-not-happen', threadId: undefined }; };
  const d1 = mint('c1');
  const disabled = await sendGovernedReply({ dispatch: d1, tenantId: 'primary' }, { enabled: false, resolveSendToken: okToken, gmailSend: spySend });
  h.check('GS-04 disabled (default) → sent:false SEND_DISABLED, POST never called, approval left intact',
    disabled.sent === false && disabled.reason === 'SEND_DISABLED' && sendCalls === 0 && approvalIntact(d1), JSON.stringify(disabled));

  // ── GATE 3: no send-capable scope → fail closed, approval NOT consumed ──
  __resetSendGateForTests(); sendCalls = 0;
  const d2 = mint('c2');
  const noScope = await sendGovernedReply({ dispatch: d2, tenantId: 'primary' }, { enabled: true, resolveSendToken: async () => { throw new CommsSendGateError('NO_LIVE_APPROVAL', 'Your Google connection is read-only. Grant send permission before I can deliver replies.'); }, gmailSend: spySend });
  h.check('GS-05 read-only Google (no send scope) → sent:false, honest reason, POST never called, approval intact',
    noScope.sent === false && /read-only/i.test(noScope.spoken) && sendCalls === 0 && approvalIntact(d2), JSON.stringify(noScope));

  // ── all gates pass → sends exactly once; the raw carries the confirmed body ──
  __resetSendGateForTests();
  let sentRaw = '';
  const recordSend: GmailSendPost = async (r) => { sentRaw = r; return { id: 'msg-1001', threadId: 'thr-1' }; };
  const d3 = mint('c3', 'The invoice is paid, thanks.');
  const sent = await sendGovernedReply({ dispatch: d3, tenantId: 'primary' }, { enabled: true, resolveSendToken: okToken, gmailSend: recordSend });
  h.check('GS-06 all gates pass → sent:true with message id; raw carries the confirmed body',
    sent.sent === true && sent.id === 'msg-1001' && sent.to === 'maria@lacarreta.com' && /The invoice is paid, thanks\.$/.test(decode(sentRaw)), JSON.stringify({ sent: sent.sent, id: sent.sent && sent.id }));

  const replay = await sendGovernedReply({ dispatch: d3, tenantId: 'primary' }, { enabled: true, resolveSendToken: okToken, gmailSend: recordSend });
  h.check('GS-07 single-use: replaying the same approval sends nothing (NO_LIVE_APPROVAL)',
    replay.sent === false && replay.reason === 'NO_LIVE_APPROVAL', JSON.stringify(replay));

  // ── edited body after confirmation → BODY_CHANGED, POST never called ──
  __resetSendGateForTests(); sendCalls = 0;
  const d4 = mint('c4', 'Original text.');
  const edited: SendAuthorization = { ...d4, body: 'Original text, plus a sneaky edit.' };
  const changed = await sendGovernedReply({ dispatch: edited, tenantId: 'primary' }, { enabled: true, resolveSendToken: okToken, gmailSend: spySend });
  h.check('GS-08 body edited after "yes" → sent:false BODY_CHANGED, POST never called',
    changed.sent === false && changed.reason === 'BODY_CHANGED' && sendCalls === 0, JSON.stringify(changed));

  // ── at-most-once: a POST failure consumes the approval (retry needs re-confirmation) ──
  __resetSendGateForTests();
  const d5 = mint('c5');
  const failSend: GmailSendPost = async () => { throw new Error('GMAIL_SEND_HTTP_503'); };
  const failed = await sendGovernedReply({ dispatch: d5, tenantId: 'primary' }, { enabled: true, resolveSendToken: okToken, gmailSend: failSend });
  h.check('GS-09 POST failure → sent:false SEND_FAILED, honest "used up" message', failed.sent === false && failed.reason === 'SEND_FAILED' && /used up/i.test(failed.spoken), JSON.stringify(failed));
  const retryAfterFail = await sendGovernedReply({ dispatch: d5, tenantId: 'primary' }, { enabled: true, resolveSendToken: okToken, gmailSend: recordSend });
  h.check('GS-10 at-most-once: the failed send consumed the approval; a silent auto-retry cannot re-fire',
    retryAfterFail.sent === false && retryAfterFail.reason === 'NO_LIVE_APPROVAL', JSON.stringify(retryAfterFail));

  // ── threading: In-Reply-To/References headers + threadId in the send body ──
  const threadedMime = decode(buildMimeMessage({ to: 'maria@lacarreta.com', subject: 'Re: Invoice overdue', body: 'ok', inReplyTo: '<orig@mail.gmail.com>', references: '<root@x.com>' }));
  h.check('GS-11 buildMimeMessage adds In-Reply-To and a References chain (prior + replied-to)',
    /\r\nIn-Reply-To: <orig@mail\.gmail\.com>\r\n/.test(threadedMime) && /\r\nReferences: <root@x\.com> <orig@mail\.gmail\.com>\r\n/.test(threadedMime), JSON.stringify(threadedMime));
  h.check('GS-12 a CR/LF in the Message-ID cannot inject a header',
    (() => { const m = decode(buildMimeMessage({ to: 'x@y.com', subject: 'hi', body: 'b', inReplyTo: '<a@b>\r\nBcc: evil@z.com' })); return !/(^|\r\n)Bcc:/i.test(m) && /\r\nIn-Reply-To: <a@b> Bcc: evil@z\.com\r\n/.test(m); })(), '');

  __resetSendGateForTests();
  let threadArg: string | undefined = 'UNSET';
  let rawArg = '';
  const captureSend: GmailSendPost = async (r, _t, threadId) => { rawArg = r; threadArg = threadId; return { id: 'msg-thr', threadId: 'thr-7' }; };
  const d6 = mint('c6', 'Threaded reply body.');
  const threadedSend = await sendGovernedReply({ dispatch: d6, tenantId: 'primary', threading: { threadId: 'thr-7', inReplyTo: '<orig@mail.gmail.com>', references: '<root@x.com>' } }, { enabled: true, resolveSendToken: okToken, gmailSend: captureSend });
  h.check('GS-13 threading flows: threadId reaches the POST body and In-Reply-To reaches the raw — WITHOUT changing consent',
    threadedSend.sent === true && threadArg === 'thr-7' && /\r\nIn-Reply-To: <orig@mail\.gmail\.com>\r\n/.test(decode(rawArg)) && /Threaded reply body\.$/.test(decode(rawArg)), JSON.stringify({ sent: threadedSend.sent, threadArg }));

  __resetSendGateForTests();
  h.finish();
  process.exit(0);
}
void main();
