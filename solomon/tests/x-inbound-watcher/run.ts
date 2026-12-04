// Proof of the X (Twitter DMs) inbound connector (a SOCIAL channel of the autopilot), mirroring the
// Instagram watcher's proof. Hermetic: no browser, no network — the pure DOM parsers run on fixture
// HTML, the watermark planner runs on plain objects, and pollXOnce runs against an INJECTED portal +
// inbox. What the fixtures prove is exactly what production parses (one lane).

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { XPollDeps } from '../../server/src/runtime/x-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/WhatsApp/comms proofs do the same).
initMetaGovernanceTestRuntime('x-watcher-');
const h = createResultsHarness('X (TWITTER DMs) INBOUND CONNECTOR');
h.start();

// A realistic inbox: one UNREAD 1:1 (Maria, screen-reader "Unread"), one READ 1:1 (Juan), and one
// UNREAD GROUP (aria-label unread, multi-participant name).
const INBOX_HTML = `<div data-testid="DmScrollerContainer">
  <a href="/messages/111-222" data-testid="conversation"><span>Maria Lopez</span><span>Unread</span><span>hey are you open sunday?</span></a>
  <a href="/messages/333-444" data-testid="conversation"><span>Juan</span><span>see you then</span></a>
  <a href="/messages/900900900" data-testid="conversation" aria-label="Unread conversation"><span>Ana, Beto and 2 others</span><span>who's bringing chips?</span></a>
</div>`;
const SIGNED_OUT_HTML = `<div><form><input name="text" autocomplete="username" /></form><span>Sign in to X</span></div>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { xHtmlAuthState, extractXThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendXMessage } = await import('../../server/src/runtime/x-web-dom.js');
  const { planXIngestion, pollXOnce, xThreadKey } = await import('../../server/src/runtime/x-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'X Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // X-01 auth-state classifier
  h.check('X-01 authenticated HTML → AUTHENTICATED', xHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', xHtmlAuthState(INBOX_HTML));
  h.check('X-01b login HTML → SIGNED_OUT', xHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', xHtmlAuthState(SIGNED_OUT_HTML));

  // X-02 thread extraction + unread parse
  const { rows, drift } = extractXThreadRowsFromHtml(INBOX_HTML);
  h.check('X-02 extracts all three conversation rows, no drift', rows.length === 3 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('X-03 only the UNREAD conversations are kept (Maria + the group)', threads.length === 2 && threads.some((t) => t.title === 'Maria Lopez'), JSON.stringify(threads.map((t) => t.title)));
  const maria = threads.find((t) => t.title === 'Maria Lopez');
  h.check('X-04 thread key is the stable /messages/<id> path', maria?.threadPath === '/messages/111-222', maria?.threadPath ?? '(none)');
  h.check('X-04b preview parsed', maria?.preview === 'hey are you open sunday?', maria?.preview ?? '(none)');
  const group = threads.find((t) => /others/.test(t.title));
  h.check('X-03b the multi-participant conversation is flagged isGroup (unread via aria-label)', !!group && group.isGroup === true && group.threadPath === '/messages/900900900', JSON.stringify(group));

  // X-05 empty / signed-out inbox is named drift, never an empty success
  h.check('X-05 empty HTML → drift', extractXThreadRowsFromHtml('').drift.length > 0, extractXThreadRowsFromHtml('').drift[0] ?? '');
  h.check('X-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractXThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), extractXThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? '');

  // X-06 normalizeThreadPath strips query/hash to the stable path
  h.check('X-06 normalizeThreadPath strips query/hash', normalizeThreadPath('/messages/999-888?x=1#z') === '/messages/999-888', normalizeThreadPath('/messages/999-888?x=1#z'));
  h.check('X-06b normalizeThreadPath does NOT treat /messages/compose as a conversation', normalizeThreadPath('/messages/compose') === '/messages/compose', normalizeThreadPath('/messages/compose'));

  // X-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planXIngestion(null, threads);
  h.check('X-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new conversation after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '/messages/777-000', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planXIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('X-08 a new conversation past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && xThreadKey(step.ingest[0].thread) === '/messages/777-000', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // X-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: XPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live x session' }) };
  const idle = await pollXOnce(T, idleDeps);
  h.check('X-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // X-10 full poll against an INJECTED live portal + inbox → first poll baselines, second ingests the new unread conversation.
  let html = INBOX_HTML;
  const liveDeps: XPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollXOnce(T, liveDeps);
  h.check('X-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread conversation arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a href="/messages/888-999" data-testid="conversation"><span>Nueva Clienta</span><span>Unread</span><span>do you ship?</span></a>\n</div>`);
  const second = await pollXOnce(T, liveDeps);
  h.check('X-11 next poll ingests the new unread conversation', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'x');
  h.check('X-12 an x ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '/messages/888-999', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('X-13 the queued event carries the readable title + preview + channel', queued[0].channel === 'x' && queued[0].contactLabel === 'Nueva Clienta' && queued[0].summary === 'do you ship?', `${queued[0].channel} | ${queued[0].contactLabel} | ${queued[0].summary}`);

  // X-14 the governed send refuses a non-/messages path WITHOUT touching a browser page (path guard).
  const refused = await sendXMessage({}, 'not-a-thread', 'hi');
  h.check('X-14 send refuses a non-thread path (never touches the page)', refused.ok === false && /not a \/messages\//.test(refused.reason ?? ''), refused.reason ?? '');
  // X-15 the guard is on the full conversation-id shape, so route-like paths (/messages/compose) are refused too.
  const refusedCompose = await sendXMessage({}, '/messages/compose', 'hi');
  h.check('X-15 send refuses /messages/compose (route, not a conversation id)', refusedCompose.ok === false && /not a \/messages\//.test(refusedCompose.reason ?? ''), refusedCompose.reason ?? '');

  h.finish();
}

void main();
