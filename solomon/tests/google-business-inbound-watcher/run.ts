// Proof of the Google Business Messages inbound connector (a SOCIAL channel for the autopilot),
// mirroring the Instagram/Facebook watchers' proofs. Hermetic: no browser, no network — the pure DOM
// parsers run on fixture HTML, the watermark planner runs on plain objects, and pollGoogleBusinessOnce
// runs against an INJECTED portal + inbox. What the fixtures prove is exactly what production parses
// (one lane).
//
// HONEST NOTE (repeated from the connector): Google DEPRECATED standalone Business Messages (sunset
// July 2024). Business messaging now surfaces inside the Google Business Profile / Google Maps business
// dashboard and MAY BE UNAVAILABLE per account. This is the most uncertain of the six connectors; the
// anchors below (a /messages/<conversationId> href or a data-conversation-id) are best-guesses at an
// obfuscated, churning DOM and NEED live tuning against the operator's real inbox — surfaced as drift.

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { GoogleBusinessPollDeps } from '../../server/src/runtime/google-business-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/Facebook/comms proofs do the same).
initMetaGovernanceTestRuntime('google-business-watcher-');
const h = createResultsHarness('GOOGLE BUSINESS MESSAGES INBOUND CONNECTOR');
h.start();

// A realistic inbox: one UNREAD conversation (Maria) and one READ conversation (Juan). GBP hrefs carry
// a conversation id under /messages/; the aria-label + hidden "Unread" span carry the unread signal.
const INBOX_HTML = `<div role="list">
  <a href="/messages/CONV111" aria-label="Maria Lopez, unread"><span>Maria Lopez</span><span>Unread</span><span>hey are you open sunday?</span></a>
  <a href="/messages/CONV444"><span>Juan</span><span>see you then</span></a>
</div>`;
// The second supported anchor form: an element carrying a data-conversation-id (no href).
const DATA_ID_HTML = `<div role="grid"><div data-conversation-id="ZZ42" aria-label="Ana, unread"><span>Ana</span><span>Unread</span><span>precio?</span></div></div>`;
const SIGNED_OUT_HTML = `<form action="https://accounts.google.com/signin"><input type="email" name="identifier" /><button>Sign in</button></form>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { googleBusinessHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendGoogleBusinessMessage } = await import('../../server/src/runtime/google-business-web-dom.js');
  const { planGoogleBusinessIngestion, pollGoogleBusinessOnce, googleBusinessThreadKey, googleBusinessInterimAckDraft } = await import('../../server/src/runtime/google-business-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'GB Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // GB-01 auth-state classifier
  h.check('GB-01 authenticated HTML → AUTHENTICATED', googleBusinessHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', googleBusinessHtmlAuthState(INBOX_HTML));
  h.check('GB-01b Google sign-in HTML → SIGNED_OUT', googleBusinessHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', googleBusinessHtmlAuthState(SIGNED_OUT_HTML));

  // GB-02 thread extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('GB-02 extracts both conversation rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('GB-03 only the UNREAD conversation is kept', threads.length === 1 && threads[0].title === 'Maria Lopez', JSON.stringify(threads.map((t) => t.title)));
  h.check('GB-04 thread key is the stable /messages/ path', threads[0].threadPath === '/messages/CONV111', threads[0].threadPath);
  h.check('GB-04b preview parsed', threads[0].preview === 'hey are you open sunday?', threads[0].preview);

  // GB-04c the SECOND anchor form (data-conversation-id, no href) is extracted just as well.
  const dataRows = extractThreadRowsFromHtml(DATA_ID_HTML);
  const dataThreads = parseUnreadThreads(dataRows.rows).threads;
  h.check('GB-04c data-conversation-id anchor → stable /messages/ key', dataRows.rows.length === 1 && dataThreads.length === 1 && dataThreads[0].threadPath === '/messages/ZZ42', JSON.stringify(dataThreads.map((t) => t.threadPath)));

  // GB-05 empty / signed-out inbox is named drift, never an empty success
  h.check('GB-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('GB-05b signed-out HTML → drift names the sign-in screen', /sign-in screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? '');

  // GB-06 normalizeThreadPath strips host/query/hash to the stable conversation path
  h.check('GB-06 normalizeThreadPath', normalizeThreadPath('https://business.google.com/messages/CONV999?foo=1#x') === '/messages/CONV999', normalizeThreadPath('https://business.google.com/messages/CONV999?foo=1#x'));

  // GB-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planGoogleBusinessIngestion(null, threads);
  h.check('GB-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new thread after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '/messages/CONV777', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planGoogleBusinessIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('GB-08 a new thread past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && googleBusinessThreadKey(step.ingest[0].thread) === '/messages/CONV777', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // GB-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: GoogleBusinessPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live google_business session' }) };
  const idle = await pollGoogleBusinessOnce(T, idleDeps);
  h.check('GB-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // GB-10 full poll against an INJECTED live portal + inbox → first poll baselines, second ingests the new unread thread.
  let html = INBOX_HTML;
  const liveDeps: GoogleBusinessPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollGoogleBusinessOnce(T, liveDeps);
  h.check('GB-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread thread arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a href="/messages/CONV888" aria-label="Nueva Clienta, unread"><span>Nueva Clienta</span><span>Unread</span><span>tienen envios?</span></a>\n</div>`);
  const second = await pollGoogleBusinessOnce(T, liveDeps);
  h.check('GB-11 next poll ingests the new unread thread', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'google_business');
  h.check('GB-12 a google_business ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '/messages/CONV888', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('GB-13 the queued event carries the readable title + preview', queued[0].contactLabel === 'Nueva Clienta' && queued[0].summary === 'tienen envios?', `${queued[0].contactLabel} | ${queued[0].summary}`);

  // GB-14 the governed send refuses a non-/messages/ path WITHOUT touching a browser page (path guard).
  const refused = await sendGoogleBusinessMessage({}, 'not-a-thread', 'hi');
  h.check('GB-14 send refuses a non-conversation path (never touches the page)', refused.ok === false && /not a \/messages\/ conversation path/.test(refused.reason ?? ''), refused.reason ?? '');

  // GB-15 the group interim ack differs from the 1:1 ack (group-aware drafting).
  h.check('GB-15 group vs 1:1 interim ack drafts differ', googleBusinessInterimAckDraft(true) !== googleBusinessInterimAckDraft(false) && /this chat/i.test(googleBusinessInterimAckDraft(true)), googleBusinessInterimAckDraft(true));

  h.finish();
}

void main();
