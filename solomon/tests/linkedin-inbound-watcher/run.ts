// Proof of the LinkedIn inbound connector (a SOCIAL channel for the autopilot), mirroring the
// Instagram/Facebook watcher proofs. Hermetic: no browser, no network — the pure DOM parsers run on
// fixture HTML, the watermark planner runs on plain objects, and pollLinkedinOnce runs against an
// INJECTED portal + inbox. What the fixtures prove is exactly what production parses (one lane).

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { LinkedinPollDeps } from '../../server/src/runtime/linkedin-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/comms proofs do the same).
initMetaGovernanceTestRuntime('linkedin-watcher-');
const h = createResultsHarness('LINKEDIN INBOUND CONNECTOR');
h.start();

// A realistic inbox: one UNREAD thread (Priya) and one READ thread (Marcus).
const INBOX_HTML = `<div role="list" class="msg-conversations-container">
  <a href="/messaging/thread/2-abc123==/"><span>Priya Nair</span><span>Unread</span><span>are you open to a quick call?</span></a>
  <a href="/messaging/thread/2-def456==/"><span>Marcus Bell</span><span>sounds good, talk soon</span></a>
</div>`;
const SIGNED_OUT_HTML = `<form><input name="session_key" /></form>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { linkedinHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendLinkedinMessage } = await import('../../server/src/runtime/linkedin-web-dom.js');
  const { planLinkedinIngestion, pollLinkedinOnce, linkedinThreadKey } = await import('../../server/src/runtime/linkedin-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'LinkedIn Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // LI-01 auth-state classifier
  h.check('LI-01 authenticated HTML → AUTHENTICATED', linkedinHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', linkedinHtmlAuthState(INBOX_HTML));
  h.check('LI-01b login HTML → SIGNED_OUT', linkedinHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', linkedinHtmlAuthState(SIGNED_OUT_HTML));

  // LI-02 thread extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('LI-02 extracts both thread rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('LI-03 only the UNREAD thread is kept', threads.length === 1 && threads[0].title === 'Priya Nair', JSON.stringify(threads.map((t) => t.title)));
  h.check('LI-04 thread key is the stable /messaging/thread/ path', threads[0].threadPath === '/messaging/thread/2-abc123==/', threads[0].threadPath);
  h.check('LI-04b preview parsed', threads[0].preview === 'are you open to a quick call?', threads[0].preview);

  // LI-05 empty / signed-out inbox is named drift, never an empty success
  h.check('LI-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('LI-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), '');

  // LI-06 normalizeThreadPath strips query/hash to the stable path
  h.check('LI-06 normalizeThreadPath', normalizeThreadPath('/messaging/thread/2-xyz==/?x=1#z') === '/messaging/thread/2-xyz==/', normalizeThreadPath('/messaging/thread/2-xyz==/?x=1#z'));

  // LI-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planLinkedinIngestion(null, threads);
  h.check('LI-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new thread after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '/messaging/thread/2-new789==/', title: 'Nuevo Contacto', preview: 'precio?', isGroup: false };
  const step = planLinkedinIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('LI-08 a new thread past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && linkedinThreadKey(step.ingest[0].thread) === '/messaging/thread/2-new789==/', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // LI-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: LinkedinPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live linkedin session' }) };
  const idle = await pollLinkedinOnce(T, idleDeps);
  h.check('LI-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // LI-10 full poll against an INJECTED live portal + inbox → first poll baselines, second ingests the new unread thread.
  let html = INBOX_HTML;
  const liveDeps: LinkedinPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollLinkedinOnce(T, liveDeps);
  h.check('LI-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread thread arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a href="/messaging/thread/2-ghi000==/"><span>Nueva Recruiter</span><span>Unread</span><span>hiring for a role you'd fit</span></a>\n</div>`);
  const second = await pollLinkedinOnce(T, liveDeps);
  h.check('LI-11 next poll ingests the new unread thread', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'linkedin');
  h.check('LI-12 a linkedin ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '/messaging/thread/2-ghi000==/', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('LI-13 the queued event carries the readable title + preview', queued[0].contactLabel === 'Nueva Recruiter' && queued[0].summary === "hiring for a role you'd fit", `${queued[0].contactLabel} | ${queued[0].summary}`);

  // LI-14 the governed send refuses a non-/messaging/thread path WITHOUT touching a browser page (path guard).
  const refused = await sendLinkedinMessage({}, 'not-a-thread', 'hi');
  h.check('LI-14 send refuses a non-thread path (never touches the page)', refused.ok === false && /not a \/messaging\/thread\//.test(refused.reason ?? ''), refused.reason ?? '');

  h.finish();
}

void main();
