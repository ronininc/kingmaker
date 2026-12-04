#!/usr/bin/env tsx
/**
 * OUTBOUND CRM INGESTION (slice 3, slice3-plan.md §4 and §7): the CRM lane's outcome feed and suppression list come
 * back into Solomon's ledger, idempotently, through the dispatch tick's pull (runtime/outbound-dispatch.ts) and
 * runtime/outbound/crm-events.ts.
 *
 *   I01  a `sent` event gives SENT with its provider id; a duplicate is a no-op
 *   I02  a `sent` without the provider id is REJECTED and the cursor holds (later events wait; rejected once)
 *   I03  a "550 5.1.1" DSN gives BOUNCED/BOUNCE_HARD, a suppression, and a count toward the trailing stop
 *   I04  an unreadable DSN that the CRM calls `recipient` gives BOUNCE_HARD (and a suppression)
 *   I05  a `sender` bounce gives BOUNCE_TEMPORARY and TRIPS outbound
 *   I06  a "remove me" reply gives an UNSUBSCRIBE suppression; an interested reply gives a BOOKING_REPLY draft with
 *        threadRef (the CRM reply id), dispatchable through the CRM lane
 *   I07  `unsubscribe` gives UNSUBSCRIBED plus a suppression (not queued back to the CRM)
 *   I08  meeting, deal and paid events attribute to the touch's segment; paid without a currency is rejected
 *   I09  3 pages with a crash mid-page 2 (before one event's writes, and after another's but before its cursor):
 *        row counts are exact, no duplicates, not even a repeated ledger row
 *   I10  CRM suppressions map into ob_suppressions (keyset paging); Solomon's outbox is pushed and acked; a CRM
 *        error keeps the outbox and blocks dispatch
 *   I11  `delivered` gives DELIVERED
 *   I12  an unknown kind is rejected and the cursor holds
 *   I13  a held event stays held (fail closed: nothing skips itself) and the snapshot names it (id, kind, why); the
 *        owner's skip takes exactly that id: the events after it are applied up to the next bad one, which holds
 *        again until it too is skipped; then dispatch resumes. Each skip is a DECISION; nothing skipped is applied
 *
 * Hermetic: SQLite under a temp dir, a pinned outbound clock, the in-memory fake CRM, fetch replaced by a spy (0).
 * Run: npm run test:outbound-crm-ingest
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import { callsOf, feed, makeFakeCrm, type FakeCrmState } from '../outbound-dispatch/fake-crm.js';

initMetaGovernanceTestRuntime('solomon-outbound-crm-ingest-');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_OUTBOUND_DISPATCH;
delete process.env.RONIN_CRM_MCP_TOKEN;

let networkCalls = 0;
globalThis.fetch = (async () => { networkCalls += 1; throw new Error('NETWORK_FORBIDDEN_IN_THIS_SUITE'); }) as typeof fetch;

const TZ = 'America/Phoenix'; // configuration in the fixture; server code never names a place
const T0 = Date.parse('2026-10-06T16:00:00.000Z');
const TODAY = '2026-10-06';
const MIN = 60_000;
const SENDER = 'robbie@ronin.example';
const IDENTITY = { fromName: 'Robbie at Ronin', postalAddress: '100 N Central Ave, Phoenix, AZ 85004', unsubscribeLine: 'Reply "unsubscribe" and I will not email you again.' };
const UNSUB_BASE = 'https://crm.ronin.example/api/unsubscribe?token=';
const ON = { SOLOMON_OUTBOUND_DISPATCH: '1' } as NodeJS.ProcessEnv;
const iso = (ms: number): string => new Date(ms).toISOString();

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND CRM INGEST');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { getDb } = await import('../../server/src/storage/db.js');
  const store = await import('../../server/src/runtime/outbound/store.js');
  const control = await import('../../server/src/runtime/outbound/control.js');
  const config = await import('../../server/src/runtime/outbound/config.js');
  const batches = await import('../../server/src/runtime/outbound/outreach-batch.js');
  const ledger = await import('../../server/src/runtime/outbound/attribution-ledger.js');
  const kill = await import('../../server/src/runtime/outbound/kill-rules.js');
  const replies = await import('../../server/src/runtime/outbound/reply-router.js');
  const suppression = await import('../../server/src/runtime/outbound/suppression.js');
  const ds = await import('../../server/src/runtime/outbound/dispatch-store.js');
  const crmEvents = await import('../../server/src/runtime/outbound/crm-events.js');
  const disp = await import('../../server/src/runtime/outbound-dispatch.js');
  const { RoninCrm } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  config.__setDeviceTimezoneForTests(() => null);

  let nowMs = T0;
  store.__setOutboundClock(() => new Date(nowMs));

  const step = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    try { harness.check(name, true, await fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };
  const count = (sql: string, ...args: string[]): number => Number((getDb().prepare(sql).get(...args) as { n: number }).n);
  const events = (tenant: string, kind: string): number => count('SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND kind = ?', tenant, kind);
  const crmRows = (tenant: string): number => count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND source = 'crm'", tenant);
  const supp = (tenant: string, key: string): Array<{ reason: string; source: string }> => getDb().prepare('SELECT reason, source FROM ob_suppressions WHERE tenant_id = ? AND key = ? ORDER BY reason').all(tenant, key) as Array<{ reason: string; source: string }>;
  const ledgerRows = (tenant: string, kind: string): number => (getDb().prepare('SELECT requestPayload FROM ledger WHERE tenantId = ?').all(tenant) as Array<{ requestPayload: string }>)
    .filter((r) => (JSON.parse(r.requestPayload) as { kind?: string }).kind === kind).length;

  /** A configured, ARMED tenant with an APPROVED batch planned far ahead (nothing is due: these ticks only pull). */
  const prepare = (tenant: string, n = 2, offsetMin = 600) => {
    nowMs = T0;
    config.setOutboundConfig(tenant, 'owner', {
      senderIdentity: IDENTITY, yourBusiness: 'Ronin, local marketing for home-service businesses', timezone: TZ, bookingLink: 'https://cal.ronin.example/robbie',
      mailboxes: [{ mailboxId: 'm1', address: SENDER, dailyCap: 10, minSpacingSec: 60, window: { startMinute: 0, endMinute: 1440 } }],
      segments: [{ segmentId: 'seg-hvac', campaignId: 'camp-1', target: 'HVAC contractors', area: 'Phoenix AZ' }], unsubscribeBaseUrl: UNSUB_BASE,
    });
    control.armOutbound(tenant, 'owner', '');
    const items = Array.from({ length: n }, (_, k) => ({
      itemId: `obt_${tenant}_${k + 1}`, kind: 'FIRST_TOUCH' as const, segmentId: 'seg-hvac', campaignId: 'camp-1', contactKey: `domain:${tenant}${k + 1}.example`,
      to: `owner@${tenant}${k + 1}.example`, mailboxId: 'm1', plannedAt: iso(T0 + (offsetMin + k) * MIN), subject: `A question for ${tenant} ${k + 1}`,
      body: `Hi ${tenant} ${k + 1} team,\n\nWould a short call next week be useful?`, inReplyToTouchId: null, evidence: [],
      receipt: { leadEngineRunId: 'run-1', verifierChecks: 1, verifierCostMicros: 2500, modelCalls: 0, expected: null },
      fromAddress: SENDER, unsubscribeToken: createHash('sha256').update(`${tenant}:${k}`).digest('hex').slice(0, 48),
    }));
    const staged = batches.stageOutreachBatch(batches.freezeOutreachBatch({ tenantId: tenant, preparedFor: TODAY, timezone: TZ, items, screenedOut: [], senderIdentity: IDENTITY,
      totals: { leadEngineRunId: 'run-1', verifierChecks: n, verifierCostMicros: 2500 * n, modelCalls: 0, expected: null, leadEngineRuns: 1 }, unsubscribeBaseUrl: UNSUB_BASE }));
    batches.approveOutreachBatch({ tenantId: tenant, batchId: staged.batchId, expectedManifestHash: staged.manifestHash, approvedBy: 'owner' });
    return { batchId: staged.batchId, ids: staged.items.map((i) => i.itemId), to: staged.items.map((i) => i.to) };
  };
  const lane = (tenant: string) => {
    disp.__resetOutboundDispatchForTests();
    const fake = makeFakeCrm({ now: () => nowMs, sender: SENDER });
    const crm = new RoninCrm(fake.caller as never);
    const d = disp.startOutboundDispatch({ env: ON, autoStart: false, deps: { resolveCrm: (t) => (t === tenant ? crm : null), tenants: () => [tenant] } });
    return { st: fake.st, d };
  };
  const at = (min: number): string => iso(T0 + min * MIN);
  const sentEvent = (st: FakeCrmState, batchId: string, itemId: string, id: string, min = 1) =>
    feed(st, { event_id: `sent:${batchId}:${itemId}`, kind: 'sent', batch_id: batchId, item_id: itemId, provider_message_id: id, detail: { thread_id: `th-${id}` } }, at(min));

  try {
    await step('I01 a `sent` event gives SENT with its provider id; a duplicate (same event id, new seq) is a no-op', async () => {
      const p = prepare('i01');
      const { st, d } = lane('i01');
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-77');
      await d.tick();
      const row = getDb().prepare("SELECT provider_message_id, provider_event_id, source, segment_id FROM ob_events WHERE tenant_id = 'i01' AND kind = 'SENT'").get() as Record<string, string>;
      assert.deepEqual([row.provider_message_id, row.provider_event_id, row.source, row.segment_id], ['gm-77', `sent:${p.batchId}:${p.ids[0]}`, 'crm', 'seg-hvac']);
      assert.equal(ds.readDispatchRows('i01', p.batchId)[0]!.state, 'SENT');
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-77');
      await d.tick();
      await d.tick();
      assert.equal(events('i01', 'SENT'), 1, 'a duplicate adds nothing');
      assert.equal(ds.readCrmSync('i01').eventsSeq, 2, 'the cursor moved past both');
      return `SENT gm-77 attributed to seg-hvac · duplicate → still 1 · cursor ${ds.readCrmSync('i01').eventsSeq}`;
    });

    await step('I02 a `sent` without the provider id is rejected, the cursor holds (the next event waits), the ledger says so once', async () => {
      const p = prepare('i02');
      const { st, d } = lane('i02');
      feed(st, { event_id: `sent:${p.batchId}:${p.ids[0]}`, kind: 'sent', batch_id: p.batchId, item_id: p.ids[0] }, at(1));
      feed(st, { event_id: `delivered:${p.batchId}:${p.ids[1]}`, kind: 'delivered', batch_id: p.batchId, item_id: p.ids[1] }, at(2));
      await d.tick();
      await d.tick();
      const sync = ds.readCrmSync('i02');
      assert.equal(events('i02', 'SENT'), 0, 'no SENT without the transport receipt');
      assert.equal(events('i02', 'DELIVERED'), 0, 'the event behind it waits');
      assert.equal(sync.eventsSeq, 0, 'the cursor holds');
      assert.equal(sync.eventsHeldId, `sent:${p.batchId}:${p.ids[0]}`);
      assert.equal(sync.eventsHeldReason, 'SENT_REQUIRES_TRANSPORT_RECEIPT');
      assert.equal(ledgerRows('i02', 'outbound.crm-ingest.rejected'), 1, 'rejected once, not every tick');
      assert.ok(callsOf(st, 'outbound_events') >= 2);
      return `held at ${sync.eventsHeldId?.slice(0, 24)}… (${sync.eventsHeldReason}) · SENT 0 · DELIVERED 0 · ledger 1`;
    });

    await step('I03 a "550 5.1.1" DSN gives BOUNCED HARD, a suppression, and a count toward the trailing stop', async () => {
      const p = prepare('i03');
      const { st, d } = lane('i03');
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-3');
      feed(st, { event_id: 'bounce:rcp-3', kind: 'bounce', batch_id: p.batchId, item_id: p.ids[0], email: p.to[0],
        detail: { kind: 'recipient', from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', subject: 'Delivery Status Notification (Failure)',
          text: `Your message wasn't delivered to ${p.to[0]} because the address couldn't be found.\n550 5.1.1 The email account that you tried to reach does not exist.` } }, at(2));
      await d.tick();
      const b = getDb().prepare("SELECT reply_disposition, touch_id, address FROM ob_events WHERE tenant_id = 'i03' AND kind = 'BOUNCED'").get() as Record<string, string>;
      assert.deepEqual([b.reply_disposition, b.touch_id, b.address], ['BOUNCE_HARD', p.ids[0], p.to[0]]);
      assert.deepEqual(supp('i03', p.to[0]!).map((s) => s.reason), ['BOUNCE_HARD']);
      const window = kill.loadStopWindow('i03', control.getOutboundControl('i03').armedAt);
      assert.deepEqual(window, [{ bounced: true, complained: false }], 'the send counts as bounced in the stop window');
      return `BOUNCED ${b.reply_disposition} on ${b.touch_id} · suppressed · stop window ${JSON.stringify(window)}`;
    });

    await step('I04 an unreadable DSN that the CRM calls `recipient` gives BOUNCE_HARD and a suppression', async () => {
      const p = prepare('i04');
      const { st, d } = lane('i04');
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-4');
      feed(st, { event_id: 'bounce:rcp-4', kind: 'bounce', batch_id: p.batchId, item_id: p.ids[0], email: p.to[0],
        detail: { kind: 'recipient', from: 'Mail Delivery Subsystem <mailer-daemon@googlemail.com>', subject: 'Undeliverable', text: 'Your message could not be delivered.' } }, at(2));
      await d.tick();
      const b = getDb().prepare("SELECT reply_disposition FROM ob_events WHERE tenant_id = 'i04' AND kind = 'BOUNCED'").get() as Record<string, string>;
      assert.equal(b.reply_disposition, 'BOUNCE_HARD');
      assert.deepEqual(supp('i04', p.to[0]!).map((s) => `${s.reason}/${s.source}`), ['BOUNCE_HARD/crm']);
      assert.deepEqual(kill.loadStopWindow('i04', control.getOutboundControl('i04').armedAt), [{ bounced: true, complained: false }]);
      return 'unreadable + recipient → BOUNCE_HARD, suppressed (source crm), counted';
    });

    await step('I05 a `sender` bounce gives BOUNCE_TEMPORARY and TRIPPED', async () => {
      const p = prepare('i05');
      const { st, d } = lane('i05');
      await d.tick(); // the batch is handed to (and accepted by) the CRM; nothing is due
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-5');
      feed(st, { event_id: 'bounce:snd-5', kind: 'bounce', batch_id: p.batchId, item_id: p.ids[0], email: p.to[0],
        detail: { kind: 'sender', from: 'mailer-daemon@googlemail.com', subject: 'Delivery Status Notification', text: '550 5.7.1 sending account blocked' } }, at(2));
      await d.tick();
      const b = getDb().prepare("SELECT reply_disposition FROM ob_events WHERE tenant_id = 'i05' AND kind = 'BOUNCED'").get() as Record<string, string>;
      const c = control.getOutboundControl('i05');
      assert.equal(b.reply_disposition, 'BOUNCE_TEMPORARY');
      assert.equal(c.state, 'TRIPPED');
      assert.equal(c.reason, 'the CRM reports the sending account was blocked');
      assert.equal(supp('i05', p.to[0]!).length, 0, 'the recipient is not at fault: not suppressed');
      assert.equal(st.haltCalls, 1, 'the trip reached the CRM');
      return `BOUNCE_TEMPORARY · ${c.state} ("${c.reason}") · halt ${st.haltCalls}`;
    });

    await step('I06 "remove me" → UNSUBSCRIBE suppression; "interested" → a BOOKING_REPLY draft with threadRef (CRM-lane dispatchable)', async () => {
      const p = prepare('i06');
      const { st, d } = lane('i06');
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-6a', 1);
      sentEvent(st, p.batchId, p.ids[1]!, 'gm-6b', 2);
      feed(st, { event_id: 'reply:r-61', kind: 'reply', batch_id: p.batchId, item_id: p.ids[0], email: p.to[0],
        detail: { reply_id: 'r-61', from: `Ann <${p.to[0]}>`, subject: `Re: A question for i06 1`, snippet: 'Please remove me from your list.', thread_id: 'th-6a' } }, at(3));
      feed(st, { event_id: 'reply:r-62', kind: 'reply', batch_id: p.batchId, item_id: p.ids[1], email: p.to[1],
        detail: { reply_id: 'r-62', from: `Bo <${p.to[1]}>`, subject: `Re: A question for i06 2`, snippet: "Sounds good, let's talk next week.", thread_id: 'th-6b' } }, at(4));
      await d.tick();
      assert.deepEqual(supp('i06', p.to[0]!).map((s) => s.reason), ['UNSUBSCRIBE']);
      assert.equal(ds.outboxPendingCount('i06'), 0, 'the opt-out was pushed to the CRM in the same tick');
      assert.ok(st.pushed.some((e) => e.email === p.to[0] && e.reason === 'unsubscribe'));
      const drafts = replies.listPendingReplyDrafts('i06');
      assert.equal(drafts.length, 1);
      assert.equal(drafts[0]!.kind, 'BOOKING_REPLY');
      assert.equal(drafts[0]!.threadRef, 'r-62', 'threadRef is the CRM reply id');
      assert.equal(drafts[0]!.inReplyToTouchId, p.ids[1]);
      assert.equal(drafts[0]!.to, p.to[1]);
      await d.tick();
      assert.equal(replies.listPendingReplyDrafts('i06').length, 1, 're-pulling adds no second draft');
      // Frozen into a batch with its slot, sender and token, the draft can go through the CRM lane.
      const frozen = batches.freezeOutreachBatch({ tenantId: 'i06', preparedFor: '2026-10-07', timezone: TZ, senderIdentity: IDENTITY, screenedOut: [], unsubscribeBaseUrl: UNSUB_BASE,
        totals: { leadEngineRunId: null, verifierChecks: 0, verifierCostMicros: 0, modelCalls: 0, expected: null, leadEngineRuns: 0 },
        items: [{ ...drafts[0]!, mailboxId: 'm1', plannedAt: '2026-10-07T16:00:00.000Z', fromAddress: SENDER, unsubscribeToken: 'a'.repeat(48) }] });
      // Judged against the CRM's own unsubscribe endpoint (the lane readout's unsubscribe_url_prefix); none known → fail closed.
      assert.equal(ds.itemNotDispatchableReason(frozen.items[0]!, frozen.senderIdentity, st.lane.unsubscribe_url_prefix), null);
      assert.equal(ds.itemNotDispatchableReason(frozen.items[0]!, frozen.senderIdentity), 'UNSUB_PREFIX_UNKNOWN');
      assert.equal(ds.itemNotDispatchableReason({ ...frozen.items[0]!, threadRef: null }, frozen.senderIdentity, st.lane.unsubscribe_url_prefix), 'NO_THREAD_REF');
      // Its threadRef names a reply the CRM itself reported (ingested from the feed): the CRM lane may answer under it.
      assert.equal(ds.crmReplyIngested('i06', 'r-62'), true);
      assert.equal(ds.crmReplyIngested('i06', 'r-nope'), false);
      return `UNSUBSCRIBE suppressed + pushed · BOOKING_REPLY draft ${drafts[0]!.itemId.slice(0, 12)} threadRef ${drafts[0]!.threadRef} · dispatchable`;
    });

    await step('I07 `unsubscribe` gives UNSUBSCRIBED plus a suppression (source crm: not queued back to the CRM)', async () => {
      const p = prepare('i07');
      const { st, d } = lane('i07');
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-7');
      feed(st, { event_id: `unsub:${p.to[0]}`, kind: 'unsubscribe', batch_id: p.batchId, item_id: p.ids[0], email: p.to[0] }, at(5));
      await d.tick();
      assert.equal(events('i07', 'UNSUBSCRIBED'), 1);
      assert.deepEqual(supp('i07', p.to[0]!).map((s) => `${s.reason}/${s.source}`), ['UNSUBSCRIBE/crm']);
      assert.equal(ds.outboxPendingCount('i07'), 0);
      assert.ok(!st.pushed.some((e) => e.email === p.to[0]), 'the CRM already had it');
      assert.equal(ledger.funnelBySegment('i07').get('seg-hvac')!.unsubscribed, 1);
      return 'UNSUBSCRIBED 1 · suppressed UNSUBSCRIBE/crm · not pushed back · funnel unsubscribed 1';
    });

    await step('I08 meeting, deal and paid events attribute to the touch\'s segment; paid without a currency is rejected', async () => {
      const p = prepare('i08');
      const { st, d } = lane('i08');
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-8');
      feed(st, { event_id: 'meeting:m1:booked', kind: 'meeting_booked', batch_id: p.batchId, item_id: p.ids[0] }, at(10));
      feed(st, { event_id: 'meeting:m1:completed', kind: 'meeting_held', batch_id: p.batchId, item_id: p.ids[0] }, at(20));
      feed(st, { event_id: 'deal:d1:won', kind: 'deal_won', batch_id: p.batchId, item_id: p.ids[0] }, at(30));
      feed(st, { event_id: 'paid:w1', kind: 'paid', batch_id: p.batchId, item_id: p.ids[0], revenue_cents: 150000, currency: 'USD', detail: { cents: 150000, currency: 'USD' } }, at(40));
      await d.tick();
      const f = ledger.funnelBySegment('i08').get('seg-hvac')!;
      assert.deepEqual([f.sent, f.meetingsBooked, f.meetingsHeld, f.dealsWon, f.revenueCents], [1, 1, 1, 1, 150000]);
      assert.equal(ledger.rankSegmentsByRevenue(ledger.funnelBySegment('i08'))[0]!.segmentId, 'seg-hvac');
      feed(st, { event_id: 'paid:w2', kind: 'paid', batch_id: p.batchId, item_id: p.ids[0], revenue_cents: 5000 }, at(50));
      await d.tick();
      assert.equal(ds.readCrmSync('i08').eventsHeldId, 'paid:w2');
      assert.equal(ds.readCrmSync('i08').eventsHeldReason, 'PAID_REQUIRES_CURRENCY');
      assert.equal(ledger.funnelBySegment('i08').get('seg-hvac')!.revenueCents, 150000, 'the currency-less payment added nothing');
      return `seg-hvac: meetings ${f.meetingsBooked}/${f.meetingsHeld} · won ${f.dealsWon} · revenue ${f.revenueCents} USD cents · paid w/o currency → held`;
    });

    await step('I09 3 pages with a crash mid-page 2 (before one event, after another): exact counts, no duplicate rows or ledger lines', async () => {
      const p = prepare('i09', 3);
      const { st, d } = lane('i09');
      st.pageCap = 4; // the CRM returns at most 4 rows per page: 10 events are 3 pages
      const evs: Array<Record<string, unknown>> = [];
      evs.push(sentEvent(st, p.batchId, p.ids[0]!, 'gm-91', 1));
      evs.push(sentEvent(st, p.batchId, p.ids[1]!, 'gm-92', 2));
      evs.push(sentEvent(st, p.batchId, p.ids[2]!, 'gm-93', 3));
      evs.push(feed(st, { event_id: 'delivered:1', kind: 'delivered', batch_id: p.batchId, item_id: p.ids[0] }, at(4)));
      // page 2: seq 5..8
      evs.push(feed(st, { event_id: 'bounce:rcp-9', kind: 'bounce', batch_id: p.batchId, item_id: p.ids[1], email: p.to[1],
        detail: { kind: 'recipient', from: 'mailer-daemon@googlemail.com', subject: 'Undeliverable', text: 'Your message could not be delivered.' } }, at(5)));
      evs.push(feed(st, { event_id: 'meeting:m9:booked', kind: 'meeting_booked', batch_id: p.batchId, item_id: p.ids[0] }, at(6)));
      evs.push(feed(st, { event_id: `unsub:${p.to[2]}`, kind: 'unsubscribe', batch_id: p.batchId, item_id: p.ids[2], email: p.to[2] }, at(7)));
      evs.push(feed(st, { event_id: 'delivered:3', kind: 'delivered', batch_id: p.batchId, item_id: p.ids[2] }, at(8)));
      // page 3: seq 9..10
      evs.push(feed(st, { event_id: 'deal:d9:won', kind: 'deal_won', batch_id: p.batchId, item_id: p.ids[0] }, at(9)));
      evs.push(feed(st, { event_id: 'paid:w9', kind: 'paid', batch_id: p.batchId, item_id: p.ids[0], revenue_cents: 9900, currency: 'USD' }, at(10)));
      const crashes = new Set(['after:bounce:rcp-9', 'before:meeting:m9:booked']);
      crmEvents.__setIngestCrashForTests((e, phase) => {
        const key = `${phase === 'after-apply' ? 'after' : 'before'}:${e.eventId}`;
        if (!crashes.has(key)) return false;
        crashes.delete(key);
        return true;
      });
      const r1 = await d.tick();
      assert.match(String(r1.tenants[0]!.error), /SIMULATED_CRASH after applying bounce:rcp-9/);
      assert.equal(ds.readCrmSync('i09').eventsSeq, 4, 'the cursor holds before the crashed event');
      const r2 = await d.tick();
      assert.match(String(r2.tenants[0]!.error), /SIMULATED_CRASH before applying meeting:m9:booked/);
      assert.equal(ds.readCrmSync('i09').eventsSeq, 5);
      const r3 = await d.tick();
      assert.equal(r3.tenants[0]!.error, null);
      crmEvents.__setIngestCrashForTests(null);
      assert.equal(ds.readCrmSync('i09').eventsSeq, 10);
      assert.equal(crmRows('i09'), 10, 'exactly one ledger row per CRM event');
      assert.deepEqual(['SENT', 'DELIVERED', 'BOUNCED', 'MEETING_BOOKED', 'UNSUBSCRIBED', 'DEAL_WON', 'PAID'].map((k) => events('i09', k)), [3, 2, 1, 1, 1, 1, 1]);
      assert.equal(ledgerRows('i09', 'outbound.reply.owner-review'), 1, 'the re-applied bounce wrote its owner-review line once');
      assert.equal(count("SELECT COUNT(*) AS n FROM ob_suppressions WHERE tenant_id = 'i09'"), 2);
      assert.equal(ledgerRows('i09', 'outbound.crm-ingest.rejected'), 0, 'a crash is not a rejection');
      return `pages of 4 · crash after rcp-9 → cursor 4 · crash before m9 → cursor 5 · then 10 · rows exact (${crmRows('i09')})`;
    });

    await step('I10 CRM suppressions map into ob_suppressions (paged); the outbox is pushed and acked; a CRM error keeps it and blocks dispatch', async () => {
      const p = prepare('i10', 1, 2);
      const { st, d } = lane('i10');
      st.pageCap = 2;
      st.crmSuppressions.push(
        { email: 'a@x.example', reason: 'unsubscribe', created_at: 100 }, { email: 'b@x.example', reason: 'opt-out', created_at: 101 },
        { email: 'c@x.example', reason: 'bounce', created_at: 102 }, { email: 'd@x.example', reason: 'invalid-mailbox', created_at: 103 },
        { email: 'e@x.example', reason: 'something-new', created_at: 104 }, { domain: 'spammy.example', reason: 'invalid-domain', created_at: 105 },
      );
      suppression.recordSuppression({ tenantId: 'i10', key: 'local@y.example', reason: 'UNSUBSCRIBE', source: 'reply-router:gmail', evidenceRef: 'reply:l1' });
      assert.equal(ds.outboxPendingCount('i10'), 1);
      await d.tick();
      const map = Object.fromEntries(['a@x.example', 'b@x.example', 'c@x.example', 'd@x.example', 'e@x.example', 'spammy.example'].map((k) => [k, supp('i10', k).map((s) => `${s.reason}/${s.source}`).join(',')]));
      assert.deepEqual(map, { 'a@x.example': 'UNSUBSCRIBE/crm', 'b@x.example': 'UNSUBSCRIBE/crm', 'c@x.example': 'BOUNCE_HARD/crm', 'd@x.example': 'MANUAL/crm', 'e@x.example': 'MANUAL/crm', 'spammy.example': 'MANUAL/crm' });
      assert.ok(callsOf(st, 'suppression_list') >= 3, 'paged');
      assert.deepEqual(ds.readCrmSync('i10').suppAfter, { created_at: 105, email: 'spammy.example' });
      assert.equal(ds.outboxPendingCount('i10'), 0, 'pushed and acked');
      assert.deepEqual(st.pushed.map((e) => `${e.email}/${e.reason}`), ['local@y.example/unsubscribe'], 'only the local one went out; none of the CRM\'s came back');
      await d.tick(); // the CRM now lists it as "solomon:unsubscribe": pulled back, it maps to the same reason (no new row)
      assert.deepEqual(supp('i10', 'local@y.example').map((x) => `${x.reason}/${x.source}`), ['UNSUBSCRIBE/reply-router:gmail']);
      assert.equal(ds.outboxPendingCount('i10'), 0, 'and it is not queued back out');
      const ctx = suppression.loadEligibilityContext('i10', iso(nowMs));
      assert.ok(ctx.suppressed.has('a@x.example') && ctx.suppressedDomains.has('spammy.example'), 'the screen sees the CRM list');
      // A CRM error keeps the outbox and blocks dispatch (the item is due at 09:02).
      suppression.recordSuppression({ tenantId: 'i10', key: 'second@y.example', reason: 'COMPLAINT', source: 'reply-router:gmail', evidenceRef: 'reply:l2' });
      st.throwOn.add('suppression_add');
      nowMs = T0 + 3 * MIN;
      await d.tick();
      assert.equal(ds.outboxPendingCount('i10'), 1, 'kept');
      assert.equal(callsOf(st, 'outbound_dispatch'), 0, 'dispatch blocked');
      assert.equal(ds.readCrmSync('i10').holdReason, 'SUPPRESSION_SYNC_STALE');
      st.throwOn.delete('suppression_add');
      await d.tick();
      assert.equal(ds.outboxPendingCount('i10'), 0);
      assert.equal(callsOf(st, 'outbound_dispatch'), 1, 'released once the CRM has it');
      assert.equal(ds.readDispatchRows('i10', p.batchId)[0]!.state, 'SENT');
      return `6 CRM rows → ${Object.values(map).join(' ')} · outbox pushed/acked · CRM error → held, 0 calls → pushed → sent`;
    });

    await step('I11 `delivered` gives DELIVERED (accepted, no bounce in 72 h)', async () => {
      const p = prepare('i11');
      const { st, d } = lane('i11');
      sentEvent(st, p.batchId, p.ids[0]!, 'gm-11');
      feed(st, { event_id: `delivered:${p.batchId}:${p.ids[0]}`, kind: 'delivered', batch_id: p.batchId, item_id: p.ids[0], detail: { basis: 'no-dsn-72h' } }, at(72 * 60));
      await d.tick();
      assert.equal(events('i11', 'DELIVERED'), 1);
      assert.equal(ledger.funnelBySegment('i11').get('seg-hvac')!.delivered, 1);
      return 'DELIVERED 1 · funnel delivered 1';
    });

    await step('I12 an unknown kind is rejected and the cursor holds', async () => {
      prepare('i12');
      const { st, d } = lane('i12');
      feed(st, { event_id: 'complaint:9', kind: 'complaint', email: 'x@y.example' }, at(1));
      feed(st, { event_id: 'delivered:z', kind: 'delivered', item_id: 'obt_whatever' }, at(2));
      await d.tick();
      await d.tick();
      const sync = ds.readCrmSync('i12');
      assert.equal(sync.eventsSeq, 0);
      assert.equal(sync.eventsHeldId, 'complaint:9');
      assert.match(String(sync.eventsHeldReason), /^UNKNOWN_KIND: complaint/);
      assert.equal(sync.eventsOkAt, null, 'never fresh while held');
      assert.equal(events('i12', 'DELIVERED'), 0);
      assert.equal(ledgerRows('i12', 'outbound.crm-ingest.rejected'), 1);
      assert.equal(networkCalls, 0);
      return `held on complaint:9 (${sync.eventsHeldReason}) · cursor 0 · rejected once · fetch ${networkCalls}`;
    });
    await step('I13 a held event stays held and is shown (id, kind, why); the owner skips exactly that one: the next events apply up to the next bad one, which holds again; then dispatch resumes', async () => {
      const { buildOutboundSnapshot } = await import('../../server/src/runtime/outbound/snapshot.js');
      const p = prepare('i13', 2, 1);
      const { st, d } = lane('i13');
      feed(st, { event_id: 'complaint:13', kind: 'complaint', email: 'x@y.example' }, at(0));
      feed(st, { event_id: 'unsub:gone1', kind: 'unsubscribe', email: 'gone1@else.example' }, at(0));
      feed(st, { event_id: 'complaint:13c', kind: 'complaint', email: 'z@y.example' }, at(0));
      feed(st, { event_id: 'unsub:gone2', kind: 'unsubscribe', email: 'gone2@else.example' }, at(0));
      await d.tick();
      const held = buildOutboundSnapshot('i13').dispatch.heldEvent;
      assert.equal(held?.id, 'complaint:13');
      assert.equal(held?.kind, 'complaint');
      assert.match(String(held?.why), /^UNKNOWN_KIND: complaint/);
      assert.equal(held?.seq, 1);
      for (let k = 1; k <= 3; k += 1) { nowMs = T0 + k * MIN; await d.tick(); }
      assert.equal(ds.readCrmSync('i13').eventsHeldId, 'complaint:13', 'nothing skips itself (fail closed)');
      assert.equal(ds.readCrmSync('i13').holdReason, 'EVENTS_STALE');
      assert.equal(callsOf(st, 'outbound_dispatch'), 0);
      assert.deepEqual(ds.skipHeldCrmEvent('i13', 'complaint:13c', 'owner'), { ok: false, code: 'EVENT_NOT_HELD', heldEventId: 'complaint:13' }, 'only the event held now');
      assert.equal(ds.skipHeldCrmEvent('i13', 'complaint:13', 'owner').ok, true);
      nowMs = T0 + 4 * MIN;
      await d.tick();
      let sync = ds.readCrmSync('i13');
      assert.equal(sync.eventsSeq, 2, 'past the skipped event, then the next one applied');
      assert.equal(sync.eventsHeldId, 'complaint:13c', 'the next bad event holds again');
      assert.deepEqual(supp('i13', 'gone1@else.example').map((x) => x.reason), ['UNSUBSCRIBE']);
      assert.equal(supp('i13', 'gone2@else.example').length, 0, 'nothing past the new hold');
      assert.equal(callsOf(st, 'outbound_dispatch'), 0);
      assert.equal(ds.skipHeldCrmEvent('i13', 'complaint:13c', 'owner').ok, true);
      nowMs = T0 + 5 * MIN;
      await d.tick();
      sync = ds.readCrmSync('i13');
      assert.equal(sync.eventsSeq, 4);
      assert.equal(sync.eventsHeldId, null);
      assert.equal(buildOutboundSnapshot('i13').dispatch.heldEvent, null);
      assert.deepEqual(supp('i13', 'gone2@else.example').map((x) => x.reason), ['UNSUBSCRIBE']);
      assert.equal(events('i13', 'COMPLAINED'), 0, 'a skipped event is never applied');
      assert.equal(ledgerRows('i13', 'outbound.crm-ingest.skipped'), 2);
      assert.equal(ds.readDispatchRows('i13', p.batchId)[0]!.state, 'SENT', 'dispatch resumes');
      return `held complaint:13 (shown) · 4 ticks still held, 0 calls · skip → seq 2 applied, held complaint:13c · skip → cursor 4 · item 1 SENT · 2 DECISIONs`;
    });
  } finally {
    crmEvents.__setIngestCrashForTests(null);
    disp.__resetOutboundDispatchForTests();
  }

  harness.finish();
}

main().then(() => process.exit(0), (error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
