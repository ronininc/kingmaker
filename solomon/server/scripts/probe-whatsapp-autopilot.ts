// PROBE — WhatsApp autopilot channel, deterministic and browser-free.
// Proves the fixture-tested parsing lane (the SAME code the live watcher runs), the
// watermark planner ("handle what arrives from now", never history), the ledger
// integration (group threadKeys, drafted-never-sent acks), and the release lane's
// honest no-session skip. Run from server/:
//   SOLOMON_RUNTIME_ROOT=<scratch> npx tsx scripts/probe-whatsapp-autopilot.ts
// (a scratch runtime root is created automatically when the env var is unset)
// Exit code 0 = every assertion held. Anything else = a real failure, never a fake PASS.

import { strict as assert } from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The runtime root MUST be pinned before any storage import so this probe never touches
// the live data dir.
if (!process.env.SOLOMON_RUNTIME_ROOT) {
  process.env.SOLOMON_RUNTIME_ROOT = mkdtempSync(join(tmpdir(), 'whatsapp-autopilot-probe-'));
}

const TENANT = 'primary';
let passes = 0;
function pass(name: string): void { passes += 1; console.log(`  PASS ${name}`); }

// ── Fixtures — authored from the documented WhatsApp Web structure the selector block
// bets on: #pane-side, role="grid"/"listitem", span[title], aria-label unread badges,
// data-icon="default-group", div[data-ref]>canvas for the QR screen. ──────────────────
const FIXTURE_CHAT_LIST = `
<div id="pane-side" class="x1n2onr6 obfuscated">
  <div aria-label="Chat list" role="grid" class="x10l6tqk">
    <div role="listitem" class="obf1">
      <span dir="auto" title="Jared Cook" class="obf2">Jared Cook</span>
      <span dir="ltr" title="Can you call me about the arena invoice?" class="obf3">Can you call me about the arena invoice?</span>
      <span aria-label="2 unread messages" class="obf4"><span>2</span></span>
    </div>
    <div role="listitem" class="obf1">
      <span data-icon="default-group" class="obf5"></span>
      <span dir="auto" title="SLIK Crew &amp; Ops" class="obf2">SLIK Crew &amp; Ops</span>
      <span dir="ltr" title="Ana: running late to the site" class="obf3">Ana: running late to the site</span>
      <span aria-label="1 unread message" class="obf4"><span>1</span></span>
    </div>
    <div role="listitem" class="obf1">
      <span dir="auto" title="Photo Group" class="obf2">Photo Group</span>
      <span dir="ltr" title="Marcus: yes 3pm works" class="obf3">Marcus: yes 3pm works</span>
      <span aria-label="4 unread messages" class="obf4"><span>4</span></span>
    </div>
    <div role="listitem" class="obf1">
      <span dir="auto" title="Mom" class="obf2">Mom</span>
      <span dir="ltr" title="ok love you" class="obf3">ok love you</span>
    </div>
  </div>
</div>`;

const FIXTURE_QR_SCREEN = `
<div class="landing-window obf">
  <div data-ref="2@AbC123ref" class="obf-qr">
    <canvas aria-label="Scan this QR code to link a device!" width="264" height="264"></canvas>
  </div>
</div>`;

const FIXTURE_DRIFTED_ROW = `
<div id="pane-side"><div role="grid">
  <div role="listitem">
    <span dir="auto" class="obf-no-title">Obfuscated Name</span>
    <span dir="ltr">hey</span>
    <span aria-label="3 unread messages"></span>
  </div>
</div></div>`;

// A later capture of the same list: Jared's chat unchanged, the SLIK group has a NEW
// message, and a brand-new 1:1 thread appeared.
const FIXTURE_CHAT_LIST_LATER = FIXTURE_CHAT_LIST
  .replace('Ana: running late to the site', 'Ana: ok crew is on the way now')
  .replace('aria-label="1 unread message"', 'aria-label="2 unread messages"')
  .replace(
    '<div role="listitem" class="obf1">\n      <span dir="auto" title="Mom"',
    '<div role="listitem" class="obf1">\n      <span dir="auto" title="Jessica Mirizzi" class="obf2">Jessica Mirizzi</span>\n      <span dir="ltr" title="is the booth ready?" class="obf3">is the booth ready?</span>\n      <span aria-label="1 unread message" class="obf4"><span>1</span></span>\n    </div>\n    <div role="listitem" class="obf1">\n      <span dir="auto" title="Mom"',
  );

async function main(): Promise<void> {
  const dom = await import('../src/runtime/whatsapp-web-dom.js');
  const watcher = await import('../src/runtime/whatsapp-inbound-watcher.js');

  // ── 1. Chat-list parsing (the one lane both fixtures and the live watcher use) ──
  console.log('1. chat-list parser (fixture HTML)');
  {
    const { rows, drift } = dom.extractChatRowsFromHtml(FIXTURE_CHAT_LIST);
    assert.equal(drift.length, 0, `unexpected drift: ${drift.join(' | ')}`);
    assert.equal(rows.length, 4, 'all four listitem rows extracted');
    const { chats, drift: parseDrift } = dom.parseUnreadChatRows(rows);
    assert.equal(parseDrift.length, 0);
    assert.equal(chats.length, 3, 'only badged (unread) chats survive');
    const jared = chats.find((c) => c.title === 'Jared Cook')!;
    assert.ok(jared, '1:1 chat parsed');
    assert.equal(jared.isGroup, false);
    assert.equal(jared.unreadCount, 2);
    assert.equal(jared.sender, null);
    assert.equal(jared.preview, 'Can you call me about the arena invoice?');
    const slik = chats.find((c) => c.title === 'SLIK Crew & Ops')!;
    assert.ok(slik, 'group chat parsed with &amp; entity decoded');
    assert.equal(slik.isGroup, true, 'default-group glyph marks the group');
    assert.equal(slik.sender, 'Ana', 'group sender split out of the preview');
    const photo = chats.find((c) => c.title === 'Photo Group')!;
    assert.equal(photo.isGroup, true, 'photo-ful group detected via "Sender: message" prefix');
    assert.equal(photo.sender, 'Marcus');
    pass('unread extraction, group detection, entity decode, sender split');
  }

  // ── 2. Fail-closed drift naming ──
  console.log('2. DOM drift fails closed, named');
  {
    const qr = dom.extractChatRowsFromHtml(FIXTURE_QR_SCREEN);
    assert.equal(qr.rows.length, 0);
    assert.ok(qr.drift[0]?.startsWith('WHATSAPP_DOM_DRIFT:'), 'QR screen names the missing pane');
    assert.equal(dom.whatsappHtmlAuthState(FIXTURE_QR_SCREEN), 'QR_SCREEN');
    assert.equal(dom.whatsappHtmlAuthState(FIXTURE_CHAT_LIST), 'AUTHENTICATED');
    assert.equal(dom.whatsappHtmlAuthState('<div>something else</div>'), 'UNKNOWN');
    const empty = dom.extractChatRowsFromHtml('');
    assert.ok(empty.drift[0]?.startsWith('WHATSAPP_DOM_DRIFT:'), 'empty capture is named drift');
    const drifted = dom.extractChatRowsFromHtml(FIXTURE_DRIFTED_ROW);
    assert.equal(drifted.drift.length, 0);
    const parsedDrift = dom.parseUnreadChatRows(drifted.rows);
    assert.equal(parsedDrift.chats.length, 0, 'a badged row without a title span is never a silent chat');
    assert.ok(parsedDrift.drift[0]?.startsWith('WHATSAPP_DOM_DRIFT:'), 'missing title span is named drift');
    assert.equal(dom.whatsappAuthFromFlags({ qrCanvas: true, chatPane: false }), false);
    assert.equal(dom.whatsappAuthFromFlags({ qrCanvas: false, chatPane: true }), true);
    assert.equal(dom.whatsappAuthFromFlags({ qrCanvas: false, chatPane: false }), false, 'deep auth fails closed');
    pass('QR screen, empty capture, titleless row, auth flags — all fail closed with names');
  }

  // ── 3. Watermark planner: baseline-from-tip, change detection, first-of-thread ──
  console.log('3. watermark planner (never ingest history)');
  {
    const first = dom.parseUnreadChatRows(dom.extractChatRowsFromHtml(FIXTURE_CHAT_LIST).rows).chats;
    const plan1 = watcher.planWhatsappIngestion(null, first);
    assert.equal(plan1.baselined, true);
    assert.equal(plan1.ingest.length, 0, 'first poll ingests NOTHING — already-unread history is baselined');
    const plan1b = watcher.planWhatsappIngestion(plan1.nextWatermark, first);
    assert.equal(plan1b.ingest.length, 0, 'unchanged unread state re-ingests nothing');
    const later = dom.parseUnreadChatRows(dom.extractChatRowsFromHtml(FIXTURE_CHAT_LIST_LATER).rows).chats;
    const plan2 = watcher.planWhatsappIngestion(plan1.nextWatermark, later);
    assert.equal(plan2.baselined, false);
    assert.equal(plan2.ingest.length, 2, 'only the changed group + the brand-new thread ingest');
    const groupItem = plan2.ingest.find((i) => i.threadKey === 'group:SLIK Crew & Ops')!;
    assert.ok(groupItem, 'group threadKey carries the group: prefix');
    assert.equal(groupItem.firstOfThread, false, 'the group was baselined — not a new thread');
    const newItem = plan2.ingest.find((i) => i.threadKey === 'Jessica Mirizzi')!;
    assert.ok(newItem);
    assert.equal(newItem.firstOfThread, true, 'a never-seen thread is first-of-thread');
    const planCorrupt = watcher.planWhatsappIngestion('not json {', later);
    assert.equal(planCorrupt.baselined, true, 'an unreadable watermark re-baselines (fails toward NOT ingesting)');
    pass('baseline, signature change, group: prefix, first-of-thread, corrupt-watermark re-baseline');
  }

  // ── 4. Ack drafts ──
  console.log('4. interim ack drafts');
  {
    const solo = watcher.whatsappInterimAckDraft(false);
    const group = watcher.whatsappInterimAckDraft(true);
    assert.notEqual(solo, group, 'group chats get the group-appropriate variant');
    assert.ok(/group/i.test(group), 'the group draft reads right in a room');
    assert.ok(/Solomon/.test(solo) && /Solomon/.test(group), 'first person as Solomon on Robbie\'s behalf');
    pass('1:1 and group variants, both signed Solomon');
  }

  // ── 5. Ledger integration through pollWhatsappOnce (injected portal + fixture page) ──
  console.log('5. watcher -> comms ledger (isolated runtime root)');
  const { initDb } = await import('../src/storage/db.js');
  initDb();
  const { createTenant } = await import('../src/storage/tenants.js');
  createTenant(TENANT, 'Probe Tenant');
  const ledger = await import('../src/runtime/comms-ledger.js');
  {
    let fixture = FIXTURE_CHAT_LIST;
    const deps = {
      portalState: () => ({ status: 'LIVE' as const, account: 'default', reason: 'probe-injected live portal' }),
      readChatListHtml: async () => ({ ok: true, html: fixture, reason: '' }),
    };
    // Not-live portal: honestly idle, no events, no watermark.
    const idle = await watcher.pollWhatsappOnce(TENANT, { ...deps, portalState: () => ({ status: 'NONE', account: 'default', reason: 'No governed whatsapp login session.' }) });
    assert.equal(idle.connected, false);
    assert.equal(idle.ingested, 0);
    assert.ok(idle.detail && idle.detail.length > 0, 'the idle state carries the portal\'s own named reason');

    const poll1 = await watcher.pollWhatsappOnce(TENANT, deps);
    assert.equal(poll1.connected, true);
    assert.equal(poll1.ingested, 0, 'first LIVE poll baselines, never ingests history');
    assert.ok(ledger.getCommsWatchState(TENANT, 'whatsapp').watermark, 'baseline watermark persisted');
    assert.equal(ledger.listUnreportedCommsEvents(TENANT).length, 0);

    fixture = FIXTURE_CHAT_LIST_LATER;
    const poll2 = await watcher.pollWhatsappOnce(TENANT, deps);
    assert.equal(poll2.ingested, 2);
    const events = ledger.listUnreportedCommsEvents(TENANT);
    assert.equal(events.length, 2);
    const groupEvt = events.find((e) => e.threadKey === 'group:SLIK Crew & Ops')!;
    assert.ok(groupEvt, 'group event landed with the group: threadKey');
    assert.equal(groupEvt.channel, 'whatsapp');
    assert.equal(groupEvt.direction, 'IN');
    assert.equal(groupEvt.contactHandle, 'Ana', 'group sender is the contact handle');
    assert.equal(groupEvt.contactLabel, 'SLIK Crew & Ops');
    assert.equal(groupEvt.state, 'NEW', 'a baselined thread never re-queues an ack');
    assert.equal(groupEvt.ackDraft, null);
    const newEvt = events.find((e) => e.threadKey === 'Jessica Mirizzi')!;
    assert.equal(newEvt.state, 'ACK_QUEUED', 'first message of a NEW thread queues a drafted ack');
    assert.equal(newEvt.ackDraft, watcher.whatsappInterimAckDraft(false));

    const poll3 = await watcher.pollWhatsappOnce(TENANT, deps);
    assert.equal(poll3.ingested, 0, 'an unchanged list re-ingests nothing (watermark held)');
    pass('idle-until-live, baseline poll, group + new-thread ingestion, ACK_QUEUED draft, stable watermark');
  }

  // ── 6. Release lane: without a live portal session the whatsapp ack STAYS QUEUED,
  //      named — never a fake send, never a silent drop. ──
  console.log('6. release lane honest no-session skip');
  {
    const autopilot = await import('../src/runtime/comms-autopilot.js');
    const release = await autopilot.releaseQueuedAcks(TENANT);
    assert.equal(release.sent, 0, 'nothing was claimed sent without a live session');
    assert.equal(release.failed, 0, 'an unconnected portal is a skip, not a failure');
    assert.equal(release.skippedSessions, 1);
    const entry = release.results.find((r) => r.outcome === 'SKIPPED_NO_SESSION')!;
    assert.ok(entry, 'the skip is on the board');
    assert.ok(entry.detail.length > 10, `the skip names the operator's fix: ${entry.detail}`);
    const stillQueued = ledger.listCommsEventsByState(TENANT, 'ACK_QUEUED');
    assert.equal(stillQueued.length, 1, 'the ack stays queued for after the operator connects');
    assert.ok(/open the whatsapp portal|sign in|scan|session/i.test(release.spoken + ' ' + entry.detail), 'spoken/detail point at the portal');
    pass('SKIPPED_NO_SESSION, ack retained, fix named');
  }

  // ── 7. Channel status is honest ──
  console.log('7. autopilot status carries the whatsapp channel');
  {
    const autopilot = await import('../src/runtime/comms-autopilot.js');
    const status = await autopilot.autopilotStatus(TENANT);
    assert.ok(status.channels.whatsapp, 'whatsapp channel present in status');
    assert.equal(typeof status.channels.whatsapp.portal, 'string');
    assert.notEqual(status.channels.whatsapp.portal, 'LIVE', 'no session in this probe root — never claimed LIVE');
    assert.equal(status.channels.whatsapp.watching, false);
    assert.ok(status.channels.whatsapp.detail.length > 0, 'detail is the portal\'s own reason');
    pass('portal state surfaced honestly, watcher off');
  }

  console.log(`\nALL ${passes} PROBE GROUPS PASSED (runtime root: ${process.env.SOLOMON_RUNTIME_ROOT})`);
}

main().catch((error) => {
  console.error('PROBE FAILED:', error);
  process.exit(1);
});
