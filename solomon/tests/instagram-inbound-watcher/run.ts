// Proof of the Instagram inbound connector (the autopilot's first SOCIAL channel), mirroring the
// WhatsApp watcher's proof. Hermetic: no browser, no network — the pure DOM parsers run on fixture
// HTML, the watermark planner runs on plain objects, and pollInstagramOnce runs against an INJECTED
// portal + inbox. What the fixtures prove is exactly what production parses (one lane).

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { InstagramPollDeps } from '../../server/src/runtime/instagram-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the WhatsApp/comms proofs do the same).
initMetaGovernanceTestRuntime('instagram-watcher-');
const h = createResultsHarness('INSTAGRAM INBOUND CONNECTOR');
h.start();

// A realistic inbox: one UNREAD thread (Maria) and one READ thread (Juan).
const INBOX_HTML = `<div role="list">
  <a href="/direct/t/111222333/"><span>Maria Lopez</span><span>Unread</span><span>hey are you open sunday?</span></a>
  <a href="/direct/t/444555666/"><span>Juan</span><span>see you then</span></a>
</div>`;
const SIGNED_OUT_HTML = `<form><input name="username" /></form>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { instagramHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendInstagramMessage } = await import('../../server/src/runtime/instagram-web-dom.js');
  const { planInstagramIngestion, pollInstagramOnce, instagramThreadKey } = await import('../../server/src/runtime/instagram-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'IG Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // IG-01 auth-state classifier
  h.check('IG-01 authenticated HTML → AUTHENTICATED', instagramHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', instagramHtmlAuthState(INBOX_HTML));
  h.check('IG-01b login HTML → SIGNED_OUT', instagramHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', instagramHtmlAuthState(SIGNED_OUT_HTML));

  // IG-02 thread extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('IG-02 extracts both thread rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('IG-03 only the UNREAD thread is kept', threads.length === 1 && threads[0].title === 'Maria Lopez', JSON.stringify(threads.map((t) => t.title)));
  h.check('IG-04 thread key is the stable /direct/t/ path', threads[0].threadPath === '/direct/t/111222333/', threads[0].threadPath);
  h.check('IG-04b preview parsed', threads[0].preview === 'hey are you open sunday?', threads[0].preview);

  // IG-05 empty / signed-out inbox is named drift, never an empty success
  h.check('IG-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('IG-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), '');

  // IG-06 normalizeThreadPath strips query/hash to the stable path
  h.check('IG-06 normalizeThreadPath', normalizeThreadPath('/direct/t/999/?x=1#z') === '/direct/t/999/', normalizeThreadPath('/direct/t/999/?x=1#z'));

  // IG-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planInstagramIngestion(null, threads);
  h.check('IG-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new thread after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '/direct/t/777/', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planInstagramIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('IG-08 a new thread past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && instagramThreadKey(step.ingest[0].thread) === '/direct/t/777/', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // IG-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: InstagramPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live instagram session' }) };
  const idle = await pollInstagramOnce(T, idleDeps);
  h.check('IG-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // IG-10 full poll against an INJECTED live portal + inbox → first poll baselines, second ingests the new unread thread.
  let html = INBOX_HTML;
  const liveDeps: InstagramPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollInstagramOnce(T, liveDeps);
  h.check('IG-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread thread arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a href="/direct/t/888999/"><span>Nueva Clienta</span><span>Unread</span><span>tienen envios?</span></a>\n</div>`);
  const second = await pollInstagramOnce(T, liveDeps);
  h.check('IG-11 next poll ingests the new unread thread', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'instagram');
  h.check('IG-12 an instagram ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '/direct/t/888999/', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('IG-13 the queued event carries the readable title + preview', queued[0].contactLabel === 'Nueva Clienta' && queued[0].summary === 'tienen envios?', `${queued[0].contactLabel} | ${queued[0].summary}`);

  // IG-14 the governed send refuses a non-/direct/t path WITHOUT touching a browser page (path guard).
  const refused = await sendInstagramMessage({}, 'not-a-thread', 'hi');
  h.check('IG-14 send refuses a non-thread path (never touches the page)', refused.ok === false && /not a \/direct\/t\//.test(refused.reason ?? ''), refused.reason ?? '');

  h.finish();
}

void main();
