// Proof of the TikTok inbound connector (a SOCIAL channel of the comms autopilot), mirroring the
// Instagram watcher's proof. Hermetic: no browser, no network — the pure DOM parsers run on fixture
// HTML, the watermark planner runs on plain objects, and pollTiktokOnce runs against an INJECTED
// portal + inbox. What the fixtures prove is exactly what production parses (one lane).
//
// HONEST CAVEAT: TikTok's DM DOM is the most fragile of the four social lanes (no stable per-thread
// href — see tiktok-web-dom.ts). These fixtures encode the anchors we CHOSE — data-e2e="chat-list-item"
// rows + an @handle recovered from a /@ profile link OR a data-e2e handle element. Those exact hooks
// will need live tuning against the operator's real inbox; a miss surfaces as TIKTOK_DOM_DRIFT here,
// never a faked pass.

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { TiktokPollDeps } from '../../server/src/runtime/tiktok-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/WhatsApp/comms proofs do the same).
initMetaGovernanceTestRuntime('tiktok-watcher-');
const h = createResultsHarness('TIKTOK INBOUND CONNECTOR');
h.start();

// A realistic inbox: one UNREAD thread (Maria, linked to /@marialopez) and one READ thread (Juan).
const INBOX_HTML = `<div data-e2e="chat-list">
  <div data-e2e="chat-list-item">
    <a href="/@marialopez"></a>
    <span>Maria Lopez</span>
    <span data-e2e="chat-list-item-unread">Unread</span>
    <span>hey are you open sunday?</span>
  </div>
  <div data-e2e="chat-list-item">
    <a href="/@juan"></a>
    <span>Juan</span>
    <span>see you then</span>
  </div>
</div>`;
// The same inbox after a NEW unread DM (Nueva Clienta) arrives.
const INBOX_HTML_2 = `<div data-e2e="chat-list">
  <div data-e2e="chat-list-item">
    <a href="/@marialopez"></a>
    <span>Maria Lopez</span>
    <span data-e2e="chat-list-item-unread">Unread</span>
    <span>hey are you open sunday?</span>
  </div>
  <div data-e2e="chat-list-item">
    <a href="/@juan"></a>
    <span>Juan</span>
    <span>see you then</span>
  </div>
  <div data-e2e="chat-list-item">
    <a href="/@nuevaclienta"></a>
    <span>Nueva Clienta</span>
    <span data-e2e="chat-list-item-unread">Unread</span>
    <span>tienen envios?</span>
  </div>
</div>`;
const SIGNED_OUT_HTML = `<div data-e2e="top-login-button">Log in to TikTok</div>`;
// A row with NO /@ profile link — the @handle is recovered from a data-e2e handle element instead
// (the documented last-resort key path unique to TikTok).
const NO_HREF_ROW = `<div data-e2e="chat-list">
  <div data-e2e="chat-list-item">
    <span>Nueva Clienta</span>
    <span data-e2e="chat-list-user-unique-id">@nuevacli</span>
    <span data-e2e="chat-list-item-unread">Unread</span>
    <span>tienen envios?</span>
  </div>
</div>`;
// An UNREAD row with no recoverable @handle or user id at all — must be DRIFT, never a silent skip.
const KEYLESS_UNREAD_ROW = `<div data-e2e="chat-list">
  <div data-e2e="chat-list-item">
    <span>Mystery User</span>
    <span data-e2e="chat-list-item-unread">Unread</span>
    <span>hola</span>
  </div>
</div>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { tiktokHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, isTiktokThreadKey, sendTiktokMessage } = await import('../../server/src/runtime/tiktok-web-dom.js');
  const { planTiktokIngestion, pollTiktokOnce, tiktokThreadKey } = await import('../../server/src/runtime/tiktok-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'TikTok Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // TT-01 auth-state classifier
  h.check('TT-01 authenticated HTML → AUTHENTICATED', tiktokHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', tiktokHtmlAuthState(INBOX_HTML));
  h.check('TT-01b login HTML → SIGNED_OUT', tiktokHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', tiktokHtmlAuthState(SIGNED_OUT_HTML));

  // TT-02 thread extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('TT-02 extracts both thread rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('TT-03 only the UNREAD thread is kept', threads.length === 1 && threads[0].title === 'Maria Lopez', JSON.stringify(threads.map((t) => t.title)));
  h.check('TT-04 thread key is the stable @handle', threads[0].threadPath === '@marialopez', threads[0].threadPath);
  h.check('TT-04b preview parsed', threads[0].preview === 'hey are you open sunday?', threads[0].preview);

  // TT-05 empty / signed-out inbox is named drift, never an empty success
  h.check('TT-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('TT-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? '');

  // TT-06 normalizeThreadPath canonicalizes @handle forms (bare / path / full url), lowercased
  h.check('TT-06 normalizeThreadPath @handle forms', normalizeThreadPath('@Maria') === '@maria' && normalizeThreadPath('https://www.tiktok.com/@Maria?lang=en') === '@maria', `${normalizeThreadPath('@Maria')} | ${normalizeThreadPath('https://www.tiktok.com/@Maria?lang=en')}`);
  // TT-06b normalizeThreadPath canonicalizes user/<id> conversation ids
  h.check('TT-06b normalizeThreadPath user/<id>', normalizeThreadPath('/user/999888/') === 'user/999888' && normalizeThreadPath('123456') === 'user/123456', `${normalizeThreadPath('/user/999888/')} | ${normalizeThreadPath('123456')}`);
  // TT-06c isTiktokThreadKey predicate (the send guard's shape check)
  h.check('TT-06c isTiktokThreadKey accepts @handle + user/<id>, rejects garbage', isTiktokThreadKey('@marialopez') && isTiktokThreadKey('user/123456') && !isTiktokThreadKey('not-a-thread'), `${isTiktokThreadKey('@marialopez')}/${isTiktokThreadKey('user/123456')}/${isTiktokThreadKey('not-a-thread')}`);

  // TT-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planTiktokIngestion(null, threads);
  h.check('TT-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new thread after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '@nuevo', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planTiktokIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('TT-08 a new thread past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && tiktokThreadKey(step.ingest[0].thread) === '@nuevo', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // TT-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: TiktokPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live tiktok session' }) };
  const idle = await pollTiktokOnce(T, idleDeps);
  h.check('TT-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // TT-10 full poll against an INJECTED live portal + inbox → first poll baselines, second ingests the new unread thread.
  let html = INBOX_HTML;
  const liveDeps: TiktokPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollTiktokOnce(T, liveDeps);
  h.check('TT-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread thread arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML_2;
  const second = await pollTiktokOnce(T, liveDeps);
  h.check('TT-11 next poll ingests the new unread thread', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'tiktok');
  h.check('TT-12 a tiktok ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '@nuevaclienta', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('TT-13 the queued event carries the readable nickname + preview', queued[0].contactLabel === 'Nueva Clienta' && queued[0].summary === 'tienen envios?', `${queued[0].contactLabel} | ${queued[0].summary}`);

  // TT-14 the governed send refuses a non-@handle/user-id key WITHOUT touching a browser page (path guard).
  const refused = await sendTiktokMessage({}, 'not-a-thread', 'hi');
  h.check('TT-14 send refuses a non-thread key (never touches the page)', refused.ok === false && /not a recognizable @handle or user\/<id>/.test(refused.reason ?? ''), refused.reason ?? '');

  // TT-15 the documented handle-from-data-e2e fallback (no /@ href) still recovers a stable @handle.
  const noHref = parseUnreadThreads(extractThreadRowsFromHtml(NO_HREF_ROW).rows);
  h.check('TT-15 @handle recovered from a data-e2e handle element (no href)', noHref.threads.length === 1 && noHref.threads[0].threadPath === '@nuevacli', JSON.stringify(noHref.threads.map((t) => t.threadPath)));

  // TT-16 an UNREAD row with no recoverable @handle/user-id is DRIFT, never a silent skip.
  const keyless = parseUnreadThreads(extractThreadRowsFromHtml(KEYLESS_UNREAD_ROW).rows);
  h.check('TT-16 keyless unread row → drift, 0 threads (never silent skip)', keyless.threads.length === 0 && keyless.drift.length > 0 && /no recoverable @handle or user id/i.test(keyless.drift[0] ?? ''), JSON.stringify({ threads: keyless.threads.length, drift: keyless.drift }));

  h.finish();
}

void main();
