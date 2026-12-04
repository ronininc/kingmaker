#!/usr/bin/env tsx
/**
 * CONNECTORS CODE GAPS — three governed-connector fixes, proven together:
 *
 *  (a) BROWSER-SLOT LIVE-CONTEXT EXEMPTION (browser-instance-mutex.ts). The single browser slot
 *      serializes transient Chromium launches, but a login-portal window kept ALIVE for reuse used
 *      to hold that one slot for its whole idle-alive lifetime — so a governed browser action would
 *      STALL behind it (a kept-alive context never emits close/disconnected). The new
 *      liveContext path frees the slot the moment the launch settles, so transient governed actions
 *      never stall behind a live/interactive context.
 *
 *  (b) ACK-RELEASE SEND-ENABLE GATE (comms-autopilot.ts · releaseQueuedAcks). Releasing a queued
 *      interim ack puts a REAL message on the wire, so the lane must honor the same hard release
 *      switch the device-send tail enforces (SOLOMON_DEVICE_SEND_ENABLED, default OFF). With the gate
 *      off, a queued ack is left QUEUED (never dropped, never flipped to FAILED); with it on, the
 *      lane proceeds.
 *
 *  (c) RETIRED 2026-09-25 with gmail-send-caller.ts: it put a second on-switch (COMMS_GMAIL_SEND_ENABLED)
 *      in front of the same transport the live comms lane already calls directly, whose own switch is
 *      COMMS_SEND_ENABLED. Every property (c) proved is proven on the LIVE transport in tests/gmail-send:
 *      off → not sent + approval intact (GS-04), all gates → sent once (GS-06), replay refused (GS-07).
 *
 * Hermetic: isolated runtime root, no network, no real browser, no real Gmail.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/connectors-code-gaps/run.ts
 */
import { createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

initMetaGovernanceTestRuntime('connectors-code-gaps-');
const h = createResultsHarness('CONNECTORS CODE GAPS');
h.start();

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

interface FakeBrowser { on(ev: string, cb: () => void): void; emit(ev: string): void; }
function fakeBrowser(): FakeBrowser {
  const handlers: Record<string, Array<() => void>> = {};
  return {
    on(ev, cb) { (handlers[ev] ??= []).push(cb); },
    emit(ev) { for (const cb of handlers[ev] ?? []) cb(); },
  };
}

async function main(): Promise<void> {
  // ── (a) BROWSER-SLOT LIVE-CONTEXT EXEMPTION ────────────────────────────────────────────────────
  const {
    launchWithSlot, acquireBrowserSlot, activeBrowserSlots, activeLiveExemptContexts, __resetBrowserSlotForTests,
  } = await import('../../server/src/runtime/browser-instance-mutex.js');

  // A transient launch holds the single slot until it closes → a second governed action STALLS.
  __resetBrowserSlotForTests();
  const transient = await launchWithSlot(async () => fakeBrowser());
  h.check('BSL-01 a transient launch holds the single browser slot', activeBrowserSlots() === 1, `active=${activeBrowserSlots()}`);
  let secondGranted = false;
  const p2 = acquireBrowserSlot().then((rel) => { secondGranted = true; return rel; });
  await tick();
  h.check('BSL-02 a second governed action STALLS behind the held transient slot', secondGranted === false, `granted=${secondGranted}`);
  transient.emit('close');
  const rel2 = await p2;
  h.check('BSL-03 the stalled action proceeds once the transient context closes', secondGranted === true, '');
  rel2();

  // A LIVE/interactive context is exempt: it frees the slot immediately, so nothing stalls behind it.
  __resetBrowserSlotForTests();
  const live = await launchWithSlot(async () => fakeBrowser(), { liveContext: true });
  h.check('BSL-04 a live/interactive context does NOT hold the single slot (exempt)',
    activeBrowserSlots() === 0 && activeLiveExemptContexts() === 1, `active=${activeBrowserSlots()} exempt=${activeLiveExemptContexts()}`);
  let govGranted = false;
  const g = acquireBrowserSlot().then((rel) => { govGranted = true; return rel; });
  await tick();
  h.check('BSL-05 a governed browser action does NOT stall behind a live context', govGranted === true, `granted=${govGranted}`);
  (await g)();
  live.emit('close');
  h.check('BSL-06 closing the live context clears the exempt registry', activeLiveExemptContexts() === 0, `exempt=${activeLiveExemptContexts()}`);

  // ── (b) ACK-RELEASE SEND-ENABLE GATE ───────────────────────────────────────────────────────────
  const { initDb } = await import('../../server/src/storage/db.js');
  const { createTenant } = await import('../../server/src/storage/tenants.js');
  initDb();
  try { createTenant('acks-off', 'Ack Gate Off Tenant'); } catch { /* reused root */ }
  try { createTenant('acks-on', 'Ack Gate On Tenant'); } catch { /* reused root */ }
  const { appendCommsEvent, listCommsEventsByState } = await import('../../server/src/runtime/comms-ledger.js');
  const { releaseQueuedAcks } = await import('../../server/src/runtime/comms-autopilot.js');

  // Gate OFF (default) — a queued ack must NOT be released, and it must SURVIVE queued.
  delete process.env.SOLOMON_DEVICE_SEND_ENABLED;
  const seeded = appendCommsEvent({ tenantId: 'acks-off', channel: 'imessage', direction: 'IN', contactHandle: '+16025551212', threadKey: 'thr-a', summary: 'you open sunday?', state: 'ACK_QUEUED', ackDraft: 'Got your message, will reply shortly.' });
  const offRelease = await releaseQueuedAcks('acks-off');
  const stillQueued = listCommsEventsByState('acks-off', 'ACK_QUEUED');
  h.check('AR-01 send-enable gate OFF → ack-release sends nothing (zero device touch)',
    offRelease.sent === 0 && offRelease.failed === 0 && offRelease.results.length === 0,
    JSON.stringify({ sent: offRelease.sent, failed: offRelease.failed, results: offRelease.results.length }));
  h.check('AR-02 the refusal honestly names that live sending is off', /switched off|sending is off/i.test(offRelease.spoken), offRelease.spoken);
  h.check('AR-03 the queued ack SURVIVES the blocked release (never dropped, never flipped to FAILED)',
    stillQueued.length === 1 && stillQueued[0].id === seeded.id && stillQueued[0].state === 'ACK_QUEUED', `queued=${stillQueued.length}`);

  // Gate ON — the lane proceeds past the gate (empty queue → the ordinary "no acks" answer, not a refusal).
  process.env.SOLOMON_DEVICE_SEND_ENABLED = 'true';
  const onRelease = await releaseQueuedAcks('acks-on');
  h.check('AR-04 send-enable gate ON → release proceeds past the gate (no "switched off" refusal)',
    !/switched off|sending is off/i.test(onRelease.spoken) && onRelease.sent === 0, onRelease.spoken);
  delete process.env.SOLOMON_DEVICE_SEND_ENABLED;

  h.finish();
  process.exit(0);
}
void main();
