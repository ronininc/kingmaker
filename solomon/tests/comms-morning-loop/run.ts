// Proof of the morning comms loop: brief → read → ask → draft → confirm → authorize. A reply
// is only ever authorized after an explicit "yes" (and the send-gate accepts that exact
// authorization); a "no" authorizes nothing. The loop sends nothing itself.
import { createResultsHarness } from '../meta-governance/setup.js';
import { triageInbox, type InboxItem } from '../../server/src/runtime/comms-triage.js';
import { startMorningBriefing, readNextItem, draftReply, confirmReply, loopPhase, __resetMorningLoopForTests } from '../../server/src/runtime/comms-morning-loop.js';
import { assertSendAllowed, __resetSendGateForTests } from '../../server/src/runtime/comms-send-gate.js';

const h = createResultsHarness('COMMS MORNING LOOP');
h.start();
const threw = (fn: () => unknown, needle: string) => { try { fn(); return false; } catch (e) { return new RegExp(needle, 'i').test(String(e)); } };

const items: InboxItem[] = [
  { id: 'm1', from: 'maria@lacarreta.com', fromName: 'Maria Lopez', subject: 'Invoice overdue', snippet: 'The August invoice is past due.', receivedAt: '2026-08-06T08:00:00Z', unread: true },
  { id: 'm2', from: 'news@promo.example', fromName: 'Weekly Deals', subject: 'Big sale', snippet: 'unsubscribe', receivedAt: '2026-08-05T08:00:00Z', unread: true },
];
const ctx = { knownContacts: [{ email: 'maria@lacarreta.com', name: 'Maria Lopez', weight: 5 }], now: '2026-08-06T09:00:00Z' };

async function main(): Promise<void> {
  __resetMorningLoopForTests(); __resetSendGateForTests();
  const T = 'tenant-a';
  const CID = 'k1';
  const prioritized = triageInbox(items, ctx);

  const brief = startMorningBriefing(T, CID, prioritized, { signOffName: 'Yordan' });
  h.check('MML-01 briefing spoken + phase briefed', brief.phase === 'briefed' && brief.spoken.length > 0 && loopPhase(T, CID) === 'briefed', brief.phase);

  const read = readNextItem(T, CID);
  h.check('MML-02 reads the top (high-priority) item + asks how to reply', read.phase === 'awaiting-intent' && read.item?.id === 'm1' && /how do you want to reply/i.test(read.spoken), JSON.stringify({ phase: read.phase, id: read.item?.id }));

  const draft = draftReply(T, CID, { points: ['the invoice is paid', 'the menu update ships friday'], tone: 'warm' });
  h.check('MML-03 draft proposes a reply + awaits confirmation', draft.phase === 'awaiting-confirm' && draft.spoken.length > 0, draft.phase);

  const confirmed = confirmReply(T, CID, 'yes send it');
  h.check('MML-04 "yes" yields an authorized dispatch to the sender + returns to briefed',
    confirmed.dispatch != null && confirmed.dispatch!.to === 'maria@lacarreta.com' && typeof confirmed.dispatch!.approvalId === 'string' && loopPhase(T, CID) === 'briefed', JSON.stringify({ hasDispatch: !!confirmed.dispatch }));
  h.check('MML-05 the dispatch passes the send-gate assertion (send is truly authorized)',
    (() => { try { assertSendAllowed(confirmed.dispatch!); return true; } catch { return false; } })(), '');

  const read2 = readNextItem(T, CID);
  h.check('MML-06 the next item skips the already-handled one', read2.item?.id === 'm2', read2.item?.id ?? 'none');

  // "no" path authorizes nothing
  __resetMorningLoopForTests(); __resetSendGateForTests();
  const CID2 = 'k2';
  startMorningBriefing(T, CID2, prioritized);
  readNextItem(T, CID2);
  draftReply(T, CID2, { points: ['cancel that order'] });
  const declined = confirmReply(T, CID2, 'no');
  h.check('MML-07 "no" cancels — no dispatch, and nothing can be sent', declined.dispatch == null && threw(() => assertSendAllowed({ to: 'maria@lacarreta.com', body: 'x', approvalId: 'nope' }), 'approval'), JSON.stringify({ dispatch: declined.dispatch }));

  // draft before selecting an item is refused
  __resetMorningLoopForTests();
  const early = draftReply(T, 'k3', { points: ['hi'] });
  h.check('MML-08 draft before selecting a message is refused', early.phase !== 'awaiting-confirm' && /pick a message/i.test(early.spoken), early.spoken);

  __resetMorningLoopForTests(); __resetSendGateForTests();
  h.finish();
  process.exit(0);
}
void main();
