// Proof of the Yelp inbound connector (a business-lead SOCIAL channel), mirroring the Instagram
// watcher's proof. Hermetic: no browser, no network — the pure DOM parsers run on fixture HTML, the
// watermark planner runs on plain objects, and pollYelpOnce runs against an INJECTED portal + inbox.
// What the fixtures prove is exactly what production parses (one lane).

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { YelpPollDeps } from '../../server/src/runtime/yelp-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/comms proofs do the same).
initMetaGovernanceTestRuntime('yelp-watcher-');
const h = createResultsHarness('YELP INBOUND CONNECTOR');
h.start();

// A realistic Yelp for Business inbox: one UNREAD messaging thread (Maria) and one READ lead thread
// (Juan). The lead uses an ABSOLUTE biz.yelp.com URL + the /leads/ path to exercise both anchor forms.
const INBOX_HTML = `<div role="list">
  <a href="/messaging/abc123conv"><span>Maria Lopez</span><span>Unread</span><span>Hi, are you open on Sunday?</span></a>
  <a href="https://biz.yelp.com/leads/lead-778899"><span>Juan</span><span>Thanks, see you then</span></a>
</div>`;
const SIGNED_OUT_HTML = `<form action="/login"><input name="email" /><button>Log In</button></form>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { yelpHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendYelpMessage } = await import('../../server/src/runtime/yelp-web-dom.js');
  const { planYelpIngestion, pollYelpOnce, yelpThreadKey } = await import('../../server/src/runtime/yelp-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'Yelp Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // YELP-01 auth-state classifier
  h.check('YELP-01 authenticated HTML → AUTHENTICATED', yelpHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', yelpHtmlAuthState(INBOX_HTML));
  h.check('YELP-01b login HTML → SIGNED_OUT', yelpHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', yelpHtmlAuthState(SIGNED_OUT_HTML));

  // YELP-02 thread extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('YELP-02 extracts both thread rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('YELP-03 only the UNREAD thread is kept', threads.length === 1 && threads[0].title === 'Maria Lopez', JSON.stringify(threads.map((t) => t.title)));
  h.check('YELP-04 thread key is the stable /messaging/ path', threads[0].threadPath === '/messaging/abc123conv', threads[0].threadPath);
  h.check('YELP-04b preview parsed', threads[0].preview === 'Hi, are you open on Sunday?', threads[0].preview);

  // YELP-05 empty / signed-out inbox is named drift, never an empty success
  h.check('YELP-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('YELP-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? '');

  // YELP-06 normalizeThreadPath strips domain/query/hash to the stable path — both anchor forms
  h.check('YELP-06 normalizeThreadPath (messaging, query+hash)', normalizeThreadPath('/messaging/999?x=1#z') === '/messaging/999', normalizeThreadPath('/messaging/999?x=1#z'));
  h.check('YELP-06b normalizeThreadPath (absolute leads URL)', normalizeThreadPath('https://biz.yelp.com/leads/lead-42/detail?foo=1') === '/leads/lead-42', normalizeThreadPath('https://biz.yelp.com/leads/lead-42/detail?foo=1'));

  // YELP-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planYelpIngestion(null, threads);
  h.check('YELP-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new thread after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '/messaging/newconv777', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planYelpIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('YELP-08 a new thread past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && yelpThreadKey(step.ingest[0].thread) === '/messaging/newconv777', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // YELP-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: YelpPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live yelp session' }) };
  const idle = await pollYelpOnce(T, idleDeps);
  h.check('YELP-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // YELP-10 full poll against an INJECTED live portal + inbox → first poll baselines, second ingests the new unread thread.
  let html = INBOX_HTML;
  const liveDeps: YelpPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollYelpOnce(T, liveDeps);
  h.check('YELP-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread lead arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a href="/leads/lead-888999"><span>Nueva Clienta</span><span>New Lead</span><span>Do you deliver?</span></a>\n</div>`);
  const second = await pollYelpOnce(T, liveDeps);
  h.check('YELP-11 next poll ingests the new unread thread', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'yelp');
  h.check('YELP-12 a yelp ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '/leads/lead-888999', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('YELP-13 the queued event carries the readable title + preview', queued[0].contactLabel === 'Nueva Clienta' && queued[0].summary === 'Do you deliver?', `${queued[0].contactLabel} | ${queued[0].summary}`);

  // YELP-14 the governed send refuses a non-conversation path WITHOUT touching a browser page (path guard).
  const refused = await sendYelpMessage({}, 'not-a-thread', 'hi');
  h.check('YELP-14 send refuses a non-conversation path (never touches the page)', refused.ok === false && /is not a Yelp \/messaging\/ or \/leads\/ conversation path/.test(refused.reason ?? ''), refused.reason ?? '');

  h.finish();
}

void main();
