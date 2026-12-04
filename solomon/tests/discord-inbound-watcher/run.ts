// Proof of the Discord inbound connector (another SOCIAL channel for the autopilot), mirroring the
// Instagram watcher's proof. Hermetic: no browser, no network — the pure DOM parsers run on fixture
// HTML, the watermark planner runs on plain objects, and pollDiscordOnce runs against an INJECTED
// portal + DM list. What the fixtures prove is exactly what production parses (one lane).

import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import type { DiscordPollDeps } from '../../server/src/runtime/discord-inbound-watcher.js';

// Env FIRST: set the isolated runtime root before ANY runtime module (which pulls in db.js) is
// imported, so the watcher and the test share ONE database. Runtime modules are imported dynamically
// inside main() for exactly this reason (the Instagram/comms proofs do the same).
initMetaGovernanceTestRuntime('discord-watcher-');
const h = createResultsHarness('DISCORD INBOUND CONNECTOR');
h.start();

// A realistic DM list: one UNREAD DM (Maria, flagged via aria-label) and one READ DM (Juan). Discord's
// stable per-thread key is the /channels/@me/<channelId> href — never the display name.
const INBOX_HTML = `<div role="list">
  <a href="/channels/@me/111222333" aria-label="Maria Lopez, unread messages"><span>Maria Lopez</span><span>hey are you open sunday?</span></a>
  <a href="/channels/@me/444555666"><span>Juan</span><span>see you then</span></a>
</div>`;
// The other unread signal Discord uses: a visually-hidden "Unread" text node (a group DM here).
const UNREAD_TEXTNODE_HTML = `<div role="list">
  <a href="/channels/@me/555777"><span>Alice, Bob, Carol</span><span>Unread</span><span>que hora?</span></a>
</div>`;
// The bare /channels/@me Friends link is NOT a DM — it must never be extracted as a thread.
const FRIENDS_ONLY_HTML = `<div role="list"><a href="/channels/@me"><span>Friends</span></a></div>`;
const SIGNED_OUT_HTML = `<form><input name="email" /></form>`;

async function main(): Promise<void> {
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { discordHtmlAuthState, extractThreadRowsFromHtml, parseUnreadThreads, normalizeThreadPath, sendDiscordMessage } = await import('../../server/src/runtime/discord-web-dom.js');
  const { planDiscordIngestion, pollDiscordOnce, discordThreadKey, discordInterimAckDraft } = await import('../../server/src/runtime/discord-inbound-watcher.js');
  initDb();
  try { createTenant('primary', 'Discord Test Tenant'); } catch { /* exists */ }
  const T = 'primary';

  // DC-01 auth-state classifier
  h.check('DC-01 authenticated HTML → AUTHENTICATED', discordHtmlAuthState(INBOX_HTML) === 'AUTHENTICATED', discordHtmlAuthState(INBOX_HTML));
  h.check('DC-01b login HTML → SIGNED_OUT', discordHtmlAuthState(SIGNED_OUT_HTML) === 'SIGNED_OUT', discordHtmlAuthState(SIGNED_OUT_HTML));
  h.check('DC-01c bare Friends link → not AUTHENTICATED (needs a channel id)', discordHtmlAuthState(FRIENDS_ONLY_HTML) !== 'AUTHENTICATED', discordHtmlAuthState(FRIENDS_ONLY_HTML));

  // DC-02 thread extraction + unread parse
  const { rows, drift } = extractThreadRowsFromHtml(INBOX_HTML);
  h.check('DC-02 extracts both DM rows, no drift', rows.length === 2 && drift.length === 0, `rows=${rows.length} drift=${drift.length}`);
  const { threads } = parseUnreadThreads(rows);
  h.check('DC-03 only the UNREAD DM is kept', threads.length === 1 && threads[0].title === 'Maria Lopez', JSON.stringify(threads.map((t) => t.title)));
  h.check('DC-04 thread key is the stable /channels/@me/<id> path', threads[0].threadPath === '/channels/@me/111222333', threads[0].threadPath);
  h.check('DC-04b preview parsed', threads[0].preview === 'hey are you open sunday?', threads[0].preview);

  // DC-04c the OTHER unread signal — a ">Unread<" text node — is detected, and it reads as a group DM.
  const textNode = parseUnreadThreads(extractThreadRowsFromHtml(UNREAD_TEXTNODE_HTML).rows).threads;
  h.check('DC-04c ">Unread<" text node → unread, group DM detected', textNode.length === 1 && textNode[0].isGroup === true && textNode[0].preview === 'que hora?', JSON.stringify(textNode));

  // DC-04d the bare Friends link is not a DM → extraction is drift, never an empty success.
  h.check('DC-04d Friends-only HTML → drift (no DM anchors)', extractThreadRowsFromHtml(FRIENDS_ONLY_HTML).drift.length > 0, JSON.stringify(extractThreadRowsFromHtml(FRIENDS_ONLY_HTML).drift));

  // DC-05 empty / signed-out DM list is named drift, never an empty success
  h.check('DC-05 empty HTML → drift', extractThreadRowsFromHtml('').drift.length > 0, '');
  h.check('DC-05b signed-out HTML → drift names the login screen', /login screen/i.test(extractThreadRowsFromHtml(SIGNED_OUT_HTML).drift[0] ?? ''), '');

  // DC-06 normalizeThreadPath strips query/hash + trailing slash to the stable path (no trailing slash)
  h.check('DC-06 normalizeThreadPath strips query/hash', normalizeThreadPath('/channels/@me/999?x=1#z') === '/channels/@me/999', normalizeThreadPath('/channels/@me/999?x=1#z'));
  h.check('DC-06b normalizeThreadPath strips a trailing slash', normalizeThreadPath('/channels/@me/999/') === '/channels/@me/999', normalizeThreadPath('/channels/@me/999/'));

  // DC-07 watermark: first poll BASELINES (ingests nothing — never history)
  const base = planDiscordIngestion(null, threads);
  h.check('DC-07 first poll baselines, ingests nothing', base.baselined === true && base.ingest.length === 0, `ingest=${base.ingest.length}`);
  // A brand-new thread after the baseline is ingested as first-of-thread.
  const newThread = { threadPath: '/channels/@me/777', title: 'Nuevo', preview: 'precio?', isGroup: false };
  const step = planDiscordIngestion(base.nextWatermark, [...threads, newThread]);
  h.check('DC-08 a new thread past the baseline is ingested, firstOfThread', step.ingest.length === 1 && step.ingest[0].firstOfThread === true && discordThreadKey(step.ingest[0].thread) === '/channels/@me/777', JSON.stringify(step.ingest.map((i) => i.threadKey)));

  // DC-09 idle: portal not LIVE → connected:false, nothing ingested
  const idleDeps: DiscordPollDeps = { portalState: () => ({ status: 'NONE', account: 'default', reason: 'no live discord session' }) };
  const idle = await pollDiscordOnce(T, idleDeps);
  h.check('DC-09 not-LIVE portal → connected:false, 0 ingested', idle.connected === false && idle.ingested === 0, JSON.stringify(idle));

  // DC-10 full poll against an INJECTED live portal + DM list → first poll baselines, second ingests the new unread thread.
  let html = INBOX_HTML;
  const liveDeps: DiscordPollDeps = {
    portalState: () => ({ status: 'LIVE', account: 'default', reason: '' }),
    readThreadListHtml: async () => ({ ok: true, html, reason: '' }),
    now: () => '2026-09-02T12:00:00.000Z',
  };
  const first = await pollDiscordOnce(T, liveDeps);
  h.check('DC-10 first live poll baselines (ingests 0)', first.connected === true && first.ingested === 0, JSON.stringify(first));
  // A new unread DM arrives; the next poll ingests exactly it and queues an interim ack.
  html = INBOX_HTML.replace('</div>', `  <a href="/channels/@me/888999" aria-label="Nueva Clienta, unread"><span>Nueva Clienta</span><span>tienen envios?</span></a>\n</div>`);
  const second = await pollDiscordOnce(T, liveDeps);
  h.check('DC-11 next poll ingests the new unread thread', second.ingested === 1, JSON.stringify(second));
  const queued = listCommsEventsByState(T, 'ACK_QUEUED').filter((e) => e.channel === 'discord');
  h.check('DC-12 a discord ACK_QUEUED event with a drafted interim ack landed', queued.length === 1 && !!queued[0].ackDraft && queued[0].threadKey === '/channels/@me/888999', JSON.stringify(queued.map((e) => ({ t: e.threadKey, d: !!e.ackDraft }))));
  h.check('DC-13 the queued event carries the readable title + preview', queued[0].contactLabel === 'Nueva Clienta' && queued[0].summary === 'tienen envios?', `${queued[0].contactLabel} | ${queued[0].summary}`);
  h.check('DC-13b the queued ack draft matches the DM (non-group) interim ack', queued[0].ackDraft === discordInterimAckDraft(false), queued[0].ackDraft ?? '');

  // DC-14 the governed send refuses a non-/channels/@me path WITHOUT touching a browser page (path guard).
  const refused = await sendDiscordMessage({}, 'not-a-thread', 'hi');
  h.check('DC-14 send refuses a non-thread path (never touches the page)', refused.ok === false && /not a \/channels\/@me\//.test(refused.reason ?? ''), refused.reason ?? '');
  // DC-14b the governed send refuses an empty message too.
  const refusedEmpty = await sendDiscordMessage({}, '/channels/@me/111222333', '   ');
  h.check('DC-14b send refuses an empty message', refusedEmpty.ok === false && /empty message/.test(refusedEmpty.reason ?? ''), refusedEmpty.reason ?? '');

  h.finish();
}

void main();
