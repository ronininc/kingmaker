// Proof of the Telegram inbound connector (a SOCIAL channel for the autopilot), mirroring the
// Instagram/Facebook watcher proofs. Hermetic: no browser, no network — the pure DOM parsers run on
// fixture HTML, the watermark planner runs on plain objects, and pollTelegramOnce runs against an
// INJECTED portal + chat list. What the fixtures prove is exactly what production parses (one lane).

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { TelegramPollDeps } from '../../server/src/runtime/telegram-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/WhatsApp/comms proofs do the same).
initMetaGovernanceTestRuntime('telegram-watcher-');
const h = createResultsHarness('TELEGRAM INBOUND CONNECTOR');
h.start();

// A realistic Telegram Web A chat list: one UNREAD chat (Maria, badge) and one READ chat (Juan). The
// peer id lives in data-peer-id + the #<peerId> href; the unread count is a `.unread` badge span. Only
// ONE </div> (the container) so the "new chat" fixture below can .replace the closing tag cleanly.
const INBOX_HTML = `<div class="chat-list">
  <a class="Chat" data-peer-id="111222333" href="#111222333"><span class="title">Maria Lopez</span><span class="preview">hey are you open sunday?</span><span class="unread">1</span></a>
  <a class="Chat" data-peer-id="444555666" href="#444555666"><span class="title">Juan</span><span class="preview">see you then</span></a>
</div>`;
const SIGNED_OUT_HTML = `<div class="qr-container"><canvas></canvas></div><div>Log in to Telegram</div>`;
// A group/channel carries a NEGATIVE peer id — Telegram's stable structural distinction from a 1:1.
const GROUP_HTML = `<div class="chat-list"><a class="Chat" data-peer-id="-1001234567" href="#-1001234567"><span class="title">Barrio Group</span><span class="preview">hola a todos</span><span class="unread">5</span></a></div>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { telegramHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendTelegramMessage } = await import('../../server/src/runtime/telegram-web-dom.js');
  const { planTelegramIngestion, pollTelegramOnce, telegramThreadKey, telegramInterimAckDraft } = await import('../../server/src/runtime/telegram-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'TG Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // TG-01 auth-state classifier
  h.check('TG-01 authenticated HTML → AUTHENTICATED', telegramHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', telegramHtmlAuthState(INBOX_HTML));
  h.check('TG-01b login HTML → SIGNED_OUT', telegramHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', telegramHtmlAuthState(SIGNED_OUT_HTML));

  // TG-02 chat extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('TG-02 extracts both chat rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('TG-03 only the UNREAD chat is kept', threads.length === 1 && threads[0].title === 'Maria Lopez', JSON.stringify(threads.map((t) => t.title)));
  h.check('TG-04 chat key is the stable #<peerId> hash', threads[0].threadPath === '#111222333', threads[0].threadPath);
  h.check('TG-04b preview parsed (badge span not mistaken for preview)', threads[0].preview === 'hey are you open sunday?', threads[0].preview);

  // TG-05 empty / signed-out chat list is named drift, never an empty success
  h.check('TG-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('TG-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), '');

  // TG-06 normalizeThreadPath strips query/hash junk to the stable #<peerId>; a bare id is promoted.
  h.check('TG-06 normalizeThreadPath strips query', normalizeThreadPath('#999?x=1') === '#999', normalizeThreadPath('#999?x=1'));
  h.check('TG-06b normalizeThreadPath promotes a bare peer id', normalizeThreadPath('888') === '#888', normalizeThreadPath('888'));

  // TG-07 group/channel detection: a NEGATIVE peer id → isGroup, and the interim ack differs from a 1:1.
  const group = extractThreadRowsFromHtml(GROUP_HTML);
  h.check('TG-07 negative peer id → isGroup, stable key', group.rows[0]?.isGroup === true && group.rows[0]?.threadPath === '#-1001234567', JSON.stringify({ g: group.rows[0]?.isGroup, k: group.rows[0]?.threadPath }));
  h.check('TG-07b group interim ack differs from 1:1', telegramInterimAckDraft(true) !== telegramInterimAckDraft(false), '');

  // TG-08 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planTelegramIngestion(null, threads);
  h.check('TG-08 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new chat after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '#777', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planTelegramIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('TG-09 a new chat past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && telegramThreadKey(step.ingest[0].thread) === '#777', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // TG-10 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: TelegramPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live telegram session' }) };
  const idle = await pollTelegramOnce(T, idleDeps);
  h.check('TG-10 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // TG-11 full poll against an INJECTED live portal + chat list → first poll baselines, second ingests the new unread chat.
  let html = INBOX_HTML;
  const liveDeps: TelegramPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollTelegramOnce(T, liveDeps);
  h.check('TG-11 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread chat arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a class="Chat" data-peer-id="888999" href="#888999"><span class="title">Nueva Clienta</span><span class="preview">tienen envios?</span><span class="unread">2</span></a>\n</div>`);
  const second = await pollTelegramOnce(T, liveDeps);
  h.check('TG-12 next poll ingests the new unread chat', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'telegram');
  h.check('TG-13 a telegram ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '#888999', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('TG-14 the queued event carries the readable title + preview', queued[0].contactLabel === 'Nueva Clienta' && queued[0].summary === 'tienen envios?', `${queued[0].contactLabel} | ${queued[0].summary}`);

  // TG-15 the governed send refuses a non-#<peerId> key WITHOUT touching a browser page (path guard).
  const refused = await sendTelegramMessage({}, 'not-a-chat', 'hi');
  h.check('TG-15 send refuses a non-#<peerId> key (never touches the page)', refused.ok === false && /not a #/.test(refused.reason ?? ''), refused.reason ?? '');

  h.finish();
}

void main();
