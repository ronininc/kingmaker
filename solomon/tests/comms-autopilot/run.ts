// Proof of the comms-autopilot ledger loop — the money loop's ordering must hold:
//   arm → watchers QUEUE interim acks → "solomon report" SHOWS the tail → "send the acks" RELEASES.
// The regression this pins: a report used to flip ACK_QUEUED rows to a REPORTED *state*, erasing the
// release queue so nothing was ever sent. reportedAt is now orthogonal to the ack lifecycle.
// Hermetic: isolated runtime root, no network, no chat.db, no Ollama.

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('comms-autopilot-');
const h = createResultsHarness('COMMS AUTOPILOT LEDGER LOOP');
h.start();

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  initDb();
  try { createTenant('primary', 'Autopilot Test Tenant'); } catch { /* already exists in a reused root */ }
  const {
    appendCommsEvent, listUnreportedCommsEvents, markCommsEventsReported,
    listCommsEventsByState, updateCommsEventState, ackedThreadKeys,
  } = await import('../../server/src/runtime/comms-ledger.js');
  const T = 'primary';

  // A merchant texts while the operator is away: the watcher queues ONE interim ack.
  const queued = appendCommsEvent({ tenantId: T, channel: 'imessage', direction: 'IN', contactHandle: '+16025551212', threadKey: 'thr-a', summary: 'you open sunday?', state: 'ACK_QUEUED', ackDraft: 'Solomon here — got your message, will reply shortly.' });
  appendCommsEvent({ tenantId: T, channel: 'imessage', direction: 'IN', contactHandle: '+16025551212', threadKey: 'thr-a', summary: 'hello?', state: 'NEW' });

  // CA-01 the report shows the unreported tail (both rows) before it is delivered
  const before = listUnreportedCommsEvents(T);
  h.check('CA-01 report sees the unreported tail', before.length === 2, `saw ${before.length}`);

  // "solomon report" delivers the batch.
  const stamped = markCommsEventsReported(T, before.map((e) => e.id));
  h.check('CA-02 report stamps the whole batch reportedAt', stamped === 2, `stamped ${stamped}`);

  // CA-03 THE BLOCKER: the queue SURVIVES the report — "send the acks" still finds the drafted ack.
  const releasable = listCommsEventsByState(T, 'ACK_QUEUED');
  h.check('CA-03 ACK_QUEUED survives the report (release queue intact)', releasable.length === 1 && releasable[0].id === queued.id, `releasable ${releasable.length}`);

  // CA-04 a second report does NOT re-show what was already delivered.
  h.check('CA-04 reported rows leave the unreported tail', listUnreportedCommsEvents(T).length === 0, `still ${listUnreportedCommsEvents(T).length}`);

  // The operator releases: the ack sends, state → ACK_SENT (the release lane's transition).
  updateCommsEventState(T, queued.id, 'ACK_SENT');
  h.check('CA-05 release empties the ACK_QUEUED queue', listCommsEventsByState(T, 'ACK_QUEUED').length === 0, '');
  h.check('CA-06 a sent-but-reported ack does not resurface in the tail', listUnreportedCommsEvents(T).length === 0, '');

  // CA-07 dedup: a thread that already carries an ack is known, so the watcher won't re-ack it.
  const acked = ackedThreadKeys(T);
  h.check('CA-07 ackedThreadKeys reports the drafted/sent thread', acked.has('thr-a'), [...acked].join(','));

  // A genuinely NEW thread arrives AFTER the report — it shows up as new work, its ack releasable.
  const q2 = appendCommsEvent({ tenantId: T, channel: 'whatsapp', direction: 'IN', contactHandle: '52999', threadKey: 'thr-b', summary: 'precio?', state: 'ACK_QUEUED', ackDraft: 'Recibido, ya te contesto.' });
  h.check('CA-08 new thread appears in the next report', listUnreportedCommsEvents(T).some((e) => e.id === q2.id), '');
  h.check('CA-09 a fresh thread with no ack is NOT acked-known (would get its first ack)', !ackedThreadKeys(T).has('thr-never-seen'), '');
  h.check('CA-10 a thread with a queued ack IS acked-known (no duplicate ack next poll)', ackedThreadKeys(T).has('thr-b'), '');

  h.finish();
}

void main();
