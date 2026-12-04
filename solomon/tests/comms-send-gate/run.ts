#!/usr/bin/env tsx
// COMMS SEND GATE — proves the operator's hard rule holds: no message leaves
// without an explicit, current confirmation, and a confirmation authorises the
// EXACT text that was read back, exactly once.
//
// The failure modes this closes are the ones that make a send gate worth having:
// a send with no confirmation at all; a confirmed message quietly EDITED before it
// goes out; a "no" that still sends; and one approval reused to send twice.

import { createResultsHarness } from '../meta-governance/setup.js';
import {
  proposeReply,
  resolveSendConfirmation,
  assertSendAllowed,
  classifyConfirmation,
  CommsSendGateError,
  __resetSendGateForTests,
  DRAFT_TTL_MS,
} from '../../server/src/runtime/comms-send-gate.js';

function threw(fn: () => unknown): CommsSendGateError | null {
  try {
    fn();
    return null;
  } catch (error) {
    return error instanceof CommsSendGateError ? error : new CommsSendGateError('NO_LIVE_APPROVAL', String(error));
  }
}

const draft = (over: Record<string, string> = {}) => ({
  conversationId: 'conv-1',
  to: 'chris@merchant.example',
  subject: 'Re: your order',
  body: 'Hi Chris — your order ships Monday. Thanks for your patience.',
  ...over,
});

async function main(): Promise<void> {
  const h = createResultsHarness('SOLOMON COMMS SEND GATE');
  h.start();

  // CSG-01: NO CONFIRMATION, NO SEND. An assertion with a never-issued approval id
  // throws — the transport has no live approval to pass through.
  __resetSendGateForTests();
  const unconfirmed = threw(() =>
    assertSendAllowed({ conversationId: 'conv-1', to: draft().to, subject: draft().subject, body: draft().body, approvalId: 'never-issued' }),
  );
  h.check('CSG-01 unconfirmed send refused', unconfirmed?.code === 'NO_LIVE_APPROVAL',
    unconfirmed ? `threw ${unconfirmed.code}` : 'DID NOT THROW — a send with no confirmation went through');

  // CSG-02: propose refuses an empty recipient or empty body — nothing to confirm.
  __resetSendGateForTests();
  const emptyTo = threw(() => proposeReply(draft({ to: '   ' })));
  const emptyBody = threw(() => proposeReply(draft({ body: '   ' })));
  h.check('CSG-02 empty to/body refused at propose', emptyTo?.code === 'EMPTY_FIELD' && emptyBody?.code === 'EMPTY_FIELD',
    `to=${emptyTo?.code ?? 'none'} body=${emptyBody?.code ?? 'none'}`);

  // CSG-03: THE HAPPY PATH. propose → "yes" → assertSendAllowed passes for the
  // SAME text, and returns the recipient it was confirmed for.
  __resetSendGateForTests();
  const proposed = proposeReply(draft());
  const resolved = resolveSendConfirmation('conv-1', 'Yes, send it.');
  let approvalId = '';
  let authorized = false;
  if (resolved.status === 'CONFIRMED') {
    approvalId = resolved.approvalId;
    const auth = assertSendAllowed({ conversationId: 'conv-1', to: draft().to, subject: draft().subject, body: draft().body, approvalId });
    authorized = auth.to === draft().to && auth.conversationId === 'conv-1';
  }
  h.check('CSG-03 propose→yes→assertSendAllowed passes for the same body',
    proposed.status === 'PROPOSED' && resolved.status === 'CONFIRMED' && authorized,
    `propose=${proposed.status} resolve=${resolved.status} authorized=${authorized}`);

  // CSG-04: A CHANGED BODY AFTER CONFIRMATION IS VOID. Confirm one text, try to
  // send a different one on the same approval → refused; re-confirmation required.
  __resetSendGateForTests();
  proposeReply(draft());
  const confirmEdit = resolveSendConfirmation('conv-1', 'yes');
  let editRefused: CommsSendGateError | null = null;
  if (confirmEdit.status === 'CONFIRMED') {
    editRefused = threw(() =>
      assertSendAllowed({ conversationId: 'conv-1', to: draft().to, subject: draft().subject, body: draft().body + ' PS: call me.', approvalId: confirmEdit.approvalId }),
    );
  }
  h.check('CSG-04 editing the body after confirmation invalidates the approval',
    editRefused?.code === 'BODY_CHANGED',
    editRefused ? `threw ${editRefused.code}` : 'DID NOT THROW — an edited message sent on a stale confirmation');

  // CSG-05: "NO" CANCELS, and a send is then refused. An explicit negative drops
  // the draft; there is no approval to send with.
  __resetSendGateForTests();
  proposeReply(draft());
  const cancelled = resolveSendConfirmation('conv-1', "No, don't send that.");
  const afterCancel = threw(() =>
    assertSendAllowed({ conversationId: 'conv-1', to: draft().to, subject: draft().subject, body: draft().body, approvalId: 'anything' }),
  );
  h.check('CSG-05 "no" cancels and the send is refused',
    cancelled.status === 'CANCELLED' && afterCancel?.code === 'NO_LIVE_APPROVAL',
    `resolve=${cancelled.status} send=${afterCancel?.code ?? 'sent'}`);

  // CSG-06: SINGLE USE. One confirmation authorises exactly one send; the second
  // attempt on the same approval id is refused.
  __resetSendGateForTests();
  proposeReply(draft());
  const single = resolveSendConfirmation('conv-1', 'yes');
  let firstSent = false;
  let secondRefused: CommsSendGateError | null = null;
  if (single.status === 'CONFIRMED') {
    assertSendAllowed({ conversationId: 'conv-1', to: draft().to, subject: draft().subject, body: draft().body, approvalId: single.approvalId });
    firstSent = true;
    secondRefused = threw(() =>
      assertSendAllowed({ conversationId: 'conv-1', to: draft().to, subject: draft().subject, body: draft().body, approvalId: single.approvalId }),
    );
  }
  h.check('CSG-06 an approval is single-use — the second send is refused',
    firstSent && secondRefused?.code === 'NO_LIVE_APPROVAL',
    `first=${firstSent} second=${secondRefused?.code ?? 'sent-again'}`);

  // CSG-07: AMBIGUITY IS NOT A YES. A hedge leaves the draft standing (NONE) and
  // mints no approval — nothing is sent on "yes but change the date".
  __resetSendGateForTests();
  proposeReply(draft());
  const hedge = resolveSendConfirmation('conv-1', 'yes but change the date first');
  h.check('CSG-07 a hedged answer does not confirm and leaves the draft standing',
    hedge.status === 'NONE',
    `resolve=${hedge.status}`);

  // CSG-08: EXPIRY. A draft past its 10-minute window resolves EXPIRED, not
  // CONFIRMED, even on an explicit "yes".
  __resetSendGateForTests();
  const t0 = 1_000_000;
  proposeReply(draft(), t0);
  const expired = resolveSendConfirmation('conv-1', 'yes', t0 + DRAFT_TTL_MS + 1);
  h.check('CSG-08 a proposal past its window expires instead of confirming',
    expired.status === 'EXPIRED',
    `resolve=${expired.status}`);

  // CSG-09: APPROVAL CURRENCY. A confirmation whose window has elapsed cannot
  // authorise a send — the transport must re-ask.
  __resetSendGateForTests();
  const c0 = 2_000_000;
  proposeReply(draft(), c0);
  const staleApproval = resolveSendConfirmation('conv-1', 'yes', c0 + 1);
  let staleRefused: CommsSendGateError | null = null;
  if (staleApproval.status === 'CONFIRMED') {
    staleRefused = threw(() =>
      assertSendAllowed({ conversationId: 'conv-1', to: draft().to, subject: draft().subject, body: draft().body, approvalId: staleApproval.approvalId }, c0 + DRAFT_TTL_MS + 5_000),
    );
  }
  h.check('CSG-09 a confirmation past its currency window cannot send',
    staleRefused?.code === 'APPROVAL_EXPIRED',
    staleRefused ? `threw ${staleRefused.code}` : 'DID NOT THROW — a stale confirmation still sent');

  // CSG-10: THE CLASSIFIER FAILS CLOSED. Explicit yes/no map cleanly; a mixed
  // "no ... send it" reads as negative; empty transcript is not a yes.
  h.check('CSG-10 classifier: clean yes/no map, mixed signal is not a yes',
    classifyConfirmation('yes') === 'AFFIRMATIVE'
      && classifyConfirmation('no') === 'NEGATIVE'
      && classifyConfirmation('no, send it') === 'NEGATIVE'
      && classifyConfirmation('') === 'AMBIGUOUS',
    `yes=${classifyConfirmation('yes')} no=${classifyConfirmation('no')} mixed=${classifyConfirmation('no, send it')} empty=${classifyConfirmation('')}`);

  h.finish();
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
