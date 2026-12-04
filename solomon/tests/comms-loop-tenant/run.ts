// Proof that the morning comms loop + send-gate are TENANT-scoped, not just
// conversation-scoped. conversationId is caller-controlled and predictable, so two
// tenants can pick the SAME id. This test drives tenant A through brief → read →
// draft under a shared conversationId, then has tenant B act on that same id and
// asserts B is fully isolated: B sees no briefed inbox, cannot read A's sender or
// subject, and cannot confirm A's pending draft into a dispatch. A's own draft still
// confirms cleanly, proving the isolation does not break the legitimate path.
import { createResultsHarness } from '../meta-governance/setup.js';
import { triageInbox, type InboxItem } from '../../server/src/runtime/comms-triage.js';
import { startMorningBriefing, readNextItem, draftReply, confirmReply, loopPhase, __resetMorningLoopForTests } from '../../server/src/runtime/comms-morning-loop.js';
import { assertSendAllowed, __resetSendGateForTests } from '../../server/src/runtime/comms-send-gate.js';

const h = createResultsHarness('COMMS LOOP TENANT ISOLATION');
h.start();

// Tenant A's inbox — sensitive sender/subject B must never see.
const items: InboxItem[] = [
  { id: 'm1', from: 'maria@lacarreta.com', fromName: 'Maria Lopez', subject: 'Invoice overdue', snippet: 'The August invoice is past due.', receivedAt: '2026-08-06T08:00:00Z', unread: true },
];
const ctx = { knownContacts: [{ email: 'maria@lacarreta.com', name: 'Maria Lopez', weight: 5 }], now: '2026-08-06T09:00:00Z' };

async function main(): Promise<void> {
  __resetMorningLoopForTests(); __resetSendGateForTests();

  const CID = 'shared-conversation-id'; // BOTH tenants use the exact same id
  const A = 'tenant-a';
  const B = 'tenant-b';
  const prioritized = triageInbox(items, ctx);

  // Tenant A runs the loop up to a pending, unconfirmed draft.
  startMorningBriefing(A, CID, prioritized, { signOffName: 'Yordan' });
  const aRead = readNextItem(A, CID);
  h.check('CLT-01 A reads its own item', aRead.item?.id === 'm1' && aRead.phase === 'awaiting-intent', JSON.stringify({ id: aRead.item?.id, phase: aRead.phase }));
  const aDraft = draftReply(A, CID, { points: ['the invoice is paid'], tone: 'warm' });
  h.check('CLT-02 A has a pending draft awaiting confirmation', aDraft.phase === 'awaiting-confirm', aDraft.phase);

  // ── Tenant B, SAME conversationId, sees NOTHING of A's state ──────────────────
  h.check('CLT-03 B\'s loop phase is idle despite A\'s active loop on the same id', loopPhase(B, CID) === 'idle', loopPhase(B, CID));

  const bRead = readNextItem(B, CID);
  h.check('CLT-04 B cannot read A\'s sender/subject — gets "nothing briefed", no item',
    bRead.item == null && /nothing briefed/i.test(bRead.spoken) && !/maria|invoice/i.test(bRead.spoken),
    JSON.stringify({ item: bRead.item, spoken: bRead.spoken }));

  // B tries to confirm using the shared id — must NOT resolve A's pending draft.
  const bConfirm = confirmReply(B, CID, 'yes send it');
  h.check('CLT-05 B\'s "yes" on the shared id authorizes NO dispatch (A\'s draft is not B\'s to confirm)',
    bConfirm.dispatch == null, JSON.stringify({ dispatch: bConfirm.dispatch }));

  // A's draft is still standing and untouched — A can still confirm it.
  h.check('CLT-06 A\'s draft still awaits confirmation after B\'s interference', loopPhase(A, CID) === 'awaiting-confirm', loopPhase(A, CID));
  const aConfirm = confirmReply(A, CID, 'yes send it');
  h.check('CLT-07 A\'s own "yes" yields a dispatch to A\'s sender',
    aConfirm.dispatch != null && aConfirm.dispatch!.to === 'maria@lacarreta.com', JSON.stringify({ to: aConfirm.dispatch?.to }));
  h.check('CLT-08 A\'s dispatch passes the send-gate assertion',
    (() => { try { assertSendAllowed(aConfirm.dispatch!); return true; } catch { return false; } })(), '');

  __resetMorningLoopForTests(); __resetSendGateForTests();
  h.finish();
  process.exit(0);
}
void main();
