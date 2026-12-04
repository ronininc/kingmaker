// Proof of the Facebook Messenger inbound connector (a SOCIAL channel for the autopilot), mirroring
// the Instagram watcher's proof. Hermetic: no browser, no network — the pure DOM parsers run on
// fixture HTML, the watermark planner runs on plain objects, and pollFacebookOnce runs against an
// INJECTED portal + inbox. What the fixtures prove is exactly what production parses (one lane).

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { FacebookPollDeps } from '../../server/src/runtime/facebook-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/WhatsApp/comms proofs do the same).
initMetaGovernanceTestRuntime('facebook-watcher-');
const h = createResultsHarness('FACEBOOK MESSENGER INBOUND CONNECTOR');
h.start();

// A realistic inbox: one UNREAD thread (Maria) and one READ thread (Juan).
const INBOX_HTML = `<div role="grid">
  <a href="/messages/t/111222333/" aria-label="Maria Lopez, unread"><span>Maria Lopez</span><span>Unread</span><span>hey are you open sunday?</span></a>
  <a href="/messages/t/444555666/"><span>Juan</span><span>see you then</span></a>
</div>`;
const SIGNED_OUT_HTML = `<form action="/login"><input name="email" /></form>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { facebookHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendFacebookMessage } = await import('../../server/src/runtime/facebook-web-dom.js');
  const { planFacebookIngestion, pollFacebookOnce, facebookThreadKey } = await import('../../server/src/runtime/facebook-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'FB Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // FB-01 auth-state classifier
  h.check('FB-01 authenticated HTML → AUTHENTICATED', facebookHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', facebookHtmlAuthState(INBOX_HTML));
  h.check('FB-01b login HTML → SIGNED_OUT', facebookHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', facebookHtmlAuthState(SIGNED_OUT_HTML));

  // FB-02 thread extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('FB-02 extracts both thread rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('FB-03 only the UNREAD thread is kept', threads.length === 1 && threads[0].title === 'Maria Lopez', JSON.stringify(threads.map((t) => t.title)));
  h.check('FB-04 thread key is the stable /messages/t/ path', threads[0].threadPath === '/messages/t/111222333/', threads[0].threadPath);
  h.check('FB-04b preview parsed', threads[0].preview === 'hey are you open sunday?', threads[0].preview);

  // FB-05 empty / signed-out inbox is named drift, never an empty success
  h.check('FB-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('FB-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), '');

  // FB-06 normalizeThreadPath strips query/hash to the stable path
  h.check('FB-06 normalizeThreadPath', normalizeThreadPath('/messages/t/999/?x=1#z') === '/messages/t/999/', normalizeThreadPath('/messages/t/999/?x=1#z'));

  // FB-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planFacebookIngestion(null, threads);
  h.check('FB-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new thread after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '/messages/t/777/', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planFacebookIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('FB-08 a new thread past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && facebookThreadKey(step.ingest[0].thread) === '/messages/t/777/', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // FB-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: FacebookPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live facebook session' }) };
  const idle = await pollFacebookOnce(T, idleDeps);
  h.check('FB-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // FB-10 full poll against an INJECTED live portal + inbox → first poll baselines, second ingests the new unread thread.
  let html = INBOX_HTML;
  const liveDeps: FacebookPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollFacebookOnce(T, liveDeps);
  h.check('FB-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread thread arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a href="/messages/t/888999/" aria-label="Nueva Clienta, unread"><span>Nueva Clienta</span><span>Unread</span><span>tienen envios?</span></a>\n</div>`);
  const second = await pollFacebookOnce(T, liveDeps);
  h.check('FB-11 next poll ingests the new unread thread', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'facebook');
  h.check('FB-12 a facebook ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '/messages/t/888999/', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('FB-13 the queued event carries the readable title + preview', queued[0].contactLabel === 'Nueva Clienta' && queued[0].summary === 'tienen envios?', `${queued[0].contactLabel} | ${queued[0].summary}`);

  // FB-14 the governed send refuses a non-/messages/t path WITHOUT touching a browser page (path guard).
  const refused = await sendFacebookMessage({}, 'not-a-thread', 'hi');
  h.check('FB-14 send refuses a non-thread path (never touches the page)', refused.ok === false && /not a \/messages\/t\//.test(refused.reason ?? ''), refused.reason ?? '');

  // FB-15 the group interim ack differs from the 1:1 ack (group-aware drafting).
  const { facebookInterimAckDraft } = await import('../../server/src/runtime/facebook-inbound-watcher.js');
  h.check('FB-15 group vs 1:1 interim ack drafts differ', facebookInterimAckDraft(true) !== facebookInterimAckDraft(false) && /this chat/i.test(facebookInterimAckDraft(true)), facebookInterimAckDraft(true));

  h.finish();
}

void main();
