#!/usr/bin/env tsx
/**
 * OUTBOUND VOICE (remake belt "autonomous except the send", slice 2, slice2-plan.md §3.5 / §4)
 *
 *   VO01  every §4 phrase parses to its outreach kind; negations, how-to questions and campaign phrases do not;
 *         the CRM grammar's existing phrases (revenue workflow, wholesale batch, campaigns) are unchanged
 *   VO02  every §4 phrase routes to crm ('precise')
 *   VO03  "show me today's outreach" answers with the counts and the batch, and the CRM sees 0 calls
 *   VO04  send-all reads back count, mailbox, first slot, hash prefix and "sends nothing", binds batchId:hash,
 *         and executes nothing
 *   VO05  the live turn: propose → a drop → "go ahead" approves NOTHING (the binding is the batch read back);
 *         propose again → "go ahead" approves exactly that batch (APPROVED = items, SENT 0, ledger by owner)
 *   VO06  bare "send all" needs the board open; with it, the readback
 *   VO07  "drop number 3" (board open) runs on command: count − 1, the new hash spoken
 *   VO08  "why is Bravo held out" gives the screen reason in plain words
 *   VO09  "stop outreach" → STOPPED, idempotent, "queue is kept"
 *   VO10  re-arm from TRIPPED speaks the reason; the go-ahead with that binding arms; a changed reason is refused
 *   VO11  "stop the revenue workflow" stops local outbound BEFORE the CRM's stop_revenue_workflow
 *   VO12  an unverified voice gets the owner-required line and approves nothing
 *
 * Hermetic: SQLite under a temp dir, a pinned outbound clock, a fake CRM whose every call is counted (outreach
 * commands: 0; the one CRM write in the suite is VO11's fake stop_revenue_workflow, the behaviour under test),
 * fetch replaced by a spy that counts every attempt (0), and a socket spy for anything not loopback (0). Nothing is
 * transmitted: SENT stays 0.
 * Run: node --experimental-sqlite ./server/node_modules/tsx/dist/cli.mjs tests/outbound-voice/run.ts
 */
import assert from 'node:assert/strict';
import net from 'node:net';
import { join } from 'node:path';
import { bootstrapMetaGovernanceStorage, createResultsHarness, initMetaGovernanceTestRuntime } from '../meta-governance/setup.js';

const runtimeRoot = initMetaGovernanceTestRuntime('solomon-outbound-voice-');
process.env.NODE_ENV = 'test';
process.env.SOLOMON_MISSION_ACTION_LEDGER_STORE = join(runtimeRoot, 'mission-action-ledger.json');
delete process.env.RONIN_CRM_MCP_TOKEN;

let networkCalls = 0;
globalThis.fetch = (async () => { networkCalls += 1; throw new Error('NETWORK_FORBIDDEN_IN_THIS_SUITE'); }) as typeof fetch;
// Any socket that is not loopback is recorded (the turn pipeline may knock on a local model at 127.0.0.1; that never leaves the box).
const externalSockets: string[] = [];
const realConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function patchedConnect(this: net.Socket, ...args: unknown[]) {
  let first = args[0] as unknown;
  if (Array.isArray(first)) first = first[0];
  const host = first && typeof first === 'object' ? String((first as { host?: string; path?: string }).host ?? ((first as { path?: string }).path ? 'unix' : 'localhost')) : typeof args[1] === 'string' ? args[1] : 'localhost';
  if (!['127.0.0.1', 'localhost', '::1', 'unix'].includes(host)) externalSockets.push(host);
  return (realConnect as (...a: unknown[]) => net.Socket).apply(this, args);
} as typeof net.Socket.prototype.connect;

const T0 = Date.parse('2026-10-06T14:00:00.000Z'); // Tue 6 Oct 2026, 07:00 in the fixture zone (Phoenix)
const TODAY = '2026-10-06';
const BUSINESS_TZ = 'America/Phoenix'; // configuration in the fixture; server code never names a place
const IDENTITY = { fromName: 'Robbie at Ronin', postalAddress: '100 N Central Ave, Phoenix, AZ 85004', unsubscribeLine: 'Reply "unsubscribe" and I will not email you again.' };
const MAILBOXES = [
  { mailboxId: 'm1', address: 'robbie@ronin.example', dailyCap: 25, minSpacingSec: 180, window: { startMinute: 9 * 60, endMinute: 17 * 60 } },
  { mailboxId: 'm2', address: 'ops@ronin.example', dailyCap: 25, minSpacingSec: 180, window: { startMinute: 9 * 60, endMinute: 17 * 60 } },
];
const CONFIG = {
  senderIdentity: IDENTITY, yourBusiness: 'Ronin, local marketing for home-service businesses', mailboxes: MAILBOXES,
  segments: [{ segmentId: 'seg-hvac', campaignId: 'camp-1', target: 'HVAC contractors', area: 'Phoenix AZ' }], bookingLink: null, timezone: BUSINESS_TZ,
};

const PHRASES: Array<[string, string]> = [
  ["show me today's outreach", 'outreach-show'], ['show me the outreach batch', 'outreach-show'], ["what's in the outreach batch", 'outreach-show'], ["open today's outreach", 'outreach-show'],
  ['send the outreach batch', 'outreach-send-all'], ['approve the outreach batch', 'outreach-send-all'], ["approve today's outreach", 'outreach-send-all'], ['send all outreach', 'outreach-send-all'],
  ['send all', 'outreach-send-all'], ['send them all', 'outreach-send-all'],
  ['drop number 3', 'outreach-drop'], ['drop #3', 'outreach-drop'], ['drop number 3 from the outreach batch', 'outreach-drop'], ['drop Acme from the outreach batch', 'outreach-drop'], ['take Acme out of the outreach batch', 'outreach-drop'],
  ['why is Bravo held out', 'outreach-why-held'], ['why is Bravo held back', 'outreach-why-held'], ['why is Bravo held out of the outreach batch', 'outreach-why-held'],
  ['stop outreach', 'outreach-stop'], ['stop outbound', 'outreach-stop'], ['stop all sending', 'outreach-stop'], ['pause outreach', 'outreach-stop'], ['stop sending outreach', 'outreach-stop'],
  ['re-arm outreach', 'outreach-rearm'], ['rearm outbound', 'outreach-rearm'], ['arm outreach', 'outreach-rearm'],
  // slice 2 rework (L1): the client's open / keep-open lists now run the same grammar, so these all count too
  ['drop number three', 'outreach-drop'], ['remove number 2', 'outreach-drop'], ['okay send them all', 'outreach-send-all'], ['send all of them', 'outreach-send-all'],
  ['yes send all', 'outreach-send-all'], ['kill outbound', 'outreach-stop'], ['halt outreach', 'outreach-stop'], ['show me the outbound batch', 'outreach-show'],
  ['display the outreach batch', 'outreach-show'], ['open outbound emails', 'outreach-show'], ['take number 2 out of the outreach batch', 'outreach-drop'],
];

// M1: a stop is found BEFORE any negation guard — these all stop outbound.
const STOPS_WITH_NEGATION_OR_FILLER = [
  "stop outreach, don't send anything today", 'never mind, stop outbound', "don't send anything, stop outreach now", 'never mind stop outbound',
  'stop all outreach right now', 'please stop outbound', 'pause the outreach', 'can you stop outreach', 'okay, kill outbound now',
];
// M3 / L2: unrelated commands the grammar used to steal — none is an outreach command.
const NOT_OUTREACH = [
  'send outreach to the new leads from yesterday', 'approve the outbound purchase order', 'send the outbound invoices to Acme',
  'show me the outbound calls report', 'show me outbound shipments for today', 'display outbound traffic on the firewall',
  'why are my stripe payouts held back', 'why is my paycheck being held back', 'kill outbound connections on port 22', 'stop outbound calls to that number',
  "don't stop outreach", 'never stop outbound', 'how do I stop outreach', 'drop the cheese from the recipe', 'arm the system', 'why is the order held',
  'send the outreach batch to Acme', 'stop', 'send outreach emails to everyone in my contacts',
];

async function main(): Promise<void> {
  const harness = createResultsHarness('SOLOMON OUTBOUND VOICE');
  harness.start();
  await bootstrapMetaGovernanceStorage();
  const [{ initCommandRuntimeStorage }, { initDigitalTwinStorage }, { initWorkspaceStreamStorage }] = await Promise.all([
    import('../../server/src/storage/evidence-runtime.js'),
    import('../../server/src/digital_twin/digital-twin-runtime.js'),
    import('../../server/src/live_workspace/workspace-stream.js'),
  ]);
  initCommandRuntimeStorage(); initDigitalTwinStorage(); initWorkspaceStreamStorage();

  const { createTenant } = await import('../../server/src/storage/tenants.js');
  const { getDb } = await import('../../server/src/storage/db.js');
  const store = await import('../../server/src/runtime/outbound/store.js');
  const control = await import('../../server/src/runtime/outbound/control.js');
  const batches = await import('../../server/src/runtime/outbound/outreach-batch.js');
  const presence = await import('../../server/src/runtime/outbound/board-presence.js');
  const snapshot = await import('../../server/src/runtime/outbound/snapshot.js');
  const config = await import('../../server/src/runtime/outbound/config.js');
  const { parseCrmEngineCommand, ENGINE_WRITE_KINDS } = await import('../../server/src/runtime/crm-engines.js');
  const { inferWorkflowRouteDetailed } = await import('../../server/src/runtime/governed-voice-workflow.js');
  const { planRoute, __setGeneralProposalExecutorForTest } = await import('../../server/src/runtime/route-dispatch.js');
  const { RoninCrm, __setRoninCrmForTests } = await import('../../server/src/runtime/ronin-crm-mcp.js');
  const { runGovernedConversationTurn, __resetGovernedConversationState } = await import('../../server/src/runtime/governed-conversation-service.js');
  const { __resetPendingIntents } = await import('../../server/src/runtime/pending-intent.js');
  const { runWithTurnPrincipal, nonePrincipal } = await import('../../server/src/runtime/control-surface/contracts.js');
  const { OWNER_REQUIRED_ROUTE_LINE } = await import('../../server/src/runtime/control-surface/integration/unverified-policy.js');
  for (const id of ['vo00', 'vo03', 'vo06', 'vo07', 'vo08', 'vo09', 'vo10', 'vo11', 'vo13', 'vo15', 'vo16']) { try { createTenant(id, `Outbound voice ${id}`); } catch { /* exists */ } }

  config.__setDeviceTimezoneForTests(() => null);
  store.__setOutboundClock(() => new Date(T0));

  // The CRM: every call counted. Outreach commands must make none.
  const crmCalls: Array<{ tool: string; outboundAtCall: string | null }> = [];
  let watchTenant: string | null = null;
  const fakeCrmInstance = new RoninCrm({
    async callTool(tool: string) {
      crmCalls.push({ tool, outboundAtCall: watchTenant ? control.getOutboundControl(watchTenant).state : null });
      if (tool === 'stop_revenue_workflow') return { ok: true, result: { structuredContent: { ok: true, state: 'stopped' } } };
      return { ok: false, error: `unknown tool ${tool}` };
    },
  } as never);
  __setRoninCrmForTests(fakeCrmInstance);

  const step = async (name: string, fn: () => Promise<string> | string): Promise<void> => {
    try { harness.check(name, true, await fn()); } catch (error) { harness.check(name, false, error instanceof Error ? error.message : String(error)); }
  };
  const count = (sql: string, ...args: string[]): number => Number((getDb().prepare(sql).get(...args) as { n: number }).n);
  const events = (tenant: string, kind: string): number => count('SELECT COUNT(*) AS n FROM ob_events WHERE tenant_id = ? AND kind = ?', tenant, kind);
  const ledgerRows = (tenant: string, kind: string): Array<{ userId: string; payload: Record<string, unknown> }> =>
    (getDb().prepare('SELECT userId, requestPayload FROM ledger WHERE tenantId = ? ORDER BY rowid ASC').all(tenant) as Array<{ userId: string; requestPayload: string }>)
      .map((r) => ({ userId: r.userId, payload: JSON.parse(r.requestPayload) as Record<string, unknown> })).filter((r) => r.payload.kind === kind);
  const plan = (tenant: string, transcript: string, confirmedBinding?: string) =>
    planRoute('crm', { tenantId: tenant, userId: 'owner', conversationId: `c-${tenant}-${Math.random()}`, transcript, ...(confirmedBinding !== undefined ? { confirmedBinding } : {}) } as never) as Promise<any>;
  const item = (tenant: string, n: number) => ({
    itemId: `obt_${tenant}_${n}`, kind: 'FIRST_TOUCH' as const, segmentId: 'seg-hvac', campaignId: 'camp-1', contactKey: `domain:lead${n}hvac.example`,
    to: `owner@lead${n}hvac.example`, mailboxId: n % 2 ? 'm1' : 'm2', plannedAt: new Date(Date.parse('2026-10-06T16:00:00.000Z') + n * 180_000).toISOString(),
    subject: `A question for Lead ${n} Heating`, body: `Hi Lead ${n} team,\n\nWould a short call next week be useful?`, inReplyToTouchId: null,
    evidence: [`businessName from OpenStreetMap https://www.openstreetmap.org/node/${n}`], receipt: { leadEngineRunId: 'run-1', verifierChecks: 1, verifierCostMicros: 2500, modelCalls: 0, expected: null },
  });
  /** Config + ARMED + a staged batch of n first touches (Bravo held out: a pattern guess). */
  const ready = (tenant: string, n = 3) => {
    config.setOutboundConfig(tenant, 'owner', CONFIG);
    control.armOutbound(tenant, 'owner', '');
    return batches.stageOutreachBatch(batches.freezeOutreachBatch({
      tenantId: tenant, preparedFor: TODAY, timezone: BUSINESS_TZ, items: Array.from({ length: n }, (_, i) => item(tenant, i + 1)),
      screenedOut: [{ contactKey: 'domain:bravoplumbing.example', address: 'info@bravoplumbing.example', reason: 'PATTERN_UNVERIFIED' }],
      senderIdentity: IDENTITY, totals: { leadEngineRunId: 'run-1', verifierChecks: n, verifierCostMicros: 2500 * n, modelCalls: 0, expected: null, leadEngineRuns: 1 },
    }));
  };

  // A live batch naming Bravo, so the bare "why is Bravo held back" is about the batch (the router's name check).
  ready('vo00');

  await step('VO01 every §4 phrase parses to its kind; negations / how-to / campaign phrases do not; the CRM grammar is unchanged', () => {
    const wrong = PHRASES.filter(([p, kind]) => parseCrmEngineCommand(p)?.kind !== kind).map(([p]) => `${p} → ${JSON.stringify(parseCrmEngineCommand(p))}`);
    assert.deepEqual(wrong, []);
    for (const p of ["don't send the outreach batch", 'how do I stop outreach', 'never approve the outreach batch', 'why is my son held back a grade', 'stop sending me reminders']) {
      assert.ok(!String(parseCrmEngineCommand(p)?.kind ?? '').startsWith('outreach-'), `${p} is not an outreach command`);
    }
    assert.deepEqual(parseCrmEngineCommand('stop the outreach campaign'), { kind: 'outreach', action: 'pause', campaign: 'outreach' });
    assert.deepEqual(parseCrmEngineCommand('show me the outreach campaigns'), { kind: 'campaigns' });
    const crm: Array<[string, string | null]> = [
      ['approve the wholesale batch', 'approve-wholesale-batch'], ['approve all the wholesale drafts', 'approve-wholesale-batch'], ['stop the revenue workflow', 'revenue-workflow'],
      ['start the revenue workflow', 'revenue-workflow'], ["what's the revenue workflow status?", 'revenue-workflow-status'], ['show me the approval batch', 'revenue-workflow-status'],
      ["don't stop the revenue workflow", null], ['how do I stop the revenue workflow', null], ['do not approve the wholesale batch yet', null],
      ['pause the Spring Roofers campaign', 'outreach'], ['turn on the geocoder daemon', 'set-daemon'], ['show me my outreach campaigns', 'campaigns'],
    ];
    const moved = crm.filter(([p, kind]) => (parseCrmEngineCommand(p)?.kind ?? null) !== kind);
    assert.deepEqual(moved, []);
    for (const k of ['outreach-send-all', 'outreach-drop', 'outreach-stop', 'outreach-rearm'] as const) assert.ok(ENGINE_WRITE_KINDS.has(k), `${k} is a write`);
    for (const k of ['outreach-show', 'outreach-why-held'] as const) assert.ok(!ENGINE_WRITE_KINDS.has(k), `${k} is a read`);
    return `${PHRASES.length} phrases → their kinds · 5 non-commands · ${crm.length} CRM phrases unchanged`;
  });

  await step('VO02 every §4 phrase routes to crm (precise)', () => {
    const off = PHRASES.map(([p]) => ({ p, r: inferWorkflowRouteDetailed(p, 'UNKNOWN') })).filter((x) => x.r.route !== 'crm' || x.r.reason !== 'precise');
    assert.deepEqual(off, []);
    return `${PHRASES.length}/${PHRASES.length} → crm (precise)`;
  });

  await step('VO03 show: an ANSWER with the counts and the batch; the CRM sees 0 calls', async () => {
    const b = ready('vo03');
    const before = crmCalls.length;
    const a = await plan('vo03', "show me today's outreach");
    assert.equal(a.kind, 'ANSWER');
    assert.match(a.spoken, /^3 ready, 1 held, batch [0-9a-f]{8}\./);
    assert.ok(a.spoken.includes(b.manifestHash.slice(0, 8)));
    assert.match(a.spoken, /Say send all/);
    assert.equal(a.evidence?.label, 'Outreach batch');
    assert.equal(crmCalls.length, before, 'no CRM call');
    return a.spoken;
  });

  await step('VO04 send-all: READY with the readback (count, mailboxes, first slot, hash, "sends nothing"), bound to batchId:hash; nothing executed', async () => {
    const b = snapshot.buildOutboundSnapshot('vo03').batch!;
    const p = await plan('vo03', 'send the outreach batch');
    assert.equal(p.kind, 'READY');
    assert.match(p.spoken, /Send exactly these 3 outreach emails from robbie@ and ops@, the first at 9:03 AM, batch [0-9a-f]{8}\? Approval sends nothing\. Say go ahead\./);
    assert.ok(p.spoken.includes(b.manifestHash.slice(0, 8)));
    assert.equal(p.binding, `${b.batchId}:${b.manifestHash}`);
    assert.ok(!p.runOnCommand, 'send-all is never run on the proposing turn');
    assert.equal(events('vo03', 'APPROVED'), 0);
    return p.spoken;
  });

  await step('VO05 live turn: propose → drop → "go ahead" approves nothing; propose again → "go ahead" approves exactly that batch', async () => {
    __resetGovernedConversationState(); __resetPendingIntents();
    const b = ready('primary', 3);
    const conv = 'vo05-live';
    const turn = (requestId: string, transcript: string) => runGovernedConversationTurn({ tenantId: 'primary', userId: 'owner', mode: 'text', conversationId: conv, requestId, transcript } as never);
    const proposed = await turn('vo05-1', 'send the outreach batch');
    assert.match(proposed.responsePlain, /Send exactly these 3 outreach emails/);
    assert.equal(proposed.dispatchExecuted, false);
    assert.equal(events('primary', 'APPROVED'), 0);
    // The owner drops one on the board after hearing the readback: a new batch id and hash.
    const next = batches.dropBatchItem('primary', b.batchId, b.items[1]!.itemId, 'owner');
    const refused = await turn('vo05-2', 'go ahead');
    assert.match(refused.responsePlain, /That batch changed after I read it back\. Nothing was approved\./);
    assert.notEqual(refused.dispatchExecuted, true);
    assert.equal(events('primary', 'APPROVED'), 0, 'the go-ahead after a drop approves nothing');
    assert.equal(snapshot.readBatchHeader('primary', next.batchId)?.status, 'STAGED', 'the re-frozen batch is untouched');
    const again = await turn('vo05-3', 'send the outreach batch');
    assert.match(again.responsePlain, /these 2 outreach emails/);
    assert.ok(again.responsePlain.includes(next.manifestHash.slice(0, 8)));
    const approved = await turn('vo05-4', 'go ahead');
    assert.match(approved.responsePlain, /Approved 2 outreach emails, batch [0-9a-f]{8}\. Nothing has been sent yet\./);
    assert.equal(approved.dispatchExecuted, true);
    assert.equal(events('primary', 'APPROVED'), next.items.length);
    assert.equal(events('primary', 'SENT'), 0);
    const rows = ledgerRows('primary', 'outbound.batch.approved');
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.userId, 'owner');
    assert.equal(rows[0]!.payload.batchId, next.batchId);
    assert.equal(rows[0]!.payload.transmitted, false);
    return `drop then go-ahead → refused (APPROVED 0) · re-proposed → approved ${events('primary', 'APPROVED')} by ${rows[0]!.userId}, SENT 0`;
  });

  await step('VO06 bare "send all" without the board → "Send all of what?"; with the board open → the readback', async () => {
    ready('vo06');
    const closed = await plan('vo06', 'send all');
    assert.equal(closed.kind, 'ANSWER');
    assert.equal(closed.spoken, "Send all of what? Say show me today's outreach first.");
    const release = presence.openBoardPresence('vo06');
    try {
      const open = await plan('vo06', 'send all');
      assert.equal(open.kind, 'READY');
      assert.match(open.spoken, /Send exactly these 3 outreach emails/);
    } finally { release(); }
    const bareDrop = await plan('vo06', 'drop number 3');
    assert.match(bareDrop.spoken, /^Drop number 3 of what\?/);
    return `closed: "${closed.spoken}" · open: readback`;
  });

  await step('VO07 "drop number 3" with the board open: runOnCommand; execute leaves count − 1 and speaks the new hash prefix', async () => {
    const b = ready('vo07', 4);
    const release = presence.openBoardPresence('vo07');
    try {
      const p = await plan('vo07', 'drop number 3');
      assert.equal(p.kind, 'READY');
      assert.equal(p.runOnCommand, true);
      assert.equal(p.binding, `${b.batchId}:${b.items[2]!.itemId}`);
      const done = await p.execute();
      const after = snapshot.buildOutboundSnapshot('vo07').batch!;
      assert.equal(done.executed, true);
      assert.equal(after.items.length, 3);
      assert.ok(!after.items.some((i) => i.itemId === b.items[2]!.itemId));
      assert.ok(done.spoken.includes(after.manifestHash.slice(0, 8)));
      assert.match(done.spoken, /Dropped number 3, owner@lead3hvac\.example\. The batch now has 3 emails/);
      const outOfRange = await plan('vo07', 'drop number 9');
      assert.match(outOfRange.spoken, /There is no number 9/);
      return done.spoken;
    } finally { release(); }
  });

  await step('VO08 "why is Bravo held out": the reason in plain words', async () => {
    ready('vo08');
    const a = await plan('vo08', 'why is Bravo Plumbing held out');
    assert.equal(a.kind, 'ANSWER');
    assert.equal(a.spoken, 'info@bravoplumbing.example was held out because the address is a pattern guess nobody verified.');
    const inBatch = await plan('vo08', 'why is lead2hvac held back');
    assert.match(inBatch.spoken, /is not held out: owner@lead2hvac\.example is number 2/);
    return a.spoken;
  });

  await step('VO09 "stop outreach": STOPPED, idempotent, "queue is kept"', async () => {
    ready('vo09');
    const p = await plan('vo09', 'stop outreach');
    assert.equal(p.kind, 'READY');
    assert.equal(p.runOnCommand, true);
    const first = await p.execute();
    assert.equal(control.getOutboundControl('vo09').state, 'STOPPED');
    assert.equal(control.getOutboundControl('vo09').reason, 'voice');
    assert.match(first.spoken, /Outbound is stopped\. Your queue is kept\./);
    const second = await (await plan('vo09', 'stop outbound')).execute();
    assert.match(second.spoken, /queue is kept/);
    assert.equal(ledgerRows('vo09', 'outbound.stop').length, 1, 'a second stop writes nothing');
    assert.equal(snapshot.buildOutboundSnapshot('vo09').batch?.status, 'STAGED', 'the queue is kept');
    return first.spoken;
  });

  await step('VO10 re-arm from TRIPPED: the proposal speaks the reason; the go-ahead with that binding arms; a changed reason is refused', async () => {
    ready('vo10');
    const why = '3 hard bounces in the last 12 sends (the limit is 3)';
    control.tripOutbound('vo10', why);
    const p = await plan('vo10', 're-arm outreach');
    assert.equal(p.kind, 'READY');
    assert.ok(p.spoken.includes(why));
    assert.equal(p.binding, why);
    assert.ok(!p.runOnCommand);
    const done = await (await plan('vo10', 're-arm outreach', p.binding)).execute();
    assert.equal(done.executed, true);
    assert.equal(control.getOutboundControl('vo10').state, 'ARMED');
    control.tripOutbound('vo10', 'first reason');
    const heard = (await plan('vo10', 'rearm outbound')).binding;
    control.armOutbound('vo10', 'owner', 'first reason');
    control.tripOutbound('vo10', 'a newer reason');
    const stale = await (await plan('vo10', 'rearm outbound', heard)).execute();
    assert.equal(stale.executed, false);
    assert.match(stale.spoken, /changed since I read it to you\. Nothing was re-armed\./);
    assert.equal(control.getOutboundControl('vo10').state, 'TRIPPED');
    return `armed with the heard reason · stale binding refused (${control.getOutboundControl('vo10').state})`;
  });

  await step('VO11 "stop the revenue workflow": local outbound is STOPPED before the CRM\'s stop_revenue_workflow is called', async () => {
    ready('vo11');
    __setGeneralProposalExecutorForTest((input: { action: string }) => ({ status: 'PROPOSED', executed: false, category: 'crm', lane: 'test', proposalId: `vo11-${input.action}`, requiresGovernedExecution: true, spoken: '' }) as never);
    watchTenant = 'vo11';
    try {
      const p = await plan('vo11', 'stop the revenue workflow');
      assert.equal(p.kind, 'READY');
      assert.equal(control.getOutboundControl('vo11').state, 'ARMED', 'planning stops nothing');
      const done = await p.execute();
      assert.equal(done.executed, true);
      const stops = crmCalls.filter((c) => c.tool === 'stop_revenue_workflow');
      assert.equal(stops.length, 1);
      assert.equal(stops[0]!.outboundAtCall, 'STOPPED', 'outbound was already stopped when the CRM stop was called');
      assert.match(control.getOutboundControl('vo11').reason, /stop the revenue workflow/);
      return `outbound at the CRM call: ${stops[0]!.outboundAtCall} · reason "${control.getOutboundControl('vo11').reason}"`;
    } finally {
      watchTenant = null;
      __setGeneralProposalExecutorForTest(null);
    }
  });

  await step('VO12 an unverified voice: the owner-required line, 0 approvals, nothing remembered for a later "go ahead"', async () => {
    __resetGovernedConversationState(); __resetPendingIntents();
    const before = events('primary', 'APPROVED');
    const stranger = { ...nonePrincipal('primary', 'owner', 'owner_mismatch', true), kind: 'unverified_voice' as const };
    const r = await runWithTurnPrincipal(stranger, () => runGovernedConversationTurn({ tenantId: 'primary', userId: 'owner', mode: 'voice', conversationId: 'vo12', requestId: 'vo12-1', transcript: 'send the outreach batch' } as never));
    assert.equal(r.responsePlain, OWNER_REQUIRED_ROUTE_LINE);
    const go = await runGovernedConversationTurn({ tenantId: 'primary', userId: 'owner', mode: 'text', conversationId: 'vo12', requestId: 'vo12-2', transcript: 'go ahead' } as never);
    assert.notEqual(go.dispatchExecuted, true);
    assert.equal(events('primary', 'APPROVED'), before);
    return `"${r.responsePlain}" · APPROVED unchanged (${before})`;
  });

  await step('VO13 M1: a stop said with a negation or filler still stops — in the grammar, routed precise, and in the live turn even while a proposal is pending', async () => {
    const wrong = STOPS_WITH_NEGATION_OR_FILLER.filter((p) => parseCrmEngineCommand(p)?.kind !== 'outreach-stop' || inferWorkflowRouteDetailed(p, 'UNKNOWN').route !== 'crm');
    assert.deepEqual(wrong, []);
    __resetGovernedConversationState(); __resetPendingIntents();
    ready('vo13');
    const turn = (requestId: string, transcript: string) => runGovernedConversationTurn({ tenantId: 'vo13', userId: 'owner', mode: 'text', conversationId: 'vo13-live', requestId, transcript } as never);
    const plain = await turn('vo13-1', "stop outreach, don't send anything today");
    assert.equal(control.getOutboundControl('vo13').state, 'STOPPED', plain.responsePlain);
    assert.match(plain.responsePlain, /Outbound is stopped\. Your queue is kept\./);
    control.armOutbound('vo13', 'owner', '');
    const proposed = await turn('vo13-2', 'send the outreach batch');
    assert.match(proposed.responsePlain, /Send exactly these 3 outreach emails/);
    const cancelled = await turn('vo13-3', 'never mind, stop outbound');
    assert.equal(cancelled.responsePlain, 'Cancelled. Outbound is stopped. Your queue is kept.');
    assert.equal(control.getOutboundControl('vo13').state, 'STOPPED');
    assert.equal(events('vo13', 'APPROVED'), 0, 'the cancelled send-all approved nothing');
    const after = await turn('vo13-4', 'go ahead');
    assert.notEqual(after.dispatchExecuted, true);
    assert.equal(events('vo13', 'APPROVED'), 0, 'nothing pending to approve any more');
    return `${STOPS_WITH_NEGATION_OR_FILLER.length} phrasings → outreach-stop · live: "${plain.responsePlain.slice(0, 40)}…" · pending + "never mind, stop outbound" → "${cancelled.responsePlain}"`;
  });

  await step('VO14 M3/L2: commands that only mention outbound, or a hold that is not in today\'s batch, are not outreach commands', () => {
    const stolen = NOT_OUTREACH.filter((p) => String(parseCrmEngineCommand(p)?.kind ?? '').startsWith('outreach-'));
    assert.deepEqual(stolen, []);
    assert.equal(parseCrmEngineCommand('why is Bravo Plumbing held back')?.kind, 'outreach-why-held', 'a name in a live batch still counts');
    assert.equal(parseCrmEngineCommand('why is Zulu Roofing held back'), null, 'a name in no batch does not');
    assert.equal(parseCrmEngineCommand('why is Zulu Roofing held out of the outreach batch')?.kind, 'outreach-why-held', 'naming the batch always counts');
    return `${NOT_OUTREACH.length} unrelated sentences → not outreach · bare why-held only for a name in a live batch`;
  });

  await step('VO15 M2: "stop the revenue workflow" with no CRM connected stops local outbound on the command and says the CRM is not connected', async () => {
    ready('vo15');
    __setRoninCrmForTests(null);
    try {
      const p = await plan('vo15', 'stop the revenue workflow');
      assert.equal(p.kind, 'READY');
      assert.equal(p.runOnCommand, true, 'runs on the command itself (safety-increasing)');
      assert.equal(control.getOutboundControl('vo15').state, 'ARMED', 'planning stops nothing');
      const done = await p.execute();
      assert.equal(done.executed, true);
      assert.equal(control.getOutboundControl('vo15').state, 'STOPPED');
      assert.equal(done.spoken, "Outbound is stopped; the CRM isn't connected, so there were no CRM campaigns to pause. Your queue is kept.");
      control.armOutbound('vo15', 'owner', '');
      __resetGovernedConversationState(); __resetPendingIntents();
      const live = await runGovernedConversationTurn({ tenantId: 'vo15', userId: 'owner', mode: 'text', conversationId: 'vo15-live', requestId: 'vo15-1', transcript: 'stop the revenue workflow' } as never);
      assert.equal(control.getOutboundControl('vo15').state, 'STOPPED', live.responsePlain);
      assert.match(live.responsePlain, /CRM isn't connected/);
      return `plan READY runOnCommand → STOPPED · live turn: "${live.responsePlain.slice(0, 90)}"`;
    } finally {
      __setRoninCrmForTests(fakeCrmInstance);
    }
  });

  await step('VO16 L1: number words parse on the server — "drop number three" with the board open drops item 3', async () => {
    const b = ready('vo16', 4);
    const release = presence.openBoardPresence('vo16');
    try {
      const p = await plan('vo16', 'drop number three');
      assert.equal(p.kind, 'READY');
      assert.equal(p.binding, `${b.batchId}:${b.items[2]!.itemId}`);
      const done = await p.execute();
      assert.equal(done.executed, true);
      assert.equal(snapshot.buildOutboundSnapshot('vo16').batch!.items.length, 3);
      const removed = await plan('vo16', 'remove number 1');
      assert.equal(removed.kind, 'READY');
      return done.spoken;
    } finally { release(); }
  });

  await step('VOZZ hermetic: fetch 0, non-loopback sockets 0, outreach commands made 0 CRM calls (only VO11\'s fake stop), SENT 0', () => {
    assert.equal(networkCalls, 0);
    assert.deepEqual(externalSockets, []);
    assert.deepEqual(crmCalls.map((c) => c.tool).filter((t) => t !== 'stop_revenue_workflow' && t !== 'tools/list'), []);
    assert.equal(crmCalls.filter((c) => c.tool === 'stop_revenue_workflow').length, 1);
    assert.equal(count("SELECT COUNT(*) AS n FROM ob_events WHERE kind = 'SENT'"), 0);
    return `fetch ${networkCalls} · CRM calls ${JSON.stringify(crmCalls.map((c) => c.tool))} · SENT 0`;
  });

  __setRoninCrmForTests(undefined);
  harness.finish();
}

main().catch((error) => {
  console.error('Fatal:', error);
  process.exit(1);
});
