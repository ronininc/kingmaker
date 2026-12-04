// Proof of the comms turn glue: "good morning" runs the loop; mid-loop utterances are the
// reply then the yes/no; honest when the inbox isn't connected; a non-comms turn is not claimed.
import { createResultsHarness } from '../meta-governance/setup.js';
import { planCommsTurn, replyPointsFromUtterance, type InboxProvider } from '../../server/src/runtime/comms-turn.js';
import { __resetMorningLoopForTests } from '../../server/src/runtime/comms-morning-loop.js';
import { __resetSendGateForTests } from '../../server/src/runtime/comms-send-gate.js';
import { assertSendAllowed } from '../../server/src/runtime/comms-send-gate.js';

const h = createResultsHarness('COMMS TURN GLUE');
h.start();

const connected: InboxProvider = async () => ({ connected: true, items: [
  { id: 'm1', from: 'maria@lacarreta.com', fromName: 'Maria Lopez', subject: 'Invoice overdue', snippet: 'past due', receivedAt: '2026-08-06T08:00:00Z', unread: true, threadId: 'thr-m1', messageIdHeader: '<orig-m1@mail.gmail.com>', references: '<root-m1@lacarreta.com>' },
] });
const notConnected: InboxProvider = async () => ({ connected: false, items: [] });
const ctx = { knownContacts: [{ email: 'maria@lacarreta.com', name: 'Maria Lopez', weight: 5 }], now: '2026-08-06T09:00:00Z' };

async function main(): Promise<void> {
  // CT-08 point extraction strips the lead-in and splits
  h.check('CT-08 replyPointsFromUtterance strips "tell them" and splits on "and"',
    JSON.stringify(replyPointsFromUtterance('tell them the invoice is paid and the menu ships friday')) === JSON.stringify(['the invoice is paid', 'the menu ships friday']), JSON.stringify(replyPointsFromUtterance('tell them the invoice is paid and the menu ships friday')));

  // CT-07 a non-comms turn (idle) is NOT claimed
  __resetMorningLoopForTests(); __resetSendGateForTests();
  const weather = await planCommsTurn({ conversationId: 'w', transcript: 'what is the weather today', tenantId: 'primary', inboxProvider: connected });
  h.check('CT-07 non-comms turn is not claimed', weather.handled === false && weather.spoken === null, JSON.stringify(weather));

  // CT-01 "good morning" → briefing
  __resetMorningLoopForTests(); __resetSendGateForTests();
  const CID = 'k1';
  const brief = await planCommsTurn({ conversationId: CID, transcript: 'good morning', tenantId: 'primary', triageContext: ctx, inboxProvider: connected });
  h.check('CT-01 "good morning" briefs (handled, phase briefed)', brief.handled && brief.phase === 'briefed' && (brief.spoken ?? '').length > 0, JSON.stringify({ handled: brief.handled, phase: brief.phase }));

  // CT-02 no inbox connected → honest
  const noInbox = await planCommsTurn({ conversationId: 'x', transcript: 'triage my inbox', tenantId: 'primary', inboxProvider: notConnected });
  h.check('CT-02 no inbox connected → honest, still handled', noInbox.handled && /not connected/i.test(noInbox.spoken ?? ''), noInbox.spoken ?? '');

  // CT-03 "read the next one" → reads item, awaiting-intent
  const read = await planCommsTurn({ conversationId: CID, transcript: 'read the next one', tenantId: 'primary' });
  h.check('CT-03 "next" reads the item and asks how to reply', read.handled && read.phase === 'awaiting-intent' && /how do you want to reply/i.test(read.spoken ?? ''), read.phase ?? '');

  // CT-04 the reply utterance → drafts, awaiting-confirm
  const draft = await planCommsTurn({ conversationId: CID, transcript: 'tell them the invoice is paid and the menu ships friday', tenantId: 'primary' });
  h.check('CT-04 reply utterance drafts + awaits confirmation', draft.handled && draft.phase === 'awaiting-confirm' && (draft.spoken ?? '').length > 0, draft.phase ?? '');

  // CT-05 "maybe" mid-confirm → re-ask
  const hedge = await planCommsTurn({ conversationId: CID, transcript: 'hmm maybe', tenantId: 'primary' });
  h.check('CT-05 a hedge mid-confirm re-asks yes/no (no send)', hedge.handled && /yes to send.*no to cancel/i.test(hedge.spoken ?? '') && !hedge.dispatch, hedge.spoken ?? '');

  // CT-06 "yes" → authorized dispatch that the send-gate accepts
  const yes = await planCommsTurn({ conversationId: CID, transcript: 'yes send it', tenantId: 'primary' });
  h.check('CT-06 "yes" yields a send-gate-valid dispatch', yes.handled && yes.dispatch != null && (() => { try { assertSendAllowed(yes.dispatch!); return true; } catch { return false; } })(), JSON.stringify({ hasDispatch: !!yes.dispatch }));

  // CT-09 the confirmed dispatch carries the threading hint derived from the replied-to item
  h.check('CT-09 threading (threadId + Message-ID + References) rides with the confirmed dispatch',
    yes.threading?.threadId === 'thr-m1' && yes.threading?.inReplyTo === '<orig-m1@mail.gmail.com>' && yes.threading?.references === '<root-m1@lacarreta.com>', JSON.stringify(yes.threading));

  // CT-10 the CRM contact provider is invoked at the trigger (when no explicit contacts given)
  __resetMorningLoopForTests(); __resetSendGateForTests();
  let contactTenant: string | null = null;
  await planCommsTurn({ conversationId: 'crm1', transcript: 'good morning', tenantId: 'primary', inboxProvider: connected, contactProvider: (t) => { contactTenant = t; return [{ email: '', name: 'Maria Lopez', weight: 100 }]; } });
  h.check('CT-10 the CRM contact provider is consulted at the briefing trigger', contactTenant === 'primary', String(contactTenant));

  __resetMorningLoopForTests(); __resetSendGateForTests();
  h.finish();
  process.exit(0);
}
void main();
