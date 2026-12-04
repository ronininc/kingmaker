// Proof of the Nextdoor inbound connector (a SOCIAL channel for the autopilot), mirroring the
// Instagram/Facebook watchers' proofs. Hermetic: no browser, no network — the pure DOM parsers run
// on fixture HTML, the watermark planner runs on plain objects, and pollNextdoorOnce runs against an
// INJECTED portal + inbox. What the fixtures prove is exactly what production parses (one lane).

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { NextdoorPollDeps } from '../../server/src/runtime/nextdoor-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/Facebook/WhatsApp/comms proofs do the same).
initMetaGovernanceTestRuntime('nextdoor-watcher-');
const h = createResultsHarness('NEXTDOOR INBOUND CONNECTOR');
h.start();

// A realistic inbox: one UNREAD conversation (Maria) and one READ conversation (Juan).
const INBOX_HTML = `<div role="list">
  <a href="/inbox/111222333/" aria-label="Maria Lopez, unread"><span>Maria Lopez</span><span>Unread</span><span>hey are you open sunday?</span></a>
  <a href="/inbox/444555666/"><span>Juan</span><span>see you then</span></a>
</div>`;
const SIGNED_OUT_HTML = `<form action="/login"><input name="email" /></form>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { nextdoorHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendNextdoorMessage } = await import('../../server/src/runtime/nextdoor-web-dom.js');
  const { planNextdoorIngestion, pollNextdoorOnce, nextdoorThreadKey } = await import('../../server/src/runtime/nextdoor-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'ND Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // ND-01 auth-state classifier
  h.check('ND-01 authenticated HTML → AUTHENTICATED', nextdoorHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', nextdoorHtmlAuthState(INBOX_HTML));
  h.check('ND-01b login HTML → SIGNED_OUT', nextdoorHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', nextdoorHtmlAuthState(SIGNED_OUT_HTML));

  // ND-02 thread extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('ND-02 extracts both conversation rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('ND-03 only the UNREAD conversation is kept', threads.length === 1 && threads[0].title === 'Maria Lopez', JSON.stringify(threads.map((t) => t.title)));
  h.check('ND-04 thread key is the stable /inbox/ path', threads[0].threadPath === '/inbox/111222333/', threads[0].threadPath);
  h.check('ND-04b preview parsed', threads[0].preview === 'hey are you open sunday?', threads[0].preview);

  // ND-05 empty / signed-out inbox is named drift, never an empty success
  h.check('ND-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('ND-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), '');

  // ND-06 normalizeThreadPath strips query/hash to the stable path (both surfaces)
  h.check('ND-06 normalizeThreadPath /inbox/', normalizeThreadPath('/inbox/999/?x=1#z') === '/inbox/999/', normalizeThreadPath('/inbox/999/?x=1#z'));
  h.check('ND-06b normalizeThreadPath /messages/', normalizeThreadPath('/messages/abc-42/?ref=email') === '/messages/abc-42/', normalizeThreadPath('/messages/abc-42/?ref=email'));

  // ND-06c the alternate /messages/ business surface also extracts + is kept when unread
  const MESSAGES_HTML = `<div role="grid"><a href="/messages/555/" aria-label="Biz Neighbor, unread"><span>Biz Neighbor</span><span>Unread</span><span>need a quote</span></a></div>`;
  const msg = parseUnreadThreads(extractThreadRowsFromHtml(MESSAGES_HTML).rows);
  h.check('ND-06d /messages/ surface parses an unread conversation', msg.threads.length === 1 && msg.threads[0].threadPath === '/messages/555/', JSON.stringify(msg.threads.map((t) => t.threadPath)));

  // ND-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planNextdoorIngestion(null, threads);
  h.check('ND-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new thread after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '/inbox/777/', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planNextdoorIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('ND-08 a new thread past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && nextdoorThreadKey(step.ingest[0].thread) === '/inbox/777/', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // ND-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: NextdoorPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live nextdoor session' }) };
  const idle = await pollNextdoorOnce(T, idleDeps);
  h.check('ND-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // ND-10 full poll against an INJECTED live portal + inbox → first poll baselines, second ingests the new unread thread.
  let html = INBOX_HTML;
  const liveDeps: NextdoorPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollNextdoorOnce(T, liveDeps);
  h.check('ND-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread thread arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a href="/inbox/888999/" aria-label="Nueva Vecina, unread"><span>Nueva Vecina</span><span>Unread</span><span>tienen envios?</span></a>\n</div>`);
  const second = await pollNextdoorOnce(T, liveDeps);
  h.check('ND-11 next poll ingests the new unread thread', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'nextdoor');
  h.check('ND-12 a nextdoor ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '/inbox/888999/', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('ND-13 the queued event carries the readable title + preview', queued[0].contactLabel === 'Nueva Vecina' && queued[0].summary === 'tienen envios?', `${queued[0].contactLabel} | ${queued[0].summary}`);

  // ND-14 the governed send refuses a non-conversation path WITHOUT touching a browser page (path guard).
  const refused = await sendNextdoorMessage({}, 'not-a-thread', 'hi');
  h.check('ND-14 send refuses a non-conversation path (never touches the page)', refused.ok === false && /not a Nextdoor conversation path/.test(refused.reason ?? ''), refused.reason ?? '');

  // ND-15 the group interim ack differs from the 1:1 ack (group-aware drafting).
  const { nextdoorInterimAckDraft } = await import('../../server/src/runtime/nextdoor-inbound-watcher.js');
  h.check('ND-15 group vs 1:1 interim ack drafts differ', nextdoorInterimAckDraft(true) !== nextdoorInterimAckDraft(false) && /this chat/i.test(nextdoorInterimAckDraft(true)), nextdoorInterimAckDraft(true));

  h.finish();
}

void main();
