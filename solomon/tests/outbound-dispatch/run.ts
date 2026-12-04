#!/usr/bin/env tsx
/**
 * OUTBOUND DISPATCH (remake belt "autonomous outbound", slice 3, slice3-plan.md §3, §8, §11): the CRM sends the batch
 * the owner approved, one item per call, behind Solomon's gates G1–G11; Solomon never sends.
 *
 *   D01  no SOLOMON_OUTBOUND_DISPATCH=1 → started:false, no listener, 0 CRM calls
 *   D02  STOPPED or TRIPPED → 0 dispatch (and 0 submit) calls
 *   D03  the submitted `sealed` re-hashes to manifestHash; the golden vector (fixtures/solomon-manifest-v1.json) gives
 *        expected_canonical and the pinned hash byte for byte; only items whose plannedAt has come are sent
 *   D04  a "sent" receipt without a provider message id → no SENT, the item UNKNOWN and a ledger alert
 *   D05  a crash in REQUESTED replays the same key: 1 SENT row, the fake CRM's Gmail counter stays 1
 *   D06  Stop after item 1: item 2 is never called; outbound_halt is called in the same tick; a throwing halt is retried
 *        next tick and its ack logged; a Stop outside any tick reaches the CRM on the next event-loop turn
 *   D07  broker.setArmed(false) (stand down) behaves like D06
 *   D08  breakerTripped:null, a lane bounce of 3/50 or the lane's breaker_tripped → 0 dispatches, TRIPPED: before the
 *        hand-over 0 submits; after it, the CRM is halted. An unreadable readout (a throw, or deliverability: null)
 *        only HOLDS until it has been unreadable without a break for 15 min AND 3 readouts in a row; the durable count
 *        and start reset on any good readout
 *   D09  a suppression pull older than 15 min, or a non-empty outbox → SUPPRESSION_SYNC_STALE
 *   D10  a stale or held event cursor → EVENTS_STALE
 *   D11  mailbox cap 2 with 2 SENT → CAP_REACHED; spacing is re-checked at send time
 *   D12  after expiresAt → NOT_SENT_EXPIRED, 0 calls
 *   D13  VERIFICATION_REQUIRED → REFUSED, never retried; SPACING → DEFERRED, retried; the CRM's other answers as built:
 *        IN_FLIGHT keeps REQUESTED and replays, halted LANE_DISABLED is final and holds, a BOUNCE_RATE refusal is
 *        final and TRIPS, a submit answered HALTED closes the items HALTED, an ITEM_NOT_DISPATCHABLE submit REFUSED
 *   D14  a sender mismatch (lane sender, or config mailbox) → MAILBOX_MISMATCH
 *   D15  the R04/OR11 import closure still holds; outbound-dispatch.ts is outside runtime/outbound/ and started only
 *        from index.ts's listen callback
 *   D16  the fetch spy, the socket spy, the Gmail-transport spy and the comms-gate spy all stay at 0; no set_daemon;
 *        the CRM bridge never offers the lane's send/spend tools
 *   D17  a Gmail rate limit pauses the CRM sender: the item waits out retry_after with no call and no readout, a sender
 *        pause only HOLDS (SENDER_PAUSED: no trip, no halt), and all 4 items go out once it has passed
 *   D18  replays count only calls nobody answered: 6 DAILY_CAP deferrals, a timeout, then sent (no UNKNOWN, no ALERT);
 *        5 unanswered in a row still end UNKNOWN; retry_after_sec is honoured (no call, no 'requested' row before it);
 *        the CRM's read-error deferrals (DNC_UNREADABLE, an unreadable kill switch) are deferrals, retried after 60 s
 *   D19  the unsubscribe link is judged against the CRM's own endpoint (unsubscribe_url_prefix): another endpoint →
 *        each item REFUSED UNSUB_LINK_MISMATCH and the batch never handed over (no trip); no or a non-https prefix →
 *        the readout is unreadable (held); a prefix change after acceptance refuses item by item; Solomon's gate is at
 *        least as strict as the CRM's checkSealed on every body variant; the config base must be a ?token= endpoint
 *   D20  a BOOKING_REPLY whose threadRef is not a CRM reply Solomon ingested is never handed to the CRM (it would refuse
 *        the whole batch: the fake does); under real CRM replies the batch goes, and the CRM's ALREADY_ANSWERED refuses
 *        just that item
 *   D21  the CRM's own rules as built, through the loop: DNC → REFUSED, Gmail 5xx → UNKNOWN (ALERT), a read error →
 *        DEFERRED then SENT, Gmail 4xx → FAILED, ALREADY_CONTACTED → REFUSED; nothing trips
 *   D22  (re-review P7) one readout whose deliverability is null mid-batch holds one tick: ARMED, nothing halted, the
 *        count back to 0 on the next good readout, and the rest of the batch goes out
 *   D23  a CRM submit refusal that names one item puts the CRM's code and reason on that item only; the others keep
 *        the batch code; a local batch-level reason (TOKEN_REPEATED) applies to every item
 *
 * Hermetic: SQLite under a temp dir, a pinned outbound clock, an in-memory fake CRM (fake-crm.ts) whose "send" is a
 * counter, fetch replaced by a spy (0), a socket spy (0). Nothing is transmitted.
 * Run: npm run test:outbound-dispatch
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import net from 'node:net';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';
import { FAKE_UNSUBSCRIBE_URL_PREFIX, callsOf, fakeCheckSealed, feed, makeFakeCrm, sha256Canonical, type FakeCrmState } from './fake-crm.js';

initMetaGovernanceTestRuntime('solomon-outbound-dispatch-');
process.env.NODE_ENV = 'test';
delete process.env.SOLOMON_OUTBOUND_DISPATCH;
delete process.env.RONIN_CRM_MCP_TOKEN;

let networkCalls = 0;
globalThis.fetch = (async () => { networkCalls += 1; throw new Error('NETWORK_FORBIDDEN_IN_THIS_SUITE'); }) as typeof fetch;
const externalSockets: string[] = [];
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function patchedConnect(this: net.Socket, ...args: unknown[]) {
  let first = args[0] as unknown;
  if (Array.isArray(first)) first = first[0];
  const host = first && typeof first === 'object' ? String((first as { host?: string; path?: string }).host ?? ((first as { path?: string }).path ? 'unix' : 'localhost')) : typeof args[1] === 'string' ? args[1] : 'localhost';
  if (!['127.0.0.1', 'localhost', '::1', 'unix'].includes(host)) externalSockets.push(host);
  return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;

const HERE = dirname(fileURLToPath(import.meta.url));
const root = resolve(HERE, '../..');
const PINNED_GOLDEN_HASH = '9b51392a385399cf213b9394b20ed960195cdae70b467e30621fe305f4f0fe02';
const PINNED_FIXTURE_FILE_SHA256 = 'a94373fa5916b7c4c04ef418f5a47bce2b00d4e0114d669a2e3e8a0b4636c6fb';
const TZ = 'America/Phoenix'; // configuration in the fixture; server code never names a place
const T0 = Date.parse('2026-10-06T16:00:00.000Z'); // 09:00 in the fixture zone
const TODAY = '2026-10-06';
const MIN = 60_000;
const SENDER = 'robbie@ronin.example';
const IDENTITY = { fromName: 'Robbie at Ronin', postalAddress: '100 N Central Ave, Phoenix, AZ 85004', unsubscribeLine: 'Reply "unsubscribe" and I will not email you again.' };
const UNSUB_BASE = 'https://crm.ronin.example/api/unsubscribe?token=';
const ON = { SOLOMON_OUTBOUND_DISPATCH: '1' } as NodeJS.ProcessEnv;
const iso = (ms: number): string => new Date(ms).toISOString();

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND DISPATCH');
  harness.start();
  await bootstrapMetaGovernanceStorage();

  const { logger } = await import('../../server/src/utils/logging.js');
  // Gmail-transport and comms-gate spies: both modules log every send attempt and gate decision under their own name.
  const sendLogs: string[] = [];
  for (const level of ['debug', 'info', 'warn', 'error', 'audit', 'failClosed'] as const) {
    const orig = logger[level];
    (logger as Record<string, (ctx: string, m: string, meta?: unknown) => void>)[level] = (ctx, m, meta) => {
      if (/gmail-send|comms-send|send-gate/i.test(String(ctx))) sendLogs.push(`${ctx}: ${m}`);
      return orig(ctx, m, meta);
    };
  }
  const { getDb } = await import('../../server/src/storage/db.js');
  const { canonicalJson } = await import('../../server/src/utils/canonical-json.js');
  const store = await import('../../server/src/runtime/outbound/store.js');
  const control = await import('../../server/src/runtime/outbound/control.js');
  const config = await import('../../server/src/runtime/outbound/config.js');
  const batches = await import('../../server/src/runtime/outbound/outreach-batch.js');
  const suppression = await import('../../server/src/runtime/outbound/suppression.js');
  const ds = await import('../../server/src/runtime/outbound/dispatch-store.js');
  const obEvents = await import('../../server/src/runtime/outbound/events.js');
  const { buildOutboundSnapshot } = await import('../../server/src/runtime/outbound/snapshot.js');
  const disp = await import('../../server/src/runtime/outbound-dispatch.js');
  const { RoninCrm } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  const bridge = await import('../../server/src/runtime/crm-tool-bridge.js');
  config.__setDeviceTimezoneForTests(() => null);

  let nowMs = T0;
  store.__setOutboundClock(() => new Date(nowMs));

  const step = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    try { harness.check(name, true, await fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };
  const count = (sql: string, ...args: string[]): number => Number((getDb().prepare(sql).get(...args) as { n: number }).n);
  const sentRows = (tenant: string): number => count("SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND kind = 'SENT'", tenant);
  const ledgerRows = (tenant: string, kind: string): Array<{ p: Record<string, unknown>; status: string }> =>
    (getDb().prepare('SELECT requestPayload, responsePayload FROM ledger WHERE tenantId = ? ORDER BY rowid ASC').all(tenant) as Array<{ requestPayload: string; responsePayload: string }>)
      .map((r) => ({ p: JSON.parse(r.requestPayload) as Record<string, unknown>, status: String((JSON.parse(r.responsePayload) as { status?: string }).status ?? '') })).filter((x) => x.p.kind === kind);
  const states = (tenant: string, batchId: string): string[] => ds.readDispatchRows(tenant, batchId).map((r) => r.state);
  const flush = async (): Promise<void> => { for (let k = 0; k < 6; k += 1) await new Promise((r) => setImmediate(r)); };
  const tokenFor = (tenant: string, k: number): string => createHash('sha256').update(`${tenant}:${k}`).digest('hex').slice(0, 48);

  /** A configured, ARMED tenant with an APPROVED batch whose items are planned `offsetsMin` minutes after T0. */
  const prepare = (tenant: string, o: { offsetsMin?: number[]; mailbox?: Record<string, unknown>; mutate?: (item: Record<string, any>, k: number) => void } = {}) => {
    nowMs = T0;
    const offsets = o.offsetsMin ?? [1, 2];
    config.setOutboundConfig(tenant, 'owner', {
      senderIdentity: IDENTITY, yourBusiness: 'Ronin, local marketing for home-service businesses', timezone: TZ, bookingLink: 'https://cal.ronin.example/robbie',
      mailboxes: [{ mailboxId: 'm1', address: SENDER, dailyCap: 10, minSpacingSec: 60, window: { startMinute: 0, endMinute: 1440 }, ...(o.mailbox ?? {}) }],
      segments: [{ segmentId: 'seg-hvac', campaignId: 'camp-1', target: 'HVAC contractors', area: 'Phoenix AZ' }], unsubscribeBaseUrl: UNSUB_BASE,
    });
    control.armOutbound(tenant, 'owner', '');
    const items = offsets.map((off, k) => {
      const item: Record<string, any> = {
        itemId: `obt_${tenant}_${k + 1}`, kind: 'FIRST_TOUCH', segmentId: 'seg-hvac', campaignId: 'camp-1', contactKey: `domain:${tenant}${k + 1}.example`,
        to: `owner@${tenant}${k + 1}.example`, mailboxId: 'm1', plannedAt: iso(T0 + off * MIN), subject: `A question for ${tenant} ${k + 1}`,
        body: `Hi ${tenant} ${k + 1} team,\n\nWould a short call next week be useful?`, inReplyToTouchId: null, evidence: ['businessName from OpenStreetMap'],
        receipt: { leadEngineRunId: 'run-1', verifierChecks: 1, verifierCostMicros: 2500, modelCalls: 0, expected: null },
        fromAddress: SENDER, unsubscribeToken: tokenFor(tenant, k),
      };
      o.mutate?.(item, k);
      return item;
    });
    const frozen = batches.freezeOutreachBatch({ tenantId: tenant, preparedFor: TODAY, timezone: TZ, items: items as never, screenedOut: [], senderIdentity: IDENTITY,
      totals: { leadEngineRunId: 'run-1', verifierChecks: items.length, verifierCostMicros: 2500 * items.length, modelCalls: 0, expected: null, leadEngineRuns: 1 }, unsubscribeBaseUrl: UNSUB_BASE });
    const staged = batches.stageOutreachBatch(frozen);
    const approval = batches.approveOutreachBatch({ tenantId: tenant, batchId: staged.batchId, expectedManifestHash: staged.manifestHash, approvedBy: 'owner' });
    return { batchId: staged.batchId, manifestHash: staged.manifestHash, itemIds: staged.items.map((i) => i.itemId), staged, approval };
  };
  /** A dispatch lane for one tenant over a fresh fake CRM. */
  const lane = (tenant: string, env: NodeJS.ProcessEnv = ON) => {
    disp.__resetOutboundDispatchForTests();
    const fake = makeFakeCrm({ now: () => nowMs, sender: SENDER });
    const crm = new RoninCrm(fake.caller as never);
    const d = disp.startOutboundDispatch({ env, autoStart: false, deps: { resolveCrm: (t) => (t === tenant ? crm : null), tenants: () => [tenant] } });
    return { st: fake.st, d };
  };
  const allFakes: FakeCrmState[] = [];
  const track = <T extends { st: FakeCrmState }>(x: T): T => { allFakes.push(x.st); return x; };

  try {
    await step('D01 no SOLOMON_OUTBOUND_DISPATCH=1 → started:false, no listener, 0 CRM calls (even with an approved batch due and a Stop)', async () => {
      const p = prepare('d01', { offsetsMin: [0] });
      for (const env of [{}, { SOLOMON_OUTBOUND_DISPATCH: '0' }, { SOLOMON_OUTBOUND_DISPATCH: 'true' }] as NodeJS.ProcessEnv[]) {
        const { st, d } = track(lane('d01', env));
        assert.equal(d.started, false);
        assert.equal(d.reason, 'SOLOMON_OUTBOUND_DISPATCH is not 1');
        assert.deepEqual(await d.tick(), { skipped: 'OFF', tenants: [] });
        assert.equal(st.calls.length, 0, 'not one CRM call');
        d.stop();
      }
      control.stopOutbound('d01', 'owner', 'test');
      await flush();
      assert.equal(allFakes.reduce((a, s) => a + s.calls.length, 0), 0, 'no listener pushed a halt');
      assert.equal(ds.outboundDispatchRunning(), false);
      assert.equal(buildOutboundSnapshot('d01').dispatch.enabled, false);
      assert.equal(sentRows('d01'), 0);
      return `3 env values → OFF · CRM calls 0 · batch ${p.batchId.slice(0, 12)} untouched`;
    });

    await step('D02 STOPPED or TRIPPED → 0 dispatch calls and 0 submit calls', async () => {
      const out: string[] = [];
      for (const [tenant, act] of [['d02s', 'stop'], ['d02t', 'trip']] as const) {
        prepare(tenant, { offsetsMin: [0] });
        if (act === 'stop') control.stopOutbound(tenant, 'owner', 'owner stop'); else control.tripOutbound(tenant, 'test trip');
        const { st, d } = track(lane(tenant));
        nowMs = T0 + MIN;
        await d.tick();
        await d.tick();
        assert.equal(callsOf(st, 'outbound_dispatch'), 0);
        assert.equal(callsOf(st, 'outbound_batch_submit'), 0);
        assert.equal(sentRows(tenant), 0);
        out.push(`${control.getOutboundControl(tenant).state}: dispatch ${callsOf(st, 'outbound_dispatch')}, submit ${callsOf(st, 'outbound_batch_submit')}`);
      }
      return out.join(' · ');
    });

    await step('D03 the submitted sealed re-hashes to manifestHash; the golden vector reproduces expected_canonical and 9b51392a… byte for byte; 09:05 is not sent at 09:01', async () => {
      const raw = readFileSync(join(HERE, 'fixtures', 'solomon-manifest-v1.json'));
      assert.equal(createHash('sha256').update(raw).digest('hex'), PINNED_FIXTURE_FILE_SHA256, 'the shared fixture is unchanged');
      const fx = JSON.parse(raw.toString('utf8')) as { sealed: Record<string, unknown>; expected_canonical: string; expected_hash: string };
      assert.equal(canonicalJson(fx.sealed), fx.expected_canonical, 'canonicalJson(sealed) is byte-identical to expected_canonical');
      assert.equal(batches.outreachBatchManifestHash(fx.sealed as never), fx.expected_hash, "Solomon's outreachBatchManifestHash path reproduces expected_hash");
      assert.equal(batches.outreachBatchManifestHash(batches.sealedBatch(fx.sealed as never)), PINNED_GOLDEN_HASH);
      assert.equal(fx.expected_hash, PINNED_GOLDEN_HASH);

      const p = prepare('d03', { offsetsMin: [1, 5] });
      const { st, d } = track(lane('d03'));
      nowMs = T0 + MIN; // 09:01
      const r = await d.tick();
      const submit = st.calls.find((c) => c.tool === 'outbound_batch_submit');
      assert.ok(submit, 'the batch was handed to the CRM');
      assert.equal(submit!.args.batch_id, p.batchId);
      assert.equal(submit!.args.manifest_hash, p.manifestHash);
      assert.equal(sha256Canonical(submit!.args.sealed), p.manifestHash, 'the CRM re-hash of the submitted sealed object equals manifestHash');
      const stored = JSON.parse(String((getDb().prepare('SELECT batch_json FROM ob_batches WHERE tenant_id = ? AND batch_id = ?').get('d03', p.batchId) as { batch_json: string }).batch_json));
      assert.deepEqual(submit!.args.sealed, JSON.parse(JSON.stringify(batches.sealedBatch(stored))), 'exactly the sealed object as stored');
      assert.deepEqual(Object.keys(submit!.args.sealed).sort(), ['expiresAt', 'items', 'preparedFor', 'senderIdentity', 'tenantId']);
      assert.equal(submit!.args.approval.approval_id, p.approval ? ds.approvedBatchRecord('d03', p.batchId)!.approvalId : null);
      const dispatched = st.calls.filter((c) => c.tool === 'outbound_dispatch').map((c) => c.args.item_id);
      assert.deepEqual(dispatched, [p.itemIds[0]], 'only the 09:01 item went at 09:01');
      assert.deepEqual(states('d03', p.batchId), ['SENT', 'PENDING']);
      assert.equal(sentRows('d03'), 1);
      const sent = getDb().prepare("SELECT provider_message_id, provider_event_id, source, mailbox_id, approval_id FROM ob_events WHERE tenant_id = 'd03' AND kind = 'SENT'").get() as Record<string, string>;
      assert.deepEqual([sent.provider_message_id, sent.provider_event_id, sent.source, sent.mailbox_id], ['gm-1', `sent:${p.batchId}:${p.itemIds[0]}`, 'crm', 'm1']);
      assert.ok(sent.approval_id && sent.approval_id.startsWith('oba_'));
      const snap = buildOutboundSnapshot('d03');
      assert.equal(snap.dispatch.enabled, true);
      assert.equal(snap.dispatch.lane, 'ON');
      assert.deepEqual(snap.dispatch.counts, { pending: 1, sent: 1, deferred: 0, refused: 0, unknown: 0, notSent: 0 });
      assert.equal(snap.dispatch.nextAt, iso(T0 + 5 * MIN));
      assert.equal(r.tenants[0]!.sent, 1);
      return `golden ${fx.expected_hash.slice(0, 8)} ✓ canonical ${fx.expected_canonical.length} chars ✓ · submit re-hash = ${p.manifestHash.slice(0, 8)} · 09:01 sent, 09:05 PENDING`;
    });

    await step('D04 a receipt without a provider message id → no SENT, the item UNKNOWN and a ledger alert', async () => {
      const p = prepare('d04', { offsetsMin: [0] });
      const { st, d } = track(lane('d04'));
      st.dispatchHook = () => ({ status: 'sent', code: null, receipt: { provider: 'gmail', provider_message_id: null, thread_id: 'th-x', sent_at: iso(nowMs) } });
      await d.tick();
      await d.tick();
      assert.equal(sentRows('d04'), 0, 'no SENT without the provider message id');
      assert.deepEqual(states('d04', p.batchId), ['UNKNOWN']);
      assert.equal(ds.readDispatchRows('d04', p.batchId)[0]!.code, 'RECEIPT_WITHOUT_MESSAGE_ID');
      const alerts = ledgerRows('d04', 'outbound.dispatch.unknown');
      assert.equal(alerts.length, 1);
      assert.equal(alerts[0]!.status, 'ALERT');
      assert.equal(callsOf(st, 'outbound_dispatch'), 1, 'UNKNOWN is never retried');
      assert.equal(buildOutboundSnapshot('d04').dispatch.counts.unknown, 1);
      return `SENT 0 · state UNKNOWN (RECEIPT_WITHOUT_MESSAGE_ID) · ledger alert ${alerts.length} · dispatch calls ${callsOf(st, 'outbound_dispatch')}`;
    });

    await step('D05 a crash in REQUESTED replays the same key: 1 SENT row, the CRM Gmail counter 1 (also when the feed reports the send too)', async () => {
      const out: string[] = [];
      for (const [tenant, project] of [['d05', false], ['d05f', true]] as const) {
        const p = prepare(tenant, { offsetsMin: [0] });
        const { st, d } = track(lane(tenant));
        st.projectSent = project;
        let first = true;
        st.dispatchHook = ({ send }) => { if (first) { first = false; send(); return new Error('socket hang up (after Gmail accepted)'); } return undefined; };
        await d.tick();
        assert.deepEqual(states(tenant, p.batchId), ['REQUESTED'], 'no answer: still REQUESTED, nothing assumed');
        assert.equal(sentRows(tenant), 0);
        nowMs += MIN;
        await d.tick();
        assert.deepEqual(states(tenant, p.batchId), ['SENT']);
        assert.equal(sentRows(tenant), 1, 'one SENT row');
        assert.equal(st.gmailSends, 1, 'the CRM sent once');
        const keys = st.calls.filter((c) => c.tool === 'outbound_dispatch').map((c) => `${c.args.batch_id}:${c.args.item_id}`);
        assert.ok(keys.every((k) => k === `${p.batchId}:${p.itemIds[0]}`), 'every call used the same key');
        out.push(`${project ? 'feed on' : 'feed off'}: calls ${keys.length} (same key) · gmail ${st.gmailSends} · SENT ${sentRows(tenant)}`);
      }
      return out.join(' · ');
    });

    await step('D06 Stop after item 1: item 2 never called, halt in the same tick; a throwing halt is retried next tick and acked; a Stop outside a tick halts on the next turn', async () => {
      assert.equal(disp.DISPATCH_STOP_LATENCY.callsAfterStop, 0);
      assert.equal(disp.DISPATCH_STOP_LATENCY.inFlightAtMost, 1);
      assert.equal(disp.DISPATCH_STOP_LATENCY.haltPushTurns, 1);
      assert.ok(disp.DISPATCH_STOP_LATENCY.haltRetryEveryMs <= 60_000);
      const out: string[] = [];
      for (const [tenant, haltThrows] of [['d06', 0], ['d06b', 1]] as const) {
        const p = prepare(tenant, { offsetsMin: [1, 2] });
        const { st, d } = track(lane(tenant));
        st.haltThrows = haltThrows;
        st.dispatchHook = ({ itemId, send }) => {
          if (itemId !== p.itemIds[0]) return undefined;
          const answer = send();
          control.stopOutbound(tenant, 'owner', 'owner tapped Stop'); // the owner stops while item 1 is on the wire
          nowMs += 2 * MIN; // a slow call: item 2's slot and spacing have both come by the time it returns
          return answer;
        };
        nowMs = T0 + 2.5 * MIN;
        await d.tick();
        assert.deepEqual(st.calls.filter((c) => c.tool === 'outbound_dispatch').map((c) => c.args.item_id), [p.itemIds[0]], 'item 2 is never called');
        assert.equal(st.haltCalls, 1, 'halt called in the same tick');
        assert.equal(ledgerRows(tenant, 'outbound.dispatch.halt-sent').length, 1);
        if (haltThrows) {
          assert.deepEqual(states(tenant, p.batchId), ['SENT', 'PENDING'], 'not acked yet: item 2 waits, and is still never called');
          assert.equal(ledgerRows(tenant, 'outbound.dispatch.halt-failed').length, 1);
          await d.tick();
          assert.equal(st.haltCalls, 2, 'retried on the next tick');
        }
        assert.deepEqual(states(tenant, p.batchId), ['SENT', 'HALTED']);
        assert.equal(ledgerRows(tenant, 'outbound.dispatch.halt-acked').length, 1, 'the ack is logged');
        assert.equal(callsOf(st, 'outbound_dispatch'), 1);
        await d.tick();
        assert.equal(st.haltCalls, haltThrows ? 2 : 1, 'an acked halt is not repeated');
        out.push(`${tenant}: dispatch 1 · halt calls ${st.haltCalls} · [${states(tenant, p.batchId).join(', ')}]`);
      }
      // The push path alone: the batch is accepted, nothing is due, the owner stops between ticks.
      const p = prepare('d06c', { offsetsMin: [30] });
      const { st, d } = track(lane('d06c'));
      await d.tick();
      assert.equal(ds.readDispatchBatch('d06c', p.batchId)!.submitState, 'ACCEPTED');
      assert.equal(st.haltCalls, 0);
      control.stopOutbound('d06c', 'owner', 'stop from the pill');
      await flush();
      assert.equal(st.haltCalls, 1, 'outbound_halt on the next event-loop turn, no tick needed');
      assert.deepEqual(states('d06c', p.batchId), ['HALTED']);
      nowMs = T0 + 31 * MIN;
      await d.tick();
      assert.equal(callsOf(st, 'outbound_dispatch'), 0);
      out.push(`push: halt ${st.haltCalls} before any tick`);
      return out.join(' · ');
    });

    await step('D07 broker.setArmed(false) (stand down) behaves like D06: the CRM is halted at once, and nothing is dispatched after', async () => {
      const { registerAuthoritySpine } = await import('../../server/src/runtime/control-surface/authority/register.js');
      const { registerOutboundStandDown } = await import('../../server/src/runtime/outbound-stand-down.js');
      const { nonePrincipal } = await import('../../server/src/runtime/control-surface/contracts.js');
      const spine = registerAuthoritySpine({ startTimers: false, bootExpiry: false });
      const off = registerOutboundStandDown();
      try {
        const p = prepare('d07', { offsetsMin: [5, 6] });
        const { st, d } = track(lane('d07'));
        await d.tick();
        assert.equal(ds.readDispatchBatch('d07', p.batchId)!.submitState, 'ACCEPTED');
        const owner = { ...nonePrincipal('d07', 'owner-robbie', 'desktop_nonce', true), kind: 'operator_typed' as const };
        const down = spine.broker.setArmed({ tenantId: 'd07', armed: false, principal: owner, reason: 'dock' });
        assert.equal(down.ok, true);
        assert.equal(control.getOutboundControl('d07').state, 'STOPPED');
        await flush();
        assert.equal(st.haltCalls, 1, 'stand down reached the CRM');
        nowMs = T0 + 10 * MIN;
        await d.tick();
        assert.equal(callsOf(st, 'outbound_dispatch'), 0);
        assert.deepEqual(states('d07', p.batchId), ['HALTED', 'HALTED']);
        return `stand down → STOPPED → halt ${st.haltCalls} · dispatch 0 · [${states('d07', p.batchId).join(', ')}]`;
      } finally {
        off();
        spine.stop();
      }
    });

    await step('D08 breakerTripped:null, a lane bounce of 3/50 or the lane breaker → TRIPPED (0 submits before the hand-over; an accepted batch is halted); an unreadable readout (a throw, or a null deliverability) only HOLDS until it has been unreadable 15 min and 3 readouts in a row; a good readout resets both', async () => {
      const trips: Array<[string, (st: FakeCrmState) => void]> = [
        ['d08c', (st) => { (st.deliverability as Record<string, unknown>).breakerTripped = null; }],
        ['d08d', (st) => { st.lane.bounce = { bounced: 3, window: 50 }; }],
        ['d08e', (st) => { st.lane.breaker_tripped = true; }],
      ];
      const out: string[] = [];
      for (const [tenant, set] of trips) {
        // Broken before the batch is handed over: the readout taken before the submit trips; the CRM never gets it.
        const p = prepare(tenant, { offsetsMin: [0] });
        const { st, d } = track(lane(tenant));
        set(st);
        await d.tick();
        await d.tick();
        const c = control.getOutboundControl(tenant);
        assert.equal(callsOf(st, 'outbound_dispatch'), 0, `${tenant}: no dispatch`);
        assert.equal(callsOf(st, 'outbound_batch_submit'), 0, `${tenant}: nothing handed over`);
        assert.equal(c.state, 'TRIPPED', `${tenant}: tripped`);
        assert.deepEqual(states(tenant, p.batchId), ['PENDING'], `${tenant}: never sent, never handed over`);
        // Broken after the CRM accepted the batch: the trip halts it there, and the item is HALTED.
        const h = `${tenant}h`;
        const q = prepare(h, { offsetsMin: [1] });
        const l2 = track(lane(h));
        await l2.d.tick(); // 09:00: a healthy readout, the batch is accepted, nothing is due
        assert.equal(callsOf(l2.st, 'outbound_batch_submit'), 1);
        set(l2.st);
        nowMs = T0 + MIN; await l2.d.tick();
        assert.equal(callsOf(l2.st, 'outbound_dispatch'), 0, `${h}: no dispatch`);
        assert.equal(control.getOutboundControl(h).state, 'TRIPPED', `${h}: tripped`);
        assert.deepEqual(states(h, q.batchId), ['HALTED'], `${h}: the accepted batch is halted`);
        assert.ok(l2.st.haltCalls >= 1, `${h}: the CRM was halted`);
        out.push(`${tenant} → TRIPPED ("${c.reason.slice(0, 36)}"), 0 submits · accepted → HALTED`);
      }

      // Unreadable: lane_status throwing, or revenue_readiness answering deliverability: null (the CRM's own
      // deliverabilityGate(env).catch(() => null)). It holds every minute; the 16th readout, 15 min after the first, trips.
      const unreadable: Array<[string, (st: FakeCrmState) => void]> = [
        ['d08a', (st) => { st.deliverability = null; }],
        ['d08b', (st) => { st.throwOn.add('outbound_lane_status'); st.deliverability = 'throw'; }],
      ];
      for (const [tenant, set] of unreadable) {
        prepare(tenant, { offsetsMin: [0] });
        const { st, d } = track(lane(tenant));
        set(st);
        for (let k = 0; k <= 14; k += 1) {
          nowMs = T0 + k * MIN;
          await d.tick();
          assert.equal(control.getOutboundControl(tenant).state, 'ARMED', `${tenant}: readout ${k + 1} (${k} min) holds, no trip`);
          assert.equal(ds.readCrmSync(tenant).holdReason, 'LANE_UNREADABLE');
        }
        const sync = ds.readCrmSync(tenant);
        assert.equal(sync.readoutFailures, 15);
        assert.equal(sync.readoutFailingSince, iso(T0), 'the first unreadable readout is stamped, durably');
        assert.equal(callsOf(st, 'outbound_dispatch'), 0);
        assert.equal([...st.batches.values()].some((b) => b.halted), false, `${tenant}: nothing halted while it only holds`);
        assert.equal(st.haltCalls, 0);
        nowMs = T0 + 15 * MIN;
        await d.tick();
        assert.equal(control.getOutboundControl(tenant).state, 'TRIPPED', `${tenant}: 15 min and 16 readouts in a row → trip`);
        assert.match(control.getOutboundControl(tenant).reason, /unreadable for 15 min/);
        assert.equal(sentRows(tenant), 0);
        out.push(`${tenant}: 15 readouts in 14 min held (ARMED, 0 halts) → 15 min → TRIPPED`);
      }

      // Both conditions: 15 min with only 2 readouts still holds; the third trips.
      prepare('d08t', { offsetsMin: [0] });
      const lt = track(lane('d08t'));
      lt.st.throwOn.add('outbound_lane_status');
      nowMs = T0; await lt.d.tick();
      nowMs = T0 + 20 * MIN; await lt.d.tick();
      assert.equal(control.getOutboundControl('d08t').state, 'ARMED', '20 min but 2 readouts: still only held');
      nowMs = T0 + 21 * MIN; await lt.d.tick();
      assert.equal(control.getOutboundControl('d08t').state, 'TRIPPED', '21 min and 3 readouts: trips');
      out.push('d08t: 20 min × 2 readouts held · 3rd trips');

      // A good readout resets both the count and the start: 11 bad, 1 good, then 15 more bad minutes before a trip.
      prepare('d08r', { offsetsMin: [0] });
      const lr = track(lane('d08r'));
      const bad = (on: boolean) => { if (on) lr.st.throwOn.add('outbound_lane_status'); else lr.st.throwOn.delete('outbound_lane_status'); };
      lr.st.lane.enabled = false; // a good readout that still holds (LANE_OFF): nothing is sent while the counters are probed
      bad(true);
      for (let k = 0; k <= 10; k += 1) { nowMs = T0 + k * MIN; await lr.d.tick(); }
      assert.equal(ds.readCrmSync('d08r').readoutFailures, 11);
      bad(false); nowMs = T0 + 11 * MIN; await lr.d.tick();
      assert.equal(ds.readCrmSync('d08r').readoutFailures, 0, 'a good readout resets the count');
      assert.equal(ds.readCrmSync('d08r').readoutFailingSince, null, '... and the start');
      bad(true);
      for (let k = 12; k <= 26; k += 1) {
        nowMs = T0 + k * MIN;
        await lr.d.tick();
        assert.equal(control.getOutboundControl('d08r').state, 'ARMED', `${k} min: ${k - 12} min since the reset, still held`);
      }
      nowMs = T0 + 27 * MIN; await lr.d.tick();
      assert.equal(control.getOutboundControl('d08r').state, 'TRIPPED', '15 min after the reset: trips');
      assert.equal(callsOf(lr.st, 'outbound_dispatch'), 0);
      out.push('d08r: 11 bad · 1 good (count 0, start cleared) · 15 bad min held · then TRIPPED');
      return out.join(' · ');
    });

    await step('D09 a suppression pull older than 15 min, or a non-empty outbox → SUPPRESSION_SYNC_STALE (0 calls); a fresh pull lets it go', async () => {
      const p = prepare('d09', { offsetsMin: [16] });
      const { st, d } = track(lane('d09'));
      await d.tick(); // 09:00: pulls succeed, batch accepted, nothing due
      assert.ok(ds.readCrmSync('d09').suppOkAt);
      st.throwOn.add('suppression_list');
      nowMs = T0 + 16 * MIN + 1000;
      await d.tick();
      assert.equal(callsOf(st, 'outbound_dispatch'), 0);
      assert.equal(ds.readCrmSync('d09').holdReason, 'SUPPRESSION_SYNC_STALE');
      assert.equal(buildOutboundSnapshot('d09').dispatch.holdReason, 'SUPPRESSION_SYNC_STALE');
      st.throwOn.delete('suppression_list');
      await d.tick();
      assert.equal(callsOf(st, 'outbound_dispatch'), 1, 'a fresh pull releases it');
      assert.deepEqual(states('d09', p.batchId), ['SENT']);

      const q = prepare('d09o', { offsetsMin: [1] });
      const o2 = track(lane('d09o'));
      await o2.d.tick();
      suppression.recordSuppression({ tenantId: 'd09o', key: 'someone@else.example', reason: 'UNSUBSCRIBE', source: 'reply-router:gmail', evidenceRef: 'reply:x' });
      assert.equal(ds.outboxPendingCount('d09o'), 1);
      o2.st.throwOn.add('suppression_add');
      nowMs = T0 + 2 * MIN;
      await o2.d.tick();
      assert.equal(ds.outboxPendingCount('d09o'), 1, 'the outbox keeps it');
      assert.equal(callsOf(o2.st, 'outbound_dispatch'), 0);
      assert.equal(ds.readCrmSync('d09o').holdReason, 'SUPPRESSION_SYNC_STALE');
      o2.st.throwOn.delete('suppression_add');
      await o2.d.tick();
      assert.equal(ds.outboxPendingCount('d09o'), 0);
      assert.deepEqual(states('d09o', q.batchId), ['SENT']);
      assert.equal(o2.st.pushed.at(-1)?.email, 'someone@else.example');
      return `16 min stale → held, 0 calls → fresh → sent · outbox 1 → held → pushed → sent`;
    });

    await step('D10 a stale (16 min) or held (poison event) event cursor → EVENTS_STALE, 0 calls', async () => {
      prepare('d10', { offsetsMin: [16] });
      const { st, d } = track(lane('d10'));
      await d.tick();
      st.throwOn.add('outbound_events');
      nowMs = T0 + 16 * MIN + 1000;
      await d.tick();
      assert.equal(callsOf(st, 'outbound_dispatch'), 0);
      assert.equal(ds.readCrmSync('d10').holdReason, 'EVENTS_STALE');

      prepare('d10h', { offsetsMin: [0] });
      const h = track(lane('d10h'));
      feed(h.st, { event_id: 'complaint:1', kind: 'complaint', email: 'x@y.example' }, iso(T0));
      await h.d.tick();
      await h.d.tick();
      assert.equal(callsOf(h.st, 'outbound_dispatch'), 0);
      assert.equal(ds.readCrmSync('d10h').eventsHeldId, 'complaint:1');
      assert.equal(ds.readCrmSync('d10h').holdReason, 'EVENTS_STALE');
      assert.equal(ledgerRows('d10h', 'outbound.crm-ingest.rejected').length, 1, 'rejected once, not every tick');
      return `stale → EVENTS_STALE · held on complaint:1 → EVENTS_STALE · 0 calls`;
    });

    await step('D11 mailbox cap 2 with 2 SENT → CAP_REACHED; spacing (180 s) is re-checked at send time', async () => {
      const p = prepare('d11', { offsetsMin: [1, 2, 3], mailbox: { dailyCap: 2, minSpacingSec: 180 } });
      const { st, d } = track(lane('d11'));
      nowMs = T0 + 1 * MIN; await d.tick();
      assert.equal(callsOf(st, 'outbound_dispatch'), 1);
      nowMs = T0 + 2 * MIN; await d.tick();
      assert.equal(callsOf(st, 'outbound_dispatch'), 1, '60 s after the last send: SPACING holds item 2');
      nowMs = T0 + 4 * MIN; await d.tick();
      assert.equal(callsOf(st, 'outbound_dispatch'), 2, '180 s later item 2 goes');
      nowMs = T0 + 10 * MIN; await d.tick();
      assert.equal(callsOf(st, 'outbound_dispatch'), 2, 'cap 2 reached: item 3 is not called');
      assert.deepEqual(states('d11', p.batchId), ['SENT', 'SENT', 'PENDING']);
      assert.equal(ds.readCrmSync('d11').holdReason, 'CAP_REACHED');
      return `09:01 sent · 09:02 SPACING · 09:04 sent · 09:10 CAP_REACHED · calls ${callsOf(st, 'outbound_dispatch')}`;
    });

    await step('D12 after expiresAt → NOT_SENT_EXPIRED, 0 calls', async () => {
      const p = prepare('d12', { offsetsMin: [30, 31] });
      const { st, d } = track(lane('d12'));
      await d.tick();
      assert.deepEqual(states('d12', p.batchId), ['PENDING', 'PENDING']);
      nowMs = Date.parse(p.staged.expiresAt) + 1;
      await d.tick();
      assert.deepEqual(states('d12', p.batchId), ['NOT_SENT_EXPIRED', 'NOT_SENT_EXPIRED']);
      assert.equal(callsOf(st, 'outbound_dispatch'), 0);
      assert.equal(sentRows('d12'), 0);
      return `expired at ${p.staged.expiresAt} → [${states('d12', p.batchId).join(', ')}] · calls 0`;
    });

    await step('D13 VERIFICATION_REQUIRED → REFUSED and never retried; SPACING → DEFERRED and retried', async () => {
      const p = prepare('d13', { offsetsMin: [0, 0] });
      const { st, d } = track(lane('d13'));
      let spacingOnce = true;
      st.dispatchHook = ({ itemId }) => {
        if (itemId === p.itemIds[0]) return { status: 'refused', code: 'VERIFICATION_REQUIRED' };
        if (spacingOnce) { spacingOnce = false; return { status: 'deferred', code: 'SPACING' }; }
        return undefined;
      };
      await d.tick();
      assert.deepEqual(states('d13', p.batchId), ['REFUSED', 'DEFERRED']);
      for (let k = 1; k <= 3; k += 1) { nowMs = T0 + k * 2 * MIN; await d.tick(); }
      const per = (id: string) => st.calls.filter((c) => c.tool === 'outbound_dispatch' && c.args.item_id === id).length;
      assert.equal(per(p.itemIds[0]!), 1, 'REFUSED is never retried');
      assert.equal(per(p.itemIds[1]!), 2, 'DEFERRED is retried once, then sent');
      assert.deepEqual(states('d13', p.batchId), ['REFUSED', 'SENT']);
      assert.equal(ds.readDispatchRows('d13', p.batchId)[0]!.code, 'VERIFICATION_REQUIRED');
      const out = [`item 1 calls ${per(p.itemIds[0]!)} (REFUSED VERIFICATION_REQUIRED) · item 2 calls ${per(p.itemIds[1]!)} (DEFERRED → SENT)`];

      // IN_FLIGHT (another call holds the CRM claim): the row stays REQUESTED and the same key is asked again.
      const f = prepare('d13f', { offsetsMin: [0] });
      const fl = track(lane('d13f'));
      let busy = true;
      fl.st.dispatchHook = () => (busy ? (busy = false, { status: 'deferred', code: 'IN_FLIGHT' }) : undefined);
      await fl.d.tick();
      assert.deepEqual(states('d13f', f.batchId), ['REQUESTED'], 'IN_FLIGHT is not "deferred, not sent"');
      nowMs += MIN;
      await fl.d.tick();
      assert.deepEqual(states('d13f', f.batchId), ['SENT']);
      assert.equal(callsOf(fl.st, 'outbound_dispatch'), 2);
      out.push('IN_FLIGHT → REQUESTED → replay → SENT');

      // halted LANE_DISABLED (the lane went off between the readout and the call): final, never asked again, held.
      const h = prepare('d13h', { offsetsMin: [0, 0] });
      const hl = track(lane('d13h'));
      hl.st.dispatchHook = ({ itemId }) => (itemId === h.itemIds[0] ? { status: 'halted', code: 'LANE_DISABLED' } : undefined);
      await hl.d.tick();
      nowMs += 2 * MIN;
      hl.st.lane.enabled = false;
      await hl.d.tick();
      assert.deepEqual(states('d13h', h.batchId), ['HALTED', 'PENDING']);
      assert.equal(callsOf(hl.st, 'outbound_dispatch'), 1, 'a halted item is never asked again; the lane OFF holds the rest');
      assert.equal(ds.readCrmSync('d13h').holdReason, 'LANE_OFF');
      out.push('halted LANE_DISABLED → HALTED · then LANE_OFF holds');

      // A BOUNCE_RATE refusal: final for the item, and sending is not safe → TRIPPED (and the CRM halted).
      const b = prepare('d13b', { offsetsMin: [0, 0] });
      const bl = track(lane('d13b'));
      bl.st.dispatchHook = () => ({ status: 'refused', code: 'BOUNCE_RATE' });
      await bl.d.tick();
      assert.deepEqual(states('d13b', b.batchId), ['REFUSED', 'HALTED']);
      assert.equal(control.getOutboundControl('d13b').state, 'TRIPPED');
      assert.equal(callsOf(bl.st, 'outbound_dispatch'), 1);
      out.push('refused BOUNCE_RATE → REFUSED + TRIPPED + halted');

      // A submit the CRM answers HALTED closes the items HALTED; ITEM_NOT_DISPATCHABLE closes them REFUSED (0 dispatch).
      const sh = prepare('d13s', { offsetsMin: [0] });
      const shl = track(lane('d13s'));
      shl.st.submitHook = () => ({ status: 'HALTED', items: 1, batch_id: sh.batchId, manifest_hash: sh.manifestHash, idempotent: true });
      await shl.d.tick();
      assert.deepEqual(states('d13s', sh.batchId), ['HALTED']);
      const sr = prepare('d13r', { offsetsMin: [0], mutate: (item) => { item.subject = 'x'.repeat(999); } });
      const srl = track(lane('d13r'));
      await srl.d.tick();
      assert.deepEqual(states('d13r', sr.batchId), ['REFUSED']);
      assert.equal(callsOf(srl.st, 'outbound_batch_submit'), 0, 'Solomon refuses what the CRM would refuse, without asking');
      assert.equal(callsOf(shl.st, 'outbound_dispatch') + callsOf(srl.st, 'outbound_dispatch'), 0);
      out.push('submit HALTED → HALTED · a 999-char subject → REFUSED, 0 calls');
      return out.join(' · ');
    });

    await step('D14 a sender mismatch (the CRM lane sender, or the config mailbox address) → MAILBOX_MISMATCH, 0 calls', async () => {
      prepare('d14', { offsetsMin: [0] });
      const a = track(lane('d14'));
      a.st.lane.sender = 'someone-else@ronin.example';
      await a.d.tick();
      assert.equal(callsOf(a.st, 'outbound_dispatch'), 0);
      assert.equal(ds.readCrmSync('d14').holdReason, 'MAILBOX_MISMATCH');
      prepare('d14b', { offsetsMin: [0], mutate: (item) => { item.fromAddress = 'other@ronin.example'; } });
      const b = track(lane('d14b'));
      await b.d.tick();
      assert.equal(callsOf(b.st, 'outbound_dispatch'), 0);
      assert.equal(ds.readCrmSync('d14b').holdReason, 'MAILBOX_MISMATCH');
      return 'lane sender ≠ item → MAILBOX_MISMATCH · item fromAddress ≠ config mailbox → MAILBOX_MISMATCH';
    });

    await step('D17 a Gmail rate limit pauses the CRM sender: retry_after is waited out (no call, no readout), SENDER_PAUSED only holds (no trip, no halt), then all 4 go out', async () => {
      const p = prepare('d17', { offsetsMin: [0, 2, 4, 6] });
      const { st, d } = track(lane('d17'));
      st.gmail = () => { st.gmail = null; return { status: 429, rateLimited: true, error: 'Rate Limit Exceeded' }; };
      await d.tick();
      const row = ds.readDispatchRows('d17', p.batchId)[0]!;
      assert.equal(`${row.state}/${row.code}`, 'DEFERRED/SENDER_RATE_LIMITED');
      assert.equal(row.notBefore, iso(T0 + 15 * MIN), 'retry_after_sec 900 from the CRM');
      assert.equal(st.lane.sender_paused_until, iso(T0 + 15 * MIN), 'the CRM paused the sender');
      const readouts = callsOf(st, 'outbound_lane_status');
      for (let k = 1; k <= 14; k += 1) { nowMs = T0 + k * MIN; await d.tick(); }
      assert.equal(callsOf(st, 'outbound_dispatch'), 1, 'no call before retry_after has passed');
      assert.equal(callsOf(st, 'outbound_lane_status'), readouts, 'and no readout either');
      assert.equal(control.getOutboundControl('d17').state, 'ARMED');
      nowMs = T0 + 15 * MIN; await d.tick();
      nowMs = T0 + 16 * MIN; await d.tick();
      assert.deepEqual(states('d17', p.batchId), ['SENT', 'SENT', 'PENDING', 'PENDING']);
      // Another sender's rate limit pauses the account while items are due: dispatch HOLDS, it does not trip.
      st.lane.sender_paused_until = iso(T0 + 25 * MIN);
      (st.deliverability as Record<string, unknown>).sendPausedUntil = iso(T0 + 25 * MIN); // revenue_readiness says so too
      const before = callsOf(st, 'outbound_dispatch');
      for (let k = 17; k <= 24; k += 1) {
        nowMs = T0 + k * MIN;
        await d.tick();
        assert.equal(control.getOutboundControl('d17').state, 'ARMED', `${k}: a sender pause never trips`);
        assert.equal(ds.readCrmSync('d17').holdReason, 'SENDER_PAUSED');
      }
      assert.equal(buildOutboundSnapshot('d17').dispatch.holdReason, 'SENDER_PAUSED');
      assert.equal(callsOf(st, 'outbound_dispatch'), before, 'nothing is asked of the CRM while it is paused');
      nowMs = T0 + 25 * MIN; await d.tick();
      nowMs = T0 + 26 * MIN; await d.tick();
      assert.deepEqual(states('d17', p.batchId), ['SENT', 'SENT', 'SENT', 'SENT']);
      assert.equal(st.gmailSends, 4);
      assert.equal(control.getOutboundControl('d17').state, 'ARMED');
      assert.equal(st.haltCalls, 0, 'never halted');
      assert.equal([...st.batches.values()][0]!.halted, false);
      assert.equal(ledgerRows('d17', 'outbound.stop-condition').length, 0);
      return `429 → DEFERRED until ${iso(T0 + 15 * MIN).slice(11, 16)} (1 call, 0 readouts in 14 ticks) · pause → HOLD SENDER_PAUSED ×8, ARMED · 4/4 SENT, halt 0`;
    });

    await step('D18 replays count only unanswered calls: 6 DAILY_CAP, a timeout, then SENT (no UNKNOWN, no ALERT); 5 unanswered → UNKNOWN; retry_after honoured; read-error deferrals retried', async () => {
      const p = prepare('d18', { offsetsMin: [0] });
      const a = track(lane('d18'));
      let mode: 'cap' | 'timeout' | 'ok' = 'cap';
      a.st.dispatchHook = () => (mode === 'cap' ? { status: 'deferred', code: 'DAILY_CAP' } : mode === 'timeout' ? new Error('MCP transport timeout (fake)') : undefined);
      for (let k = 0; k < 6; k += 1) { nowMs = T0 + k * MIN; await a.d.tick(); }
      let row = ds.readDispatchRows('d18', p.batchId)[0]!;
      assert.equal(`${row.state}/${row.code}/a${row.attempts}/r${row.replays}`, 'DEFERRED/DAILY_CAP/a6/r0', 'every deferral was an answer');
      mode = 'timeout'; nowMs = T0 + 6 * MIN; await a.d.tick();
      row = ds.readDispatchRows('d18', p.batchId)[0]!;
      assert.equal(`${row.state}/a${row.attempts}/r${row.replays}`, 'REQUESTED/a7/r1');
      mode = 'ok'; nowMs = T0 + 7 * MIN; await a.d.tick();
      assert.deepEqual(states('d18', p.batchId), ['SENT'], 'the replay after one timeout goes out');
      assert.equal(ledgerRows('d18', 'outbound.dispatch.unknown').length, 0, 'no UNKNOWN, no ALERT');
      const out = ['6 DAILY_CAP + 1 timeout → SENT (0 ALERT)'];

      const u = prepare('d18u', { offsetsMin: [0] });
      const b = track(lane('d18u'));
      b.st.dispatchHook = () => new Error('MCP transport timeout (fake)');
      for (let k = 0; k < 6; k += 1) { nowMs = T0 + k * MIN; await b.d.tick(); }
      row = ds.readDispatchRows('d18u', u.batchId)[0]!;
      assert.equal(`${row.state}/${row.code}`, 'UNKNOWN/REPLAY_LIMIT', 'five unanswered in a row still end UNKNOWN');
      assert.equal(callsOf(b.st, 'outbound_dispatch'), 5);
      out.push('5 unanswered → UNKNOWN REPLAY_LIMIT');

      const r = prepare('d18r', { offsetsMin: [0] });
      const c = track(lane('d18r'));
      let first = true;
      c.st.dispatchHook = () => (first ? (first = false, { status: 'deferred', code: 'SENDER_RATE_LIMITED', retry_after_sec: 600 }) : undefined);
      await c.d.tick();
      assert.equal(ds.readDispatchRows('d18r', r.batchId)[0]!.notBefore, iso(T0 + 10 * MIN));
      for (let k = 1; k <= 9; k += 1) { nowMs = T0 + k * MIN; await c.d.tick(); }
      assert.equal(callsOf(c.st, 'outbound_dispatch'), 1, 'not asked again before retry_after');
      assert.equal(ledgerRows('d18r', 'outbound.dispatch.requested').length, 1, "no 'requested' row a minute");
      nowMs = T0 + 10 * MIN; await c.d.tick();
      assert.deepEqual(states('d18r', r.batchId), ['SENT']);
      assert.equal(callsOf(c.st, 'outbound_dispatch'), 2);
      out.push('retry_after 600 s → 0 calls in 9 ticks, then SENT');

      for (const [tenant, err, code] of [['d18e', 'dnc', 'DNC_UNREADABLE'], ['d18k', 'kill', 'LANE_DISABLED']] as const) {
        const e = prepare(tenant, { offsetsMin: [0] });
        const l = track(lane(tenant));
        l.st.readErrors.add(err);
        await l.d.tick();
        const er = ds.readDispatchRows(tenant, e.batchId)[0]!;
        assert.equal(`${er.state}/${er.code}`, `DEFERRED/${code}`, `${tenant}: a CRM read error is a deferral, never final`);
        assert.equal(er.notBefore, iso(T0 + MIN));
        nowMs = T0 + 30_000; await l.d.tick();
        assert.equal(callsOf(l.st, 'outbound_dispatch'), 1, `${tenant}: waits its 60 s`);
        l.st.readErrors.delete(err);
        nowMs = T0 + MIN; await l.d.tick();
        assert.deepEqual(states(tenant, e.batchId), ['SENT']);
        assert.equal(control.getOutboundControl(tenant).state, 'ARMED');
        out.push(`${code} → DEFERRED 60 s → SENT`);
      }
      return out.join(' · ');
    });

    await step('D19 the body link is judged against the CRM endpoint: mismatch → per-item UNSUB_LINK_MISMATCH, no hand-over, no trip; prefix missing / not https → held; Solomon at least as strict as the CRM; config needs a ?token= endpoint', async () => {
      const CRM_PREFIX = 'https://www.ronininc.org/api/unsubscribe?token=';
      const p = prepare('d19', { offsetsMin: [0, 1] });
      const a = track(lane('d19'));
      a.st.lane.unsubscribe_url_prefix = CRM_PREFIX; // the bodies carry the fixture's crm.ronin.example link
      await a.d.tick();
      assert.equal(callsOf(a.st, 'outbound_batch_submit'), 0, 'a batch the CRM would refuse is never handed over');
      assert.equal(callsOf(a.st, 'outbound_dispatch'), 0);
      assert.deepEqual(ds.readDispatchRows('d19', p.batchId).map((r) => `${r.state}/${r.code}`), ['REFUSED/UNSUB_LINK_MISMATCH', 'REFUSED/UNSUB_LINK_MISMATCH']);
      assert.equal(control.getOutboundControl('d19').state, 'ARMED', 'not a trip');
      const snapItems = buildOutboundSnapshot('d19').dispatch.items;
      assert.equal(snapItems[p.itemIds[0]!]!.code, 'UNSUB_LINK_MISMATCH', 'the owner sees which item and why');
      const out = ['other endpoint → 2× REFUSED UNSUB_LINK_MISMATCH, 0 submits, ARMED'];

      for (const [tenant, set] of [['d19m', (st: FakeCrmState) => { delete st.lane.unsubscribe_url_prefix; }], ['d19h', (st: FakeCrmState) => { st.lane.unsubscribe_url_prefix = 'http://crm.ronin.example/api/unsubscribe?token='; }]] as const) {
        const m = prepare(tenant, { offsetsMin: [0] });
        const l = track(lane(tenant));
        set(l.st);
        await l.d.tick();
        assert.equal(callsOf(l.st, 'outbound_batch_submit'), 0, `${tenant}: no endpoint known → nothing handed over`);
        assert.equal(ds.readCrmSync(tenant).holdReason, 'LANE_UNREADABLE');
        assert.deepEqual(states(tenant, m.batchId), ['PENDING'], `${tenant}: held, not refused`);
        assert.equal(control.getOutboundControl(tenant).state, 'ARMED');
      }
      assert.throws(() => ds.parseLaneStatus({ ...makeFakeCrm({ now: () => nowMs, sender: SENDER }).st.lane, unsubscribe_url_prefix: 'http://x.example/unsubscribe?token=' }), /LANE_STATUS_UNREADABLE: unsubscribe_url_prefix/);
      out.push('no prefix / http prefix → held LANE_UNREADABLE, 0 submits');

      const g = prepare('d19g', { offsetsMin: [1, 2] });
      const gl = track(lane('d19g'));
      await gl.d.tick();
      assert.equal(callsOf(gl.st, 'outbound_batch_submit'), 1, 'accepted while the endpoints matched');
      gl.st.lane.unsubscribe_url_prefix = CRM_PREFIX; // the CRM's endpoint changed after acceptance
      for (let k = 1; k <= 2; k += 1) { nowMs = T0 + k * MIN; await gl.d.tick(); }
      assert.deepEqual(ds.readDispatchRows('d19g', g.batchId).map((r) => `${r.state}/${r.code}`), ['REFUSED/UNSUB_LINK_MISMATCH', 'REFUSED/UNSUB_LINK_MISMATCH']);
      assert.equal(callsOf(gl.st, 'outbound_dispatch'), 0);
      assert.equal(control.getOutboundControl('d19g').state, 'ARMED');
      out.push('endpoint changed after acceptance → each item REFUSED, 0 calls');

      // At least as strict as the CRM's own checkSealed, on every body variant.
      const base = p.staged.items[0]!;
      const link = `${FAKE_UNSUBSCRIBE_URL_PREFIX}${encodeURIComponent(base.unsubscribeToken!)}`;
      assert.ok(base.body.includes(` ${link}`), 'the footer puts whitespace before the link');
      const variants: Array<[string, string, boolean]> = [
        ['footer', base.body, true],
        ['in <…>', base.body.replace(link, `<${link}>`), true],
        ['then a period', base.body.replace(link, `${link}.`), true],
        ['wrapped in another link', base.body.replace(link, `https://track.example/r?u=${link}`), false],
        ['glued to a word', base.body.replace(link, `${link}x`), false],
        ['token only', base.body.replace(link, base.unsubscribeToken!), false],
        ['another host', base.body.replace(FAKE_UNSUBSCRIBE_URL_PREFIX, 'https://typo-ronininc.org/api/unsubscribe?token='), false],
      ];
      for (const [name, body, expected] of variants) {
        const it = { ...base, body };
        const tss = ds.itemNotDispatchableReason(it, IDENTITY, FAKE_UNSUBSCRIBE_URL_PREFIX);
        const crm = fakeCheckSealed(batches.sealedBatch({ ...p.staged, items: [it] }), SENDER, Math.floor(nowMs / 1000), FAKE_UNSUBSCRIBE_URL_PREFIX);
        assert.equal(tss === null, expected, `${name}: Solomon ${tss ?? 'ok'}`);
        assert.equal(crm.ok, expected, `${name}: the CRM ${crm.ok ? 'ok' : (crm as { reason: string }).reason}`);
        if (tss === null) assert.ok(crm.ok, `${name}: never passes Solomon and fails the CRM`);
      }
      out.push(`${variants.length} body variants: Solomon and the CRM agree`);

      // The config base must be a token endpoint (?token=, an unsubscribe path): a typo host is caught at dispatch.
      const cfg = config.getOutboundConfig('d19').config!;
      for (const bad of ['https://typo-ronininc.org/unsub?t=', 'https://crm.ronin.example/api/unsubscribe/', 'https://crm.ronin.example/api/optout?token=']) {
        assert.throws(() => config.validateOutboundConfig({ ...cfg, unsubscribeBaseUrl: bad }), /CONFIG_INVALID/, bad);
      }
      assert.equal(config.validateOutboundConfig({ ...cfg, unsubscribeBaseUrl: CRM_PREFIX }).unsubscribeBaseUrl, CRM_PREFIX);
      out.push('config: 3 bad bases refused, the CRM form accepted');
      return out.join(' · ');
    });

    await step('D20 a BOOKING_REPLY whose threadRef is not an ingested CRM reply is never handed over (the CRM refuses the whole batch for it); under real CRM replies it goes, ALREADY_ANSWERED refuses only its item', async () => {
      /** A booking reply is a pending reply draft until a batch carries it (the approval moves it out of the pool). */
      const asBookingReply = (tenant: string, item: Record<string, any>, threadRef: string): void => {
        item.kind = 'BOOKING_REPLY';
        item.threadRef = threadRef;
        store.outboundTransaction('test.draft', () => {
          getDb().prepare("INSERT INTO ob_drafts (tenant_id, draft_id, item_json, status, source_reply_id, created_at) VALUES (?, ?, ?, 'PENDING', ?, ?)")
            .run(tenant, item.itemId, JSON.stringify(item), `reply:${threadRef}`, iso(T0 - MIN));
        });
      };
      const p = prepare('d20', { offsetsMin: [0, 1], mutate: (item, k) => { if (k === 0) asBookingReply('d20', item, 'r-not-a-crm-reply'); } });
      const a = track(lane('d20'));
      await a.d.tick();
      assert.equal(callsOf(a.st, 'outbound_batch_submit'), 0, 'never handed to the CRM');
      assert.deepEqual(ds.readDispatchRows('d20', p.batchId).map((r) => `${r.state}/${r.code}`), ['REFUSED/THREAD_NOT_FROM_CRM', 'REFUSED/ITEM_NOT_DISPATCHABLE']);
      assert.equal(control.getOutboundControl('d20').state, 'ARMED');
      // The CRM itself (ported submitBatch) refuses that batch whole and stores nothing.
      const sealed = batches.sealedBatch(p.staged);
      const crmSide = makeFakeCrm({ now: () => nowMs, sender: SENDER });
      const answer = (await crmSide.caller.callTool('outbound_batch_submit', { batch_id: p.batchId, manifest_hash: sha256Canonical(sealed), sealed, approval: { approval_id: 'ap-1', approved_by: 'owner', approved_at: iso(T0) } })).result.structuredContent;
      assert.equal(`${answer.status}/${answer.code}/${answer.item_id}`, `REFUSED/ITEM_NOT_DISPATCHABLE/${p.itemIds[0]}`);
      assert.match(answer.reason, /threadRef is not a CRM reply/);
      assert.equal(crmSide.st.batches.size, 0);
      const out = ['made-up threadRef → 0 submits (the CRM would refuse all), item REFUSED THREAD_NOT_FROM_CRM'];

      const tos = ['owner@d20ok1.example', 'owner@d20ok2.example'];
      const q = prepare('d20ok', { offsetsMin: [0, 1, 2], mutate: (item, k) => { if (k < 2) asBookingReply('d20ok', item, `r-2${k}`); } });
      const b = track(lane('d20ok'));
      // The CRM reported both replies (its feed): Solomon ingests them before it hands the batch over.
      for (const [k, to] of tos.entries()) {
        feed(b.st, { event_id: `reply:r-2${k}`, kind: 'reply', email: to, detail: { reply_id: `r-2${k}`, from: `Lee <${to}>`, subject: 'Re: A question', snippet: "Sounds good, let's talk next week.", thread_id: `th-r2${k}` } }, iso(T0 - MIN));
      }
      b.st.crmReplies.get('r-21')!.bookingSent = true; // the CRM already sent a booking link for the second reply
      for (let k = 0; k <= 2; k += 1) { nowMs = T0 + k * MIN; await b.d.tick(); }
      assert.equal(callsOf(b.st, 'outbound_batch_submit'), 1);
      assert.deepEqual(ds.readDispatchRows('d20ok', q.batchId).map((r) => `${r.state}/${r.code ?? ''}`), ['SENT/', 'REFUSED/ALREADY_ANSWERED', 'SENT/']);
      assert.equal(control.getOutboundControl('d20ok').state, 'ARMED');
      out.push('real CRM replies → accepted · [SENT, REFUSED ALREADY_ANSWERED, SENT]');
      return out.join(' · ');
    });

    await step('D21 the CRM rules as built through the loop: DNC → REFUSED, Gmail 5xx → UNKNOWN (ALERT), read error → DEFERRED then SENT, Gmail 4xx → FAILED, ALREADY_CONTACTED → REFUSED; no trip', async () => {
      const p = prepare('d21', { offsetsMin: [0, 1, 2, 3, 4] });
      const { st, d } = track(lane('d21'));
      const to = p.staged.items.map((i) => i.to);
      st.dnc.add(to[0]!);
      st.contacted.add(to[4]!);
      st.gmail = ({ itemId }) => (itemId === p.itemIds[1] ? { status: 503, error: 'backend error' } : itemId === p.itemIds[3] ? { status: 400, error: 'Invalid To header' } : { status: 200, id: 'ok' });
      let once = true;
      st.dispatchHook = ({ itemId, st: s2 }) => {
        if (itemId === p.itemIds[2] && once) { once = false; s2.readErrors.add('suppression'); } else s2.readErrors.delete('suppression');
        return undefined;
      };
      for (let k = 0; k <= 4; k += 1) { nowMs = T0 + k * MIN; await d.tick(); }
      assert.deepEqual(ds.readDispatchRows('d21', p.batchId).map((r) => `${r.state}/${r.code ?? ''}`),
        ['REFUSED/DNC', 'UNKNOWN/SEND_OUTCOME_UNKNOWN', 'SENT/', 'FAILED/GMAIL_REJECTED', 'REFUSED/ALREADY_CONTACTED']);
      assert.equal(ledgerRows('d21', 'outbound.dispatch.unknown').filter((r) => r.status === 'ALERT').length, 1, 'the 5xx is an ALERT for the owner');
      assert.equal(control.getOutboundControl('d21').state, 'ARMED');
      return 'DNC · 5xx UNKNOWN (ALERT) · SUPPRESSION_UNREADABLE → SENT · 4xx FAILED · ALREADY_CONTACTED · ARMED';
    });

    await step('D22 (P7) one null deliverability mid-batch: held one tick, ARMED, nothing halted, the count reset, the rest sent', async () => {
      const p = prepare('d22', { offsetsMin: [1, 3, 5] });
      const { st, d } = track(lane('d22'));
      nowMs = T0 + MIN; await d.tick();
      assert.deepEqual(states('d22', p.batchId), ['SENT', 'PENDING', 'PENDING']);
      st.deliverability = null;
      nowMs = T0 + 3 * MIN; await d.tick();
      assert.equal(control.getOutboundControl('d22').state, 'ARMED', 'one null readout never trips');
      assert.equal(ds.readCrmSync('d22').holdReason, 'LANE_UNREADABLE');
      assert.equal(ds.readCrmSync('d22').readoutFailures, 1);
      assert.equal([...st.batches.values()][0]!.halted, false);
      assert.equal(st.haltCalls, 0);
      st.deliverability = { verifierConfigured: true, heldUnverified: 0, bounceRate: 0, breakerTripped: false, sendPausedUntil: null };
      for (let k = 4; k <= 10; k += 1) { nowMs = T0 + k * MIN; await d.tick(); }
      assert.deepEqual(states('d22', p.batchId), ['SENT', 'SENT', 'SENT']);
      assert.equal(ds.readCrmSync('d22').readoutFailures, 0);
      assert.equal(control.getOutboundControl('d22').state, 'ARMED');
      assert.equal(ledgerRows('d22', 'outbound.stop-condition').length, 0);
      // The pure rule agrees: a null deliverability is a read error (held), never DELIVERABILITY_UNREADABLE (a trip).
      const laneOk = ds.parseLaneStatus(st.lane);
      assert.deepEqual(ds.dispatchHoldReason(laneOk, null, { unreadableStreak: 1, unreadableSinceMs: T0, nowMs: T0 })?.code, 'LANE_UNREADABLE');
      assert.equal(ds.dispatchHoldReason(laneOk, null, { unreadableStreak: 1, unreadableSinceMs: T0, nowMs: T0 })?.trip, false);
      assert.equal(ds.dispatchHoldReason(laneOk, null, { unreadableStreak: 3, unreadableSinceMs: T0, nowMs: T0 + 15 * MIN })?.trip, true);
      return 'SENT · null readout → HELD 1 tick (ARMED, 0 halts) · good → 3/3 SENT, count 0';
    });

    await step('D23 a CRM submit refusal naming one item: that item carries the CRM code and reason, the rest the batch code; a local batch-level reason applies to every item', async () => {
      const p = prepare('d23', { offsetsMin: [0, 1, 2] });
      const { st, d } = track(lane('d23'));
      // The CRM already holds item 2's token (an earlier campaign row): its submitBatch refuses the batch, naming it.
      st.usedTokens.add(p.staged.items[1]!.unsubscribeToken!);
      await d.tick();
      assert.equal(callsOf(st, 'outbound_batch_submit'), 1);
      assert.equal(st.batches.size, 0, 'the CRM stored nothing');
      const rows = ds.readDispatchRows('d23', p.batchId);
      assert.deepEqual(rows.map((r) => `${r.state}/${r.code}`), ['REFUSED/ITEM_NOT_DISPATCHABLE', 'REFUSED/ITEM_NOT_DISPATCHABLE', 'REFUSED/ITEM_NOT_DISPATCHABLE']);
      assert.deepEqual(rows.map((r) => r.detail), [null, 'unsubscribeToken is already in use', null], 'only the named item carries the CRM reason');
      const snapItems = buildOutboundSnapshot('d23').dispatch.items;
      assert.deepEqual(snapItems[p.itemIds[1]!], { state: 'REFUSED', code: 'ITEM_NOT_DISPATCHABLE', detail: 'unsubscribeToken is already in use' });
      assert.equal(snapItems[p.itemIds[0]!]!.detail, null);
      assert.equal(control.getOutboundControl('d23').state, 'ARMED');
      // A local batch-level reason (two items with one token) is every item's: no item is singled out.
      const q = prepare('d23b', { offsetsMin: [0, 1], mutate: (item) => { item.unsubscribeToken = 'b'.repeat(48); } });
      const b = track(lane('d23b'));
      await b.d.tick();
      assert.equal(callsOf(b.st, 'outbound_batch_submit'), 0);
      assert.deepEqual(ds.readDispatchRows('d23b', q.batchId).map((r) => `${r.state}/${r.code}/${r.detail}`), ['REFUSED/ITEM_NOT_DISPATCHABLE/null', 'REFUSED/ITEM_NOT_DISPATCHABLE/null']);
      return 'CRM names item 2 → its tile: ITEM_NOT_DISPATCHABLE + "unsubscribeToken is already in use", others the batch code · TOKEN_REPEATED → every item';
    });

    await step('D15 R04/OR11 hold: runtime/outbound/* reaches no CRM module, transport, gate or socket; outbound-dispatch.ts is outside it and started only from the listen callback', () => {
      const STATIC = /(?:^|\n)[ \t]*(import|export)[ \t]+(type[ \t]+)?(?:[^'";]*?[ \t\n]from[ \t]+)?['"]([^'"\n]+)['"]/g;
      const closure = (starts: string[], stopAt: RegExp | null) => {
        const parent = new Map<string, string | null>(starts.map((f) => [f, null]));
        const queue = [...starts];
        const external = new Map<string, string>();
        while (queue.length) {
          const file = queue.shift()!;
          if (stopAt && stopAt.test(file)) continue;
          for (const m of readFileSync(file, 'utf8').matchAll(STATIC)) {
            if (m[2]) continue;
            const spec = m[3]!;
            if (!spec.startsWith('.')) { if (!external.has(spec)) external.set(spec, file); continue; }
            const base = resolve(dirname(file), spec);
            const target = [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), `${base}.ts`, join(base, 'index.ts')].find((c) => existsSync(c));
            if (target && !parent.has(target)) { parent.set(target, file); queue.push(target); }
          }
        }
        return { files: [...parent.keys()], external: [...external.keys()] };
      };
      const outboundDir = join(root, 'server', 'src', 'runtime', 'outbound');
      const local = readdirSync(outboundDir).filter((f) => f.endsWith('.ts')).map((f) => join(outboundDir, f));
      for (const f of ['dispatch-store.ts', 'crm-events.ts']) assert.ok(local.some((p) => p.endsWith(f)), `${f} is under runtime/outbound/ and scanned`);
      const inner = closure(local, null);
      const bad = inner.files.filter((f) => /gmail-send-transport|comms-send-gate|ronin-crm-mcp|outbound-dispatch\.ts$|outbound-crm-verify\.ts$/.test(f));
      const sockets = inner.external.filter((s) => /^(?:node:)?(?:http|https|http2|net|tls|dns|dgram)$/.test(s));
      assert.deepEqual([...bad, ...sockets], []);
      const dispatchPath = join(root, 'server', 'src', 'runtime', 'outbound-dispatch.ts');
      assert.equal(dirname(dispatchPath), join(root, 'server', 'src', 'runtime'), 'outbound-dispatch.ts is not under runtime/outbound/');
      // Its own closure (the CRM client treated as the one door): no transport, no send gate, no socket of its own.
      const own = closure([dispatchPath], /ronin-crm-mcp\.ts$/);
      assert.deepEqual(own.files.filter((f) => /gmail-send-transport|comms-send-gate/.test(f)), []);
      assert.deepEqual(own.external.filter((s) => /^(?:node:)?(?:http|https|http2|net|tls|dns|dgram)$/.test(s)), []);
      const full = closure([dispatchPath], null);
      assert.deepEqual(full.files.filter((f) => /gmail-send-transport|comms-send-gate/.test(f)), [], 'not even through the CRM client');
      const src = readFileSync(dispatchPath, 'utf8');
      assert.ok(!/\bfetch\s*\(/.test(src), 'no fetch( in the dispatch module');
      const index = readFileSync(join(root, 'server', 'src', 'index.ts'), 'utf8');
      const refs = index.split('\n').filter((l) => !/^\s*\/\//.test(l) && /outbound-dispatch\.js|startOutboundDispatch/.test(l));
      assert.equal(refs.length, 1, refs.join('\n'));
      assert.match(refs[0]!, /void import\('\.\/runtime\/outbound-dispatch\.js'\)\.then\(\(m\) => m\.startOutboundDispatch\(\)\)\.catch\(/);
      assert.ok(index.indexOf("import('./runtime/outbound-dispatch.js')") > index.indexOf('app.listen('), 'started in the listen callback');
      assert.ok(index.indexOf("import('./runtime/outbound-dispatch.js')") > index.indexOf("import('./runtime/outbound-daily-tick.js')"), 'after the daily tick');
      return `runtime/outbound closure ${inner.files.length} modules clean · dispatch closure ${full.files.length} modules, no transport or gate · one lazy start after the tick`;
    });

    await step('D16 fetch 0, sockets 0, Gmail-transport 0, comms-gate 0; no set_daemon (two-key arming); the bridge never offers outbound_dispatch / outbound_batch_submit / verify_emails', async () => {
      const lanes = allFakes.flatMap((s) => s.calls.map((c) => c.tool));
      assert.ok(lanes.includes('outbound_dispatch'), 'the suite did exercise the lane');
      assert.deepEqual(lanes.filter((t) => t === 'set_daemon' || /^send_/.test(t) || t === 'start_revenue_workflow' || t === 'outreach_control'), []);
      const src = readFileSync(join(root, 'server', 'src', 'runtime', 'outbound-dispatch.ts'), 'utf8') + readFileSync(join(root, 'server', 'src', 'runtime', 'outbound-crm-verify.ts'), 'utf8');
      assert.ok(!/setDaemon|set_daemon|operator_go_ahead/.test(src), 'the lane has no path that arms anything on the CRM');
      bridge.__setCrmToolCatalogForTests(['outbound_dispatch', 'outbound_batch_submit', 'verify_emails', 'outbound_halt', 'list_campaigns'].map((name) => ({ name, description: name, inputSchema: { type: 'object' } })) as never);
      const offered = bridge.cachedCrmToolCatalog().map((t) => t.name).sort();
      bridge.__setCrmToolCatalogForTests(null);
      assert.deepEqual(offered, ['list_campaigns', 'outbound_halt']);
      assert.equal(networkCalls, 0);
      assert.deepEqual(externalSockets, []);
      assert.deepEqual(sendLogs, []);
      const totalSends = allFakes.reduce((a, s) => a + s.gmailSends, 0);
      return `fetch ${networkCalls} · sockets ${externalSockets.length} · gmail-transport/comms-gate log lines ${sendLogs.length} · fake CRM "sends" ${totalSends} (counters only) · bridge offers [${offered.join(', ')}]`;
    });
  } finally {
    disp.__resetOutboundDispatchForTests();
    obEvents.__resetOutboundEventsForTests();
  }

  harness.finish();
}

main().then(() => process.exit(0), (error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
